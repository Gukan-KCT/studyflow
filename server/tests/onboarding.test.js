import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { cleanOnboarding, mergeOnboarding } from '../src/services/onboarding.js';
import { createTestSessionCookie } from './helpers/authHelper.js';

// One user in memory: no database is touched
const db = { user: null };
vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
    user: {
      findUnique: vi.fn(async ({ where, select }) => {
        if (!db.user || where.id !== db.user.id) return null;
        if (select?.onboarding) return { onboarding: db.user.onboarding };
        const { id, email, name, createdAt } = db.user;
        return { id, email, name, createdAt };
      }),
      update: vi.fn(async ({ where, data }) => {
        if (where.id !== db.user?.id) throw new Error('not found');
        Object.assign(db.user, data);
        return db.user;
      }),
    },
  },
}));

const { createApp } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');

const T1 = '2026-12-18T09:00:00.000Z';
const T2 = '2026-12-18T10:00:00.000Z';

describe('Onboarding progress: merging', () => {
  it('keeps the first time something happened, and a finished page stays finished', () => {
    const a = { startedAt: T1, skippedAt: null, completedAt: null, tabs: { library: { done: true }, review: { step: 'review-header', at: 5 } } };
    const b = { startedAt: T2, skippedAt: T2, tabs: { library: { step: 'library-upload', at: 99 }, review: { step: 'review-decks', at: 7 } } };
    expect(mergeOnboarding(a, b)).toEqual({
      startedAt: T1,
      skippedAt: T2,
      completedAt: null,
      tabs: { library: { done: true }, review: { step: 'review-decks', at: 7 } },
    });
    // The other way round gives the same answer
    expect(mergeOnboarding(b, a)).toEqual(mergeOnboarding(a, b));
  });

  it('starts from nothing and ignores stored values the schema does not allow', () => {
    expect(mergeOnboarding(null, { tabs: { usage: { step: 'usage-stats', at: 1 } } })).toEqual({
      startedAt: null, skippedAt: null, completedAt: null, tabs: { usage: { step: 'usage-stats', at: 1 } },
    });
    expect(cleanOnboarding({ tabs: { 'Not A Key': { done: true } } })).toBeNull();
    expect(cleanOnboarding('broken')).toBeNull();
    expect(cleanOnboarding(null)).toBeNull();
  });
});

describe('Onboarding progress: API', () => {
  const app = createApp();
  const me = { id: '0b5f7f9e-1111-4c4c-9a9a-123456789abc', email: 'guide@studyflow.local', name: 'Guide', createdAt: new Date(T1) };
  const cookie = createTestSessionCookie(me);

  beforeEach(() => {
    vi.clearAllMocks();
    db.user = { ...me, onboarding: null };
  });

  it('needs a session', async () => {
    const res = await request(app).put('/api/auth/onboarding').send({ startedAt: T1 });
    expect(res.status).toBe(401);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('sends the saved progress with the signed-in user, null for a new student', async () => {
    let res = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: me.id, email: me.email, onboarding: null });

    db.user.onboarding = { startedAt: T1, tabs: { dashboard: { done: true } } };
    res = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(res.body.user.onboarding).toEqual({ startedAt: T1, tabs: { dashboard: { done: true } } });
    expect(res.body.user).not.toHaveProperty('passwordHash');
  });

  it('merges what is sent into what is stored, so another tab or device loses nothing', async () => {
    db.user.onboarding = { startedAt: T1, skippedAt: null, completedAt: null, tabs: { library: { done: true } } };
    const res = await request(app)
      .put('/api/auth/onboarding')
      .set('Cookie', cookie)
      .send({ startedAt: T2, tabs: { library: { step: 'library-docs', at: 50 }, tutor: { step: 'tutor-ask', at: 60 } } });
    expect(res.status).toBe(200);
    expect(res.body.onboarding).toEqual({
      startedAt: T1,
      skippedAt: null,
      completedAt: null,
      tabs: { library: { done: true }, tutor: { step: 'tutor-ask', at: 60 } },
    });
    expect(db.user.onboarding).toEqual(res.body.onboarding);
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: me.id }, data: { onboarding: res.body.onboarding } });
  });

  it('keeps a skip once saved', async () => {
    await request(app).put('/api/auth/onboarding').set('Cookie', cookie).send({ skippedAt: T1 });
    const res = await request(app).put('/api/auth/onboarding').set('Cookie', cookie).send({ skippedAt: null, tabs: {} });
    expect(res.body.onboarding.skippedAt).toBe(T1);
  });

  it.each([
    ['an unknown field', { admin: true }],
    ['a bad page name', { tabs: { '../x': { done: true } } }],
    ['a bad step id', { tabs: { review: { step: 'DROP TABLE' } } }],
    ['a bad time', { startedAt: 'yesterday' }],
    ['too many pages', { tabs: Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`tab-${i}`, { done: true }])) }],
  ])('refuses %s without saving anything', async (_label, body) => {
    const res = await request(app).put('/api/auth/onboarding').set('Cookie', cookie).send(body);
    expect(res.status).toBe(400);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});
