import { prisma } from '../../lib/prisma.js';
import { ACTIVE_TYPES, addDays, dayKeyOf, levelFor, monthStart, weekStart } from './rules.js';

const MAX_SHOWN = 50;

/**
 * Ranking score. Activity the app measures itself (quizzes, due reviews) counts
 * in full; self-reported XP (tasks, focus time, missions) counts up to the same
 * amount again, or 50 for someone who mostly uses tasks. Ticking off invented
 * tasks therefore cannot win a ranking.
 */
export const rankingScore = ({ verified, reported }) => verified + Math.min(reported, Math.max(50, verified));

export function rank(entries) {
  const sorted = entries.filter((e) => e.score > 0).sort((a, b) => b.score - a.score || b.activeDays - a.activeDays);
  let last = null;
  return sorted.map((e, i) => {
    const tied = last && last.score === e.score && last.activeDays === e.activeDays;
    last = { ...e, rank: tied ? last.rank : i + 1 };
    return last;
  });
}

async function periodScores(userIds, from, to, db) {
  const where = { userId: { in: userIds }, dayKey: { gte: from, lte: to } };
  const [xp, days] = await Promise.all([
    db.xpEvent.groupBy({ by: ['userId', 'verified'], where, _sum: { xp: true } }),
    db.xpEvent.groupBy({ by: ['userId', 'dayKey'], where: { ...where, sourceType: { in: ACTIVE_TYPES } } }),
  ]);
  const totals = new Map(userIds.map((id) => [id, { userId: id, verified: 0, reported: 0, activeDays: 0 }]));
  for (const r of xp) totals.get(r.userId)[r.verified ? 'verified' : 'reported'] += r._sum.xp ?? 0;
  for (const r of days) totals.get(r.userId).activeDays += 1;
  return rank([...totals.values()].map((t) => ({ ...t, score: rankingScore(t) })));
}

/** Only students who joined are read at all; no id, name or email leaves here. */
export async function buildLeaderboard(me, period, db = prisma) {
  const today = dayKeyOf(new Date(), me.timezone);
  const start = period === 'month' ? monthStart : weekStart;
  const from = start(today);
  const prevTo = addDays(from, -1);

  const profiles = await db.gameProfile.findMany({
    where: { leaderboardOptIn: true, nickname: { not: null } },
    select: { userId: true, nickname: true, avatar: true, xp: true },
  });
  const ids = profiles.map((p) => p.userId);
  const [current, previous, wins] = await Promise.all([
    periodScores(ids, from, addDays(today, 1), db), // + 1: time zones ahead of mine
    periodScores(ids, start(prevTo), prevTo, db),
    db.mission.groupBy({
      by: ['userId'], _count: { _all: true },
      where: { userId: { in: ids }, period: { in: ['WEEKLY', 'BOSS'] }, status: 'COMPLETED', endDay: { gte: from } },
    }),
  ]);
  const before = new Map(previous.map((e) => [e.userId, e.rank]));
  const won = new Map(wins.map((w) => [w.userId, w._count._all]));
  const byId = new Map(profiles.map((p) => [p.userId, p]));
  const rows = current.map((e) => {
    const p = byId.get(e.userId);
    return {
      rank: e.rank,
      movement: before.has(e.userId) ? before.get(e.userId) - e.rank : null, // + = moved up, null = new
      nickname: p.nickname, avatar: p.avatar, level: levelFor(p.xp).level,
      xp: e.score, activeDays: e.activeDays, challenges: won.get(e.userId) ?? 0, isMe: e.userId === me.userId,
    };
  });
  return {
    period, from, resetsOn: period === 'month' ? monthStart(addDays(from, 32)) : addDays(from, 7),
    entries: rows.slice(0, MAX_SHOWN), me: rows.find((r) => r.isMe) ?? null, participants: profiles.length,
  };
}
