import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowRight, Brain, CalendarClock, FileText, Flame, Layers, Lightbulb, ListChecks, MessageSquare, RotateCcw, ScrollText, Trophy, Upload } from 'lucide-react';
import { Card } from '../ui.jsx';
import { CountUp } from './motion.jsx';

/* Dashboard-only building blocks. They reuse the shared Card but add no
   styles to it, so other pages are unaffected. */

export function Panel({ title, description, action, className, children, style, tour }) {
  return (
    <Card className={clsx('sfd-enter flex flex-col', className)} style={style} data-tour={tour}>
      <div className="flex items-start justify-between gap-3 px-5 pb-1 pt-5">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
          {description && <p className="mt-0.5 text-xs text-slate-500">{description}</p>}
        </div>
        {action}
      </div>
      <div className="flex-1 px-5 pb-5 pt-4">{children}</div>
    </Card>
  );
}

export function PanelLink({ to, children }) {
  return (
    <Link to={to} className="inline-flex shrink-0 items-center gap-1 rounded-md text-xs font-medium text-indigo-600 transition-colors hover:text-indigo-500">
      {children} <ArrowRight aria-hidden className="size-3.5" />
    </Link>
  );
}

const plural = (n, word) => `${word}${n === 1 ? '' : 's'}`;

function Metric({ to, icon: Icon, label, value, decimals, suffix, detail, emphasis }) {
  return (
    <Link
      to={to}
      className="group flex min-w-0 items-center gap-3 rounded-xl p-3 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-indigo-500"
    >
      <span className={clsx('grid size-10 shrink-0 place-items-center rounded-xl transition-transform group-hover:scale-105', emphasis ? 'bg-indigo-600 text-white' : 'bg-indigo-50 text-indigo-600')}>
        <Icon aria-hidden className="size-5" />
      </span>
      <span className="min-w-0">
        <span className="block text-xs text-slate-500">{label}</span>
        <span className="block text-xl font-semibold tracking-tight tabular-nums text-slate-900">
          {value == null ? '—' : <CountUp value={value} decimals={decimals} suffix={suffix} />}
        </span>
        <span className="block truncate text-[11px] text-slate-500">{detail}</span>
      </span>
    </Link>
  );
}

/** One card summarising the learner's state — numbers come from /progress/overview. */
export function Overview({ overview }) {
  if (!overview) {
    return (
      <div className="grid grid-cols-2 gap-2 p-2 lg:grid-cols-4" aria-hidden>
        {[0, 1, 2, 3].map((i) => <div key={i} className="sfd-skeleton h-16 rounded-xl" />)}
      </div>
    );
  }
  const reviews14 = overview.activity.reduce((n, a) => n + a.count, 0);
  const avg = overview.avgScore;
  return (
    <section aria-label="Learning overview" className="grid grid-cols-2 gap-1 p-2 lg:grid-cols-4">
      <Metric to="/flashcards/due" icon={Brain} label="Due for review" value={overview.dueCount} emphasis={overview.dueCount > 0}
        detail={`${overview.cards} ${plural(overview.cards, 'card')} in ${overview.decks} ${plural(overview.decks, 'deck')}`} />
      <Metric to="/progress" icon={Flame} label="Review streak" value={overview.streak} suffix={` ${plural(overview.streak, 'day')}`}
        detail={`${reviews14} ${plural(reviews14, 'review')} in 14 days`} />
      <Metric to="/progress" icon={Trophy} label="Quiz average" value={avg} decimals={avg != null && avg % 1 ? 1 : 0} suffix="%"
        detail={`from ${overview.attempts} ${plural(overview.attempts, 'attempt')}`} />
      <Metric to="/library" icon={FileText} label="Documents" value={overview.documents.total}
        detail={`${overview.documents.ready} ready${overview.documents.processing ? ` · ${overview.documents.processing} processing` : ''}`} />
    </section>
  );
}

const REC_ICONS = {
  REVIEW_DUE: Brain, RETRY_QUIZ: RotateCcw, SUMMARIZE: ScrollText, TAKE_QUIZ: ListChecks,
  MAKE_FLASHCARDS: Layers, UPLOAD: Upload, TUTOR: MessageSquare,
};

const dueFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

/** Deterministic recommendations plus upcoming task deadlines. */
export function UpNext({ recommendations, tasks }) {
  const now = Date.now();
  const soon = (tasks ?? [])
    .filter((t) => t.status === 'PENDING' && t.dueAt && new Date(t.dueAt).getTime() < now + 7 * 86_400_000)
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt))
    .slice(0, 4);

  if (!recommendations) {
    return <div className="space-y-2" aria-hidden>{[0, 1].map((i) => <div key={i} className="sfd-skeleton h-14 rounded-xl" />)}</div>;
  }

  return (
    <div className="space-y-5">
      {recommendations.length === 0 ? (
        <p className="flex items-center gap-2 text-xs text-slate-500"><Lightbulb aria-hidden className="size-4" /> You’re all caught up — nothing pressing right now.</p>
      ) : (
        <ul className="-mx-2 space-y-1">
          {recommendations.map((r, i) => {
            const Icon = REC_ICONS[r.kind] ?? Lightbulb;
            return (
              <li key={r.id} className="sfd-enter" style={{ '--sfd-delay': `${i * 60}ms` }}>
                <Link to={r.href} className="group flex items-start gap-3 rounded-xl p-2 transition-colors hover:bg-slate-50">
                  <span className={clsx('mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg', r.priority === 'HIGH' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600')}>
                    <Icon aria-hidden className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-slate-900">{r.title}</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-slate-500">{r.reason}</span>
                    <span className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 group-hover:text-indigo-500">
                      {r.action} <ArrowRight aria-hidden className="size-3 transition-transform group-hover:translate-x-0.5" />
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {soon.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-semibold text-slate-500">Upcoming deadlines</h3>
          <ul className="space-y-1.5">
            {soon.map((t) => {
              const overdue = new Date(t.dueAt).getTime() < now;
              return (
                <li key={t.id} className="flex items-center gap-2 text-xs">
                  <CalendarClock aria-hidden className={clsx('size-3.5 shrink-0', overdue ? 'text-rose-500' : 'text-slate-400')} />
                  <span className="min-w-0 flex-1 truncate text-slate-700">{t.title}</span>
                  {t.mode === 'AUTO' && <span className="tabular-nums text-slate-500">{t.progress}/{t.target}</span>}
                  <span className={clsx('shrink-0 tabular-nums', overdue ? 'font-medium text-rose-600' : 'text-slate-500')}>
                    {overdue ? 'Overdue' : dueFmt.format(new Date(t.dueAt))}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
//
