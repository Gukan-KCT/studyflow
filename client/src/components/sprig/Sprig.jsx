import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { useAuth } from '../../auth.jsx';
import Companion from '../tree/Companion.jsx';
import { newsBetween, useOverview, useTasks } from '../tree/useGame.js';
import {
  ACTION_MS, REACTIONS, bounceBack, clampOffset, dockSize, finishedTasks, isDrag, isStudyPage, moodFor, pickOther, reactionsFor,
} from './behavior.js';
import SprigChat from './SprigChat.jsx';
import { poseOf, travelMs } from '../guide/motion.js';
import { useTour } from '../guide/useTour.js';
import TourOverlay from '../guide/TourOverlay.jsx';
import { adoptChatOwner, closeChat, onSprig, publishLive, resetLive, toggleChat, useChat, useFloating } from './store.js';
import './sprig.css';

function useMedia(query) {
  return useSyncExternalStore(
    (fn) => { const m = window.matchMedia?.(query); m?.addEventListener?.('change', fn); return () => m?.removeEventListener?.('change', fn); },
    () => window.matchMedia?.(query).matches === true,
  );
}

function useViewport() {
  const read = () => ({ w: window.innerWidth, h: window.innerHeight });
  const [view, setView] = useState(read);
  useEffect(() => {
    const on = () => setView(read());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return view;
}

const frame = (fn) => (window.requestAnimationFrame ? window.requestAnimationFrame(fn) : setTimeout(fn, 16));
const cancelFrame = (id) => (window.cancelAnimationFrame ? window.cancelAnimationFrame(id) : clearTimeout(id));

const SHAPES = {
  heart: { path: 'M0 3C-6 -1 -4 -6 0 -3C4 -6 6 -1 0 3Z', colors: ['#ff7d9c', '#ff9db4'], n: 6 },
  star: { path: 'M0 -5L1.4 -1.4L5 0L1.4 1.4L0 5L-1.4 1.4L-5 0L-1.4 -1.4Z', colors: ['#ffd75a', '#fff0b0', '#8fb8ff'], n: 9 },
  leaf: { path: 'M0 5C-5 1 -4 -5 0 -6C4 -5 5 1 0 5Z', colors: ['var(--sg-leaf, #4fa05e)', 'var(--sg-body, #7fcf9a)', '#ffd75a'], n: 14 },
  confetti: { path: 'M-2 -3H2V3H-2Z', colors: ['#ffd75a', '#ff8fb1', '#7ee0a8', '#8fb8ff'], n: 14 },
};
function Burst({ kind }) {
  const { path, colors, n } = SHAPES[kind];
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2 + (i % 3) * 0.2;
    const d = 26 + ((i * 7) % 5) * 5;
    return (
      <g key={i} className="sg-bit" style={{ '--tx': `${Math.cos(a) * d}px`, '--ty': `${Math.sin(a) * d - 8}px`, animationDelay: `${(i % 4) * 60}ms` }}>
        <path d={path} fill={colors[i % colors.length]} transform={`translate(0 -18) rotate(${i * 37}) scale(0.8)`} />
      </g>
    );
  });
}

const BUBBLE_MS = 4200;

/**
 * Sprig in the bottom-right corner of every page: it floats gently, can be
 * dragged anywhere and then bounces back home along a fading sine wave. Its
 * corner never changes. A click opens the chat above it.
 *
 * It is also the first-run guide (components/guide): on a page the student has not
 * toured yet it walks to each section in turn and explains it, then comes home.
 */
