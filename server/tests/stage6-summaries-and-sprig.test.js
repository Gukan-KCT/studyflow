import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import request from 'supertest';
import { issueSessionToken, COOKIE_NAME } from '../src/middleware/auth.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-very-secure-1234567890';
process.env.APP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const { userAlice, assistantReplyMock, activeCfgRef, chatCalls } = vi.hoisted(() => ({
  userAlice: { id: 'a1111111-1111-4111-a111-111111111111', email: 'alice@test.local' },
  assistantReplyMock: vi.fn(),
  activeCfgRef: { current: null },
  chatCalls: [],
}));

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: { findUnique: vi.fn(async ({ where }) => (where.id === userAlice.id ? userAlice : null)) },
    gameProfile: { findUnique: vi.fn(async () => ({ xp: 0, coins: 0, companionName: 'Sprig', companionEnabled: true })) },
    document: { findUnique: vi.fn(async () => ({ fileExt: 'pdf' })) },
    summary: {
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async ({ create, update }) => ({ id: 'sum-1', ...create, ...update })),
    },
  },
}));

vi.mock('../src/services/ai/config.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resolveAiConfig: vi.fn(async () => activeCfgRef.current),
}));

vi.mock('../src/services/assistant/assistant.js', async (importOriginal) => ({
  ...(await importOriginal()),
  assistantReply: (...args) => assistantReplyMock(...args),
}));

vi.mock('../src/services/documentSource.js', () => ({
  loadDocumentSource: vi.fn(async () => ({
    doc: { fileExt: 'pdf' },
    source: 'markdown',
    unit: 'page',
    chunks: [{ pageStart: 1, pageEnd: 1, content: 'Paging maps virtual pages through a page table efficiently.' }],
  })),
  assertGrounded: vi.fn(),
  assertGroundedVocabulary: vi.fn(),
}));

vi.mock('../src/services/ai/provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chatCompletion: vi.fn(async (opts) => {
    chatCalls.push(opts);
    return { text: 'Paging maps virtual pages through a page table efficiently.' };
  }),
}));

const { createApp } = await import('../src/app.js');
const { AiProviderError } = await import('../src/services/ai/provider.js');
const { startSseHeartbeat } = await import('../src/services/ai/sse.js');
const { publishJobEvent, getJobSnapshot } = await import('../src/services/jobStream.js');
const { generateSummary } = await import('../src/services/ai/tasks.js');

const app = createApp();
const aliceCookie = `${COOKIE_NAME}=${issueSessionToken(userAlice)}`;

