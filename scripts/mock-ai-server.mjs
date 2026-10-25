#!/usr/bin/env node
/**
 * Minimal OpenAI-compatible mock for developing and testing without a real
 * API key: `node scripts/mock-ai-server.mjs [port]` (default 4010).
 * Serves POST /v1/chat/completions. Returns summary-shaped markdown when the
 * prompt asks for a summary, short-answer grading JSON for quizzes, and OK
 * otherwise — enough to exercise the app's pipelines end-to-end. Not part of
 * the app runtime.
 */
import http from 'node:http';

const port = Number(process.argv[2] || 4010);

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

http
  .createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.includes('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Not found' } }));
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      // Reject anything that is not the test key so the auth error path is testable
      if (req.headers.authorization !== 'Bearer sk-test-abcdef123456') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
        return;
      }
      let model = 'mock-model';
      let userContent = '';
      try {
        const parsed = JSON.parse(body);
        model = parsed.model ?? model;
        const last = (parsed.messages ?? []).filter((m) => m.role === 'user').pop();
        userContent = last?.content ?? '';
      } catch { /* keep defaults */ }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'mock-1',
          object: 'chat.completion',
          model,
          choices: [
            { index: 0, message: { role: 'assistant', content: buildReply(userContent) }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      );
    });
  })
  .listen(port, () => console.log(`mock AI server on http://localhost:${port}/v1`));
