import { act, fireEvent } from '@testing-library/react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, waitFor } from './test/test-utils.jsx';
import {
  ACTION_MS, NAP_AFTER, PLAY, REACTIONS, clampTo, edgeSpot, finishedTasks, guidesFor, isHome, isStudyPage, moodFor, nextMove, pauseFor, pickOther, reactionsFor,
} from './components/sprig/behavior.js';
import { createDirector } from './components/sprig/director.js';
import { getLive, setRoams, tellSprig } from './components/sprig/store.js';
import { submitAttempt } from './components/QuizAttemptResult.jsx';
import AppLayout from './components/AppLayout.jsx';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }, ApiError: class extends Error {} }));
vi.mock('./auth.jsx', () => ({ useAuth: () => ({ user: { name: 'Ada', email: 'ada@example.com' }, logout: { mutateAsync: vi.fn() } }) }));

const task = (id, over) => ({ id, title: `Task ${id}`, status: 'PENDING', priority: 'MEDIUM', mode: 'MANUAL', dueAt: null, ...over });

describe('Sprig’s rules', () => {
  it('turns real news into reactions, one of each kind', () => {
    const news = [{ id: 'stage-plant', title: 'Plant!' }, { id: 'level-3', title: 'Level 3' }, { id: 'ach-first', title: 'Achievement: First' }, { id: 'ach-two', title: 'Two' }, { id: 'growth-30', title: '+30 growth XP' }];
    expect(reactionsFor(news).map((r) => r.kind)).toEqual(['evolve', 'achievement', 'xp']);
    expect(reactionsFor([], 'Leaf sprite')).toEqual([{ kind: 'evolve', text: 'I grew into a leaf sprite!' }]);
    expect(reactionsFor([])).toEqual([]);
    for (const r of Object.values(REACTIONS)) expect(ACTION_MS[r.action]).toBeGreaterThan(0);
  });

  it('notices only tasks that were just ticked off', () => {
    const before = [task('a'), task('b', { status: 'COMPLETED' })];
    expect(finishedTasks(null, before)).toEqual([]);
    expect(finishedTasks(before, [task('a', { status: 'COMPLETED' }), task('b', { status: 'COMPLETED' })]).map((t) => t.id)).toEqual(['a']);
    expect(finishedTasks(before, [task('a'), task('b')])).toEqual([]);
  });

  it('relaxes without open tasks and naps when nobody is there', () => {
    expect(moodFor({ tasks: [task('a')] })).toBe('happy');
    expect(moodFor({ tasks: [task('a', { status: 'COMPLETED' })] })).toBe('relaxed');
    expect(moodFor({ tasks: undefined })).toBe('happy');
    expect(moodFor({ tasks: [task('a')], idleMs: NAP_AFTER })).toBe('sleepy');
  });

  it('never repeats itself and keeps to the edges while studying', () => {
    let last = null;
    for (let i = 0; i < 200; i++) { const next = pickOther(PLAY, last, Math.random); expect(next).not.toBe(last); last = next; }
    for (let i = 0; i < 100; i++) expect(nextMove({ last: null, study: true, canGuide: false, rng: Math.random })).not.toBe('card');
    expect(pauseFor({ study: true, rng: () => 0 })).toBeGreaterThan(pauseFor({ study: false, rng: () => 1 }));
    expect([isStudyPage('/review'), isStudyPage('/library/d1'), isStudyPage('/library'), isStudyPage('/')]).toEqual([true, true, false, false]);
    expect([isHome('/tree', ''), isHome('/tree', '?tab=tasks'), isHome('/', '')]).toEqual([true, false, false]);
  });

  it('stays inside its area and leaves at least half of itself in view at an edge', () => {
    const area = { w: 375, h: 600 };
    expect(clampTo({ x: 900, y: -50 }, area, 54)).toEqual({ x: 321, y: 0 });
    for (const side of ['left', 'right', 'bottom']) {
      for (let i = 0; i < 50; i++) {
        const s = edgeSpot(side, area, 54, Math.random);
        const seenX = Math.min(s.x + 54, area.w) - Math.max(s.x, 0);
        const seenY = Math.min(s.y + 54, area.h) - Math.max(s.y, 0);
        expect(Math.min(seenX, seenY)).toBeGreaterThan(27);
      }
    }
  });

  it('points at what matters most, and only when it is on the page', () => {
    document.body.innerHTML = '<main><a href="/review">Start review</a><ul><li><button role="checkbox" aria-label="Mark “Task b” as done"></button></li></ul></main>';
    const now = Date.now();
    const guides = guidesFor({ dueCount: 3, tasks: [task('a', { priority: 'HIGH' }), task('b', { dueAt: new Date(now - 1000).toISOString() })] }, document.querySelector('main'), now);
    expect(guides.map((g) => g.text)).toEqual(['This one is overdue. Shall we start here?', '3 cards are ready to review', 'You marked this one as important.']);
    expect(guides.map((g) => g.find()?.tagName)).toEqual(['LI', 'A', undefined]);
    expect(guidesFor({ dueCount: 0, tasks: [task('a')] }, document.body)).toEqual([]);
    document.body.innerHTML = '';
  });
});

