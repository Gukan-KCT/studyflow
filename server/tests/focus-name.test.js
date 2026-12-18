import { describe, it, expect } from 'vitest';
import { FOCUS_TITLE_MAX, cleanFocusTitle, publicSession, startFocus } from '../src/services/game/focus.js';

/** A stand-in for the Prisma transaction: just what startFocus touches. */
function fakeTx({ tasks = [] } = {}) {
  const created = [];
  return {
    created,
    focusSession: {
      findFirst: async () => null, // nothing running yet
      create: async ({ data }) => { const s = { id: 's1', status: 'ACTIVE', endedAt: null, ...data }; created.push(s); return s; },
    },
    studyTask: { findUnique: async ({ where }) => tasks.find((t) => t.id === where.id) ?? null },
  };
}
const profile = { userId: 'u1' };
const task = { id: '2b1d3f9e-0000-4000-8000-000000000001', userId: 'u1', title: 'Write lab report' };

describe('Focus on anything: the session name', () => {
  it('keeps a name as one tidy line, and treats an empty one as none', () => {
    expect(cleanFocusTitle('  DBMS   Revision ')).toBe('DBMS Revision');
    expect(cleanFocusTitle('Exam\npreparation\t\u0007')).toBe('Exam preparation');
    expect(cleanFocusTitle('   ')).toBeNull();
    expect(cleanFocusTitle(null)).toBeNull();
    expect(cleanFocusTitle(42)).toBeNull();
    expect(FOCUS_TITLE_MAX).toBe(80);
  });

  it('saves the student’s own name with the session, and shows it back', async () => {
    const tx = fakeTx();
    const s = await startFocus(tx, profile, { title: '  AI Project Development ', minutes: 25 });
    expect(tx.created[0]).toMatchObject({ userId: 'u1', taskId: null, taskTitle: 'AI Project Development', plannedMinutes: 25 });
    expect(publicSession(s)).toMatchObject({ taskTitle: 'AI Project Development', plannedMinutes: 25 });
  });

  it('prefers the typed name over a linked task’s title, and falls back to the task, then to none', async () => {
    const tx = fakeTx({ tasks: [task] });
    await startFocus(tx, profile, { taskId: task.id, title: 'Reading Research Paper', minutes: 15 });
    await startFocus(tx, profile, { taskId: task.id, title: '  ', minutes: 15 });
    await startFocus(tx, profile, { minutes: 15 });
    expect(tx.created.map((s) => [s.taskId, s.taskTitle])).toEqual([
      [task.id, 'Reading Research Paper'],
      [task.id, 'Write lab report'],
      [null, null], // shown as "Focus time"
    ]);
  });
});
