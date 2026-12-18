import { Router } from 'express';
import { z } from 'zod';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { syncActivity } from '../services/game/activity.js';
import { AVATARS, ITEM_BY_KEY, SLOTS, onSale, ownsItem } from '../services/game/catalog.js';
import { buildInsights, suggestBreakdown } from '../services/game/coach.js';
import { FOCUS_TITLE_MAX, cleanFocusTitle, finishFocus, focusOverview, publicSession, startFocus } from '../services/game/focus.js';
import { growthHistory } from '../services/game/growth.js';
import { buildOverview, buildShop, ownership, publicProfile } from '../services/game/index.js';
import { buildLeaderboard } from '../services/game/leaderboard.js';
import { moveCoins, withProfile } from '../services/game/ledger.js';
import { MISSIONS, bossOptions, startBoss } from '../services/game/missions.js';
import { MAX_FOCUS_MINUTES, MIN_FOCUS_MINUTES, levelFor } from '../services/game/rules.js';
import { buildStats } from '../services/game/stats.js';

/**
 * Productivity game: tree, missions, shop, focus, statistics, leaderboard.
 * Every handler works only on req.user's own data. Rewards are never taken from
 * the request: clients report what happened, the services decide what it pays.
 */
export const gameRouter = Router();
gameRouter.use('/game', attachUser, requireAuth);

const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json(await fn(req));
  } catch (err) {
    next(err);
  }
};
const idParam = z.object({ id: z.string().uuid() });

gameRouter.get('/game/overview', handle((req) => {
  const { tz } = z.object({ tz: z.string().max(64).optional() }).parse(req.query);
  return withProfile(req.user.id, buildOverview, { tz });
}));

gameRouter.get('/game/growth', handle((req) => {
  const { offset } = z.object({ offset: z.coerce.number().int().min(0).max(1_000_000).default(0) }).parse(req.query);
  return withProfile(req.user.id, (tx) => growthHistory(tx, req.user.id, { offset }));
}));

gameRouter.get('/game/bosses', handle((req) => withProfile(req.user.id, async (tx) => ({ bosses: await bossOptions(tx, req.user.id) }))));

gameRouter.post('/game/bosses', handle((req) => {
  const { key } = z.object({ key: z.enum(Object.keys(MISSIONS.BOSS)) }).parse(req.body ?? {});
  return withProfile(req.user.id, async (tx, profile) => {
    await startBoss(tx, profile, key);
    return buildOverview(tx, profile);
  });
}, 201));

/* ── Shop and appearance ─────────────────────────────────────────────────── */

gameRouter.get('/game/shop', handle((req) => withProfile(req.user.id, buildShop)));

gameRouter.post('/game/shop/buy', handle((req) => {
  const { key } = z.object({ key: z.string().max(60) }).parse(req.body ?? {});
  const item = ITEM_BY_KEY.get(key);
  if (!item || item.price === 0) throw notFound('Item not found');
  return withProfile(req.user.id, async (tx, profile) => {
    const { userId } = profile;
    if (await tx.ownedItem.count({ where: { userId, itemKey: key } })) throw conflict('You already own this item');
    if (levelFor(profile.xp).level < item.minLevel) throw badRequest(`This item unlocks at level ${item.minLevel}`);
    if (!onSale(item)) throw badRequest('This item is not available right now');
    if (profile.coins < item.price) throw badRequest(`You need ${item.price - profile.coins} more coins for this item`);
    await tx.ownedItem.create({ data: { userId, itemKey: key, price: item.price } });
    await moveCoins(tx, profile, { amount: -item.price, reason: 'PURCHASE', sourceKey: key });
    return buildShop(tx, profile);
  });
}));

const equippedSchema = z.object(Object.fromEntries(Object.keys(SLOTS).map((s) => [s, z.string().max(40).optional()]))).strict();

gameRouter.patch('/game/equipped', handle((req) => {
  const choice = equippedSchema.parse(req.body ?? {});
  return withProfile(req.user.id, async (tx, profile) => {
    const { userId } = profile;
    const own = await ownership(tx, profile);
    for (const [slot, id] of Object.entries(choice)) {
      const item = ITEM_BY_KEY.get(`${slot}:${id}`);
      if (!item) throw badRequest('Unknown item');
      if (!ownsItem(item, own)) throw badRequest(item.price > 0 ? 'You do not own this item yet' : 'This item is still locked');
    }
    Object.assign(profile, await tx.gameProfile.update({ where: { userId }, data: { equipped: { ...profile.equipped, ...choice } } }));
    return buildShop(tx, profile);
  });
}));

