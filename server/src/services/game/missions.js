import { createHash } from 'node:crypto';
import { badRequest } from '../../errors.js';
import { weeklyGrowthTarget } from './growth.js';
import { award, moveCoins } from './ledger.js';
import { ACTIVE_TYPES, MISSION_COINS, MISSION_XP, addDays, dayKeyOf, weekStart } from './rules.js';

/**
 * Missions are picked from what the student can actually do (open tasks, due
 * cards, existing quizzes) and progress is recounted from the ledger, so they
 * cannot be completed by anything that is not recorded there.
 * Targets are deliberately small: they reward showing up, not long hours.
 */

const isTask = (e) => e.sourceType === 'TASK' && !e.meta?.duplicate;
const count = (test) => (events) => events.filter(test).length;
const sumMinutes = (events) => events.reduce((n, e) => n + (e.sourceType === 'FOCUS' ? (e.meta?.minutes ?? 0) : 0), 0);
const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** target(state) returns 0 when the mission makes no sense for the student now. */
export const MISSIONS = {
  DAILY: {
    tasks: { title: (n) => `Complete ${s(n, 'task')} from your list`, target: (st) => Math.min(3, st.pending), measure: count(isTask), tab: 'tasks' },
    priority: { title: () => 'Finish a high-priority task', target: (st) => (st.high ? 1 : 0), measure: count((e) => isTask(e) && e.meta?.priority === 'HIGH'), tab: 'tasks' },
    deadline: { title: () => 'Finish a task before its deadline', target: (st) => (st.withDeadline ? 1 : 0), measure: count((e) => isTask(e) && e.meta?.beforeDeadline), tab: 'tasks' },
    coding: { title: () => 'Complete a coding task', target: (st) => (st.coding ? 1 : 0), measure: count((e) => isTask(e) && e.meta?.category === 'CODING'), tab: 'tasks' },
    revision: { title: (n) => `Review ${s(n, 'due flashcard')}`, target: (st) => Math.min(10, st.dueCards), measure: count((e) => e.sourceType === 'REVIEW'), href: '/flashcards/due' },
    quiz: { title: () => 'Complete a quiz', target: (st) => (st.quizzes ? 1 : 0), measure: count((e) => e.sourceType === 'QUIZ'), href: '/library' },
    focus: { title: () => 'Finish a focus session', target: () => 1, measure: count((e) => e.sourceType === 'FOCUS'), tab: 'focus', filler: true },
    plan: { title: () => 'Add a task and complete it', target: (st) => (st.pending === 0 ? 1 : 0), measure: count(isTask), tab: 'tasks', filler: true },
  },
  WEEKLY: {
    growth: { title: (n) => `Earn ${n} growth XP from tasks this week`, target: (st) => st.growthTarget ?? 0, measure: (ev) => ev.reduce((n, e) => n + (e.growth ?? 0), 0), tab: 'tasks', always: true },
    hard: { title: (n) => `Complete ${s(n, 'hard task')} this week`, target: () => 2, measure: count((e) => isTask(e) && e.meta?.hard), tab: 'tasks' },
    consistency: { title: (n) => `Study on ${s(n, 'day')} this week`, target: () => 4, measure: (ev) => new Set(ev.filter((e) => ACTIVE_TYPES.includes(e.sourceType)).map((e) => e.dayKey)).size, tab: 'stats' },
    tasks: { title: (n) => `Complete ${s(n, 'task')} this week`, target: () => 7, measure: count(isTask), tab: 'tasks' },
    revision: { title: (n) => `Review ${s(n, 'due flashcard')} this week`, target: (st) => (st.cards >= 10 ? Math.min(50, st.cards) : 0), measure: count((e) => e.sourceType === 'REVIEW'), href: '/flashcards/due' },
    quizzes: { title: (n) => `Complete ${s(n, 'quiz', 'quizzes')} this week`, target: (st) => (st.quizzes ? 3 : 0), measure: count((e) => e.sourceType === 'QUIZ'), href: '/library' },
    focus: { title: (n) => `Focus for ${n} minutes this week`, target: () => 75, measure: sumMinutes, tab: 'focus', filler: true },
  },
  BOSS: {
    dragon: { name: 'Procrastination Dragon', title: (n) => `Finish ${s(n, 'high-priority or hard task')}`, target: () => 5, measure: count((e) => isTask(e) && (e.meta?.priority === 'HIGH' || ['HARD', 'VERY_HARD'].includes(e.meta?.difficulty))), tab: 'tasks' },
    fog: { name: 'Forgetting Fog', title: (n) => `Review ${s(n, 'due flashcard')}`, target: (st) => (st.cards >= 10 ? Math.min(40, st.cards) : 0), measure: count((e) => e.sourceType === 'REVIEW'), href: '/flashcards/due' },
    golem: {
      name: 'Exam Golem', title: (n) => `Score 70% or more on ${s(n, 'different quiz', 'different quizzes')}`, target: (st) => Math.min(3, st.quizzes), href: '/library',
      measure: (ev) => new Set(ev.filter((e) => e.sourceType === 'QUIZ' && e.meta?.score >= 70).map((e) => e.groupKey)).size,
    },
    swarm: { name: 'Distraction Swarm', title: (n) => `Focus for ${n} minutes`, target: () => 100, measure: sumMinutes, tab: 'focus' },
  },
};

