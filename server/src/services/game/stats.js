import { ACTIVE_TYPES, addDays, computeStreaks, dayKeyOf, weekStart } from './rules.js';

const best = (entries) => entries.reduce((b, e) => (e[1] > (b?.[1] ?? 0) ? e : b), null);

async function hardestTask(tx, userId) {
  for (const difficulty of ['VERY_HARD', 'HARD', 'MEDIUM', 'EASY']) {
    const e = await tx.xpEvent.findFirst({
      where: { userId, sourceType: 'TASK', meta: { path: ['difficulty'], equals: difficulty } },
      orderBy: { occurredAt: 'desc' }, select: { meta: true, dayKey: true },
    });
    if (e) return { title: e.meta.title, difficulty, date: e.dayKey };
  }
  return null;
}

/** Heatmap days and personal records, all read from the ledger. */
export async function buildStats(tx, profile, { days = 365 } = {}) {
  const { userId } = profile;
  const today = dayKeyOf(new Date(), profile.timezone);
  const from = addDays(today, -(days - 1));
  const groups = await tx.xpEvent.groupBy({ by: ['dayKey', 'sourceType'], where: { userId }, _sum: { xp: true }, _count: { _all: true } });

  const byDay = new Map();
  const totals = { xp: 0, tasks: 0, quizzes: 0, reviews: 0, focusSessions: 0 };
  for (const g of groups) {
    const d = byDay.get(g.dayKey) ?? { date: g.dayKey, xp: 0, tasks: 0, activities: 0, active: false };
    const n = g._count._all;
    const type = g.sourceType;
    d.xp += g._sum.xp ?? 0;
    totals.xp += g._sum.xp ?? 0;
    if (type === 'TASK' || type === 'AUTO_TASK') { d.tasks += n; totals.tasks += n; }
    if (type === 'QUIZ') { d.activities += n; totals.quizzes += n; }
    if (type === 'REVIEW') { d.activities += n; totals.reviews += n; }
    if (type === 'FOCUS') { d.activities += n; totals.focusSessions += n; }
    if (ACTIVE_TYPES.includes(type)) d.active = true;
    byDay.set(g.dayKey, d);
  }

  const all = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  const active = all.filter((d) => d.active).map((d) => d.date);
  const tally = (keyOf, valueOf) => {
    const m = new Map();
    for (const d of all) m.set(keyOf(d), (m.get(keyOf(d)) ?? 0) + valueOf(d));
    return best([...m]);
  };
  const day = best(all.map((d) => [d.date, d.xp]));
  const week = tally((d) => weekStart(d.date), (d) => d.xp);
  const month = tally((d) => d.date.slice(0, 7), (d) => (d.active ? 1 : 0));

  return {
    today, from, days: all.filter((d) => d.date >= from), totals, streak: computeStreaks(active, today), activeDays: active.length,
    records: {
      bestDay: day && { date: day[0], xp: day[1] },
      bestWeek: week && { start: week[0], xp: week[1] },
      bestMonth: month && { month: month[0], activeDays: month[1] },
      hardestTask: await hardestTask(tx, userId),
    },
  };
}
