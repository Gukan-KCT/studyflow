/**
 * Reward rules: pure functions and numbers only, no database access.
 * Change balance here; everything else reads from this file.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Most XP one kind of activity can pay per day. Missions are limited by their
 * number; tasks have their own values and limits in growth.js.
 */
export const DAILY_CAPS = { REVIEW: 60, QUIZ: 150, FOCUS: 40 };

export const REVIEW_XP = 2;
export const MISSION_XP = { DAILY: 10, WEEKLY: 40, BOSS: 80 };
export const MISSION_COINS = { DAILY: 5, WEEKLY: 25, BOSS: 60 };
export const LEVEL_UP_COINS = 25;
export const ACHIEVEMENT_COINS = 20;

/** Days with one of these count as active for streaks and consistency. */
export const ACTIVE_TYPES = ['TASK', 'QUIZ', 'REVIEW', 'FOCUS'];

export const coinsForXp = (xp) => Math.floor(xp / 5);

/** Full value of a quiz attempt: longer quizzes are worth more, up to 50 XP. */
export function quizXp({ score, totalQuestions }) {
  const max = Math.min(50, 10 + 4 * Math.max(0, totalQuestions ?? 0));
  return Math.round((max * Math.max(0, Math.min(100, score ?? 0))) / 100);
}

export const MIN_FOCUS_MINUTES = 10;
export const MAX_FOCUS_MINUTES = 90;
/** 10 XP per 25 minutes. */
export const focusXp = (minutes) => Math.floor((minutes * 10) / 25);

/* ── Levels ──────────────────────────────────────────────────────────────── */

/** Total XP needed to be at `level`: 0, 100, 300, 600, 1000 … */
export const xpForLevel = (level) => 50 * level * (level - 1);

export function levelFor(xp) {
  const level = Math.floor((1 + Math.sqrt(1 + (4 * Math.max(0, xp)) / 50)) / 2);
  const start = xpForLevel(level);
  const end = xpForLevel(level + 1);
  return { level, xp, start, end, into: xp - start, needed: end - start };
}

/* ── Tree ────────────────────────────────────────────────────────────────── */

/**
 * `xp` counts growth points, which only completed tasks earn (growth.js).
 * Every stage is split into `steps` equal milestones and costs more than the one
 * before. Later stages also need hard tasks and days with a finished task, over
 * the whole lifetime: a break delays growth but never takes any away.
 */
export const TREE_STAGES = [
  { key: 'seed', name: 'Seed', xp: 0, steps: 3 },
  { key: 'sprout', name: 'Sprout', xp: 60, steps: 3 },
  { key: 'plant', name: 'Small plant', xp: 180, steps: 4 },
  { key: 'young', name: 'Young tree', xp: 420, steps: 6, needs: { days: 5 } },
  { key: 'growing', name: 'Growing tree', xp: 960, steps: 10, needs: { hard: 5, days: 12 } },
  { key: 'mature', name: 'Mature tree', xp: 2260, steps: 14, needs: { hard: 15, days: 25 } },
  { key: 'full', name: 'Fully developed tree', xp: 5060, steps: 0, needs: { hard: 40, days: 50 } },
];
export const MILESTONES = TREE_STAGES.reduce((n, s) => n + s.steps, 0);

export function treeFor(xp, { hard = 0, days = 0 } = {}) {
  const have = { hard, days };
  const open = (s) => xp >= s.xp && Object.entries(s.needs ?? {}).every(([k, n]) => have[k] >= n);
  let index = 0;
  while (TREE_STAGES[index + 1] && open(TREE_STAGES[index + 1])) index += 1;
  const stage = TREE_STAGES[index];
  const next = TREE_STAGES[index + 1] ?? null;
  const before = TREE_STAGES.slice(0, index).reduce((n, s) => n + s.steps, 0);
  const view = {
    stage: stage.key, name: stage.name, index, xp,
    stages: TREE_STAGES.map(({ key, name, xp: at }) => ({ key, name, xp: at })),
    milestones: MILESTONES,
  };
  if (!next) return { ...view, reached: before, step: 0, steps: 0, progress: 0, milestone: null, next: null, waiting: false };

  const size = (next.xp - stage.xp) / stage.steps;
  // The last milestone of a stage is the next stage itself, which can have more conditions
  const step = Math.min(stage.steps - 1, Math.floor((xp - stage.xp) / size));
  const start = stage.xp + step * size;
  return {
    ...view,
    reached: before + step,
    step,
    steps: stage.steps,
    progress: step / stage.steps, // 0..1 inside the stage, moves with every milestone
    milestone: { number: before + step + 1, start, end: start + size, into: Math.min(size, xp - start), needed: size, remaining: Math.max(0, start + size - xp) },
    next: {
      key: next.key, name: next.name, xp: next.xp, remaining: Math.max(0, next.xp - xp),
      needs: Object.entries(next.needs ?? {}).map(([key, need]) => ({ key, need, have: Math.min(need, have[key]) })),
    },
    waiting: xp >= next.xp, // enough points, other conditions still open
  };
}

/* ── Days ────────────────────────────────────────────────────────────────── */

const formatters = new Map();

export function isValidTimezone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** "YYYY-MM-DD" of a moment in the given time zone. */
export function dayKeyOf(date, tz = 'UTC') {
  let fmt = formatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    formatters.set(tz, fmt);
  }
  const parts = Object.fromEntries(fmt.formatToParts(new Date(date)).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const toUtc = (key) => Date.parse(`${key}T00:00:00Z`);
export const addDays = (key, n) => new Date(toUtc(key) + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((toUtc(b) - toUtc(a)) / DAY_MS);
/** Monday of the week containing `key`. */
export const weekStart = (key) => addDays(key, -((new Date(toUtc(key)).getUTCDay() + 6) % 7));
export const monthStart = (key) => `${key.slice(0, 7)}-01`;

/**
 * Streaks over active days. One missed day a week is a free rest day: it does
 * not add to the count, but it does not break the streak either.
 */
export function computeStreaks(dayKeys, today) {
  const days = [...new Set(dayKeys)].filter((d) => d <= today).sort();
  let count = 0;
  let start = null;
  let lastRest = null;
  let longest = { days: 0, from: null, to: null };
  let prev = null;
  const restAllowed = (restDay) => lastRest == null || daysBetween(lastRest, restDay) >= 7;

  for (const day of days) {
    const gap = prev ? daysBetween(prev, day) - 1 : null;
    const rest = gap === 1 ? addDays(prev, 1) : null;
    if (gap === 0) count += 1;
    else if (rest && restAllowed(rest)) {
      count += 1;
      lastRest = rest;
    } else {
      count = 1;
      start = day;
      lastRest = null;
    }
    if (count > longest.days) longest = { days: count, from: start, to: day };
    prev = day;
  }

  let current = 0;
  if (prev) {
    const idle = daysBetween(prev, today); // 0 = active today
    if (idle <= 1 || (idle === 2 && restAllowed(addDays(prev, 1)))) current = count;
  }
  return { current, longest, activeToday: prev === today };
}
