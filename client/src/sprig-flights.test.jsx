import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithProviders, screen, waitFor, within } from './test/test-utils.jsx';
import {
  CANOPY_RISE, DIRECTION_MIN, FLAME_DROP, MODE, PHASE, dragDirection, flightAt, planFlight,
} from './components/sprig/flights.js';
import {
  STATE, boundsFor, createMotion, dragTo, flightPhase, fly, grab, land, pose, release, step,
} from './components/sprig/motion.js';
import { clampOffset, dockSize } from './components/sprig/behavior.js';
import Parachute, { HARNESS } from './components/sprig/Parachute.jsx';
import Jetpack, { NOZZLE_Y } from './components/sprig/Jetpack.jsx';
import { closeChat, resetStore } from './components/sprig/store.js';
import AppLayout from './components/AppLayout.jsx';
import MyTree from './pages/MyTree.jsx';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() }, ApiError: class extends Error {} }));
// A student who has already been shown around: the first-run tour stays out of these drags
vi.mock('./auth.jsx', () => ({
  useAuth: () => ({
    user: { id: 'u1', name: 'Ada', email: 'ada@example.com', onboarding: { startedAt: null, skippedAt: '2026-12-01T00:00:00.000Z', completedAt: null, tabs: {} } },
    logout: { mutateAsync: vi.fn() },
  }),
}));

const FRAME = 1000 / 60;
const VIEWS = [{ w: 375, h: 812 }, { w: 390, h: 640 }, { w: 800, h: 600 }, { w: 1440, h: 900 }, { w: 1920, h: 1080 }];
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Drag Sprig in the motion model from home to `to` (px offsets), let go with
 * `mode` (or a plain release when it is null), and run until it has been home
 * a while. Returns every drawn frame.
 */
function dragAndLetGo({ to, mode = null, glide = null, view = { w: 1440, h: 900 }, start = 9000, after = 8000, reduced = false, m: given = null } = {}) {
  const dock = dockSize(view.w);
  const bounds = boundsFor(view, dock);
  let t = start;
  const m = given ?? createMotion(t);
  if (!given) for (let i = 0; i < 40; i += 1) { t += FRAME; step(m, t, { bounds }); } // floating first
  else t = m.now;
  const base = grab(m, reduced);
  const target = clampOffset({ x: base.x + to.x, y: base.y + to.y }, view, dock);
  for (let i = 1; i <= 18; i += 1) {
    t += FRAME;
    dragTo(m, { x: base.x + (target.x - base.x) * (i / 18), y: base.y + (target.y - base.y) * (i / 18) });
    step(m, t, { bounds, reduced });
  }
  for (let i = 0; i < 6; i += 1) { t += FRAME; step(m, t, { bounds, reduced }); } // held still a moment
  const letGoAt = pose(m, reduced);
  const flew = mode ? fly(m, mode, { size: dock.size, bounds }, reduced) : false;
  if (!flew) release(m, reduced, { glide });
  const frames = [];
  for (let ms = 0; ms < after; ms += FRAME) { t += FRAME; frames.push({ ...step(m, t, { bounds, reduced }), p: { ...m.p }, t }); }
  return { m, frames, letGoAt, flew, dock, bounds, view, t };
}
const order = (frames, key = 'flight') => frames.map((f) => f[key]).filter((p, i, all) => all[i - 1] !== p);

describe('which way a drag went', () => {
  it('reads up, down, left and right from the pointer’s own travel, and ignores a small wobble', () => {
    expect(dragDirection(0, -200)).toBe('up');
    expect(dragDirection(-40, -200)).toBe('up');
    expect(dragDirection(5, 60)).toBe('down');
    expect(dragDirection(-300, 20)).toBe('left');
    expect(dragDirection(250, -60)).toBe('right');
    // Up or down only when it clearly is the main direction
    expect(dragDirection(-200, -190)).toBe('left');
    expect(dragDirection(-110, 120)).toBe('left');
    // Too small to mean anything
    expect(dragDirection(4, -20)).toBeNull();
    expect(dragDirection(0, DIRECTION_MIN - 1)).toBeNull();
    // Short enough to fit the little room under the corner
    expect(DIRECTION_MIN).toBeLessThanOrEqual(30);
  });
});

