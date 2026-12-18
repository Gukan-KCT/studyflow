import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, waitFor, within } from './test/test-utils.jsx';
import { ALL_SPRITES, FACES, GRID, HAIR, OUTFIT_IDS, PALETTE_KEYS, compose, poseFor } from './components/sprig/pixelArt.js';
import Companion from './components/tree/Companion.jsx';
import { resetStore, closeChat, openChat } from './components/sprig/store.js';
import AppLayout from './components/AppLayout.jsx';
import MyTree from './pages/MyTree.jsx';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }, ApiError: class extends Error {} }));
vi.mock('./auth.jsx', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Ada', email: 'ada@example.com' }, logout: { mutateAsync: vi.fn() } }) }));

const css = readFileSync(resolve(process.cwd(), 'src/components/sprig/sprig.css'), 'utf8');
const VARIANTS = ['student', 'scholar', 'hoodie', 'labcoat', 'jacket', 'uniform', 'wizard', 'headphones', 'backpack'];
const SPECIAL = ['graduation', 'night', 'festival', 'limited'];
const layer = (look, name) => [...look.body, ...look.head, ...look.front].find((l) => l.name === name);
const sig = (l) => JSON.stringify(l?.rects ?? null);

describe('The pixel-art student', () => {
  it('has all nine outfit variants and four special ones', () => {
    expect(OUTFIT_IDS).toEqual([...VARIANTS, ...SPECIAL]);
  });

  it('draws every sprite inside the 32-pixel grid with known palette colours only', () => {
    for (const [name, { x, y, rows }] of Object.entries(ALL_SPRITES)) {
      expect(x, name).toBeGreaterThanOrEqual(0);
      expect(y + rows.length, name).toBeLessThanOrEqual(GRID);
      for (const row of rows) {
        expect(x + row.length, name).toBeLessThanOrEqual(GRID);
        for (const ch of row) expect(PALETTE_KEYS.has(ch), `${name}: '${ch}'`).toBe(true);
      }
    }
  });

  it('keeps the same body, head and face in every outfit, so proportions never change', () => {
    const base = compose({ outfit: 'student' });
    for (const outfit of OUTFIT_IDS) {
      const look = compose({ outfit });
      expect(look.outfit).toBe(outfit);
      expect(sig(layer(look, 'head')), outfit).toBe(sig(layer(base, 'head')));
      expect(sig(layer(look, 'legs')).replace(/"fill":"[^"]+"/g, ''), outfit).toBe(sig(layer(base, 'legs')).replace(/"fill":"[^"]+"/g, ''));
      expect(layer(look, 'eyes').rects.map((r) => [r.x, r.y, r.w]), outfit).toEqual(layer(base, 'eyes').rects.map((r) => [r.x, r.y, r.w]));
      for (const l of [...look.body, ...look.head, ...look.front, { rects: look.shadow }]) {
        for (const r of l.rects) {
          expect(r.x >= 0 && r.x + r.w <= GRID && r.y >= 0 && r.y < GRID).toBe(true);
          expect(r.fill).toBeTruthy();
        }
      }
    }
  });

  it('changes real clothes and accessories, not just colours', () => {
    const shapes = (l) => JSON.stringify(l.rects.map((r) => [r.x, r.y, r.w]));
    const looks = Object.fromEntries(OUTFIT_IDS.map((o) => [o, compose({ outfit: o })]));
    // Each outfit is a different picture from every other one
    const pictures = OUTFIT_IDS.map((o) => JSON.stringify([...looks[o].body, ...looks[o].head].map((l) => [l.name, l.rects])));
    expect(new Set(pictures).size).toBe(OUTFIT_IDS.length);
    // Clothing shapes differ, not just their colours
    expect(shapes(layer(looks.labcoat, 'outfit'))).not.toBe(shapes(layer(looks.student, 'outfit')));
    expect(shapes(layer(looks.wizard, 'outfit'))).not.toBe(shapes(layer(looks.student, 'outfit')));
    expect(shapes(layer(looks.graduation, 'outfit'))).not.toBe(shapes(layer(looks.student, 'outfit')));
    // Accessories each outfit is known for
    expect(layer(looks.scholar, 'glasses')).toBeTruthy();
    expect(layer(looks.student, 'glasses')).toBeUndefined();
    expect(layer(looks.headphones, 'headwear')).toBeTruthy();
    expect(layer(looks.wizard, 'headwear').rects.length).toBeGreaterThan(8);
    expect(layer(looks.backpack, 'back')).toBeTruthy();
    expect(layer(looks.graduation, 'tassel').rects.every((r) => r.fill === '#f5c63b' || r.fill === '#c9901c')).toBe(true);
    expect(layer(looks.limited, 'headwear').rects.some((r) => r.fill === '#f5c63b')).toBe(true);
    expect(looks.limited.sparkles.length).toBeGreaterThan(0);
    expect(looks.wizard.sparkles.length).toBeGreaterThan(0);
    expect(layer(looks.festival, 'neck')).toBeTruthy();
    expect(looks.night.aura).toBe('night');
  });

  it('recolours hair and accents for each colour theme', () => {
    const hairFill = (hair) => new Set(layer(compose({ hair }), 'hair').rects.map((r) => r.fill));
    expect(Object.keys(HAIR)).toEqual(['blue', 'teal', 'purple', 'red', 'brown', 'white']);
    for (const [id, c] of Object.entries(HAIR)) expect(hairFill(id).has(c.h)).toBe(true);
    expect(compose({ hair: 'nope' }).hair).toBe('blue');
  });

  it('wears one thing per place: an outfit hat wins over an accessory hat', () => {
    expect(compose({ outfit: 'wizard', accessory: 'hat' }).accessory).toBe('none');
    expect(compose({ outfit: 'student', accessory: 'hat' }).accessory).toBe('hat');
    expect(compose({ outfit: 'scholar', accessory: 'glasses' }).accessory).toBe('none');
    expect(layer(compose({ outfit: 'student', accessory: 'scarf' }), 'neck')).toBeTruthy();
  });

  it('raises its arms for cheers and waves, and has a shut-eye frame for blinking', () => {
    expect(poseFor('cheer')).toBe('up');
    expect(poseFor('wave')).toBe('wave');
    expect(poseFor(null)).toBe('down');
    expect(compose({ pose: 'up' }).front.map((l) => l.className)).toEqual(['sg-arm-left', 'sg-arm-right']);
    expect(compose({ pose: 'wave' }).front.map((l) => l.className)).toEqual(['sg-arm-wave']);
    expect(compose({}).front).toEqual([]);
    for (const [mood, face] of Object.entries(FACES)) {
      expect(Boolean(layer(compose({ mood }), 'blink')), mood).toBe(face.open);
    }
  });

  it('renders as crisp SVG rects on a transparent background, with the outfit reactions in CSS', () => {
    const { container } = render(<svg><Companion form="bud" outfit="headphones" hair="teal" action="cheer" /></svg>);
    const char = container.querySelector('.px-char');
    expect(char).toHaveAttribute('data-outfit', 'headphones');
    expect(char).toHaveAttribute('data-hair', 'teal');
    expect(char).toHaveClass('px-fx-headphones');
    expect(container.querySelector('[shape-rendering="crispEdges"]')).toBeTruthy();
    expect(container.querySelectorAll('image')).toHaveLength(0);
    expect(container.querySelector('.sg-arm-left')).toBeTruthy();
    // No backdrop: every rect is a run of pixels smaller than the grid, so the background shows through
    expect([...container.querySelectorAll('rect')].every((r) => Number(r.getAttribute('width')) < GRID)).toBe(true);
    for (const rule of [/\.px-fx-headphones \.px-head \{ animation: px-bob/, /\.px-fx-backpack \.px-back/, /\.px-tassel \{/, /\.px-sparkle \{/, /\.px-aura-night \.px-figure/]) expect(css).toMatch(rule);
    expect(css).toMatch(/prefers-reduced-motion[\s\S]*\.px-head, \.px-back/);
  });
});

/* ── The wardrobe, the corner companion and the chat ── */

const outfitItem = (id, over = {}) => ({ key: `outfit:${id}`, slot: 'outfit', id, name: id[0].toUpperCase() + id.slice(1), price: 0, minLevel: 1, owned: true, onSale: true, description: `The ${id} look.`, unlock: '', section: SPECIAL.includes(id) ? 'special' : 'variants', ...over });
const hairItem = (id, over = {}) => ({ key: `hair:${id}`, slot: 'hair', id, name: id, price: 0, minLevel: 1, owned: true, onSale: true, description: `${id} hair`, unlock: '', ...over });

describe('Choosing an outfit', () => {
  let routes;
  const equipped = { species: 'oak', background: 'meadow', season: 'summer', decoration: 'none', effect: 'none', accessory: 'none', outfit: 'student', hair: 'blue' };
  const STAGES = [['seed', 'Seed', 0], ['sprout', 'Sprout', 60], ['plant', 'Small plant', 180]].map(([key, name, xp]) => ({ key, name, xp }));
  const overview = () => ({
    profile: { xp: 130, coins: 70, companionEnabled: true, companionName: 'Pip', leaderboardOptIn: false, nickname: null, avatar: 'leaf' },
    level: { level: 2, xp: 130, into: 30, needed: 100 },
    tree: {
      stage: 'sprout', name: 'Sprout', index: 1, xp: 80, stages: STAGES, milestones: 40, reached: 3, step: 0, steps: 3, progress: 0, waiting: false,
      milestone: { number: 4, start: 60, end: 100, into: 20, needed: 40, remaining: 20 }, next: { key: 'plant', name: 'Small plant', xp: 180, remaining: 100, needs: [] },
    },
    growth: { xp: 80, hard: 1, days: 2, tasksCompleted: 3, today: 15, cap: 120, dailyGoal: { done: 1, target: 3, bonus: 10 }, tasksToNext: 2 },
    companion: { form: 'sprite', formName: 'Leaf sprite', index: 1, next: { name: 'Grove guardian', level: 7 } },
    equipped: { ...equipped },
    streak: { current: 1, activeToday: true, longest: { days: 1, from: '2026-12-17', to: '2026-12-17' } },
    missions: { daily: [], weekly: [], boss: null, nextBossDay: null, canStartBoss: false, allDailyReward: { xp: 15, coins: 10 } },
    today: { date: '2026-12-18', xp: 0, limits: [{ type: 'TASK', earned: 0, cap: 100 }] },
    achievements: [],
    history: { total: 0, nextOffset: null, entries: [] },
  });
  const shop = () => ({
    coins: 70, level: 2, equipped: { ...equipped }, history: [],
    slots: [
      { key: 'accessory', label: 'Companion accessories', companion: false, items: [{ key: 'accessory:none', slot: 'accessory', id: 'none', name: 'None', price: 0, minLevel: 1, owned: true }] },
      {
        key: 'outfit', label: 'Companion outfits', companion: true,
        items: [
          outfitItem('student'), outfitItem('scholar', { minLevel: 2 }), outfitItem('hoodie', { price: 40, owned: false, unlock: '40 coins' }),
          outfitItem('labcoat', { price: 60, owned: false }), outfitItem('jacket', { price: 60, minLevel: 3, owned: false, unlock: 'Level 3, then 60 coins' }),
          outfitItem('uniform', { price: 80, minLevel: 3, owned: false }), outfitItem('wizard', { price: 120, minLevel: 5, owned: false }),
          outfitItem('headphones', { price: 90, minLevel: 4, owned: false }), outfitItem('backpack', { price: 50, minLevel: 2, owned: true }),
          outfitItem('graduation', { owned: false, achievement: 'perfect-score', unlock: 'Earn “Perfect Score”: Score 100% on a quiz' }),
          outfitItem('night', { owned: false, achievement: 'seven-day-streak', unlock: 'Earn “Seven-Day Streak”' }),
          outfitItem('festival', { price: 150, owned: false }), outfitItem('limited', { owned: false, achievement: 'challenge-champion', unlock: 'Earn “Challenge Champion”' }),
        ],
      },
      { key: 'hair', label: 'Companion colours', companion: true, items: [hairItem('blue'), hairItem('brown'), hairItem('teal', { minLevel: 2 }), hairItem('purple', { minLevel: 3, owned: false, unlock: 'Reach level 3' }), hairItem('red', { minLevel: 4, owned: false }), hairItem('white', { minLevel: 6, owned: false })] },
    ],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    resetStore();
    routes = {
      '/game/overview': overview(), '/game/shop': shop(), '/tasks': { tasks: [], metrics: [], growthRules: { base: { EASY: 5, MEDIUM: 15, HARD: 30, VERY_HARD: 50 }, effort: [], noEstimate: 0.8 } },
      '/game/coach': { next: null, overdue: [], pending: 0, patterns: [], thisWeek: { xp: 0, tasks: 0, quizzes: 0, reviews: 0, focusMinutes: 0, activeDays: 0 }, lastWeek: { xp: 0 } },
    };
    api.get.mockImplementation(async (url) => structuredClone(routes[url.split('?')[0]] ?? { jobs: [] }));
    // The server saves the choice and answers with the new shop, like the real route
    api.patch.mockImplementation(async (url, body) => {
      if (url !== '/game/equipped') return {};
      Object.assign(routes['/game/shop'].equipped, body);
      Object.assign(routes['/game/overview'].equipped, body);
      return structuredClone(routes['/game/shop']);
    });
  });

  const openTree = (tab) => renderWithProviders(
    <Routes><Route element={<AppLayout dueCount={0} />}><Route path="*" element={<MyTree />} /></Route></Routes>,
    { initialEntries: [tab ? `/tree?tab=${tab}` : '/tree'] },
  );
  const openCollection = () => openTree('collection&set=avatar');
  const card = (slot, id) => screen.getByTestId(`look-${slot}-${id}`);

  it('shows Outfit Variants, Special / Seasonal and Colour Themes with clear selected and locked states', async () => {
    openCollection();
    const variants = await screen.findByRole('region', { name: 'Outfit Variants' });
    expect(within(variants).getAllByRole('button', { name: /\./ })).toHaveLength(9);
    expect(within(screen.getByRole('region', { name: 'Special / Seasonal' })).getAllByRole('button', { name: /\./ })).toHaveLength(4);
    expect(within(screen.getByRole('region', { name: 'Colour Themes' })).getAllByRole('button', { name: /\./ })).toHaveLength(6);
    expect(card('outfit', 'student')).toHaveAttribute('aria-pressed', 'true');
    expect(card('outfit', 'student')).toHaveAttribute('data-state', 'selected');
    expect(card('outfit', 'graduation')).toHaveAttribute('aria-disabled', 'true');
    expect(within(card('outfit', 'graduation')).getByText(/Perfect Score/)).toBeInTheDocument();
    expect(card('outfit', 'hoodie')).toHaveAttribute('data-state', 'buy');
    // Every card shows the character itself, drawn at whole pixels
    expect(card('outfit', 'wizard').querySelector('svg')).toHaveAttribute('width', '64');
    expect(card('outfit', 'wizard').querySelector('.px-char')).toHaveAttribute('data-outfit', 'wizard');
    // The companion slots are not repeated in the plain shop grid
    expect(screen.queryByRole('heading', { name: 'Companion outfits' })).toBeNull();
  });

  it('wears an owned outfit at once everywhere, saves it, and keeps name and level', async () => {
    const { user } = openCollection();
    await screen.findByRole('region', { name: 'Outfit Variants' });
    await user.click(card('outfit', 'scholar'));
    expect(screen.getByTestId('wardrobe-preview')).toHaveAttribute('data-outfit', 'scholar');
    expect(api.patch).toHaveBeenCalledWith('/game/equipped', { outfit: 'scholar' });
    await waitFor(() => expect(card('outfit', 'scholar')).toHaveAttribute('aria-pressed', 'true'));
    expect(card('outfit', 'student')).toHaveAttribute('aria-pressed', 'false');
    // The floating companion changes too, without moving or opening anything
    await waitFor(() => expect(screen.getByTestId('sprig').querySelector('.px-char')).toHaveAttribute('data-outfit', 'scholar'), { timeout: 5000 });
    expect(screen.getByText('Pip', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText(/Level 2 · Leaf sprite/)).toBeInTheDocument();
    await user.click(card('hair', 'teal'));
    expect(api.patch).toHaveBeenCalledWith('/game/equipped', { hair: 'teal' });
    await waitFor(() => expect(screen.getByTestId('wardrobe-preview')).toHaveAttribute('data-hair', 'teal'));
  });

  it('never picks a locked outfit, and asks before spending coins', async () => {
    const { user } = openCollection();
    await screen.findByRole('region', { name: 'Outfit Variants' });
    await user.click(card('outfit', 'graduation'));
    await user.click(card('outfit', 'jacket')); // needs level 3 first
    await user.click(card('hair', 'purple'));
    expect(api.patch).not.toHaveBeenCalled();
    expect(screen.getByTestId('wardrobe-preview')).toHaveAttribute('data-outfit', 'student');
    await user.click(card('outfit', 'hoodie'));
    expect(await screen.findByRole('button', { name: 'Get for 40 coins' })).toBeEnabled();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('puts the previous outfit back if saving fails', async () => {
    api.patch.mockRejectedValueOnce(new Error('Network down'));
    const { user } = openCollection();
    await screen.findByRole('region', { name: 'Outfit Variants' });
    await user.click(card('outfit', 'backpack'));
    await waitFor(() => expect(screen.getByTestId('wardrobe-preview')).toHaveAttribute('data-outfit', 'student'));
    expect(await screen.findByText('Network down')).toBeInTheDocument();
  });

  it('shows the chosen outfit and name in the chat header and next to the tree', async () => {
    routes['/game/overview'].equipped = { ...equipped, outfit: 'wizard', hair: 'purple' };
    openTree();
    await waitFor(() => expect(screen.getByTestId('sprig').querySelector('.px-char')).toHaveAttribute('data-outfit', 'wizard'), { timeout: 5000 });
    openChat();
    const chat = await screen.findByTestId('sprig-chat');
    expect(within(chat).getByRole('heading', { name: 'Pip' })).toBeInTheDocument();
    expect(chat.querySelector('.px-char')).toHaveAttribute('data-outfit', 'wizard');
    expect(chat.querySelector('.px-char')).toHaveAttribute('data-hair', 'purple');
    const inScene = [...document.querySelectorAll('.px-char')].filter((el) => !el.closest('[data-testid="sprig"], [data-testid="sprig-chat"]'));
    expect(inScene.length).toBeGreaterThan(0);
    expect(inScene.every((el) => el.getAttribute('data-outfit') === 'wizard')).toBe(true);
    closeChat();
  });
});
