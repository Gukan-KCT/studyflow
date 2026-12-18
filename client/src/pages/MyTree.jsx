import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Flame, PartyPopper, X } from 'lucide-react';
import PageShell from '../components/PageShell.jsx';
import { Card, ErrorState, PageLoader, ProgressBar, Tabs } from '../components/ui.jsx';
import AchievementsTab from '../components/tree/AchievementsTab.jsx';
import CollectionTab from '../components/tree/CollectionTab.jsx';
import FocusTab from '../components/tree/FocusTab.jsx';
import LeaderboardTab from '../components/tree/LeaderboardTab.jsx';
import QuestsTab from '../components/tree/QuestsTab.jsx';
import StatsTab from '../components/tree/StatsTab.jsx';
import TasksTab from '../components/tree/TasksTab.jsx';
import TreeTab from '../components/tree/TreeTab.jsx';
import { useSceneBaseline } from '../components/tree/SceneBuddy.jsx';
import { CoinAmount } from '../components/tree/common.jsx';
import { count, useNews, useOverview } from '../components/tree/useGame.js';
import '../components/dashboard/dashboard.css';
import '../components/tree/tree.css';

const TABS = [
  { value: 'tree', label: 'My tree', Panel: TreeTab },
  { value: 'tasks', label: 'My tasks', Panel: TasksTab },
  { value: 'quests', label: 'Quests', Panel: QuestsTab },
  { value: 'focus', label: 'Focus', Panel: FocusTab },
  { value: 'achievements', label: 'Achievements', Panel: AchievementsTab },
  { value: 'stats', label: 'Statistics', Panel: StatsTab },
  { value: 'leaderboard', label: 'Leaderboard', Panel: LeaderboardTab },
  { value: 'collection', label: 'Collection', Panel: CollectionTab },
];

function Summary({ overview }) {
  const { level, profile, streak } = overview;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-slate-700">
      <div className="w-44">
        <div className="mb-1 flex justify-between text-xs">
          <span className="font-semibold text-slate-900">Level {level.level}</span>
          <span className="tabular-nums text-slate-500">{level.into} / {level.needed} XP</span>
        </div>
        <ProgressBar value={level.into} max={level.needed} />
      </div>
      <span className="flex items-center gap-1 font-medium" title="Current streak">
        <Flame aria-hidden className={streak.current ? 'size-4 text-orange-500' : 'size-4 text-slate-400'} />
        {count(streak.current, 'day')}<span className="sr-only"> streak</span>
      </span>
      <CoinAmount value={profile.coins} className="font-medium" />
    </div>
  );
}

function News({ items, onDismiss }) {
  return (
    <div role="status" className="pointer-events-none fixed inset-x-4 bottom-4 z-30 flex flex-col items-end gap-2">
      {items.map((n) => (
        <div key={n.id} className="tr-toast pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-lg">
          <PartyPopper aria-hidden className={n.big ? 'size-5 shrink-0 text-amber-500' : 'size-4 shrink-0 text-emerald-600'} />
          <p className="min-w-0 flex-1 text-sm font-medium text-slate-900">
            {n.title}{n.text && <span className="block text-xs font-normal text-slate-500">{n.text}</span>}
          </p>
          <button type="button" aria-label="Dismiss" onClick={() => onDismiss(n.id)} className="rounded p-1 text-slate-400 hover:bg-slate-100"><X aria-hidden className="size-4" /></button>
        </div>
      ))}
    </div>
  );
}

/** Tree, tasks, quests and the rest of the study game. */
export default function MyTree() {
  const [params, setParams] = useSearchParams();
  const overview = useOverview();
  const { news, celebrate, dismiss } = useNews(overview.data);
  useSceneBaseline(overview.data);
  const tab = TABS.find((t) => t.value === params.get('tab')) ?? TABS[0];
  // On phones the tab row scrolls: keep the open tab in view
  const row = useRef(null);
  useEffect(() => {
    row.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, [tab.value]);
  const open = (value) => setParams(value === 'tree' ? {} : { tab: value });

  return (
    <PageShell tour="tree-header" title="My Tree" description="Your tree grows only when you grow through your work" actions={overview.data && <Summary overview={overview.data} />}>
      <div ref={row}>
        <Tabs data-tour="tree-tabs" className="mb-5" value={tab.value} onChange={open} tabs={TABS.map(({ value, label }) => ({ value, label }))} />
      </div>
      {!overview.data && overview.isPending && <PageLoader />}
      {!overview.data && overview.isError && (
        <Card><ErrorState error={overview.error} onRetry={() => overview.refetch()} title="Couldn’t load your tree" /></Card>
      )}
      {overview.data && (
        <div role="tabpanel" aria-label={tab.label} data-tour="tree-panel">
          <tab.Panel overview={overview.data} celebrate={celebrate} onOpenTab={open} />
        </div>
      )}
      <News items={news} onDismiss={dismiss} />
    </PageShell>
  );
}
