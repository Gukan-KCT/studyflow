import { addDays, computeStreaks, dayKeyOf, treeFor } from './rules.js';

/**
 * Tree growth. "Your tree grows only when you grow through your work":
 * growth points exist only on ledger rows of completed tasks (XpEvent.growth).
 * Quizzes, reviews, focus time and quests raise the level, never the tree.
 */

/** Growth of a task with a normal amount of work (30 to 60 minutes). */
export const TASK_GROWTH = { EASY: 5, MEDIUM: 15, HARD: 30, VERY_HARD: 50 };
/** Multiplier by estimated minutes: up to `max` minutes. */
export const EFFORT = [
  { max: 15, factor: 0.6 },
  { max: 30, factor: 0.8 },
  { max: 60, factor: 1 },
  { max: 120, factor: 1.2 },
  { max: Infinity, factor: 1.4 },
];
export const NO_ESTIMATE_FACTOR = 0.8;

export const ON_TIME_BONUS = 0.1;
export const STREAK_STEP = 0.02; // per day in a row with a finished task
export const STREAK_MAX = 0.2;
/** A daily goal of meaningful tasks: the one that reaches it grows the tree a little more. */
export const DAILY_GOAL = { tasks: 3, bonus: 10 };
export const HARD_COINS = { HARD: 5, VERY_HARD: 15 };

export const DAILY_GROWTH_CAP = 120;
/** Easy and quickly ticked tasks share a smaller limit inside the daily one. */
export const SMALL_TASK_CAP = 20;
/** Ticked off this soon after being added, a task cannot show how much work it was. */
export const QUICK_MS = 5 * 60 * 1000;

const HARD = new Set(['HARD', 'VERY_HARD']);
const TASK_TYPES = ['TASK', 'AUTO_TASK'];

export function effortFactor(minutes) {
  return minutes ? EFFORT.find((e) => minutes <= e.max).factor : NO_ESTIMATE_FACTOR;
}

/** For the task form, so it can show what a task is worth without its own numbers. */
export const growthRules = () => ({
  base: TASK_GROWTH,
  effort: EFFORT.map(({ max, factor }) => ({ maxMinutes: Number.isFinite(max) ? max : null, factor })),
  noEstimate: NO_ESTIMATE_FACTOR,
});

/** Same words, ignoring case, spacing and punctuation. */
export const titleKey = (title) => String(title).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/* ── Tasks with a target ─────────────────────────────────────────────────── */

const AUTO_MAX = 50;
const FAMILY = { QUIZZES_COMPLETED: 'QUIZ', QUIZ_SCORE: 'QUIZ', CARDS_REVIEWED: 'CARDS' };

/**
 * Growth of a task with a target, from the different quizzes, cards and documents
 * worked on since it was created. Repeating one of them, or pointing a new task
 * at work that is already done, adds nothing.
 */
async function autoGrowth(tx, task) {
  const { userId, metric } = task;
  const target = task.target ?? 0;
  const when = { gte: new Date(Math.max(task.trackFrom, task.createdAt)), lte: task.completedAt };
  const quizzes = async (minScore) => (await tx.quizAttempt.findMany({
    where: { userId, status: 'COMPLETED', finishedAt: when, ...(minScore ? { score: { gte: minScore } } : {}) },
    distinct: ['quizId'], select: { quizId: true },
  })).length;
  const cards = async () => (await tx.reviewLog.findMany({ where: { userId, reviewedAt: when }, distinct: ['cardId'], select: { cardId: true } })).length;
  const answers = () => tx.chatMessage.count({ where: { userId, role: 'ASSISTANT', createdAt: when } });

  let value = 0;
  switch (metric) {
    case 'QUIZZES_COMPLETED': value = Math.min(target, await quizzes()) * 6; break;
    case 'QUIZ_SCORE': value = Math.min(target, await quizzes(task.minScore)) * 8; break;
    case 'CARDS_REVIEWED': value = Math.min(target, await cards()) * 0.5; break;
    case 'SUMMARIES_GENERATED': {
      const docs = await tx.generationJob.groupBy({
        by: ['documentId'],
        where: { userId, type: { in: ['SUMMARY_COMPACT', 'SUMMARY_DETAILED'] }, status: 'COMPLETED', completedAt: when, documentId: { not: null } },
      });
      value = Math.min(15, Math.min(target, docs.length) * 3);
      break;
    }
    case 'DOCUMENTS_ADDED': value = Math.min(10, Math.min(target, await tx.document.count({ where: { userId, status: 'READY', createdAt: when } })) * 2); break;
    case 'TUTOR_ANSWERS': value = Math.min(10, target, await answers()); break;
    case 'LEARNING_ACTIVITIES': value = Math.min(target, (await quizzes()) * 6 + (await cards()) * 0.5 + Math.min(10, await answers())); break;
    default:
  }
  return Math.min(AUTO_MAX, Math.round(value));
}

