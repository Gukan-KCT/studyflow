import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithProviders, screen, waitFor, within } from './test/test-utils.jsx';
import { CANOPY_RISE, FLAME_DROP, PHASE, curve, flightAt, planFlight } from './components/sprig/flights.js';
import {
  STATE, boundsFor, createMotion, dragTo, flightPhase, fly, grab, land, pose, release, replan, step,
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
const DESK = { w: 1440, h: 900 };
const VIEWS = [{ w: 375, h: 812 }, { w: 390, h: 640 }, { w: 768, h: 1024 }, DESK, { w: 1920, h: 1080 }];
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const CORNER = { x: 0, y: 0 };
const SEQUENCE = [PHASE.JETPACK, PHASE.FLYING, PHASE.PARACHUTE, PHASE.DESCENDING, PHASE.RETURNING, STATE.IDLE];
const order = (list) => list.filter((p, i) => list[i - 1] !== p);

/** Places on screen as offsets from the corner, like a drag leaves them. */
function spots(view) {
  const dock = dockSize(view.w);
  const at = (fx, fy) => clampOffset({
    x: -(view.w - dock.size - dock.gap) + fx * (view.w - dock.size),
    y: -(view.h - dock.size - dock.gap) + fy * (view.h - dock.size),
  }, view, dock);
  return {
    centre: at(0.5, 0.5), 'top left': at(0, 0), 'top right': at(1, 0), 'bottom left': at(0, 1), 'bottom right': at(1, 1),
    'left edge': at(0, 0.5), 'top edge': at(0.5, 0), 'somewhere in between': at(0.31, 0.77),
  };
}

/** Drag Sprig in the motion model to `to`, let go there and run the whole flight. Every drawn frame. */
function putDown(to, { view = DESK, m = createMotion(9000), reduced = false, frame = FRAME, quick = false } = {}) {
  const dock = dockSize(view.w);
  const bounds = boundsFor(view, dock);
  let t = m.now;
  const base = grab(m, reduced);
  const n = quick ? 4 : 18;
  for (let i = 1; i <= n; i += 1) {
    t += FRAME;
    dragTo(m, i === n ? to : { x: base.x + (to.x - base.x) * (i / n), y: base.y + (to.y - base.y) * (i / n) });
    step(m, t, { bounds, reduced });
  }
  if (!quick) for (let i = 0; i < 10; i += 1) { t += FRAME; step(m, t, { bounds, reduced }); }
  const before = pose(m, reduced);
  const flew = fly(m, { size: dock.size, bounds }, reduced);
  if (!flew) release(m, reduced);
  const frames = [];
  do {
    t += frame;
    frames.push({ ...step(m, t, { bounds, reduced }), t });
  } while (m.state !== STATE.IDLE && frames.length < 4000);
  return { m, frames, before, flew, dock, bounds, view };
}

describe('the flight, frame by frame', () => {
  for (const view of VIEWS) {
    it(`in a ${view.w} × ${view.h} window: let go anywhere, it sets off from there, covers the whole screen and ends at exactly its corner`, () => {
      for (const [where, to] of Object.entries(spots(view))) {
        const { m, frames, flew, dock } = putDown(to, { view });
        expect(flew, where).toBe(true);
        expect(dist(frames[0], to), where).toBeLessThan(6);
        expect(order(frames.map((f) => f.state)), where).toEqual(SEQUENCE);
        // exactly the bottom-right corner, to the last digit, wherever it was dragged
        expect(m.p, where).toEqual(CORNER);
        expect(m.home, where).toEqual(CORNER);
        expect(m.v).toEqual({ x: 0, y: 0 });
        // and it glides into it: no jump on the way, none at the end
        const steps = frames.slice(1).map((f, i) => dist(f, frames[i]));
        expect(Math.max(...steps), where).toBeLessThan(45);
        expect(steps.at(-1), where).toBeLessThan(1);
        // Far left and far right, high and low; never off screen, canopy and flames included
        const left = frames.map((f) => view.w - dock.gap - dock.size + f.x);
        const top = frames.map((f) => view.h - dock.gap - dock.size + f.y);
        expect(Math.min(...left), where).toBeLessThan(12);
        expect(Math.max(...left), where).toBeGreaterThan(view.w - dock.size - 12);
        expect(Math.min(...top), where).toBeLessThan(dock.size * 0.6);
        expect(Math.max(...top), where).toBeGreaterThan(view.h * 0.55);
        expect(Math.min(...left), where).toBeGreaterThanOrEqual(0);
        expect(Math.max(...left) + dock.size, where).toBeLessThanOrEqual(view.w);
        const canopy = frames.map((f, i) => top[i] - dock.size * CANOPY_RISE * f.canopy);
        expect(Math.min(...canopy), where).toBeGreaterThanOrEqual(-0.5);
        const flames = frames.map((f, i) => top[i] + dock.size + (f.thrust > 0 ? dock.size * FLAME_DROP * (0.35 + 0.65 * f.thrust) : 0));
        expect(Math.max(...flames), where).toBeLessThanOrEqual(view.h + 0.5);
      }
    });
  }

  it('flies home on the jetpack, from well away, and only once the parachute is all done', () => {
    for (const view of VIEWS) {
      for (const [where, to] of Object.entries(spots(view))) {
        const { frames, dock } = putDown(to, { view });
        const down = frames.filter((f) => f.state === PHASE.DESCENDING);
        const back = frames.filter((f) => f.state === PHASE.RETURNING);
        // All the way down first: low on the screen, the canopy folded away, no flames yet, standing still
        expect(view.h - dock.gap + down.at(-1).y, where).toBeGreaterThan(view.h * 0.6);
        expect(down.at(-1).canopy, where).toBeLessThan(0.02);
        expect(dist(down.at(-1), down.at(-2)), where).toBeLessThan(0.5);
        expect(down.every((f) => f.thrust === 0), where).toBe(true);
        expect(back.every((f) => f.canopy === 0), where).toBe(true);
        // Then a real flight to the corner, not a short slide
        expect(dist(back[0], CORNER), where).toBeGreaterThan(view.w * 0.3);
        const moving = back.slice(1).map((f, i) => ({ ...f, v: dist(f, back[i]) / (FRAME / 1000) })).filter((f) => f.v > 30 && dist(f, back[0]) > 4); // under way, not the engine's rattle as it starts
        expect(moving.every((f) => f.thrust > 0.5), where).toBe(true); // flames the whole way
        const speeds = moving.map((f) => f.v);
        const fastest = speeds.indexOf(Math.max(...speeds));
        expect(speeds[0], where).toBeLessThan(speeds[fastest] * 0.3); // speeds up, and brakes
        expect(speeds.at(-1), where).toBeLessThan(speeds[fastest] * 0.3);
        expect(back.every((f, i) => i === 0 || f.x >= back[i - 1].x - 1.3), where).toBe(true); // always towards the corner
        expect(Math.min(...back.map((f) => f.y)), where).toBeLessThan(back[0].y - 20); // up first, then down onto it
        expect(Math.max(...back.map((f) => f.r)), where).toBeGreaterThan(2); // leaning into the way it goes
        // There, the flames go out before it rests
        expect(back.at(-1).thrust, where).toBeLessThan(0.02);
        expect(dist(back.at(-1), CORNER), where).toBeLessThan(0.01);
      }
    }
  });

  it('flames on while it launches and flies, out under the parachute; the canopy opens near the top', () => {
    for (const to of Object.values(spots(DESK))) {
      const { frames, view, dock } = putDown(to);
      const during = (p) => frames.filter((f) => f.state === p);
      expect(during(PHASE.FLYING).every((f) => f.thrust > 0.6 && f.canopy === 0)).toBe(true);
      expect(Math.max(...during(PHASE.JETPACK).map((f) => f.thrust))).toBeGreaterThan(0.9);
      const open = during(PHASE.PARACHUTE);
      expect(view.h - dock.gap - dock.size + open[0].y).toBeLessThan(view.h * 0.1); // in the top part of the screen
      expect(open[0].canopy).toBeLessThan(0.1);
      expect(open.at(-1).canopy).toBeGreaterThan(0.95);
      expect(open.at(-1).thrust).toBe(0);
      expect(open.every((f, i) => i === 0 || (f.canopy >= open[i - 1].canopy && f.thrust <= open[i - 1].thrust))).toBe(true);
      expect(during(PHASE.DESCENDING).filter((f) => f.canopy === 1).length * FRAME).toBeGreaterThan(2500);
    }
  });

  it('speeds up off the ground, then floats down slowly, drifting and swinging both ways', () => {
    const { frames } = putDown(spots(DESK).centre);
    const speed = (list) => list.slice(1).map((f, i) => dist(f, list[i]) / (FRAME / 1000));
    const launch = speed(frames.filter((f) => f.state === PHASE.JETPACK));
    expect(launch.at(-1)).toBeGreaterThan(launch.at(-15) * 1.5);
    const down = frames.filter((f) => f.state === PHASE.DESCENDING);
    expect(down.every((f, i) => i === 0 || f.y >= down[i - 1].y - 0.01)).toBe(true);
    expect(Math.max(...speed(down))).toBeLessThan(Math.max(...speed(frames.filter((f) => f.state === PHASE.FLYING))) * 0.6);
    expect(Math.min(...down.map((f) => f.r))).toBeLessThan(-4);
    expect(Math.max(...down.map((f) => f.r))).toBeGreaterThan(4);
    expect(Math.min(...down.map((f) => f.sway))).toBeLessThan(-2);
    expect(Math.max(...down.map((f) => f.sway))).toBeGreaterThan(2);
  });

  it('never turns, squashes or opens with a jolt', () => {
    for (const to of Object.values(spots(DESK))) {
      const { frames } = putDown(to);
      const most = (key) => Math.max(...frames.slice(1).map((f, i) => Math.abs(f[key] - frames[i][key])));
      expect(most('r')).toBeLessThan(2.5);
      expect(most('sx')).toBeLessThan(0.06);
      expect(most('sy')).toBeLessThan(0.06);
      expect(most('canopy')).toBeLessThan(0.1);
      expect(most('thrust')).toBeLessThan(0.12);
    }
  });

  it('thrown with a flick, it carries on from where it is drawn and still ends exactly in its corner', () => {
    const to = { x: -700, y: -420 };
    const { m, frames, before } = putDown(to, { quick: true });
    expect(dist(before, to)).toBeGreaterThan(20); // the spring had not caught up with the hand yet
    expect(dist(frames[0], before)).toBeLessThan(35);
    expect(m.p).toEqual(CORNER);
  });

  it('never drifts: flight after flight from everywhere, each ends exactly in the corner', () => {
    const m = createMotion(0);
    for (let round = 0; round < 3; round += 1) {
      for (const to of [...Object.values(spots(DESK)), { x: -613.4, y: -287.9 }]) {
        putDown(to, { m });
        expect(m.p).toEqual(CORNER);
        expect(m.home).toEqual(CORNER);
      }
    }
    // drawn exactly like a Sprig that never moved, once its float is back
    const bounds = boundsFor(DESK, dockSize(DESK.w));
    for (let i = 0; i < 200; i += 1) step(m, m.now + FRAME, { bounds });
    const fresh = createMotion(0);
    fresh.now = m.now;
    expect(pose(m)).toEqual(pose(fresh));
  });

  it('a slow or stuttering device gets the same flight and the same ending', () => {
    const to = { x: -900, y: -600 };
    for (const frame of [1000 / 30, 1000 / 12, 400]) {
      const { m, frames } = putDown(to, { frame });
      expect(order(frames.map((f) => f.state))).toEqual(SEQUENCE);
      expect(m.p).toEqual(CORNER);
    }
  });

  it('cannot take off from rest or while it flies, only from a drag', () => {
    const bounds = boundsFor(DESK, dockSize(DESK.w));
    const m = createMotion(0);
    expect(fly(m, { size: 72, bounds })).toBe(false);
    grab(m);
    dragTo(m, { x: -300, y: -300 });
    expect(fly(m, { size: 72, bounds })).toBe(true);
    const plan = m.flight;
    expect(fly(m, { size: 72, bounds })).toBe(false); // no second flight on top of the first
    expect(m.flight).toBe(plan);
  });

  it('cut short (the chat opened), it glides home without snapping', () => {
    const dock = dockSize(DESK.w);
    const bounds = boundsFor(DESK, dock);
    const m = createMotion(0);
    grab(m);
    dragTo(m, { x: -900, y: -500 });
    fly(m, { size: dock.size, bounds });
    let t = 0;
    let prev;
    for (let i = 0; i < 240; i += 1) { t += FRAME; prev = step(m, t, { bounds }); }
    expect(land(m)).toBe(true);
    expect(flightPhase(m)).toBe(PHASE.RETURNING);
    for (let i = 0; i < 400 && m.state !== STATE.IDLE; i += 1) {
      t += FRAME;
      const f = step(m, t, { bounds });
      expect(dist(f, prev)).toBeLessThan(35);
      prev = f;
    }
    expect(m.p).toEqual(CORNER);
    expect(step(m, t + FRAME, { bounds })).toMatchObject({ canopy: 0, thrust: 0 });
  });

  it('under reduced motion it goes straight back to its corner: no flight', () => {
    const { m, flew, frames } = putDown({ x: -500, y: -300 }, { reduced: true });
    expect(flew).toBe(false);
    expect(m.p).toEqual(CORNER);
    expect(frames.every((f) => f.flight === PHASE.IDLE && f.canopy === 0 && f.thrust === 0 && f.r === 0)).toBe(true);
  });

  it('its path never overshoots a point it passes', () => {
    const c = curve([[0, 0], [100, 50], [200, 10], [400, 10], [500, 90]]);
    const values = Array.from({ length: 601 }, (_, i) => c(i - 50));
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThanOrEqual(90);
    expect([c(0), c(100), c(200), c(500)]).toEqual([0, 50, 10, 90]);
    const plan = planFlight({ x: -10, y: -20 }, { size: 72, bounds: { minX: -1000, maxX: 20, minY: -800, maxY: 20 } });
    expect(flightAt(plan, 1e6)).toMatchObject({ done: true, x: 0, y: 0 });
  });

  it('a window resized mid-flight: it carries on from the same place on screen and lands in the new corner', () => {
    for (const next of [{ w: 1600, h: 1000 }, { w: 1100, h: 700 }]) {
      for (const at of [100, 350, 700]) {
        const dock = dockSize(DESK.w);
        const bounds = boundsFor(DESK, dock);
        const m = createMotion(0);
        grab(m);
        dragTo(m, spots(DESK).centre);
        fly(m, { size: dock.size, bounds });
        let t = 0;
        let prev;
        for (let i = 0; i < at; i += 1) { t += FRAME; prev = step(m, t, { bounds }); }
        const nextBounds = boundsFor(next, dock);
        const shift = { x: next.w - DESK.w, y: next.h - DESK.h };
        expect(replan(m, { size: dock.size, bounds: nextBounds, shift })).toBe(true);
        t += FRAME;
        const first = step(m, t, { bounds: nextBounds });
        // the same place on screen, measured from the moved corner (and never outside the new window)
        const same = {
          x: Math.min(nextBounds.maxX, Math.max(nextBounds.minX, prev.x - shift.x)),
          y: Math.min(nextBounds.maxY, Math.max(nextBounds.minY, prev.y - shift.y)),
        };
        expect(dist(first, same)).toBeLessThan(35);
        for (let i = 0; i < 1500 && m.state !== STATE.IDLE; i += 1) { t += FRAME; step(m, t, { bounds: nextBounds }); }
        expect(m.p).toEqual(CORNER);
      }
    }
    expect(replan(createMotion(0), { size: 72, bounds: {}, shift: CORNER })).toBe(false); // at rest there is nothing to do
  });
});

describe('the drawings', () => {
  it('reach no further than the room the flight leaves for them', () => {
    const { container: c } = render(<svg><Parachute /><Jetpack /></svg>);
    const ys = (sel) => [...c.querySelectorAll(sel)].map((r) => [Number(r.getAttribute('y')), Number(r.getAttribute('height'))]);
    const canopyTop = Math.min(...ys('[data-testid="sprig-parachute"] rect').map(([y]) => y));
    // grid rows above the character's box (row 0), plus room for the sway and the tilt
    expect(-canopyTop / 32 + 0.1).toBeLessThanOrEqual(CANOPY_RISE);
    const flames = Math.max(...ys('[data-testid="sprig-flames"] .sg-flame rect').map(([y, h]) => NOZZLE_Y + y + h));
    const sparks = NOZZLE_Y + 2 + 0.7 + 4; // a spark drifts 4 rows down from row 2
    const smoke = NOZZLE_Y + 4.5 + 1.6 + 6 + 0.6; // a puff drifts 6 rows and grows a little
    const glow = Math.max(...[...c.querySelectorAll('.sg-jet-glow')].map((e) => Number(e.getAttribute('cy')) + Number(e.getAttribute('ry'))));
    expect((Math.max(flames, sparks, smoke, glow) - 32) / 32).toBeLessThanOrEqual(FLAME_DROP);
    // the strings go to the hands, which are raised while it hangs
    expect(c.querySelectorAll('[data-testid="sprig-parachute"] line')).toHaveLength(4);
    expect(HARNESS.left.y).toBeLessThan(18);
  });

  it('are used by the corner companion and nothing else, and only letting go of a drag starts a flight', () => {
    const root = resolve(process.cwd(), 'src');
    const files = readdirSync(root, { recursive: true })
      .filter((f) => /\.(jsx?|tsx?)$/.test(f) && !/\.test\./.test(f))
      .map((f) => f.replace(/\\/g, '/'));
    const users = (pattern) => files.filter((f) => pattern.test(readFileSync(resolve(root, f), 'utf8')));
    expect(users(/from '\.\/(Parachute|Jetpack)\.jsx'|from '.*sprig\/(Parachute|Jetpack)\.jsx'/)).toEqual(['components/sprig/Sprig.jsx']);
    expect(users(/(?<!function )\bfly\(/)).toEqual(['components/sprig/Sprig.jsx']);
    // No timer anywhere sends it flying
    const sprig = readFileSync(resolve(root, 'components/sprig/Sprig.jsx'), 'utf8');
    expect([...sprig.matchAll(/\bfly\(/g)]).toHaveLength(1);
    expect(sprig.slice(sprig.indexOf('const letGo ='), sprig.indexOf('const onPointerUp'))).toMatch(/\bfly\(/);
  });
});

describe('in the app', () => {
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
    // The motion clock runs five times faster, so a whole flight takes two or three seconds here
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
  const drawn = () => {
    const [x, y] = dock().querySelector('.sg-mover').style.transform.match(/translate3d\(([-\d.]+)px, ([-\d.]+)px/).slice(1).map(Number);
    return { x, y };
  };
  const view = () => ({ w: window.innerWidth, h: window.innerHeight });
  const size = () => dockSize(window.innerWidth);
  const atCorner = () => dist(drawn(), CORNER) < FLOAT;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const GEAR = '[data-testid="sprig-parachute"], [data-testid="sprig-jetpack"]';
  const FLOAT = 4.6; // px it floats around its corner while it rests

  /** Press on it and move by (dx, dy) over a few frames, then let go (unless `up` is false). */
  async function drag(dx, dy, { pointerId = 1, pointerType = 'mouse', on = null, up = true } = {}) {
    const el = on ?? sprite();
    fireEvent.pointerDown(sprite(), { clientX: 1000, clientY: 700, button: 0, pointerId, pointerType });
    for (let i = 1; i <= 5; i += 1) {
      fireEvent.pointerMove(el, { clientX: 1000 + (dx * i) / 5, clientY: 700 + (dy * i) / 5, pointerId, pointerType });
      await wait(16);
    }
    if (up) fireEvent.pointerUp(el, { clientX: 1000 + dx, clientY: 700 + dy, pointerId, pointerType });
  }
  const click = (pointerId) => {
    fireEvent.pointerDown(sprite(), { clientX: 500, clientY: 400, button: 0, pointerId });
    fireEvent.pointerUp(sprite(), { clientX: 501, clientY: 401, pointerId });
  };
  /** Every state the dock shows until it rests again, and every place it was drawn. */
  async function untilHome() {
    const seen = [];
    const places = [];
    await waitFor(() => {
      const s = dock().dataset.state;
      if (seen.at(-1) !== s) seen.push(s);
      places.push(drawn());
      expect(s).toBe('idle');
    }, { timeout: 12_000, interval: 8 });
    return { seen, places };
  }

  it('let go anywhere, it flies the whole screen and home to the bottom-right corner, then can be dragged again', async () => {
    open();
    await screen.findByTestId('sprig');
    const { right, bottom } = dock().style;
    for (const [dx, dy] of [[-420, -300], [-2000, -2000]]) { // the middle, then the top left
      await drag(dx, dy);
      expect(dock()).toHaveAttribute('data-state', 'jetpack');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); // a drag never opens the chat
      const { seen, places } = await untilHome();
      expect(seen).toEqual(['jetpack', 'flying', 'parachute', 'descending', 'returning', 'idle']);
      const left = places.map((p) => view().w - size().gap - size().size + p.x);
      expect(Math.min(...left)).toBeLessThan(view().w * 0.1);
      expect(Math.max(...left) + size().size).toBeGreaterThan(view().w * 0.9);
      expect(atCorner()).toBe(true);
    }
    expect(dock().style.right).toBe(right); // its corner itself never moves, so nothing on the page does
    expect(dock().style.bottom).toBe(bottom);
    expect(api.patch).not.toHaveBeenCalled();
    expect(Object.keys(localStorage).filter((k) => /spot|position/i.test(k))).toEqual([]); // where it was dragged is not kept
  }, 30_000);

  it('wears the jetpack with fire, glow and smoke, hangs from the parachute, and fires up again for the way home', async () => {
    open();
    await screen.findByTestId('sprig');
    await drag(-30, -200, { pointerId: 7, pointerType: 'touch' });
    const pack = await within(dock()).findByTestId('sprig-jetpack');
    expect(pack.closest('.sg-squash')).not.toBeNull(); // drawn on the character itself, so they move together
    for (const [part, n] of [['.sg-flame', 4], ['.sg-spark', 8], ['.sg-puff', 6], ['.sg-jet-glow', 2]]) expect(pack.querySelectorAll(part)).toHaveLength(n);
    await waitFor(() => expect(Number(within(dock()).getByTestId('sprig-flames').getAttribute('opacity'))).toBe(1));
    expect(dock()).toHaveClass('sg-fly');
    expect(within(dock()).queryByTestId('sprig-parachute')).not.toBeInTheDocument();
    await waitFor(() => expect(dock()).toHaveAttribute('data-state', 'descending'), { timeout: 8000, interval: 10 });
    expect(Number(within(dock()).getByTestId('sprig-flames').getAttribute('opacity'))).toBe(0);
    expect(within(dock()).getByTestId('sprig-parachute')).toBeInTheDocument();
    expect(dock().querySelector('.sg-body')).toHaveClass('sg-a-hang'); // hanging on with both hands
    await waitFor(() => expect(dock()).toHaveAttribute('data-state', 'returning'), { timeout: 8000, interval: 10 });
    await waitFor(() => expect(Number(within(dock()).getByTestId('sprig-flames').getAttribute('opacity'))).toBe(1));
    expect(within(dock()).queryByTestId('sprig-parachute')).not.toBeInTheDocument();
    expect(dist(drawn(), CORNER)).toBeGreaterThan(200); // on the way, not there yet
    await untilHome();
    await waitFor(() => expect(dock().querySelector(GEAR)).toBeNull());
    expect(dock().querySelector('.sg-body')).not.toHaveClass('sg-a-hang');
    await waitFor(() => expect(dock().querySelector('.sg-squash').style.transform).toBe(''));
  }, 25_000);

  it('cannot be dragged while it flies, and no second flight starts; once home it can be', async () => {
    open();
    await screen.findByTestId('sprig');
    await drag(-300, -200);
    await waitFor(() => expect(dock()).toHaveAttribute('data-state', 'flying'));
    await drag(-200, 100, { pointerId: 2 });
    expect(dock()).not.toHaveClass('sg-drag');
    expect(dock()).toHaveClass('sg-fly');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); // a blocked drag is not a click either
    const { seen } = await untilHome();
    expect(seen.filter((s) => s === 'jetpack' || s === 'dragging')).toEqual([]);
    expect(atCorner()).toBe(true);
    await drag(-60, -40, { pointerId: 3, up: false });
    expect(dock()).toHaveClass('sg-drag');
    fireEvent.pointerUp(sprite(), { clientX: 940, clientY: 660, pointerId: 3 });
  }, 25_000);

  it('does not set off while it is still held', async () => {
    open();
    await screen.findByTestId('sprig');
    await drag(-300, -200, { up: false });
    await wait(400); // two seconds of its clock
    expect(dock()).toHaveAttribute('data-state', 'dragging');
    expect(dock().dataset.flight).toBeUndefined();
    fireEvent.pointerUp(sprite(), { clientX: 700, clientY: 500, pointerId: 1 });
    expect(dock()).toHaveAttribute('data-state', 'jetpack');
  });

  it('back in its corner after a flight, a click opens the chat and it returns to the corner when the chat closes', async () => {
    open();
    await screen.findByTestId('sprig');
    await drag(-500, -300);
    await untilHome();
    click(3);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(dock().dataset.flight).toBeUndefined();
    await untilHome(); // standing on the chat
    click(4);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => { expect(dock().dataset.state).toBe('idle'); expect(atCorner()).toBe(true); }, { timeout: 5000 });
  }, 25_000);

  it('a click mid-flight still opens the chat, and ends the flight', async () => {
    open();
    await screen.findByTestId('sprig');
    await drag(-200, -300);
    await waitFor(() => expect(dock()).toHaveAttribute('data-state', 'flying'));
    click(2);
    expect(await screen.findAllByRole('dialog')).toHaveLength(1);
    await untilHome();
    await waitFor(() => expect(dock().querySelector(GEAR)).toBeNull());
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  }, 20_000);

  it('a window resized mid-flight does not break it off, and leaving mid-flight leaves it in its corner next time', async () => {
    const first = open();
    await screen.findByTestId('sprig');
    const before = view();
    try {
      await drag(-450, -350);
      await waitFor(() => expect(dock()).toHaveAttribute('data-state', 'flying'));
      window.innerWidth = 1600;
      window.innerHeight = 1000;
      fireEvent(window, new Event('resize'));
      const { seen } = await untilHome();
      expect(seen).toEqual(['flying', 'parachute', 'descending', 'returning', 'idle']);
      expect(atCorner()).toBe(true);
      await drag(-450, -350, { pointerId: 2 });
      first.unmount();
    } finally {
      window.innerWidth = before.w;
      window.innerHeight = before.h;
    }
    open();
    await screen.findByTestId('sprig');
    expect(dock().dataset.state).toBe('idle');
    await waitFor(() => expect(atCorner()).toBe(true));
  }, 20_000);

  it('works when the browser refuses pointer capture: the drag follows the pointer on the window', async () => {
    open();
    await screen.findByTestId('sprig');
    const refuse = vi.fn(() => { throw new DOMException('No active pointer with the given id is found.', 'NotFoundError'); });
    sprite().setPointerCapture = refuse;
    const errors = [];
    const onError = (ev) => errors.push(ev.error ?? ev.message);
    window.addEventListener('error', onError);
    await drag(-200, -180, { pointerId: 11, on: window });
    expect(refuse).toHaveBeenCalled();
    expect(dock()).toHaveAttribute('data-state', 'jetpack');
    await untilHome();
    expect(atCorner()).toBe(true);
    // A click still opens the chat, and nothing is left listening on the window
    fireEvent.pointerDown(sprite(), { clientX: 1000, clientY: 700, button: 0, pointerId: 13 });
    fireEvent.pointerUp(window, { clientX: 1001, clientY: 700, pointerId: 13 });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.pointerMove(window, { clientX: 600, clientY: 300, pointerId: 13 });
    expect(dock().dataset.state).not.toBe('dragging');
    window.removeEventListener('error', onError);
    expect(errors).toEqual([]);
  }, 20_000);

  it('if the browser takes the pointer away mid-drag, it sets off instead of hanging in the air', async () => {
    open();
    await screen.findByTestId('sprig');
    await drag(-100, -150, { pointerId: 21, up: false });
    fireEvent(sprite(), Object.assign(new Event('lostpointercapture', { bubbles: true }), { pointerId: 21 }));
    expect(dock()).toHaveAttribute('data-state', 'jetpack');
  });

  it('never flies on its own', async () => {
    open();
    await screen.findByTestId('sprig');
    const seen = new Set();
    const t0 = Date.now();
    while (Date.now() - t0 < 2000) { seen.add(dock().dataset.flight ?? 'none'); await wait(20); }
    expect([...seen]).toEqual(['none']);
  }, 10_000);

  it('under reduced motion it goes straight back to its corner, without flying', async () => {
    window.matchMedia = (q) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} });
    open();
    await screen.findByTestId('sprig');
    await drag(-300, -250);
    expect(dock().dataset.flight).toBeUndefined();
    await waitFor(() => expect(dock().dataset.state).toBe('idle'), { timeout: 3000 });
    await waitFor(() => expect(drawn()).toEqual(CORNER));
    expect(dock().querySelector(GEAR)).toBeNull();
  });

  it('only this companion flies: the My Tree character stays on its island', async () => {
    open('/tree', <MyTree />);
    await screen.findByTestId('sprig');
    const stage = await screen.findByTestId('tree-stage');
    await drag(0, -300);
    await waitFor(() => expect(dock()).toHaveAttribute('data-state', 'descending'), { timeout: 8000, interval: 10 });
    expect(screen.getAllByTestId('sprig-jetpack')).toHaveLength(1);
    expect(screen.getAllByTestId('sprig-parachute')).toHaveLength(1);
    expect(stage.querySelector(GEAR)).toBeNull();
    expect(within(stage).getByTestId('tree-buddy')).toHaveAttribute('transform', 'translate(62 268)');
    expect(stage.querySelector('[data-flight], .sg-fly')).toBeNull();
  }, 15_000);
});
