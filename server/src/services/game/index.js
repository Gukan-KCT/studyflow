import { refreshAchievements } from './achievements.js';
import { syncActivity } from './activity.js';
import { ACHIEVEMENTS } from './achievements.js';
import { ITEMS, ITEM_BY_KEY, SLOTS, companionFor, onSale, ownsItem, resolveEquipped } from './catalog.js';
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

/** What the student owns: bought items, plus their level and achievements for free unlocks. */
export async function ownership(tx, profile) {
  const { userId } = profile;
  const [bought, earned] = await Promise.all([
    tx.ownedItem.findMany({ where: { userId }, select: { itemKey: true } }),
    tx.userAchievement.findMany({ where: { userId }, select: { key: true } }),
  ]);
  return { level: levelFor(profile.xp).level, bought: new Set(bought.map((o) => o.itemKey)), earned: new Set(earned.map((e) => e.key)) };
}

const ACHIEVEMENT_NAME = new Map(ACHIEVEMENTS.map((a) => [a.key, a]));

/** How a locked item is unlocked, in words. */
function unlockText(item) {
  const a = item.achievement && ACHIEVEMENT_NAME.get(item.achievement);
  if (a) return `Earn “${a.name}”: ${a.description.replace(/\.$/, '')}`;
  if (item.price > 0) return item.minLevel > 1 ? `Level ${item.minLevel}, then ${item.price} coins` : `${item.price} coins`;
  return `Reach level ${item.minLevel}`;
}

export async function buildShop(tx, profile) {
  const { userId } = profile;
  const [own, history] = await Promise.all([
    ownership(tx, profile),
    tx.coinTransaction.findMany({
      where: { userId }, orderBy: { createdAt: 'desc' }, take: 20,
      select: { id: true, amount: true, reason: true, sourceKey: true, createdAt: true },
    }),
  ]);
  return {
    coins: profile.coins,
    level: own.level,
    equipped: resolveEquipped(profile.equipped),
    slots: Object.entries(SLOTS).map(([key, { label, companion = false }]) => ({
      key, label, companion,
      items: ITEMS.filter((i) => i.slot === key).map(({ window, ...i }) => ({
        ...i, owned: ownsItem(i, own), onSale: onSale({ window }), unlock: unlockText(i),
      })),
    })),
    history: history.map(({ sourceKey, ...h }) => ({ ...h, item: h.reason === 'PURCHASE' ? (ITEM_BY_KEY.get(sourceKey)?.name ?? null) : null })),
  };
}
