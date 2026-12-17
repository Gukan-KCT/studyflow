import { refreshAchievements } from './achievements.js';
import { syncActivity } from './activity.js';
import { ITEMS, ITEM_BY_KEY, SLOTS, companionFor, resolveEquipped } from './catalog.js';
import { DAILY_GROWTH_CAP, growthHistory, growthSummary, growthTotals } from './growth.js';
import { refreshMissions } from './missions.js';
import { DAILY_CAPS, dayKeyOf, levelFor, treeFor } from './rules.js';

export const publicProfile = (p) => ({
  xp: p.xp, coins: p.coins, timezone: p.timezone, companionEnabled: p.companionEnabled, companionName: p.companionName,
  leaderboardOptIn: p.leaderboardOptIn, nickname: p.nickname, avatar: p.avatar,
});

/** Everything the tree page needs, after paying for any new activity. Inside withProfile(). */
export async function buildOverview(tx, profile) {
  const { userId } = profile;
  await syncActivity(tx, profile);
  const missions = await refreshMissions(tx, profile);
  const totals = await growthTotals(tx, userId);
  const tree = treeFor(totals.xp, totals);
  const achievements = await refreshAchievements(tx, profile, { tree, totals });
  const today = dayKeyOf(new Date(), profile.timezone);
  const [byType, growth, history] = await Promise.all([
    tx.xpEvent.groupBy({ by: ['sourceType'], where: { userId, dayKey: today }, _sum: { xp: true } }),
    growthSummary(tx, profile, tree, totals),
    growthHistory(tx, userId, { limit: 5 }),
  ]);
  const earned = Object.fromEntries(byType.map((r) => [r.sourceType, r._sum.xp ?? 0]));
  const level = levelFor(profile.xp);
  return {
    profile: publicProfile(profile),
    level,
    tree,
    growth,
    companion: companionFor(level.level),
    equipped: resolveEquipped(profile.equipped),
    streak: achievements.streak,
    missions,
    today: {
      date: today,
      xp: Object.values(earned).reduce((a, b) => a + b, 0),
      limits: [
        { type: 'TASK', earned: growth.today, cap: DAILY_GROWTH_CAP },
        ...Object.entries(DAILY_CAPS).map(([type, cap]) => ({ type, earned: earned[type] ?? 0, cap })),
      ],
    },
    achievements: achievements.list,
    history,
  };
}

export async function buildShop(tx, profile) {
  const { userId } = profile;
  const [owned, history] = await Promise.all([
    tx.ownedItem.findMany({ where: { userId }, select: { itemKey: true } }),
    tx.coinTransaction.findMany({
      where: { userId }, orderBy: { createdAt: 'desc' }, take: 20,
      select: { id: true, amount: true, reason: true, sourceKey: true, createdAt: true },
    }),
  ]);
  const have = new Set(owned.map((o) => o.itemKey));
  return {
    coins: profile.coins,
    level: levelFor(profile.xp).level,
    equipped: resolveEquipped(profile.equipped),
    slots: Object.entries(SLOTS).map(([key, { label }]) => ({
      key, label, items: ITEMS.filter((i) => i.slot === key).map((i) => ({ ...i, owned: i.price === 0 || have.has(i.key) })),
    })),
    history: history.map(({ sourceKey, ...h }) => ({ ...h, item: h.reason === 'PURCHASE' ? (ITEM_BY_KEY.get(sourceKey)?.name ?? null) : null })),
  };
}
