import { badRequest, notFound } from '../../errors.js';
import { award } from './ledger.js';
import { focusXp } from './rules.js';

/**
 * Focus timer. The browser only displays time: start and end are stamped by the
 * server, one session can run at a time, and a session pays only when its full
 * planned time has really passed.
 */
const CLOCK_TOLERANCE_MS = 2000;
// Someone who finishes while the tab is closed can still collect it later.
const COLLECT_WINDOW_MS = 2 * 60 * 60 * 1000;

const endsAt = (s) => new Date(s.startedAt.getTime() + s.plannedMinutes * 60_000);

export const publicSession = (s) => s && ({
  id: s.id, taskId: s.taskId, taskTitle: s.taskTitle, plannedMinutes: s.plannedMinutes, status: s.status,
  startedAt: s.startedAt, endsAt: endsAt(s), endedAt: s.endedAt,
});

/** The running session, after expiring one that was left behind. */
async function activeSession(tx, userId) {
  const s = await tx.focusSession.findFirst({ where: { userId, status: 'ACTIVE' }, orderBy: { startedAt: 'desc' } });
  if (!s) return null;
  if (Date.now() <= endsAt(s).getTime() + COLLECT_WINDOW_MS) return s;
  await tx.focusSession.update({ where: { id: s.id }, data: { status: 'EXPIRED', endedAt: endsAt(s) } });
  return null;
}

export async function startFocus(tx, profile, { taskId, minutes }) {
  const { userId } = profile;
  if (await activeSession(tx, userId)) throw badRequest('A focus session is already running.');
  let task = null;
  if (taskId) {
    task = await tx.studyTask.findUnique({ where: { id: taskId } });
    if (!task || task.userId !== userId) throw notFound('Task not found');
  }
  return tx.focusSession.create({
    data: { userId, taskId: task?.id ?? null, taskTitle: task?.title ?? null, plannedMinutes: minutes, startedAt: new Date() },
  });
}

export async function finishFocus(tx, profile, id, { cancel = false } = {}) {
  const { userId } = profile;
  const s = await tx.focusSession.findUnique({ where: { id } });
  if (!s || s.userId !== userId) throw notFound('Focus session not found');
  if (s.status === 'COMPLETED' && !cancel) return { session: s, paid: null }; // repeated request
  if ((await activeSession(tx, userId))?.id !== id) throw badRequest('This focus session has already ended.');

  if (cancel) {
    return { session: await tx.focusSession.update({ where: { id }, data: { status: 'CANCELLED', endedAt: new Date() } }), paid: null };
  }
  const end = endsAt(s);
  const left = end.getTime() - Date.now();
  if (left > CLOCK_TOLERANCE_MS) throw badRequest(`This session still has ${Math.ceil(left / 60_000)} min to go.`, { remainingMs: left });
  const session = await tx.focusSession.update({ where: { id }, data: { status: 'COMPLETED', endedAt: end } });
  const paid = await award(tx, profile, [{
    // Not "verified": the server knows the time passed, not that it was spent studying
    sourceType: 'FOCUS', sourceKey: id, xp: focusXp(s.plannedMinutes), verified: false, occurredAt: end,
    meta: { minutes: s.plannedMinutes, ...(s.taskTitle ? { title: s.taskTitle } : {}) },
  }]);
  return { session, paid };
}

export async function focusOverview(tx, userId) {
  const active = await activeSession(tx, userId);
  const history = await tx.focusSession.findMany({ where: { userId, status: { not: 'ACTIVE' } }, orderBy: { startedAt: 'desc' }, take: 15 });
  const totals = await tx.focusSession.aggregate({ where: { userId, status: 'COMPLETED' }, _count: { _all: true }, _sum: { plannedMinutes: true } });
  return {
    active: publicSession(active), serverNow: new Date(), history: history.map(publicSession),
    totals: { sessions: totals._count._all, minutes: totals._sum.plannedMinutes ?? 0 },
  };
}
