import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderWithProviders, screen, waitFor, within } from './test/test-utils.jsx';
import { GREETING, IDLE_LINES, SCENE_MOVES, idleLinesFor, reactionsFor, sceneEvents } from './components/tree/sceneBuddy.js';
import { BUDDY_HOME, BuddyAnchor } from './components/tree/SceneBuddy.jsx';
import Companion from './components/tree/Companion.jsx';
import { readFileSync } from 'node:fs';
import MyTree from './pages/MyTree.jsx';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));

const STAGES = [['seed', 'Seed', 0], ['sprout', 'Sprout', 60], ['plant', 'Small plant', 180], ['young', 'Young tree', 420], ['growing', 'Growing tree', 960], ['mature', 'Mature tree', 2260], ['full', 'Fully developed tree', 5060]].map(([key, name, xp]) => ({ key, name, xp }));
const quest = (over = {}) => ({ id: 'q1', period: 'DAILY', key: 'tasks', title: 'Complete 2 tasks from your list', target: 2, progress: 1, status: 'ACTIVE', endDay: '2026-12-18', reward: { xp: 10, coins: 5 }, tab: 'tasks', href: null, ...over });
const overview = (over = {}) => ({
  profile: { xp: 30, coins: 12, companionEnabled: true, companionName: 'Sprig', leaderboardOptIn: false, nickname: null, avatar: 'leaf' },
  level: { level: 1, xp: 30, into: 30, needed: 100 },
  tree: {
    stage: 'sprout', name: 'Sprout', index: 1, xp: 80, stages: STAGES, milestones: 40, reached: 3, step: 0, steps: 3, progress: 0, waiting: false,
    milestone: { number: 4, start: 60, end: 100, into: 20, needed: 40, remaining: 20 }, next: { key: 'plant', name: 'Small plant', xp: 180, remaining: 100, needs: [] },
  },
  growth: { xp: 80, hard: 1, days: 2, tasksCompleted: 3, today: 15, cap: 120, dailyGoal: { done: 1, target: 3, bonus: 10 }, tasksToNext: 2 },
  companion: { form: 'bud', formName: 'Bud', index: 0, next: { name: 'Leaf sprite', level: 3 } },
  equipped: { species: 'oak', background: 'meadow', season: 'summer', decoration: 'none', effect: 'none', accessory: 'none', outfit: 'student', hair: 'blue' },
  streak: { current: 1, activeToday: true, longest: { days: 1, from: '2026-12-18', to: '2026-12-18' } },
  missions: { daily: [quest()], weekly: [], boss: null, nextBossDay: null, canStartBoss: true, allDailyReward: { xp: 15, coins: 10 } },
  today: { date: '2026-12-18', xp: 30, limits: [{ type: 'TASK', earned: 20, cap: 100 }] },
  achievements: [
    { key: 'first-sprout', name: 'First Sprout', description: 'Grow your seed.', icon: 'sprout', goal: 1, progress: 1, coins: 20, earnedAt: '2026-12-17T10:00:00Z' },
    { key: 'task-master', name: 'Task Master', description: 'Complete 50 tasks.', icon: 'check', goal: 50, progress: 2, coins: 20, earnedAt: null },
  ],
  history: { total: 0, nextOffset: null, entries: [] },
  ...over,
});
/** The same student after finishing one more task. */
const afterTask = (o) => ({ ...o, profile: { ...o.profile, xp: o.profile.xp + 15 }, growth: { ...o.growth, xp: o.growth.xp + 15, tasksCompleted: o.growth.tasksCompleted + 1 } });
const fresh = () => overview({
  profile: { ...overview().profile, xp: 0 },
  tree: { ...overview().tree, stage: 'seed', name: 'Seed', index: 0, xp: 0, reached: 0 },
  growth: { ...overview().growth, xp: 0, tasksCompleted: 0, today: 0, dailyGoal: { done: 0, target: 3, bonus: 10 } },
});

