import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, waitFor, within } from './test/test-utils.jsx';
import { newsBetween } from './components/tree/useGame.js';
import { ISLAND, unlockedAt } from './components/tree/Island.jsx';
import { GROUND_Y, buildPine, buildTree } from './components/tree/treeShape.js';
import { estimateGrowth } from './components/dashboard/TaskPanel.jsx';
import TreeScene from './components/tree/TreeScene.jsx';
import MyTree from './pages/MyTree.jsx';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));

const STAGES = [['seed', 'Seed', 0], ['sprout', 'Sprout', 60], ['plant', 'Small plant', 180], ['young', 'Young tree', 420], ['growing', 'Growing tree', 960], ['mature', 'Mature tree', 2260], ['full', 'Fully developed tree', 5060]].map(([key, name, xp]) => ({ key, name, xp }));
const RULES = { base: { EASY: 5, MEDIUM: 15, HARD: 30, VERY_HARD: 50 }, effort: [{ maxMinutes: 15, factor: 0.6 }, { maxMinutes: 60, factor: 1 }, { maxMinutes: null, factor: 1.4 }], noEstimate: 0.8 };
const quest = (over = {}) => ({ id: 'q1', period: 'DAILY', key: 'tasks', title: 'Complete 2 tasks from your list', target: 2, progress: 1, status: 'ACTIVE', endDay: '2026-12-17', reward: { xp: 10, coins: 5 }, tab: 'tasks', href: null, ...over });
const overview = (over = {}) => ({
  profile: { xp: 30, coins: 12, companionEnabled: true, companionName: 'Sprig', leaderboardOptIn: false, nickname: null, avatar: 'leaf' },
  level: { level: 1, xp: 30, into: 30, needed: 100 },
  tree: {
    stage: 'sprout', name: 'Sprout', index: 1, xp: 80, stages: STAGES, milestones: 40, reached: 3, step: 0, steps: 3, progress: 0, waiting: false,
    milestone: { number: 4, start: 60, end: 100, into: 20, needed: 40, remaining: 20 }, next: { key: 'plant', name: 'Small plant', xp: 180, remaining: 100, needs: [] },
  },
  growth: { xp: 80, hard: 1, days: 2, tasksCompleted: 3, today: 15, cap: 120, dailyGoal: { done: 1, target: 3, bonus: 10 }, tasksToNext: 2 },
  companion: { form: 'bud', formName: 'Bud', index: 0, next: { name: 'Leaf sprite', level: 3 } },
  equipped: { species: 'oak', background: 'meadow', season: 'summer', decoration: 'none', effect: 'none', accessory: 'none' },
  streak: { current: 1, activeToday: true, longest: { days: 1, from: '2026-12-17', to: '2026-12-17' } },
  missions: { daily: [quest()], weekly: [quest({ id: 'w1', period: 'WEEKLY', title: 'Study on 4 days this week', tab: 'stats' })], boss: null, nextBossDay: null, canStartBoss: true, allDailyReward: { xp: 15, coins: 10 } },
  today: { date: '2026-12-17', xp: 30, limits: [{ type: 'TASK', earned: 20, cap: 100 }] },
  achievements: [
    { key: 'first-sprout', name: 'First Sprout', description: 'Grow your seed.', icon: 'sprout', goal: 1, progress: 1, coins: 20, earnedAt: '2026-12-17T10:00:00Z' },
    { key: 'task-master', name: 'Task Master', description: 'Complete 50 tasks.', icon: 'check', goal: 50, progress: 2, coins: 20, earnedAt: null },
  ],
  history: {
    total: 3, nextOffset: 1,
    entries: [{ id: 'e1', title: 'Read chapter 3', difficulty: 'MEDIUM', automatic: false, growth: 17, total: 80, at: '2026-12-17T10:00:00Z', parts: { base: 15, onTime: 2, streak: 0, goal: 0 }, note: null, milestone: 3, stage: 'Sprout' }],
  },
  ...over,
});
const task = { id: 't1', title: 'Write lab report', mode: 'MANUAL', status: 'PENDING', category: 'CODING', priority: 'HIGH', difficulty: 'HARD', createdAt: '2026-12-17T08:00:00Z' };
const coach = { next: { id: 't1', title: 'Write lab report', reason: 'You marked it as high priority.' }, overdue: [], pending: 1, patterns: [], thisWeek: { xp: 5, tasks: 1, quizzes: 0, reviews: 0, focusMinutes: 0, activeDays: 1 }, lastWeek: { xp: 0 } };

