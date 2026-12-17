import { DIFFICULTY_LABEL } from '../dashboard/TaskPanel.jsx';
import { useMemo, useState } from 'react';
import { EmptyState } from '../ui.jsx';
import { Load, Section } from './common.jsx';
import { count, formatDay, useStats } from './useGame.js';

const DAY = 86_400_000;
const CELL = 14;
const keyOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const utc = (key) => Date.parse(`${key}T00:00:00Z`);
const shortMonth = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });
const longMonth = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function heatLevel(xp, active) {
  if (xp >= 100) return 4;
  if (xp >= 60) return 3;
  if (xp >= 25) return 2;
  return xp > 0 || active ? 1 : 0;
}

const describe = (d) => `${formatDay(d.date)}: ${d.xp} XP, ${count(d.tasks, 'task')}, ${count(d.activities, 'learning activity', 'learning activities')}`;

function Heatmap({ stats }) {
  const [hover, setHover] = useState(null);
  const { cells, months, weeks } = useMemo(() => {
    const byDate = new Map(stats.days.map((d) => [d.date, d]));
    const first = utc(stats.from);
    const monday = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY;
    const list = [];
    const labels = [];
    for (let t = first; t <= utc(stats.today); t += DAY) {
      const n = Math.round((t - monday) / DAY);
      const col = Math.floor(n / 7);
      const day = byDate.get(keyOf(t)) ?? { date: keyOf(t), xp: 0, tasks: 0, activities: 0, active: false };
      list.push({ ...day, col, row: n % 7 });
      if (new Date(t).getUTCDate() === 1) labels.push({ col, text: shortMonth.format(t) });
    }
    return { cells: list, months: labels, weeks: list.at(-1).col + 1 };
  }, [stats]);
  const point = (e) => {
    const i = e.target.getAttribute('data-i');
    setHover(i == null ? null : cells[Number(i)]);
  };
  const recent = [...stats.days].reverse().slice(0, 60);
  const activeDays = stats.days.filter((d) => d.active).length;

  return (
    <div>
      {/* rtl: on narrow screens the scroll position starts at today */}
      <div className="overflow-x-auto pb-2" dir="rtl">
        <svg
          width={weeks * CELL + 32} height={7 * CELL + 20} role="img"
          aria-label={`Activity in the last year: ${count(activeDays, 'active day')}. Details are in the table below.`}
          onMouseOver={point} onClick={point} onMouseLeave={() => setHover(null)}
        >
          <g direction="ltr">
            {months.map((m) => <text key={`${m.col}${m.text}`} x={30 + m.col * CELL} y="10" className="fill-slate-500 text-[10px]">{m.text}</text>)}
            {['Mon', 'Wed', 'Fri'].map((d, i) => <text key={d} x="0" y={27 + i * 2 * CELL} className="fill-slate-500 text-[10px]">{d}</text>)}
          </g>
          {cells.map((c, i) => (
            <rect
              key={c.date} data-i={i} className="tr-heat" data-level={heatLevel(c.xp, c.active)} data-active={hover?.date === c.date}
              x={30 + c.col * CELL} y={17 + c.row * CELL} width={CELL - 2} height={CELL - 2} rx="3"
            />
          ))}
        </svg>
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>{hover ? describe(hover) : 'Point at or tap a day for details.'}</span>
        <span className="flex items-center gap-1.5">
          Less
          <svg width="72" height="12" aria-hidden>
            {[0, 1, 2, 3, 4].map((l) => <rect key={l} className="tr-heat" data-level={l} x={l * 15} width="12" height="12" rx="3" />)}
          </svg>
          More XP
        </span>
      </div>
      {recent.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-indigo-600">Show as table</summary>
          <div className="mt-2 max-h-64 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500">
                <tr>{['Day', 'XP', 'Tasks', 'Learning activities'].map((h) => <th key={h} scope="col" className="py-1.5 pr-3 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody className="tabular-nums text-slate-700">
                {recent.map((d) => (
                  <tr key={d.date} className="border-t border-slate-100">
                    <td className="py-1.5 pr-3">{formatDay(d.date)}</td><td>{d.xp}</td><td>{d.tasks}</td><td>{d.activities}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

const Stat = ({ label, value, note }) => (
  <div className="min-w-0 rounded-xl border border-slate-200 p-4">
    <dt className="text-xs text-slate-500">{label}</dt>
    <dd className="mt-1 truncate text-lg font-semibold text-slate-900" title={String(value)}>{value}</dd>
    {note && <dd className="text-xs text-slate-500">{note}</dd>}
  </div>
);

function Records({ records, streak }) {
  const { bestDay, bestWeek, bestMonth, hardestTask } = records;
  const { longest } = streak;
  if (!bestDay) return <EmptyState title="No records yet" description="Complete a task or a quiz to set your first one." />;
  return (
    <dl className="grid grid-cols-2 gap-3">
      <Stat label="Most productive day" value={`${bestDay.xp} XP`} note={formatDay(bestDay.date)} />
      <Stat label="Best week" value={`${bestWeek.xp} XP`} note={`From ${formatDay(bestWeek.start)}`} />
      <Stat label="Longest streak" value={count(longest.days, 'day')} note={longest.from && `${formatDay(longest.from)} to ${formatDay(longest.to)}`} />
      {bestMonth && <Stat label="Most consistent month" value={count(bestMonth.activeDays, 'active day')} note={longMonth.format(utc(`${bestMonth.month}-01`))} />}
      {hardestTask && (
        <Stat label="Most difficult task" value={hardestTask.title} note={`${DIFFICULTY_LABEL[hardestTask.difficulty]}, ${formatDay(hardestTask.date)}`} />
      )}
    </dl>
  );
}

export default function StatsTab() {
  const stats = useStats();
  return (
    <Load query={stats}>
      {(s) => (
        <div className="space-y-5">
          <Section title="Your year" description={`Current streak: ${count(s.streak.current, 'day')}`}><Heatmap stats={s} /></Section>
          <div className="grid gap-5 lg:grid-cols-2">
            <Section title="Totals">
              <dl className="grid grid-cols-2 gap-3">
                <Stat label="XP" value={s.totals.xp.toLocaleString()} />
                <Stat label="Tasks completed" value={s.totals.tasks} />
                <Stat label="Quizzes" value={s.totals.quizzes} />
                <Stat label="Due cards reviewed" value={s.totals.reviews} />
                <Stat label="Focus sessions" value={s.totals.focusSessions} />
                <Stat label="Active days" value={s.activeDays} />
              </dl>
            </Section>
            <Section title="Personal records"><Records records={s.records} streak={s.streak} /></Section>
          </div>
        </div>
      )}
    </Load>
  );
}
