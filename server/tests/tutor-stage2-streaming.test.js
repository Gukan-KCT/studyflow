import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { issueSessionToken, COOKIE_NAME } from '../src/middleware/auth.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-very-secure-1234567890';
process.env.APP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const { userAlice, userBob, docAlice, db, tutorMock } = vi.hoisted(() => ({
  userAlice: { id: 'a1111111-1111-4111-a111-111111111111', email: 'alice@test.local' },
  userBob: { id: 'b2222222-2222-4222-b222-222222222222', email: 'bob@test.local' },
  docAlice: { id: 'd1111111-1111-4111-a111-111111111111', userId: 'a1111111-1111-4111-a111-111111111111', title: 'OS Notes', subjectId: null },
  db: { sessions: [], messages: [], msgSeq: 1, sessSeq: 1 },
  tutorMock: vi.fn(),
}));

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id === userAlice.id) return userAlice;
        if (where.id === userBob.id) return userBob;
        return null;
      }),
    },
    document: {
      findUnique: vi.fn(async ({ where }) => (where.id === docAlice.id ? docAlice : null)),
    },
    chatSession: {
      findUnique: vi.fn(async ({ where, include }) => {
        const s = db.sessions.find((x) => x.id === where.id);
        if (!s) return null;
        if (!include) return s;
        return {
          ...s,
          messages: db.messages.filter((m) => m.sessionId === s.id).sort((a, b) => a.createdAt - b.createdAt),
          document: { id: docAlice.id, title: docAlice.title },
        };
      }),
      findMany: vi.fn(async ({ where }) => db.sessions.filter((s) => s.userId === where.userId)),
      create: vi.fn(async ({ data }) => {
        const row = { id: `50000000-0000-4000-8000-${String(db.sessSeq++).padStart(12, '0')}`, createdAt: new Date(), updatedAt: new Date(), ...data };
        db.sessions.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }) => {
        const s = db.sessions.find((x) => x.id === where.id);
        if (s) Object.assign(s, data);
        return s;
      }),
      delete: vi.fn(async ({ where }) => {
        db.sessions = db.sessions.filter((x) => x.id !== where.id);
        db.messages = db.messages.filter((m) => m.sessionId !== where.id);
      }),
    },
    chatMessage: {
      findMany: vi.fn(async ({ where }) => db.messages.filter((m) => m.sessionId === where.sessionId).slice(-8).reverse()),
      create: vi.fn(async ({ data }) => {
        const row = { id: `m-${db.msgSeq++}`, createdAt: new Date(), citations: null, ...data };
        db.messages.push(row);
        return row;
      }),
      delete: vi.fn(async ({ where }) => {
        db.messages = db.messages.filter((m) => m.id !== where.id);
      }),
    },
  },
}));

vi.mock('../src/services/ai/tutor.js', () => ({
  tutorAnswer: (...args) => tutorMock(...args),
}));

const { createApp } = await import('../src/app.js');
const { AiProviderError } = await import('../src/services/ai/provider.js');

const app = createApp();
const aliceCookie = `${COOKIE_NAME}=${issueSessionToken(userAlice)}`;
const bobCookie = `${COOKIE_NAME}=${issueSessionToken(userBob)}`;

beforeEach(() => {
  db.sessions = [];
  db.messages = [];
  db.msgSeq = 1;
  db.sessSeq = 1;
  tutorMock.mockReset();
});

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

