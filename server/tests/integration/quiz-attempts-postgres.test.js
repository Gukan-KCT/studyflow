import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { assertTestDatabaseSafe } from '../helpers/dbIsolation.js';

const URL = process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/studyflow_test';
assertTestDatabaseSafe(URL);
const db = new PrismaClient({ datasources: { db: { url: URL } }, log: [] });
vi.mock('../../src/lib/prisma.js', () => ({ prisma: db, waitForDatabase: vi.fn() }));

const { issueSessionToken, COOKIE_NAME } = await import('../../src/middleware/auth.js');
const { createApp } = await import('../../src/app.js');

describe('Integration — quiz attempts in PostgreSQL', () => {
  let user = null;
  let quiz;
  let call;

  beforeAll(async () => {
    try {
      await db.$queryRaw`SELECT 1`;
    } catch {
      console.warn('[postgres-integration] Isolated test DB not accessible. Tests will be skipped.');
      return;
    }
    user = await db.user.create({ data: { email: `quiz-${Date.now()}@studyflow.test`, passwordHash: 'x' } });
    quiz = await db.quiz.create({
      data: {
        userId: user.id,
        title: 'Quiz',
        questions: { create: [{ idx: 0, type: 'MCQ', prompt: 'Pick', options: ['A', 'B'], correctIndex: 1 }] },
      },
      include: { questions: true },
    });
    const app = createApp();
    const cookie = `${COOKIE_NAME}=${issueSessionToken(user)}`;
    call = (method, url, body) => request(app)[method](`/api${url}`).set('Cookie', cookie).send(body);
  });

  afterAll(async () => {
    if (user) await db.user.deleteMany({ where: { id: user.id } });
    await db.$disconnect();
  });

  it('keeps the last score visible when a newer attempt is unfinished', async () => {
    if (!user) return;
    const { attempt } = (await call('post', `/quizzes/${quiz.id}/attempts`)).body;
    await call('post', `/attempts/${attempt.id}/submit`, { answers: { [quiz.questions[0].id]: '1' } });
    await call('post', `/quizzes/${quiz.id}/attempts`); // started, never submitted

    const listed = (await call('get', '/quizzes')).body.quizzes[0];
    expect(listed.lastScore).toBe(100);
    expect(listed._count.attempts).toBe(1);

    const { attempts } = (await call('get', `/quizzes/${quiz.id}/attempts`)).body;
    expect(attempts.map((a) => a.id)).toEqual([attempt.id]);
  });
});
//
