import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithProviders, screen, waitFor, within } from './test/test-utils.jsx';
import {
  CANOPY_RISE, JUMP, JUMP_MS, PHASES, canJump, jumpAt, jumpHeight, nextJumpDelay, phaseAt,
} from './components/sprig/parachute.js';
import { STATE, createMotion, grab, jumpPhase, land, launch, pose, step } from './components/sprig/motion.js';
import { dockSize } from './components/sprig/behavior.js';
import { chuteFrame } from './components/sprig/Parachute.jsx';
import { closeChat, resetStore } from './components/sprig/store.js';
import AppLayout from './components/AppLayout.jsx';
import MyTree from './pages/MyTree.jsx';
import { api } from './api.js';

// In the app tests the first jump comes quickly instead of after a minute
const ctl = vi.hoisted(() => ({ first: 60_000, next: 1e9 }));
vi.mock('./components/sprig/parachute.js', async (load) => ({
  ...(await load()),
  nextJumpDelay: (first) => (first ? ctl.first : ctl.next),
  RETRY_MS: 100,
}));
vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }, ApiError: class extends Error {} }));
vi.mock('./auth.jsx', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Ada', email: 'ada@example.com' }, logout: { mutateAsync: vi.fn() } }) }));

const FRAME = 1000 / 60;
const VIEWS = [{ w: 375, h: 812 }, { w: 390, h: 640 }, { w: 800, h: 600 }, { w: 1440, h: 900 }, { w: 1920, h: 1080 }];

/** Run a whole jump in the motion model, frame by frame; returns every drawn frame. */
function jumpFrames({ view = { w: 1440, h: 900 }, start = 9000, until = JUMP_MS + 2500 } = {}) {
  const dock = dockSize(view.w);
  const height = jumpHeight(view, dock);
  let t = start;
  const m = createMotion(t);
  for (let i = 0; i < 40; i += 1) { t += FRAME; step(m, t); } // floating first
  const before = pose(m);
  expect(launch(m, { height, size: dock.size })).toBe(true);
  const frames = [];
  for (let ms = 0; ms < until; ms += FRAME) { t += FRAME; frames.push({ ...step(m, t), p: { ...m.p } }); }
  return { m, frames, before, height, dock, t };
}
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

describe('the parachute jump, frame by frame', () => {
  it('goes through every phase in order and comes back to rest', () => {
    const seen = [];
    for (let ms = 0; ms <= JUMP_MS + 50; ms += 10) {
      const { phase } = jumpAt(ms, { height: 120, size: 72 });
      if (seen.at(-1) !== phase) seen.push(phase);
    }
    expect(seen).toEqual(['PREPARING', 'ASCENDING', 'PARACHUTE_OPENING', 'FLOATING_DESCENT', 'LANDING', 'RETURNING']);
    expect(PHASES.map(([name]) => name)).toEqual(seen.slice(0, 5));
    expect(phaseAt(JUMP_MS).name).toBe(JUMP.RETURNING);

    const { m, frames } = jumpFrames();
    const order = frames.map((f) => f.jump).filter((p, i, all) => all[i - 1] !== p);
    expect(order).toEqual([...seen, 'IDLE']);
    expect(m.state).toBe(STATE.IDLE);
  });

  it('unfolds the canopy smoothly, keeps it open on the way down and folds it away on landing', () => {
    const at = (ms) => jumpAt(ms, { height: 120, size: 72 });
    let prev = at(0);
    for (let ms = 5; ms <= JUMP_MS + 20; ms += 5) {
      const now = at(ms);
      expect(Math.abs(now.canopy - prev.canopy)).toBeLessThan(0.05); // no pops
      prev = now;
    }
    const descent = PHASES.slice(0, 3).reduce((s, [, ms]) => s + ms, 0);
    expect(at(descent - 600).canopy).toBe(0); // still folded on the way up
    expect(at(descent + 1000).canopy).toBe(1);
    expect(at(JUMP_MS - 1).canopy).toBeLessThan(0.01);
    expect(at(JUMP_MS).canopy).toBe(0);
    // ...and sways gently against the swing while it is open
    const sways = Array.from({ length: 100 }, (_, i) => Math.abs(at(descent + i * 30).sway));
    expect(Math.max(...sways)).toBeGreaterThan(2);
    expect(Math.max(...sways)).toBeLessThan(6);
  });

  it('never jumps from one spot to another: every phase hands over seamlessly', () => {
    const opts = { height: 120, size: 72, base: { x: 1.2, y: -3.1, r: 0.8 } };
    let start = 0;
    for (const [, ms] of PHASES) {
      start += ms;
      const a = jumpAt(start - 0.01, opts);
      const b = jumpAt(start + 0.01, opts);
      expect(gap(a, b)).toBeLessThan(0.3);
      expect(Math.abs(a.r - b.r)).toBeLessThan(0.3);
      expect(Math.abs(a.sx - b.sx) + Math.abs(a.sy - b.sy)).toBeLessThan(0.01);
      expect(Math.abs(a.canopy - b.canopy)).toBeLessThan(0.02);
    }
    // It starts exactly where it was floating
    expect(jumpAt(0, opts)).toMatchObject({ x: 1.2, y: -3.1, r: 0.8, canopy: 0 });
  });

  it('starts where it floated and lands exactly home, with no squash or canopy left over', () => {
    const { frames, before, m } = jumpFrames();
    expect(gap(frames[0], before)).toBeLessThan(1.5);
    for (let i = 1; i < frames.length; i += 1) expect(gap(frames[i], frames[i - 1])).toBeLessThan(12); // smooth at 60 fps
    const last = frames.at(-1);
    expect(m.p).toEqual({ x: 0, y: 0 });
    expect(m.jump).toBeNull();
    expect(last).toMatchObject({ state: STATE.IDLE, jump: JUMP.IDLE, canopy: 0, sx: 1, sy: 1 });
    expect(Math.hypot(last.x, last.y)).toBeLessThan(4.5); // back to its usual gentle float at home
  });

  it('never drifts, however many times it jumps', () => {
    const view = { w: 1440, h: 900 };
    const dock = dockSize(view.w);
    let t = 3000;
    const m = createMotion(t);
    for (let n = 0; n < 6; n += 1) {
      for (let i = 0; i < 30; i += 1) { t += FRAME; step(m, t); }
      expect(launch(m, { height: jumpHeight(view, dock), size: dock.size })).toBe(true);
      for (let ms = 0; ms < JUMP_MS + 2500; ms += FRAME) { t += FRAME; step(m, t); }
      expect(m.state).toBe(STATE.IDLE);
      expect(m.p).toEqual({ x: 0, y: 0 });
      expect(m.v).toEqual({ x: 0, y: 0 });
    }
  });

  it.each(VIEWS)('keeps the avatar and its open canopy inside a $w × $h window', (view) => {
    const { size, gap: g } = dockSize(view.w);
    const { frames, height } = jumpFrames({ view });
    expect(height).toBeGreaterThan(0);
    for (const f of frames) {
      // Never past the corner sideways, never below its spot by more than the crouch
      expect(f.x).toBeLessThanOrEqual(1.7);
      expect(f.y).toBeLessThanOrEqual(4.5);
      // The canopy's top (above the avatar's box, with the tilt) stays below the top of the window
      const top = view.h - g - size + f.y - size * CANOPY_RISE * f.canopy;
      expect(top).toBeGreaterThanOrEqual(0);
      // and the avatar stays inside on the left
      expect(view.w - g - size + f.x).toBeGreaterThan(0);
    }
    expect(Math.min(...frames.map((f) => f.y))).toBeLessThan(-60); // a real jump, not a twitch
  });

  it('does not jump at all in a window too short for it', () => {
    expect(jumpHeight({ w: 375, h: 120 }, dockSize(375))).toBe(0);
    expect(jumpHeight({ w: 375, h: 812 }, dockSize(375))).toBeGreaterThan(100);
  });

  it('is picked up exactly where it is drawn when grabbed in the air, and the canopy folds away', () => {
    let t = 5000;
    const m = createMotion(t);
    launch(m, { height: 120, size: 72 });
    for (let ms = 0; ms < 2400; ms += FRAME) { t += FRAME; step(m, t); } // in the air, canopy open
    expect(m.canopy).toBe(1);
    const drawn = pose(m);
    const base = grab(m);
    expect(gap(base, drawn)).toBeLessThan(1e-9);
    expect(m.state).toBe(STATE.DRAGGING);
    expect(jumpPhase(m)).toBe(JUMP.IDLE);
    for (let ms = 0; ms < 320; ms += FRAME) { t += FRAME; step(m, t); }
    expect(m.canopy).toBe(0);
  });

  it('glides home smoothly when a jump is cut short, without snapping', () => {
    let t = 5000;
    const m = createMotion(t);
    launch(m, { height: 120, size: 72 });
    const frames = [];
    for (let ms = 0; ms < 2600; ms += FRAME) { t += FRAME; frames.push(step(m, t)); }
    expect(land(m)).toBe(true);
    expect(jumpPhase(m)).toBe(JUMP.RETURNING);
    for (let ms = 0; ms < 4000; ms += FRAME) { t += FRAME; frames.push(step(m, t)); }
    for (let i = 1; i < frames.length; i += 1) expect(gap(frames[i], frames[i - 1])).toBeLessThan(12);
    expect(m.state).toBe(STATE.IDLE);
    expect(m.p).toEqual({ x: 0, y: 0 });
    expect(frames.at(-1)).toMatchObject({ jump: JUMP.IDLE, canopy: 0, sx: 1, sy: 1 });
    expect(land(m)).toBe(false); // nothing to cut short at rest
  });

  it('only starts from rest, never under reduced motion, and only when nothing else is going on', () => {
    const m = createMotion(0);
    expect(launch(m, { height: 120, size: 72 }, true)).toBe(false);
    expect(launch(m, { height: 0, size: 72 })).toBe(false);
    grab(m);
    expect(launch(m, { height: 120, size: 72 })).toBe(false);
    const calm = { idle: true, chatOpen: false, busy: false, pressed: false, hidden: false, reduced: false, talking: false, height: 100 };
    expect(canJump(calm)).toBe(true);
    for (const key of ['chatOpen', 'busy', 'pressed', 'hidden', 'reduced', 'talking']) expect(canJump({ ...calm, [key]: true })).toBe(false);
    expect(canJump({ ...calm, idle: false })).toBe(false);
    expect(canJump({ ...calm, height: 0 })).toBe(false);
  });

  it('is occasional: the first soon after a page opens, then a minute or more apart', async () => {
    const real = await vi.importActual('./components/sprig/parachute.js');
    expect(real.nextJumpDelay(true, () => 0)).toBeGreaterThanOrEqual(10_000);
    expect(real.nextJumpDelay(true, () => 1)).toBeLessThanOrEqual(18_000);
    expect(real.nextJumpDelay(false, () => 0)).toBeGreaterThanOrEqual(60_000);
    expect(real.nextJumpDelay(false, () => 1)).toBeLessThanOrEqual(90_000);
    expect(nextJumpDelay).not.toBe(real.nextJumpDelay); // (the app tests below use quick delays)
  });

  it('draws the canopy from the shoulders, fully see-through when folded', () => {
    expect(chuteFrame({ canopy: 0, sway: 0 }).opacity).toBe('0.000');
    expect(chuteFrame({ canopy: 1, sway: 3 })).toEqual({ transform: expect.stringMatching(/rotate\(3\.00\) scale\(1\.000 1\.000\)/), opacity: '1.000' });
  });
});

describe('only the corner companion has a parachute', () => {
  it('is used by the corner companion and nothing else', () => {
    const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(resolve(dir, d.name)) : [resolve(dir, d.name)]));
    const users = files(resolve(process.cwd(), 'src'))
      .filter((f) => /\.jsx?$/.test(f) && !/\.test\./.test(f))
      .filter((f) => /from '\.\/Parachute\.jsx'|Parachute\.jsx'|\blaunch\b.*from '\.\/motion\.js'/.test(readFileSync(f, 'utf8')))
      .map((f) => f.replace(/\\/g, '/').split('/src/')[1]);
    expect(users).toEqual(['components/sprig/Sprig.jsx']);
    // The shared character drawing knows nothing about jumps
    const companion = readFileSync(resolve(process.cwd(), 'src/components/tree/Companion.jsx'), 'utf8');
    expect(companion).not.toMatch(/parachute|chute|jump\(/i);
  });
});

describe('the parachute in the app', () => {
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
    ctl.first = 60_000;
    ctl.next = 1e9;
    const data = overview();
    api.get.mockImplementation(async (url) => {
      const path = url.split('?')[0];
      if (path === '/game/overview') return data;
      if (path === '/game/history') return data.history;
      if (path === '/tasks') return { tasks: [] };
      return { jobs: [] };
    });
    api.patch.mockResolvedValue({ profile: {} });
    // The motion clock runs five times faster, so a whole jump takes about a second here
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
  const dock = () => screen.getByTestId('sprig');
  const sprite = () => dock().querySelector('.sg-sprite');
  const mover = () => dock().querySelector('.sg-mover');
  const drawn = () => mover().style.transform.match(/translate3d\(([-\d.]+)px, ([-\d.]+)px/).slice(1).map(Number);
  /** Every jump phase the dock shows, polled until `done` holds. */
  async function watch(done, timeout = 9000) {
    const seen = [];
    await waitFor(() => {
      const p = dock().dataset.jump ?? 'IDLE';
      if (seen.at(-1) !== p) seen.push(p);
      expect(done()).toBe(true);
    }, { timeout, interval: 10 });
    return seen;
  }

  it('now and then jumps with a parachute, floats down and lands exactly at home', async () => {
    ctl.first = 5600; // once its hello has been said
    open();
    await screen.findByTestId('sprig');
    const right = dock().style.right;
    const bottom = dock().style.bottom;
    const chute = await within(dock()).findByTestId('sprig-parachute', {}, { timeout: 9000 });
    expect(dock()).toHaveClass('sg-jump');
    expect(dock().dataset.jump).toMatch(/PREPARING|ASCENDING|PARACHUTE_OPENING/);
    // The canopy is drawn in the companion's own pixel style, with strings down to it
    expect(chute.querySelectorAll('rect').length).toBeGreaterThan(10);
    expect(chute.querySelectorAll('line')).toHaveLength(4);
    expect(chute.querySelector('[shape-rendering="crispEdges"]')).toBeInTheDocument();
    const seen = await watch(() => !dock().dataset.jump && dock().dataset.state === 'idle');
    expect(seen).toEqual(expect.arrayContaining(['FLOATING_DESCENT', 'LANDING', 'RETURNING', 'IDLE']));
    expect(within(dock()).queryByTestId('sprig-parachute')).not.toBeInTheDocument();
    // Its corner never changed, it is drawn at home again, and nothing opened
    expect(dock().style.right).toBe(right);
    expect(dock().style.bottom).toBe(bottom);
    const [x, y] = drawn();
    expect(Math.hypot(x, y)).toBeLessThan(4.5);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(dock().querySelector('.sg-squash').style.transform).toBe('');
  }, 25_000);

  it('opens the chat with one click mid-air and glides home at once', async () => {
    ctl.first = 300;
    open();
    await screen.findByTestId('sprig');
    await waitFor(() => expect(dock().dataset.jump).toBeTruthy(), { timeout: 3000, interval: 10 });
    fireEvent.pointerDown(sprite(), { clientX: 900, clientY: 600, button: 0, pointerId: 1 });
    fireEvent.pointerUp(sprite(), { clientX: 900, clientY: 600, pointerId: 1 });
    expect(await screen.findAllByRole('dialog')).toHaveLength(1);
    await waitFor(() => expect(dock().dataset.jump).toBe('RETURNING'));
    await watch(() => dock().dataset.state === 'idle');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await waitFor(() => expect(within(dock()).queryByTestId('sprig-parachute')).not.toBeInTheDocument());
  }, 15_000);

  it('can be dragged mid-air: the parachute folds, the chat stays shut and it comes back home', async () => {
    ctl.first = 300;
    open();
    await screen.findByTestId('sprig');
    await waitFor(() => expect(dock().dataset.jump).toBeTruthy(), { timeout: 3000, interval: 10 });
    fireEvent.pointerDown(sprite(), { clientX: 900, clientY: 600, button: 0, pointerId: 1 });
    fireEvent.pointerMove(sprite(), { clientX: 700, clientY: 500, pointerId: 1 });
    expect(dock()).toHaveAttribute('data-state', 'dragging');
    await waitFor(() => expect(dock().dataset.jump).toBeUndefined());
    await waitFor(() => expect(within(dock()).queryByTestId('sprig-parachute')).not.toBeInTheDocument());
    fireEvent.pointerUp(sprite(), { clientX: 700, clientY: 500, pointerId: 1 });
    await watch(() => dock().dataset.state === 'idle');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const [x, y] = drawn();
    expect(Math.hypot(x, y)).toBeLessThan(4.5);
  }, 15_000);

  it('never jumps while the chat is open', async () => {
    open();
    await screen.findByTestId('sprig');
    fireEvent.pointerDown(sprite(), { clientX: 900, clientY: 600, button: 0, pointerId: 1 });
    fireEvent.pointerUp(sprite(), { clientX: 900, clientY: 600, pointerId: 1 });
    await screen.findByRole('dialog');
    ctl.first = 0; // (already scheduled; it keeps retrying while the chat is open)
    const seen = new Set();
    await new Promise((done) => { const t = setInterval(() => seen.add(dock().dataset.jump ?? 'IDLE'), 20); setTimeout(() => { clearInterval(t); done(); }, 1500); });
    expect([...seen]).toEqual(['IDLE']);
  });

  it('never jumps under reduced motion', async () => {
    window.matchMedia = (q) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} });
    ctl.first = 200;
    open();
    await screen.findByTestId('sprig');
    await new Promise((r) => setTimeout(r, 1200));
    expect(dock().dataset.jump).toBeUndefined();
    expect(within(dock()).queryByTestId('sprig-parachute')).not.toBeInTheDocument();
  });

  it('jumps only in the corner: the My Tree character stays on its island without a parachute', async () => {
    ctl.first = 300;
    open('/tree', <MyTree />);
    await screen.findByTestId('sprig');
    const stage = await screen.findByTestId('tree-stage');
    await within(dock()).findByTestId('sprig-parachute', {}, { timeout: 3000 });
    // One parachute on the page, and it is the corner's
    expect(screen.getAllByTestId('sprig-parachute')).toHaveLength(1);
    expect(within(stage).queryByTestId('sprig-parachute')).not.toBeInTheDocument();
    expect(within(stage).getByTestId('tree-buddy')).toHaveAttribute('transform', 'translate(62 268)');
    expect(stage.querySelector('[data-jump], .sg-jump')).toBeNull();
    // The tree character never opens the chat
    fireEvent.click(within(stage).getByTestId('tree-buddy'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  }, 15_000);
});
