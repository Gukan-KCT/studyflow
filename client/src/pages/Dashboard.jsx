import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Brain, ChartLine, FileText, Flame, LibraryBig, Trophy, Upload } from 'lucide-react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import PageShell from '../components/PageShell.jsx';
import { ErrorState } from '../components/ui.jsx';
import ActivityChart from '../components/dashboard/ActivityChart.jsx';
import {
  Panel, PanelLink, QuickAction, RecentDocuments, RecentQuizzes, StatTile, StatTileSkeleton,
} from '../components/dashboard/DashboardWidgets.jsx';

const quickActions = [
  {
    to: '/library',
    title: 'Upload a document',
    description: 'Add PDFs, Word, PowerPoint or text files, then let AI summarize them.',
    icon: LibraryBig,
  },
  {
    to: '/review',
    title: 'Review flashcards',
    description: 'Spaced repetition keeps your memory sharp — see what’s due today.',
    icon: Brain,
  },
  {
    to: '/progress',
    title: 'Track your progress',
    description: 'Review streaks, quiz scores and study activity at a glance.',
    icon: ChartLine,
  },
];

function greeting(date = new Date()) {
  const h = date.getHours();
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function documentDetail(docs) {
  const parts = [`${docs.ready} ready`];
  if (docs.processing) parts.push(`${docs.processing} processing`);
  if (docs.failed) parts.push(`${docs.failed} failed`);
  return parts.join(' · ');
}

export default function Dashboard() {
  const { user } = useAuth();
  const firstName = user?.name?.split(' ')[0] || 'there';

  // Same queries (and cache keys) as the Progress and Library pages.
  const overview = useQuery({ queryKey: ['progress'], queryFn: () => api.get('/progress/overview') });
  const documents = useQuery({
    queryKey: ['documents', null],
    queryFn: () => api.get('/documents'),
    refetchInterval: (query) => {
      const docs = query.state.data?.documents ?? [];
      return docs.some((d) => d.status === 'PENDING' || d.status === 'PROCESSING') ? 2000 : false;
    },
  });

  const d = overview.data;
  const due = d?.dueCount ?? 0;
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <PageShell>
      {/* ── Header ─────────────────────────────────────────────────────── */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">{today}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 sm:text-[28px]">
            {greeting()}, {firstName}
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-slate-500">
            Welcome back. Turn your study materials into summaries, flashcards and quizzes — then chat with an AI tutor that cites your sources.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            to="/review"
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 shadow-sm transition-colors hover:bg-slate-50"
          >
            <Brain aria-hidden className="size-4" />
            Start review
            {due > 0 && <span className="rounded-full bg-indigo-100 px-1.5 text-xs font-semibold tabular-nums text-indigo-700">{due}</span>}
          </Link>
          <Link
            to="/library"
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white shadow-sm transition-colors hover:bg-indigo-500"
          >
            <Upload aria-hidden className="size-4" /> Upload document
          </Link>
        </div>
      </header>

      {/* ── Key figures ────────────────────────────────────────────────── */}
      <section aria-label="Key figures" className="mt-7 grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {overview.status === 'pending' && [0, 1, 2, 3].map((i) => <StatTileSkeleton key={i} />)}
        {overview.status === 'success' && (
          <>
            <StatTile
              to="/review" icon={Brain} label="Due today" highlight={due > 0}
              value={due}
              detail={`${plural(d.cards, 'card')} in ${plural(d.decks, 'deck')}`}
            />
            <StatTile
              to="/progress" icon={Flame} label="Review streak"
              value={plural(d.streak, 'day')}
              detail={`${plural(d.totalReviews, 'review')} all time`}
            />
            <StatTile
              to="/library" icon={FileText} label="Documents"
              value={d.documents.total}
              detail={documentDetail(d.documents)}
            />
            <StatTile
              to="/progress" icon={Trophy} label="Quiz average"
              value={d.avgScore != null ? `${d.avgScore}%` : '—'}
              detail={`from ${plural(d.attempts, 'attempt')}`}
            />
          </>
        )}
      </section>
      {overview.status === 'error' && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-white">
          <ErrorState title="Couldn’t load your stats" error={overview.error} onRetry={overview.refetch} />
        </div>
      )}

      {d?.documents.needsOcr > 0 && (
        <div role="status" className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            {d.documents.needsOcr} document{d.documents.needsOcr === 1 ? ' needs' : 's need'} OCR (no readable text found) — AI features are unavailable for {d.documents.needsOcr === 1 ? 'it' : 'them'}.
          </span>
        </div>
      )}

      {/* ── Activity + quick actions ───────────────────────────────────── */}
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Panel
          className="lg:col-span-2"
          title="Review activity"
          description="Flashcard reviews per day, last 14 days"
          action={<PanelLink to="/progress">Details</PanelLink>}
        >
          {d ? <ActivityChart activity={d.activity} /> : <div className="h-56 animate-pulse rounded-lg bg-slate-100" aria-hidden />}
        </Panel>

        <Panel title="Quick actions" description="Jump back into studying">
          <div className="-mx-3 -mt-2 space-y-0.5">
            {quickActions.map((a) => <QuickAction key={a.to} {...a} />)}
          </div>
        </Panel>
      </div>

      {/* ── Recent work ────────────────────────────────────────────────── */}
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Panel
          className="lg:col-span-2"
          title="Recent documents"
          description="Your latest uploads"
          action={<PanelLink to="/library">View all</PanelLink>}
        >
          {documents.status === 'pending' && <div className="h-40 animate-pulse rounded-lg bg-slate-100" aria-hidden />}
          {documents.status === 'error' && <ErrorState title="Couldn’t load documents" error={documents.error} onRetry={documents.refetch} />}
          {documents.status === 'success' && <RecentDocuments documents={documents.data.documents.slice(0, 5)} />}
        </Panel>

        <Panel
          title="Recent quiz scores"
          description="Latest completed attempts"
          action={<PanelLink to="/progress">All scores</PanelLink>}
        >
          {d ? <RecentQuizzes attempts={d.recentAttempts} /> : <div className="h-40 animate-pulse rounded-lg bg-slate-100" aria-hidden />}
        </Panel>
      </div>
    </PageShell>
  );
}