function Stage({ overview, tasks, user }) {
  const qc = useQueryClient();
  const { pathname } = useLocation();
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const view = useViewport();
  const chat = useChat();
  const { size, gap } = dockSize(view.w);
  const form = overview.companion.form;
  const name = overview.profile.companionName;

  /* ── Reactions: one at a time, then still again ── */
  const [look, setLook] = useState({ mood: 'happy', action: null, actionId: 0, bubble: null, burst: null });
  const queue = useRef([]);
  const busy = useRef(false);
  const timers = useRef(new Set());
  const lastLine = useRef({});
  const after = (ms, fn) => { const t = setTimeout(() => { timers.current.delete(t); fn(); }, ms); timers.current.add(t); };
  const state = useRef({});
  state.current = { reduced, form, tasks };

  const set = useCallback((patch) => {
    setLook((v) => ({ ...v, ...patch }));
    const shared = Object.fromEntries(['mood', 'action', 'actionId', 'form'].filter((k) => k in patch).map((k) => [k, patch[k]]));
    if (Object.keys(shared).length) publishLive(shared);
  }, []);

  const runNext = useCallback(() => {
    if (busy.current) return;
    queue.current.sort((a, b) => (REACTIONS[b.kind]?.priority ?? 0) - (REACTIONS[a.kind]?.priority ?? 0));
    const r = queue.current.shift();
    if (!r) return;
    const spec = REACTIONS[r.kind] ?? REACTIONS.hello;
    const lines = spec.lines ?? [];
    const line = r.text ?? (lines.length ? pickOther(lines, lastLine.current[r.kind], Math.random) : null);
    lastLine.current[r.kind] = line;
    busy.current = true;
    const { reduced: still, form: current } = state.current;
    const action = still ? null : spec.action;
    const ms = action ? ACTION_MS[action] : 600;
    set({
      mood: spec.mood, action, actionId: Date.now(), bubble: line,
      burst: still || !spec.burst ? null : { kind: spec.burst, id: Date.now() },
      ...(r.kind === 'evolve' ? { form: current } : {}),
    });
    after(ms, () => {
      set({ action: null, mood: moodFor({ tasks: state.current.tasks }), burst: null });
      busy.current = false;
      runNext();
    });
    if (line) after(Math.max(ms, BUBBLE_MS), () => setLook((v) => (v.bubble === line ? { ...v, bubble: null } : v)));
  }, [set]);

  const react = useCallback((r) => {
    if (!REACTIONS[r.kind] || queue.current.some((q) => q.kind === r.kind)) return;
    queue.current.push(r);
    runNext();
  }, [runNext]);

  useEffect(() => {
    const t = timers.current;
    const off = onSprig((type) => {
      if (type === 'poke') react({ kind: 'hello', text: `Hi! I’m ${name}.` });
      if (type === 'open') react({ kind: 'open' });
      if (type === 'reply') react({ kind: 'reply' });
      if (type === 'quiz') {
        react({ kind: 'quiz' });
        qc.invalidateQueries({ queryKey: ['game'] }); // the quiz earned XP
      }
    });
    return () => { off(); t.forEach(clearTimeout); t.clear(); resetLive(); };
  }, [qc, react, name]);

  // Say hello once, a moment after arriving
  const here = useRef(pathname);
  here.current = pathname;
  useEffect(() => {
    const t = setTimeout(() => react({ kind: isStudyPage(here.current) ? 'study' : 'hello' }), 900);
    return () => clearTimeout(t);
  }, [react]);

  // A task was ticked off; with the last one the list is empty
  const lastTasks = useRef(null);
  useEffect(() => {
    const done = finishedTasks(lastTasks.current, tasks);
    if (tasks) lastTasks.current = tasks;
    if (done.length === 0) return;
    react({ kind: 'task' });
    if (!tasks.some((t) => t.status === 'PENDING')) react({ kind: 'free' });
  }, [tasks, react]);

  // XP, milestones, achievements, levels and new forms
  const lastOverview = useRef(null);
  useEffect(() => {
    const before = lastOverview.current;
    lastOverview.current = overview;
    if (!before) return;
    const changed = before.companion.form !== overview.companion.form ? overview.companion.formName : null;
    for (const r of reactionsFor(newsBetween(before, overview), changed)) react(r);
  }, [overview, react]);

  // XP earned on other pages shows up here
  useEffect(() => {
    const query = qc.getQueryState(['game', 'overview']);
    if (query && Date.now() - query.dataUpdatedAt > 30_000) qc.invalidateQueries({ queryKey: ['game', 'overview'] });
  }, [pathname, qc]);

  /* ── Motion: one animation loop for floating, dragging, the way home and the guide's walks ── */
  const mover = useRef(null);
  const sprite = useRef(null);
  const motion = useRef({ mode: 'idle', drag: { x: 0, y: 0 }, drop: null, releasedAt: 0, idleSince: 0, pointer: null, travel: null, perch: null });
  const [moving, setMoving] = useState(null); // null | 'drag' | 'return' | 'travel'
  const limits = useRef({ view, size, gap });
  limits.current = { view, size, gap };
  const trip = useRef(null); // the guide's walk under way: { to, home, done: [resolve] }

  useEffect(() => {
    let id = 0;
    const tick = () => {
      const now = performance.now(); // the same clock as the release time
      const m = motion.current;
      const pose = poseOf(m, now, { reduced });
      const { x, y, squash } = pose;
      if (m.mode === 'return' && pose.phase === 'done') {
        m.mode = 'idle';
        m.idleSince = now;
        setMoving(null);
      } else if (m.mode === 'travel' && pose.done) {
        const { to, home } = m.travel;
        m.travel = null;
        m.mode = home ? 'idle' : 'perch';
        m.perch = home ? null : to;
        m.idleSince = now;
        setMoving(null);
        const arrived = trip.current;
        trip.current = null;
        arrived?.done.forEach((fn) => fn());
      }
      const el = mover.current;
      if (el) el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${(1 + squash * 0.06).toFixed(3)}, ${(1 - squash * 0.06).toFixed(3)})`;
      // Eyes follow the pointer
      const s = sprite.current;
      if (s && m.pointer && !reduced) {
        const box = s.getBoundingClientRect();
        const dx = m.pointer.x - (box.left + box.width / 2);
        const dy = m.pointer.y - (box.top + box.height * 0.45);
        const d = Math.hypot(dx, dy) || 1;
        s.style.setProperty('--look-x', `${((dx / d) * Math.min(1, d / 160) * 1.4).toFixed(2)}px`);
        s.style.setProperty('--look-y', `${((dy / d) * Math.min(1, d / 160)).toFixed(2)}px`);
        m.pointer = null;
      }
      id = frame(tick);
    };
    id = frame(tick);
    const onMove = (e) => { motion.current.pointer = { x: e.clientX, y: e.clientY }; };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => { cancelFrame(id); window.removeEventListener('pointermove', onMove); };
  }, [reduced]);

  /* ── The guide's hold on Sprig: walk somewhere, stay there, come home, act ── */
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const avatar = useMemo(() => {
    const endTrip = () => { const t = trip.current; trip.current = null; t?.done.forEach((fn) => fn()); };
    const moveTo = (to, { home = false } = {}) => new Promise((resolve) => {
      const m = motion.current;
      const t = trip.current;
      // Already on the way there: arrive together
      if (t && t.home === home && Math.hypot(t.to.x - to.x, t.to.y - to.y) < 1) { t.done.push(resolve); return; }
      const now = performance.now();
      const from = poseOf(m, now, { reduced: reducedRef.current });
      endTrip(); // a walk somewhere else is over
      const distance = Math.hypot(to.x - from.x, to.y - from.y);
      const resting = home ? m.mode === 'idle' : m.mode === 'perch';
      if (distance < 1 && resting) { resolve(); return; }
      m.travel = { from: { x: from.x, y: from.y }, to: { ...to }, start: now, ms: reducedRef.current ? 0 : travelMs(distance), home };
      m.mode = 'travel';
      trip.current = { to: { ...to }, home, done: [resolve] };
      setMoving('travel');
    });
    return {
      moveTo,
      goHome: () => moveTo({ x: 0, y: 0 }, { home: true }),
      /** Stand at a new spot straight away (the page scrolled under it). */
      perchAt(to) {
        const m = motion.current;
        if (m.mode === 'travel') {
          m.travel.to = { ...to };
          if (trip.current) trip.current.to = { ...to };
        } else if (m.mode === 'perch') {
          m.perch = { ...to };
        }
      },
      act(action, mood) {
        const still = reducedRef.current;
        set({ mood, action: still ? null : action, actionId: Date.now() });
        if (!still) after(ACTION_MS[action] ?? 600, () => setLook((v) => (v.action === action ? { ...v, action: null } : v)));
      },
    };
    // `set` is stable and `after` only uses refs, so the body is made once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set]);
  const tour = useTour({ user, view, size, gap, reduced, chatOpen: chat.open, avatar });

  /* ── Click or drag ── */
  const press = useRef(null);
  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (tour.running) {
      // During a tour the avatar is the guide: a click leads to its bubble, never the chat
      e.preventDefault();
      tour.focusBubble();
      return;
    }
    e.preventDefault(); // no text selection, no page drag, no scroll on touch
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const m = motion.current;
    // Grabbed on the way home: carry on from where it is now
    const start = m.mode === 'return' ? bounceBack(m.drop, performance.now() - m.releasedAt, { reduced }) : { x: 0, y: 0 };
    press.current = { x: e.clientX, y: e.clientY, start: { x: start.x, y: start.y }, moved: false, id: e.pointerId };
  };
  const onPointerMove = (e) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (!p.moved && !isDrag(dx, dy)) return;
    if (!p.moved) {
      p.moved = true;
      motion.current.mode = 'drag';
      setMoving('drag');
    }
    const { view: v, size: s, gap: g } = limits.current;
    motion.current.drag = clampOffset({ x: p.start.x + dx, y: p.start.y + dy }, v, { size: s, gap: g });
  };
  const onPointerUp = (e) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    if (p.moved) {
      // A drag never opens the chat; the corner stays the home, nothing is saved
      const m = motion.current;
      if (m.mode !== 'drag') return; // the guide took over meanwhile
      m.drop = { ...m.drag };
      m.releasedAt = performance.now();
      m.mode = 'return';
      setMoving('return');
      return;
    }
    if (!chat.open) react({ kind: 'open' });
    toggleChat();
  };
  const onPointerCancel = () => {
    if (!press.current?.moved) { press.current = null; return; }
    press.current = null;
    const m = motion.current;
    if (m.mode !== 'drag') return;
    m.drop = { ...m.drag };
    m.releasedAt = performance.now();
    m.mode = 'return';
    setMoving('return');
  };
  const onKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (tour.running) { tour.focusBubble(); return; }
      if (!chat.open) react({ kind: 'open' });
      toggleChat();
    }
  };

  // Leave room under the page content, so the last buttons can scroll clear of Sprig
  useEffect(() => {
    const main = document.querySelector('main');
    if (!main) return undefined;
    main.style.setProperty('--sg-room', `${size + gap + 12}px`);
    main.classList.add('sg-room');
    return () => main.classList.remove('sg-room');
  }, [size, gap]);

  return (
    <>
    <div className={clsx('sg-dock no-print', moving && `sg-${moving}`)} style={{ right: gap, bottom: gap, width: size, height: size }} data-testid="sprig">
        <div ref={mover} className="sg-mover">
          <div
            ref={sprite}
            role="button"
            tabIndex={0}
            aria-expanded={chat.open}
            aria-label={tour.running
              ? `${name}, your StudyFlow guide. Press Enter to go to the tour.`
              : `${name}, your StudyFlow assistant. Press Enter to ${chat.open ? 'close' : 'open'} the chat.`}
            title={tour.running ? `${name} · showing you around` : `${name} · click to chat, drag to play`}
            className="sg-sprite"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onKeyDown={onKeyDown}
          >
            <svg viewBox="-24 -46 48 48" width={size} height={size} className="sg-figure" aria-hidden>
              <Companion form={look.form ?? form} accessory={overview.equipped.accessory} mood={look.mood} action={look.action} actionId={look.actionId} />
              {look.burst && <Burst key={look.burst.id} kind={look.burst.kind} />}
            </svg>
          </div>
          {look.bubble && !chat.open && !moving && !tour.running && (
            <div className="sg-bubble" role="status">{look.bubble}</div>
          )}
        </div>
    </div>
    <TourOverlay tour={tour} view={view} name={name} reduced={reduced} />
    </>
  );
}

/**
 * The companion in the corner of every page (unless switched off in the
 * Companion settings) and its chat, which also opens from My Tree.
 */
export default function Sprig() {
  const { user } = useAuth() ?? {};
  adoptChatOwner(user?.id ?? user?.email ?? null);
  const overview = useOverview();
  const tasks = useTasks();
  const floating = useFloating();
  const chat = useChat();
  const view = useViewport();
  const data = overview.data;
  if (!data) return null;
  const { size, gap } = dockSize(view.w);
  const close = () => {
    closeChat();
    document.querySelector('[data-testid="sprig"] .sg-sprite')?.focus();
  };
  return (
    <>
      {chat.open && (
        <SprigChat
          name={data.profile.companionName} level={data.level.level} formName={data.companion.formName} form={data.companion.form}
          right={gap} bottom={floating ? gap + size + 12 : gap} onClose={close}
        />
      )}
      {floating && <Stage key={user?.id ?? 'guest'} overview={data} tasks={tasks.data?.tasks} user={user} />}
    </>
  );
}
