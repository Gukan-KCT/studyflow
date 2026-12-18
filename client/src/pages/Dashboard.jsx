import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Brain, ChartLine, Upload } from 'lucide-react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import PageShell from '../components/PageShell.jsx';
import { Card, ErrorState } from '../components/ui.jsx';
import ActivityChart from '../components/dashboard/ActivityChart.jsx';
import JourneyTimeline, { TimelineSkeleton } from '../components/dashboard/JourneyTimeline.jsx';
import TaskPanel from '../components/dashboard/TaskPanel.jsx';
import { Overview, Panel, PanelLink, UpNext } from '../components/dashboard/DashboardWidgets.jsx';
import '../components/dashboard/dashboard.css';

function greeting(date = new Date()) {
  const h = date.getHours();
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

// Task progress is recounted server-side on every fetch, so polling while the
// Dashboard is open (and refetching on focus) keeps it live.
const LIVE = { refetchOnWindowFocus: true, refetchIntervalInBackground: false };

export default function Dashboard() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const firstName = user?.name?.split(' ')[0] || 'there';
  const tz = -new Date().getTimezoneOffset();

  const overview = useQuery({ queryKey: ['progress'], queryFn: () => api.get('/progress/overview'), refetchInterval: 60_000, ...LIVE });
  const tasks = useQuery({ queryKey: ['dashboard-tasks'], queryFn: () => api.get('/tasks'), refetchInterval: 15_000, ...LIVE });
  const journey = useQuery({ queryKey: ['dashboard-journey'], queryFn: () => api.get(`/dashboard/journey?tz=${tz}`), refetchInterval: 30_000, ...LIVE });

  // A task that completes is also a timeline milestone and may change the stats.
  const completed = tasks.data?.tasks.filter((t) => t.status === 'COMPLETED').length;
  const lastCompleted = useRef(completed);
  useEffect(() => {
    if (completed == null) return;
    if (lastCompleted.current != null && completed > lastCompleted.current) {
      qc.invalidateQueries({ queryKey: ['dashboard-journey'] });
      qc.invalidateQueries({ queryKey: ['progress'] });
    }
    lastCompleted.current = completed;
  }, [completed, qc]);

  const d = overview.data;
  const due = d?.dueCount ?? 0;
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    // `relative` gives the Dashboard's absolutely positioned helpers (screen-reader
    // table, live region, tooltips) a containing block inside <main>'s scroll area;
    // without it they were placed against the document and stretched it, adding a
    // second scrollbar and empty space under the page.
    <PageShell className="relative">
      <div className="relative">
        {/* Ambient light behind the header; static for reduced-motion users */}
        <div aria-hidden className="pointer-events-none absolute -top-28 left-1/4 h-72 w-2/3">
          <div
            className="sfd-ambient absolute inset-0"
            style={{ background: 'radial-gradient(closest-side, color-mix(in oklab, var(--color-indigo-500) 14%, transparent), transparent)' }}
          />
        </div>

        {/* ── Header ─────────────────────────────────────────────────── */}
        <header className="sfd-enter relative flex flex-wrap items-end justify-between gap-4" data-tour="dash-header">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">{today}</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 sm:text-[28px]">
              {greeting()}, {firstName}
            </h1>
            <p className="mt-1.5 max-w-2xl text-sm text-slate-500">
              Here’s your learning journey — what you’ve studied, what’s next, and the goals you’re working towards.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              to="/progress"
              className="inline-flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
            >
              <ChartLine aria-hidden className="size-4" /> Progress
            </Link>
            <Link
              to="/flashcards/due"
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

        {/* ── Learning overview ──────────────────────────────────────── */}
        <Card className="sfd-enter relative mt-6" style={{ '--sfd-delay': '60ms' }} data-tour="dash-overview">
          {overview.status === 'error' ? (
            <ErrorState title="Couldn’t load your stats" error={overview.error} onRetry={overview.refetch} />
          ) : (
            <Overview overview={d} />
          )}
        </Card>

        {d?.documents.needsOcr > 0 && (
          <div role="status" className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              {d.documents.needsOcr} document{d.documents.needsOcr === 1 ? ' needs' : 's need'} OCR (no readable text found) — AI features are unavailable for {d.documents.needsOcr === 1 ? 'it' : 'them'}.
            </span>
          </div>
        )}
      </div>

      <div className="mt-4 grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
        {/* ── Journey + progress ───────────────────────────────────────── */}
        <div className="min-w-0 space-y-4 lg:col-span-7">
          <Panel
            title="Learning journey"
            tour="dash-journey"
            description={`Everything you’ve studied in the last ${journey.data?.windowDays ?? 30} days`}
            action={<PanelLink to="/library">Library</PanelLink>}
            style={{ '--sfd-delay': '120ms' }}
          >
            {journey.status === 'pending' && <TimelineSkeleton />}
            {journey.status === 'error' && <ErrorState title="Couldn’t load your activity" error={journey.error} onRetry={journey.refetch} />}
            {journey.status === 'success' && <JourneyTimeline events={journey.data.events} windowDays={journey.data.windowDays} />}
          </Panel>

          <Panel
            title="Review activity"
            description="Flashcard reviews per day, last 14 days"
            action={<PanelLink to="/progress">Details</PanelLink>}
            style={{ '--sfd-delay': '180ms' }}
          >
            {d ? <ActivityChart activity={d.activity} /> : <div className="sfd-skeleton h-56 rounded-lg" aria-hidden />}
          </Panel>
        </div>

        {/* ── Tasks + recommendations ─────────────────────────────────── */}
        <div className="order-first min-w-0 space-y-4 lg:order-none lg:col-span-5">
          <Panel tour="dash-tasks" title="Study tasks" description="Tick tasks off when you finish them" action={<PanelLink to="/tree">My Tree</PanelLink>} style={{ '--sfd-delay': '160ms' }}>
            <TaskPanel data={tasks.data} isLoading={tasks.status === 'pending'} isError={tasks.status === 'error'} onRetry={tasks.refetch} />
          </Panel>

          <Panel tour="dash-upnext" title="Up next" description="Suggestions based on your own activity" style={{ '--sfd-delay': '220ms' }}>
            {journey.status === 'error' ? (
              <p className="text-xs text-slate-500">Suggestions are unavailable right now.</p>
            ) : (
              <UpNext recommendations={journey.data?.recommendations} tasks={tasks.data?.tasks} />
            )}
          </Panel>
        </div>
      </div>
    </PageShell>
  );
}
//
