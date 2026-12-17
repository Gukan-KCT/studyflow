import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { issueSessionToken, COOKIE_NAME } from '../src/middleware/auth.js';

process.env.NODE_ENV = 'test';

const user1 = { id: '00000000-0000-0000-0000-000000000001', email: 'alice@example.com' };
const user2 = { id: '00000000-0000-0000-0000-000000000002', email: 'bob@example.com' };
const doc1 = {
  id: '11111111-1111-1111-1111-111111111111',
  userId: user1.id,
  title: 'Alice Document',
  status: 'READY',
  fileExt: 'pdf',
};

let decksDb = [];
let cardsDb = [];
let quizzesDb = [];
let jobsDb = [];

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
    deck: {
      findMany: vi.fn(async ({ where }) => {
        return decksDb.filter((d) => {
          if (where.userId && d.userId !== where.userId) return false;
          if (where.documentId && d.documentId !== where.documentId) return false;
          return true;
        }).map((d) => ({
          ...d,
          _count: { cards: cardsDb.filter((c) => c.deckId === d.id).length },
        }));
      }),
      findUnique: vi.fn(async ({ where, select }) => {
        const d = decksDb.find((item) => item.id === where.id);
        if (!d) return null;
        if (select?.cards) {
          return {
            ...d,
            cards: cardsDb.filter((c) => c.deckId === d.id),
            _count: { cards: cardsDb.filter((c) => c.deckId === d.id).length },
          };
        }
        return d;
      }),
    },
    flashcard: {
      groupBy: vi.fn(async ({ where }) => {
        const matching = cardsDb.filter((c) => {
          if (where.userId && c.userId !== where.userId) return false;
          if (where.dueAt?.lte && new Date(c.dueAt) > where.dueAt.lte) return false;
          return true;
        });
        const counts = {};
        for (const c of matching) {
          counts[c.deckId] = (counts[c.deckId] || 0) + 1;
        }
        return Object.entries(counts).map(([deckId, count]) => ({
          deckId,
          _count: { _all: count },
        }));
      }),
      count: vi.fn(async ({ where }) => {
        return cardsDb.filter((c) => {
          if (where.userId && c.userId !== where.userId) return false;
          if (where.dueAt?.lte && new Date(c.dueAt) > where.dueAt.lte) return false;
          return true;
        }).length;
      }),
    },
    quiz: {
      findMany: vi.fn(async ({ where }) => {
        return quizzesDb.filter((q) => {
          if (where.userId && q.userId !== where.userId) return false;
          if (where.documentId && q.documentId !== where.documentId) return false;
          return true;
        }).map((q) => ({
          ...q,
          _count: { questions: q.questions?.length ?? 0, attempts: q.attempts?.length ?? 0 },
          lastScore: q.attempts?.[0]?.score ?? null,
        }));
      }),
      findUnique: vi.fn(async ({ where }) => {
        const q = quizzesDb.find((item) => item.id === where.id);
        if (!q) return null;
        return {
          ...q,
          _count: { questions: q.questions?.length ?? 0, attempts: q.attempts?.length ?? 0 },
        };
      }),
    },
    generationJob: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async ({ where }) => {
        return jobsDb.filter((j) => {
          if (where.userId && j.userId !== where.userId) return false;
          if (where.documentId && j.documentId !== where.documentId) return false;
          if (where.status?.in && !where.status.in.includes(j.status)) return false;
          return true;
        });
      }),
      update: vi.fn(async ({ where, data }) => {
        const idx = jobsDb.findIndex((j) => j.id === where.id);
        if (idx !== -1) {
          jobsDb[idx] = { ...jobsDb[idx], ...data, updatedAt: new Date() };
          return jobsDb[idx];
        }
        return null;
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (let i = 0; i < jobsDb.length; i++) {
          if (where.status && jobsDb[i].status !== where.status) continue;
          jobsDb[i] = { ...jobsDb[i], ...data, updatedAt: new Date() };
          count++;
        }
        return { count };
      }),
    },
  },
  waitForDatabase: vi.fn(),
}));

const { createApp } = await import('../src/app.js');
const app = createApp();
const tokenAlice = issueSessionToken(user1);
const tokenBob = issueSessionToken(user2);

