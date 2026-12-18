import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { TOURS, TOUR_KEYS, WELCOME } from './content.js';
import { createSaver, loadProgress, requestTourLock, watchProgress } from './persistence.js';
import { box, clamp, homeBox, padRect, placeAvatar } from './placement.js';
import {
  cleanProgress, isFinished, isTabDone, mergeProgress, resumeAt, sameProgress, withSkipped, withStarted, withStep, withTabDone,
} from './state.js';
import { tourTabFor } from './tabs.js';

/**
 * The guide's engine. It runs the tour of the page that is open, one step at a
 * time: scroll the section into view, walk Sprig next to it, then show the bubble
 * and the highlight. Nothing runs between steps: the next one starts when the
 * student presses a button.
 *
 * Leaving the page, opening the chat, hiding the browser tab or another browser
 * tab taking over all stop the tour where it is; it resumes there next time.
 */

const frame = (fn) => (window.requestAnimationFrame ? window.requestAnimationFrame(fn) : setTimeout(fn, 16));
const cancelFrame = (id) => (window.cancelAnimationFrame ? window.cancelAnimationFrame(id) : clearTimeout(id));

const visibleRect = (el) => {
  const r = el?.getBoundingClientRect?.();
  return r && r.width > 0 && r.height > 0 ? r : null;
};

/** The first element marked data-tour="name" that is actually shown. */
export function findTarget(name) {
  for (const el of document.querySelectorAll(`[data-tour="${name}"]`)) if (visibleRect(el)) return el;
  return null;
}

/** Resolves with the element once the page shows it: watches the DOM instead of polling. */
function waitForTarget(name, signal, timeoutMs = 0) {
  return new Promise((resolve) => {
    const now = findTarget(name);
    if (now || signal.aborted) return resolve(now);
    let id = 0;
    let timer = null;
    const check = () => { id = 0; const el = findTarget(name); if (el) done(el); };
    const observer = new MutationObserver(() => { if (!id) id = frame(check); });
    const onAbort = () => done(null);
    function done(el) {
      observer.disconnect();
      cancelFrame(id);
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(el);
    }
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    signal.addEventListener('abort', onAbort);
    if (timeoutMs) timer = setTimeout(() => done(findTarget(name)), timeoutMs);
  });
}

const pause = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/** Scroll a section into view and wait (a bounded few frames) until it stops moving. */
async function bringIntoView(el, reduced, signal) {
  const r = el.getBoundingClientRect();
  const vh = window.innerHeight;
  const top = Math.max(0, document.querySelector('main')?.getBoundingClientRect().top ?? 0) + 8;
  const fits = r.top >= top && r.bottom <= vh - 8;
  const tallButStarted = r.height > vh - top && r.top >= top && r.top < vh * 0.4;
  if (fits || tallButStarted) return;
  el.scrollIntoView?.({ block: r.height > (vh - top) * 0.7 ? 'start' : 'center', inline: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
  await new Promise((resolve) => {
    const started = performance.now();
    let last = null;
    let still = 0;
    const tick = () => {
      if (signal.aborted) return resolve();
      const y = el.getBoundingClientRect().top;
      still = last !== null && Math.abs(y - last) < 0.5 ? still + 1 : 0;
      last = y;
      if (still >= 3 || performance.now() - started > 900) resolve();
      else frame(tick);
    };
    frame(tick);
  });
}

const INTERACTIVE = 'a[href], button, input, select, textarea, [role="button"], [role="tab"], [tabindex]:not([tabindex="-1"])';
/** Buttons, links and fields on screen outside the section, so the avatar can stand clear of them. */
function controlsOnScreen(view, section) {
  const out = [];
  for (const el of document.querySelectorAll(INTERACTIVE)) {
    if (section?.contains(el) || el.closest('.sg-dock, .tg-bubble')) continue;
    const r = el.getBoundingClientRect();
    if (r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < view.h && r.left < view.w) out.push(r);
    if (out.length >= 400) break;
  }
  return out;
}

export const isTyping = (el) => Boolean(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)));

function useHidden() {
  return useSyncExternalStore(
    (fn) => { document.addEventListener('visibilitychange', fn); return () => document.removeEventListener('visibilitychange', fn); },
    () => document.visibilityState === 'hidden',
  );
}

/** Holds the per-user lock while `wanted`, so one browser tab guides at a time. */
function useTourLock(userId, wanted) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!wanted || !userId) return undefined;
    const ac = new AbortController();
    let release = null;
    requestTourLock(userId, ac.signal)
      .then((r) => { if (ac.signal.aborted) r(); else { release = r; setHeld(true); } })
      .catch(() => {});
    return () => { ac.abort(); release?.(); setHeld(false); };
  }, [userId, wanted]);
  return held && wanted;
}

