import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { CalendarClock, ChevronDown, ListTodo, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../../api.js';
import { Button, Modal } from '../ui.jsx';

export const CATEGORY_META = {
  GENERAL: { label: 'General', dot: 'bg-slate-400' },
  DOCUMENT: { label: 'Documents', dot: 'bg-sky-500' },
  FLASHCARDS: { label: 'Flashcards', dot: 'bg-indigo-500' },
  QUIZ: { label: 'Quizzes', dot: 'bg-amber-500' },
  GOAL: { label: 'Study goal', dot: 'bg-emerald-500' },
  AI: { label: 'AI tutor', dot: 'bg-indigo-400' },
  CODING: { label: 'Coding', dot: 'bg-violet-500' },
  PROJECT: { label: 'Project', dot: 'bg-orange-500' },
  PERSONAL: { label: 'Personal', dot: 'bg-rose-400' },
};
const PRIORITY_META = {
  HIGH: { label: 'High', cls: 'bg-rose-100 text-rose-700' },
  MEDIUM: { label: 'Medium', cls: 'bg-amber-100 text-amber-700' },
  LOW: { label: 'Low', cls: 'bg-slate-100 text-slate-600' },
};
export const DIFFICULTY_LABEL = { EASY: 'Easy', MEDIUM: 'Medium', HARD: 'Hard', VERY_HARD: 'Very hard' };
const EFFORT_OPTIONS = [[10, 'Up to 15 minutes'], [25, '15 to 30 minutes'], [45, '30 to 60 minutes'], [90, '1 to 2 hours'], [180, 'More than 2 hours']];
const GROWTH_NOTE = {
  QUICK: 'Done within 5 minutes of adding it, so it counts as a small task',
  DUPLICATE: 'A task with this name already counted today',
  SMALL_LIMIT: 'Today’s limit for small tasks is reached',
  DAILY_LIMIT: 'Today’s growth limit is reached',
  TARGET: 'Ticked before its target was reached, so your tree did not grow',
};

/** Nearest choice for a stored estimate, so any saved number shows up in the form. */
const effortChoice = (minutes) => (minutes ? (EFFORT_OPTIONS.find(([m], i) => minutes <= [15, 30, 60, 120, Infinity][i])?.[0] ?? '') : '');
export function estimateGrowth(rules, difficulty, minutes) {
  if (!rules) return null;
  const factor = minutes ? rules.effort.find((e) => e.maxMinutes == null || minutes <= e.maxMinutes).factor : rules.noEstimate;
  return Math.round(rules.base[difficulty] * factor);
}
const PRIORITY_RANK = { HIGH: 0, MEDIUM: 1, LOW: 2 };

export function plural(unit, n) {
  if (n === 1) return unit;
  if (unit === 'quiz') return 'quizzes';
  if (unit === 'activity') return 'activities';
  return `${unit}s`;
}

const endOfDayIso = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString(); };
const toYmd = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function dueInfo(task, now = new Date()) {
  if (!task.dueAt || task.status === 'COMPLETED') return null;
  const due = new Date(task.dueAt);
  const days = Math.round((new Date(due.getFullYear(), due.getMonth(), due.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
  if (due < now) return { label: 'Overdue', cls: 'text-rose-600' };
  if (days === 0) return { label: 'Due today', cls: 'text-amber-600' };
  if (days === 1) return { label: 'Due tomorrow', cls: 'text-slate-600' };
  return { label: `Due ${dateFmt.format(due)}`, cls: 'text-slate-500' };
}

/* ── Form ──────────────────────────────────────────────────────────── */

const fieldCls = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20';
const labelCls = 'mb-1 block text-xs font-medium text-slate-700';

function Segmented({ value, onChange, options, label }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-lg bg-slate-100 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={clsx(
            'flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors',
            value === o.value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          )}
        >
          {o.icon && <o.icon aria-hidden className="size-3.5" />}{o.label}
        </button>
      ))}
    </div>
  );
}

