import { prisma } from '../../lib/prisma.js';
import { taskPricer } from './growth.js';
import { DAILY_CAPS, LEVEL_UP_COINS, coinsForXp, dayKeyOf, isValidTimezone, levelFor } from './rules.js';

const TX = { maxWait: 10_000, timeout: 30_000 };
const DAY_MS = 24 * 60 * 60 * 1000;
const chunk = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

/**
 * Run `fn(tx, profile)` while holding this student's profile row. Every reward,
 * purchase and focus change goes through here, so daily caps and balances are
 * always computed from settled data, even with several tabs open.
 *
 * Creates the profile on first use. The time zone can change at most once a day
 * so that switching zones cannot be used to collect a day's rewards twice.
 */
export function withProfile(userId, fn, { tz, db = prisma } = {}) {
  return db.$transaction(async (tx) => {
    await tx.gameProfile.createMany({
      data: [{ userId, ...(isValidTimezone(tz) ? { timezone: tz, timezoneSetAt: new Date() } : {}) }],
      skipDuplicates: true,
    });
    await tx.$queryRaw`SELECT "id" FROM "GameProfile" WHERE "userId" = ${userId}::uuid FOR UPDATE`;
    let profile = await tx.gameProfile.findUnique({ where: { userId } });
    if (isValidTimezone(tz) && tz !== profile.timezone && (!profile.timezoneSetAt || Date.now() - profile.timezoneSetAt.getTime() > DAY_MS)) {
      profile = await tx.gameProfile.update({ where: { userId }, data: { timezone: tz, timezoneSetAt: new Date() } });
    }
    return fn(tx, profile);
  }, TX);
}

/** Keys from `events` that are already in the ledger, as "TYPE|key". */
async function existingKeys(tx, userId, events) {
  const found = new Set();
  for (const sourceType of new Set(events.map((e) => e.sourceType))) {
    const keys = events.filter((e) => e.sourceType === sourceType).map((e) => e.sourceKey);
    for (const part of chunk(keys, 5000)) {
      const rows = await tx.xpEvent.findMany({ where: { userId, sourceType, sourceKey: { in: part } }, select: { sourceKey: true } });
      for (const r of rows) found.add(`${sourceType}|${r.sourceKey}`);
    }
  }
  return found;
}

/**
 * Add events to the ledger and pay for them. Must run inside withProfile().
 *
 * event: { sourceType, sourceKey, xp, verified, occurredAt, groupKey?, meta?, coins?, task? }
 * - A finished `task` is priced by growth.js and is the only thing that grows the tree.
 * - An event already in the ledger is ignored, so repeating a call pays nothing.
 * - With `groupKey`, `xp` is the full value and only the part above what the
 *   group already earned is paid (better quiz retakes).
 * - Daily caps apply to the day the activity happened. Capped events are still
 *   recorded with 0 XP: they count for statistics and can never be paid later.
 *
 * Updates `profile` in place and returns what was paid.
 */
export async function award(tx, profile, events) {
  const { userId } = profile;
  const result = { xp: 0, growth: 0, note: null, coins: 0, count: 0, levelBefore: levelFor(profile.xp).level, levelAfter: levelFor(profile.xp).level, capped: false };
  if (events.length === 0) return result;

  const known = await existingKeys(tx, userId, events);
  const fresh = [];
  for (const e of [...events].sort((a, b) => new Date(a.occurredAt) - new Date(b.occurredAt))) {
    const id = `${e.sourceType}|${e.sourceKey}`;
    if (known.has(id)) continue;
    known.add(id);
    fresh.push({ ...e, dayKey: dayKeyOf(e.occurredAt, profile.timezone) });
  }
  if (fresh.length === 0) return result;

  const days = [...new Set(fresh.map((e) => e.dayKey))];
  const groups = [...new Set(fresh.map((e) => e.groupKey).filter(Boolean))];
  const usage = new Map();
  for (const part of chunk(days, 5000)) {
    const rows = await tx.xpEvent.groupBy({
      by: ['sourceType', 'dayKey'],
      where: { userId, dayKey: { in: part }, sourceType: { in: Object.keys(DAILY_CAPS) } },
      _sum: { xp: true },
    });
    for (const r of rows) usage.set(`${r.sourceType}|${r.dayKey}`, r._sum.xp ?? 0);
  }
  const groupPaid = new Map();
  for (const part of chunk(groups, 5000)) {
    const rows = await tx.xpEvent.groupBy({ by: ['groupKey'], where: { userId, groupKey: { in: part } }, _sum: { xp: true } });
    for (const r of rows) groupPaid.set(r.groupKey, r._sum.xp ?? 0);
  }

  const taskDays = [...new Set(fresh.filter((e) => e.task).map((e) => e.dayKey))];
  const price = taskDays.length ? await taskPricer(tx, profile, taskDays) : null;

  const rows = [];
  const coinRows = [];
  for (const e of fresh) {
    if (e.task) {
      const { capped, ...priced } = await price(e);
      Object.assign(e, priced);
      result.capped ||= capped;
      result.note = priced.meta.note ?? null;
    }
    let xp = Math.max(0, Math.round(e.xp));
    if (e.groupKey) xp = Math.max(0, xp - (groupPaid.get(e.groupKey) ?? 0));
    const cap = DAILY_CAPS[e.sourceType];
    if (cap != null) {
      const key = `${e.sourceType}|${e.dayKey}`;
      const used = usage.get(key) ?? 0;
      const allowed = Math.min(xp, Math.max(0, cap - used));
      if (allowed < xp) result.capped = true;
      xp = allowed;
      usage.set(key, used + xp);
    }
    if (e.groupKey) groupPaid.set(e.groupKey, (groupPaid.get(e.groupKey) ?? 0) + xp);
    const coins = e.coins ?? coinsForXp(xp);
    rows.push({
      userId, sourceType: e.sourceType, sourceKey: e.sourceKey, groupKey: e.groupKey ?? null, xp, growth: e.growth ?? 0,
      verified: Boolean(e.verified), dayKey: e.dayKey, occurredAt: e.occurredAt, ...(e.meta ? { meta: e.meta } : {}),
    });
    if (coins > 0) coinRows.push({ userId, amount: coins, reason: e.sourceType, sourceKey: e.sourceKey });
    result.xp += xp;
    result.growth += e.growth ?? 0;
    result.count += 1;
  }

  result.levelAfter = levelFor(profile.xp + result.xp).level;
  for (let l = result.levelBefore + 1; l <= result.levelAfter; l++) {
    coinRows.push({ userId, amount: LEVEL_UP_COINS, reason: 'LEVEL_UP', sourceKey: String(l) });
  }
  result.coins = coinRows.reduce((n, c) => n + c.amount, 0);

  // No skipDuplicates: an unexpected duplicate must roll everything back
  // rather than let the totals drift from the ledger.
  for (const part of chunk(rows, 2000)) await tx.xpEvent.createMany({ data: part });
  for (const part of chunk(coinRows, 2000)) await tx.coinTransaction.createMany({ data: part });
  const updated = await tx.gameProfile.update({
    where: { userId },
    data: { xp: { increment: result.xp }, coins: { increment: result.coins } },
  });
  Object.assign(profile, updated);
  return result;
}

/** Add or spend coins without XP. Throws on a repeated (reason, sourceKey). */
export async function moveCoins(tx, profile, { amount, reason, sourceKey }) {
  await tx.coinTransaction.create({ data: { userId: profile.userId, amount, reason, sourceKey } });
  Object.assign(profile, await tx.gameProfile.update({ where: { userId: profile.userId }, data: { coins: { increment: amount } } }));
}