describe('what the tree character reacts to', () => {
  it('celebrates nothing without a real change to compare', () => {
    const o = overview();
    expect(sceneEvents(null, o)).toEqual([]);
    expect(sceneEvents(o, o)).toEqual([]);
    expect(sceneEvents(o, overview())).toEqual([]);
  });

  it('dances for a finished task', () => {
    const [e] = sceneEvents(overview(), afterTask(overview()));
    expect(e).toMatchObject({ kind: 'task', action: 'dance', text: 'Task done! You’re doing amazing!' });
    const two = afterTask(afterTask(overview()));
    expect(sceneEvents(overview(), two)[0].text).toBe('2 tasks done! You’re doing amazing!');
  });

  it('does a victory dance only when the daily goal is first reached', () => {
    const before = overview({ growth: { ...overview().growth, dailyGoal: { done: 2, target: 3, bonus: 10 } } });
    const after = afterTask({ ...before, growth: { ...before.growth, dailyGoal: { done: 3, target: 3, bonus: 10 } } });
    expect(reactionsFor(sceneEvents(before, after))[0]).toMatchObject({ kind: 'goal', action: 'celebrate', text: 'Daily goal done! Victory dance!' });
    // Already reached earlier today: the next task is just a task
    const later = afterTask({ ...after, growth: { ...after.growth, dailyGoal: { done: 4, target: 3, bonus: 10 } } });
    expect(sceneEvents(after, later).map((e) => e.kind)).toEqual(['task']);
  });

  it('cheers for a finished quest, celebrates achievements and jumps when the tree grows', () => {
    const before = overview();
    const quests = { ...before, missions: { ...before.missions, daily: [quest({ status: 'COMPLETED', progress: 2 })] } };
    expect(sceneEvents(before, quests)[0]).toMatchObject({ kind: 'quest', action: 'cheer' });

    const earned = { ...before, achievements: before.achievements.map((a) => (a.key === 'task-master' ? { ...a, earnedAt: '2026-12-18T09:00:00Z' } : a)) };
    expect(sceneEvents(before, earned)[0]).toMatchObject({ kind: 'achievement', action: 'celebrate', text: 'Achievement unlocked: Task Master!' });

    const milestone = { ...before, tree: { ...before.tree, reached: 4 } };
    expect(sceneEvents(before, milestone)[0]).toMatchObject({ kind: 'milestone', action: 'jump' });

    const stage = { ...before, tree: { ...before.tree, stage: 'plant', name: 'Small plant', index: 2, reached: 5 } };
    expect(sceneEvents(before, stage).map((e) => e.kind)).toEqual(['stage']);
    expect(sceneEvents(before, stage)[0].text).toBe('We grew into a small plant! Look how much we’ve grown!');

    const level = { ...before, level: { ...before.level, level: 2 } };
    expect(sceneEvents(before, level)[0]).toMatchObject({ kind: 'level', text: 'Level 2! You’re doing amazing!' });
  });

  it('puts the biggest news first and keeps a busy moment to two reactions', () => {
    const before = overview({ growth: { ...overview().growth, dailyGoal: { done: 2, target: 3, bonus: 10 } } });
    const after = afterTask({
      ...before,
      tree: { ...before.tree, stage: 'plant', name: 'Small plant', index: 2, reached: 5 },
      growth: { ...before.growth, dailyGoal: { done: 3, target: 3, bonus: 10 } },
      missions: { ...before.missions, daily: [quest({ status: 'COMPLETED', progress: 2 })] },
    });
    expect(sceneEvents(before, after).map((e) => e.kind)).toEqual(['stage', 'goal', 'quest', 'task']);
    expect(reactionsFor(sceneEvents(before, after)).map((e) => e.kind)).toEqual(['stage', 'goal']);
  });

  it('offers only kind words that are true for this student', () => {
    expect(IDLE_LINES.map((l) => l.text)).toEqual(expect.arrayContaining([
      'Small steps lead to big achievements!', 'You’re doing amazing!', 'Let’s complete one more task!',
      'Look how much we’ve grown!', 'Your hard work is paying off!', 'Keep going! You’ve got this!',
    ]));
    expect(idleLinesFor(fresh())).toEqual(['Small steps lead to big achievements!', 'Keep going! You’ve got this!']);
    expect(idleLinesFor(overview())).toHaveLength(IDLE_LINES.length);
  });
});