beforeEach(() => {
  assistantReplyMock.mockReset();
  chatCalls.length = 0;
  activeCfgRef.current = {
    provider: 'openai',
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'k',
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Stage 6 — Shared SSE heartbeat, Sprig polish, Summary ceilings & terminal guards', () => {
  it('delivers periodic : heartbeat comments and cleans up interval on socket close', () => {
    vi.useFakeTimers();
    const res = new EventEmitter();
    res.writableEnded = false;
    res.destroyed = false;
    const writes = [];
    res.write = (chunk) => writes.push(chunk);

    const stop = startSseHeartbeat(res, 100);
    vi.advanceTimersByTime(350);
    expect(writes).toEqual([': heartbeat\n\n', ': heartbeat\n\n', ': heartbeat\n\n']);

    res.emit('close');
    vi.advanceTimersByTime(500);
    expect(writes).toHaveLength(3); // timer cleared cleanly
    stop();
  });

  it('Sprig SSE uses standardized contract, composite Accept, JSON fallback, secret scrubbing, and releases lock after abort', async () => {
    // 1. Standard SSE stream with composite Accept
    assistantReplyMock.mockImplementationOnce(async ({ onStart, onDelta, onDone }) => {
      onStart?.({ ttftMs: 42, queueWaitMs: 3 });
      onDelta?.('Hello ');
      onDelta?.('student!');
      const payload = { reply: 'Hello student!', links: [], topics: [] };
      onDone?.(payload);
      return payload;
    });
    const sseRes = await request(app)
      .post('/api/assistant/chat')
      .set('Cookie', aliceCookie)
      .set('Accept', 'text/event-stream, application/json')
      .send({ message: 'Hi Sprig' });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers['content-type']).toMatch(/text\/event-stream/i);
    expect(sseRes.text).toContain('event: status');
    expect(sseRes.text).toContain('event: start');
    expect(sseRes.text).toContain('event: delta');
    expect(sseRes.text).toContain('event: done');

    // 2. JSON fallback compatibility
    assistantReplyMock.mockResolvedValueOnce({ reply: 'JSON reply', links: [], topics: [] });
    const jsonRes = await request(app)
      .post('/api/assistant/chat')
      .set('Cookie', aliceCookie)
      .set('Accept', 'application/json')
      .send({ message: 'Hi JSON', stream: false });
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.body.reply).toBe('JSON reply');

    // 3. Secret scrubbing on SSE error
    assistantReplyMock.mockRejectedValueOnce(
      new AiProviderError('Bad key sk-sprigsecret123456789012', { status: 401, kind: 'auth' })
    );
    const errRes = await request(app)
      .post('/api/assistant/chat')
      .set('Cookie', aliceCookie)
      .set('Accept', 'text/event-stream')
      .send({ message: 'Trigger error' });
    expect(errRes.status).toBe(200);
    expect(errRes.text).toContain('event: error');
    expect(errRes.text).not.toContain('sk-sprigsecret123456789012');

    // 4. Client disconnect aborts upstream signal and releases lock for next message
    let aborted = false;
    assistantReplyMock.mockImplementationOnce(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new AiProviderError('Cancelled', { status: 499, kind: 'cancelled' }));
          });
        })
    );
    const server = app.listen(0);
    const port = server.address().port;
    try {
      const ac = new AbortController();
      const pending = fetch(`http://127.0.0.1:${port}/api/assistant/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Cookie: aliceCookie },
        body: JSON.stringify({ message: 'Slow question' }),
        signal: ac.signal,
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 50));
      ac.abort();
      await new Promise((r) => setTimeout(r, 50));
      await pending;
      expect(aborted).toBe(true);

      // Lock released — next request succeeds immediately
      assistantReplyMock.mockResolvedValueOnce({ reply: 'Recovered', links: [], topics: [] });
      const next = await request(app)
        .post('/api/assistant/chat')
        .set('Cookie', aliceCookie)
        .send({ message: 'Follow up', stream: false });
      expect(next.status).toBe(200);
      expect(next.body.reply).toBe('Recovered');
    } finally {
      server.close();
    }
  });

  it('Summary enforces effectiveOutputTokenCeiling and detects Gemma 4 via isReasoningModel', async () => {
    // OpenAI ceiling = 8192 (no longer hardcoded 16384)
    activeCfgRef.current = {
      provider: 'openai',
      model: 'gpt-4o-mini',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'k',
    };
    await generateSummary({ userId: userAlice.id, documentId: 'doc-1', kind: 'COMPACT' });
    expect(chatCalls.at(-1).maxTokens).toBe(8192);
    expect('reasoningEffort' in chatCalls.at(-1)).toBe(false);

    // Gemma 4 / Requesty respects outputLimit and omits reasoningEffort
    activeCfgRef.current = {
      provider: 'openai-compatible',
      model: 'google/gemma-4-31b-it',
      baseUrl: 'https://router.requesty.ai/v1',
      apiKey: 'k',
      outputLimit: 5000,
    };
    await generateSummary({ userId: userAlice.id, documentId: 'doc-1', kind: 'DETAILED' });
    expect(chatCalls.at(-1).maxTokens).toBe(5000);
    expect('reasoningEffort' in chatCalls.at(-1)).toBe(false);
  });

  it('jobStream terminal-state guard ignores late events after job_completed', () => {
    const jobId = 'job-terminal-guard-006';
    publishJobEvent(jobId, 'text_delta', { text: 'Final text.' });
    publishJobEvent(jobId, 'job_completed', { result: { content: 'Final text.' } });

    // Late events MUST NOT mutate completed snapshot
    publishJobEvent(jobId, 'text_delta', { text: ' STALE' });
    publishJobEvent(jobId, 'job_progress', { stage: 'Late progress', percent: 50 });
    publishJobEvent(jobId, 'job_failed', { error: 'Late failure' });
    publishJobEvent(jobId, 'job_cancelled', { error: 'Late cancel' });

    const snap = getJobSnapshot(jobId);
    expect(snap.status).toBe('COMPLETED');
    expect(snap.streamedText).toBe('Final text.');
    expect(snap.error).toBeNull();
    expect(snap.progress.percent).toBe(100);
  });
});
