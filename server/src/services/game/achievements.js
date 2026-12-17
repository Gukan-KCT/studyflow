import { moveCoins } from './ledger.js';
import { ACHIEVEMENT_COINS, ACTIVE_TYPES, computeStreaks, dayKeyOf } from './rules.js';

/** `value` reads lifetime numbers that never go down, so nothing can be un-earned. */
export const ACHIEVEMENTS = [
  { key: 'first-sprout', name: 'First Sprout', description: 'Grow your seed into a sprout.', icon: 'sprout', goal: 1, value: (s) => s.stage },
  { key: 'ten-milestones', name: 'Steady Grower', description: 'Reach 10 growth milestones.', icon: 'sprout', goal: 10, value: (s) => s.milestones },
  { key: 'growing-roots', name: 'Growing Roots', description: 'Reach the growing tree stage.', icon: 'tree', goal: 4, value: (s) => s.stage },
  { key: 'flourishing-tree', name: 'Flourishing Island', description: 'Grow a fully developed tree.', icon: 'flower', goal: 6, value: (s) => s.stage },
  { key: 'hard-worker', name: 'Hard Worker', description: 'Complete 10 hard or very hard tasks.', icon: 'zap', goal: 10, value: (s) => s.hard },
  { key: 'summit', name: 'Summit', description: 'Complete 5 very hard tasks.', icon: 'mountain', goal: 5, value: (s) => s.veryHard },
  { key: 'daily-goals', name: 'Goal Getter', description: 'Reach your daily task goal on 10 days.', icon: 'target', goal: 10, value: (s) => s.goals },
  { key: 'task-master', name: 'Task Master', description: 'Complete 50 tasks from your list.', icon: 'check', goal: 50, value: (s) => s.tasks },
  { key: 'on-time', name: 'Ahead of Time', description: 'Finish 10 tasks before their deadline.', icon: 'clock', goal: 10, value: (s) => s.onTime },
  { key: 'seven-day-streak', name: 'Seven-Day Streak', description: 'Study on 7 days in a row. One rest day a week is fine.', icon: 'flame', goal: 7, value: (s) => s.longestStreak },
  { key: 'challenge-champion', name: 'Challenge Champion', description: 'Win 5 weekly or boss challenges.', icon: 'trophy', goal: 5, value: (s) => s.challenges },
  { key: 'focus-expert', name: 'Focus Expert', description: 'Finish 20 focus sessions.', icon: 'timer', goal: 20, value: (s) => s.focus },
  { key: 'revision-expert', name: 'Revision Expert', description: 'Review 300 due flashcards.', icon: 'brain', goal: 300, value: (s) => s.reviews },
  { key: 'perfect-score', name: 'Perfect Score', description: 'Score 100% on a quiz.', icon: 'star', goal: 1, value: (s) => s.perfect },
];

/** Grant new achievements. Returns the full list plus the streaks it needed. */
export async function refreshAchievements(tx, profile, { tree, totals }) {
  const { userId } = profile;
  const [veryHard, goals, byType, onTime, perfect, challenges, days, earned] = await Promise.all([
    tx.xpEvent.count({ where: { userId, AND: [{ meta: { path: ['hard'], equals: true } }, { meta: { path: ['difficulty'], equals: 'VERY_HARD' } }] } }),
    tx.xpEvent.count({ where: { userId, meta: { path: ['growth', 'goal'], gt: 0 } } }),
    tx.xpEvent.groupBy({ by: ['sourceType'], where: { userId }, _count: { _all: true } }),
    tx.xpEvent.count({ where: { userId, sourceType: 'TASK', meta: { path: ['beforeDeadline'], equals: true } } }),
    tx.xpEvent.count({ where: { userId, sourceType: 'QUIZ', meta: { path: ['score'], equals: 100 } } }),
    tx.mission.count({ where: { userId, period: { in: ['WEEKLY', 'BOSS'] }, status: 'COMPLETED' } }),
    tx.xpEvent.groupBy({ by: ['dayKey'], where: { userId, sourceType: { in: ACTIVE_TYPES } } }),
    tx.userAchievement.findMany({ where: { userId } }),
  ]);
  const n = Object.fromEntries(byType.map((r) => [r.sourceType, r._count._all]));
  const streak = computeStreaks(days.map((d) => d.dayKey), dayKeyOf(new Date(), profile.timezone));
  const stats = {
    stage: tree.index, milestones: tree.reached, hard: totals.hard, veryHard, goals, tasks: n.TASK ?? 0, focus: n.FOCUS ?? 0, reviews: n.REVIEW ?? 0,
    onTime, perfect, challenges, longestStreak: streak.longest.days,
  };

  const earnedAt = new Map(earned.map((e) => [e.key, e.earnedAt]));
  for (const a of ACHIEVEMENTS) {
    if (earnedAt.has(a.key) || a.value(stats) < a.goal) continue;
    const row = await tx.userAchievement.create({ data: { userId, key: a.key } });
    await moveCoins(tx, profile, { amount: ACHIEVEMENT_COINS, reason: 'ACHIEVEMENT', sourceKey: a.key });
    earnedAt.set(a.key, row.earnedAt);
  }
  const list = ACHIEVEMENTS.map(({ value, ...a }) => ({
    ...a, coins: ACHIEVEMENT_COINS, progress: Math.min(a.goal, value(stats)), earnedAt: earnedAt.get(a.key) ?? null,
  }));
  return { list, streak };
}
