import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { issueSessionToken, COOKIE_NAME } from '../src/middleware/auth.js';

process.env.NODE_ENV = 'test';

let jobsDb = [];
const user1 = { id: '00000000-0000-0000-0000-000000000001', email: 'alice@example.com' };
const user2 = { id: '00000000-0000-0000-0000-000000000002', email: 'bob@example.com' };
const doc1 = {
  id: '11111111-1111-1111-1111-111111111111',
  userId: user1.id,
  title: 'Alice Document',
  status: 'READY',
};

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id === user1.id) return user1;
        if (where.id === user2.id) return user2;
        return null;
      }),
    },
    document: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id === doc1.id) return doc1;
        return null;
      }),
    },
    generationJob: {
      create: vi.fn(async ({ data, include }) => {
        const job = {
          id: `00000000-0000-0000-0000-${String(jobsDb.length + 1).padStart(12, '0')}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          startedAt: null,
          completedAt: null,
          error: null,
          result: null,
          ...data,
          document: include?.document ? { id: data.documentId, title: 'Alice Document' } : undefined,
        };
        jobsDb.push(job);
        return job;
      }),
      findUnique: vi.fn(async ({ where, include }) => {
        const found = jobsDb.find((j) => j.id === where.id);
        if (!found) return null;
        return {
          ...found,
          document: include?.document ? { id: found.documentId, title: 'Alice Document' } : undefined,
        };
      }),
      findFirst: vi.fn(async ({ where, include }) => {
        const found = jobsDb.find((j) => {
          if (where.id && j.id !== where.id) return false;
          if (where.userId && j.userId !== where.userId) return false;
          if (where.documentId !== undefined && j.documentId !== where.documentId) return false;
          if (where.type && j.type !== where.type) return false;
          if (where.status) {
            if (typeof where.status === 'string' && j.status !== where.status) return false;
            if (where.status.in && !where.status.in.includes(j.status)) return false;
          }
          return true;
        });
        if (!found) return null;
        return {
          ...found,
          document: include?.document ? { id: found.documentId, title: 'Alice Document' } : undefined,
        };
      }),
      findMany: vi.fn(async ({ where, include }) => {
        return jobsDb
          .filter((j) => {
            if (where?.userId && j.userId !== where.userId) return false;
            if (where?.documentId && j.documentId !== where.documentId) return false;
            if (where?.type && j.type !== where.type) return false;
            if (where?.status) {
              if (typeof where.status === 'string' && j.status !== where.status) return false;
              if (where.status.in && !where.status.in.includes(j.status)) return false;
            }
            return true;
          })
          .map((found) => ({
            ...found,
            document: include?.document ? { id: found.documentId, title: 'Alice Document' } : undefined,
          }));
      }),
      update: vi.fn(async ({ where, data }) => {
        const idx = jobsDb.findIndex((j) => j.id === where.id);
        if (idx === -1) return null;
        jobsDb[idx] = { ...jobsDb[idx], ...data, updatedAt: new Date() };
        return jobsDb[idx];
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (let i = 0; i < jobsDb.length; i++) {
          const j = jobsDb[i];
          if (where.id && j.id !== where.id) continue;
          if (where.userId && j.userId !== where.userId) continue;
          if (where.status) {
            if (typeof where.status === 'string' && j.status !== where.status) continue;
            if (where.status.in && !where.status.in.includes(j.status)) continue;
          }
          jobsDb[i] = { ...j, ...data, updatedAt: new Date() };
          count++;
        }
        return { count };
      }),
    },
    summary: { findMany: vi.fn().mockResolvedValue([]) },
    deck: { findMany: vi.fn().mockResolvedValue([]) },
    quiz: { findMany: vi.fn().mockResolvedValue([]) },
  },
  waitForDatabase: vi.fn(),
}));

let pendingHold = false;
let releaseSummary = null;

vi.mock('../src/services/ai/tasks.js', () => ({
  generateSummary: vi.fn(async ({ signal }) => {
    if (pendingHold) {
      await new Promise((resolve, reject) => {
        releaseSummary = resolve;
        signal?.addEventListener('abort', () => reject(new Error('Generation cancelled by user')));
      });
    }
    return { id: 'sum-1', kind: 'COMPACT' };
  }),
}));
vi.mock('../src/services/ai/flashcards.js', () => ({
  generateFlashcards: vi.fn().mockResolvedValue({ id: 'deck-1', cards: [] }),
}));
vi.mock('../src/services/ai/quiz.js', () => ({
  generateQuiz: vi.fn().mockResolvedValue({ id: 'quiz-1', questions: [] }),
}));

const { createApp } = await import('../src/app.js');
const app = createApp();

const tokenAlice = issueSessionToken(user1);
const tokenBob = issueSessionToken(user2);

beforeEach(() => {
  jobsDb = [];
  pendingHold = false;
  if (releaseSummary) {
    releaseSummary();
    releaseSummary = null;
  }
});

describe('Jobs HTTP API Endpoints', () => {
  it('POST /api/documents/:id/summaries/generate acknowledges with 202 and returns job', async () => {
    const res = await request(app)
      .post(`/api/documents/${doc1.id}/summaries/generate`)
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`)
      .send({ kind: 'COMPACT' });

    expect(res.status).toBe(202);
    expect(res.body.job).toBeDefined();
    expect(res.body.job.type).toBe('SUMMARY_COMPACT');
    expect(res.body.job.status).toBe('QUEUED');
  });

  it('POST /api/documents/:id/decks/generate acknowledges with 202 and returns job', async () => {
    const res = await request(app)
      .post(`/api/documents/${doc1.id}/decks/generate`)
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`)
      .send({ cardCount: 12 });

    expect(res.status).toBe(202);
    expect(res.body.job).toBeDefined();
    expect(res.body.job.type).toBe('FLASHCARDS');
  });

  it('takes any whole number of cards or questions within the limits, and explains the limits otherwise', async () => {
    const post = (path, body) => request(app).post(`/api/documents/${doc1.id}/${path}`).set('Cookie', `${COOKIE_NAME}=${tokenAlice}`).send(body);
    for (const [path, field, max, word] of [['decks/generate', 'cardCount', 50, 'flashcards'], ['quizzes/generate', 'questionCount', 30, 'questions']]) {
      expect((await post(path, { [field]: 1 })).status).toBe(202);
      expect((await post(path, { [field]: 17 })).status).toBe(202); // a custom number, not just a preset
      expect((await post(path, { [field]: max })).status).toBe(202);
      for (const bad of [0, max + 1, 2.5, 'lots']) {
        const res = await post(path, { [field]: bad });
        expect(res.status).toBe(400);
        expect(res.body.error.message).toBe(`Choose a whole number of ${word} from 1 to ${max}.`);
      }
    }
  });

  it('POST /api/documents/:id/quizzes/generate acknowledges with 202 and returns job', async () => {
    const res = await request(app)
      .post(`/api/documents/${doc1.id}/quizzes/generate`)
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`)
      .send({ questionCount: 8 });

    expect(res.status).toBe(202);
    expect(res.body.job).toBeDefined();
    expect(res.body.job.type).toBe('QUIZ');
  });

  it('GET /api/jobs returns active jobs for authenticated user', async () => {
    pendingHold = true;

    await request(app)
      .post(`/api/documents/${doc1.id}/summaries/generate`)
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`)
      .send({ kind: 'COMPACT' });

    const res = await request(app)
      .get('/api/jobs?active=true')
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);

    expect(res.status).toBe(200);
    expect(res.body.jobs.length).toBe(1);
    expect(res.body.jobs[0].type).toBe('SUMMARY_COMPACT');
    expect(['QUEUED', 'RUNNING']).toContain(res.body.jobs[0].status);
  });

  it("GET /api/jobs/:id isolates other users' jobs with 403 Forbidden", async () => {
    const createRes = await request(app)
      .post(`/api/documents/${doc1.id}/summaries/generate`)
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`)
      .send({ kind: 'COMPACT' });

    const jobId = createRes.body.job.id;

    // Bob tries to view Alice's job
    const bobRes = await request(app)
      .get(`/api/jobs/${jobId}`)
      .set('Cookie', `${COOKIE_NAME}=${tokenBob}`);

    expect(bobRes.status).toBe(403);
  });

  it('POST /api/jobs/:id/cancel cancels an active job', async () => {
    pendingHold = true;

    const createRes = await request(app)
      .post(`/api/documents/${doc1.id}/summaries/generate`)
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`)
      .send({ kind: 'COMPACT' });

    const jobId = createRes.body.job.id;

    const cancelRes = await request(app)
      .post(`/api/jobs/${jobId}/cancel`)
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);

    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.job.status).toBe('CANCELLED');
  });
});
//
