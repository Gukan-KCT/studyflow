import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders, screen, waitFor } from './test/test-utils.jsx';
import { FIRST_HOP_MS, HOP, HOP_MS, PAUSE_MS, hopAt, hopHeight, hopPause } from './components/sprig/hop.js';
import { STATE, boundsFor, createMotion, dragTo, grab, hopPhase, pose, release, setHome, step } from './components/sprig/motion.js';
import { dockSize } from './components/sprig/behavior.js';
import { closeChat, resetStore } from './components/sprig/store.js';
import AppLayout from './components/AppLayout.jsx';
import MyTree from './pages/MyTree.jsx';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() }, ApiError: class extends Error {} }));
vi.mock('./auth.jsx', () => ({
  useAuth: () => ({
    user: { id: 'u1', name: 'Ada', email: 'ada@example.com', onboarding: { startedAt: null, skippedAt: '2026-12-01T00:00:00.000Z', completedAt: null, tabs: {} } },
    logout: { mutateAsync: vi.fn() },
  }),
}));

const FRAME = 1000 / 60;
const H = 16;
const frames = (height = H) => {
  const out = [];
  for (let t = 0; t <= HOP_MS + FRAME; t += 4) out.push({ t, ...hopAt(t, height) });
  return out;
};

describe('one hop', () => {
  it('goes RESTING → JUMPING_UP → FLOATING → LANDING → RESTING, in about a second', () => {
    const seq = [];
    for (const f of frames()) if (seq.at(-1) !== f.phase) seq.push(f.phase);
    expect(seq).toEqual([HOP.JUMPING_UP, HOP.FLOATING, HOP.LANDING, HOP.RESTING]);
    expect(HOP_MS).toBeGreaterThanOrEqual(900);
    expect(HOP_MS).toBeLessThanOrEqual(1500);
    expect(hopAt(HOP_MS + 1, H)).toEqual({ phase: HOP.RESTING, y: 0, sx: 1, sy: 1, done: true });
  });

  it('starts and ends exactly on the spot, and hangs a moment at the top', () => {
    const f = frames();
    expect(f[0].y).toBe(0);
    expect(f.at(-1).y).toBe(0);
    expect(Math.min(...f.map((x) => x.y))).toBe(-H);
    const top = f.filter((x) => x.phase === HOP.FLOATING);
    expect(top.length * 4).toBeGreaterThanOrEqual(120); // a noticeable pause
    expect(top.every((x) => x.y === -H)).toBe(true);
  });

  it('slows as it rises and speeds up as it falls, like gravity, and moves smoothly', () => {
    const f = frames();
    const rise = f.filter((x) => x.phase === HOP.JUMPING_UP && x.y < 0);
    const fall = f.slice(f.findIndex((x) => x.phase === HOP.LANDING)).filter((x, i, a) => i === 0 || a[i - 1].y < 0);
    const speeds = (list) => list.slice(1).map((x, i) => Math.abs(x.y - list[i].y));
    const up = speeds(rise);
    const down = speeds(fall.slice(0, fall.findIndex((x) => x.y === 0)));
    expect(up[0]).toBeGreaterThan(up.at(-1)); // decelerating to the top
    expect(down.at(-1)).toBeGreaterThan(down[0]); // accelerating down
    // never a visible jump between two frames at 60 fps
    for (let t = 0; t < HOP_MS; t += FRAME) expect(Math.abs(hopAt(t + FRAME, H).y - hopAt(t, H).y)).toBeLessThan(4);
  });

  it('crouches, stretches on take-off, squashes on landing, then a tiny bounce', () => {
    const f = frames();
    const crouch = f.find((x) => x.t === 100);
    expect(crouch.sy).toBeLessThan(0.95);
    expect(crouch.sx).toBeGreaterThan(1.03);
    expect(Math.max(...f.filter((x) => x.phase === HOP.JUMPING_UP && x.y < 0).map((x) => x.sy))).toBeGreaterThan(1.04);
    const landed = f.findIndex((x, i) => i > 0 && x.phase === HOP.LANDING && x.y === 0 && f[i - 1].y < 0);
    expect(f[landed].sy).toBeLessThan(0.9);
    expect(f[landed].sx).toBeGreaterThan(1.08);
    const bounce = Math.min(...f.slice(landed).map((x) => x.y));
    expect(bounce).toBeLessThan(-1);
    expect(bounce).toBeGreaterThan(-H * 0.2);
    // subtle: never more than about a tenth either way, never flattened or thinned
    for (const x of f) {
      expect(x.sx).toBeGreaterThan(0.93);
      expect(x.sx).toBeLessThan(1.11);
      expect(x.sy).toBeGreaterThan(0.87);
      expect(x.sy).toBeLessThan(1.08);
    }
  });

  it('hops about a quarter of its own height, on any screen, with a few seconds between hops', () => {
    for (const w of [320, 375, 768, 1024, 1440, 1920, 2560]) {
      const { size } = dockSize(w);
      const h = hopHeight(size);
      expect(h).toBeGreaterThanOrEqual(10);
      expect(h).toBeLessThanOrEqual(18);
      expect(Number.isInteger(h)).toBe(true);
    }
    expect(hopPause(() => 0)).toBe(PAUSE_MS[0]);
    expect(hopPause(() => 0.999999)).toBeCloseTo(PAUSE_MS[1], 0);
  });
});

