#!/usr/bin/env node
/**
 * Minimal OpenAI-compatible mock for developing and testing without a real
 * API key: `node scripts/mock-ai-server.mjs [port]` (default 4010).
 * Serves POST /v1/chat/completions with a fixed response. Not part of the app.
 */
import http from 'node:http';

const port = Number(process.argv[2] || 4010);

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
      try {
        model = JSON.parse(body).model ?? model;
      } catch { /* keep default */ }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'mock-1',
          object: 'chat.completion',
          model,
          choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      );
    });
  })
  .listen(port, () => console.log(`mock AI server on http://localhost:${port}/v1`));
