import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders, screen, waitFor, within } from './test/test-utils.jsx';
import { PERCH_ALONG, artSize, perchSpot, strollTo } from './components/sprig/perch.js';
import { MODE } from './components/sprig/flights.js';
import {
  STATE, boundsFor, createMotion, dragTo, fly, grab, pose, release, setHome, step,
} from './components/sprig/motion.js';
import { dockSize } from './components/sprig/behavior.js';
import { closeChat, resetStore } from './components/sprig/store.js';
import AppLayout from './components/AppLayout.jsx';
import MyTree from './pages/MyTree.jsx';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() }, ApiError: class extends Error {} }));
// A student who has already been shown around: the first-run tour stays out of the way
vi.mock('./auth.jsx', () => ({
  useAuth: () => ({
    user: { id: 'u1', name: 'Ada', email: 'ada@example.com', onboarding: { startedAt: null, skippedAt: '2026-12-01T00:00:00.000Z', completedAt: null, tabs: {} } },
    logout: { mutateAsync: vi.fn() },
  }),
}));

const FRAME = 1000 / 60;
const VIEWS = [{ w: 375, h: 812 }, { w: 800, h: 600 }, { w: 1024, h: 768 }, { w: 1440, h: 900 }];
/** The chat window's box as SprigChat places it: in the corner, 23rem wide, up to 34rem tall. */
function chatBox(view, { gap }) {
  const width = Math.min(368, view.w - 24);
  const height = Math.min(544, view.h - (gap + 12) - 72);
  const right = view.w - gap;
  const bottom = view.h - gap;
  return { left: right - width, right, top: bottom - height, bottom, width, height };
}
const run = (m, t, ms, opts) => { let at; for (let i = 0; i < ms / FRAME; i += 1) { t += FRAME; at = step(m, t, opts); } return { t, at }; };

describe('where it stands on the chat', () => {
  it('stands with its feet on the chat’s top edge, inside the chat’s width, near the right end by default', () => {
    for (const view of VIEWS) {
      const dock = dockSize(view.w);
      const chat = chatBox(view, dock);
      const spot = perchSpot(chat, view, dock);
      expect(spot).not.toBeNull();
      const art = artSize(dock.size);
      const boxBottom = view.h - dock.gap + spot.y;
      const feet = boxBottom - ((dock.size - art) / 2 + art / 32); // the art's last row under the feet is its shadow
      expect(Math.abs(feet - chat.top)).toBeLessThanOrEqual(1.5);
      const left = view.w - dock.gap - dock.size + spot.x;
      expect(left).toBeGreaterThanOrEqual(chat.left);
      expect(left + dock.size).toBeLessThanOrEqual(chat.right);
      expect(left + dock.size / 2).toBeGreaterThan(chat.left + chat.width * 0.6); // near the right end
      expect(view.h - dock.gap - dock.size + spot.y).toBeGreaterThanOrEqual(0); // on screen
    }
    expect(PERCH_ALONG).toBeGreaterThan(0.5);
  });

  it('walks the whole edge from end to end, and gives up when there is no room above the chat', () => {
    const view = { w: 1440, h: 900 };
    const dock = dockSize(view.w);
    const chat = chatBox(view, dock);
    const a = perchSpot(chat, view, dock, 0);
    const b = perchSpot(chat, view, dock, 1);
    expect(a.y).toBe(b.y);
    expect(b.x - a.x).toBeGreaterThan(chat.width - dock.size - 20);
    expect(perchSpot({ ...chat, top: 20 }, view, dock)).toBeNull();
    expect(perchSpot(null, view, dock)).toBeNull();
    expect(perchSpot({ left: 0, top: 0, right: 0, width: 0 }, view, dock)).toBeNull();
  });

  it('strolls somewhere clearly different along the edge each time', () => {
    let along = PERCH_ALONG;
    for (let i = 0; i < 50; i += 1) {
      const next = strollTo(along);
      expect(Math.abs(next - along)).toBeGreaterThanOrEqual(0.22);
      expect(next).toBeGreaterThanOrEqual(0.06);
      expect(next).toBeLessThanOrEqual(0.94);
      along = next;
    }
  });
});

