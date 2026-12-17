import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { assertTestDatabaseSafe } from '../helpers/dbIsolation.js';

// Dashboard to-do tasks against real PostgreSQL, completed through the real
// quiz and flashcard endpoints (MCQ grading is local, so no AI is called).
const URL = process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/studyflow_test';
assertTestDatabaseSafe(URL);
const db = new PrismaClient({ datasources: { db: { url: URL } }, log: [] });
vi.mock('../../src/lib/prisma.js', () => ({ prisma: db, waitForDatabase: vi.fn() }));

const { issueSessionToken, COOKIE_NAME } = await import('../../src/middleware/auth.js');
const { createApp } = await import('../../src/app.js');

const stamp = Date.now();
let ready = false;
let app;
const users = {};

async function makeUser(key) {
  const user = await db.user.create({ data: { email: `tasks-${key}-${stamp}@studyflow.test`, passwordHash: 'x', name: key } });
  const cookie = `${COOKIE_NAME}=${issueSessionToken(user)}`;
  const call = (method, url, body) => request(app)[method](`/api${url}`).set('Cookie', cookie).send(body);
  const quiz = await db.quiz.create({
    data: {
      userId: user.id,
      title: `Quiz for ${key}`,
      questions: { create: [{ idx: 0, type: 'MCQ', prompt: 'Pick B', options: ['A', 'B'], correctIndex: 1 }] },
    },
    include: { questions: true },
  });
  users[key] = { user, call, quiz };
  return users[key];
}

/** Start and submit one attempt through the real quiz API. */
async function completeQuiz({ call, quiz }, answer = '1') {
  const { attempt } = (await call('post', `/quizzes/${quiz.id}/attempts`)).body;
  const res = await call('post', `/attempts/${attempt.id}/submit`, { answers: { [quiz.questions[0].id]: answer } });
  expect(res.status).toBe(200);
  expect(res.body.attempt.status).toBe('COMPLETED');
  return attempt.id;
}

const getTask = async ({ call }, id) => (await call('get', '/tasks')).body.tasks.find((t) => t.id === id);