describe('Stage 2 — AI Tutor Option A streaming & explicit cancellation', () => {
  it('streams standardized status -> start -> delta -> done events and accepts composite Accept headers', async () => {
    tutorMock.mockImplementation(async ({ onStart, onDelta }) => {
      onStart?.({ ttftMs: 120, queueWaitMs: 15 });
      onDelta?.('Paging maps ');
      onDelta?.('virtual pages [S1].');
      return {
        answer: 'Paging maps virtual pages [S1].',
        citations: [{ ref: 'S1', kind: 'document', chunkId: 'c1', page: 1 }],
        telemetry: { queueWaitMs: 15, ttftMs: 120, latencyMs: 310, inputTokens: 100, outputTokens: 20, reasoningTokens: 0, attemptNo: 1, cancelled: false },
      };
    });

    const res = await request(app)
      .post('/api/chat/messages')
      .set('Cookie', aliceCookie)
      .set('Accept', 'text/event-stream, application/json')
      .send({ documentId: docAlice.id, question: 'Explain paging', requestId: 'req-stream-1' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/i);
    expect(res.text).toContain('event: status');
    expect(res.text).toContain('event: start');
    expect(res.text).toContain('event: delta');
    expect(res.text).toContain('Paging maps ');
    expect(res.text).toContain('event: done');
    expect(res.text).toContain('"ttftMs":120');
    expect(db.messages).toHaveLength(2);
  });

  it('keeps JSON compatibility when stream is false and Accept is application/json', async () => {
    tutorMock.mockResolvedValueOnce({
      answer: 'JSON tutor reply',
      citations: [],
      telemetry: { queueWaitMs: 0, ttftMs: null, latencyMs: 90, inputTokens: 50, outputTokens: 10, reasoningTokens: 0, attemptNo: 1, cancelled: false },
    });

    const res = await request(app)
      .post('/api/chat/messages')
      .set('Cookie', aliceCookie)
      .set('Accept', 'application/json')
      .send({ documentId: docAlice.id, question: 'What is RAM?', stream: false, requestId: 'req-json-1' });

    expect(res.status).toBe(200);
    expect(res.body.requestId).toBe('req-json-1');
    expect(res.body.assistantMessage.content).toBe('JSON tutor reply');
    expect(res.body.telemetry.latencyMs).toBe(90);
  });

  it('Option A: continues generation & persists answer after SSE client disconnects; supports status restoration', async () => {
    let finishUpstream;
    let upstreamSignal;
    tutorMock.mockImplementation(
      ({ onDelta, signal }) =>
        new Promise((resolve) => {
          upstreamSignal = signal;
          onDelta?.('Working on it...');
          finishUpstream = () =>
            resolve({
              answer: 'Completed after tab switch [S1].',
              citations: [{ ref: 'S1', kind: 'document', chunkId: 'c1', page: 2 }],
              telemetry: { queueWaitMs: 5, ttftMs: 40, latencyMs: 500, cancelled: false },
            });
        })
    );

    // Start streaming request and simulate immediate client close via raw request abort
    const server = app.listen(0);
    const port = server.address().port;
    try {
      const ac = new AbortController();
      const fetchPromise = fetch(`http://127.0.0.1:${port}/api/chat/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Cookie: aliceCookie },
        body: JSON.stringify({ documentId: docAlice.id, question: 'Long question', requestId: 'req-detach-1' }),
        signal: ac.signal,
      }).catch(() => {});

      await delay(50);
      // Simulate navigating away / tab unmount closing the SSE connection
      ac.abort();
      await delay(50);
      await fetchPromise;

      // Upstream signal MUST NOT be aborted!
      expect(upstreamSignal.aborted).toBe(false);

      // Session GET exposes activeRequest while still running
      const statusWhileRunning = await request(app).get('/api/chat/requests/req-detach-1').set('Cookie', aliceCookie);
      expect(statusWhileRunning.status).toBe(200);
      expect(statusWhileRunning.body.status).toBe('RUNNING');
      expect(statusWhileRunning.body.text).toContain('Working on it...');

      const sessionRes = await request(app).get(`/api/chat/sessions/${statusWhileRunning.body.sessionId}`).set('Cookie', aliceCookie);
      expect(sessionRes.body.activeRequest?.requestId).toBe('req-detach-1');

      // Duplicate requestId does NOT start a second LLM call
      expect(tutorMock).toHaveBeenCalledTimes(1);

      // Finish upstream after client left
      finishUpstream();
      await delay(50);

      // Returning student retrieves COMPLETED answer with citations
      const restored = await request(app).get('/api/chat/requests/req-detach-1').set('Cookie', aliceCookie);
      expect(restored.status).toBe(200);
      expect(restored.body.status).toBe('COMPLETED');
      expect(restored.body.assistantMessage.content).toBe('Completed after tab switch [S1].');
      expect(db.messages.some((m) => m.role === 'ASSISTANT' && m.content.includes('tab switch'))).toBe(true);
    } finally {
      server.close();
    }
  });

  it('explicit POST /api/chat/cancel aborts upstream, preserves partial text, prevents late overwrite, enforces ownership, and is idempotent', async () => {
    let upstreamSignal;
    let resolveLate;
    tutorMock.mockImplementation(
      ({ onDelta, signal }) =>
        new Promise((resolve) => {
          upstreamSignal = signal;
          onDelta?.('Partial answer so far');
          resolveLate = () => resolve({ answer: 'Late full reply that must be discarded', citations: [] });
        })
    );

    const server = app.listen(0);
    const port = server.address().port;
    try {
      const ac = new AbortController();
      fetch(`http://127.0.0.1:${port}/api/chat/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Cookie: aliceCookie },
        body: JSON.stringify({ documentId: docAlice.id, question: 'Explain cache', requestId: 'req-cancel-1' }),
        signal: ac.signal,
      }).catch(() => {});

      await delay(60);

      // Unauthenticated cancel rejected
      const unauth = await request(app).post('/api/chat/cancel').send({ requestId: 'req-cancel-1' });
      expect(unauth.status).toBe(401);

      // Cross-user cancel rejected (and does NOT abort!)
      const crossUser = await request(app).post('/api/chat/cancel').set('Cookie', bobCookie).send({ requestId: 'req-cancel-1' });
      expect(crossUser.status).toBe(403);
      expect(upstreamSignal.aborted).toBe(false);

      // Cross-user status read rejected
      const crossRead = await request(app).get('/api/chat/requests/req-cancel-1').set('Cookie', bobCookie);
      expect(crossRead.status).toBe(403);

      // Owner cancels explicitly
      const cancel1 = await request(app).post('/api/chat/cancel').set('Cookie', aliceCookie).send({ requestId: 'req-cancel-1' });
      expect(cancel1.status).toBe(200);
      expect(cancel1.body.status).toBe('CANCELLED');
      expect(cancel1.body.cancelled).toBe(true);
      expect(upstreamSignal.aborted).toBe(true);
      expect(cancel1.body.assistantMessage.content).toBe('Partial answer so far');

      // Repeated cancel is idempotent
      const cancel2 = await request(app).post('/api/chat/cancel').set('Cookie', aliceCookie).send({ requestId: 'req-cancel-1' });
      expect(cancel2.status).toBe(200);
      expect(cancel2.body.status).toBe('CANCELLED');

      // Late provider resolution MUST NOT overwrite CANCELLED
      resolveLate();
      await delay(40);
      const afterLate = await request(app).get('/api/chat/requests/req-cancel-1').set('Cookie', aliceCookie);
      expect(afterLate.body.status).toBe('CANCELLED');
      expect(db.messages.some((m) => m.content.includes('Late full reply'))).toBe(false);

      // Immediate follow-up request succeeds right after Stop
      tutorMock.mockResolvedValueOnce({ answer: 'Follow-up answer', citations: [], telemetry: { cancelled: false } });
      const nextRes = await request(app)
        .post('/api/chat/messages')
        .set('Cookie', aliceCookie)
        .send({ documentId: docAlice.id, sessionId: db.sessions[0].id, question: 'Next question', stream: false, requestId: 'req-after-cancel' });
      expect(nextRes.status).toBe(200);
      expect(nextRes.body.assistantMessage.content).toBe('Follow-up answer');

      // Cancelling an already-COMPLETED request never changes it to CANCELLED
      const cancelDone = await request(app).post('/api/chat/cancel').set('Cookie', aliceCookie).send({ requestId: 'req-after-cancel' });
      expect(cancelDone.status).toBe(200);
      expect(cancelDone.body.status).toBe('COMPLETED');
      expect(cancelDone.body.cancelled).toBe(false);

      ac.abort();
    } finally {
      server.close();
    }
  });

  it('prevents overlapping concurrent sends in the same session and scrubs provider secrets on error', async () => {
    let release;
    tutorMock.mockImplementationOnce(() => new Promise((r) => { release = () => r({ answer: 'First', citations: [] }); }));

    const server = app.listen(0);
    const port = server.address().port;
    try {
      const p1 = fetch(`http://127.0.0.1:${port}/api/chat/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Cookie: aliceCookie },
        body: JSON.stringify({ documentId: docAlice.id, question: 'First Q', requestId: 'req-dup-1' }),
      }).then((r) => r.text());

      await delay(50);
      const conflictRes = await request(app)
        .post('/api/chat/messages')
        .set('Cookie', aliceCookie)
        .send({ documentId: docAlice.id, sessionId: db.sessions[0].id, question: 'Second Q', stream: false, requestId: 'req-dup-2' });
      expect(conflictRes.status).toBe(409);

      release();
      await p1;

      // Scrub secret from error event & roll back dangling user message
      tutorMock.mockRejectedValueOnce(new AiProviderError('Auth failed for key sk-supersecretkey1234567890', { kind: 'auth', status: 401 }));
      const errRes = await request(app)
        .post('/api/chat/messages')
        .set('Cookie', aliceCookie)
        .set('Accept', 'text/event-stream')
        .send({ documentId: docAlice.id, sessionId: db.sessions[0].id, question: 'Fail Q', requestId: 'req-err-1' });
      expect(errRes.status).toBe(200);
      expect(errRes.text).toContain('event: error');
      expect(errRes.text).not.toContain('sk-supersecretkey1234567890');
      expect(db.messages.some((m) => m.content === 'Fail Q')).toBe(false);
    } finally {
      server.close();
    }
  });
});