describe('hopping in the motion model', () => {
  const view = { w: 1440, h: 900 };
  const dock = dockSize(view.w);
  const bounds = boundsFor(view, dock);
  const opts = { bounds, hop: true, hopHeight: hopHeight(dock.size) };
  function run(m, t, ms, o = opts, each = () => {}) {
    for (let i = 0; i < ms / FRAME; i += 1) { t += FRAME; const at = step(m, t, o); each(at, t); }
    return t;
  }

  it('hops again and again with pauses in between, and never drifts', () => {
    const m = createMotion(0);
    m.rng = () => 0.5;
    const starts = [];
    let last = HOP.RESTING;
    run(m, 0, 60_000, opts, (at, t) => {
      if (at.hop === HOP.JUMPING_UP && last === HOP.RESTING) starts.push(t);
      last = at.hop;
      expect(m.p).toEqual({ x: 0, y: 0 }); // it never really moves: only its drawing hops
    });
    expect(starts[0]).toBeGreaterThanOrEqual(FIRST_HOP_MS);
    expect(starts.length).toBeGreaterThanOrEqual(12);
    const gaps = starts.slice(1).map((s, i) => s - starts[i] - HOP_MS);
    for (const g of gaps) {
      expect(g).toBeGreaterThanOrEqual(PAUSE_MS[0] - FRAME * 2);
      expect(g).toBeLessThanOrEqual(PAUSE_MS[1] + FRAME * 2);
    }
    expect(m.state).toBe(STATE.IDLE);
    expect(hopPhase(m)).toBe(HOP.RESTING);
  });

  it('draws the hop on top of its float, and lands back exactly on it', () => {
    const m = createMotion(0);
    let t = run(m, 0, FIRST_HOP_MS - 100);
    const floatOnly = () => pose({ ...m, hopNow: null }).y;
    let top = 0;
    t = run(m, t, 100 + HOP_MS + 200, opts, () => { top = Math.min(top, pose(m).y - floatOnly()); });
    expect(top).toBeCloseTo(-hopHeight(dock.size), 5);
    expect(pose(m).y).toBe(floatOnly());
  });

  it('does not hop when told not to, nor under reduced motion', () => {
    for (const o of [{ ...opts, hop: false }, { ...opts, reduced: true }]) {
      const m = createMotion(0);
      run(m, 0, 20_000, o, (at) => expect(at.hop ?? HOP.RESTING).toBe(HOP.RESTING));
      expect(m.hopNow).toBeNull();
    }
  });

  it('picked up mid-hop: from exactly where it is drawn, the hop stops, and it goes home exactly', () => {
    const m = createMotion(0);
    let t = run(m, 0, FIRST_HOP_MS + 450); // in the air
    expect(hopPhase(m)).not.toBe(HOP.RESTING);
    const drawnY = pose(m).y;
    const base = grab(m);
    expect(base.y).toBeCloseTo(drawnY, 6);
    expect(hopPhase(m)).toBe(HOP.RESTING);
    for (let i = 1; i <= 10; i += 1) { t += FRAME; dragTo(m, { x: base.x - 8 * i, y: base.y - 6 * i }); step(m, t, opts); }
    release(m);
    let hopped = false;
    t = run(m, t, 2500, opts, (at) => { if (m.state !== STATE.IDLE && at.hop !== HOP.RESTING) hopped = true; });
    expect(hopped).toBe(false); // never hops on its way home
    t = run(m, t, 6000);
    expect(m.p).toEqual({ x: 0, y: 0 });
  });

  it('on a perch it hops on the spot and lands exactly on the perch', () => {
    const m = createMotion(0);
    const perch = { x: -180, y: -540 };
    let t = run(m, 0, 300);
    setHome(m, perch, { standing: true });
    let seen = false;
    t = run(m, t, 12_000, opts, (at) => { if (at.hop === HOP.FLOATING) { seen = true; expect(at.y).toBeCloseTo(perch.y - hopHeight(dock.size), 5); } });
    expect(seen).toBe(true);
    expect(m.p).toEqual(perch);
  });
});

