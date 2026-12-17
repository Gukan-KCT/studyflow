#!/usr/bin/env node
/**
 * Minimal dual-protocol mock AI server for developing and testing without real
 * API keys: `node scripts/mock-ai-server.mjs [port]` (default 4010).
 *
 * - POST (any path containing "/chat/completions") — OpenAI-compatible wire format
 * - POST (any path matching "…/models/<model>:generateContent") — Gemini
 *   (Google GenAI) wire format, auth via the x-goog-api-key header or ?key=
 *
 * Auth in both protocols expects the test key `sk-test-abcdef123456` so error
 * paths (401/404/429) are reproducible. Returns summary/flashcard/quiz/grading/
 * tutor-shaped responses based on the prompt — enough to exercise the app's
 * pipelines end-to-end. Not part of the app runtime.
 */
import http from 'node:http';

const port = Number(process.argv[2] || 4010);
const TEST_KEYS = new Set(['sk-test-abcdef123456', 'gsk-test-abcdef123456']);

function buildReply(userContent) {
  // Echo a few distinctive words from the DOCUMENT PAYLOAD so replies are
  // "grounded" like a real model (the app validates output vocabulary against
  // the source). Terms come from <document>…</document> when present, never
  // from the instruction text.
  const payload = (String(userContent ?? '').match(/<document>([\s\S]*?)<\/document>/) ?? [])[1] ?? userContent;
  const words = {};
  for (const w of payload.toLowerCase().match(/[a-z]{6,}/g) ?? []) {
    if (/^(document|provided|material|paragraph|summaries|summar|summary|partial|combine|combined|content|overview|generate|instruction|output|markdown|faithfully|academic|assistant|concise|preserve|definition|explanation|references|students?|questions?|reference|labeled|longer)/.test(w)) continue;
    words[w] = (words[w] ?? 0) + 1;
  }
  const terms = Object.entries(words).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([w]) => w);
  const [t1, t2, t3, t4] = [terms[0] ?? 'concepts', terms[1] ?? 'topics', terms[2] ?? 'material', terms[3] ?? 'details'];

  if (/The Big Idea|Must Remember|Compare & Contrast|Traps/i.test(userContent)) {
    return [
      `## Study Section: **${t1}** and ${t2}`,
      '',
      `The document explains ${t1} and how it relates to ${t2}. ${t3.charAt(0).toUpperCase()}${t3.slice(1)} is covered in detail.`,
      '',
      `- ${t1}: a key concept described in the provided content`,
      `- ${t2}: another distinct concept from the material`,
      `- ${t3}: connected to both of the above`,
    ].join('\n');
  }
  if (/retrieval-practice questions/i.test(userContent)) {
    return JSON.stringify({
      questions: [
        { question: `What role does ${t1} play in the document?`, answer: `${t1} is one of the main concepts, connected to ${t2} and ${t3}.` },
        { question: `How do ${t2} and ${t3} relate?`, answer: `Both appear in the document as supporting details of ${t1}.` },
      ],
    });
  }
  if (/compact study summary/i.test(userContent)) {
    return [
      `This material covers **${t1}** and ${t2} with key terms highlighted.`,
      '',
      '## Key Points',
      `- First key fact about ${t1} from the provided content`,
      `- Second key fact mentioning **${t2}**`,
      `- Third concise point connecting ${t3}`,
    ].join('\n');
  }
  if (/detailed study summary/i.test(userContent)) {
    return [
      '## Overview',
      `A thorough overview of ${t1} and ${t2} synthesizing the provided content faithfully.`,
      '',
      `## ${t1}`,
      `- **Definition**: ${t1} explained in one line`,
      `- Supporting detail about ${t2} with a number`,
      '',
      '## Things to Remember',
      `- Remember how ${t1} relates to ${t3}`,
      `- And how ${t4} fits in`,
    ].join('\n');
  }
  if (/Combine the following partial summaries/i.test(userContent)) {
    return `Merged overview: ${t1} and ${t2} combine into a coherent narrative with all key facts about ${t3} retained.`;
  }
  if (/Summarize this PART/i.test(userContent)) {
    return `- Partial point about ${t1}\n- Partial point about ${t2}`;
  }
  if (/cite them like \[S1\]|only these excerpts/i.test(userContent)) {
    return 'The mitochondria is the powerhouse of the cell and produces ATP through cellular respiration [S1]. Photosynthesis converts light energy into chemical energy stored in glucose [S1].';
  }
  if (/grade the student/i.test(userContent)) {
    return JSON.stringify({ score: 1, feedback: 'Correct — matches the reference answer.' });
  }
  if (/quiz/i.test(userContent)) {
    return JSON.stringify({
      questions: [
        {
          type: 'MCQ',
          prompt: 'What does the provided content say?',
          options: ['Option A', 'Option B', 'Option C', 'Option D'],
          correctIndex: 0,
          explanation: 'Because the content states it.',
        },
        {
          type: 'SHORT_ANSWER',
          prompt: 'Explain the main idea.',
          referenceAnswer: 'The main idea as stated in the content.',
        },
      ],
    });
  }
  if (/flashcard/i.test(userContent)) {
    return JSON.stringify({
      cards: [
        { front: 'What is a flashcard?', back: 'A card with a question on the front and answer on the back.' },
        { front: 'Second card?', back: 'Second answer.' },
      ],
    });
  }
  return 'OK';
}