const PER_PERIOD = { DAILY: 3, WEEKLY: 2 };
const ALL_DAILY = { xp: 15, coins: 10 };
const BOSS_DAYS = 7;
const BOSS_HALF_COINS = 15;

/** Stable pseudo-random order: the same student sees the same set all day. */
const order = (seed, key) => createHash('sha1').update(`${seed}:${key}`).digest('hex');

export function pickMissions(period, seed, state) {
  return Object.entries(MISSIONS[period])
    .map(([key, def]) => ({ key, target: def.target(state), rank: def.always ? 0 : def.filler ? 2 : 1 }))
    .filter((m) => m.target > 0)
    .sort((a, b) => a.rank - b.rank || order(seed, a.key).localeCompare(order(seed, b.key)))
    .slice(0, PER_PERIOD[period])
    .map(({ key, target }) => ({ key, target }));
}

async function studentState(tx, userId, monday) {
  const now = new Date();
  const [tasks, dueCards, cards, quizzes] = await Promise.all([
    tx.studyTask.findMany({ where: { userId, mode: 'MANUAL', status: 'PENDING' }, select: { priority: true, category: true, dueAt: true } }),
    tx.flashcard.count({ where: { userId, dueAt: { lte: now } } }),
    tx.flashcard.count({ where: { userId } }),
    tx.quiz.count({ where: { userId } }),
  ]);
  return {
    pending: tasks.length,
    high: tasks.some((t) => t.priority === 'HIGH'),
    coding: tasks.some((t) => t.category === 'CODING'),
    withDeadline: tasks.some((t) => t.dueAt && t.dueAt > now),
    dueCards, cards, quizzes,
    growthTarget: monday ? await weeklyGrowthTarget(tx, userId, monday) : 0,
  };
}

function view(m, today) {
  const def = MISSIONS[m.period][m.key];
  return {
    id: m.id, period: m.period, key: m.key, name: def.name ?? null, title: def.title(m.target),
    target: m.target, progress: m.progress, status: m.status === 'ACTIVE' && m.endDay < today ? 'EXPIRED' : m.status,
    endDay: m.endDay, completedAt: m.completedAt,
    reward: { xp: MISSION_XP[m.period], coins: MISSION_COINS[m.period] },
    tab: def.tab ?? null, href: def.href ?? null,
  };
}

