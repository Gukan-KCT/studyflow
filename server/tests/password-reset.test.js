import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { createHash } from 'node:crypto';

/* An in-memory stand-in for the two tables the reset flow touches. */
const db = { users: [], tokens: [] };
const cmp = (value, cond) => {
  if (cond === null) return value == null;
  if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
    const v = value instanceof Date ? value.getTime() : value;
    const at = (d) => (d instanceof Date ? d.getTime() : d);
    if ('gte' in cond && !(v >= at(cond.gte))) return false;
    if ('gt' in cond && !(v > at(cond.gt))) return false;
    if ('lt' in cond && !(v < at(cond.lt))) return false;
    return true;
  }
  return value === cond;
};
const matches = (row, where = {}) => Object.entries(where).every(([k, cond]) => (k === 'OR' ? cond.some((w) => matches(row, w)) : cmp(row[k], cond)));
const pick = (row, select) => (row && select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : row);

vi.mock('../src/lib/prisma.js', () => {
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
    user: {
      findUnique: vi.fn(async ({ where, select }) => pick(db.users.find((u) => (where.id ? u.id === where.id : u.email === where.email)) ?? null, select)),
      create: vi.fn(async ({ data }) => { const u = { id: `u${db.users.length + 1}`, createdAt: new Date(), name: null, passwordChangedAt: null, ...data }; db.users.push(u); return u; }),
      update: vi.fn(async ({ where, data }) => { const u = db.users.find((x) => x.id === where.id); Object.assign(u, data); return u; }),
    },
    passwordResetToken: {
      findMany: vi.fn(async ({ where, orderBy, select }) => {
        const rows = db.tokens.filter((t) => matches(t, where));
        if (orderBy?.createdAt === 'desc') rows.sort((a, b) => b.createdAt - a.createdAt);
        return rows.map((r) => pick(r, select));
      }),
      findUnique: vi.fn(async ({ where, select }) => pick(db.tokens.find((t) => t.tokenHash === where.tokenHash) ?? null, select)),
      create: vi.fn(async ({ data }) => { const t = { id: `t${db.tokens.length + 1}-${Math.random()}`, createdAt: new Date(), usedAt: null, ...data }; db.tokens.push(t); return t; }),
      updateMany: vi.fn(async ({ where, data }) => { const rows = db.tokens.filter((t) => matches(t, where)); rows.forEach((r) => Object.assign(r, data)); return { count: rows.length }; }),
      deleteMany: vi.fn(async ({ where }) => { const before = db.tokens.length; db.tokens = db.tokens.filter((t) => !matches(t, where)); return { count: before - db.tokens.length }; }),
    },
  };
  prisma.$transaction = vi.fn(async (arg) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg)));
  return { prisma };
});
vi.mock('../src/services/mailer.js', () => ({ sendMail: vi.fn(async () => ({ via: 'smtp' })) }));

const { createApp } = await import('../src/app.js');
const { prisma } = await import('../src/lib/prisma.js');
const { sendMail } = await import('../src/services/mailer.js');
const { config } = await import('../src/config.js');
const { COOKIE_NAME } = await import('../src/middleware/auth.js');
const { RESET_REQUESTED_MESSAGE } = await import('../src/routes/auth.js');
const { MAX_PER_HOUR, hashResetToken, newResetToken, requestPasswordReset } = await import('../src/services/auth/passwordReset.js');

const app = createApp();
const sha = (s) => createHash('sha256').update(s).digest('hex');
const OLD = 'old-password-1';
const NEW = 'brand-new-password-2';
const tokenFrom = (mail) => mail.text.match(/reset-password#token=([A-Za-z0-9_-]+)/)[1];
const cookieAt = (user, iat) => `${COOKIE_NAME}=${jwt.sign({ sub: user.id, email: user.email, iat }, config.jwtSecret, { expiresIn: '7d', issuer: 'studyflow' })}`;

async function addUser(email = 'ada@example.com', password = OLD) {
  return prisma.user.create({ data: { email, name: 'Ada', passwordHash: await bcrypt.hash(password, 4) } });
}
/** Asks for a link through the API and returns the token the email carried. */
async function askForLink(email = 'ada@example.com') {
  const calls = sendMail.mock.calls.length;
  const res = await request(app).post('/api/auth/forgot-password').send({ email });
  expect(res.status).toBe(202);
  await vi.waitFor(() => expect(sendMail.mock.calls.length).toBe(calls + 1));
  return tokenFrom(sendMail.mock.calls.at(-1)[0]);
}
const tick = () => new Promise((r) => setTimeout(r, 30));

beforeEach(() => {
  db.users = [];
  db.tokens = [];
  vi.clearAllMocks();
});

describe('reset tokens', () => {
  it('are 256 random bits, URL-safe, all different, and stored only as a SHA-256 hash', () => {
    const seen = new Set();
    for (let i = 0; i < 200; i += 1) {
      const { token, tokenHash } = newResetToken();
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(token, 'base64url')).toHaveLength(32);
      expect(tokenHash).toBe(sha(token));
      expect(tokenHash).not.toContain(token);
      seen.add(token);
    }
    expect(seen.size).toBe(200);
    expect(hashResetToken('abc')).toBe(sha('abc'));
  });
});

