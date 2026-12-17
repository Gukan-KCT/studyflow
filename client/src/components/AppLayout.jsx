import { lazy, Suspense, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import {
  LayoutDashboard, LibraryBig, GraduationCap, Brain, ChartLine, Gauge, Settings, LogOut, Menu, X, Sparkles, Sprout,
} from 'lucide-react';
import { useAuth } from '../auth.jsx';
import { Badge, ErrorBoundary } from './ui.jsx';
import GenerationIndicator from './GenerationIndicator.jsx';

// The companion is an extra: loaded after the app, and never able to break it
const Sprig = lazy(() => import('./sprig/Sprig.jsx'));

const nav = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/tree', label: 'My Tree', icon: Sprout },
  { to: '/library', label: 'Library', icon: LibraryBig },
  { to: '/review', label: 'Review', icon: Brain },
  { to: '/progress', label: 'Progress', icon: ChartLine },
  { to: '/usage', label: 'Usage', icon: Gauge },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export default function AppLayout({ dueCount }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLogout = async () => {
    await logout.mutateAsync();
    navigate('/login');
  };

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center gap-2.5 px-5">
        <div className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-md">
          <GraduationCap aria-hidden className="size-5" />
        </div>
        <div className="leading-tight">
          <div className="text-[15px] font-bold tracking-tight text-slate-900">StudyFlow</div>
          <div className="text-[11px] font-medium text-slate-400">Your AI study workspace</div>
        </div>
      </div>

      <nav className="mt-2 flex-1 space-y-1 px-3" aria-label="Main">
        {nav.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={() => setMobileOpen(false)}
            className={({ isActive }) =>
              clsx(
                'group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              )
            }
          >
            <Icon aria-hidden className="size-[18px]" />
            <span className="flex-1">{label}</span>
            {label === 'Review' && dueCount > 0 && (
              <Badge tone="indigo">{dueCount > 99 ? '99+' : dueCount}</Badge>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="border-t border-slate-200/70 p-3">
        <div className="flex items-center gap-3 rounded-lg px-2 py-2">
          <div className="grid size-9 shrink-0 place-items-center rounded-full bg-slate-200 text-sm font-semibold text-slate-600">
            {(user?.name || user?.email || '?')[0]?.toUpperCase()}
          </div>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-sm font-medium text-slate-800">{user?.name || 'Student'}</div>
            <div className="truncate text-xs text-slate-400">{user?.email}</div>
          </div>
          <button
            onClick={handleLogout}
            title="Sign out"
            aria-label="Sign out"
            className="rounded-md p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-rose-600"
          >
            <LogOut aria-hidden className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="sf-backdrop flex h-full">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white/70 backdrop-blur lg:block">{sidebar}</aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/50" onClick={() => setMobileOpen(false)} aria-hidden />
          <aside className="absolute inset-y-0 left-0 w-72 border-r border-slate-200 bg-white shadow-xl">
            <button
              onClick={() => setMobileOpen(false)}
              aria-label="Close menu"
              className="absolute right-3 top-4 rounded-md p-1.5 text-slate-400 hover:bg-slate-100"
            >
              <X aria-hidden className="size-5" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Topbar */}
        <header className="flex h-16 shrink-0 items-center gap-3 border-b border-slate-200 bg-white/80 px-4 backdrop-blur lg:px-6">
          <button
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 lg:hidden"
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
          >
            <Menu aria-hidden className="size-5" />
          </button>
          <div className="flex items-center gap-2 text-sm text-slate-400">
            <Sparkles aria-hidden className="size-4 text-indigo-400" />
            <span className="hidden sm:inline">Learn faster with AI-generated summaries, flashcards & quizzes</span>
            <span className="sm:hidden">AI study workspace</span>
          </div>
        </header>

        <GenerationIndicator />
        <div className="relative min-h-0 flex-1">
          {/* `relative` keeps absolutely positioned helpers (screen-reader text and
              tables) inside this scroll area. Without it they stretched the whole
              document and a second scrollbar appeared at the right edge. */}
          <main className="relative h-full overflow-y-auto">
            <Outlet />
          </main>
          <ErrorBoundary fallback={<></>}>
            <Suspense fallback={null}><Sprig dueCount={dueCount} /></Suspense>
          </ErrorBoundary>
        </div>
      </div>
    </div>
  );
}
//
