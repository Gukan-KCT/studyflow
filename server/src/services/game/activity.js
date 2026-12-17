import { prisma } from '../../lib/prisma.js';
import { logger } from '../../logger.js';
import { treeState } from './growth.js';
import { award, withProfile } from './ledger.js';
import { DAY_MS, REVIEW_XP, dayKeyOf, levelFor, quizXp } from './rules.js';

/**
 * Turns existing records into ledger events.
 *
 * Tasks are paid in the same transaction that completes them (routes/studyTasks.js).
 * Quizzes and reviews are read from the rows those features already write, so
 * their code does not know about rewards.
 */

// Re-read a little before the last sync: rows get their timestamp slightly
// before they are committed. The ledger ignores what it already has.
const OVERLAP_MS = 10 * 60 * 1000;
const RELEARN_MS = 10 * 60 * 1000;
const DUE_TOLERANCE_MS = 60 * 1000;

/**
 * A task with a target can be ticked off at any time, but only grows the tree
 * once the target is reached. Until then nothing is recorded, so ticking it too
 * early does not use up its reward.
 */
export const earnsGrowth = (task) => task.mode !== 'AUTO' || task.progress >= task.target;

export function taskEvent(task) {
  const beforeDeadline = Boolean(task.dueAt && task.completedAt <= task.dueAt);
  return {
    sourceType: task.mode === 'MANUAL' ? 'TASK' : 'AUTO_TASK',
    sourceKey: task.id,
    task, // priced by growth.js when the ledger takes it in
    verified: false,
    occurredAt: task.completedAt,
    meta: { title: task.title, difficulty: task.difficulty, minutes: task.estimatedMinutes ?? null, priority: task.priority, category: task.category, beforeDeadline },
  };
}

/**
 * Cards that were really due, once per card and day. Rating a card early or
 * again and again is allowed, but pays nothing.
 * `history` holds every log of the cards involved, oldest first.
 */
export function reviewEvents(history, since, tz) {
  const events = new Map();
  const dueAt = new Map();
  for (const log of history) {
    const at = new Date(log.reviewedAt).getTime();
    const due = dueAt.get(log.cardId); // undefined = new card, due at once
    if (at >= since && (due == null || at >= due - DUE_TOLERANCE_MS)) {
      const key = `${log.cardId}:${dayKeyOf(log.reviewedAt, tz)}`;
      if (!events.has(key)) {
        events.set(key, { sourceType: 'REVIEW', sourceKey: key, xp: REVIEW_XP, verified: true, occurredAt: log.reviewedAt, coins: 0 });
      }
    }
    dueAt.set(log.cardId, at + (log.intervalAfter > 0 ? log.intervalAfter * DAY_MS : RELEARN_MS));
  }
  return [...events.values()];
}

/** Bring the ledger up to date with quizzes, reviews and tasks. Inside withProfile(). */
export async function syncActivity(tx, profile) {
  const { userId } = profile;
  const startedAt = new Date();
  const since = new Date(profile.lastSyncedAt ? profile.lastSyncedAt.getTime() - OVERLAP_MS : 0);

  const [attempts, recentLogs, tasks] = await Promise.all([
    tx.quizAttempt.findMany({
      where: { userId, status: 'COMPLETED', finishedAt: { gte: since } },
      select: { id: true, quizId: true, score: true, totalQuestions: true, finishedAt: true },
    }),
    tx.reviewLog.findMany({ where: { userId, reviewedAt: { gte: since } }, distinct: ['cardId'], select: { cardId: true } }),
    tx.studyTask.findMany({ where: { userId, status: 'COMPLETED', completedAt: { gte: since } } }),
  ]);

  const cardIds = recentLogs.map((l) => l.cardId);
  const history = [];
  for (let i = 0; i < cardIds.length; i += 5000) {
    history.push(...await tx.reviewLog.findMany({
      where: { userId, cardId: { in: cardIds.slice(i, i + 5000) } },
      orderBy: { reviewedAt: 'asc' },
      select: { cardId: true, reviewedAt: true, intervalAfter: true },
    }));
  }

  const result = await award(tx, profile, [
    ...attempts.map((a) => ({
      sourceType: 'QUIZ', sourceKey: a.id, groupKey: a.quizId, xp: quizXp(a), verified: true,
      occurredAt: a.finishedAt, meta: { score: a.score },
    })),
    ...reviewEvents(history, since.getTime(), profile.timezone),
    ...tasks.filter(earnsGrowth).map(taskEvent),
  ]);
  Object.assign(profile, await tx.gameProfile.update({ where: { userId }, data: { lastSyncedAt: startedAt } }));
  return result;
}

const summary = (profile, paid, before, after) => ({
  xp: paid.xp,
  growth: paid.growth,
  note: paid.note,
  coins: paid.coins,
  capped: paid.capped,
  levelUp: paid.levelAfter > paid.levelBefore ? paid.levelAfter : null,
  level: levelFor(profile.xp).level,
  tree: after.stage,
  stageUp: after.index > before.index ? after.name : null,
  milestone: after.reached > before.reached ? after.reached : null,
  toNext: after.milestone?.remaining ?? null,
});

/**
 * Change a task and pay for a first completion in one transaction: either both
 * are saved or neither. Completing a reopened task again pays nothing.
 */
export function updateTaskWithReward(userId, taskId, data) {
  return withProfile(userId, async (tx, profile) => {
    await tx.studyTask.updateMany({ where: { id: taskId, userId }, data });
    const task = await tx.studyTask.findUnique({ where: { id: taskId } });
    if (!task) return { task: null, reward: null };
    if (!earnsGrowth(task)) return { task, reward: { xp: 0, growth: 0, coins: 0, capped: false, note: 'TARGET' } };
    const before = await treeState(tx, userId);
    const paid = await award(tx, profile, [taskEvent(task)]);
    return { task, reward: paid.count > 0 ? summary(profile, paid, before, await treeState(tx, userId)) : null };
  });
}

/** Record a completed task before it is deleted, in case it predates the ledger. */
export function deleteTaskKeepingReward(userId, task) {
  return withProfile(userId, async (tx, profile) => {
    const current = await tx.studyTask.findUnique({ where: { id: task.id } });
    if (current?.status === 'COMPLETED' && current.completedAt && earnsGrowth(current)) await award(tx, profile, [taskEvent(current)]);
    await tx.studyTask.deleteMany({ where: { id: task.id, userId } });
  });
}

/* ── Keeping up with quizzes and reviews ─────────────────────────────────── */

const pending = new Map();

async function syncNow(userId) {
  try {
    // Students who never opened a gamified page have no profile (and no time
    // zone) yet; their history is picked up when they first do.
    if (await prisma.gameProfile.count({ where: { userId } })) await withProfile(userId, syncActivity);
  } catch (err) {
    logger.warn('reward sync failed; the next one will catch up', { userId, message: err?.message });
  }
}

/**
 * Middleware: shortly after a quiz is submitted or a card is rated, copy the
 * result to the ledger, so deleting the quiz or deck later keeps its XP. Runs
 * after the response and never affects it.
 */
export function rewardSyncHook(delayMs = 1500) {
  return (req, res, next) => {
    if (req.method === 'POST' && (req.path === '/review/answer' || /^\/attempts\/[^/]+\/submit$/.test(req.path))) {
      res.on('finish', () => {
        const userId = req.user?.id;
        if (!userId || res.statusCode >= 300 || pending.has(userId)) return;
        const timer = setTimeout(() => { pending.delete(userId); syncNow(userId); }, delayMs);
        timer.unref?.();
        pending.set(userId, timer);
      });
    }
    next();
  };
}