let routes;
beforeEach(() => {
  vi.clearAllMocks();
  routes = { '/game/overview': overview(), '/tasks': { tasks: [task], metrics: [], growthRules: RULES }, '/game/coach': coach };
  api.get.mockImplementation(async (url) => {
    const data = routes[url.split('?')[0]];
    if (data instanceof Error) throw data;
    if (!data) throw new Error(`unexpected GET ${url}`);
    return data;
  });
});
const open = (tab) => renderWithProviders(<MyTree />, { initialEntries: [tab ? `/tree?tab=${tab}` : '/tree'] });

describe('My Tree', () => {
  it('shows the tree, growth, quests and companion, and opens the matching tab', async () => {
    const { user } = open();
    expect(await screen.findByRole('img', { name: 'Your tree: Sprout' })).toBeInTheDocument();
    expect(screen.getByText('20 more growth XP to the next milestone, about 2 tasks like your recent ones.')).toBeInTheDocument();
    expect(screen.getByText('20 / 40 XP')).toBeInTheDocument();
    expect(screen.getByText('Milestone 3 of 40')).toBeInTheDocument();
    expect(screen.getByText('Daily goal: 3 medium or harder tasks')).toBeInTheDocument();
    expect(screen.getByText('Sprig')).toBeInTheDocument();
    expect(api.get.mock.calls[0][0]).toMatch(/^\/game\/overview\?tz=\w+/);
    await user.click(screen.getByRole('button', { name: /Go to: Complete 2 tasks/ }));
    expect(screen.getByRole('tab', { name: 'My tasks' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('checkbox', { name: /Write lab report/ })).toBeInTheDocument();
  });

  it('offers a retry when loading fails', async () => {
    routes['/game/overview'] = new Error('Server is away');
    const { user } = open();
    expect(await screen.findByText('Server is away')).toBeInTheDocument();
    routes['/game/overview'] = overview();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('img', { name: /Your tree/ })).toBeInTheDocument();
  });

  it('shows the XP the server paid for a task and announces new growth', async () => {
    const { user } = open('tasks');
    api.patch.mockImplementation(async () => {
      routes['/tasks'] = { tasks: [{ ...task, status: 'COMPLETED', completedAt: '2026-12-17T11:00:00Z' }], metrics: [] };
      routes['/game/overview'] = overview({ tree: { ...overview().tree, stage: 'plant', name: 'Small plant', index: 2, reached: 6, xp: 181 }, profile: { ...overview().profile, xp: 165 } });
      return { task: {}, reward: { xp: 35, coins: 7, growth: 35, milestone: 4, note: 'DAILY_LIMIT' } };
    });
    await user.click(await screen.findByRole('checkbox', { name: /Write lab report/ }));
    expect(await screen.findByText('+35 XP')).toBeInTheDocument();
    expect(screen.getByText('Growth milestone 4')).toBeInTheDocument();
    expect(screen.getByText('Today’s growth limit is reached.')).toBeInTheDocument();
    expect(await screen.findByText('Your tree is now a small plant!')).toBeInTheDocument();
  });

  it('lists which tasks grew the tree and loads the rest on request', async () => {
    const { user } = open();
    expect(await screen.findByText('Read chapter 3')).toBeInTheDocument();
    expect(screen.getByText('Medium · +2 before deadline')).toBeInTheDocument();
    expect(screen.getByText('Grew into a sprout')).toBeInTheDocument();
    routes['/game/growth'] = { total: 3, nextOffset: null, entries: [...overview().history.entries, { ...overview().history.entries[0], id: 'e0', title: 'Older task', milestone: 2, stage: null }] };
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Older task')).toBeInTheDocument();
    expect(screen.getByText(`Milestone 2: ${unlockedAt(2)}`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('explains what is missing when points alone are not enough', async () => {
    const o = overview();
    routes['/game/overview'] = overview({ tree: { ...o.tree, stage: 'young', name: 'Young tree', index: 3, xp: 990, reached: 15, waiting: true, milestone: { number: 16, start: 870, end: 960, into: 90, needed: 90, remaining: 0 }, next: { key: 'growing', name: 'Growing tree', xp: 960, remaining: 0, needs: [{ key: 'hard', need: 5, have: 2 }, { key: 'days', need: 12, have: 12 }] } } });
    open();
    expect(await screen.findByText(/You have enough growth XP/)).toBeInTheDocument();
    expect(screen.getByText('5 hard tasks')).toBeInTheDocument();
    expect(screen.getByText('2 / 5')).toBeInTheDocument();
  });

  it('shows what a task is worth while choosing difficulty and time, and saves both', async () => {
    api.post.mockResolvedValue({ task: {} });
    const { user } = open('tasks');
    await user.click(await screen.findByRole('button', { name: 'New task' }));
    await user.type(screen.getByLabelText('Title'), 'Write essay');
    await user.click(screen.getByRole('radio', { name: 'Very hard' }));
    expect(screen.getByText('50 XP')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Estimated time'), 'More than 2 hours');
    expect(screen.getByText('70 XP')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create task' }));
    expect(api.post).toHaveBeenCalledWith('/tasks', expect.objectContaining({ title: 'Write essay', difficulty: 'VERY_HARD', estimatedMinutes: 180 }));
    expect(estimateGrowth(RULES, 'MEDIUM', null)).toBe(12);
    expect(estimateGrowth(undefined, 'MEDIUM', 45)).toBeNull();
  });

  it('adds only the AI steps that stay ticked', async () => {
    const { user } = open('tasks');
    api.post.mockImplementation(async (url) => (url.endsWith('breakdown')
      ? { steps: [{ title: 'Collect data', difficulty: 'EASY', priority: 'HIGH', dueInDays: 1 }, { title: 'Draw charts', difficulty: 'MEDIUM', priority: 'LOW', dueInDays: 2 }] }
      : { task: {} }));
    await user.selectOptions(await screen.findByLabelText('Task'), 't1');
    await user.click(screen.getByRole('button', { name: 'Suggest steps' }));
    await user.click(await screen.findByRole('checkbox', { name: /Draw charts/ }));
    await user.click(screen.getByRole('button', { name: 'Add 1 task' }));
    await waitFor(() => expect(screen.queryByText('Collect data')).not.toBeInTheDocument());
    const created = api.post.mock.calls.filter(([url]) => url === '/tasks');
    expect(created).toHaveLength(1);
    expect(created[0][1]).toMatchObject({ title: 'Collect data', mode: 'MANUAL', difficulty: 'EASY', category: 'CODING' });
  });

  it('separates earned and locked achievements', async () => {
    open('achievements');
    expect(await screen.findByText('1 of 2 unlocked')).toBeInTheDocument();
    const items = screen.getAllByRole('listitem');
    expect(within(items[0]).getByText(/^Earned /)).toBeInTheDocument();
    expect(within(items[1]).getByText('2 / 50')).toBeInTheDocument();
  });

  it('asks the server to finish a focus session whose time is over', async () => {
    const now = Date.now();
    routes['/game/focus'] = { active: { id: 'f1', plannedMinutes: 10, status: 'ACTIVE', startedAt: new Date(now - 601_000), endsAt: new Date(now - 1000) }, serverNow: new Date(now), history: [], totals: { sessions: 0, minutes: 0 } };
    api.post.mockResolvedValue({ session: {}, reward: { xp: 4 } });
    open('focus');
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/game/focus/f1/complete'));
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('starts a focus session on anything, under the student’s own name, and keeps that name in view and in history', async () => {
    const now = Date.now();
    routes['/game/focus'] = {
      active: null, serverNow: new Date(now), totals: { sessions: 1, minutes: 25 },
      history: [{ id: 'f0', taskTitle: 'Reading research paper', plannedMinutes: 25, status: 'COMPLETED', startedAt: new Date(now - 86_400_000) }],
    };
    api.post.mockResolvedValue({ session: {}, serverNow: new Date(now) });
    const { user } = open('focus');
    const name = await screen.findByLabelText('What are you focusing on?');
    expect(name).toHaveAttribute('maxlength', '80'); // long names are stopped at the server's limit
    expect(screen.getByRole('button', { name: /Start “Focus time”/ })).toBeInTheDocument(); // the default when left empty
    await user.type(name, '  DBMS   Revision ');
    await user.click(screen.getByRole('button', { name: /Start “DBMS Revision”/ }));
    expect(api.post).toHaveBeenCalledWith('/game/focus', { minutes: 25, taskId: null, title: 'DBMS Revision' });
    expect(screen.getByText('Reading research paper')).toBeInTheDocument(); // earlier sessions keep their names
  });

  it('shows the session’s name prominently while it runs', async () => {
    const now = Date.now();
    routes['/game/focus'] = { active: { id: 'f1', taskTitle: 'Java Programming Practice', plannedMinutes: 25, status: 'ACTIVE', startedAt: new Date(now), endsAt: new Date(now + 25 * 60_000) }, serverNow: new Date(now), history: [], totals: { sessions: 0, minutes: 0 } };
    open('focus');
    expect(await screen.findByTestId('focus-name')).toHaveTextContent('Java Programming Practice');
    expect(screen.getByRole('timer')).toBeInTheDocument();
  });

  it('follows the server clock when the computer clock is wrong', async () => {
    const serverNow = Date.now() + 3_600_000;
    routes['/game/focus'] = { active: { id: 'f1', plannedMinutes: 25, status: 'ACTIVE', startedAt: new Date(serverNow), endsAt: new Date(serverNow + 25 * 60_000) }, serverNow: new Date(serverNow), history: [], totals: { sessions: 0, minutes: 0 } };
    open('focus');
    expect((await screen.findByRole('timer')).textContent).toMatch(/^(25:00|24:5\d)$/);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('explains what others see before joining the leaderboard', async () => {
    routes['/game/leaderboard'] = { joined: false, profile: overview().profile, avatars: ['leaf', 'star'] };
    api.patch.mockResolvedValue({});
    const { user } = open('leaderboard');
    expect(await screen.findByText(/never see your name, email/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Nickname'), 'Maple');
    await user.click(screen.getByRole('radio', { name: 'star' }));
    await user.click(screen.getByRole('button', { name: 'Join the leaderboard' }));
    expect(api.patch).toHaveBeenCalledWith('/game/profile', { leaderboardOptIn: true, nickname: 'Maple', avatar: 'star' });
  });

  it('previews an item and blocks buying it without enough coins', async () => {
    const item = (id, price, owned) => ({ key: `season:${id}`, slot: 'season', id, name: id, price, minLevel: 1, owned });
    routes['/game/shop'] = { coins: 12, level: 1, equipped: overview().equipped, history: [], slots: [{ key: 'season', label: 'Seasons', items: [item('summer', 0, true), item('autumn', 50, false)] }] };
    const { user } = open('collection');
    await user.click(await screen.findByRole('button', { name: /autumn/ }));
    expect(screen.getByText('You need 38 more coins.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Get for 50 coins' })).toBeDisabled();
  });

  it('shows activity as a labelled heatmap with a table', async () => {
    const totals = { xp: 50, tasks: 1, quizzes: 1, reviews: 0, focusSessions: 0 };
    routes['/game/stats'] = {
      today: '2026-12-17', from: '2025-12-18', totals, activeDays: 1, streak: overview().streak,
      days: [{ date: '2026-12-17', xp: 50, tasks: 1, activities: 1, active: true }],
      records: { bestDay: { date: '2026-12-17', xp: 50 }, bestWeek: { start: '2026-12-14', xp: 50 }, bestMonth: { month: '2026-12', activeDays: 1 }, hardestTask: { title: 'Essay', difficulty: 'HARD', date: '2026-12-17' } },
    };
    open('stats');
    expect(await screen.findByRole('img', { name: /1 active day\b/ })).toBeInTheDocument();
    expect(document.querySelectorAll('rect[data-i]')).toHaveLength(365);
    expect(screen.getByText('Essay')).toBeInTheDocument();
    expect(screen.getByRole('table', { hidden: true })).toBeInTheDocument();
  });
});

describe('tree drawing', () => {
  it('draws every stage and species', () => {
    for (const st of STAGES) {
      for (const species of ['oak', 'pine', 'golden']) {
        const { unmount } = renderWithProviders(<TreeScene tree={{ stage: st.key, name: st.name, index: STAGES.indexOf(st), progress: 0.5, reached: 12 }} equipped={{ species, background: 'night', season: 'winter', decoration: 'swing', effect: 'aurora' }} />);
        expect(screen.getByRole('img', { name: `Your tree: ${st.name}` })).toBeInTheDocument();
        unmount();
      }
    }
  });

  it('grows in small steps: twigs are only ever added and the tree never jumps', () => {
    let before = buildTree(2);
    for (let g = 2; g <= 6.0001; g += 0.02) {
      const now = buildTree(Math.min(6, g));
      const paths = new Set(now.branches.map((b) => b.path));
      expect(before.branches.every((b) => paths.has(b.path))).toBe(true);
      expect(now.branches.length - before.branches.length).toBeLessThanOrEqual(6);
      expect(Math.abs(now.top - before.top)).toBeLessThan(14);
      expect(now.top).toBeGreaterThan(0);
      expect(buildPine(g).top).toBeLessThan(GROUND_Y);
      before = now;
    }
    expect(before.flowers.length).toBeGreaterThan(0);
    expect(before.fruits.length).toBeGreaterThan(0);
    expect(buildTree(4.5).flowers).toEqual([]);
  });

  it('fills the island one milestone at a time, starting empty', () => {
    const at = ISLAND.map((e) => e.at);
    const stages = [3, 6, 10, 16, 26];
    expect([...at, ...stages].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    const shown = (reached) => {
      const { container, unmount } = renderWithProviders(<TreeScene tree={{ name: 'x', index: 1, progress: 0, reached }} equipped={{ species: 'oak', background: 'meadow', season: 'summer' }} />);
      const n = container.querySelectorAll('[data-milestone]').length;
      unmount();
      return n;
    };
    expect([0, 3, 4, 20, 40].map(shown)).toEqual([0, 0, 1, 14, 33]);
  });

  it('reports only what is new', () => {
    const a = overview();
    expect(newsBetween(null, a)).toEqual([]);
    expect(newsBetween(a, a)).toEqual([]);
    const b = overview({ profile: { ...a.profile, xp: 40 }, missions: { ...a.missions, daily: [quest({ progress: 2, status: 'COMPLETED' })] } });
    expect(newsBetween(a, b).map((n) => n.title)).toEqual(['Quest done: Complete 2 tasks from your list']);
    expect(newsBetween(a, overview({ tree: { ...a.tree, xp: 95, milestone: { ...a.tree.milestone, remaining: 5 } } }))).toEqual([expect.objectContaining({ title: '+15 growth XP', text: '5 more to the next milestone' })]);
    expect(newsBetween(a, overview({ tree: { ...a.tree, reached: 4, xp: 101 } }))).toEqual([expect.objectContaining({ title: 'Growth milestone 4 of 40', text: unlockedAt(4) })]);
  });
});
