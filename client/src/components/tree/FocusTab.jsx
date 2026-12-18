import { useEffect, useId, useRef, useState } from 'react';
import clsx from 'clsx';
import { Timer } from 'lucide-react';
import { api } from '../../api.js';
import { Badge, Button, EmptyState, Input, Select } from '../ui.jsx';
import { Load, Problem, Section } from './common.jsx';
import { count, formatDate, useFocus, useGameAction, useTasks } from './useGame.js';

const PRESETS = [15, 25, 45, 60];
export const FOCUS_TITLE_MAX = 80; // the server's limit too
export const DEFAULT_FOCUS_NAME = 'Focus time';
const IDEAS = ['DBMS revision', 'Java programming practice', 'Reading a research paper', 'Exam preparation'];
const nameOf = (s) => s.taskTitle || DEFAULT_FOCUS_NAME;
const STATUS = { COMPLETED: ['green', 'Completed'], CANCELLED: ['slate', 'Stopped'], EXPIRED: ['slate', 'Not collected'] };
const clock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

/** Shows the server's timer. Reloading or changing this clock changes nothing. */
function Running({ session, serverNow }) {
  const offset = useRef(new Date(serverNow).getTime() - Date.now());
  const remaining = () => new Date(session.endsAt).getTime() - (Date.now() + offset.current);
  const [left, setLeft] = useState(remaining);
  const [confirming, setConfirming] = useState(false);
  const complete = useGameAction(() => api.post(`/game/focus/${session.id}/complete`));
  const cancel = useGameAction(() => api.post(`/game/focus/${session.id}/cancel`));
  const sent = useRef(false);

  useEffect(() => {
    const tick = () => {
      const ms = remaining();
      setLeft(ms);
      if (ms <= 0 && !sent.current) { sent.current = true; complete.mutate(); }
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [session.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = session.plannedMinutes * 60_000;
  const r = 88;
  const c = 2 * Math.PI * r;
  const finished = left <= 0;
  return (
    <div className="flex flex-col items-center text-center">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Focusing on</p>
      <h3 className="mb-4 mt-1 max-w-full break-words text-xl font-bold text-slate-900" data-testid="focus-name">{nameOf(session)}</h3>
      <div className="relative grid size-52 place-items-center">
        <svg viewBox="0 0 200 200" className="absolute inset-0 -rotate-90" aria-hidden>
          <circle cx="100" cy="100" r={r} fill="none" strokeWidth="10" className="stroke-slate-100" />
          <circle cx="100" cy="100" r={r} fill="none" strokeWidth="10" strokeLinecap="round" className="stroke-indigo-500" strokeDasharray={c} strokeDashoffset={c * Math.max(0, left / total)} />
        </svg>
        <span role="timer" aria-label="Time left" className="text-4xl font-bold tabular-nums text-slate-900">{clock(left)}</span>
      </div>
      <p className="mt-4 text-xs text-slate-500">You can close this page. The timer keeps running, and you can collect your XP up to 2 hours after it ends.</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {finished ? <Button loading={complete.isPending} onClick={() => complete.mutate()}>Collect XP</Button>
          : confirming ? (
            <><Button size="sm" variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>Stop without XP</Button><Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Keep going</Button></>
          ) : <Button size="sm" variant="secondary" onClick={() => setConfirming(true)}>Stop session</Button>}
      </div>
      <Problem error={complete.error || cancel.error} />
    </div>
  );
}

function Start() {
  const tasks = useTasks();
  const id = useId();
  const [minutes, setMinutes] = useState(25);
  const [taskId, setTaskId] = useState('');
  const [name, setName] = useState('');
  const open = (tasks.data?.tasks ?? []).filter((t) => t.status === 'PENDING');
  const linked = open.find((t) => t.id === taskId);
  const title = name.replace(/\s+/g, ' ').trim();
  const start = useGameAction(() => api.post('/game/focus', { minutes, taskId: taskId || null, title: title || null }));
  const shown = title || linked?.title || DEFAULT_FOCUS_NAME;
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); start.mutate(); }}>
      <div>
        <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-700">What are you focusing on?</label>
        <Input
          id={id} value={name} maxLength={FOCUS_TITLE_MAX} autoComplete="off"
          placeholder={`e.g. ${IDEAS[0]} — or leave empty for “${linked?.title ?? DEFAULT_FOCUS_NAME}”`}
          onChange={(e) => setName(e.target.value)} aria-describedby={`${id}-hint`}
        />
        <p id={`${id}-hint`} className="mt-1 flex justify-between gap-2 text-xs text-slate-500">
          <span className="min-w-0 truncate">Name it anything: {IDEAS.slice(1).join(', ')}…</span>
          <span className="shrink-0 tabular-nums">{name.length}/{FOCUS_TITLE_MAX}</span>
        </p>
      </div>
      {open.length > 0 && (
        <div>
          <label htmlFor={`${id}-task`} className="mb-1.5 block text-sm font-medium text-slate-700">Link to a task <span className="font-normal text-slate-500">(optional)</span></label>
          <Select id={`${id}-task`} value={taskId} onChange={(e) => setTaskId(e.target.value)}>
            <option value="">No task</option>
            {open.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </Select>
        </div>
      )}
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium text-slate-700">How long?</legend>
        <div className="grid grid-cols-4 gap-2">
          {PRESETS.map((m) => (
            <label key={m} className={clsx('cursor-pointer rounded-lg border px-2 py-2 text-center text-sm font-medium focus-within:ring-2 focus-within:ring-indigo-500', minutes === m ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-600 hover:border-slate-300')}>
              <input type="radio" name="focus-minutes" className="sr-only" checked={minutes === m} onChange={() => setMinutes(m)} />{m} min
            </label>
          ))}
        </div>
      </fieldset>
      <Button type="submit" loading={start.isPending} className="max-w-full"><Timer aria-hidden className="size-4 shrink-0" /> <span className="truncate">Start “{shown}”</span></Button>
      <p className="text-xs text-slate-500">A finished session earns {Math.floor((minutes * 10) / 25)} XP, up to 40 XP a day. Take a short break after each one.</p>
      <Problem error={start.error} />
    </form>
  );
}

export default function FocusTab() {
  const focus = useFocus();
  return (
    <Load query={focus}>
      {(data) => (
        <div className="grid gap-5 lg:grid-cols-2">
          <Section title={data.active ? 'Focusing' : 'Start a focus session'}>
            {data.active ? <Running key={data.active.id} session={data.active} serverNow={data.serverNow} /> : <Start />}
          </Section>
          <Section title="History" description={`${count(data.totals.sessions, 'session')} finished, ${count(data.totals.minutes, 'minute')} in total`}>
            {data.history.length === 0 ? <EmptyState icon={Timer} title="No sessions yet" description="Your finished sessions will appear here." /> : (
              <ul className="divide-y divide-slate-100">
                {data.history.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 py-2.5 text-sm first:pt-0 last:pb-0">
                    <span className="min-w-0"><span className="block truncate text-slate-800" title={nameOf(s)}>{nameOf(s)}</span><span className="text-xs text-slate-500">{formatDate(s.startedAt)} · {s.plannedMinutes} min</span></span>
                    <Badge tone={STATUS[s.status][0]}>{STATUS[s.status][1]}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      )}
    </Load>
  );
}
