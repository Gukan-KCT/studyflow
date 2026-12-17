import { useMemo } from 'react';

// The API buckets reviews by UTC day ("YYYY-MM-DD"), so labels are formatted in
// UTC too — otherwise a timezone offset would shift every bar by one day.
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });
const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const parseDay = (key) => new Date(`${key}T00:00:00Z`);

/** Round the axis maximum up to a readable number (1, 2, 5, 10, 20, 50 …). */
function niceMax(value) {
  if (value <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(value));
  for (const m of [1, 2, 2.5, 5, 10]) if (value <= m * pow) return m * pow;
  return 10 * pow;
}

/**
 * 14-day flashcard review chart. `activity` is the `/progress/overview`
 * array of { date, count }, oldest first; the last entry is today.
 */
export default function ActivityChart({ activity }) {
  const stats = useMemo(() => {
    const total = activity.reduce((n, a) => n + a.count, 0);
    const activeDays = activity.filter((a) => a.count > 0).length;
    const best = activity.reduce((b, a) => (a.count > (b?.count ?? 0) ? a : b), null);
    return { total, activeDays, best, max: niceMax(Math.max(0, ...activity.map((a) => a.count))) };
  }, [activity]);

  const todayKey = activity[activity.length - 1]?.date;
  const ticks = [stats.max, stats.max / 2, 0];

  return (
    <div>
      <dl className="mb-5 grid grid-cols-3 gap-4">
        <div>
          <dt className="text-xs text-slate-500">Reviews</dt>
          <dd className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">{stats.total}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Active days</dt>
          <dd className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">
            {stats.activeDays}<span className="text-sm font-normal text-slate-400"> / {activity.length}</span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Best day</dt>
          <dd className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">
            {stats.best ? stats.best.count : '—'}
            {stats.best && <span className="ml-1 text-sm font-normal text-slate-400">{dateFmt.format(parseDay(stats.best.date))}</span>}
          </dd>
        </div>
      </dl>

      <div className="flex gap-3" aria-hidden>
        {/* y-axis */}
        <div className="flex h-40 flex-col justify-between pb-0 text-right text-[11px] tabular-nums text-slate-400">
          {ticks.map((t) => <span key={t} className="-translate-y-1/2 leading-none first:translate-y-0 last:translate-y-0">{t}</span>)}
        </div>

        <div className="min-w-0 flex-1">
          <div className="relative h-40">
            {/* gridlines */}
            {ticks.map((t, i) => (
              <div key={t} className="absolute inset-x-0 border-t border-dashed border-slate-200" style={{ top: `${(i / (ticks.length - 1)) * 100}%` }} />
            ))}
            {/* bars */}
            <div className="absolute inset-0 flex items-end gap-1 sm:gap-1.5">
              {activity.map((a) => {
                const isToday = a.date === todayKey;
                const pct = (a.count / stats.max) * 100;
                const barHeight = a.count === 0 ? '3px' : `${Math.max(pct, 4)}%`;
                return (
                  <div key={a.date} className="group relative flex h-full flex-1 items-end justify-center">
                    <div
                      className={`w-full max-w-7 rounded-t transition-colors ${
                        a.count === 0
                          ? 'bg-slate-100'
                          : isToday
                            ? 'bg-indigo-600'
                            : 'bg-indigo-400/70 group-hover:bg-indigo-500'
                      }`}
                      style={{ height: barHeight }}
                    />
                    {/* hover tooltip, just above the bar */}
                    <div
                      style={{ bottom: `calc(${barHeight} + 6px)` }}
                      className="pointer-events-none absolute z-10 hidden whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] shadow-md group-hover:block">
                      <span className="font-semibold text-slate-900">{a.count}</span>
                      <span className="text-slate-500"> review{a.count === 1 ? '' : 's'} · {dateFmt.format(parseDay(a.date))}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          {/* x-axis */}
          <div className="mt-2 flex gap-1 sm:gap-1.5">
            {activity.map((a, i) => (
              <div key={a.date} className="flex-1 text-center text-[10px] leading-tight text-slate-400">
                <span className={a.date === todayKey ? 'font-semibold text-indigo-600' : ''}>
                  {a.date === todayKey ? 'Today' : i % 2 === 0 && i < activity.length - 2 ? dayFmt.format(parseDay(a.date)).slice(0, 2) : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Screen-reader version of the chart. sr-only sits on a wrapper div because
          tables ignore the 1px height / overflow clip that sr-only relies on. */}
      <div className="sr-only">
      <table>
        <caption>Flashcard reviews per day, last {activity.length} days</caption>
        <thead><tr><th scope="col">Date</th><th scope="col">Reviews</th></tr></thead>
        <tbody>
          {activity.map((a) => (
            <tr key={a.date}><td>{dateFmt.format(parseDay(a.date))}</td><td>{a.count}</td></tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}
//