function lastUserText(body) {
  // OpenAI: messages[]; Gemini: contents[] with parts[]
  const msgs = body?.messages ?? body?.contents ?? [];
  const last = [...msgs].reverse().find((m) => m.role === 'user');
  if (last?.content) return typeof last.content === 'string' ? last.content : JSON.stringify(last.content);
  if (last?.parts) return last.parts.map((p) => p.text ?? '').join('\n');
  return '';
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Not found' } }));
    return;
  }
  const url = new URL(req.url, `http://localhost:${port}`);
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    let parsed = {};
    try {
      parsed = JSON.parse(body);
    } catch { /* keep empty */ }

    const isGemini = /:generateContent/.test(url.pathname) || url.pathname.includes('/models/');
    const authOk = isGemini
      ? TEST_KEYS.has(req.headers['x-goog-api-key']) || TEST_KEYS.has(url.searchParams.get('key'))
      : req.headers.authorization.startsWith('Bearer ') && TEST_KEYS.has(req.headers.authorization.slice(7));

    const sendError = (status, message) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(isGemini ? JSON.stringify({ error: { code: status, message } }) : JSON.stringify({ error: { message } }));
    };

    if (!authOk) {
      sendError(401, isGemini ? 'API key not valid. Please pass a valid API key.' : 'Incorrect API key provided');
      return;
    }

    const userText = lastUserText(parsed);
    const reply = buildReply(userText);
    if (process.env.MOCK_DEBUG) {
      const payload = (String(userText).match(/<document>([\s\S]*?)<\/document>/) ?? [])[1] ?? '';
      console.log(`[mock] prompt=${String(userText).length}ch payload=${payload.length}ch head=${JSON.stringify(String(userText).slice(0, 90))} replyHead=${JSON.stringify(reply.slice(0, 70))}`);
    }

    if (isGemini) {
      const model = (url.pathname.match(/models\/([^:]+):/) ?? [])[1] ?? 'mock-model';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ text: reply }], role: 'model' }, finishReason: 'STOP', index: 0 },
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
          modelVersion: `models/${model}`,
        })
      );
      return;
    }

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'mock-1',
        object: 'chat.completion',
        model: parsed.model ?? 'mock-model',
        choices: [
          { index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    );
  });
});

server.listen(port, () => console.log(`mock AI server on http://localhost:${port} (OpenAI + Gemini protocols)`));
//