describe('resting on the perch, in the motion model', () => {
  const view = { w: 1440, h: 900 };
  const dock = dockSize(view.w);
  const bounds = boundsFor(view, dock);
  const perch = perchSpot(chatBox(view, dock), view, dock);

  it('hops up onto the perch, stands still there with its feet on the edge, and goes back to exactly its corner', () => {
    const m = createMotion(0);
    let { t } = run(m, 0, 800, { bounds });
    setHome(m, perch, { standing: true });
    expect(m.state).toBe(STATE.RETURNING);
    ({ t } = run(m, t, 4000, { bounds }));
    expect(m.state).toBe(STATE.IDLE);
    expect(m.p).toEqual(perch);
    // standing: no bobbing up and down, so the feet stay on the edge
    for (let i = 0; i < 120; i += 1) {
      ({ t } = run(m, t, FRAME * 3, { bounds }));
      expect(pose(m).y).toBe(perch.y);
    }
    setHome(m, { x: 0, y: 0 });
    ({ t } = run(m, t, 4000, { bounds }));
    expect(m.state).toBe(STATE.IDLE);
    expect(m.p).toEqual({ x: 0, y: 0 });
    expect(m.standing).toBe(false);
  });

  it('dragged off the perch, it comes back to it: let go, by parachute or by jetpack', () => {
    for (const how of [null, MODE.PARACHUTE, MODE.JETPACK]) {
      const m = createMotion(0);
      let { t } = run(m, 0, 300, { bounds });
      setHome(m, perch, { standing: true });
      ({ t } = run(m, t, 4000, { bounds }));
      const base = grab(m);
      const to = how === MODE.JETPACK ? { x: base.x - 40, y: base.y + 120 } : { x: base.x - 200, y: base.y - 150 };
      for (let i = 1; i <= 15; i += 1) { t += FRAME; dragTo(m, { x: base.x + (to.x - base.x) * (i / 15), y: base.y + (to.y - base.y) * (i / 15) }); step(m, t, { bounds }); }
      if (!(how && fly(m, how, { size: dock.size, bounds }))) release(m);
      ({ t } = run(m, t, 9000, { bounds }));
      expect(m.state).toBe(STATE.IDLE);
      expect(m.p).toEqual(perch);
    }
  });

  it('never drifts: perched, flown, walked and sent home many times, it ends exactly in its corner', () => {
    const m = createMotion(0);
    let t = 0;
    for (let round = 0; round < 4; round += 1) {
      setHome(m, perchSpot(chatBox(view, dock), view, dock, round / 4), { standing: true });
      ({ t } = run(m, t, 3000, { bounds }));
      const base = grab(m);
      for (let i = 1; i <= 10; i += 1) { t += FRAME; dragTo(m, { x: base.x, y: base.y - 20 * i }); step(m, t, { bounds }); }
      fly(m, MODE.PARACHUTE, { size: dock.size, bounds });
      ({ t } = run(m, t, 8000, { bounds }));
      setHome(m, { x: 0, y: 0 });
      ({ t } = run(m, t, 3000, { bounds }));
    }
    expect(m.p).toEqual({ x: 0, y: 0 });
    expect(m.state).toBe(STATE.IDLE);
  });

  it('under reduced motion it moves straight there and back, without floating', () => {
    const m = createMotion(0);
    let { t } = run(m, 0, 100, { bounds, reduced: true });
    setHome(m, perch, { standing: true, reduced: true });
    ({ t } = run(m, t, 600, { bounds, reduced: true }));
    expect(m.p).toEqual(perch);
    setHome(m, { x: 0, y: 0 }, { reduced: true });
    run(m, t, 600, { bounds, reduced: true });
    expect(m.p).toEqual({ x: 0, y: 0 });
  });
});