beforeEach(() => {
  decksDb = [];
  cardsDb = [];
  quizzesDb = [];
  jobsDb = [];
});

describe('StudyFlow Tabs & Generation Tests', () => {
  describe('1. Flashcards load correctly when records exist', () => {
    it('returns 200 and the list of decks with card counts and due counts', async () => {
      decksDb = [
        {
          id: 'deck-1111-1111',
          userId: user1.id,
          documentId: doc1.id,
          name: 'Core Multithreading Concepts',
          description: 'Key definitions',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      cardsDb = [
        {
          id: 'card-1',
          deckId: 'deck-1111-1111',
          userId: user1.id,
          front: 'What is a Thread?',
          back: 'A lightweight sub-process',
          dueAt: new Date(Date.now() - 60_000), // due
        },
        {
          id: 'card-2',
          deckId: 'deck-1111-1111',
          userId: user1.id,
          front: 'What is deadlock?',
          back: 'Two threads waiting on each other',
          dueAt: new Date(Date.now() + 86400_000), // not due
        },
      ];

      const res = await request(app)
        .get(`/api/decks?documentId=${doc1.id}`)
        .set('Cookie', [`${COOKIE_NAME}=${tokenAlice}`]);

      expect(res.status).toBe(200);
      expect(res.body.decks).toHaveLength(1);
      expect(res.body.decks[0].name).toBe('Core Multithreading Concepts');
      expect(res.body.decks[0]._count.cards).toBe(2);
      expect(res.body.decks[0].dueCount).toBe(1);
    });

    it('returns deck details with all cards when requested by id', async () => {
      decksDb = [
        {
          id: 'deck-1111-1111',
          userId: user1.id,
          documentId: doc1.id,
          name: 'Core Multithreading Concepts',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];
      cardsDb = [
        {
          id: 'card-1',
          deckId: 'deck-1111-1111',
          userId: user1.id,
          front: 'What is a Thread?',
          back: 'A lightweight sub-process',
          tags: ['concurrency'],
          ease: 2.5,
          intervalDays: 1,
          repetitions: 1,
          dueAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];

      const res = await request(app)
        .get('/api/decks/deck-1111-1111')
        .set('Cookie', [`${COOKIE_NAME}=${tokenAlice}`]);

      expect(res.status).toBe(200);
      expect(res.body.deck.id).toBe('deck-1111-1111');
      expect(res.body.deck.cards).toHaveLength(1);
      expect(res.body.deck.cards[0].front).toBe('What is a Thread?');
    });
  });

  describe('2. Flashcards show a meaningful empty state when no records exist', () => {
    it('returns 200 with an empty decks array rather than an error or null', async () => {
      const res = await request(app)
        .get(`/api/decks?documentId=${doc1.id}`)
        .set('Cookie', [`${COOKIE_NAME}=${tokenAlice}`]);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ decks: [] });
    });
  });

  describe('3. Quizzes load correctly when records exist', () => {
    it('returns 200 and quizzes list with question count and last score', async () => {
      quizzesDb = [
        {
          id: 'quiz-1111-1111',
          userId: user1.id,
          documentId: doc1.id,
          title: 'Java Concurrency Mastery Quiz',
          questions: [
            { id: 'q1', prompt: 'Which keyword creates a synchronized block in Java?' },
            { id: 'q2', prompt: 'What state is a thread in during sleep()?' },
          ],
          attempts: [{ id: 'att-1', score: 85, status: 'COMPLETED' }],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];

      const res = await request(app)
        .get(`/api/quizzes?documentId=${doc1.id}`)
        .set('Cookie', [`${COOKIE_NAME}=${tokenAlice}`]);

      expect(res.status).toBe(200);
      expect(res.body.quizzes).toHaveLength(1);
      expect(res.body.quizzes[0].title).toBe('Java Concurrency Mastery Quiz');
      expect(res.body.quizzes[0]._count.questions).toBe(2);
      expect(res.body.quizzes[0].lastScore).toBe(85);
    });

    it('returns quiz runner questions without exposing answers pre-submission', async () => {
      quizzesDb = [
        {
          id: 'quiz-1111-1111',
          userId: user1.id,
          documentId: doc1.id,
          title: 'Java Concurrency Mastery Quiz',
          questions: [
            {
              id: 'q1',
              type: 'MCQ',
              prompt: 'Which keyword creates synchronization in Java?',
              options: ['lock', 'synchronized', 'volatile', 'atomic'],
              correctIndex: 1, // Must be stripped in public questions
              explanation: 'synchronized keyword provides mutual exclusion',
            },
          ],
          attempts: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];

      const res = await request(app)
        .get('/api/quizzes/quiz-1111-1111')
        .set('Cookie', [`${COOKIE_NAME}=${tokenAlice}`]);

      expect(res.status).toBe(200);
      expect(res.body.quiz.questions[0].prompt).toBe('Which keyword creates synchronization in Java?');
      expect(res.body.quiz.questions[0].options).toHaveLength(4);
      // Ensure answer key is not leaked pre-submission
      expect(res.body.quiz.questions[0].correctIndex).toBeUndefined();
    });
  });

  describe('4. Quizzes show a meaningful empty state when no records exist', () => {
    it('returns 200 with an empty quizzes array', async () => {
      const res = await request(app)
        .get(`/api/quizzes?documentId=${doc1.id}`)
        .set('Cookie', [`${COOKIE_NAME}=${tokenAlice}`]);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ quizzes: [] });
    });
  });

  describe('5. API errors do not result in blank pages or exposed credentials', () => {
    it('returns 404 with a sanitized message when non-existent deck is requested', async () => {
      const res = await request(app)
        .get('/api/decks/00000000-0000-0000-0000-000000000099')
        .set('Cookie', [`${COOKIE_NAME}=${tokenAlice}`]);

      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Deck not found');
      // No internal stack trace or database connection strings leaked
      expect(res.body.stack).toBeUndefined();
    });

    it('returns 404 when user tries to access another user’s deck', async () => {
      decksDb = [
        {
          id: 'deck-bob-only',
          userId: user2.id,
          documentId: doc1.id,
          name: 'Bob Secret Deck',
        },
      ];

      const res = await request(app)
        .get('/api/decks/deck-bob-only')
        .set('Cookie', [`${COOKIE_NAME}=${tokenAlice}`]);

      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Deck not found');
    });
  });

  describe('6. Background job indicator handles running, completed, and failed states', () => {
    it('retrieves active jobs for document and user with current progress stages', async () => {
      jobsDb = [
        {
          id: 'job-1',
          userId: user1.id,
          documentId: doc1.id,
          type: 'SUMMARY_COMPACT',
          status: 'RUNNING',
          progress: { stage: 'Summarizing batch 4 of 5', percent: 80 },
          createdAt: new Date(),
        },
        {
          id: 'job-2',
          userId: user1.id,
          documentId: doc1.id,
          type: 'FLASHCARDS',
          status: 'COMPLETED',
          progress: { stage: 'Complete', percent: 100 },
          createdAt: new Date(),
        },
      ];

      const res = await request(app)
        .get(`/api/jobs?documentId=${doc1.id}`)
        .set('Cookie', [`${COOKIE_NAME}=${tokenAlice}`]);

      expect(res.status).toBe(200);
      expect(res.body.jobs).toHaveLength(2);
      expect(res.body.jobs[0].status).toBe('RUNNING');
      expect(res.body.jobs[0].progress.stage).toBe('Summarizing batch 4 of 5');
      expect(res.body.jobs[1].status).toBe('COMPLETED');
    });
  });

  describe('7. Safe recovery of stale jobs without regenerating completed batches', () => {
    it('reconciles interrupted running jobs on startup to QUEUED preserving checkpoints', async () => {
      const { reconcileOnStartup } = await import('../src/services/jobQueue.js');
      jobsDb = [
        {
          id: 'job-stale-1',
          status: 'RUNNING',
          progress: { stage: 'Summarizing batch 4 of 5', percent: 80 },
        },
      ];

      await reconcileOnStartup();
      expect(jobsDb[0].status).toBe('QUEUED');
      expect(jobsDb[0].progress.percent).toBe(80);
      expect(jobsDb[0].progress.stage).toContain('Resuming');
    });
  });
});
//