describe('POST /api/auth/forgot-password', () => {
  it('rejects an address that is not an email', async () => {
    for (const email of ['', 'not-an-email', 'a@', '@b.com', 'x'.repeat(330) + '@a.io']) {
      const res = await request(app).post('/api/auth/forgot-password').send({ email });
      expect(res.status).toBe(400);
    }
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('answers a registered and an unknown address in exactly the same way', async () => {
    await addUser();
    const known = await request(app).post('/api/auth/forgot-password').send({ email: '  ADA@example.com ' });
    const unknown = await request(app).post('/api/auth/forgot-password').send({ email: 'nobody@example.com' });
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(known.body).toEqual(unknown.body);
    expect(known.body).toEqual({ ok: true, message: RESET_REQUESTED_MESSAGE });
    expect(Object.keys(known.headers).filter((h) => h.startsWith('set-cookie'))).toEqual([]);
    await vi.waitFor(() => expect(sendMail).toHaveBeenCalledTimes(1));
    await tick();
    expect(sendMail).toHaveBeenCalledTimes(1); // nothing for the unknown address
    expect(sendMail.mock.calls[0][0].to).toBe('ada@example.com');
  });

  it('emails a one-time link to the app, storing only the hash of its token, with an expiry', async () => {
    const user = await addUser();
    const before = Date.now();
    const token = await askForLink();
    const mail = sendMail.mock.calls[0][0];
    expect(mail.subject).toMatch(/reset/i);
    expect(mail.text).toContain(`${config.appUrl.replace(/\/+$/, '')}/reset-password#token=${token}`);
    expect(mail.html).toContain(token);
    expect(db.tokens).toHaveLength(1);
    const row = db.tokens[0];
    expect(row.userId).toBe(user.id);
    expect(row.tokenHash).toBe(sha(token));
    expect(JSON.stringify(db.tokens)).not.toContain(token);
    expect(row.expiresAt.getTime() - before).toBeGreaterThan(config.passwordResetTtlMs - 5000);
    expect(row.expiresAt.getTime() - before).toBeLessThanOrEqual(config.passwordResetTtlMs + 5000);
  });

  it('does not send another link within a minute, nor more than three an hour, and only the newest link works', async () => {
    const user = await addUser();
    const t0 = new Date('2026-12-18T10:00:00Z');
    const send = vi.fn(async () => ({ via: 'smtp' }));
    expect((await requestPasswordReset(user.email, { now: t0, send })).outcome).toBe('sent');
    db.tokens.at(-1).createdAt = t0;
    expect((await requestPasswordReset(user.email, { now: new Date(t0.getTime() + 30_000), send })).outcome).toBe('throttled');
    for (let i = 1; i < MAX_PER_HOUR; i += 1) {
      const at = new Date(t0.getTime() + i * 5 * 60_000);
      expect((await requestPasswordReset(user.email, { now: at, send })).outcome).toBe('sent');
      db.tokens.at(-1).createdAt = at;
    }
    // earlier unused links were retired each time a new one was sent
    expect(db.tokens).toHaveLength(1);
    // a used link would also count toward the hourly limit; three in the hour already
    db.tokens.push({ id: 'x1', userId: user.id, tokenHash: 'h1', createdAt: new Date(t0.getTime() + 1000), expiresAt: t0, usedAt: t0 });
    db.tokens.push({ id: 'x2', userId: user.id, tokenHash: 'h2', createdAt: new Date(t0.getTime() + 2000), expiresAt: t0, usedAt: t0 });
    expect((await requestPasswordReset(user.email, { now: new Date(t0.getTime() + 40 * 60_000), send })).outcome).toBe('throttled');
    expect((await requestPasswordReset(user.email, { now: new Date(t0.getTime() + 2 * 60 * 60_000), send })).outcome).toBe('sent');
    expect(send).toHaveBeenCalledTimes(MAX_PER_HOUR + 1);
  });

  it('never writes the token to the console', async () => {
    await addUser();
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const token = await askForLink();
    await request(app).post('/api/auth/reset-password/check').send({ token });
    await request(app).post('/api/auth/reset-password').send({ token, password: NEW });
    await request(app).post('/api/auth/reset-password').send({ token, password: NEW });
    const printed = spies.flatMap((s) => s.mock.calls.flat().map(String)).join('\n');
    spies.forEach((s) => s.mockRestore());
    expect(printed).not.toContain(token);
    expect(printed).not.toContain(NEW);
  });

  it('still answers the same when sending the email fails, and logs only the failure', async () => {
    await addUser();
    sendMail.mockRejectedValueOnce(Object.assign(new Error('Invalid login'), { code: 'EAUTH' }));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await request(app).post('/api/auth/forgot-password').send({ email: 'ada@example.com' });
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls[0][0]).toContain('EAUTH');
    spy.mockRestore();
  });
});

describe('opening and using the link', () => {
  it('accepts a fresh link, and rejects a made-up, malformed, expired or used one with the reason', async () => {
    await addUser();
    const token = await askForLink();
    expect((await request(app).post('/api/auth/reset-password/check').send({ token })).status).toBe(200);

    const reason = async (t) => {
      const res = await request(app).post('/api/auth/reset-password/check').send({ token: t });
      expect(res.status).toBe(400);
      return res.body.error.details?.reason;
    };
    expect(await reason(newResetToken().token)).toBe('invalid');
    expect(await reason('short')).toBe('invalid');
    expect(await reason(`${token.slice(0, 42)}!`)).toBe('invalid');
    expect((await request(app).post('/api/auth/reset-password/check').send({})).status).toBe(400);

    db.tokens[0].expiresAt = new Date(Date.now() - 1000);
    expect(await reason(token)).toBe('expired');
    const expired = await request(app).post('/api/auth/reset-password').send({ token, password: NEW });
    expect(expired.status).toBe(400);
    expect(expired.body.error.details.reason).toBe('expired');
    expect(await bcrypt.compare(OLD, db.users[0].passwordHash)).toBe(true);

    db.tokens[0].expiresAt = new Date(Date.now() + 60_000);
    db.tokens[0].usedAt = new Date();
    expect(await reason(token)).toBe('used');
  });

  it('checks the new password before using up the link', async () => {
    await addUser();
    const token = await askForLink();
    for (const password of ['', 'short', 'x'.repeat(201)]) {
      const res = await request(app).post('/api/auth/reset-password').send({ token, password });
      expect(res.status).toBe(400);
    }
    expect(db.tokens[0].usedAt).toBeNull();
    expect(await bcrypt.compare(OLD, db.users[0].passwordHash)).toBe(true);
  });

  it('sets a bcrypt hash of the new password, uses up the link, and the link never works again', async () => {
    await addUser();
    const token = await askForLink();
    const res = await request(app).post('/api/auth/reset-password').send({ token, password: NEW });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    const user = db.users[0];
    expect(user.passwordHash).not.toContain(NEW);
    expect(user.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(await bcrypt.compare(NEW, user.passwordHash)).toBe(true);
    expect(await bcrypt.compare(OLD, user.passwordHash)).toBe(false);
    expect(user.passwordChangedAt).toBeInstanceOf(Date);
    expect(db.tokens[0].usedAt).toBeInstanceOf(Date);
    expect(res.headers['set-cookie']?.join(';')).toMatch(new RegExp(`${COOKIE_NAME}=;`));

    const again = await request(app).post('/api/auth/reset-password').send({ token, password: 'another-password-3' });
    expect(again.status).toBe(400);
    expect(again.body.error.details.reason).toBe('used');
    expect(await bcrypt.compare(NEW, db.users[0].passwordHash)).toBe(true);
  });

  it('lets only one of two requests racing with the same link succeed', async () => {
    await addUser();
    const token = await askForLink();
    const [a, b] = await Promise.all([
      request(app).post('/api/auth/reset-password').send({ token, password: 'first-racer-pass' }),
      request(app).post('/api/auth/reset-password').send({ token, password: 'second-racer-pass' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 400]);
  });

  it('signs in with the new password only, and signs out sessions from before the reset', async () => {
    const user = await addUser();
    const oldSession = cookieAt(user, Math.floor(Date.now() / 1000) - 120);
    expect((await request(app).get('/api/auth/me').set('Cookie', oldSession)).status).toBe(200);

    const token = await askForLink();
    expect((await request(app).post('/api/auth/reset-password').send({ token, password: NEW })).status).toBe(200);

    expect((await request(app).get('/api/auth/me').set('Cookie', oldSession)).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: 'ada@example.com', password: OLD })).status).toBe(401);
    const login = await request(app).post('/api/auth/login').send({ email: 'ada@example.com', password: NEW });
    expect(login.status).toBe(200);
    const fresh = login.headers['set-cookie'][0].split(';')[0];
    const me = await request(app).get('/api/auth/me').set('Cookie', fresh);
    expect(me.status).toBe(200);
    expect(me.body.user).toEqual(expect.objectContaining({ id: user.id, email: 'ada@example.com' }));
    expect(me.body.user).not.toHaveProperty('passwordChangedAt');
  });
});

describe('registration and sign-in keep working', () => {
  it('registers with a bcrypt-hashed password and signs in with it', async () => {
    const reg = await request(app).post('/api/auth/register').send({ email: 'new@example.com', password: 'a-good-password' });
    expect(reg.status).toBe(201);
    expect(db.users[0].passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect((await request(app).post('/api/auth/register').send({ email: 'new@example.com', password: 'a-good-password' })).status).toBe(409);
    expect((await request(app).post('/api/auth/register').send({ email: 'x@example.com', password: 'short' })).status).toBe(400);
    expect((await request(app).post('/api/auth/login').send({ email: 'new@example.com', password: 'a-good-password' })).status).toBe(200);
    expect((await request(app).post('/api/auth/login').send({ email: 'new@example.com', password: 'wrong-password' })).status).toBe(401);
  });
});
