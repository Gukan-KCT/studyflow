import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api.js';
import { unlockedAt } from './Island.jsx';

/** Days and streaks follow the student's clock, so the server needs the zone. */
const timezone = () => encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');

// No polling: data is refetched when a page opens and after each action.
const game = (key, url) => ({ queryKey: ['game', ...key], queryFn: () => api.get(url), staleTime: 5_000 });

export const useOverview = () => useQuery(game(['overview'], `/game/overview?tz=${timezone()}`));
export const useShop = () => useQuery(game(['shop'], '/game/shop'));
export const useStats = () => useQuery(game(['stats'], '/game/stats'));
export const useFocus = () => useQuery(game(['focus'], '/game/focus'));
export const useCoach = () => useQuery(game(['coach'], '/game/coach'));
export const useBosses = (enabled) => useQuery({ ...game(['bosses'], '/game/bosses'), enabled });
export const useLeaderboard = (period) => useQuery(game(['leaderboard', period], `/game/leaderboard?period=${period}`));
/** Every task that grew the tree, page by page. */
export const useGrowthHistory = (enabled) => useInfiniteQuery({
  queryKey: ['game', 'growth'], enabled, initialPageParam: 0,
  queryFn: ({ pageParam }) => api.get(`/game/growth?offset=${pageParam}`),
  getNextPageParam: (page) => page.nextOffset ?? undefined,
});
export const useTasks = () => useQuery({ queryKey: ['dashboard-tasks'], queryFn: () => api.get('/tasks'), staleTime: 5_000 });

/** A mutation that refreshes everything the game shows. */
export function useGameAction(mutationFn, { onSuccess } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (data, vars) => {
      onSuccess?.(data, vars, qc);
      return qc.invalidateQueries({ queryKey: ['game'] });
    },
  });
}

/** Good news between two overviews, most important first. */
export function newsBetween(before, after) {
  if (!before || !after) return [];
  const news = [];
  const gained = after.profile.xp - before.profile.xp;
  if (after.tree.index > before.tree.index) news.push({ id: `stage-${after.tree.stage}`, big: true, title: `Your tree is now a ${after.tree.name.toLowerCase()}!` });
  else if (after.tree.reached > before.tree.reached) news.push({ id: `milestone-${after.tree.reached}`, big: true, title: `Growth milestone ${after.tree.reached} of ${after.tree.milestones}`, text: unlockedAt(after.tree.reached) });
  if (after.level.level > before.level.level) news.push({ id: `level-${after.level.level}`, big: true, title: `Level ${after.level.level} reached` });
  const had = new Set(before.achievements.filter((a) => a.earnedAt).map((a) => a.key));
  for (const a of after.achievements) if (a.earnedAt && !had.has(a.key)) news.push({ id: `ach-${a.key}`, big: true, title: `Achievement: ${a.name}`, text: `+${a.coins} coins` });
  const all = (o) => [...o.missions.daily, ...o.missions.weekly, ...(o.missions.boss ? [o.missions.boss] : [])];
  const done = new Set(all(before).filter((m) => m.status === 'COMPLETED').map((m) => m.id));
  for (const m of all(after)) if (m.status === 'COMPLETED' && !done.has(m.id)) news.push({ id: `mission-${m.id}`, title: `Quest done: ${m.title}`, text: `+${m.reward.xp} XP, +${m.reward.coins} coins` });
  const grown = after.tree.xp - before.tree.xp;
  if (grown > 0 && news.length === 0) news.push({ id: `growth-${after.tree.xp}`, title: `+${grown} growth XP`, text: after.tree.milestone?.remaining ? `${after.tree.milestone.remaining} more to the next milestone` : null });
  if (gained > 0 && news.length === 0) news.push({ id: `xp-${after.profile.xp}`, title: `+${gained} XP` });
  return news;
}

export function useNews(overview) {
  const previous = useRef(null);
  const [news, setNews] = useState([]);
  const [celebrate, setCelebrate] = useState(0);
  useEffect(() => {
    if (!overview) return;
    const fresh = newsBetween(previous.current, overview);
    previous.current = overview;
    if (fresh.length === 0) return;
    setNews((list) => [...list.filter((n) => !fresh.some((f) => f.id === n.id)), ...fresh].slice(-4));
    setCelebrate((n) => n + 1);
  }, [overview]);
  useEffect(() => {
    if (news.length === 0) return undefined;
    const t = setTimeout(() => setNews([]), 7000);
    return () => clearTimeout(t);
  }, [news]);
  return { news, celebrate, dismiss: (id) => setNews((list) => list.filter((n) => n.id !== id)) };
}

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
/** "2026-12-17" as a readable date, without shifting it into another zone. */
export const formatDay = (key) => day.format(new Date(`${key}T00:00:00Z`));
const moment = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
export const formatDate = (iso) => moment.format(new Date(iso));
export const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
