import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { issueSessionToken, COOKIE_NAME } from '../src/middleware/auth.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-very-secure-1234567890';
process.env.APP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const userAlice = { id: 'a1111111-1111-4111-a111-111111111111', email: 'alice@test.local' };
const userBob = { id: 'b2222222-2222-4222-b222-222222222222', email: 'bob@test.local' };

let jobsDb = [];

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id === userAlice.id) return userAlice;
        if (where.id === userBob.id) return userBob;
        return null;
      }),
    },
    generationJob: {
      findUnique: vi.fn(async ({ where }) => {
        return jobsDb.find((j) => j.id === where.id) || null;
      }),
    },
  },
}));

const { createApp } = await import('../src/app.js');
const {
  publishJobEvent,
  registerJobSubscriber,
  getJobSnapshot,
  hydrateJobSnapshot,
} = await import('../src/services/jobStream.js');

describe('Job Stream Hub & Route Integration', () => {
  const app = createApp();
  const aliceCookie = `${COOKIE_NAME}=${issueSessionToken(userAlice)}`;
  const bobCookie = `${COOKIE_NAME}=${issueSessionToken(userBob)}`;

  beforeEach(() => {
    jobsDb = [];
  });

  it('rejects unauthenticated requests to /api/jobs/:id/stream with 401', async () => {
    const res = await request(app).get('/api/jobs/some-uuid/stream');
    expect(res.status).toBe(401);
  });

  it('rejects unauthorized requests (cross-user job access) with 403', async () => {
    jobsDb.push({
      id: 'job-alice-123',
      userId: userAlice.id,
      status: 'RUNNING',
    });

    const res = await request(app)
      .get('/api/jobs/job-alice-123/stream')
      .set('Cookie', bobCookie);

    expect(res.status).toBe(403);
  });

  it('returns 404 for non-existent job on /api/jobs/:id/stream', async () => {
    const res = await request(app)
      .get('/api/jobs/missing-job/stream')
      .set('Cookie', aliceCookie);

    expect(res.status).toBe(404);
  });

  it('delivers snapshot and publishes live events to subscriber', () => {
    const jobId = 'job-live-test-001';

    publishJobEvent(jobId, 'job_progress', { stage: 'Initial prep', percent: 10 });
    publishJobEvent(jobId, 'text_delta', { text: 'Hello ' });
    publishJobEvent(jobId, 'text_delta', { text: 'world!' });

    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).toBe('Hello world!');
    expect(snapshot.progress.percent).toBe(10);
  });

  it('replays missed events when Last-Event-ID cursor is provided', () => {
    const jobId = 'job-replay-test-002';

    publishJobEvent(jobId, 'job_progress', { stage: 'Step 1', percent: 20 });
    publishJobEvent(jobId, 'text_delta', { text: 'Part 1' });
    publishJobEvent(jobId, 'job_progress', { stage: 'Step 2', percent: 40 });

    const written = [];
    const mockRes = {
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      write: (data) => written.push(data),
      end: vi.fn(),
      on: vi.fn(),
    };

    // Replay from cursor = 1
    registerJobSubscriber(jobId, mockRes, { headers: { 'last-event-id': '1' }, query: {} });

    // Should have replayed events after ID 1
    const replayed = written.join('');
    expect(replayed).toContain('Part 1');
    expect(replayed).toContain('Step 2');
  });

  it('closing subscriber connection does not affect in-memory snapshot or job state', () => {
    const jobId = 'job-disconnect-test-003';

    let closeHandler;
    const mockRes = {
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
      on: (event, handler) => {
        if (event === 'close') closeHandler = handler;
      },
    };

    registerJobSubscriber(jobId, mockRes, { headers: {}, query: {} });
    publishJobEvent(jobId, 'text_delta', { text: 'Continuing after disconnect' });

    // Simulate client disconnect
    closeHandler?.();

    // Snapshot still retains the accumulated text and job is not cancelled
    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).toContain('Continuing after disconnect');
    expect(snapshot.status).not.toBe('CANCELLED');
  });

  it('hydrates snapshot from database for completed or existing jobs', () => {
    const jobId = 'job-hydrate-004';
    hydrateJobSnapshot({
      id: jobId,
      status: 'RUNNING',
      progress: {
        stage: 'Testing hydration',
        percent: 50,
        partials: [{ questions: [{ prompt: 'Hydrated question?' }] }],
      },
    });

    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.status).toBe('RUNNING');
    expect(snapshot.progress.percent).toBe(50);
    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.items[0].prompt).toBe('Hydrated question?');
  });
});
//