describe('parachute home, after a drag up', () => {
  it('opens, floats down swaying and lands: every phase in order, then exactly home', () => {
    const { m, frames, letGoAt, flew } = dragAndLetGo({ to: { x: -60, y: -420 }, mode: MODE.PARACHUTE });
    expect(flew).toBe(true);
    expect(order(frames)).toEqual([PHASE.OPENING, PHASE.DESCENT, PHASE.LANDING, PHASE.RETURNING, PHASE.IDLE]);
    expect(frames[0].mode).toBe(MODE.PARACHUTE);
    // Starts exactly where it was let go, ends exactly home with nothing left over
    expect(dist(frames[0], letGoAt)).toBeLessThan(2);
    expect(m.state).toBe(STATE.IDLE);
    expect(m.p).toEqual({ x: 0, y: 0 });
    const last = frames.at(-1);
    expect([last.canopy, last.thrust, last.sx, last.sy]).toEqual([0, 0, 1, 1]);
  });

  it('keeps the canopy open on the way down, glides downwards and sways gently side to side', () => {
    const { frames } = dragAndLetGo({ to: { x: 0, y: -500 }, mode: MODE.PARACHUTE });
    const opening = frames.filter((f) => f.flight === PHASE.OPENING);
    const descent = frames.filter((f) => f.flight === PHASE.DESCENT);
    const landing = frames.filter((f) => f.flight === PHASE.LANDING);
    // unfolds smoothly
    opening.slice(1).forEach((f, i) => expect(f.canopy).toBeGreaterThanOrEqual(opening[i].canopy - 1e-9));
    expect(descent.every((f) => f.canopy === 1)).toBe(true);
    expect(landing.at(-1).canopy).toBeLessThan(0.05); // folded on landing
    // downwards all the way: never climbs more than a pixel between frames
    descent.slice(1).forEach((f, i) => expect(f.y).toBeGreaterThan(descent[i].y - 1));
    expect(descent.at(-1).y - descent[0].y).toBeGreaterThan(300);
    // sways: goes both ways sideways, a little, and the canopy and body tilt with it
    const xs = descent.map((f) => f.x);
    expect(Math.min(...xs)).toBeLessThan(-3);
    expect(Math.max(...xs)).toBeGreaterThan(3);
    expect(Math.max(...xs.map(Math.abs))).toBeLessThan(14);
    expect(Math.max(...descent.map((f) => Math.abs(f.sway)))).toBeGreaterThan(2);
    expect(Math.max(...descent.map((f) => Math.abs(f.r)))).toBeGreaterThan(3);
    expect(Math.max(...descent.map((f) => Math.abs(f.r)))).toBeLessThan(9);
  });

  it('drifts back across to its corner from wherever it was let go', () => {
    const { frames, m } = dragAndLetGo({ to: { x: -700, y: -500 }, mode: MODE.PARACHUTE });
    const descent = frames.filter((f) => f.flight === PHASE.DESCENT);
    expect(descent[0].x).toBeLessThan(-600);
    expect(Math.abs(descent.at(-1).x)).toBeLessThan(2);
    expect(m.p).toEqual({ x: 0, y: 0 });
  });
});

