import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { Check, Coins } from 'lucide-react';
import { Card, CardHeader, ErrorState, PageLoader, ProgressBar } from '../ui.jsx';

export function Section({ title, description, actions, children, className }) {
  return (
    <Card className={clsx('min-w-0', className)}>
      <CardHeader title={title} description={description} actions={actions} />
      <div className="p-5">{children}</div>
    </Card>
  );
}

/** Loading and error handling shared by every tab. */
export function Load({ query, children }) {
  if (query.status === 'pending') return <PageLoader />;
  if (query.status === 'error') return <Card><ErrorState error={query.error} onRetry={() => query.refetch()} /></Card>;
  return children(query.data);
}

export function Problem({ error }) {
  return error ? <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{error.message || 'Something went wrong.'}</p> : null;
}

export function CoinAmount({ value, className }) {
  return <span className={clsx('inline-flex items-center gap-1 tabular-nums', className)}><Coins aria-hidden className="size-3.5 text-amber-500" />{value}<span className="sr-only"> coins</span></span>;
}

export function QuestRow({ quest, onOpenTab }) {
  const done = quest.status === 'COMPLETED';
  const cls = 'text-xs font-semibold text-indigo-600 hover:text-indigo-700';
  return (
    <li className={clsx('rounded-xl border px-3.5 py-3', done ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200')}>
      <div className="flex items-start justify-between gap-3">
        <p className="flex min-w-0 items-start gap-1.5 text-sm font-medium text-slate-900">
          {done && <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-emerald-600" />}{quest.title}
        </p>
        <span className="shrink-0 text-xs tabular-nums text-slate-500">{quest.progress} / {quest.target}</span>
      </div>
      <ProgressBar className="mt-2" value={quest.progress} max={quest.target} tone={done ? 'green' : 'indigo'} />
      <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
        <span className="flex items-center gap-2">+{quest.reward.xp} XP <CoinAmount value={`+${quest.reward.coins}`} /></span>
        {done ? <span className="font-medium text-emerald-700">Done</span>
          : quest.href ? <Link to={quest.href} className={cls} aria-label={`Go to: ${quest.title}`}>Go</Link>
          : quest.tab ? <button type="button" className={cls} aria-label={`Go to: ${quest.title}`} onClick={() => onOpenTab(quest.tab)}>Go</button> : null}
      </div>
    </li>
  );
}