describe('the character inside the My Tree scene', () => {
  let current;
  beforeEach(() => {
    vi.clearAllMocks();
    current = overview();
    api.get.mockImplementation(async (url) => {
      if (url.startsWith('/game/overview')) return current;
      if (url.startsWith('/game/history')) return current.history;
      throw new Error(`unexpected GET ${url}`);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    delete window.matchMedia;
  });

  const stage = () => screen.getByTestId('tree-stage');
  const action = () => within(stage()).getByTestId('tree-buddy').querySelector('.px-char').dataset.action;
  const setOverview = (qc, next) => { current = next; act(() => { qc.setQueryData(['game', 'overview'], next); }); };

  it('greets inside the scene, waving, when My Tree opens', async () => {
    renderWithProviders(<MyTree />, { initialEntries: ['/tree'] });
    const bubble = await screen.findByTestId('tree-bubble');
    expect(bubble).toHaveTextContent(GREETING);
    expect(bubble).toHaveAttribute('role', 'status');
    // The bubble belongs to the scene's own clipped box, never to the page
    expect(bubble.parentElement).toBe(stage());
    expect(stage()).toHaveClass('relative', 'overflow-hidden');
    expect(stage().querySelector('svg')).toBeInTheDocument();
    expect(screen.getAllByTestId('tree-bubble')).toHaveLength(1);
    expect(action()).toBe('wave');
  });

  it('dances and cheers in its bubble when a task is finished', async () => {
    const { queryClient } = renderWithProviders(<MyTree />, { initialEntries: ['/tree'] });
    await screen.findByText(GREETING);
    setOverview(queryClient, afterTask(current));
    // The greeting wave is never cut off: the dance starts once the character is back home
    expect(action()).toBe('wave');
    await waitFor(() => expect(screen.getByTestId('tree-bubble')).toHaveTextContent('Task done! You’re doing amazing!'), { timeout: 4000 });
    expect(action()).toBe('dance');
    expect(screen.getByTestId('tree-bubble').parentElement).toBe(stage());
  });

  it('celebrates progress made on another tab when the student comes back', async () => {
    const { queryClient, user } = renderWithProviders(<MyTree />, { initialEntries: ['/tree'] });
    await screen.findByText(GREETING);
    await user.click(screen.getByRole('tab', { name: 'My tasks' }));
    expect(screen.queryByTestId('tree-stage')).not.toBeInTheDocument();
    current = afterTask({ ...current, missions: { ...current.missions, daily: [quest({ status: 'COMPLETED', progress: 2 })] } });
    act(() => { queryClient.setQueryData(['game', 'overview'], current); });
    await user.click(screen.getByRole('tab', { name: 'My tree' }));
    await waitFor(() => expect(screen.getByTestId('tree-bubble')).toHaveTextContent('Quest complete! Your hard work is paying off!'));
    expect(action()).toBe('cheer');
  });

  it('celebrates a task finished on My tasks even when the visit started there', async () => {
    const { queryClient, user } = renderWithProviders(<MyTree />, { initialEntries: ['/tree?tab=tasks'] });
    await waitFor(() => expect(queryClient.getQueryData(['game', 'overview'])).toBeDefined());
    expect(screen.queryByTestId('tree-stage')).not.toBeInTheDocument();
    setOverview(queryClient, afterTask(current));
    await user.click(screen.getByRole('tab', { name: 'My tree' }));
    await waitFor(() => expect(screen.getByTestId('tree-bubble')).toHaveTextContent('Task done! You’re doing amazing!'));
    expect(action()).toBe('dance');
  });

  it('shows one message at a time and fades it out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { queryClient } = renderWithProviders(<MyTree />, { initialEntries: ['/tree'] });
    await screen.findByText(GREETING);
    // A goal and a task together: the bigger news first, the next one after it
    const before = current;
    setOverview(queryClient, afterTask({ ...before, growth: { ...before.growth, dailyGoal: { done: 3, target: 3, bonus: 10 } } }));
    await act(() => vi.advanceTimersByTimeAsync(2450)); // the greeting wave finishes and settles first
    await waitFor(() => expect(screen.getByTestId('tree-bubble')).toHaveTextContent('Daily goal done! Victory dance!'));
    expect(action()).toBe('celebrate');
    await act(() => vi.advanceTimersByTimeAsync(4700));
    expect(screen.getByTestId('tree-bubble')).toHaveAttribute('data-leaving');
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByTestId('tree-bubble')).toHaveTextContent('Task done! You’re doing amazing!');
    expect(screen.getAllByTestId('tree-bubble')).toHaveLength(1);
    expect(action()).toBe('dance');
    await act(() => vi.advanceTimersByTimeAsync(5200));
    expect(screen.queryByTestId('tree-bubble')).not.toBeInTheDocument();
  });

  it('dances and says something kind now and then while idle, never claiming progress that did not happen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(Math, 'random').mockReturnValue(0); // the first quiet moment comes after 10 s
    current = fresh();
    renderWithProviders(<MyTree />, { initialEntries: ['/tree'] });
    await screen.findByText(GREETING);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    const bubble = screen.getByTestId('tree-bubble');
    expect(bubble).toHaveTextContent('Small steps lead to big achievements!');
    // Kind words are not announced to screen readers; only real news is
    expect(bubble).not.toHaveAttribute('role');
    expect(bubble).toHaveAttribute('aria-hidden', 'true');
    expect(bubble.parentElement).toBe(stage());
    expect(action()).toBe('dance');
    // The next quiet moment is a different move, and words come only every other time
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(action()).toBe('wave');
    expect(screen.queryByTestId('tree-bubble')).not.toBeInTheDocument();
    vi.mocked(Math.random).mockRestore();
  });

  it('keeps still under reduced motion but still shares the news', async () => {
    window.matchMedia = (q) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    const { queryClient } = renderWithProviders(<MyTree />, { initialEntries: ['/tree'] });
    await screen.findByText(GREETING);
    expect(action()).toBeUndefined();
    setOverview(queryClient, afterTask(current));
    await waitFor(() => expect(screen.getByTestId('tree-bubble')).toHaveTextContent('Task done!'));
    expect(action()).toBeUndefined();
  });

  it('stays out of the scene entirely when the companion is turned off', async () => {
    current = overview({ profile: { ...overview().profile, companionEnabled: false } });
    renderWithProviders(<MyTree />, { initialEntries: ['/tree'] });
    await screen.findByTestId('tree-stage');
    await new Promise((r) => setTimeout(r, 700));
    expect(screen.queryByTestId('tree-buddy')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tree-bubble')).not.toBeInTheDocument();
  });

  it('never appears on the other My Tree tabs', async () => {
    const { user } = renderWithProviders(<MyTree />, { initialEntries: ['/tree'] });
    await screen.findByText(GREETING);
    for (const name of ['Quests', 'Achievements', 'Collection']) {
      await user.click(screen.getByRole('tab', { name }));
      expect(screen.queryByTestId('tree-bubble')).not.toBeInTheDocument();
      expect(screen.queryByText(GREETING)).not.toBeInTheDocument();
    }
  });
});