describe('jetpack home, after a drag down', () => {
  it('fires up, flies, brakes and lands: every phase in order, then exactly home', () => {
    const { m, frames, letGoAt, flew } = dragAndLetGo({ to: { x: -10, y: 60 }, mode: MODE.JETPACK });
    expect(flew).toBe(true);
    expect(order(frames)).toEqual([PHASE.IGNITION, PHASE.ASCENT, PHASE.APPROACH, PHASE.LANDING, PHASE.RETURNING, PHASE.IDLE]);
    expect(frames[0].mode).toBe(MODE.JETPACK);
    expect(dist(frames[0], letGoAt)).toBeLessThan(3);
    expect(m.state).toBe(STATE.IDLE);
    expect(m.p).toEqual({ x: 0, y: 0 });
    const last = frames.at(-1);
    expect([last.canopy, last.thrust, last.sx, last.sy]).toEqual([0, 0, 1, 1]);
  });

  it('flies upwards on full thrust, speeding up, then slows smoothly as it nears home, and the flames die away', () => {
    const { frames } = dragAndLetGo({ to: { x: 0, y: 60 }, mode: MODE.JETPACK });
    const ascent = frames.filter((f) => f.flight === PHASE.ASCENT);
    const approach = frames.filter((f) => f.flight === PHASE.APPROACH);
    const landing = frames.filter((f) => f.flight === PHASE.LANDING);
    // upwards, well above its corner
    expect(Math.min(...ascent.map((f) => f.y))).toBeLessThan(-50);
    ascent.slice(1).forEach((f, i) => expect(f.y).toBeLessThanOrEqual(ascent[i].y + 0.5));
    expect(Math.max(...ascent.map((f) => f.thrust))).toBe(1);
    // accelerates: faster in the middle of the climb than at its start
    const speed = (list, i) => Math.abs(list[i + 1].y - list[i].y);
    expect(speed(ascent, Math.floor(ascent.length * 0.5))).toBeGreaterThan(speed(ascent, 1) * 2);
    // decelerates onto home
    expect(speed(approach, approach.length - 2)).toBeLessThan(speed(approach, 2) / 3);
    // a flying lean on the way up
    expect(Math.max(...ascent.map((f) => Math.abs(f.r)))).toBeGreaterThan(3);
    expect(Math.max(...ascent.map((f) => Math.abs(f.r)))).toBeLessThan(13);
    // the flames: on throughout the flight, off after landing
    expect(approach.every((f) => f.thrust > 0.3)).toBe(true);
    expect(landing.at(-1).thrust).toBeLessThan(0.02);
  });
});

describe('the canopy and the flames stay on screen', () => {
  const lets = [{ x: 0, y: -2000 }, { x: -2000, y: -2000 }, { x: -150, y: -260 }, { x: -2000, y: -40 }, { x: 0, y: -40 }];
  for (const view of VIEWS) {
    it(`in a ${view.w} × ${view.h} window, let go anywhere`, () => {
      const { size, gap } = dockSize(view.w);
      for (const to of lets) {
        const up = dragAndLetGo({ to, mode: MODE.PARACHUTE, view });
        for (const f of up.frames) {
          const top = view.h - gap - size + f.y; // the avatar's top edge, from the top of the window
          expect(top - size * CANOPY_RISE * f.canopy).toBeGreaterThanOrEqual(-0.5);
          expect(view.w - gap - size + f.x).toBeGreaterThanOrEqual(0);
          expect(view.w - gap + f.x).toBeLessThanOrEqual(view.w);
        }
        expect(up.m.p).toEqual({ x: 0, y: 0 });
      }
      for (const to of [{ x: 0, y: 200 }, { x: -2000, y: 200 }, ...lets]) {
        const down = dragAndLetGo({ to, mode: MODE.JETPACK, view });
        for (const f of down.frames) {
          const bottom = view.h - gap + f.y; // the avatar's bottom edge
          expect(bottom + size * FLAME_DROP * (f.thrust > 0 ? 1 : 0)).toBeLessThanOrEqual(view.h + 0.5);
          expect(view.h - gap - size + f.y).toBeGreaterThanOrEqual(0);
        }
        expect(down.m.p).toEqual({ x: 0, y: 0 });
      }
    });
  }

  it('the drawings reach no further than the room the flights leave for them', () => {
    const { container: c } = render(<svg><Parachute /><Jetpack /></svg>);
    const ys = (sel) => [...c.querySelectorAll(sel)].map((r) => [Number(r.getAttribute('y')), Number(r.getAttribute('height'))]);
    const canopyTop = Math.min(...ys('[data-testid="sprig-parachute"] rect').map(([y]) => y));
    // grid rows above the character's box (row 0), plus room for the sway and the tilt
    expect(-canopyTop / 32 + 0.1).toBeLessThanOrEqual(CANOPY_RISE);
    const flameBottom = Math.max(...ys('[data-testid="sprig-flames"] .sg-flame rect').map(([y, h]) => NOZZLE_Y + y + h));
    const sparks = NOZZLE_Y + 2 + 0.7 + 4; // a spark drifts 4 rows down from row 2
    expect((Math.max(flameBottom, sparks) - 32) / 32 + 0.05).toBeLessThanOrEqual(FLAME_DROP);
    // the strings go to the hands, which are raised while it hangs
    expect(c.querySelectorAll('[data-testid="sprig-parachute"] line')).toHaveLength(4);
    expect(HARNESS.left.y).toBeLessThan(18);
  });
});