/**
 * @param avatar  moveTo(offset, { home }), goHome(), perchAt(offset), act(action, mood): Sprig's body, from Sprig.jsx
 * @returns ui (what the overlay draws, or null), running, live (text for screen readers) and the controls
 */
export function useTour({ user, view, size, gap, reduced, chatOpen, avatar }) {
  const { pathname, search } = useLocation();
  const tab = tourTabFor(pathname, search);
  const userId = user?.id ?? null;

  /* ── Progress: loaded once, saved on every change, shared with other browser tabs ── */
  const [progress, setProgress] = useState(() => loadProgress(userId, user?.onboarding));
  const progressRef = useRef(progress);
  progressRef.current = progress;
  const saver = useMemo(() => (userId ? createSaver(userId) : null), [userId]);
  useEffect(() => {
    if (!saver) return undefined;
    const flush = () => saver.flush();
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); saver.flush(); };
  }, [saver]);

  const absorb = useCallback((incoming) => {
    const merged = mergeProgress(progressRef.current, incoming);
    if (sameProgress(merged, progressRef.current)) return;
    progressRef.current = merged;
    setProgress(merged);
  }, []);
  const serverCopy = user?.onboarding;
  useEffect(() => { if (serverCopy) absorb(cleanProgress(serverCopy)); }, [serverCopy, absorb]);
  useEffect(() => (userId ? watchProgress(userId, absorb) : undefined), [userId, absorb]);

  const update = useCallback((change, options) => {
    const next = change(progressRef.current);
    if (next === progressRef.current) return;
    const stored = saver ? saver.save(next, options) : next;
    progressRef.current = stored;
    setProgress(stored);
  }, [saver]);

  /* ── When to guide: this page has a tour, and nothing else needs the student ── */
  const hidden = useHidden();
  const want = userId && tab && !isFinished(progress) && !chatOpen && !hidden ? tab : null;
  const locked = useTourLock(userId, Boolean(want));

  const [ui, setUi] = useState(null);
  const uiRef = useRef(ui);
  uiRef.current = ui;
  const [running, setRunning] = useState(false);
  const [live, setLive] = useState('');
  const primaryRef = useRef(null);
  const ctl = useRef({ ac: null, run: null, index: 0, phase: 'idle', keepFocus: false });
  const env = useRef(null);
  env.current = { view, size, gap, reduced, avatar };

  // Every new step, stop or start cancels whatever was still on its way
  const cancel = useCallback(() => {
    const c = ctl.current;
    c.ac?.abort();
    c.ac = new AbortController();
    return c.ac.signal;
  }, []);

  const bubbleHasFocus = () => Boolean(document.activeElement?.closest?.('.tg-bubble'));

  /** Where the avatar should stand for a section, and the highlight around it. */
  const measure = useCallback((el) => {
    const r = visibleRect(el);
    if (!r) return null;
    const { view: v, size: s } = env.current;
    const target = padRect(r);
    const spot = placeAvatar({ target, view: v, size: s, obstacles: controlsOnScreen(v, el) });
    return { target, spot };
  }, []);

  const show = useCallback(async (index) => {
    const c = ctl.current;
    const run = c.run;
    if (!run) return;
    const signal = cancel();
    c.index = index;
    c.phase = 'moving';
    c.keepFocus = c.keepFocus || bubbleHasFocus();
    setUi(null);
    const step = run.steps[index];
    if (step.id === WELCOME.id) update(withStarted, { now: true });
    else update((p) => withStep(p, run.tab, step.id));

    const el = step.target ? findTarget(step.target) ?? (await waitForTarget(step.target, signal, 1500)) : null;
    if (signal.aborted) return;
    if (el) {
      await bringIntoView(el, env.current.reduced, signal);
      if (signal.aborted) return;
    }
    const { view: v, size: s, gap: g, avatar: body } = env.current;
    const home = homeBox(v, s, g);
    const placed = el ? measure(el) : null;
    const spot = placed?.spot ?? { x: home.left, y: home.top };
    await body.moveTo({ x: spot.x - home.left, y: spot.y - home.top }, { home: !placed });
    if (signal.aborted) return;

    const welcome = step.id === WELCOME.id;
    body.act(welcome ? 'wave' : 'point', welcome ? 'joy' : 'happy');
    c.phase = 'showing';
    setUi({
      key: `${run.tab}:${step.id}`,
      tab: run.tab,
      index,
      total: run.steps.length,
      step,
      el,
      target: placed?.target ?? null,
      avatar: box(spot.x, spot.y, s, s),
      focus: c.keepFocus || run.firstShow,
    });
    setLive(`${index + 1} of ${run.steps.length}. ${step.text}`);
    c.keepFocus = false;
    run.firstShow = false;
  }, [cancel, measure, update]);

  const stop = useCallback(() => {
    const c = ctl.current;
    if (c.phase === 'idle' || c.phase === 'finishing') return;
    cancel();
    c.run = null;
    c.phase = 'idle';
    setUi(null);
    setRunning(false);
    env.current.avatar.goHome();
  }, [cancel]);

  const start = useCallback(async (tabKey) => {
    const c = ctl.current;
    const signal = cancel();
    const tour = TOURS[tabKey];
    if (!tour || isTabDone(progressRef.current, tabKey) || isFinished(progressRef.current)) return;
    c.phase = 'waiting';
    const first = tour.steps.find((s) => !s.optional) ?? tour.steps[0];
    const el = await waitForTarget(first.target, signal);
    if (!el || signal.aborted) return;
    await pause(400, signal); // let the page finish loading its data
    if (signal.aborted) return;
    const steps = tour.steps.filter((s) => !s.optional || findTarget(s.target));
    const p = progressRef.current;
    const welcome = !p.startedAt;
    c.run = { tab: tabKey, steps: welcome ? [WELCOME, ...steps] : steps, firstShow: true };
    setRunning(true);
    show(welcome ? 0 : resumeAt(steps, p.tabs[tabKey]?.step));
  }, [cancel, show]);

  // One tour at a time: the open page's, once this browser tab holds the lock
  useEffect(() => {
    if (!want || !locked) return undefined;
    start(want);
    return () => stop();
  }, [want, locked, start, stop]);

  const finish = useCallback(async () => {
    const c = ctl.current;
    const run = c.run;
    if (!run) return;
    const signal = cancel();
    c.run = null;
    c.phase = 'finishing';
    setUi(null);
    setRunning(false);
    update((p) => withTabDone(p, run.tab, TOUR_KEYS), { now: true });
    const all = Boolean(progressRef.current.completedAt);
    setLive(all ? 'That was the last page. You’ve seen all of StudyFlow!' : `${TOURS[run.tab].label} tour complete.`);
    await env.current.avatar.goHome();
    if (signal.aborted) return;
    c.phase = 'idle';
    env.current.avatar.act('hop', 'joy');
  }, [cancel, update]);

  const next = useCallback(() => {
    const c = ctl.current;
    if (!c.run) return;
    if (c.index + 1 >= c.run.steps.length) finish();
    else show(c.index + 1);
  }, [finish, show]);

  const prev = useCallback(() => {
    const c = ctl.current;
    if (c.run && c.index > 0) show(c.index - 1);
  }, [show]);

  const skip = useCallback(() => {
    const c = ctl.current;
    cancel();
    c.run = null;
    c.phase = 'idle';
    setUi(null);
    setRunning(false);
    update(withSkipped, { now: true });
    setLive('Tutorial skipped. It won’t open on its own again.');
    env.current.avatar.goHome();
  }, [cancel, update]);

  /* ── Keep the avatar, bubble and highlight with the section while the page scrolls or resizes ── */
  const shownKey = ui?.key;
  const shownEl = ui?.el;
  useEffect(() => {
    if (!shownKey || !shownEl) return undefined;
    let id = 0;
    // Moves with the section by the same distance, so it never jumps to another side
    const follow = () => {
      id = 0;
      const u = uiRef.current;
      if (ctl.current.phase !== 'showing' || u?.key !== shownKey || !u.target) return;
      const r = visibleRect(shownEl);
      if (!r) return;
      const target = padRect(r);
      const dx = target.left - u.target.left;
      const dy = target.top - u.target.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
      const { view: v, size: s, gap: g, avatar: body } = env.current;
      const x = clamp(u.avatar.left + dx, 8, v.w - s - 8);
      const y = clamp(u.avatar.top + dy, 8, v.h - s - 8);
      const home = homeBox(v, s, g);
      body.perchAt({ x: x - home.left, y: y - home.top });
      setUi({ ...u, target, avatar: box(x, y, s, s) });
    };
    const onScroll = () => { if (!id) id = frame(follow); };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => { window.removeEventListener('scroll', onScroll, { capture: true }); cancelFrame(id); };
  }, [shownKey, shownEl]);

  // A new window size: stand somewhere that fits it
  const sized = useRef(null);
  useEffect(() => {
    const before = sized.current;
    sized.current = { w: view.w, h: view.h, size };
    const u = uiRef.current;
    if (!before || ctl.current.phase !== 'showing' || !u?.el) return;
    if (before.w === view.w && before.h === view.h && before.size === size) return;
    const placed = measure(u.el);
    if (!placed) return;
    const home = homeBox(view, size, gap);
    env.current.avatar.perchAt({ x: placed.spot.x - home.left, y: placed.spot.y - home.top });
    setUi({ ...u, target: placed.target, avatar: box(placed.spot.x, placed.spot.y, size, size) });
  }, [view.w, view.h, size, gap, measure]);

  /** A click on the avatar during a tour leads to the bubble instead of the chat. */
  const focusBubble = useCallback(() => primaryRef.current?.focus({ preventScroll: true }), []);

  return { ui, running, live, primaryRef, next, prev, skip, focusBubble };
}