/* ── Pricing ─────────────────────────────────────────────────────────────── */

export const manualBase = (task) => Math.round((TASK_GROWTH[task.difficulty] ?? TASK_GROWTH.MEDIUM) * effortFactor(task.estimatedMinutes));

/** Bonuses on top of a task's own value, before limits. */
export function priceTask({ base, beforeDeadline = false, streakDays = 1, reachesGoal = false }) {
  if (base <= 0) return { base: 0, onTime: 0, streak: 0, goal: 0 };
  return {
    base,
    onTime: beforeDeadline ? Math.round(base * ON_TIME_BONUS) : 0,
    streak: Math.round(base * Math.min(STREAK_MAX, STREAK_STEP * Math.max(0, streakDays - 1))),
    goal: reachesGoal ? DAILY_GOAL.bonus : 0,
  };
}

/**
 * Returns `price(event)` for finished tasks, to be called oldest first. It knows
 * what these days already hold, so limits, duplicates and the daily goal stay
 * right across calls. Must run inside withProfile().
 */
export async function taskPricer(tx, profile, dayKeys) {
  const { userId } = profile;
  const [rows, active] = await Promise.all([
    tx.xpEvent.findMany({ where: { userId, dayKey: { in: dayKeys }, sourceType: { in: TASK_TYPES } }, select: { dayKey: true, growth: true, meta: true } }),
    tx.xpEvent.groupBy({ by: ['dayKey'], where: { userId, growth: { gt: 0 } } }),
  ]);
  const growthDays = new Set(active.map((r) => r.dayKey));
  const days = new Map();
  const dayOf = (key) => {
    if (!days.has(key)) days.set(key, { total: 0, small: 0, meaningful: 0, goal: false, titles: new Set(), family: new Map() });
    return days.get(key);
  };
  const remember = (key, growth, meta) => {
    const d = dayOf(key);
    d.total += growth;
    if (meta?.small) d.small += growth;
    else if (growth > 0) d.meaningful += 1;
    if (meta?.growth?.goal) d.goal = true;
    if (meta?.title) d.titles.add(titleKey(meta.title));
    if (meta?.family) d.family.set(meta.family, Math.max(d.family.get(meta.family) ?? 0, meta.familyBase ?? 0));
  };
  for (const r of rows) remember(r.dayKey, r.growth, r.meta);

  return async ({ task, dayKey, meta }) => {
    const d = dayOf(dayKey);
    const auto = task.mode === 'AUTO';
    const quick = !auto && task.completedAt - task.createdAt < QUICK_MS;
    const duplicate = !auto && d.titles.has(titleKey(task.title));
    let base = auto ? await autoGrowth(tx, task) : manualBase(task);
    if (quick) base = Math.min(base, TASK_GROWTH.EASY);
    const small = quick || (auto ? base < 10 : task.difficulty === 'EASY');
    const hard = !quick && (auto ? base >= TASK_GROWTH.HARD : HARD.has(task.difficulty));

    // One quiz can count for several tasks with a target: only the best of each kind counts per day
    const family = auto ? (FAMILY[task.metric] ?? 'OTHER') : null;
    const worth = duplicate ? 0 : Math.max(0, base - (family ? (d.family.get(family) ?? 0) : 0));
    const parts = priceTask({
      base: worth,
      beforeDeadline: meta.beforeDeadline,
      streakDays: computeStreaks([...growthDays, dayKey], dayKey).current,
      reachesGoal: !small && !d.goal && d.meaningful + 1 >= DAILY_GOAL.tasks,
    });
    const full = parts.base + parts.onTime + parts.streak + parts.goal;
    const dayRoom = DAILY_GROWTH_CAP - d.total;
    const smallRoom = small ? SMALL_TASK_CAP - d.small : Infinity;
    const growth = Math.max(0, Math.min(full, dayRoom, smallRoom));
    const capped = growth < full;

    let note = null;
    if (duplicate) note = 'DUPLICATE';
    else if (capped) note = smallRoom < dayRoom ? 'SMALL_LIMIT' : 'DAILY_LIMIT';
    else if (quick) note = 'QUICK';

    const counted = growth > 0;
    const info = {
      ...meta, growth: parts,
      ...(small && { small }), ...(hard && counted && { hard }), ...(duplicate && { duplicate }),
      ...(family && { family, familyBase: base }), ...(note && { note }),
    };
    remember(dayKey, growth, info);
    if (counted) growthDays.add(dayKey);
    const hardCoins = hard && counted ? (HARD_COINS[auto ? 'HARD' : task.difficulty] ?? 0) : 0;
    return {
      growth,
      // The activity behind a task with a target already paid its own XP
      xp: auto ? 0 : growth,
      coins: Math.floor(growth / 5) + hardCoins,
      meta: info,
      capped,
    };
  };
}

