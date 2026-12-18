import { act, fireEvent } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, waitFor, within } from './test/test-utils.jsx';
import { ITEMS, SLOTS } from '../../server/src/services/game/catalog.js';
import { closeChat, getChat, resetStore, setFloating } from './components/sprig/store.js';
import AppLayout from './components/AppLayout.jsx';
import MyTree from './pages/MyTree.jsx';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }, ApiError: class extends Error {} }));
vi.mock('./auth.jsx', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Ada', email: 'ada@example.com' }, logout: { mutateAsync: vi.fn() } }) }));

const DEFAULTS = Object.fromEntries(Object.entries(SLOTS).map(([k, v]) => [k, v.fallback]));
const STAGES = [['seed', 'Seed', 0], ['sprout', 'Sprout', 60], ['plant', 'Small plant', 180]].map(([key, name, xp]) => ({ key, name, xp }));

/** The shop as the server builds it, from the real catalog. */
function shopFor({ level = 1, coins = 100, bought = [], equipped = {} } = {}) {
  const eq = { ...DEFAULTS, ...equipped };
  return {
    coins, level, equipped: eq, history: [],
    slots: Object.entries(SLOTS).map(([key, { label, companion = false }]) => ({
      key, label, companion,
      items: ITEMS.filter((i) => i.slot === key).map(({ window, ...i }) => ({
        ...i, onSale: true, unlock: i.price ? `${i.price} coins` : `Reach level ${i.minLevel}`,
        owned: bought.includes(i.key) || (i.price === 0 && level >= i.minLevel && !i.achievement),
      })),
    })),
  };
}

const overviewFor = (equipped) => ({
  profile: { xp: 30, coins: 100, companionEnabled: true, companionName: 'Pip', leaderboardOptIn: false, nickname: null, avatar: 'leaf' },
  level: { level: 1, xp: 30, into: 30, needed: 100 },
  tree: {
    stage: 'sprout', name: 'Sprout', index: 1, xp: 80, stages: STAGES, milestones: 40, reached: 3, step: 0, steps: 3, progress: 0, waiting: false,
    milestone: { number: 4, start: 60, end: 100, into: 20, needed: 40, remaining: 20 }, next: { key: 'plant', name: 'Small plant', xp: 180, remaining: 100, needs: [] },
  },
  growth: { xp: 80, hard: 1, days: 2, tasksCompleted: 3, today: 15, cap: 120, dailyGoal: { done: 1, target: 3, bonus: 10 }, tasksToNext: 2 },
  companion: { form: 'bud', formName: 'Bud', index: 0, next: { name: 'Leaf sprite', level: 3 } },
  equipped: { ...DEFAULTS, ...equipped },
  streak: { current: 1, activeToday: true, longest: { days: 1, from: '2026-12-17', to: '2026-12-17' } },
  missions: { daily: [], weekly: [], boss: null, nextBossDay: null, canStartBoss: false, allDailyReward: { xp: 15, coins: 10 } },
  today: { date: '2026-12-18', xp: 0, limits: [{ type: 'TASK', earned: 0, cap: 100 }] },
  achievements: [],
  history: { total: 0, nextOffset: null, entries: [] },
});

let routes;
function serve(shop) {
  routes = {
    '/game/overview': overviewFor(shop.equipped), '/game/shop': shop,
    '/tasks': { tasks: [], metrics: [], growthRules: { base: { EASY: 5, MEDIUM: 15, HARD: 30, VERY_HARD: 50 }, effort: [], noEstimate: 0.8 } },
    '/game/coach': { next: null, overdue: [], pending: 0, patterns: [], thisWeek: { xp: 0, tasks: 0, quizzes: 0, reviews: 0, focusMinutes: 0, activeDays: 0 }, lastWeek: { xp: 0 } },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  resetStore();
  serve(shopFor({ bought: ['species:maple', 'season:winter', 'decoration:swing'] }));
  api.get.mockImplementation(async (url) => structuredClone(routes[url.split('?')[0]] ?? { jobs: [] }));
  api.patch.mockImplementation(async (url, body) => {
    if (url !== '/game/equipped') return {};
    Object.assign(routes['/game/shop'].equipped, body);
    Object.assign(routes['/game/overview'].equipped, body);
    return structuredClone(routes['/game/shop']);
  });
});
afterEach(() => closeChat());

const openTree = (query = 'tab=collection') => renderWithProviders(
  <Routes><Route element={<AppLayout dueCount={0} />}><Route path="*" element={<MyTree />} /></Route></Routes>,
  { initialEntries: [`/tree?${query}`] },
);
const preview = () => screen.getByRole('img', { name: /^Preview: your fully grown tree/ });
const card = (slot, id) => screen.getByTestId(`item-${slot}-${id}`);
const chatOpen = () => getChat().open;

describe('Collections: Tree Settings and Avatar Settings', () => {
  it('has exactly two tabs, opens on Tree Settings and keeps the chosen tab in the address', async () => {
    const { user } = openTree();
    const tabs = within(await screen.findByRole('tablist', { name: 'Collection settings' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Tree Settings', 'Avatar Settings']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(preview()).toBeInTheDocument();
    await user.click(tabs[1]);
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('region', { name: 'Outfit Variants' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /fully grown tree/ })).toBeNull(); // no tree in the avatar tab
    // Arrow keys move between the two tabs
    fireEvent.keyDown(tabs[1], { key: 'ArrowLeft' });
    expect(await screen.findByRole('img', { name: /^Preview: your fully grown tree/ })).toBeInTheDocument();
  });

  it('reopens on Avatar Settings after a refresh when that was the open tab', async () => {
    openTree('tab=collection&set=avatar');
    expect(await screen.findByRole('region', { name: 'Companion Accessories' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Avatar Settings' })).toHaveAttribute('aria-selected', 'true');
  });

  it('shows the fully grown tree with every chosen setting at once, without a click', async () => {
    serve(shopFor({ bought: ['species:pine', 'background:lake', 'season:winter', 'decoration:lanterns', 'effect:fireflies'], equipped: { species: 'pine', background: 'lake', season: 'winter', decoration: 'lanterns', effect: 'fireflies' } }));
    openTree();
    const svg = await screen.findByRole('img', { name: /^Preview: your fully grown tree/ });
    expect(svg).toHaveAttribute('data-species', 'pine');
    expect(svg).toHaveAttribute('data-background', 'lake');
    expect(svg).toHaveAttribute('data-season', 'winter');
    expect(svg).toHaveAttribute('data-decoration', 'lanterns');
    expect(svg).toHaveAttribute('data-effect', 'fireflies');
    // Fully grown: a whole tree and every island milestone, not a seed or sapling
    expect(svg.querySelectorAll('[data-milestone]').length).toBeGreaterThan(10);
    expect(svg.querySelectorAll('.tr-sway path, .tr-sway circle, .tr-sway ellipse').length).toBeGreaterThan(25);
    expect(svg.querySelector('.tr-firefly')).toBeTruthy();
    expect(screen.getByText('Pine · Lakeside · Winter · Lanterns · Fireflies')).toBeInTheDocument();
    // Never the companion: tree and avatar stay apart
    expect(svg.querySelector('.px-char')).toBeNull();
  });

  it('lists every tree collection with the exact prices and levels', async () => {
    const { user } = openTree();
    await screen.findByRole('tablist', { name: 'Tree collections' });
    const expected = {
      'Tree Species': [['Oak', 'In use'], ['Maple', 'Owned'], ['Cherry Blossom', '120'], ['Pine', '120'], ['Golden Ginkgo', '300', 'Level 8']],
      Backgrounds: [['Meadow', 'In use'], ['Lakeside', '60'], ['Mountains', '90'], ['Starry Night', '120', 'Level 3']],
      Seasons: [['Summer', 'In use'], ['Spring', '50'], ['Autumn', '50'], ['Winter', 'Owned']],
      Decorations: [['None', 'In use'], ['Mushrooms', '30'], ['Lanterns', '60'], ['Swing', 'Owned'], ['Birdhouse', '80']],
      'Visual Effects': [['None', 'In use'], ['Fireflies', '90'], ['Falling Petals', '90'], ['Aurora', '220', 'Level 6']],
    };
    for (const [category, items] of Object.entries(expected)) {
      await user.click(screen.getByRole('tab', { name: category }));
      expect(screen.getByRole('heading', { name: category })).toBeInTheDocument();
      const cards = within(screen.getByRole('tabpanel', { name: category })).getAllByRole('button');
      expect(cards).toHaveLength(items.length);
      items.forEach(([name, ...bits], i) => {
        expect(within(cards[i]).getByText(name)).toBeInTheDocument();
        for (const bit of bits) expect(cards[i].textContent).toContain(bit);
        // each card previews the whole tree wearing that item
        expect(cards[i].querySelector('svg.tr-still')).toBeTruthy();
      });
    }
  });

  it('switches to owned items for free and updates the big preview at once', async () => {
    const { user } = openTree();
    await screen.findByRole('tablist', { name: 'Tree collections' });
    await user.click(card('species', 'maple'));
    expect(preview()).toHaveAttribute('data-species', 'maple');
    expect(api.patch).toHaveBeenCalledWith('/game/equipped', { species: 'maple' });
    expect(api.post).not.toHaveBeenCalled();
    await waitFor(() => expect(card('species', 'maple')).toHaveAttribute('data-state', 'in-use'));
    expect(card('species', 'oak')).toHaveAttribute('data-state', 'owned');
    await user.click(screen.getByRole('tab', { name: 'Seasons' }));
    await user.click(card('season', 'winter'));
    await user.click(screen.getByRole('tab', { name: 'Decorations' }));
    await user.click(card('decoration', 'swing'));
    expect(preview()).toHaveAttribute('data-season', 'winter');
    expect(preview()).toHaveAttribute('data-decoration', 'swing');
    expect(preview()).toHaveAttribute('data-species', 'maple'); // choices combine
    // Switching to the avatar tab and back keeps everything
    await user.click(screen.getByRole('tab', { name: 'Avatar Settings' }));
    await user.click(screen.getByRole('tab', { name: 'Tree Settings' }));
    expect(preview()).toHaveAttribute('data-species', 'maple');
    expect(preview()).toHaveAttribute('data-decoration', 'swing');
  });

  it('asks before buying, and blocks items above the student’s level or coins', async () => {
    api.post.mockResolvedValue({});
    const { user } = openTree();
    await screen.findByRole('tablist', { name: 'Tree collections' });
    expect(card('species', 'golden')).toHaveAttribute('data-state', 'locked');
    await user.click(card('species', 'golden'));
    expect(await screen.findByText('Unlocks at level 8. You are level 1.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Get for 300 coins' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await user.click(card('species', 'cherry'));
    expect(await screen.findByText('You need 20 more coins.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Get for 120 coins' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('tab', { name: 'Backgrounds' }));
    expect(card('background', 'night')).toHaveAttribute('data-state', 'locked');
    expect(card('background', 'night').textContent).toContain('Level 3');
    await user.click(card('background', 'lake'));
    const dialog = await screen.findByRole('dialog', { name: 'Get “Lakeside”?' });
    expect(within(dialog).getByRole('img', { name: 'Your fully grown tree with Lakeside' })).toHaveAttribute('data-background', 'lake');
    expect(within(dialog).getByText('You will have 40 coins left.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Get for 60 coins' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/game/shop/buy', { key: 'background:lake' }));
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('keeps tree and avatar apart: neither changes the other', async () => {
    const { user } = openTree();
    await screen.findByRole('tablist', { name: 'Tree collections' });
    await user.click(card('species', 'maple'));
    expect(routes['/game/overview'].equipped).toMatchObject({ species: 'maple', outfit: 'student', accessory: 'none' });
    await user.click(screen.getByRole('tab', { name: 'Avatar Settings' }));
    expect(screen.getByTestId('wardrobe-preview')).toHaveAttribute('data-outfit', 'student');
    const accessories = screen.getByRole('region', { name: 'Companion Accessories' });
    expect(within(accessories).getAllByRole('button', { name: /\./ }).map((b) => b.getAttribute('aria-label').split('.')[0]))
      .toEqual(['None', 'Scarf', 'Glasses', 'Explorer Hat', 'Crown']);
    expect(screen.getByTestId('look-accessory-scarf').textContent).toContain('40');
    expect(screen.getByTestId('look-accessory-crown')).toHaveAttribute('data-state', 'locked'); // level 10 first
    await user.click(screen.getByTestId('look-outfit-scholar').closest('section').querySelector('[data-testid="look-outfit-student"]'));
    expect(api.patch).toHaveBeenCalledTimes(1); // the student look was already worn: nothing to save
    expect(routes['/game/overview'].equipped.species).toBe('maple');
  });
});

describe('The assistant opens only from the corner companion', () => {
  it('ignores every other picture, card, preview and tab in My Tree and Collections', async () => {
    const { user } = openTree();
    const dock = await screen.findByTestId('sprig');
    await screen.findByRole('tablist', { name: 'Tree collections' });
    const clicks = [
      () => preview(),
      () => card('species', 'maple'),
      () => screen.getByRole('tab', { name: 'Backgrounds' }),
      () => screen.getByRole('tab', { name: 'Avatar Settings' }),
      () => screen.getByTestId('wardrobe-preview'),
      () => screen.getByTestId('wardrobe-preview').querySelector('.px-char'),
      () => screen.getByTestId('look-outfit-backpack'),
      () => screen.getByTestId('look-outfit-graduation'),
      () => screen.getByTestId('look-hair-brown'),
      () => screen.getByTestId('look-accessory-none'),
      () => screen.getByTestId('look-accessory-scarf').querySelector('svg'),
      () => screen.getByRole('tab', { name: 'Tree Settings' }),
      () => screen.getByRole('tab', { name: 'My tree' }),
    ];
    for (const target of clicks) {
      const el = target();
      if (el instanceof SVGElement) fireEvent.click(el);
      else await user.click(el);
      expect(chatOpen(), el.getAttribute?.('aria-label') ?? el.textContent).toBe(false);
      await user.keyboard('{Escape}');
    }
    // The tree scene on My Tree, with its companion, is only a picture too
    const scene = await screen.findByRole('img', { name: 'Your tree: Sprout' });
    fireEvent.click(scene.querySelector('.px-char'));
    fireEvent.click(scene);
    expect(chatOpen()).toBe(false);
    expect(screen.queryByRole('button', { name: /Ask Pip|Chat with Pip/ })).toBeNull();
    // The corner companion does open it
    const sprite = dock.querySelector('.sg-sprite');
    fireEvent.pointerDown(sprite, { clientX: 500, clientY: 500, button: 0, pointerId: 1 });
    fireEvent.pointerUp(sprite, { clientX: 500, clientY: 500, pointerId: 1 });
    expect(await screen.findByRole('dialog', { name: 'Pip' })).toBeInTheDocument();
  });

  it.each(['/', '/library', '/review', '/progress', '/usage', '/settings', '/tree', '/library/doc-1'])('opens from the corner, and only on request, on %s', async (path) => {
    function Page() { return <div><button type="button">page button</button><img alt="picture" /></div>; }
    const { user } = renderWithProviders(
      <Routes><Route element={<AppLayout dueCount={0} />}><Route path="*" element={<Page />} /></Route></Routes>,
      { initialEntries: [path] },
    );
    const dock = await screen.findByTestId('sprig');
    await user.click(screen.getByRole('button', { name: 'page button' }));
    await user.click(screen.getByRole('img', { name: 'picture' }));
    expect(chatOpen()).toBe(false);
    const sprite = dock.querySelector('.sg-sprite');
    fireEvent.pointerDown(sprite, { clientX: 500, clientY: 500, button: 0, pointerId: 1 });
    fireEvent.pointerUp(sprite, { clientX: 500, clientY: 500, pointerId: 1 });
    expect(await screen.findByRole('dialog', { name: 'Pip' })).toBeInTheDocument();
  });

  it('keeps a small chat button in the corner when floating is switched off', async () => {
    const { user } = openTree('tab=collection&set=avatar');
    await screen.findByTestId('sprig');
    act(() => setFloating(false));
    expect(screen.queryByTestId('sprig')).toBeNull();
    const mini = screen.getByTestId('sprig-mini');
    expect(mini).toHaveAccessibleName('Pip, your StudyFlow assistant. Open the chat.');
    await user.click(await screen.findByTestId('wardrobe-preview'));
    expect(chatOpen()).toBe(false);
    await user.click(mini);
    expect(await screen.findByRole('dialog', { name: 'Pip' })).toBeInTheDocument();
    await user.click(mini);
    await waitFor(() => expect(chatOpen()).toBe(false));
  });
});