describe('interruptions, sideways glides and no drift', () => {
  it('is picked up exactly where it is drawn when grabbed mid-flight; the canopy folds and the flames go out', () => {
    for (const mode of [MODE.PARACHUTE, MODE.JETPACK]) {
      const { m, t: t0 } = dragAndLetGo({ to: { x: -100, y: mode === MODE.PARACHUTE ? -400 : 60 }, mode, after: 1500 });
      expect(m.state).toBe(STATE.FLYING);
      const drawn = pose(m);
      const base = grab(m);
      expect(dist(base, drawn)).toBeLessThan(0.01);
      expect(flightPhase(m)).toBe(PHASE.IDLE);
      let t = t0;
      let f;
      for (let i = 0; i < 24; i += 1) { t += FRAME; f = step(m, t); }
      expect(f.canopy).toBe(0);
      expect(f.thrust).toBe(0);
      expect(f.mode).toBeNull();
    }
  });

  it('glides home smoothly when a flight is cut short (the chat opened), without snapping', () => {
    const { m, t: t0, frames } = dragAndLetGo({ to: { x: -300, y: -400 }, mode: MODE.PARACHUTE, after: 1200 });
    let prev = frames.at(-1);
    expect(land(m)).toBe(true);
    expect(flightPhase(m)).toBe(PHASE.RETURNING);
    let t = t0;
    for (let i = 0; i < 300 && m.state !== STATE.IDLE; i += 1) {
      t += FRAME;
      const f = step(m, t);
      expect(dist(f, prev)).toBeLessThan(25);
      prev = f;
    }
    expect(m.state).toBe(STATE.IDLE);
    expect(m.p).toEqual({ x: 0, y: 0 });
  });

  it('dragged sideways: no parachute or jetpack, it leans into the glide home and lands exactly home', () => {
    for (const [to, glide, sign] of [[{ x: -600, y: -30 }, 'left', 1], [{ x: 18, y: -8 }, 'right', -1]]) {
      const { m, frames, flew } = dragAndLetGo({ to, glide });
      expect(flew).toBe(false);
      expect(frames.some((f) => f.mode || f.flight !== PHASE.IDLE || f.canopy > 0 || f.thrust > 0)).toBe(false);
      expect(frames.some((f) => f.glide === glide)).toBe(true);
      expect(m.p).toEqual({ x: 0, y: 0 });
      if (sign > 0) {
        // heading right (home) from the left: leans right, more than an ordinary return, still gently
        const tilts = frames.map((f) => f.r);
        expect(Math.max(...tilts)).toBeGreaterThan(7);
        expect(Math.max(...tilts.map(Math.abs))).toBeLessThan(12);
      }
    }
    // an ordinary release (no glide) keeps its small lean
    const plain = dragAndLetGo({ to: { x: -600, y: -30 } });
    expect(Math.max(...plain.frames.map((f) => Math.abs(f.r)))).toBeLessThan(8);
  });

  it('never drifts, however many times and however it is dragged', () => {
    const fresh = createMotion(0);
    let m = null;
    const moves = [
      [{ x: -50, y: -400 }, MODE.PARACHUTE], [{ x: 0, y: 60 }, MODE.JETPACK], [{ x: -500, y: -20 }, null],
      [{ x: -900, y: -700 }, MODE.PARACHUTE], [{ x: -300, y: 40 }, MODE.JETPACK], [{ x: 20, y: 0 }, null],
    ];
    let t = 9000;
    for (let round = 0; round < 3; round += 1) {
      for (const [to, mode] of moves) {
        const run = dragAndLetGo({ to, mode, glide: mode ? null : 'left', m, start: t });
        ({ m, t } = run);
        expect(m.state).toBe(STATE.IDLE);
        expect(m.p).toEqual({ x: 0, y: 0 });
        expect(m.v).toEqual({ x: 0, y: 0 });
      }
    }
    // drawn exactly like a Sprig that never moved
    fresh.now = m.now;
    expect(pose(m)).toEqual(pose(fresh));
  });

  it('never flies under reduced motion: a short straight glide home instead', () => {
    const { flew, frames, m } = dragAndLetGo({ to: { x: 0, y: -400 }, mode: MODE.PARACHUTE, reduced: true });
    expect(flew).toBe(false);
    expect(frames.every((f) => f.flight === PHASE.IDLE && f.canopy === 0 && f.thrust === 0 && f.r === 0)).toBe(true);
    expect(m.p).toEqual({ x: 0, y: 0 });
  });

  it('only flies from a drag, never from rest', () => {
    const m = createMotion(0);
    expect(fly(m, MODE.PARACHUTE, { size: 72 })).toBe(false);
    expect(m.state).toBe(STATE.IDLE);
    expect(planFlight(MODE.JETPACK, { x: 0, y: 0 }, { size: 72 }).total).toBeGreaterThan(2000);
    expect(flightAt(planFlight(MODE.PARACHUTE, { x: 0, y: -300 }, { size: 72 }), 1e6).done).toBe(true);
  });
});