describe('Integration — Dashboard study tasks', () => {
  beforeAll(async () => {
    try {
      await db.$queryRaw`SELECT 1`;
      await db.$queryRaw`SELECT 1 FROM "StudyTask" LIMIT 1`;
    } catch {
      console.warn('[postgres-integration] Isolated test DB not accessible. Tests will be skipped.');
      return;
    }
    app = createApp();
    await makeUser('alice');
    await makeUser('bob');
    ready = true;
  });

  afterAll(async () => {
    if (ready) await db.user.deleteMany({ where: { email: { endsWith: `-${stamp}@studyflow.test` } } });
    await db.$disconnect();
  });

  it('creates, edits, completes, reopens and deletes a manual task', async () => {
    if (!ready) return;
    const { call } = users.alice;
    const created = await call('post', '/tasks', { title: 'Read chapter 3', priority: 'HIGH', dueAt: new Date(Date.now() + 86400000).toISOString() });
    expect(created.status).toBe(201);
    expect(created.body.task).toMatchObject({ mode: 'MANUAL', status: 'PENDING', category: 'GENERAL', priority: 'HIGH' });
    const id = created.body.task.id;

    const edited = await call('patch', `/tasks/${id}`, { title: 'Read chapter 3 and 4', priority: 'LOW' });
    expect(edited.body.task).toMatchObject({ title: 'Read chapter 3 and 4', priority: 'LOW' });

    const done = await call('patch', `/tasks/${id}`, { completed: true });
    expect(done.body.task.status).toBe('COMPLETED');
    expect(done.body.task.completedAt).toBeTruthy();

    const reopened = await call('patch', `/tasks/${id}`, { completed: false });
    expect(reopened.body.task).toMatchObject({ status: 'PENDING', completedAt: null });

    expect((await call('delete', `/tasks/${id}`)).status).toBe(204);
    expect(await getTask(users.alice, id)).toBeUndefined();
  });

  it('counts real quiz submissions once each, but leaves completing the task to the user', async () => {
    if (!ready) return;
    const alice = users.alice;
    // Activity before the task exists does not count by default
    await completeQuiz(alice);

    const { task } = (await alice.call('post', '/tasks', { title: 'Complete 5 quizzes', mode: 'AUTO', metric: 'QUIZZES_COMPLETED', target: 5 })).body;
    expect(task).toMatchObject({ mode: 'AUTO', category: 'QUIZ', progress: 0, status: 'PENDING' });

    const first = await completeQuiz(alice);
    expect((await getTask(alice, task.id)).progress).toBe(1);

    // Duplicate submit of the same attempt and refreshes do not double count
    await alice.call('post', `/attempts/${first}/submit`, { answers: {} });
    await alice.call('get', '/tasks');
    expect((await getTask(alice, task.id)).progress).toBe(1);

    // Started but never submitted attempts do not count
    await alice.call('post', `/quizzes/${alice.quiz.id}/attempts`);
    expect((await getTask(alice, task.id)).progress).toBe(1);

    for (let i = 0; i < 3; i++) await completeQuiz(alice);
    expect((await getTask(alice, task.id))).toMatchObject({ progress: 4, status: 'PENDING' });

    await completeQuiz(alice);
    // Target reached and passed: still open, on every page that reads tasks
    await completeQuiz(alice);
    await alice.call('get', '/game/overview');
    expect(await getTask(alice, task.id)).toMatchObject({ progress: 5, status: 'PENDING', completedAt: null });
    expect((await alice.call('patch', `/tasks/${task.id}`, { target: 2 })).body.task.status).toBe('PENDING');

    // Only the checkbox completes it, and the choice is saved
    const done = (await alice.call('patch', `/tasks/${task.id}`, { completed: true })).body.task;
    expect(done.status).toBe('COMPLETED');
    expect(done.completedAt).toBeTruthy();
    expect(await db.studyTask.findUnique({ where: { id: task.id } })).toMatchObject({ status: 'COMPLETED' });
    await completeQuiz(alice);
    expect(await getTask(alice, task.id)).toMatchObject({ status: 'COMPLETED', completedAt: done.completedAt });

    // Unticked, it stays unticked although the target is reached
    expect((await alice.call('patch', `/tasks/${task.id}`, { completed: false })).body.task).toMatchObject({ status: 'PENDING', completedAt: null });
    await completeQuiz(alice);
    expect(await getTask(alice, task.id)).toMatchObject({ progress: 2, status: 'PENDING' });
    expect((await alice.call('patch', `/tasks/${task.id}`, { completed: true })).body.task.status).toBe('COMPLETED');
  });

  it("is not affected by another user's activity, and hides tasks from other users", async () => {
    if (!ready) return;
    const { alice, bob } = users;
    const { task } = (await alice.call('post', '/tasks', { title: 'Two quizzes', mode: 'AUTO', metric: 'QUIZZES_COMPLETED', target: 2 })).body;

    await completeQuiz(bob);
    await completeQuiz(bob);
    expect((await getTask(alice, task.id)).progress).toBe(0);

    expect(await getTask(bob, task.id)).toBeUndefined();
    expect((await bob.call('patch', `/tasks/${task.id}`, { title: 'hijack' })).status).toBe(404);
    expect((await bob.call('delete', `/tasks/${task.id}`)).status).toBe(404);
    expect((await getTask(alice, task.id)).title).toBe('Two quizzes');
  });

  it('counts only quizzes that reach the minimum score', async () => {
    if (!ready) return;
    const { alice } = users;
    const { task } = (await alice.call('post', '/tasks', { title: '80%+ twice', mode: 'AUTO', metric: 'QUIZ_SCORE', minScore: 80, target: 2 })).body;
    await completeQuiz(alice, '0'); // wrong answer → 0%
    expect((await getTask(alice, task.id)).progress).toBe(0);
    await completeQuiz(alice, '1'); // 100%
    expect((await getTask(alice, task.id)).progress).toBe(1);
  });

  it('can include earlier activity when tracking starts at an earlier date', async () => {
    if (!ready) return;
    const { bob } = users; // bob completed 2 quizzes earlier in this file
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const { task } = (await bob.call('post', '/tasks', {
      title: 'Two quizzes today', mode: 'AUTO', metric: 'QUIZZES_COMPLETED', target: 2, trackFrom: startOfToday.toISOString(),
    })).body;
    expect(task).toMatchObject({ status: 'PENDING', progress: 2 });

    const future = new Date(Date.now() + 3600_000).toISOString();
    expect((await bob.call('post', '/tasks', { title: 'x', mode: 'AUTO', metric: 'QUIZZES_COMPLETED', target: 1, trackFrom: future })).status).toBe(400);
    expect((await bob.call('post', '/tasks', { title: 'x', mode: 'AUTO', target: 1 })).status).toBe(400);
  });

  it('stops counting deleted quizzes while a task is still pending', async () => {
    if (!ready) return;
    const { alice } = users;
    const spare = await db.quiz.create({
      data: { userId: alice.user.id, title: 'Spare', questions: { create: [{ idx: 0, type: 'MCQ', prompt: 'P', options: ['A', 'B'], correctIndex: 1 }] } },
      include: { questions: true },
    });
    const { task } = (await alice.call('post', '/tasks', { title: 'Ten quizzes', mode: 'AUTO', metric: 'QUIZZES_COMPLETED', target: 10 })).body;
    await completeQuiz({ call: alice.call, quiz: spare });
    expect((await getTask(alice, task.id)).progress).toBe(1);
    expect((await alice.call('delete', `/quizzes/${spare.id}`)).status).toBeLessThan(300);
    expect((await getTask(alice, task.id)).progress).toBe(0);
  });

  it('tracks flashcard reviews made through the review endpoint', async () => {
    if (!ready) return;
    const { alice } = users;
    const deck = await db.deck.create({ data: { userId: alice.user.id, name: 'Deck' } });
    const cards = await Promise.all([1, 2, 3].map((i) => db.flashcard.create({ data: { deckId: deck.id, userId: alice.user.id, front: `F${i}`, back: `B${i}` } })));
    const { task } = (await alice.call('post', '/tasks', { title: 'Review 3 cards', mode: 'AUTO', metric: 'CARDS_REVIEWED', target: 3 })).body;
    for (const card of cards) {
      const res = await alice.call('post', '/review/answer', { cardId: card.id, rating: 'GOOD' });
      expect(res.status).toBeLessThan(300);
    }
    expect(await getTask(alice, task.id)).toMatchObject({ status: 'PENDING', progress: 3 });
  });

  it('builds the learning journey only from the signed-in user’s records', async () => {
    if (!ready) return;
    const { alice, bob } = users;
    const journey = (await alice.call('get', '/dashboard/journey?tz=330')).body;
    const types = new Set(journey.events.map((e) => e.type));
    expect(types.has('QUIZ_COMPLETED')).toBe(true);
    expect(types.has('TASK_COMPLETED')).toBe(true);
    expect(types.has('CARDS_REVIEWED')).toBe(true);
    expect(journey.events.some((e) => e.type === 'MILESTONE' && e.title === 'First quiz completed')).toBe(true);
    const quizEvent = journey.events.find((e) => e.type === 'QUIZ_COMPLETED');
    expect(quizEvent.title).toBe('Quiz for alice');
    expect(journey.events.every((e) => !e.title.includes('bob'))).toBe(true);

    const bobs = (await bob.call('get', '/dashboard/journey')).body.events;
    expect(bobs.every((e) => !e.title.includes('alice'))).toBe(true);
    expect(Array.isArray(journey.recommendations)).toBe(true);
  });
});
//