describe('standing on the chat in the app', () => {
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
  const view = { w: window.innerWidth, h: window.innerHeight };
  const dock = dockSize(view.w);
  const chat = chatBox(view, dock);
  const perch = perchSpot(chat, view, dock);
  let speedUp;
  let boxes;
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
    // jsdom lays nothing out: the chat window gets the box it has in a browser
    const real = HTMLElement.prototype.getBoundingClientRect;
    boxes = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function box() {
      if (this.dataset?.testid === 'sprig-chat') return { ...chat, x: chat.left, y: chat.top, toJSON() {} };
      return real.call(this);
    });
    const clock = performance.now.bind(performance);
    const t0 = clock();
    speedUp = vi.spyOn(performance, 'now').mockImplementation(() => t0 + (clock() - t0) * 5);
  });
  afterEach(() => {
    speedUp.mockRestore();
    boxes.mockRestore();
    closeChat();
    delete window.matchMedia;
  });

  const open = (path = '/', page = <p>Page</p>) => renderWithProviders(
    <Routes><Route element={<AppLayout dueCount={0} />}><Route path="*" element={page} /></Route></Routes>,
    { initialEntries: [path] },
  );
  const dockEl = () => screen.getByTestId('sprig');
  const sprite = () => dockEl().querySelector('.sg-sprite');
  const drawn = () => dockEl().querySelector('.sg-mover').style.transform.match(/translate3d\(([-\d.]+)px, ([-\d.]+)px/).slice(1).map(Number);
  const click = () => {
    fireEvent.pointerDown(sprite(), { clientX: 1000, clientY: 700, button: 0, pointerId: 1 });
    fireEvent.pointerUp(sprite(), { clientX: 1001, clientY: 700, pointerId: 1 });
  };
  const near = (spot, tolerance = 1.5) => { const [x, y] = drawn(); return Math.hypot(x - spot.x, y - spot.y) < tolerance; };
  const restingAt = (spot) => () => expect(dockEl().dataset.state === 'idle' && near(spot)).toBe(true);

  it('a click opens the chat, it hops up onto the chat’s top edge and stands there; a click again sends it home', async () => {
    open();
    await screen.findByTestId('sprig');
    expect(dockEl().dataset.perch).toBeUndefined();
    click();
    await screen.findByRole('dialog');
    // The chat now sits down in the corner, with the companion standing on top of it
    expect(screen.getByTestId('sprig-chat').style.bottom).toBe(`${dock.gap}px`);
    await waitFor(() => expect(dockEl()).toHaveAttribute('data-perch', 'chat'));
    await waitFor(restingAt(perch), { timeout: 6000, interval: 20 });
    // Its corner itself never moved
    expect(dockEl().style.right).toBe(`${dock.gap}px`);
    expect(dockEl().style.bottom).toBe(`${dock.gap}px`);
    // It still opens and closes the chat from up there
    click();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(dockEl().dataset.perch).toBeUndefined());
    await waitFor(restingAt({ x: 0, y: 0 }), { timeout: 6000, interval: 20 });
    expect(api.patch).not.toHaveBeenCalled();
  }, 20_000);

  it('dragged up off the chat and let go, the parachute brings it back down onto the chat’s edge', async () => {
    open();
    await screen.findByTestId('sprig');
    click();
    await screen.findByRole('dialog');
    await waitFor(restingAt(perch), { timeout: 6000, interval: 20 });
    fireEvent.pointerDown(sprite(), { clientX: 900, clientY: 250, button: 0, pointerId: 3 });
    for (let i = 1; i <= 5; i += 1) {
      fireEvent.pointerMove(sprite(), { clientX: 900 - 20 * i, clientY: 250 - 30 * i, pointerId: 3 });
      await new Promise((r) => setTimeout(r, 25));
    }
    fireEvent.pointerUp(sprite(), { clientX: 800, clientY: 100, pointerId: 3 });
    expect(screen.getByRole('dialog')).toBeInTheDocument(); // a drag leaves the chat alone
    await waitFor(() => expect(dockEl()).toHaveAttribute('data-flight', 'parachute'));
    await waitFor(() => expect(dockEl().dataset.flightPhase).toBeUndefined(), { timeout: 9000, interval: 20 });
    await waitFor(restingAt(perch), { timeout: 6000, interval: 20 });
    expect(dockEl()).toHaveAttribute('data-perch', 'chat');
  }, 25_000);

  it('under reduced motion it still stands on the chat, moved straight there', async () => {
    window.matchMedia = (q) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} });
    open();
    await screen.findByTestId('sprig');
    click();
    await screen.findByRole('dialog');
    await waitFor(() => expect(drawn()).toEqual([perch.x, perch.y]), { timeout: 3000 });
  });

  it('only the corner companion perches: the My Tree character stays on its island', async () => {
    open('/tree', <MyTree />);
    await screen.findByTestId('sprig');
    const stage = await screen.findByTestId('tree-stage');
    click();
    await screen.findByRole('dialog');
    await waitFor(() => expect(dockEl()).toHaveAttribute('data-perch', 'chat'));
    expect(within(stage).getByTestId('tree-buddy')).toHaveAttribute('transform', 'translate(62 268)');
    expect(stage.querySelector('[data-perch]')).toBeNull();
  }, 15_000);
});