describe('hopping in the app', () => {
  const STAGES = [['seed', 'Seed', 0], ['sprout', 'Sprout', 60]].map(([key, name, xp]) => ({ key, name, xp }));
  const overview = () => ({
    profile: { xp: 30, coins: 0, companionEnabled: true, companionName: 'Pip', leaderboardOptIn: false, nickname: null, avatar: 'leaf' },
    level: { level: 2, xp: 30, into: 30, needed: 100 },
    tree: {
      stage: 'seed', name: 'Seed', index: 0, xp: 0, stages: STAGES, milestones: 40, reached: 0, step: 0, steps: 3, progress: 0, waiting: false,
      milestone: { number: 1, start: 0, end: 20, into: 0, needed: 20, remaining: 20 }, next: { key: 'sprout', name: 'Sprout', xp: 60, remaining: 60, needs: [] },
    },
    growth: { xp: 0, hard: 0, days: 0, tasksCompleted: 0, today: 0, cap: 120, dailyGoal: { done: 0, target: 3, bonus: 10 }, tasksToNext: 2 },
    companion: { form: 'bud', formName: 'Bud', index: 0, next: { name: 'Leaf sprite', level: 3 } },
    equipped: { species: 'oak', background: 'meadow', season: 'summer', decoration: 'none', effect: 'none', accessory: 'none', outfit: 'student', hair: 'blue' },
    streak: { current: 0, activeToday: false, longest: null },
    missions: { daily: [], weekly: [], boss: null, nextBossDay: null, canStartBoss: true, allDailyReward: { xp: 15, coins: 10 } },
    today: { date: '2026-12-18', xp: 0, limits: [] },
    achievements: [],
    history: { total: 0, nextOffset: null, entries: [] },
  });
  let speedUp;
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    resetStore();
    const data = overview();
    api.get.mockImplementation(async (url) => {
      const path = url.split('?')[0];
      if (path === '/game/overview') return data;
      if (path === '/game/history') return data.history;
      if (path === '/tasks') return { tasks: [] };
      return { jobs: [] };
    });
    const real = performance.now.bind(performance);
    const t0 = real();
    speedUp = vi.spyOn(performance, 'now').mockImplementation(() => t0 + (real() - t0) * 5);
  });
  afterEach(() => {
    speedUp.mockRestore();
    closeChat();
    delete window.matchMedia;
  });
  const open = (path = '/', page = <p>Page</p>) => renderWithProviders(
    <Routes><Route element={<AppLayout dueCount={0} />}><Route path="*" element={page} /></Route></Routes>,
    { initialEntries: [path] },
  );
  const dockEl = () => screen.getByTestId('sprig');
  const sprite = () => dockEl().querySelector('.sg-sprite');

  it('the corner avatar hops up, hangs, lands, and rests, again and again, without leaving its corner', async () => {
    open();
    await screen.findByTestId('sprig');
    const seen = [];
    let squashed = false;
    await waitFor(() => {
      const p = dockEl().dataset.hop ?? HOP.RESTING;
      if (seen.at(-1) !== p) seen.push(p);
      if (dockEl().querySelector('.sg-squash').style.transform) squashed = true;
      expect(seen.filter((x) => x === HOP.JUMPING_UP).length).toBeGreaterThanOrEqual(2);
    }, { timeout: 10_000, interval: 10 });
    expect(seen.slice(0, 5)).toEqual([HOP.RESTING, HOP.JUMPING_UP, HOP.FLOATING, HOP.LANDING, HOP.RESTING]);
    expect(squashed).toBe(true);
    expect(dockEl().style.right).toBe(`${dockSize(window.innerWidth).gap}px`);
    expect(dockEl().style.bottom).toBe(`${dockSize(window.innerWidth).gap}px`);
    expect(api.patch).not.toHaveBeenCalled();
  }, 20_000);

  it('a click mid-hop still opens the chat', async () => {
    open();
    await screen.findByTestId('sprig');
    await waitFor(() => expect(dockEl().dataset.hop).toBeDefined(), { timeout: 6000, interval: 10 });
    fireEvent.pointerDown(sprite(), { clientX: 1000, clientY: 700, button: 0, pointerId: 1 });
    fireEvent.pointerUp(sprite(), { clientX: 1001, clientY: 700, pointerId: 1 });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  }, 15_000);

  it('never hops under reduced motion', async () => {
    window.matchMedia = (q) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} });
    open();
    await screen.findByTestId('sprig');
    const t0 = Date.now();
    while (Date.now() - t0 < 1800) { // about 9 s of its clock
      expect(dockEl().dataset.hop).toBeUndefined();
      await new Promise((r) => setTimeout(r, 30));
    }
  }, 15_000);

  it('only the corner avatar hops: the My Tree character stays still on its island', async () => {
    open('/tree', <MyTree />);
    await screen.findByTestId('sprig');
    const stage = await screen.findByTestId('tree-stage');
    await waitFor(() => expect(dockEl().dataset.hop).toBeDefined(), { timeout: 6000, interval: 10 });
    expect(stage.querySelector('[data-hop]')).toBeNull();
    expect(stage.querySelector('[data-testid="tree-buddy"]')).toHaveAttribute('transform', 'translate(62 268)');
  }, 15_000);
});