const profileSchema = z.object({
  companionEnabled: z.boolean().optional(),
  companionName: z.string().trim().min(1, 'Give your companion a name').max(24).optional(),
  leaderboardOptIn: z.boolean().optional(),
  nickname: z.string().trim().min(2, 'Use at least 2 characters').max(24)
    .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u, 'Use letters, numbers, spaces, dots and dashes only').optional(),
  avatar: z.enum(AVATARS).optional(),
}).strict();

gameRouter.patch('/game/profile', handle((req) => {
  const data = profileSchema.parse(req.body ?? {});
  return withProfile(req.user.id, async (tx, profile) => {
    const { userId } = profile;
    if (data.nickname) {
      const taken = await tx.gameProfile.count({ where: { nickname: { equals: data.nickname, mode: 'insensitive' }, userId: { not: userId } } });
      if (taken) throw conflict('This nickname is taken');
    }
    if (data.leaderboardOptIn && !(data.nickname ?? profile.nickname)) throw badRequest('Choose a nickname to join the leaderboard');
    return { profile: publicProfile(await tx.gameProfile.update({ where: { userId }, data })) };
  });
}));

/* ── Focus sessions ──────────────────────────────────────────────────────── */

gameRouter.get('/game/focus', handle((req) => withProfile(req.user.id, (tx) => focusOverview(tx, req.user.id))));

gameRouter.post('/game/focus', handle(async (req) => {
  const data = z.object({
    taskId: z.string().uuid().nullish(),
    // Anything the student is focusing on, in their own words
    title: z.string().nullish().transform((v) => cleanFocusTitle(v))
      .refine((v) => v == null || v.length <= FOCUS_TITLE_MAX, { message: `Keep the session name to ${FOCUS_TITLE_MAX} characters or fewer.` }),
    minutes: z.number().int().min(MIN_FOCUS_MINUTES).max(MAX_FOCUS_MINUTES),
  }).parse(req.body ?? {});
  return { session: publicSession(await withProfile(req.user.id, (tx, profile) => startFocus(tx, profile, data))), serverNow: new Date() };
}, 201));

const endFocus = (cancel) => handle(async (req) => {
  const { id } = idParam.parse(req.params);
  const { session, paid } = await withProfile(req.user.id, (tx, profile) => finishFocus(tx, profile, id, { cancel }));
  return { session: publicSession(session), reward: paid && { xp: paid.xp, coins: paid.coins, capped: paid.capped } };
});
gameRouter.post('/game/focus/:id/complete', endFocus(false));
gameRouter.post('/game/focus/:id/cancel', endFocus(true));

/* ── Statistics, leaderboard, coach ──────────────────────────────────────── */

gameRouter.get('/game/stats', handle((req) => withProfile(req.user.id, async (tx, profile) => {
  await syncActivity(tx, profile);
  return buildStats(tx, profile);
})));

gameRouter.get('/game/leaderboard', handle(async (req) => {
  const { period } = z.object({ period: z.enum(['week', 'month']).default('week') }).parse(req.query);
  const me = await withProfile(req.user.id, async (tx, profile) => {
    await syncActivity(tx, profile);
    return profile;
  });
  const base = { joined: me.leaderboardOptIn, profile: publicProfile(me), avatars: AVATARS };
  // Seeing others requires being visible yourself
  return me.leaderboardOptIn ? { ...base, ...(await buildLeaderboard(me, period)) } : base;
}));

gameRouter.get('/game/coach', handle((req) => withProfile(req.user.id, async (tx, profile) => {
  await syncActivity(tx, profile);
  return buildInsights(tx, profile);
})));

gameRouter.post('/game/coach/breakdown', aiLimiter, handle(async (req) => {
  const data = z.object({
    title: z.string().trim().min(3).max(200),
    description: z.string().trim().max(1000).nullish(),
    dueAt: z.string().datetime({ offset: true }).nullish(),
  }).parse(req.body ?? {});
  return { steps: await suggestBreakdown({ userId: req.user.id, ...data }) };
}));