const sprigCss = readFileSync(`${process.cwd()}/src/components/sprig/sprig.css`, 'utf8');
const treeCss = readFileSync(`${process.cwd()}/src/components/tree/tree.css`, 'utf8');

/** The frames of a @keyframes block, as [{ at: ['0%', '100%'], decl: 'transform: none;' }]. */
function framesOf(css, name) {
  const start = css.indexOf(`@keyframes ${name} {`);
  if (start < 0) return null;
  let i = css.indexOf('{', start) + 1;
  const from = i;
  for (let depth = 1; depth; i += 1) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
  return [...css.slice(from, i - 1).matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, at, decl]) => ({ at: at.split(',').map((s) => s.trim()), decl: decl.trim() }));
}
/** The animation a move plays inside the tree scene (a scene-only override wins). */
function animationOf(move) {
  const scoped = treeCss.match(new RegExp(`\\.tr-anchor \\.sg-a-${move} \\{ animation-name: ([\\w-]+)`));
  const shared = sprigCss.match(new RegExp(`\\.sg-a-${move} \\{ animation-name: ([\\w-]+)`));
  return (scoped ?? shared)?.[1];
}

describe('the character’s home spot', () => {
  let current;
  beforeEach(() => {
    vi.clearAllMocks();
    current = overview();
    api.get.mockImplementation(async (url) => {
      if (url.startsWith('/game/overview')) return current;
      if (url.startsWith('/game/history')) return current.history;
      throw new Error(`unexpected GET ${url}`);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete window.matchMedia;
    delete Element.prototype.animate;
  });

  const anchor = () => screen.getByTestId('tree-buddy');
  const body = () => anchor().querySelector('.sg-body');

  it.each(SCENE_MOVES)('%s starts and ends exactly at home', (move) => {
    const name = animationOf(move);
    expect(name).toBeTruthy();
    const frames = [...(framesOf(treeCss, name) ?? framesOf(sprigCss, name))];
    const at = (pct) => frames.find((f) => f.at.includes(pct));
    expect(at('0%').decl).toMatch(/^transform: none;?$/);
    expect(at('100%').decl).toMatch(/^transform: none;?$/);
  });

  it('keeps the same home through many moves, never drifting', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    vi.spyOn(Math, 'random').mockImplementation(() => [0, 0.3, 0.6, 0.9][n++ % 4]);
    renderWithProviders(<MyTree />, { initialEntries: ['/tree'] });
    await screen.findByText(GREETING);
    const home = `translate(${BUDDY_HOME.x} ${BUDDY_HOME.y})`;
    expect(anchor()).toHaveAttribute('transform', home);
    const seen = new Set();
    for (let i = 0; i < 8; i += 1) {
      await act(() => vi.advanceTimersByTimeAsync(17_500));
      seen.add(body().parentElement.closest('.px-char').dataset.action);
      // Whatever it did, the home spot is untouched and no offset is left on the character
      expect(anchor()).toHaveAttribute('transform', home);
      expect(anchor().querySelector('.tr-home')).not.toHaveAttribute('style');
      expect(anchor().querySelector('.tr-home')).not.toHaveAttribute('transform');
    }
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(anchor().querySelector('.px-char').dataset.action).toBeUndefined();
    expect(body().className.baseVal ?? body().getAttribute('class')).not.toMatch(/sg-a-/);
    expect(anchor().querySelector('.tr-buddy')).not.toHaveAttribute('data-moving');
  });

  it('pauses the float while a move plays and picks it up again afterwards', async () => {
    renderWithProviders(<MyTree />, { initialEntries: ['/tree'] });
    await screen.findByText(GREETING);
    expect(anchor().querySelector('.tr-buddy')).toHaveAttribute('data-moving');
    await waitFor(() => expect(anchor().querySelector('.tr-buddy')).not.toHaveAttribute('data-moving'), { timeout: 3000 });
  });

  it('lets a running move finish and come home before celebrating', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { queryClient } = renderWithProviders(<MyTree />, { initialEntries: ['/tree'] });
    await screen.findByText(GREETING);
    await act(() => vi.advanceTimersByTimeAsync(9_700)); // the first quiet-moment dance has begun
    expect(anchor().querySelector('.px-char').dataset.action).toBe('dance');
    current = { ...current, missions: { ...current.missions, daily: [quest({ status: 'COMPLETED', progress: 2 })] } };
    act(() => { queryClient.setQueryData(['game', 'overview'], current); });
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(anchor().querySelector('.px-char').dataset.action).toBe('dance');
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(anchor().querySelector('.px-char').dataset.action).toBe('cheer');
    expect(screen.getByTestId('tree-bubble')).toHaveTextContent('Quest complete!');
  });

  describe('gliding home', () => {
    const scene = (props) => (
      <svg><BuddyAnchor {...props}><Companion form="bud" outfit="student" hair="blue" accessory="none" action={props.action} actionId={props.actionId} /></BuddyAnchor></svg>
    );

    it('glides back from wherever a cut-short move left it, without snapping', () => {
      const animate = vi.fn();
      Element.prototype.animate = animate;
      const { container, rerender } = render(scene({ action: 'spin', actionId: 1 }));
      // Half-way through the spin, something else takes over
      container.querySelector('.sg-body').style.transform = 'translateY(-11px) scaleX(-1)';
      rerender(scene({ action: 'wave', actionId: 2 }));
      expect(animate).toHaveBeenCalledTimes(1);
      expect(animate.mock.contexts[0]).toBe(container.querySelector('.tr-home'));
      expect(animate.mock.calls[0][0]).toEqual([{ transform: 'translateY(-11px) scaleX(-1)' }, { transform: 'none' }]);
      expect(animate.mock.calls[0][1]).toMatchObject({ duration: expect.any(Number), easing: expect.stringMatching(/cubic-bezier/) });
      // The home spot itself never moves
      expect(container.querySelector('.tr-anchor')).toHaveAttribute('transform', 'translate(62 268)');
    });

    it('settles softly after a move that finished at home', () => {
      const animate = vi.fn();
      Element.prototype.animate = animate;
      const { rerender } = render(scene({ action: 'dance', actionId: 1 }));
      rerender(scene({ action: null, actionId: 1 }));
      expect(animate).toHaveBeenCalledTimes(1);
      const [frames] = animate.mock.calls[0];
      expect(frames[0]).toEqual({ transform: 'none' });
      expect(frames.at(-1)).toEqual({ transform: 'none' });
    });

    it('does nothing extra under reduced motion', () => {
      window.matchMedia = (q) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} });
      const animate = vi.fn();
      Element.prototype.animate = animate;
      const { container, rerender } = render(scene({ action: 'spin', actionId: 1 }));
      container.querySelector('.sg-body').style.transform = 'translateY(-11px)';
      rerender(scene({ action: null, actionId: 1 }));
      expect(animate).not.toHaveBeenCalled();
    });
  });
});