/* ── Reading growth ──────────────────────────────────────────────────────── */

/** Lifetime numbers behind the tree. They only ever go up. */
export async function growthTotals(tx, userId) {
  const [sum, hard, days] = await Promise.all([
    tx.xpEvent.aggregate({ where: { userId }, _sum: { growth: true } }),
    tx.xpEvent.count({ where: { userId, growth: { gt: 0 }, meta: { path: ['hard'], equals: true } } }),
    tx.xpEvent.groupBy({ by: ['dayKey'], where: { userId, growth: { gt: 0 } } }),
  ]);
  return { xp: sum._sum.growth ?? 0, hard, days: days.length };
}

export async function treeState(tx, userId) {
  const totals = await growthTotals(tx, userId);
  return treeFor(totals.xp, totals);
}

/** Today's goal, lifetime numbers and roughly how many tasks the next milestone takes. */
export async function growthSummary(tx, profile, tree, totals) {
  const { userId } = profile;
  const today = dayKeyOf(new Date(), profile.timezone);
  const [tasksCompleted, todayRows, lately] = await Promise.all([
    tx.xpEvent.count({ where: { userId, sourceType: { in: TASK_TYPES } } }),
    tx.xpEvent.findMany({ where: { userId, dayKey: today, growth: { gt: 0 } }, select: { growth: true, meta: true } }),
    tx.xpEvent.findMany({ where: { userId, growth: { gt: 0 } }, orderBy: { occurredAt: 'desc' }, take: 10, select: { growth: true } }),
  ]);
  const average = lately.length ? lately.reduce((n, r) => n + r.growth, 0) / lately.length : TASK_GROWTH.MEDIUM;
  const remaining = tree.milestone?.remaining ?? 0;
  return {
    ...totals,
    tasksCompleted,
    today: todayRows.reduce((n, r) => n + r.growth, 0),
    cap: DAILY_GROWTH_CAP,
    dailyGoal: { done: todayRows.filter((r) => !r.meta?.small).length, target: DAILY_GOAL.tasks, bonus: DAILY_GOAL.bonus },
    tasksToNext: remaining > 0 ? Math.ceil(remaining / average) : null,
  };
}

/** Every task that grew the tree, newest first, with the milestone each one reached. */
export async function growthHistory(tx, userId, { offset = 0, limit = 20 } = {}) {
  const rows = await tx.xpEvent.findMany({
    where: { userId, growth: { gt: 0 } },
    orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, sourceType: true, growth: true, dayKey: true, occurredAt: true, meta: true },
  });
  const days = new Set();
  let xp = 0;
  let hard = 0;
  let before = treeFor(0);
  const entries = rows.map((r) => {
    xp += r.growth;
    days.add(r.dayKey);
    if (r.meta?.hard) hard += 1;
    const after = treeFor(xp, { hard, days: days.size });
    const entry = {
      id: r.id, title: r.meta?.title ?? null, automatic: r.sourceType === 'AUTO_TASK',
      difficulty: r.sourceType === 'TASK' ? (r.meta?.difficulty ?? null) : null,
      growth: r.growth, total: xp, at: r.occurredAt, parts: r.meta?.growth ?? null, note: r.meta?.note ?? null,
      milestone: after.reached > before.reached ? after.reached : null,
      stage: after.index > before.index ? after.name : null,
    };
    before = after;
    return entry;
  }).reverse();
  const end = offset + limit;
  return { entries: entries.slice(offset, end), total: entries.length, nextOffset: end < entries.length ? end : null };
}

/** A little more than last week, inside fair limits. */
export async function weeklyGrowthTarget(tx, userId, monday) {
  const last = await tx.xpEvent.aggregate({ where: { userId, dayKey: { gte: addDays(monday, -7), lt: monday } }, _sum: { growth: true } });
  return Math.min(400, Math.max(100, Math.ceil(((last._sum.growth ?? 0) * 1.1) / 10) * 10));
}