describe('only the corner companion flies', () => {
  it('the parachute, the jetpack and the flights are used by the corner companion and nothing else', () => {
    const root = resolve(process.cwd(), 'src');
    const files = readdirSync(root, { recursive: true })
      .filter((f) => /\.(jsx?|tsx?)$/.test(f) && !/\.test\./.test(f))
      .map((f) => f.replace(/\\/g, '/'));
    const users = (pattern) => files.filter((f) => pattern.test(readFileSync(resolve(root, f), 'utf8')));
    expect(users(/from '\.\/(Parachute|Jetpack)\.jsx'|from '.*sprig\/(Parachute|Jetpack)\.jsx'/)).toEqual(['components/sprig/Sprig.jsx']);
    expect(users(/(?<!function )\bfly\(/)).toEqual(['components/sprig/Sprig.jsx']);
    // Started only by letting go of a drag: no timer anywhere sends it flying
    const sprig = readFileSync(resolve(root, 'components/sprig/Sprig.jsx'), 'utf8');
    const calls = [...sprig.matchAll(/\bfly\(/g)];
    expect(calls).toHaveLength(1);
    const letGo = sprig.slice(sprig.indexOf('const letGo ='), sprig.indexOf('const onPointerUp'));
    expect(letGo).toMatch(/\bfly\(/);
    expect(sprig).not.toMatch(/nextJumpDelay|launch\(|canJump/);
  });
});

describe('flying home in the app', () => {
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
    api.patch.mockResolvedValue({ profile: {} });
    // The motion clock runs five times faster, so a whole flight takes about a second here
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
  /** Drag from the corner by (dx, dy) over a few frames and let go, as a mouse or a finger. */
  async function drag(dx, dy, { pointerId = 1, pointerType = 'mouse' } = {}) {
    const x0 = 1000;
    const y0 = 700;
    fireEvent.pointerDown(sprite(), { clientX: x0, clientY: y0, button: 0, pointerId, pointerType });
    for (let i = 1; i <= 5; i += 1) {
      fireEvent.pointerMove(sprite(), { clientX: x0 + (dx * i) / 5, clientY: y0 + (dy * i) / 5, pointerId, pointerType });
      await new Promise((r) => setTimeout(r, 25));
    }
    fireEvent.pointerUp(sprite(), { clientX: x0 + dx, clientY: y0 + dy, pointerId, pointerType });
  }
  /** Every flight phase the dock shows, polled until `done` holds. */
  async function watch(done, timeout = 9000) {
    const seen = [];
    await waitFor(() => {
      const p = dock().dataset.flightPhase ?? 'IDLE';
      if (seen.at(-1) !== p) seen.push(p);
      expect(done()).toBe(true);
    }, { timeout, interval: 10 });
    return seen;
  }
  const homeAgain = () => dock().dataset.state === 'idle' && !dock().dataset.flightPhase;

  it('a plain click still opens the chat, and nothing flies', async () => {
    open();
    await screen.findByTestId('sprig');
    fireEvent.pointerDown(sprite(), { clientX: 1000, clientY: 700, button: 0, pointerId: 1 });
    fireEvent.pointerUp(sprite(), { clientX: 1002, clientY: 701, pointerId: 1 });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(dock().dataset.flight).toBeUndefined();
    expect(within(dock()).queryByTestId('sprig-parachute')).not.toBeInTheDocument();
  });

  it('dragged up and let go: a parachute opens, strings to its raised hands, and it floats down to exactly its corner', async () => {
    open();
    await screen.findByTestId('sprig');
    const { right, bottom } = dock().style;
    await drag(-40, -380);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(dock()).toHaveAttribute('data-flight', 'parachute'));
    expect(dock()).toHaveClass('sg-fly');
    const chute = await within(dock()).findByTestId('sprig-parachute');
    // The canopy in the companion's own pixel style, with four strings down to the character
    expect(chute.querySelectorAll('rect').length).toBeGreaterThan(10);
    expect(chute.querySelectorAll('line')).toHaveLength(4);
    expect(chute.querySelector('[shape-rendering="crispEdges"]')).toBeInTheDocument();
    expect(dock().querySelector('.sg-body')).toHaveClass('sg-a-hang'); // hanging on with both hands
    expect(within(dock()).queryByTestId('sprig-jetpack')).not.toBeInTheDocument();
    const seen = await watch(homeAgain);
    expect(seen).toEqual(expect.arrayContaining(['DESCENT', 'LANDING', 'RETURNING', 'IDLE']));
    expect(seen.indexOf('DESCENT')).toBeLessThan(seen.indexOf('LANDING'));
    expect(within(dock()).queryByTestId('sprig-parachute')).not.toBeInTheDocument();
    expect(dock().querySelector('.sg-body')).not.toHaveClass('sg-a-hang');
    // Its corner never changed, it is drawn at home, nothing opened and nothing was saved
    expect(dock().style.right).toBe(right);
    expect(dock().style.bottom).toBe(bottom);
    const [x, y] = drawn();
    expect(Math.hypot(x, y)).toBeLessThan(4.5);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.patch).not.toHaveBeenCalled();
    expect(dock().querySelector('.sg-squash').style.transform).toBe('');
  }, 20_000);

  it('dragged down by a finger and let go: the jetpack fires, flies it up and lands it exactly home, flames off', async () => {
    open();
    await screen.findByTestId('sprig');
    await drag(-6, 70, { pointerId: 7, pointerType: 'touch' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(dock()).toHaveAttribute('data-flight', 'jetpack'));
    const pack = await within(dock()).findByTestId('sprig-jetpack');
    expect(pack.querySelectorAll('rect').length).toBeGreaterThan(20); // tanks, flames and sparks, all pixels
    expect(within(pack).getByTestId('sprig-flames').querySelectorAll('.sg-flame')).toHaveLength(4);
    expect(within(pack).getByTestId('sprig-flames').querySelectorAll('.sg-spark')).toHaveLength(8);
    await waitFor(() => expect(Number(within(dock()).getByTestId('sprig-flames').getAttribute('opacity'))).toBeGreaterThan(0.5));
    expect(within(dock()).queryByTestId('sprig-parachute')).not.toBeInTheDocument();
    const seen = await watch(homeAgain);
    expect(seen).toEqual(expect.arrayContaining(['ASCENT', 'APPROACH', 'LANDING', 'RETURNING', 'IDLE']));
    expect(seen.indexOf('ASCENT')).toBeLessThan(seen.indexOf('APPROACH'));
    await waitFor(() => expect(within(dock()).queryByTestId('sprig-jetpack')).not.toBeInTheDocument());
    const [x, y] = drawn();
    expect(Math.hypot(x, y)).toBeLessThan(4.5);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  }, 20_000);

  it('when the browser refuses pointer capture, the drag follows the pointer anyway and the parachute and jetpack still fly', async () => {
    open();
    await screen.findByTestId('sprig');
    const refuse = vi.fn(() => { throw new DOMException('No active pointer with the given id is found.', 'NotFoundError'); });
    const el = sprite();
    el.setPointerCapture = refuse;
    const errors = [];
    const onError = (ev) => errors.push(ev.error ?? ev.message);
    window.addEventListener('error', onError);
    // Up, with the moves arriving on the window: the pointer left the small sprite
    fireEvent.pointerDown(el, { clientX: 1000, clientY: 700, button: 0, pointerId: 11 });
    for (let i = 1; i <= 5; i += 1) {
      fireEvent.pointerMove(window, { clientX: 1000 - 4 * i, clientY: 700 - 18 * i, pointerId: 11 });
      await new Promise((r) => setTimeout(r, 25));
    }
    fireEvent.pointerUp(window, { clientX: 980, clientY: 610, pointerId: 11 });
    expect(refuse).toHaveBeenCalled();
    await waitFor(() => expect(dock()).toHaveAttribute('data-flight', 'parachute'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await watch(homeAgain);
    // Down by a finger, same refusal
    fireEvent.pointerDown(el, { clientX: 1000, clientY: 700, button: 0, pointerId: 12, pointerType: 'touch' });
    for (let i = 1; i <= 5; i += 1) {
      fireEvent.pointerMove(window, { clientX: 1000, clientY: 700 + 14 * i, pointerId: 12, pointerType: 'touch' });
      await new Promise((r) => setTimeout(r, 25));
    }
    fireEvent.pointerUp(window, { clientX: 1000, clientY: 770, pointerId: 12, pointerType: 'touch' });
    await waitFor(() => expect(dock()).toHaveAttribute('data-flight', 'jetpack'));
    await watch(homeAgain);
    window.removeEventListener('error', onError);
    expect(errors).toEqual([]);
    // A click still opens the chat, and nothing is left listening on the window
    fireEvent.pointerDown(el, { clientX: 1000, clientY: 700, button: 0, pointerId: 13 });
    fireEvent.pointerUp(window, { clientX: 1001, clientY: 700, pointerId: 13 });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.pointerMove(window, { clientX: 600, clientY: 300, pointerId: 13 });
    expect(dock().dataset.state).not.toBe('dragging');
  }, 30_000);

  it('if the browser takes the pointer away mid-drag, it lets go instead of hanging in the air', async () => {
    open();
    await screen.findByTestId('sprig');
    const el = sprite();
    fireEvent.pointerDown(el, { clientX: 1000, clientY: 700, button: 0, pointerId: 21 });
    for (let i = 1; i <= 5; i += 1) {
      fireEvent.pointerMove(el, { clientX: 1000, clientY: 700 - 16 * i, pointerId: 21 });
      await new Promise((r) => setTimeout(r, 25));
    }
    await waitFor(() => expect(dock().dataset.state).toBe('dragging'));
    fireEvent(el, Object.assign(new Event('lostpointercapture', { bubbles: true }), { pointerId: 21 }));
    await waitFor(() => expect(dock()).toHaveAttribute('data-flight', 'parachute'));
    await watch(homeAgain);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  }, 20_000);

  it('dragged left or right: it glides home leaning, with speed lines, and no parachute or jetpack', async () => {
    open();
    await screen.findByTestId('sprig');
    for (const [dx, dy, glide] of [[-400, -30, 'left'], [40, 6, 'right']]) {
      const glides = new Set();
      const flights = new Set();
      await drag(dx, dy);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await waitFor(() => {
        glides.add(dock().dataset.glide);
        flights.add(dock().dataset.flight);
        expect(dock().dataset.state).toBe('idle');
      }, { timeout: 9000, interval: 10 });
      expect(glides).toContain(glide);
      expect([...flights]).toEqual([undefined]);
      expect(dock().querySelector('[data-testid="sprig-parachute"], [data-testid="sprig-jetpack"]')).toBeNull();
      expect(dock().querySelector('.sg-streaks')).toBeInTheDocument();
      const [x, y] = drawn();
      expect(Math.hypot(x, y)).toBeLessThan(4.5);
    }
  }, 25_000);

  it('a click mid-flight opens the chat and brings it straight home', async () => {
    open();
    await screen.findByTestId('sprig');
    await drag(0, -400);
    await within(dock()).findByTestId('sprig-parachute');
    fireEvent.pointerDown(sprite(), { clientX: 900, clientY: 400, button: 0, pointerId: 2 });
    fireEvent.pointerUp(sprite(), { clientX: 900, clientY: 400, pointerId: 2 });
    expect(await screen.findAllByRole('dialog')).toHaveLength(1);
    await watch(homeAgain);
    await waitFor(() => expect(within(dock()).queryByTestId('sprig-parachute')).not.toBeInTheDocument());
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  }, 15_000);

  it('never flies on its own, and not at all under reduced motion', async () => {
    open();
    await screen.findByTestId('sprig');
    const seen = new Set();
    await new Promise((done) => { const t = setInterval(() => seen.add(dock().dataset.flight ?? 'none'), 20); setTimeout(() => { clearInterval(t); done(); }, 2500); });
    expect([...seen]).toEqual(['none']);
  }, 10_000);

  it('under reduced motion a drag up just glides straight home', async () => {
    window.matchMedia = (q) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} });
    open();
    await screen.findByTestId('sprig');
    await drag(0, -400);
    expect(dock().dataset.flight).toBeUndefined();
    await waitFor(() => expect(dock().dataset.state).toBe('idle'), { timeout: 3000 });
    expect(within(dock()).queryByTestId('sprig-parachute')).not.toBeInTheDocument();
    expect(drawn()).toEqual([0, 0]);
  });

  it('flies only in the corner: the My Tree character stays on its island', async () => {
    open('/tree', <MyTree />);
    await screen.findByTestId('sprig');
    const stage = await screen.findByTestId('tree-stage');
    await drag(0, -300);
    await within(dock()).findByTestId('sprig-parachute');
    expect(screen.getAllByTestId('sprig-parachute')).toHaveLength(1);
    expect(within(stage).queryByTestId('sprig-parachute')).not.toBeInTheDocument();
    expect(within(stage).queryByTestId('sprig-jetpack')).not.toBeInTheDocument();
    expect(within(stage).getByTestId('tree-buddy')).toHaveAttribute('transform', 'translate(62 268)');
    expect(stage.querySelector('[data-flight], .sg-fly')).toBeNull();
  }, 15_000);
});
