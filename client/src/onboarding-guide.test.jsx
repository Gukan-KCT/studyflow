import { act, cleanup, fireEvent } from '@testing-library/react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { renderWithProviders, screen, waitFor, within } from './test/test-utils.jsx';
import AppLayout from './components/AppLayout.jsx';
import { api } from './api.js';
import { closeChat, openChat, resetStore } from './components/sprig/store.js';
import { TOURS, TOUR_KEYS, WELCOME } from './components/guide/content.js';
import { tourTabFor } from './components/guide/tabs.js';
import {
  emptyProgress, isFinished, mergeProgress, resumeAt, tabStatus, withSkipped, withStarted, withStep, withTabDone,
} from './components/guide/state.js';
import { createSaver, storageKey } from './components/guide/persistence.js';
import { box, homeBox, placeAvatar, placeBubble } from './components/guide/placement.js';
import { PERCHED, stepWithGuide, travelMs, walkTo } from './components/guide/motion.js';
import { STATE, createMotion } from './components/sprig/motion.js';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }, ApiError: class extends Error {} }));
const auth = vi.hoisted(() => ({ user: null }));
vi.mock('./auth.jsx', () => ({ useAuth: () => ({ user: auth.user, logout: { mutateAsync: vi.fn() } }) }));

const T = '2026-12-18T09:00:00.000Z';
const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

/* ── The rules, without a screen ─────────────────────────────────────────── */

describe('Guide: which page is open', () => {
  it.each([
    ['/', '', 'dashboard'],
    ['/tree', '?tab=quests', 'tree'],
    ['/library', '', 'library'],
    ['/library/abc', '', 'document'],
    ['/documents/abc', '?tab=guide', 'study-guide'],
    ['/library/abc', '?tab=summaries', 'summaries'],
    ['/library/abc', '?tab=cards', 'flashcards'],
    ['/library/abc', '?tab=quizzes', 'quizzes'],
    ['/library/abc', '?tab=papers', 'model-papers'],
    ['/library/abc', '?tab=tutor', 'ai-tutor'],
    ['/review', '?deckId=1', null], // the old Review page is gone: no tour
    ['/progress', '', 'progress'],
    ['/usage', '', 'usage'],
    ['/settings/', '', 'settings'],
    ['/shared/quiz/t1', '', null],
    ['/library/abc', '?tab=nonsense', null],
  ])('%s%s → %s', (path, search, tab) => {
    expect(tourTabFor(path, search)).toBe(tab);
  });
});

describe('Guide: content', () => {
  const files = [];
  (function walk(dir) {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.jsx') && !p.includes('.test.')) files.push(readFileSync(p, 'utf8'));
    }
  })(resolve(process.cwd(), 'src'));
  const source = files.join('\n');

  it('has a short, written-in-advance tour for every page, each step pointing at a real marked section', () => {
    expect(TOUR_KEYS).toHaveLength(13); // every page and document tab; the separate Review page is gone
    for (const key of TOUR_KEYS) {
      const { steps } = TOURS[key];
      expect(steps.length, key).toBeGreaterThan(0);
      expect(steps.length, key).toBeLessThanOrEqual(5);
      for (const s of steps) {
        expect(s.text.length, s.id).toBeLessThanOrEqual(140);
        expect(source.includes(`data-tour="${s.target}"`) || source.includes(`tour="${s.target}"`), s.target).toBe(true);
      }
    }
    expect(WELCOME.text).toBe('Hey! Welcome to StudyFlow. I’m your little study companion. Let me show you around!');
  });
});