/** Create today's and this week's missions, recount progress and pay finished ones. */
export async function refreshMissions(tx, profile) {
  const { userId } = profile;
  const today = dayKeyOf(new Date(), profile.timezone);
  const monday = weekStart(today);

  const current = await tx.mission.findMany({
    where: { userId, OR: [{ period: 'DAILY', startDay: today }, { period: 'WEEKLY', startDay: monday }] },
    select: { period: true },
  });
  const missing = ['DAILY', 'WEEKLY'].filter((p) => !current.some((m) => m.period === p));
  if (missing.length) {
    const state = await studentState(tx, userId, monday);
    await tx.mission.createMany({
      data: missing.flatMap((period) => {
        const startDay = period === 'DAILY' ? today : monday;
        const endDay = period === 'DAILY' ? today : addDays(monday, 6);
        return pickMissions(period, `${userId}:${startDay}`, state).map((m) => ({ userId, period, startDay, endDay, ...m }));
      }),
      skipDuplicates: true,
    });
  }

  // Includes just-ended ones: activity late yesterday still counts for yesterday.
  const missions = await tx.mission.findMany({ where: { userId, endDay: { gte: addDays(today, -7) } }, orderBy: { createdAt: 'asc' } });
  const open = missions.filter((m) => m.status === 'ACTIVE' && MISSIONS[m.period]?.[m.key]);
  if (open.length) {
    const from = open.reduce((min, m) => (m.startDay < min ? m.startDay : min), today);
    const events = await tx.xpEvent.findMany({
      where: { userId, dayKey: { gte: from }, sourceType: { in: [...ACTIVE_TYPES, 'AUTO_TASK'] } },
      select: { sourceType: true, growth: true, groupKey: true, dayKey: true, occurredAt: true, meta: true },
      orderBy: { occurredAt: 'asc' },
    });
    const finished = [];
    for (const m of open) {
      const inWindow = events.filter((e) => e.dayKey >= m.startDay && e.dayKey <= m.endDay
        // A boss is chosen by the student, so only activity after that counts
        && (m.period !== 'BOSS' || e.occurredAt >= m.createdAt));
      const progress = Math.min(m.target, MISSIONS[m.period][m.key].measure(inWindow));
      if (progress === m.progress) continue;
      const done = progress >= m.target;
      const half = m.target / 2;
      // The ledger only grows, so progress crosses the halfway point once
      if (m.period === 'BOSS' && m.progress < half && progress >= half) {
        await moveCoins(tx, profile, { amount: BOSS_HALF_COINS, reason: 'BOSS_HALF', sourceKey: m.id });
      }
      const at = inWindow.at(-1)?.occurredAt ?? new Date();
      const data = { progress, ...(done ? { status: 'COMPLETED', completedAt: at } : {}) };
      await tx.mission.update({ where: { id: m.id }, data });
      Object.assign(m, data);
      if (done) {
        finished.push({
          sourceType: 'MISSION', sourceKey: m.id, xp: MISSION_XP[m.period], coins: MISSION_COINS[m.period], verified: false,
          occurredAt: at, meta: { title: MISSIONS[m.period][m.key].title(m.target), period: m.period },
        });
        const day = missions.filter((x) => x.period === 'DAILY' && x.startDay === m.startDay);
        if (m.period === 'DAILY' && day.length === PER_PERIOD.DAILY && day.every((x) => x.status === 'COMPLETED')) {
          finished.push({
            sourceType: 'MISSION', sourceKey: `all-daily:${m.startDay}`, ...ALL_DAILY, verified: false,
            occurredAt: at, meta: { title: 'All daily missions', period: 'DAILY' },
          });
        }
      }
    }
    await award(tx, profile, finished);
  }

  const boss = missions.filter((m) => m.period === 'BOSS').at(-1);
  const bossActive = Boolean(boss && boss.status === 'ACTIVE' && boss.endDay >= today);
  const nextBossDay = !bossActive && boss && boss.startDay >= monday ? addDays(monday, 7) : null;
  return {
    daily: missions.filter((m) => m.period === 'DAILY' && m.startDay === today).map((m) => view(m, today)),
    weekly: missions.filter((m) => m.period === 'WEEKLY' && m.startDay === monday).map((m) => view(m, today)),
    boss: boss ? view(boss, today) : null,
    nextBossDay, // one boss a week: set after this week's one has ended
    canStartBoss: !bossActive && !nextBossDay,
    allDailyReward: ALL_DAILY,
  };
}

export async function bossOptions(tx, userId) {
  const state = await studentState(tx, userId);
  return Object.entries(MISSIONS.BOSS).map(([key, def]) => {
    const target = def.target(state);
    return {
      key, name: def.name, available: target > 0, title: target > 0 ? def.title(target) : null, days: BOSS_DAYS,
      reward: { xp: MISSION_XP.BOSS, coins: MISSION_COINS.BOSS },
    };
  });
}

export async function startBoss(tx, profile, key) {
  const { userId } = profile;
  const today = dayKeyOf(new Date(), profile.timezone);
  const recent = await tx.mission.findFirst({
    where: { userId, period: 'BOSS', OR: [{ startDay: { gte: weekStart(today) } }, { status: 'ACTIVE', endDay: { gte: today } }] },
  });
  if (recent) throw badRequest('You can take on one boss challenge a week.');
  const target = MISSIONS.BOSS[key].target(await studentState(tx, userId));
  if (!target) throw badRequest('This boss needs quizzes or flashcards first. Create some, or choose another one.');
  await tx.mission.create({ data: { userId, period: 'BOSS', key, target, startDay: today, endDay: addDays(today, BOSS_DAYS - 1) } });
}
