import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { assertTestDatabaseSafe } from '../helpers/dbIsolation.js';

// The tree, its reward ledger and the pages around it, against real PostgreSQL
// and through the real HTTP API. Only the AI provider is replaced.
const URL = process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/studyflow_test';
assertTestDatabaseSafe(URL);
const db = new PrismaClient({ datasources: { db: { url: URL } }, log: [] });
const ai = vi.hoisted(() => ({ chat: null }));
vi.mock('../../src/lib/prisma.js', () => ({ prisma: db, waitForDatabase: vi.fn() }));
vi.mock('../../src/services/ai/provider.js', async (original) => ({ ...(await original()), chatCompletion: (...a) => ai.chat(...a) }));
vi.mock('../../src/services/ai/config.js', async (original) => ({ ...(await original()), resolveAiConfig: async () => ({ model: 'mock', baseUrl: 'http://mock', apiKey: 'k' }) }));

const { issueSessionToken, COOKIE_NAME } = await import('../../src/middleware/auth.js');
const { createApp } = await import('../../src/app.js');

const DAY = 86_400_000;
const stamp = Date.now();
let ready = false;
let app;
let n = 0;

async function makeUser() {
  const user = await db.user.create({ data: { email: `game-${n++}-${stamp}@studyflow.test`, passwordHash: 'x', name: 'Real Name' } });
  const cookie = `${COOKIE_NAME}=${issueSessionToken(user)}`;
  const call = (method, url, body) => request(app)[method](`/api${url}`).set('Cookie', cookie).send(body);
  const ok = async (method, url, body) => {
    const res = await call(method, url, body);
    expect(res.status, `${method} ${url}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  };
  // Added `agoMs` ago, because tasks ticked off right after adding them count as small ones
  const addTask = async ({ agoMs = 3_600_000, ...data } = {}) => {
    const { task } = await ok('post', '/tasks', { title: `Task ${n++}`, estimatedMinutes: 45, ...data });
    if (agoMs) await db.studyTask.update({ where: { id: task.id }, data: { createdAt: new Date(Date.now() - agoMs) } });
    return task;
  };
  return {
    id: user.id, call, ok, addTask,
    finish: async (data) => { const t = await addTask(data); return { id: t.id, ...(await ok('patch', `/tasks/${t.id}`, { completed: true })) }; },
    overview: () => ok('get', '/game/overview?tz=UTC'),
    addQuiz: () => db.quiz.create({
      data: {
        userId: user.id, title: 'Quiz',
        questions: { create: [0, 1].map((idx) => ({ idx, type: 'MCQ', prompt: 'Pick B', options: ['A', 'B'], correctIndex: 1 })) },
      },
      include: { questions: true },
    }),
  };
}

async function takeQuiz(u, quiz, answers) {
  const { attempt } = await u.ok('post', `/quizzes/${quiz.id}/attempts`);
  await u.ok('post', `/attempts/${attempt.id}/submit`, { answers: Object.fromEntries(quiz.questions.map((q, i) => [q.id, answers[i]])) });
}

/** The running totals must always equal the rows they summarise. */
async function expectBalanced(userId) {
  const [p, xp, coins] = await Promise.all([
    db.gameProfile.findUnique({ where: { userId } }),
    db.xpEvent.aggregate({ where: { userId }, _sum: { xp: true } }),
    db.coinTransaction.aggregate({ where: { userId }, _sum: { amount: true } }),
  ]);
  expect(p.xp).toBe(xp._sum.xp ?? 0);
  expect(p.coins).toBe(coins._sum.amount ?? 0);
  expect(p.coins).toBeGreaterThanOrEqual(0);
}

const test = (name, fn) => it(name, async () => { if (ready) await fn(); });

describe('Integration — productivity game', () => {
  beforeAll(async () => {
    try {
      await db.$queryRaw`SELECT 1 FROM "GameProfile" LIMIT 1`;
    } catch {
      console.warn('[postgres-integration] Isolated test DB not accessible. Tests will be skipped.');
      return;
    }
    app = createApp();
    ready = true;
  });

  afterAll(async () => {
    if (ready) await db.user.deleteMany({ where: { email: { endsWith: `-${stamp}@studyflow.test` } } });
    await db.$disconnect();
  });

  const growthOf = async (u) => (await db.xpEvent.aggregate({ where: { userId: u.id }, _sum: { growth: true } }))._sum.growth ?? 0;
  /** Finished tasks of earlier days, as the ledger would hold them. */
  const pastDays = (u, days, growth, { hard = false } = {}) => db.xpEvent.createMany({
    data: Array.from({ length: days }, (_, i) => {
      const at = new Date(Date.now() - (i + 1) * DAY);
      return { userId: u.id, sourceType: 'TASK', sourceKey: `past-${growth}-${i}`, xp: 0, growth, verified: false, dayKey: at.toISOString().slice(0, 10), occurredAt: at, meta: { title: `Past ${i}`, difficulty: hard ? 'HARD' : 'MEDIUM', ...(hard ? { hard } : {}) } };
    }),
  });

  test('grows the tree only when a task is completed, and keeps it after reopening, editing and deleting', async () => {
    const u = await makeUser();
    const t = await u.addTask({ difficulty: 'HARD' });
    await u.ok('post', '/game/focus', { taskId: t.id, minutes: 25 }); // adding and starting give nothing
    expect((await u.overview()).tree).toMatchObject({ stage: 'seed', xp: 0, reached: 0 });

    const done = await u.ok('patch', `/tasks/${t.id}`, { completed: true });
    expect(done.reward).toMatchObject({ growth: 30, xp: 30, tree: 'seed', stageUp: null, milestone: 1, toNext: 10 });
    const before = await u.overview();
    expect(before.tree).toMatchObject({ stage: 'seed', xp: 30, reached: 1 });
    expect(before.growth).toMatchObject({ xp: 30, tasksCompleted: 1, hard: 1, days: 1, today: 30, dailyGoal: { done: 1, target: 3 }, tasksToNext: 1 });
    expect(before.history.entries).toEqual([expect.objectContaining({ growth: 30, total: 30, difficulty: 'HARD', milestone: 1, stage: null, parts: { base: 30, onTime: 0, streak: 0, goal: 0 } })]);

    await u.ok('patch', `/tasks/${t.id}`, { completed: false });
    await u.ok('patch', `/tasks/${t.id}`, { difficulty: 'VERY_HARD', estimatedMinutes: 300 });
    expect((await u.ok('patch', `/tasks/${t.id}`, { completed: true })).reward).toBeNull();
    expect((await u.call('delete', `/tasks/${t.id}`)).status).toBe(204);

    const after = await u.overview();
    expect(after.profile.xp).toBe(before.profile.xp);
    expect(after.tree).toEqual(before.tree);
    expect(await db.studyTask.count({ where: { userId: u.id } })).toBe(0);
    await expectBalanced(u.id);
  });

  test('never grows the tree from quizzes, reviews, focus, quests or streaks alone', async () => {
    const u = await makeUser();
    const quiz = await u.addQuiz();
    await takeQuiz(u, quiz, ['1', '1']);
    const deck = await db.deck.create({ data: { userId: u.id, name: 'D', cards: { create: [{ userId: u.id, front: 'f', back: 'b' }] } }, include: { cards: true } });
    await u.ok('post', '/review/answer', { cardId: deck.cards[0].id, rating: 'GOOD' });
    const { session } = await u.ok('post', '/game/focus', { minutes: 25 });
    await db.focusSession.update({ where: { id: session.id }, data: { startedAt: new Date(Date.now() - 26 * 60_000) } });
    await u.ok('post', `/game/focus/${session.id}/complete`);
    const o = await u.overview();
    expect(o.profile.xp).toBeGreaterThan(0);
    expect(o.missions.daily.some((m) => m.status === 'COMPLETED')).toBe(true);
    expect(o.tree).toMatchObject({ stage: 'seed', xp: 0, reached: 0 });
    expect(o.history.entries).toEqual([]);
  });

  test('gives little for quick ticks and nothing for repeated names', async () => {
    const u = await makeUser();
    const quick = await u.finish({ agoMs: 0, difficulty: 'VERY_HARD', estimatedMinutes: 300 });
    expect(quick.reward).toMatchObject({ growth: 5, note: 'QUICK' });
    expect((await u.finish({ title: 'Read chapter 1', difficulty: 'MEDIUM' })).reward).toMatchObject({ growth: 15, note: null });
    const again = await u.finish({ title: ' read  CHAPTER 1!', difficulty: 'VERY_HARD' });
    expect(again.reward).toMatchObject({ growth: 0, xp: 0, coins: 0, note: 'DUPLICATE' });
    expect((await u.overview()).growth).toMatchObject({ hard: 0, xp: 20 });
  });

  test('limits small tasks and the whole day', async () => {
    const u = await makeUser();
    for (let i = 0; i < 4; i++) await u.finish({ difficulty: 'EASY' });
    expect((await u.finish({ difficulty: 'EASY' })).reward).toMatchObject({ growth: 0, note: 'SMALL_LIMIT', capped: true });
    expect((await u.overview()).growth.dailyGoal.done).toBe(0);
    expect((await u.finish({ difficulty: 'VERY_HARD' })).reward.growth).toBe(50);
    expect((await u.finish({ difficulty: 'VERY_HARD' })).reward.growth).toBe(50);
    expect((await u.finish({ difficulty: 'HARD' })).reward).toMatchObject({ growth: 0, note: 'DAILY_LIMIT' });
    expect(await growthOf(u)).toBe(120);
    await expectBalanced(u.id);
  });

  test('adds the daily goal once, and deadline and streak bonuses to real tasks only', async () => {
    const u = await makeUser();
    await pastDays(u, 5, 15);
    const dueAt = new Date(Date.now() + DAY).toISOString();
    const rewards = [];
    for (let i = 0; i < 4; i++) rewards.push((await u.finish({ difficulty: 'MEDIUM', dueAt })).reward.growth);
    // 15 + 2 before the deadline + 2 for six days in a row (10%), the third also + 10
    expect(rewards).toEqual([19, 19, 29, 19]);
    const { growth } = await u.overview();
    expect(growth.dailyGoal).toMatchObject({ done: 4, target: 3 });
  });

  test('asks for hard tasks and steady days before the later stages', async () => {
    const u = await makeUser();
    await pastDays(u, 12, 100);
    let o = await u.overview();
    expect(o.tree).toMatchObject({ stage: 'young', waiting: true, next: { key: 'growing', needs: [{ key: 'hard', need: 5, have: 0 }, { key: 'days', need: 12, have: 12 }] } });
    await pastDays(u, 5, 1, { hard: true });
    o = await u.overview();
    expect(o.tree).toMatchObject({ stage: 'growing', waiting: false });
    expect(o.achievements.find((a) => a.key === 'growing-roots').earnedAt).toBeTruthy();
    expect(o.missions.weekly[0]).toMatchObject({ key: 'growth' });
  });

  test('grows from a task with a target by new work only, and from one quiz only once', async () => {
    const u = await makeUser();
    const tick = async (t) => (await u.ok('patch', `/tasks/${t.id}`, { completed: true })).reward;
    const target = (n, more) => u.addTask({ agoMs: 0, mode: 'AUTO', metric: 'QUIZZES_COMPLETED', target: n, ...more });
    const quiz = await u.addQuiz();
    await takeQuiz(u, quiz, ['1', '1']);
    // Already done before the task existed
    expect(await tick(await target(1, { trackFrom: new Date(Date.now() - DAY).toISOString() }))).toMatchObject({ growth: 0 });

    const three = [await target(1), await target(1), await target(1)];
    await takeQuiz(u, quiz, ['1', '1']);
    await u.overview();
    expect(await growthOf(u)).toBe(0); // nothing grows before the user ticks
    expect(await db.studyTask.count({ where: { userId: u.id, status: 'COMPLETED' } })).toBe(1);
    expect([await tick(three[0]), await tick(three[1]), await tick(three[2])].map((r) => r.growth)).toEqual([6, 0, 0]);

    const second = await u.addQuiz();
    const pair = await target(2);
    await takeQuiz(u, second, ['1', '1']);
    await takeQuiz(u, second, ['1', '1']);
    expect((await tick(pair)).growth).toBe(0); // the same quiz twice is one quiz of work
    expect(await db.xpEvent.count({ where: { userId: u.id, sourceType: 'AUTO_TASK', xp: { gt: 0 } } })).toBe(0);
    await expectBalanced(u.id);
  });

  test('lets a target be ticked early without growth, and still rewards it once it is reached', async () => {
    const u = await makeUser();
    const t = await u.addTask({ agoMs: 0, mode: 'AUTO', metric: 'QUIZZES_COMPLETED', target: 1 });
    const set = (completed) => u.ok('patch', `/tasks/${t.id}`, { completed });
    expect(await set(true)).toMatchObject({ task: { status: 'COMPLETED', progress: 0 }, reward: { growth: 0, note: 'TARGET' } });
    await u.overview();
    expect(await growthOf(u)).toBe(0);
    await set(false);
    await takeQuiz(u, await u.addQuiz(), ['1', '1']);
    expect((await set(true)).reward).toMatchObject({ growth: 6 });
    await set(false);
    expect((await set(true)).reward).toBeNull();
    await expectBalanced(u.id);
  });

  test('pages through the growth history and stores the estimate', async () => {
    const u = await makeUser();
    await pastDays(u, 25, 10);
    const first = await u.ok('get', '/game/growth');
    expect(first).toMatchObject({ total: 25, nextOffset: 20 });
    expect(first.entries[0].total).toBe(250);
    const rest = await u.ok('get', '/game/growth?offset=20');
    expect(rest.entries).toHaveLength(5);
    expect(rest.nextOffset).toBeNull();
    expect((await u.call('get', '/game/growth?offset=-1')).status).toBe(400);
    const t = await u.addTask({ estimatedMinutes: 90 });
    expect(t.estimatedMinutes).toBe(90);
    expect((await u.ok('patch', `/tasks/${t.id}`, { estimatedMinutes: null })).task.estimatedMinutes).toBeNull();
    expect((await u.call('post', '/tasks', { title: 'x', estimatedMinutes: 0 })).status).toBe(400);
    expect((await u.ok('get', '/tasks')).growthRules.base).toEqual({ EASY: 5, MEDIUM: 15, HARD: 30, VERY_HARD: 50 });
  });

  test('pays once when the same completion arrives many times at once', async () => {
    const u = await makeUser();
    const t = await u.addTask();
    const results = await Promise.all(Array.from({ length: 8 }, () => u.call('patch', `/tasks/${t.id}`, { completed: true })));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body.reward).length).toBe(1);
    expect(await db.xpEvent.count({ where: { userId: u.id, sourceType: 'TASK' } })).toBe(1);
    await expectBalanced(u.id);
  });

  test('caps self-reported task XP per day, also in parallel', async () => {
    const u = await makeUser();
    const tasks = await Promise.all(Array.from({ length: 6 }, () => u.addTask({ difficulty: 'HARD' })));
    await Promise.all(tasks.map((t) => u.ok('patch', `/tasks/${t.id}`, { completed: true })));
    const sum = await db.xpEvent.aggregate({ where: { userId: u.id, sourceType: 'TASK' }, _sum: { xp: true }, _count: { _all: true } });
    expect(sum).toMatchObject({ _sum: { xp: 120 }, _count: { _all: 6 } });
  });

  test('pays a quiz once even when several tasks count it, and retakes only for improvement', async () => {
    const u = await makeUser();
    const quiz = await u.addQuiz();
    const counting = [];
    for (let i = 0; i < 3; i++) counting.push(await u.addTask({ mode: 'AUTO', metric: 'QUIZZES_COMPLETED', target: 1 }));
    const quizTotal = async () => {
      await u.overview();
      return (await db.xpEvent.aggregate({ where: { userId: u.id, sourceType: 'QUIZ' }, _sum: { xp: true } }))._sum.xp;
    };
    await takeQuiz(u, quiz, ['1', '0']);
    const { tasks } = await u.ok('get', '/tasks');
    expect(tasks.map((t) => [t.status, t.progress])).toEqual(Array(3).fill(['PENDING', 1]));
    for (const t of counting) await u.ok('patch', `/tasks/${t.id}`, { completed: true });
    expect(await quizTotal()).toBe(9); // half of 18
    expect((await db.xpEvent.aggregate({ where: { userId: u.id, sourceType: 'AUTO_TASK' }, _sum: { xp: true }, _count: { _all: true } })))
      .toMatchObject({ _sum: { xp: 0 }, _count: { _all: 3 } });
    await takeQuiz(u, quiz, ['1', '1']);
    expect(await quizTotal()).toBe(18);
    await takeQuiz(u, quiz, ['1', '1']);
    expect(await quizTotal()).toBe(18);

    await db.quiz.delete({ where: { id: quiz.id } });
    expect(await quizTotal()).toBe(18);
    await expectBalanced(u.id);
  });

  test('records a quiz by itself, so deleting it at once keeps the XP', async () => {
    const u = await makeUser();
    await u.overview();
    const quiz = await u.addQuiz();
    await takeQuiz(u, quiz, ['1', '1']);
    await vi.waitFor(async () => expect(await db.xpEvent.count({ where: { userId: u.id, sourceType: 'QUIZ' } })).toBe(1), { timeout: 6000, interval: 200 });
  }, 10_000);

  test('does not reward rating the same card again and again', async () => {
    const u = await makeUser();
    const deck = await db.deck.create({ data: { userId: u.id, name: 'D', cards: { create: [{ userId: u.id, front: 'f', back: 'b' }] } }, include: { cards: true } });
    for (let i = 0; i < 5; i++) await u.ok('post', '/review/answer', { cardId: deck.cards[0].id, rating: 'AGAIN' });
    await u.overview();
    expect(await db.xpEvent.findMany({ where: { userId: u.id, sourceType: 'REVIEW' }, select: { xp: true } })).toEqual([{ xp: 2 }]);
  });

  test('credits activity from before this feature on its original day', async () => {
    const u = await makeUser();
    const quiz = await u.addQuiz();
    const finishedAt = new Date(Date.now() - 20 * DAY);
    await db.quizAttempt.create({ data: { userId: u.id, quizId: quiz.id, status: 'COMPLETED', totalQuestions: 10, correctCount: 10, score: 100, finishedAt } });
    const o = await u.overview();
    expect(o.profile.xp).toBe(50);
    expect(o.today.xp).toBe(0);
    const stats = await u.ok('get', '/game/stats');
    expect(stats.days).toEqual([expect.objectContaining({ date: finishedAt.toISOString().slice(0, 10), xp: 50 })]);
    expect(stats.records.bestDay).toMatchObject({ xp: 50 });
  });

  test('creates achievable missions, completes them from real work and pays once', async () => {
    const u = await makeUser();
    const tasks = [await u.addTask({ priority: 'HIGH', dueAt: new Date(Date.now() + DAY).toISOString() }), await u.addTask({ category: 'CODING' }), await u.addTask()];
    const first = await u.overview();
    expect(first.missions.daily).toHaveLength(3);
    for (const t of tasks) await u.ok('patch', `/tasks/${t.id}`, { completed: true });
    const second = await u.overview();
    expect(second.missions.daily.every((m) => m.status === 'COMPLETED')).toBe(true);
    const third = await u.overview();
    expect(third.profile).toEqual(second.profile);
    // 3 missions + the bonus for all of them
    expect(await db.xpEvent.count({ where: { userId: u.id, sourceType: 'MISSION' } })).toBe(4);
    await expectBalanced(u.id);
  });

  test('runs one boss challenge a week, counting only work done after it started', async () => {
    const u = await makeUser();
    await u.finish({ priority: 'HIGH' });
    expect((await u.call('post', '/game/bosses', { key: 'golem' })).status).toBe(400); // no quizzes yet
    const started = await u.ok('post', '/game/bosses', { key: 'dragon' });
    expect(started.missions.boss).toMatchObject({ progress: 0, target: 5, status: 'ACTIVE' });
    expect((await u.call('post', '/game/bosses', { key: 'swarm' })).status).toBe(400);
    for (let i = 0; i < 5; i++) await u.finish({ difficulty: 'HARD' });
    const o = await u.overview();
    expect(o.missions.boss).toMatchObject({ progress: 5, status: 'COMPLETED' });
    expect(o.missions.canStartBoss).toBe(false);
    expect(await db.coinTransaction.count({ where: { userId: u.id, reason: 'BOSS_HALF' } })).toBe(1);
  });

  test('grants an achievement once', async () => {
    const u = await makeUser();
    await u.finish({ difficulty: 'HARD' });
    expect((await u.finish({ difficulty: 'HARD' })).reward).toMatchObject({ tree: 'sprout', stageUp: 'Sprout', milestone: 3 });
    const get = async () => (await u.overview()).achievements.find((a) => a.key === 'first-sprout');
    const first = await get();
    expect(first.earnedAt).toBeTruthy();
    expect(await get()).toEqual(first);
    expect(await db.coinTransaction.count({ where: { userId: u.id, reason: 'ACHIEVEMENT' } })).toBe(1);
  });

  test('sells items for earned coins only, once, and never below zero', async () => {
    const u = await makeUser();
    await u.overview();
    expect((await u.call('post', '/game/shop/buy', { key: 'season:autumn' })).status).toBe(400);
    expect((await u.call('patch', '/game/equipped', { season: 'autumn' })).status).toBe(400);
    expect((await u.call('post', '/game/shop/buy', { key: 'season:nope' })).status).toBe(404);

    await db.coinTransaction.create({ data: { userId: u.id, amount: 60, reason: 'TEST', sourceKey: '1' } });
    await db.gameProfile.update({ where: { userId: u.id }, data: { coins: 60 } });
    const results = await Promise.all(['season:autumn', 'season:autumn', 'season:winter', 'season:spring'].map((key) => u.call('post', '/game/shop/buy', { key })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await db.ownedItem.count({ where: { userId: u.id } })).toBe(1);
    await expectBalanced(u.id);

    const { itemKey } = await db.ownedItem.findFirst({ where: { userId: u.id } });
    const season = itemKey.split(':')[1];
    await u.ok('patch', '/game/equipped', { season });
    expect((await u.overview()).equipped.season).toBe(season);
    expect((await u.call('post', '/game/shop/buy', { key: 'species:golden' })).status).toBe(400); // level lock
  });

  test('sells tree items once, checks level and coins on the server, and switches owned items for free', async () => {
    const a = await makeUser();
    const b = await makeUser();
    await a.overview();
    const give = async (u, coins) => {
      await db.coinTransaction.create({ data: { userId: u.id, amount: coins, reason: 'TEST', sourceKey: `tree-${coins}` } });
      await db.gameProfile.update({ where: { userId: u.id }, data: { coins: { increment: coins } } });
    };
    await give(a, 500);
    // Level locks hold even with enough coins
    for (const key of ['background:night', 'effect:aurora', 'species:golden']) expect((await a.call('post', '/game/shop/buy', { key })).status).toBe(400);
    // Exact prices come off once; a second buy of the same thing is refused
    const twice = await Promise.all([a.call('post', '/game/shop/buy', { key: 'species:maple' }), a.call('post', '/game/shop/buy', { key: 'species:maple' })]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    await a.ok('post', '/game/shop/buy', { key: 'decoration:lanterns' });
    expect((await db.gameProfile.findUnique({ where: { userId: a.id } })).coins).toBe(500 - 80 - 60);
    expect((await a.call('post', '/game/shop/buy', { key: 'decoration:lanterns' })).status).toBe(409);
    await expectBalanced(a.id);
    // Buying does not change what is worn; wearing and swapping back costs nothing
    expect((await a.overview()).equipped).toMatchObject({ species: 'oak', decoration: 'none' });
    await a.ok('patch', '/game/equipped', { species: 'maple', decoration: 'lanterns' });
    await a.ok('patch', '/game/equipped', { species: 'oak' });
    await a.ok('patch', '/game/equipped', { species: 'maple' });
    const after = await a.overview();
    expect(after.equipped).toMatchObject({ species: 'maple', decoration: 'lanterns', outfit: 'student', accessory: 'none' });
    expect(after.profile.coins).toBe(360);
    // Nothing reaches another student
    expect((await b.overview()).equipped).toMatchObject({ species: 'oak', decoration: 'none' });
    expect((await b.call('patch', '/game/equipped', { species: 'maple' })).status).toBe(400);
    expect((await b.call('post', '/game/shop/buy', { key: 'species:maple' })).status).toBe(400); // no coins
  });

  test('saves each student’s companion outfit and colours, unlocking them only through levels, coins and achievements', async () => {
    const a = await makeUser();
    const b = await makeUser();
    const first = await a.overview();
    expect(first.equipped).toMatchObject({ outfit: 'student', hair: 'blue' });
    expect(first.profile.companionName).toBe('Sprig');

    // The wardrobe lists every look with how to get it
    const shop = await a.ok('get', '/game/shop');
    const outfits = shop.slots.find((s) => s.key === 'outfit');
    expect(outfits.companion).toBe(true);
    expect(outfits.items.filter((i) => i.section === 'variants')).toHaveLength(9);
    expect(outfits.items.filter((i) => i.section === 'special')).toHaveLength(4);
    expect(outfits.items.find((i) => i.id === 'student')).toMatchObject({ owned: true, price: 0 });
    expect(outfits.items.find((i) => i.id === 'graduation')).toMatchObject({ owned: false, unlock: expect.stringContaining('Perfect Score') });
    expect(outfits.items.some((i) => 'window' in i)).toBe(false);

    // Locked looks cannot be worn: by level, by coins, by achievement
    expect((await a.call('patch', '/game/equipped', { outfit: 'scholar' })).status).toBe(400);
    expect((await a.call('patch', '/game/equipped', { outfit: 'hoodie' })).status).toBe(400);
    expect((await a.call('patch', '/game/equipped', { outfit: 'graduation' })).status).toBe(400);
    expect((await a.call('patch', '/game/equipped', { hair: 'white' })).status).toBe(400);
    expect((await a.call('patch', '/game/equipped', { outfit: 'pyjamas' })).status).toBe(400);
    expect((await a.call('post', '/game/shop/buy', { key: 'outfit:graduation' })).status).toBe(404); // earned, never sold
    expect((await a.call('post', '/game/shop/buy', { key: 'outfit:wizard' })).status).toBe(400); // level 5 first

    // Free looks are worn and kept; bought ones too
    await a.ok('patch', '/game/equipped', { hair: 'brown' });
    await db.coinTransaction.create({ data: { userId: a.id, amount: 40, reason: 'TEST', sourceKey: 'outfit' } });
    await db.gameProfile.update({ where: { userId: a.id }, data: { coins: { increment: 40 } } });
    await a.ok('post', '/game/shop/buy', { key: 'outfit:hoodie' });
    const worn = await a.ok('patch', '/game/equipped', { outfit: 'hoodie' });
    expect(worn.equipped).toMatchObject({ outfit: 'hoodie', hair: 'brown' });
    await expectBalanced(a.id);

    // Achievements unlock special looks for good
    await db.userAchievement.create({ data: { userId: a.id, key: 'perfect-score' } });
    await a.ok('patch', '/game/equipped', { outfit: 'graduation' });
    const after = await a.overview();
    expect(after.equipped).toMatchObject({ outfit: 'graduation', hair: 'brown' });
    expect(after.level).toEqual(first.level);
    expect(after.companion).toEqual(first.companion);
    expect(after.profile.companionName).toBe('Sprig');
    expect((await db.gameProfile.findUnique({ where: { userId: a.id } })).equipped).toMatchObject({ outfit: 'graduation', hair: 'brown' });

    // Another student is not affected, and cannot wear what only the first one owns
    expect((await b.overview()).equipped).toMatchObject({ outfit: 'student', hair: 'blue' });
    expect((await b.call('patch', '/game/equipped', { outfit: 'hoodie' })).status).toBe(400);
    expect((await b.call('patch', '/game/equipped', { outfit: 'graduation' })).status).toBe(400);
  });

  test('rewards a focus session only after its time has really passed', async () => {
    const u = await makeUser();
    const task = await u.addTask({ title: 'Essay' });
    const { session } = await u.ok('post', '/game/focus', { taskId: task.id, minutes: 25 });
    expect((await u.call('post', '/game/focus', { minutes: 25 })).status).toBe(400);
    expect((await u.call('post', `/game/focus/${session.id}/complete`, { elapsed: 9999 })).status).toBe(400);
    await db.focusSession.update({ where: { id: session.id }, data: { startedAt: new Date(Date.now() - 26 * 60_000) } });
    const done = await Promise.all([1, 2, 3].map(() => u.ok('post', `/game/focus/${session.id}/complete`)));
    expect(done.filter((d) => d.reward?.xp === 10)).toHaveLength(1);
    expect((await u.ok('get', '/game/focus')).totals).toEqual({ sessions: 1, minutes: 25 });

    const second = (await u.ok('post', '/game/focus', { minutes: 10 })).session;
    expect((await u.ok('post', `/game/focus/${second.id}/cancel`)).session.status).toBe('CANCELLED');
    const left = (await u.ok('post', '/game/focus', { minutes: 10 })).session;
    await db.focusSession.update({ where: { id: left.id }, data: { startedAt: new Date(Date.now() - DAY) } });
    expect((await u.ok('get', '/game/focus')).active).toBeNull();
    expect((await u.call('post', `/game/focus/${left.id}/complete`)).status).toBe(400);
    expect((await u.call('post', '/game/focus', { minutes: 1 })).status).toBe(400);
    await expectBalanced(u.id);
  });

  test('keeps students out of each other\'s data', async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    const task = await a.addTask();
    const { session } = await a.ok('post', '/game/focus', { minutes: 10 });
    expect((await b.call('patch', `/tasks/${task.id}`, { completed: true })).status).toBe(404);
    expect((await b.call('delete', `/tasks/${task.id}`)).status).toBe(404);
    expect((await b.call('post', `/game/focus/${session.id}/complete`)).status).toBe(404);
    expect((await b.call('post', `/game/focus/${session.id}/cancel`)).status).toBe(404);
    expect((await b.call('post', '/game/focus', { taskId: task.id, minutes: 10 })).status).toBe(404);
    expect((await b.overview()).profile.xp).toBe(0);
    for (const [m, url] of [['get', 'overview'], ['get', 'growth'], ['get', 'shop'], ['get', 'stats'], ['get', 'focus'], ['get', 'leaderboard'], ['get', 'coach'], ['post', 'bosses'], ['post', 'shop/buy'], ['patch', 'profile'], ['post', 'coach/breakdown']]) {
      expect((await request(app)[m](`/api/game/${url}`)).status, url).toBe(401);
    }
  });

  test('shows only students who joined, without private details', async () => {
    const [a, b, hidden] = [await makeUser(), await makeUser(), await makeUser()];
    for (const u of [a, b, hidden]) await u.finish({ title: 'Secret plan' });
    expect(await a.ok('get', '/game/leaderboard')).not.toHaveProperty('entries');
    expect((await a.call('patch', '/game/profile', { leaderboardOptIn: true })).status).toBe(400);
    await a.ok('patch', '/game/profile', { leaderboardOptIn: true, nickname: `Ann ${stamp}`, avatar: 'star' });
    expect((await b.call('patch', '/game/profile', { leaderboardOptIn: true, nickname: `ann ${stamp}` })).status).toBe(409);
    expect((await b.call('patch', '/game/profile', { nickname: '<b>x</b>' })).status).toBe(400);
    expect((await b.call('patch', '/game/profile', { xp: 99999 })).status).toBe(400);
    await b.ok('patch', '/game/profile', { leaderboardOptIn: true, nickname: `Bo ${stamp}` });

    const board = await a.ok('get', '/game/leaderboard?period=month');
    const names = board.entries.map((e) => e.nickname);
    expect(names).toEqual(expect.arrayContaining([`Ann ${stamp}`, `Bo ${stamp}`]));
    expect(board.me).toMatchObject({ isMe: true, nickname: `Ann ${stamp}` });
    expect(Object.keys(board.entries[0]).sort()).toEqual(['activeDays', 'avatar', 'challenges', 'isMe', 'level', 'movement', 'nickname', 'rank', 'xp']);
    const text = JSON.stringify(board);
    for (const secret of ['studyflow.test', 'Real Name', 'Secret plan', b.id, hidden.id]) expect(text).not.toContain(secret);

    await a.ok('patch', '/game/profile', { leaderboardOptIn: false });
    expect((await b.ok('get', '/game/leaderboard')).entries.map((e) => e.nickname)).not.toContain(`Ann ${stamp}`);
  });

  test('gives advice without AI, and reuses an AI breakdown', async () => {
    const u = await makeUser();
    await u.addTask({ title: 'Later' });
    await u.addTask({ title: 'Soon', dueAt: new Date(Date.now() + DAY / 2).toISOString() });
    expect((await u.ok('get', '/game/coach')).next.title).toBe('Soon');

    ai.chat = vi.fn(async () => ({ text: '{"steps":[{"title":"Read the brief","difficulty":"EASY","priority":"HIGH","dueInDays":1},{"title":"Write a draft","difficulty":"odd","dueInDays":40}]}' }));
    const body = { title: 'Write the essay', dueAt: new Date(Date.now() + 5 * DAY).toISOString() };
    const { steps } = await u.ok('post', '/game/coach/breakdown', body);
    expect(steps).toEqual([
      { title: 'Read the brief', difficulty: 'EASY', priority: 'HIGH', dueInDays: 1 },
      { title: 'Write a draft', difficulty: 'MEDIUM', priority: 'MEDIUM', dueInDays: 5 },
    ]);
    await u.ok('post', '/game/coach/breakdown', body);
    expect(ai.chat).toHaveBeenCalledTimes(1);
    ai.chat = vi.fn(async () => ({ text: 'Sorry, no.' }));
    expect((await u.call('post', '/game/coach/breakdown', { title: 'Another one' })).status).toBe(502);
  });
});