describe('Guide: progress', () => {
  it('keeps every page separate: not started, in progress, completed', () => {
    let p = withStarted(emptyProgress(), new Date(T));
    p = withStep(p, 'progress', 'progress-activity', 10);
    p = withTabDone(p, 'library', TOUR_KEYS, new Date(T));
    expect(tabStatus(p, 'dashboard')).toBe('not-started');
    expect(tabStatus(p, 'progress')).toBe('in-progress');
    expect(tabStatus(p, 'library')).toBe('completed');
    expect(p.completedAt).toBeNull();
    expect(withStep(p, 'library', 'library-docs')).toBe(p); // a completed page does not reopen
  });

  it('completes the guide once every page is done, in any order', () => {
    let p = emptyProgress();
    for (const key of [...TOUR_KEYS].reverse()) p = withTabDone(p, key, TOUR_KEYS, new Date(T));
    expect(p.completedAt).toBe(T);
    expect(isFinished(p)).toBe(true);
    expect(isFinished(withSkipped(emptyProgress()))).toBe(true);
  });

  it('merges copies from other tabs and devices without losing anything', () => {
    const a = { ...emptyProgress(), startedAt: T, tabs: { library: { done: true }, progress: { step: 'progress-stats', at: 5 } } };
    const b = { ...emptyProgress(), skippedAt: T, tabs: { library: { step: 'library-docs', at: 9 }, progress: { step: 'progress-activity', at: 6 } } };
    expect(mergeProgress(a, b)).toEqual({
      startedAt: T, skippedAt: T, completedAt: null, tabs: { library: { done: true }, progress: { step: 'progress-activity', at: 6 } },
    });
  });

  it('resumes at the saved step, or the start when it is gone', () => {
    const steps = TOURS.dashboard.steps;
    expect(resumeAt(steps, 'dash-tasks')).toBe(2);
    expect(resumeAt(steps, 'removed-step')).toBe(0);
    expect(resumeAt(steps, undefined)).toBe(0);
  });

  it('saves locally at once and to the server sparingly', () => {
    vi.useFakeTimers();
    try {
      localStorage.clear();
      const send = vi.fn().mockResolvedValue({});
      const saver = createSaver('u9', { send, delay: 1500 });
      saver.save(withStep(emptyProgress(), 'progress', 'progress-stats', 1));
      saver.save(withStep(emptyProgress(), 'progress', 'progress-activity', 2));
      expect(JSON.parse(localStorage.getItem(storageKey('u9'))).tabs.progress.step).toBe('progress-activity');
      expect(send).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1500);
      return Promise.resolve().then(() => {
        expect(send).toHaveBeenCalledTimes(1);
        saver.save(withSkipped(emptyProgress(), new Date(T)), { now: true });
        return Promise.resolve();
      }).then(() => {
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][0]).toMatchObject({ skippedAt: T, tabs: { progress: { step: 'progress-activity' } } });
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Guide: placement and motion', () => {
  const sizes = [
    { name: 'desktop', view: { w: 1440, h: 900 }, size: 72, gap: 22 },
    { name: 'tablet', view: { w: 768, h: 1024 }, size: 64, gap: 18 },
    { name: 'phone', view: { w: 375, h: 812 }, size: 56, gap: 14 },
  ];
  it.each(sizes)('stands beside a section without covering it, inside the window ($name)', ({ view, size }) => {
    const target = box(24, 200, Math.min(600, view.w - 48 - size - 20), 140);
    const spot = placeAvatar({ target, view, size });
    const avatar = box(spot.x, spot.y, size, size);
    expect(overlap(avatar, target)).toBe(0);
    expect(avatar.left).toBeGreaterThanOrEqual(0);
    expect(avatar.right).toBeLessThanOrEqual(view.w);
    expect(avatar.bottom).toBeLessThanOrEqual(view.h);
    const width = Math.min(296, view.w - 24);
    const b = placeBubble({ avatar, bubble: { w: width, h: 120 }, target, view });
    const bubble = box(b.x, b.y, width, 120);
    expect(overlap(bubble, avatar)).toBe(0);
    expect(bubble.left).toBeGreaterThanOrEqual(0);
    expect(bubble.right).toBeLessThanOrEqual(view.w);
    expect(bubble.top).toBeGreaterThanOrEqual(0);
    expect(bubble.bottom).toBeLessThanOrEqual(view.h);
  });

  it('keeps clear of buttons next to the section', () => {
    const view = { w: 1280, h: 800 };
    const target = box(300, 200, 500, 120);
    const button = box(810, 190, 90, 90); // right where it would stand
    const spot = placeAvatar({ target, view, size: 72, obstacles: [button] });
    expect(overlap(box(spot.x, spot.y, 72, 72), button)).toBe(0);
  });

  it('the home box is the dock corner', () => {
    expect(homeBox({ w: 1024, h: 768 }, 72, 22)).toMatchObject({ left: 930, top: 674 });
  });

  it('walks there calmly on Sprig\'s spring, stays, and comes home to settle', () => {
    expect(travelMs(360)).toBeLessThanOrEqual(1100);
    // full motion, frame by frame
    const n = createMotion(0);
    walkTo(n, { x: -300, y: -200 });
    let t = 0;
    let at;
    let arrived = 0;
    let mid = null;
    while (t < 3000) {
      t += 16;
      at = stepWithGuide(n, t);
      if (at.arrived) arrived += 1;
      if (!mid && t >= travelMs(360) / 2) mid = at;
    }
    expect(mid.x).toBeLessThan(-5);
    expect(mid.x).toBeGreaterThan(-300);
    expect(arrived).toBe(1);
    expect(n.state).toBe(PERCHED);
    expect(Math.abs(at.x + 300)).toBeLessThan(6); // floating gently beside the section
    expect(Math.abs(at.y + 200)).toBeLessThan(6);

    walkTo(n, { x: 0, y: 0 }, { home: true });
    for (let i = 0; i < 250; i += 1) { t += 16; stepWithGuide(n, t); }
    expect(n.state).toBe(STATE.IDLE); // Sprig's own settling took over at home
    expect(n.p).toEqual({ x: 0, y: 0 });
  });

  it('arrives at once with reduced motion', () => {
    const m = createMotion(0);
    walkTo(m, { x: -300, y: -200 }, { reduced: true });
    const at = stepWithGuide(m, 16, { reduced: true });
    expect(at).toMatchObject({ x: -300, y: -200, r: 0, state: PERCHED, arrived: true });
  });
});

/* ── In the app: Sprig guiding a student around real routes ─────────────── */

describe('Guide in the app', () => {
  const overview = () => ({
    profile: { xp: 30, coins: 0, companionEnabled: true, companionName: 'Pip' }, level: { level: 2 },
    tree: { stage: 'seed', name: 'Seed', index: 0, xp: 0, reached: 0, milestones: 40, milestone: { remaining: 10 } },
    companion: { form: 'bud', formName: 'Bud' }, equipped: { accessory: 'none' }, missions: { daily: [], weekly: [], boss: null }, achievements: [],
  });

  // Every marked section gets a place on screen; jsdom has no layout of its own
  const place = {};
  for (const key of TOUR_KEYS) TOURS[key].steps.forEach((s, i) => { place[s.target] = i; });
  const realRect = Element.prototype.getBoundingClientRect;
  const rect = (x, y, w, h) => ({ left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON() {} });
  let reduced = true;
  let visibility = 'visible';

  function Page() {
    const { pathname, search } = useLocation();
    const go = useNavigate();
    const key = tourTabFor(pathname, search);
    const links = { dashboard: '/', library: '/library', flashcards: '/library/d1?tab=flashcards', progress: '/progress', usage: '/usage', tutor: '/library/d1?tab=tutor' };
    return (
      <div>
        {(TOURS[key]?.steps ?? []).map((s) => <section key={s.id} data-tour={s.target}>{s.id}</section>)}
        {Object.entries(links).map(([label, to]) => <button key={label} type="button" onClick={() => go(to)}>go {label}</button>)}
      </div>
    );
  }
  const open = (path = '/') => renderWithProviders(<Routes><Route element={<AppLayout />}><Route path="*" element={<Page />} /></Route></Routes>, { initialEntries: [path] });
  const bubble = () => screen.queryByTestId('tour-bubble');
  const findBubble = () => screen.findByTestId('tour-bubble', {}, { timeout: 3000 });
  const text = () => bubble()?.querySelector('#tg-text .sr-only').textContent;
  const count = () => bubble()?.querySelector('.tg-count').textContent;
  const sprite = () => screen.getByTestId('sprig').querySelector('.sg-sprite');
  const offset = () => {
    const m = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px/.exec(screen.getByTestId('sprig').querySelector('.sg-mover').style.transform);
    return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
  };
  const stored = () => JSON.parse(localStorage.getItem(storageKey('u1')) ?? 'null');
  const lastSent = () => api.put.mock.calls.at(-1)?.[1];
  const settle = (ms = 900) => act(() => new Promise((r) => setTimeout(r, ms)));
  const showsStep = (n, of, words) => waitFor(() => {
    expect(count()).toBe(`${n} of ${of}`);
    if (words) expect(text()).toBe(words);
  }, { timeout: 3000 });
  const press = async (user, name) => user.click(within(bubble()).getByRole('button', { name }));

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetStore();
    reduced = true;
    visibility = 'visible';
    auth.user = { id: 'u1', name: 'Ada', email: 'ada@example.com', onboarding: null };
    const routes = { '/game/overview': overview(), '/tasks': { tasks: [] } };
    api.get.mockImplementation(async (url) => routes[url.split('?')[0]] ?? { jobs: [] });
    api.put.mockResolvedValue({});
    api.patch.mockResolvedValue({ profile: {} });
    window.matchMedia = (q) => ({ matches: reduced && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    Element.prototype.getBoundingClientRect = function () {
      const name = this.getAttribute?.('data-tour');
      if (name && name in place) return rect(300, 100 + place[name] * 125, 420, 100);
      if (this.tagName === 'MAIN') return rect(256, 64, 768, 704);
      return rect(0, 0, 0, 0);
    };
  });
  afterEach(() => {
    cleanup();
    closeChat();
    Element.prototype.getBoundingClientRect = realRect;
    delete window.matchMedia;
    delete document.visibilityState;
  });

  it('1–2, 15: welcomes a new student, then tours only the open page and comes home', async () => {
    const { user } = open('/');
    await findBubble();
    await showsStep(1, 6, WELCOME.text);
    expect(bubble()).toHaveAttribute('role', 'dialog');
    expect(screen.getByText(/1 of 6\. Hey! Welcome/)).toHaveAttribute('aria-live', 'polite');
    expect(lastSent()).toMatchObject({ startedAt: expect.any(String) }); // saved at once
    expect(offset()).toEqual({ x: 0, y: 0 }); // says hello from home

    await press(user, 'Next');
    await showsStep(2, 6, TOURS.dashboard.steps[0].text);
    const highlight = document.querySelector('.tg-highlight');
    expect(highlight.style).toMatchObject({ left: '294px', top: '94px', width: '432px', height: '112px' });
    // Sprig walked next to the section without covering it
    const at = offset();
    const home = homeBox({ w: window.innerWidth, h: window.innerHeight }, 72, 22);
    const avatar = box(home.left + at.x, home.top + at.y, 72, 72);
    expect(overlap(avatar, rect(294, 94, 432, 112))).toBe(0);

    for (let n = 3; n <= 6; n += 1) {
      await press(user, n === 7 ? 'Done' : 'Next');
      await showsStep(n, 6);
    }
    expect(within(bubble()).getByRole('button', { name: 'Done' })).toBeInTheDocument();
    await press(user, 'Done');
    await waitFor(() => expect(bubble()).toBeNull());
    expect(document.querySelector('.tg-highlight')).toBeNull();
    await waitFor(() => expect(offset()).toEqual({ x: 0, y: 0 }));
    expect(stored().tabs.dashboard).toEqual({ done: true });
    expect(lastSent().tabs.dashboard).toEqual({ done: true });
    expect(stored().completedAt).toBeNull(); // other pages are still to come
  });

  it('3–9: each page has its own tour; leaving mid-way saves the place and resumes there later', async () => {
    const { user } = open('/');
    await findBubble();
    await press(user, 'Next');
    await press(user, 'Next');
    await showsStep(3, 6, TOURS.dashboard.steps[1].text);

    // To the flashcards tab mid-explanation, without seeing the library or document first
    await user.click(screen.getByRole('button', { name: 'go flashcards' }));
    await showsStep(1, 2, TOURS.flashcards.steps[0].text); // its own tour, no second welcome
    expect(screen.getAllByTestId('tour-bubble')).toHaveLength(1);
    expect(document.querySelectorAll('.tg-highlight')).toHaveLength(1);
    expect(stored().tabs.dashboard).toMatchObject({ step: 'dash-overview' });
    expect(stored().tabs.flashcards).toMatchObject({ step: 'flash-generate' });

    // Straight to the AI tutor tab: works on its own as well
    await user.click(screen.getByRole('button', { name: 'go tutor' }));
    await showsStep(1, 3, TOURS['ai-tutor'].steps[0].text);
    await press(user, 'Next');
    await showsStep(2, 3);

    // Back on the dashboard it carries on where it stopped
    await user.click(screen.getByRole('button', { name: 'go dashboard' }));
    await showsStep(2, 5, TOURS.dashboard.steps[1].text);
    await press(user, 'Previous');
    await showsStep(1, 5, TOURS.dashboard.steps[0].text);
  });

  it('10: a completed page never replays', async () => {
    localStorage.setItem(storageKey('u1'), JSON.stringify({ ...emptyProgress(), startedAt: T, tabs: { library: { done: true } } }));
    const { user } = open('/library');
    await settle();
    expect(bubble()).toBeNull();
    await user.click(screen.getByRole('button', { name: 'go progress' }));
    await showsStep(1, 3);
    await user.click(screen.getByRole('button', { name: 'go library' }));
    await waitFor(() => expect(bubble()).toBeNull());
    await settle();
    expect(bubble()).toBeNull();
  });

  it('11: a refresh mid-tour resumes at the same step, once', async () => {
    const first = open('/usage');
    await findBubble();
    await first.user.click(within(bubble()).getByRole('button', { name: 'Next' }));
    await showsStep(2, 4);
    await first.user.click(within(bubble()).getByRole('button', { name: 'Next' }));
    await showsStep(3, 4, TOURS.usage.steps[1].text);
    first.unmount();

    open('/usage');
    await showsStep(2, 3, TOURS.usage.steps[1].text);
    expect(screen.getAllByTestId('sprig')).toHaveLength(1);
    expect(screen.getAllByTestId('tour-bubble')).toHaveLength(1);
  });

  it('9: picks up from the server copy on another device', async () => {
    auth.user.onboarding = { startedAt: T, tabs: { progress: { step: 'progress-activity', at: 1 } } };
    open('/progress');
    await showsStep(2, 3, TOURS.progress.steps[1].text);
  });

  it('12–13: skipping stops everything, goes home, and stays skipped after logging in again', async () => {
    const { user, unmount } = open('/');
    await findBubble();
    await press(user, 'Next');
    await showsStep(2, 6);
    await press(user, 'Skip tutorial');
    await waitFor(() => expect(bubble()).toBeNull());
    expect(document.querySelector('.tg-highlight')).toBeNull();
    await waitFor(() => expect(offset()).toEqual({ x: 0, y: 0 }));
    expect(stored().skippedAt).toEqual(expect.any(String));
    expect(lastSent().skippedAt).toEqual(expect.any(String));
    await user.click(screen.getByRole('button', { name: 'go library' }));
    await settle();
    expect(bubble()).toBeNull();
    unmount();

    // Log in again somewhere else: only the server copy is there
    auth.user = { ...auth.user, onboarding: lastSent() };
    localStorage.clear();
    open('/progress');
    await settle();
    expect(bubble()).toBeNull();
  });

  it('14: finishing every page, in any order, completes the guide', async () => {
    const tabs = Object.fromEntries(TOUR_KEYS.filter((k) => k !== 'usage').map((k) => [k, { done: true }]));
    localStorage.setItem(storageKey('u1'), JSON.stringify({ ...emptyProgress(), startedAt: T, tabs }));
    const { user } = open('/usage');
    await showsStep(1, 3);
    await press(user, 'Next');
    await press(user, 'Next');
    await showsStep(3, 3);
    await press(user, 'Done');
    await waitFor(() => expect(stored().completedAt).toEqual(expect.any(String)));
    expect(lastSent().completedAt).toEqual(expect.any(String));
    expect(screen.getByText('That was the last page. You’ve seen all of StudyFlow!')).toBeInTheDocument();
  });

  it('16: during a tour a click on Sprig leads to the bubble, not the chat; once idle it opens the chat', async () => {
    const { user } = open('/');
    await findBubble();
    fireEvent.pointerDown(sprite(), { clientX: 900, clientY: 700, button: 0, pointerId: 1 });
    fireEvent.pointerUp(sprite(), { clientX: 900, clientY: 700, pointerId: 1 });
    expect(sprite()).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(within(bubble()).getByRole('button', { name: 'Next' }));
    fireEvent.keyDown(sprite(), { key: 'Enter' });
    expect(sprite()).toHaveAttribute('aria-expanded', 'false');

    await press(user, 'Skip tutorial');
    await waitFor(() => expect(bubble()).toBeNull());
    fireEvent.pointerDown(sprite(), { clientX: 900, clientY: 700, button: 0, pointerId: 2 });
    fireEvent.pointerUp(sprite(), { clientX: 900, clientY: 700, pointerId: 2 });
    expect(sprite()).toHaveAttribute('aria-expanded', 'true');
  });

  it('steps with the keyboard: arrow keys inside the bubble, buttons in tab order', async () => {
    auth.user.onboarding = { startedAt: T };
    open('/library');
    await findBubble();
    const next = within(bubble()).getByRole('button', { name: 'Next' });
    expect(document.activeElement).toBe(next); // nothing else had focus
    fireEvent.keyDown(next, { key: 'ArrowRight' });
    await showsStep(2, 3);
    fireEvent.keyDown(within(bubble()).getByRole('button', { name: 'Next' }), { key: 'ArrowLeft' });
    await showsStep(1, 3);
    expect(within(bubble()).getByRole('button', { name: 'Previous' })).toBeDisabled();
  });

  it('pauses while the chat is open, the browser tab is hidden or another tab skipped it', async () => {
    auth.user.onboarding = { startedAt: T };
    open('/progress');
    await showsStep(1, 3);
    act(() => openChat());
    await waitFor(() => expect(bubble()).toBeNull());
    act(() => closeChat());
    await showsStep(1, 3);

    visibility = 'hidden';
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(bubble()).toBeNull());
    visibility = 'visible';
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await showsStep(1, 3);

    act(() => window.dispatchEvent(new StorageEvent('storage', { key: storageKey('u1'), newValue: JSON.stringify({ skippedAt: T, tabs: {} }) })));
    await waitFor(() => expect(bubble()).toBeNull());
    await settle(600);
    expect(bubble()).toBeNull();
  });

  it('17: with full motion the words type out and Sprig walks over before the bubble opens', async () => {
    reduced = false;
    auth.user.onboarding = { startedAt: T };
    const { user } = open('/library');
    await findBubble();
    const rest = () => bubble().querySelector('.tg-rest').textContent;
    expect(text()).toBe(TOURS.library.steps[0].text); // screen readers get the whole sentence at once
    await waitFor(() => expect(rest()).toBe(''), { timeout: 4000 });
    await press(user, 'Next');
    expect(bubble()).toBeNull(); // closed while walking
    await waitFor(() => expect(screen.getByTestId('sprig')).toHaveClass('sg-travel'));
    await showsStep(2, 3);
    expect(screen.getByTestId('sprig')).not.toHaveClass('sg-travel');
    expect(rest().length).toBeGreaterThan(0); // typing again
    await press(user, 'Next'); // still usable mid-animation
    await showsStep(3, 3);
  });
});
