import { useId, useState } from 'react';
import { Lightbulb, Sparkles } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../api.js';
import { Button, Input, Select } from '../ui.jsx';
import TaskPanel, { DIFFICULTY_LABEL } from '../dashboard/TaskPanel.jsx';
import { Load, Problem, Section } from './common.jsx';
import { count, formatDate, useCoach, useGameAction, useTasks } from './useGame.js';

function endOfDayIn(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(23, 59, 59, 999);
  return d.toISOString();
}

/** AI suggestions are only saved for the steps the student ticks. */
function Breakdown({ tasks, refreshTasks }) {
  const ids = { task: useId(), title: useId() };
  const [taskId, setTaskId] = useState('');
  const [title, setTitle] = useState('');
  const [chosen, setChosen] = useState(new Set());
  const open = tasks.filter((t) => t.status === 'PENDING' && t.mode === 'MANUAL');
  const task = open.find((t) => t.id === taskId);
  const toggle = (i) => setChosen((set) => {
    const next = new Set(set);
    if (!next.delete(i)) next.add(i);
    return next;
  });

  const ask = useMutation({
    mutationFn: () => api.post('/game/coach/breakdown', task
      ? { title: task.title, description: task.description, dueAt: task.dueAt }
      : { title: title.trim() }),
    onSuccess: (data) => setChosen(new Set(data.steps.map((_, i) => i))),
  });
  const add = useGameAction(async () => {
    // One at a time, so the list keeps the suggested order. Saved steps are
    // unticked at once: retrying after an error cannot add them twice.
    for (const i of [...chosen].sort((a, b) => a - b)) {
      const s = ask.data.steps[i];
      await api.post('/tasks', {
        title: s.title, mode: 'MANUAL', difficulty: s.difficulty, priority: s.priority,
        category: task?.category ?? 'GENERAL', dueAt: endOfDayIn(s.dueInDays),
      });
      toggle(i);
    }
  }, { onSuccess: () => { ask.reset(); setTitle(''); setTaskId(''); } });
  const steps = ask.data?.steps;

  return (
    <Section
      title={<span className="flex items-center gap-2"><Sparkles aria-hidden className="size-4 text-indigo-500" />Split a big task</span>}
      description="AI suggests small steps. You decide what to add."
    >
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); ask.mutate(); }}>
        {open.length > 0 && (
          <div>
            <label htmlFor={ids.task} className="mb-1 block text-xs font-medium text-slate-700">Task</label>
            <Select id={ids.task} value={taskId} onChange={(e) => { setTaskId(e.target.value); ask.reset(); }}>
              <option value="">Something else…</option>
              {open.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
            </Select>
          </div>
        )}
        {!task && (
          <div>
            <label htmlFor={ids.title} className="mb-1 block text-xs font-medium text-slate-700">What do you need to do?</label>
            <Input id={ids.title} value={title} maxLength={200} placeholder="e.g. Prepare the biology presentation" onChange={(e) => setTitle(e.target.value)} />
          </div>
        )}
        <Button type="submit" size="sm" variant="secondary" loading={ask.isPending} disabled={!task && title.trim().length < 3}>Suggest steps</Button>
      </form>
      {ask.error && (
        <>
          <Problem error={ask.error} />
          <p className="mt-2 text-xs text-slate-500">Everything else on this page works without AI.</p>
        </>
      )}
      {steps && (
        <div className="mt-4 border-t border-slate-100 pt-4">
          <ul className="space-y-2">
            {steps.map((s, i) => (
              <li key={i}>
                <label className="flex items-start gap-2.5 text-sm text-slate-800">
                  <input type="checkbox" className="mt-1" checked={chosen.has(i)} onChange={() => toggle(i)} />
                  <span>{s.title}<span className="block text-xs text-slate-500">{DIFFICULTY_LABEL[s.difficulty]} · due {formatDate(endOfDayIn(s.dueInDays))}</span></span>
                </label>
              </li>
            ))}
          </ul>
          <Button size="sm" className="mt-3" disabled={chosen.size === 0} loading={add.isPending} onClick={() => add.mutate(undefined, { onSettled: refreshTasks })}>
            Add {count(chosen.size, 'task')}
          </Button>
          <Problem error={add.error} />
        </div>
      )}
    </Section>
  );
}

function Advice() {
  const coach = useCoach();
  return (
    <Load query={coach}>
      {({ next, overdue, thisWeek, lastWeek, patterns }) => (
        <Section title={<span className="flex items-center gap-2"><Lightbulb aria-hidden className="size-4 text-amber-500" />Your next step</span>}>
          {next ? (
            <div>
              <p className="text-sm font-semibold text-slate-900">{next.title}</p>
              <p className="mt-0.5 text-xs text-slate-500">{next.reason}</p>
            </div>
          ) : <p className="text-sm text-slate-600">No open tasks of your own. Add one, or enjoy the free time.</p>}
          {overdue.length > 0 && (
            <div className="mt-4">
              <h3 className="text-xs font-semibold text-slate-700">Past their deadline</h3>
              <ul className="mt-1 space-y-1 text-sm text-slate-700">
                {overdue.map((t) => (
                  <li key={t.id} className="flex justify-between gap-3">
                    <span className="min-w-0 truncate">{t.title}</span>
                    <span className="shrink-0 text-xs text-slate-500">{formatDate(t.dueAt)}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-slate-500">No harm done. A new date is fine.</p>
            </div>
          )}
          <div className="mt-4 border-t border-slate-100 pt-4">
            <h3 className="text-xs font-semibold text-slate-700">This week so far</h3>
            <p className="mt-1 text-sm text-slate-700">
              {count(thisWeek.tasks, 'task')}, {count(thisWeek.quizzes, 'quiz', 'quizzes')}, {count(thisWeek.reviews, 'review')} and{' '}
              {count(thisWeek.focusMinutes, 'focus minute')} on {count(thisWeek.activeDays, 'day')}.
            </p>
            <p className="mt-1 text-xs text-slate-500">{thisWeek.xp} XP. Last week: {lastWeek.xp} XP.</p>
            {patterns.map((p) => <p key={p} className="mt-1 text-xs text-slate-500">{p}</p>)}
          </div>
        </Section>
      )}
    </Load>
  );
}

export default function TasksTab() {
  const tasks = useTasks();
  return (
    <div className="grid gap-5 lg:grid-cols-12">
      <Section className="lg:col-span-7" title="Study tasks" description="The same list as on your Dashboard">
        <TaskPanel data={tasks.data} isLoading={tasks.status === 'pending'} isError={tasks.status === 'error'} onRetry={tasks.refetch} />
      </Section>
      <div className="min-w-0 space-y-5 lg:col-span-5">
        <Advice />
        <Breakdown tasks={tasks.data?.tasks ?? []} refreshTasks={tasks.refetch} />
      </div>
    </div>
  );
}