describe('Sprig’s director', () => {
  let director, state, view, layer;
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div><main><button id="b">Go</button></main><div id="layer"><div id="sprite"></div></div></div>';
    layer = document.getElementById('layer');
    layer.getBoundingClientRect = () => ({ width: 1000, height: 700, left: 0, top: 0 });
    state = { size: 72, reduced: false, home: false, roams: true, form: 'bud', tasks: [task('a')], dueCount: 0, path: '/' };
    view = { actions: [] };
    document.elementFromPoint = () => document.querySelector('main');
  });
  afterEach(() => { director?.stop(); vi.useRealTimers(); delete document.elementFromPoint; document.body.innerHTML = ''; });
  const start = () => {
    director = createDirector({ layer, sprite: document.getElementById('sprite'), read: () => state, set: (p) => { if (p.action) view.actions.push(p.action); Object.assign(view, p); } });
  };
  const run = (ms) => vi.advanceTimersByTime(ms);

  it('flies in, says hello, and keeps moving inside the area', () => {
    start();
    expect(view.x).toBe(-72);
    run(2600);
    expect(view).toMatchObject({ action: 'wave', mood: 'happy' });
    expect(view.bubble).toBeTruthy();
    const places = new Set();
    for (let i = 0; i < 300; i++) {
      fireEvent.keyDown(window, { key: 'Shift' }); // somebody is here
      run(1000);
      places.add(`${Math.round(view.x)},${Math.round(view.y)}`);
      expect(view.x).toBeGreaterThan(-36);
      expect(view.x).toBeLessThan(1000 - 36);
      expect(view.y).toBeGreaterThanOrEqual(0);
      expect(view.y).toBeLessThan(700 - 36);
    }
    expect(places.size).toBeGreaterThan(5);
    expect(new Set(view.actions).size).toBeGreaterThan(3);
  });

  it('plays the most important reaction first and then the rest', () => {
    start();
    run(12_000);
    view.actions = [];
    director.react({ kind: 'task' });
    director.react({ kind: 'xp', text: '+30 growth XP' });
    director.react({ kind: 'evolve', text: 'Your tree is now a sprout!' });
    run(2000);
    expect(view.mood).toBe('joy');
    run(20_000);
    expect(view.actions.slice(0, 3)).toEqual(['cheer', 'evolve', 'jump']);
  });

  it('shows the new form halfway through the evolution', () => {
    start();
    run(12_000);
    state.form = 'sprite';
    director.react({ kind: 'evolve', text: 'I grew!' });
    run(200);
    const seen = [];
    for (let i = 0; i < 60 && view.action !== 'evolve'; i++) run(50);
    seen.push(view.form);
    run(1800);
    seen.push(view.form);
    expect(seen).toEqual(['bud', 'sprite']);
  });

  it('steps aside from something clickable, and tucks away when nothing is free', () => {
    start();
    run(15_000);
    const at = { x: view.x + 36, y: view.y + 43 };
    document.elementFromPoint = (x, y) => document.querySelector(Math.hypot(x - at.x, y - at.y) < 90 ? '#b' : 'main');
    fireEvent(document.getElementById('b'), new MouseEvent('pointerdown', { bubbles: true, clientX: at.x, clientY: at.y }));
    expect(Math.hypot(view.x + 36 - at.x, view.y + 43 - at.y)).toBeGreaterThan(50);
    document.elementFromPoint = () => document.getElementById('b');
    fireEvent(window, new Event('resize'));
    expect(view.x).toBeGreaterThanOrEqual(1000);
  });

  it('plays when clicked, naps when left alone and wakes up again', () => {
    start();
    run(15_000);
    for (let i = 0; i < 20 && view.action; i++) run(1000);
    fireEvent(document.body, new MouseEvent('pointerdown', { bubbles: true, clientX: view.x + 36, clientY: view.y + 43 }));
    expect(['spin', 'jump', 'wobble', 'cheer']).toContain(view.action);
    expect(view.burst.kind).toBe('heart');
    run(NAP_AFTER + 60_000);
    expect(view).toMatchObject({ mood: 'sleepy', action: null });
    fireEvent.keyDown(window, { key: 'a' });
    expect(view.action).toBe('stretch');
    run(3000);
    expect(view.mood).toBe('happy');
  });

  it('holds still while the student types or a dialog is open', () => {
    start();
    run(30_000);
    document.querySelector('main').insertAdjacentHTML('beforeend', '<div role="dialog"></div>');
    for (let i = 0; i < 30; i++) run(1000);
    const before = view.x;
    for (let i = 0; i < 40; i++) { fireEvent.keyDown(window, { key: 'Shift' }); run(1000); }
    expect(view.x).toBe(before);
  });

  it('never flies or sparkles under reduced motion, but still reacts', () => {
    state.reduced = true;
    start();
    run(6000);
    const places = new Set();
    for (let i = 0; i < 60; i++) { fireEvent.keyDown(window, { key: 'Shift' }); run(1000); places.add(view.x); expect(view.ms).toBe(0); }
    expect(places.size).toBe(1);
    director.react({ kind: 'achievement', text: 'Achievement: First Sprout' });
    run(10);
    expect(view).toMatchObject({ mood: 'joy', burst: null, bubble: 'Achievement: First Sprout' });
  });

  it('removes its listeners and timers when it leaves', () => {
    start();
    director.stop();
    view.actions = [];
    run(60_000);
    fireEvent(document.body, new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
    expect(view.actions).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('Sprig in the app', () => {
  let routes;
  const overview = (over = {}) => ({
    profile: { xp: 30, coins: 0, companionEnabled: true, companionName: 'Sprig' }, level: { level: 1 },
    tree: { stage: 'seed', name: 'Seed', index: 0, xp: 0, reached: 0, milestones: 40, milestone: { remaining: 10 } },
    companion: { form: 'bud', formName: 'Bud' }, equipped: { accessory: 'none' }, missions: { daily: [], weekly: [], boss: null }, achievements: [], ...over,
  });
  beforeEach(() => {
    vi.clearAllMocks();
    setRoams(true);
    routes = { '/game/overview': overview(), '/tasks': { tasks: [task('a')] } };
    api.get.mockImplementation(async (url) => routes[url.split('?')[0]] ?? { jobs: [] });
  });
  function Page() { const go = useNavigate(); return <button type="button" onClick={() => go('/tree')}>to tree</button>; }
  const open = (path = '/') => renderWithProviders(<Routes><Route element={<AppLayout dueCount={0} />}><Route path="*" element={<Page />} /></Route></Routes>, { initialEntries: [path] });
  const sprite = () => screen.getByTestId('sprig').querySelector('.sg-sprite');
  const mood = () => screen.getByTestId('sprig').querySelector('[data-mood]').dataset;

  it('lives in one click-through layer outside the scroll area, which holds its own helpers', async () => {
    open();
    const layer = await screen.findByTestId('sprig');
    expect(screen.getAllByTestId('sprig')).toHaveLength(1);
    expect(layer).toHaveAttribute('aria-hidden', 'true');
    expect(layer.querySelectorAll('a,button,input,[tabindex]')).toHaveLength(0);
    const main = screen.getByRole('main');
    expect(main).not.toContainElement(layer);
    expect(main).toHaveClass('relative', 'overflow-y-auto'); // no second scrollbar
  });

  it('celebrates a ticked task and a finished quiz', async () => {
    const { queryClient } = open();
    await screen.findByTestId('sprig');
    await waitFor(() => expect(queryClient.getQueryData(['dashboard-tasks'])).toBeTruthy());
    act(() => queryClient.setQueryData(['dashboard-tasks'], { tasks: [task('a', { status: 'COMPLETED' })] }));
    await waitFor(() => expect(mood()).toMatchObject({ mood: 'joy', action: 'cheer' }), { timeout: 4000 });
    const calls = api.get.mock.calls.filter(([u]) => u.startsWith('/game/overview')).length;
    api.post.mockResolvedValue({ attempt: { status: 'COMPLETED' } });
    await act(() => submitAttempt('at1', {}));
    await waitFor(() => expect(api.get.mock.calls.filter(([u]) => u.startsWith('/game/overview')).length).toBe(calls + 1));
  });

  it('does not cheer for a quiz that is still being graded', async () => {
    open();
    await screen.findByTestId('sprig');
    const calls = api.get.mock.calls.length;
    api.post.mockResolvedValue({ attempt: { status: 'IN_PROGRESS' } });
    await act(() => submitAttempt('at1', {}));
    expect(api.get.mock.calls.length).toBe(calls);
  });

  it('says hello on arrival, and welcomes the student to a study page', async () => {
    const first = open();
    const words = () => screen.queryByTestId('sprig')?.querySelector('.sg-bubble')?.textContent;
    await waitFor(() => expect(REACTIONS.hello.lines).toContain(words()), { timeout: 4000 });
    first.unmount();
    open('/review');
    await waitFor(() => expect(REACTIONS.study.lines).toContain(words()), { timeout: 4000 });
  });

  it('evolves when the tree grows', async () => {
    const { queryClient } = open();
    await screen.findByTestId('sprig');
    const key = ['game', 'overview'];
    act(() => queryClient.setQueryData(key, (o) => ({ ...o, tree: { ...o.tree, stage: 'sprout', name: 'Sprout', index: 1 } })));
    await waitFor(() => expect(getLive().action).toBe('evolve'), { timeout: 4000 });
  });

  it('goes home on the tree page, so there is never a second Sprig', async () => {
    const { user } = open();
    await screen.findByTestId('sprig');
    expect(sprite()).not.toHaveClass('sg-away');
    await user.click(screen.getByRole('button', { name: 'to tree' }));
    expect(sprite()).toHaveClass('sg-away');
    act(() => tellSprig('poke'));
    expect(getLive().action).toBeTruthy();
  });

  it('respects both switches', async () => {
    const first = open();
    await screen.findByTestId('sprig');
    act(() => setRoams(false));
    expect(sprite()).toHaveClass('sg-away');
    first.unmount();
    routes['/game/overview'] = overview({ profile: { xp: 0, companionEnabled: false, companionName: 'Sprig' } });
    const { queryClient } = open();
    await waitFor(() => expect(queryClient.getQueryData(['game', 'overview'])).toBeTruthy());
    expect(screen.queryByTestId('sprig')).not.toBeInTheDocument();
  });

  it('leaves the app working when the game data cannot be loaded', async () => {
    api.get.mockRejectedValue(new Error('down'));
    open();
    expect(await screen.findByRole('button', { name: 'to tree' })).toBeInTheDocument();
    expect(screen.queryByTestId('sprig')).not.toBeInTheDocument();
  });
});
