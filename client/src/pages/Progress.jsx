import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ChartLine, Flame, FileText, Layers, ListChecks, Brain, ArrowRight, Loader2, Trophy,
} from 'lucide-react';
import { api } from '../api.js';
import PageShell from '../components/PageShell.jsx';
import { Card, CardHeader, Spinner, ErrorState, Badge, Button, ProgressBar, EmptyState } from '../components/ui.jsx';

function StatCard({ icon: Icon, label, value, sub, tone = 'indigo' }) {
  const tones = {
    indigo: 'bg-indigo-50 text-indigo-600',
    green: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    violet: 'bg-violet-50 text-violet-600',
  };
  return (
    <Card className="p-5">
      <div className="flex items-center gap-3">
        <div className={`grid size-10 shrink-0 place-items-center rounded-lg ${tones[tone]}`}>
          <Icon aria-hidden className="size-5" />
        </div>
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-400">{label}</p>
          <p className="text-xl font-bold text-slate-900">{value}</p>
          {sub && <p className="text-xs text-slate-400">{sub}</p>}
        </div>
      </div>
    </Card>
  );
}

export default function Progress() {
  const overview = useQuery({ queryKey: ['progress'], queryFn: () => api.get('/progress/overview') });

  if (overview.status === 'pending') return <Spinner label="Crunching your stats…" />;
  if (overview.status === 'error') return <ErrorState error={overview.error} onRetry={overview.refetch} />;

  const d = overview.data;
  const maxActivity = Math.max(1, ...d.activity.map((a) => a.count));

  return (
    <PageShell
      title="Progress"
      description="Your study activity and performance"
      actions={
        d.dueCount > 0 && (
          <Link to="/flashcards/due">
            <Button><Brain aria-hidden className="size-4" /> Review {d.dueCount} due cards</Button>
          </Link>
        )
      }
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-tour="progress-stats">
        <StatCard icon={Flame} label="Review streak" value={`${d.streak} day${d.streak === 1 ? '' : 's'}`} sub={`${d.totalReviews} total reviews`} tone="amber" />
        <StatCard icon={FileText} label="Documents" value={d.documents.total} sub={`${d.documents.ready} ready${d.documents.failed ? ` · ${d.documents.failed} failed` : ''}`} />
        <StatCard icon={Layers} label="Flashcards" value={d.cards} sub={`${d.decks} deck${d.decks === 1 ? '' : 's'} · ${d.dueCount} due`} tone="green" />
        <StatCard icon={Trophy} label="Quiz average" value={d.avgScore != null ? `${d.avgScore}%` : '—'} sub={`${d.attempts} completed attempt${d.attempts === 1 ? '' : 's'}`} tone="violet" />
      </div>

      {/* 14-day activity */}
      <Card className="mt-6" data-tour="progress-activity">
        <CardHeader title="Review activity" description="Flashcard reviews per day, last 14 days" />
        <div className="px-5 pb-5 pt-3">
          <div className="flex h-32 items-end gap-1.5" role="img" aria-label="Daily review counts for the last 14 days">
            {d.activity.map((a) => (
              <div key={a.date} className="group relative flex flex-1 flex-col items-center justify-end">
                <span className="mb-1 hidden text-[10px] font-semibold text-slate-600 group-hover:block">
                  {a.count > 0 ? a.count : ''}
                </span>
                <div
                  className={`w-full rounded-t-md transition-all ${a.count > 0 ? 'bg-indigo-500 group-hover:bg-indigo-400' : 'bg-slate-100'}`}
                  style={{ height: `${Math.max(a.count > 0 ? 8 : 3, (a.count / maxActivity) * 100)}%` }}
                  title={`${a.date}: ${a.count} review${a.count === 1 ? '' : 's'}`}
                />
                <span className="mt-1 text-[10px] text-slate-400">{a.date.slice(8)}</span>
              </div>
            ))}
          </div>
        </div>
      </Card>

      {/* Recent quiz attempts */}
      <Card className="mt-6" data-tour="progress-attempts">
        <CardHeader
          title="Recent quiz attempts"
          description="Your latest saved scores"
          actions={
            <Link to="/library" className="text-sm font-medium text-indigo-600 hover:text-indigo-500">
              Take a quiz <ArrowRight aria-hidden className="inline size-3.5" />
            </Link>
          }
        />
        {d.recentAttempts.length === 0 ? (
          <EmptyState
            icon={ListChecks}
            title="No quiz attempts yet"
            description="Generate a quiz from any document — your scores will appear here."
          />
        ) : (
          <ul className="divide-y divide-slate-100">
            {d.recentAttempts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                <div
                  className={`grid size-11 shrink-0 place-items-center rounded-full text-sm font-bold ${
                    a.score >= 80 ? 'bg-emerald-100 text-emerald-700' : a.score >= 50 ? 'bg-amber-100 text-amber-700' : 'bg-rose-100 text-rose-700'
                  }`}
                >
                  {Math.round(a.score)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-800">{a.quiz.title}</p>
                  <p className="text-xs text-slate-400">
                    {a.correctCount}/{a.totalQuestions} correct · {new Date(a.finishedAt).toLocaleString()}
                  </p>
                  <ProgressBar value={a.score} className="mt-1.5 max-w-56" tone={a.score >= 80 ? 'green' : a.score >= 50 ? 'amber' : 'indigo'} />
                </div>
                {a.quiz.documentId && (
                  <Link to={`/documents/${a.quiz.documentId}?tab=quiz&quiz=${a.quiz.id}&attempt=${a.id}`}>
                    <Badge tone="indigo">review quiz</Badge>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {d.documents.needsOcr > 0 && (
        <Card className="mt-6 border-amber-200 bg-amber-50/60 p-4 text-sm text-amber-800">
          {d.documents.needsOcr} document{d.documents.needsOcr === 1 ? ' needs' : 's need'} OCR (no readable text found) — AI features are unavailable for them.
        </Card>
      )}
    </PageShell>
  );
}
//
