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
  if (/compact study summary/i.test(userContent)) {
    return [
      'This material covers the document\'s core topics with **key terms** highlighted.',
      '',
      '## Key Points',
      '- First key fact from the provided content',
      '- Second key fact mentioning a **bold term**',
      '- Third concise point',
    ].join('\n');
  }
  if (/detailed study summary/i.test(userContent)) {
    return [
      '## Overview',
      'A thorough overview paragraph synthesizing the provided content faithfully.',
      '',
      '## Main Topic',
      '- **Definition**: explained in one line',
      '- Supporting detail with a number',
      '',
      '## Things to Remember',
      '- Remember this',
      '- And this',
    ].join('\n');
  }
  if (/Combine the following partial summaries/i.test(userContent)) {
    return 'Merged overview of the partial summaries with combined key points.';
  }
  if (/Summarize this PART/i.test(userContent)) {
    return '- Partial point A\n- Partial point B';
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