/** New tasks are simple ones. Tasks made earlier with a target can still be edited. */
export function TaskForm({ open, onClose, metrics, task, growthRules }) {
  const editing = Boolean(task);
  const qc = useQueryClient();
  const ids = { title: useId(), desc: useId(), metric: useId(), target: useId(), min: useId(), due: useId(), cat: useId(), effort: useId() };
  const [form, setForm] = useState(null);

  useEffect(() => {
    if (!open) return;
    setForm(task ? {
      title: task.title, description: task.description ?? '', mode: task.mode, metric: task.metric ?? 'QUIZZES_COMPLETED',
      target: task.target ?? 5, minScore: task.minScore ?? 80, dueAt: toYmd(task.dueAt),
      priority: task.priority, category: task.category, difficulty: task.difficulty ?? 'MEDIUM', effort: effortChoice(task.estimatedMinutes),
    } : {
      title: '', description: '', mode: 'MANUAL', dueAt: '', priority: 'MEDIUM', category: 'GENERAL', difficulty: 'MEDIUM', effort: 45,
    });
  }, [open, task]);

  const save = useMutation({
    mutationFn: (body) => (editing ? api.patch(`/tasks/${task.id}`, body) : api.post('/tasks', body)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['dashboard-tasks'] });
      qc.invalidateQueries({ queryKey: ['dashboard-journey'] });
      qc.invalidateQueries({ queryKey: ['game'] });
      onClose();
    },
  });
  useEffect(() => { if (open) save.reset(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open || !form) return null;
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const metric = metrics.find((m) => m.key === form.metric);
  // Both must agree: on reopening, the form still holds the previous task for one render
  const auto = form.mode === 'AUTO' && task?.mode === 'AUTO';
  const worth = auto ? null : estimateGrowth(growthRules, form.difficulty, Number(form.effort) || null);

  function submit(e) {
    e.preventDefault();
    const body = {
      title: form.title.trim(),
      description: form.description.trim() || null,
      priority: form.priority,
      dueAt: form.dueAt ? endOfDayIso(form.dueAt) : null,
    };
    if (!auto) Object.assign(body, { category: form.category, difficulty: form.difficulty, estimatedMinutes: form.effort === effortChoice(task?.estimatedMinutes) && editing ? task.estimatedMinutes : Number(form.effort) || null });
    if (auto && task.status !== 'COMPLETED') {
      body.target = Number(form.target);
      if (metric?.needsMinScore) body.minScore = Number(form.minScore);
    }
    if (!editing) body.mode = form.mode;
    save.mutate(body);
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit task' : 'New task'}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="sfd-task-form" disabled={save.isPending || !form.title.trim()}>
            {save.isPending ? 'Saving…' : editing ? 'Save changes' : 'Create task'}
          </Button>
        </div>
      }
    >
      <form id="sfd-task-form" onSubmit={submit} className="space-y-4">
        {auto && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div>
              <label htmlFor={ids.metric} className={labelCls}>Activity that counts</label>
              <select id={ids.metric} className={fieldCls} value={form.metric} disabled>
                {metrics.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
              </select>
              {metric && <p className="mt-1 text-xs text-slate-500">{metric.description}</p>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={ids.target} className={labelCls}>Target</label>
                <div className="relative">
                  <input
                    id={ids.target} type="number" min={1} max={1000} required className={clsx(fieldCls, 'pr-20')}
                    value={form.target} disabled={task.status === 'COMPLETED'}
                    onChange={(e) => set({ target: e.target.value })}
                  />
                  <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-slate-400">
                    {metric ? plural(metric.unit, Number(form.target)) : ''}
                  </span>
                </div>
              </div>
              {metric?.needsMinScore && (
                <div>
                  <label htmlFor={ids.min} className={labelCls}>Minimum score</label>
                  <div className="relative">
                    <input id={ids.min} type="number" min={1} max={100} required className={clsx(fieldCls, 'pr-8')} value={form.minScore}
                      disabled={task.status === 'COMPLETED'} onChange={(e) => set({ minScore: e.target.value })} />
                    <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-slate-400">%</span>
                  </div>
                </div>
              )}
            </div>
            <p className="text-xs text-slate-500">Counting since {dateFmt.format(new Date(task.trackFrom))}. The activity and start date can’t be changed.</p>
          </div>
        )}

        <div>
          <label htmlFor={ids.title} className={labelCls}>Title</label>
          <input
            id={ids.title} className={fieldCls} maxLength={200} value={form.title}
            placeholder="e.g. Rewrite lecture 4 notes" required
            onChange={(e) => set({ title: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor={ids.desc} className={labelCls}>Description <span className="font-normal text-slate-400">(optional)</span></label>
          <textarea id={ids.desc} rows={2} maxLength={1000} className={fieldCls} value={form.description} onChange={(e) => set({ description: e.target.value })} />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {!auto && (
            <div>
              <label htmlFor={ids.cat} className={labelCls}>Category</label>
              <select id={ids.cat} className={fieldCls} value={form.category} onChange={(e) => set({ category: e.target.value })}>
                {Object.entries(CATEGORY_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </div>
          )}
          <div>
            <label htmlFor={ids.due} className={labelCls}>Deadline <span className="font-normal text-slate-400">(optional)</span></label>
            <input id={ids.due} type="date" className={fieldCls} value={form.dueAt} onChange={(e) => set({ dueAt: e.target.value })} />
          </div>
        </div>
        <div>
          <span className={labelCls}>Priority</span>
          <Segmented
            label="Priority"
            value={form.priority}
            onChange={(priority) => set({ priority })}
            options={[{ value: 'LOW', label: 'Low' }, { value: 'MEDIUM', label: 'Medium' }, { value: 'HIGH', label: 'High' }]}
          />
        </div>
        {!auto && (
          <div>
            <span className={labelCls}>Difficulty</span>
            <Segmented
              label="Difficulty"
              value={form.difficulty}
              onChange={(difficulty) => set({ difficulty })}
              options={Object.entries(DIFFICULTY_LABEL).map(([value, label]) => ({ value, label }))}
            />
          </div>
        )}
        {!auto && (
          <div>
            <label htmlFor={ids.effort} className={labelCls}>Estimated time</label>
            <select id={ids.effort} className={fieldCls} value={form.effort} onChange={(e) => set({ effort: e.target.value })}>
              <option value="">Not sure</option>
              {EFFORT_OPTIONS.map(([m, label]) => <option key={m} value={m}>{label}</option>)}
            </select>
          </div>
        )}
        {worth != null && !(editing && task.status === 'COMPLETED') && (
          <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700" aria-live="polite">
            Finishing this grows your tree by about <span className="font-semibold">{worth} XP</span>. Adding it grows nothing yet.
          </p>
        )}
        {auto && form.dueAt && <p className="text-xs text-slate-500">Only activity up to the end of the deadline day counts.</p>}
        {save.isError && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{save.error?.message || 'Could not save the task.'}</p>}
      </form>
    </Modal>
  );
}

/* ── List ──────────────────────────────────────────────────────────── */

function CheckMark({ className }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={clsx('sfd-check', className)} aria-hidden>
      <path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TaskItem({ task, metrics, celebrating, onEdit, index, reward, onReward }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const detailsId = useId();
  const done = task.status === 'COMPLETED';
  const auto = task.mode === 'AUTO';
  const metric = metrics.find((m) => m.key === task.metric);
  const due = dueInfo(task);
  const category = CATEGORY_META[task.category] ?? CATEGORY_META.GENERAL;
  const pct = auto && task.target ? Math.min(100, (task.progress / task.target) * 100) : 0;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['dashboard-tasks'] });
    qc.invalidateQueries({ queryKey: ['dashboard-journey'] });
    qc.invalidateQueries({ queryKey: ['game'] });
  };
  const toggle = useMutation({
    mutationFn: () => api.patch(`/tasks/${task.id}`, { completed: !done }),
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: ['dashboard-tasks'] });
      const before = qc.getQueryData(['dashboard-tasks']);
      qc.setQueryData(['dashboard-tasks'], (old) => old && ({
        ...old,
        tasks: old.tasks.map((t) => (t.id === task.id ? { ...t, status: done ? 'PENDING' : 'COMPLETED', completedAt: done ? null : new Date().toISOString() } : t)),
      }));
      return { before };
    },
    onSuccess: (data) => onReward(task.id, data?.reward),
    // Not saved: show the real state again
    onError: (_err, _vars, context) => qc.setQueryData(['dashboard-tasks'], context?.before),
    onSettled: refresh,
  });
  const remove = useMutation({ mutationFn: () => api.delete(`/tasks/${task.id}`), onSuccess: refresh });

  return (
    <li
      style={{ '--sfd-delay': `${Math.min(index, 10) * 40}ms` }}
      className={clsx(
        'sfd-enter rounded-xl border transition-colors duration-300',
        done ? 'border-slate-200 bg-slate-50' : 'border-slate-200 bg-white hover:border-slate-300',
        celebrating && 'sfd-celebrate border-emerald-300'
      )}
    >
      <div className="flex items-start gap-3 px-3 py-2.5">
        <button
          type="button"
          role="checkbox"
          aria-checked={done}
          aria-label={done ? `Mark “${task.title}” as not done` : `Mark “${task.title}” as done`}
          disabled={toggle.isPending}
          onClick={() => toggle.mutate()}
          className={clsx(
            'mt-1.5 grid size-5 shrink-0 place-items-center rounded-md border-2 transition-colors',
            done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 hover:border-indigo-500'
          )}
        >
          {done && <CheckMark className="size-3.5" />}
        </button>

        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls={detailsId}
            className="flex w-full items-start gap-2 text-left"
          >
            <span className={clsx('min-w-0 flex-1 text-sm font-medium transition-colors', done ? 'text-slate-500 line-through decoration-slate-300' : 'text-slate-900')}>
              {task.title}
            </span>
            <ChevronDown aria-hidden className={clsx('mt-0.5 size-4 shrink-0 text-slate-400 transition-transform duration-200', open && 'rotate-180')} />
          </button>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-500">
            <span className="flex items-center gap-1"><span className={clsx('size-1.5 rounded-full', category.dot)} />{category.label}</span>
            <span className={clsx('rounded px-1.5 py-px font-medium', PRIORITY_META[task.priority]?.cls)}>{PRIORITY_META[task.priority]?.label}</span>
            {!auto && task.difficulty && <span>{DIFFICULTY_LABEL[task.difficulty]}</span>}
            {due && <span className={clsx('flex items-center gap-1 font-medium', due.cls)}><CalendarClock aria-hidden className="size-3" />{due.label}</span>}
            {done && task.completedAt && <span className="text-emerald-700">Done {dateFmt.format(new Date(task.completedAt))}</span>}
            {done && reward?.xp > 0 && <span className="sfd-node font-semibold text-emerald-700">+{reward.xp} XP</span>}
            {done && reward?.milestone && <span className="sfd-node font-semibold text-amber-700">{reward.stageUp ? `Your tree is now a ${reward.stageUp.toLowerCase()}` : `Growth milestone ${reward.milestone}`}</span>}
          </div>
          {done && GROWTH_NOTE[reward?.note] && <p className="mt-1 text-[11px] text-slate-500">{GROWTH_NOTE[reward.note]}.</p>}
          {auto && (
            <div className="mt-2">
              <div className="mb-1 flex justify-between text-[11px] text-slate-500">
                <span>
                  <span className="font-semibold tabular-nums text-slate-800">{task.progress}</span> / {task.target} {metric ? plural(metric.unit, task.target) : ''}
                </span>
                <span>{done ? 'Completed' : task.progress >= task.target ? 'Target reached. Tick it off when you’re done' : 'In progress'}</span>
              </div>
              <div
                className="h-1.5 overflow-hidden rounded-full bg-slate-100"
                role="progressbar"
                aria-label={`${task.title} progress`}
                aria-valuemin={0}
                aria-valuemax={task.target}
                aria-valuenow={task.progress}
              >
                <div className={clsx('sfd-bar h-full rounded-full', done ? 'bg-emerald-500' : 'bg-indigo-500')} style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}
        </div>
      </div>

      <div id={detailsId} className="sfd-collapse" data-open={open} inert={!open}>
        <div>
          <div className="space-y-2 border-t border-slate-100 px-3 pb-3 pt-2.5 text-xs text-slate-600">
            {task.description && <p className="whitespace-pre-line">{task.description}</p>}
            {auto && metric && (
              <p className="text-slate-500">
                Counts {metric.description.charAt(0).toLowerCase() + metric.description.slice(1, -1)}
                {task.minScore ? ` (${task.minScore}% or more)` : ''} since {dateFmt.format(new Date(task.trackFrom))}
                {task.dueAt ? `, until ${dateFmt.format(new Date(task.dueAt))}` : ''}.
              </p>
            )}
            <div className="flex items-center gap-1 pt-1">
              {confirming ? (
                <>
                  <span className="mr-1 text-slate-600">Delete this task?</span>
                  <Button size="sm" variant="danger" onClick={() => remove.mutate()} disabled={remove.isPending}>Delete</Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Keep</Button>
                </>
              ) : (
                <>
                  <Button size="sm" variant="ghost" onClick={() => onEdit(task)}><Pencil aria-hidden className="size-3.5" /> Edit</Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}><Trash2 aria-hidden className="size-3.5" /> Delete</Button>
                </>
              )}
            </div>
            {(toggle.isError || remove.isError) && (
              <p role="alert" className="text-rose-600">{(toggle.error || remove.error)?.message || 'Something went wrong.'}</p>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

/** Tasks list with filters, completion animation and live progress. */
export default function TaskPanel({ data, isLoading, isError, onRetry }) {
  const [status, setStatus] = useState('active');
  const [priority, setPriority] = useState('ALL');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [celebrating, setCelebrating] = useState(() => new Set());
  // Tasks finished during this visit stay in the Active list, shown as done.
  const [lingering, setLingering] = useState(() => new Set());
  const [announcement, setAnnouncement] = useState('');
  // Kept here because a row can remount while it is being completed.
  const [rewards, setRewards] = useState({});
  const previous = useRef(null);

  const tasks = data?.tasks ?? [];
  const metrics = data?.metrics ?? [];

  // Celebrate tasks that were just ticked off, here or in another tab.
  useEffect(() => {
    if (!data) return undefined;
    const before = previous.current;
    previous.current = new Map(tasks.map((t) => [t.id, t.status]));
    if (!before) return undefined;
    const finished = tasks.filter((t) => t.status === 'COMPLETED' && before.get(t.id) === 'PENDING');
    if (finished.length === 0) return undefined;
    setCelebrating(new Set(finished.map((t) => t.id)));
    setLingering((s) => new Set([...s, ...finished.map((t) => t.id)]));
    setAnnouncement(`Task completed: ${finished.map((t) => t.title).join(', ')}`);
    const timer = setTimeout(() => setCelebrating(new Set()), 2600);
    return () => clearTimeout(timer);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const counts = useMemo(() => ({
    active: tasks.filter((t) => t.status === 'PENDING').length,
    done: tasks.filter((t) => t.status === 'COMPLETED').length,
  }), [tasks]);

  const visible = useMemo(() => {
    const list = tasks
      .filter((t) => (status === 'all' ? true : status === 'active' ? t.status === 'PENDING' || lingering.has(t.id) : t.status === 'COMPLETED'))
      .filter((t) => priority === 'ALL' || t.priority === priority);
    return list.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'PENDING' ? -1 : 1;
      if (a.status === 'COMPLETED') return new Date(b.completedAt ?? 0) - new Date(a.completedAt ?? 0);
      if (PRIORITY_RANK[a.priority] !== PRIORITY_RANK[b.priority]) return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (a.dueAt || b.dueAt) return new Date(a.dueAt ?? 8.64e15) - new Date(b.dueAt ?? 8.64e15);
      return new Date(b.createdAt) - new Date(a.createdAt);
    });
  }, [tasks, status, priority, lingering]);

  const openNew = () => { setEditing(null); setFormOpen(true); };
  const total = counts.active + counts.done;

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between text-xs text-slate-500">
            <span><span className="font-semibold tabular-nums text-slate-900">{counts.done}</span> of {total} done</span>
            {total > 0 && <span className="tabular-nums">{Math.round((counts.done / total) * 100)}%</span>}
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
            <div className="sfd-bar h-full rounded-full bg-emerald-500" style={{ width: `${total ? (counts.done / total) * 100 : 0}%` }} />
          </div>
        </div>
        <Button size="sm" onClick={openNew} disabled={!data}><Plus aria-hidden className="size-4" /> New task</Button>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Filter tasks by status" className="flex gap-1 rounded-lg bg-slate-100 p-0.5">
          {[['active', `Active ${counts.active}`], ['done', `Done ${counts.done}`], ['all', 'All']].map(([v, label]) => (
            <button
              key={v}
              type="button"
              aria-pressed={status === v}
              onClick={() => { setStatus(v); setLingering(new Set()); }}
              className={clsx('rounded-md px-2.5 py-1 text-xs font-medium transition-colors', status === v ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900')}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-xs text-slate-500">
          Priority
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
            className="rounded-md border border-slate-200 bg-white px-1.5 py-1 text-xs text-slate-700 focus:border-indigo-500 focus:outline-none"
          >
            <option value="ALL">All</option><option value="HIGH">High</option><option value="MEDIUM">Medium</option><option value="LOW">Low</option>
          </select>
        </label>
      </div>

      <p className="sr-only" aria-live="polite">{announcement}</p>

      <div className="mt-3">
        {isLoading && <div className="space-y-2" aria-hidden>{[0, 1, 2].map((i) => <div key={i} className="sfd-skeleton h-16 rounded-xl" />)}</div>}
        {isError && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-3 text-xs text-rose-700">
            Couldn’t load your tasks. <button type="button" onClick={onRetry} className="font-semibold underline">Retry</button>
          </div>
        )}
        {data && visible.length === 0 && (
          <div className="flex flex-col items-center gap-2 py-6 text-center">
            <span className="grid size-10 place-items-center rounded-full bg-indigo-50 text-indigo-600"><ListTodo aria-hidden className="size-5" /></span>
            <p className="text-sm font-medium text-slate-900">
              {total === 0 ? 'Plan your next study steps' : status === 'done' ? 'Nothing completed yet' : 'No tasks here'}
            </p>
            {total === 0 && (
              <p className="max-w-xs text-xs text-slate-500">
                Add a task, then tick it off when you finish it.
              </p>
            )}
          </div>
        )}
        {data && visible.length > 0 && (
          <ul className="space-y-2">
            {visible.map((t, i) => (
              <TaskItem
                key={t.id}
                task={t}
                index={i}
                metrics={metrics}
                celebrating={celebrating.has(t.id)}
                reward={rewards[t.id]}
                onReward={(id, reward) => setRewards((all) => ({ ...all, [id]: reward }))}
                onEdit={(task) => { setEditing(task); setFormOpen(true); }}
              />
            ))}
          </ul>
        )}
      </div>

      <TaskForm open={formOpen} onClose={() => setFormOpen(false)} metrics={metrics} task={editing} growthRules={data?.growthRules} />
    </div>
  );
}
//
