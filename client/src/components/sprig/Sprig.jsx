import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { useAuth } from '../../auth.jsx';
import Companion from '../tree/Companion.jsx';
import { newsBetween, useOverview, useTasks } from '../tree/useGame.js';
import {
  ACTION_MS, REACTIONS, clampOffset, dockSize, finishedTasks, isDrag, isStudyPage, moodFor, pickOther, reactionsFor,
} from './behavior.js';
import { STATE, boundsFor, createMotion, dragTo, grab, jumpPhase, land, launch, release, step } from './motion.js';
import Parachute, { chuteFrame } from './Parachute.jsx';
import { JUMP, RETRY_MS, canJump, jumpHeight, nextJumpDelay } from './parachute.js';
import SprigChat from './SprigChat.jsx';
import { adoptChatOwner, closeChat, onSprig, publishLive, resetLive, tellSprig, toggleChat, useChat, useFloating } from './store.js';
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
 * dragged anywhere and then bounces back home along a fading sine wave, and
 * now and then, when nothing else is going on, takes a little parachute jump.
 * Its corner never changes: every movement is a passing transform. A click
 * opens the chat above it. The parachute belongs to this corner companion
 * only; the My Tree character and the previews never jump.
 */
function Stage({ overview, tasks }) {
  const qc = useQueryClient();
  const { pathname } = useLocation();
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const view = useViewport();
  const chat = useChat();
  const { size, gap } = dockSize(view.w);
  const form = overview.companion.form;
  const name = overview.profile.companionName;
  const { equipped } = overview;
  const art = Math.max(1, Math.round(size / 32)) * 32;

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

  const motion = useRef(null);
  if (!motion.current) motion.current = createMotion(performance.now());
  const runNext = useCallback(() => {
    // Reactions wait while a parachute jump is on its way home, then play one at a time
    if (busy.current || jumpPhase(motion.current) !== JUMP.IDLE) return;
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
    land(motion.current); // anything Sprig needs to say comes first: a jump in the air glides home
    runNext();
  }, [runNext]);

  useEffect(() => {
    const t = timers.current;
    const off = onSprig((type) => {
      if (type === 'poke') react({ kind: 'hello', text: `Hi! I’m ${name}.` });
      if (type === 'open') react({ kind: 'open' });
      if (type === 'reply') react({ kind: 'reply' });
      if (type === 'sent') react({ kind: 'sent' });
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

  /* ── Motion: one loop, one spring model (motion.js) for floating, dragging and the way home ── */
  const mover = useRef(null);
  const sprite = useRef(null);
  const figure = useRef(null);
  const chute = useRef(null);
  const pointer = useRef(null);
  const [phase, setPhase] = useState(STATE.IDLE); // changes only between states, never per frame
  const [jump, setJump] = useState(JUMP.IDLE);
  const [chuteOn, setChuteOn] = useState(false);
  const jumpNow = useRef({ phase: JUMP.IDLE, chute: false });
  const shown = useRef(STATE.IDLE);
  const home = useRef(() => {});
  home.current = runNext;
  const limits = useRef({ view, size, gap });
  limits.current = { view, size, gap };
  const relax = useRef(() => {});
  relax.current = () => { if (!busy.current) set({ mood: moodFor({ tasks: state.current.tasks }) }); };

  useEffect(() => {
    let id = 0;
    let blinkAt = performance.now() + 2500;
    const tick = () => {
      const now = performance.now(); // the same clock as every pointer event
      const m = motion.current;
      // Compared with what was last shown, so changes made outside the loop (a jump starting, a jump cut short) count too
      const before = shown.current;
      const { view: v, size: s, gap: g } = limits.current;
      const at = step(m, now, { reduced, bounds: boundsFor(v, { size: s, gap: g }) });
      if (at.state !== before) {
        shown.current = at.state;
        setPhase(at.state);
        if (at.state === STATE.IDLE) {
          relax.current(); // home again: back to its usual face
          home.current(); // and anything that waited for a jump to finish
        }
      }
      if (at.jump !== jumpNow.current.phase) { jumpNow.current.phase = at.jump; setJump(at.jump); }
      const open = at.canopy > 0.001;
      if (open !== jumpNow.current.chute) { jumpNow.current.chute = open; setChuteOn(open); }
      const el = mover.current;
      if (el) el.style.transform = `translate3d(${at.x.toFixed(2)}px, ${at.y.toFixed(2)}px, 0) rotate(${at.r.toFixed(2)}deg)`;
      // The parachute and the squash of a jump: only this corner companion's own drawing
      const c = chute.current;
      if (c && open) {
        const f = chuteFrame(at);
        c.setAttribute('transform', f.transform);
        c.setAttribute('opacity', f.opacity);
      }
      const fig = figure.current;
      if (fig) {
        const squash = at.sx === 1 && at.sy === 1 ? '' : `scale(${at.sx.toFixed(3)}, ${at.sy.toFixed(3)})`;
        if (fig.style.transform !== squash) fig.style.transform = squash;
      }
      const sp = sprite.current;
      // Eyes follow the pointer
      if (sp && pointer.current && !reduced) {
        const box = sp.getBoundingClientRect();
        const dx = pointer.current.x - (box.left + box.width / 2);
        const dy = pointer.current.y - (box.top + box.height * 0.45);
        const d = Math.hypot(dx, dy) || 1;
        // Whole art pixels only, so the eyes stay crisp
        sp.style.setProperty('--look-x', `${Math.round((dx / d) * Math.min(1, d / 160) * 1.4)}px`);
        sp.style.setProperty('--look-y', `${Math.round((dy / d) * Math.min(1, d / 160))}px`);
        pointer.current = null;
      }
      // Blinks now and then, at uneven times, sometimes twice
      if (sp && !reduced && now >= blinkAt) {
        const twice = Math.random() < 0.18;
        sp.setAttribute('data-blink', '');
        setTimeout(() => sp.removeAttribute('data-blink'), 130);
        if (twice) {
          setTimeout(() => sp.setAttribute('data-blink', ''), 260);
          setTimeout(() => sp.removeAttribute('data-blink'), 390);
        }
        blinkAt = now + 2600 + Math.random() * 4200;
      }
      id = frame(tick);
    };
    id = frame(tick);
    const onMove = (e) => { pointer.current = { x: e.clientX, y: e.clientY }; };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => { cancelFrame(id); window.removeEventListener('pointermove', onMove); };
  }, [reduced]);

  /* ── Click or drag ── */
  const press = useRef(null);
  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault(); // no text selection, no page drag, no scroll on touch
    e.currentTarget.setPointerCapture?.(e.pointerId);
    press.current = { x: e.clientX, y: e.clientY, base: null, moved: false, id: e.pointerId };
  };
  const onPointerMove = (e) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (!p.moved && !isDrag(dx, dy)) return; // a small wobble of the finger is still a click
    const m = motion.current;
    if (!p.moved) {
      p.moved = true;
      // Picked up exactly where it is drawn, even mid-float or on its way home
      p.base = grab(m, reduced);
      setPhase(STATE.DRAGGING);
      if (!busy.current) set({ mood: 'excited' });
    }
    const { view: v, size: s, gap: g } = limits.current;
    dragTo(m, clampOffset({ x: p.base.x + dx, y: p.base.y + dy }, v, { size: s, gap: g }));
  };
  const letGo = () => {
    // A drag never opens the chat; the corner stays home and nothing is saved
    release(motion.current, reduced);
    setPhase(motion.current.state);
  };
  const onPointerUp = (e) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    if (p.moved) {
      letGo();
      return;
    }
    if (!chat.open) react({ kind: 'open' });
    toggleChat();
  };
  const onPointerCancel = () => {
    const moved = press.current?.moved;
    press.current = null;
    if (moved) letGo();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!chat.open) react({ kind: 'open' });
      toggleChat();
    }
  };

  /* ── Now and then, a parachute jump (parachute.js): never while chatting, dragged, reacting or talking ── */
  const chatOpen = useRef(chat.open);
  chatOpen.current = chat.open;
  const talking = useRef(false);
  talking.current = Boolean(look.bubble);
  useEffect(() => {
    if (reduced) return undefined;
    let t;
    const plan = (ms) => { t = setTimeout(tryJump, ms); };
    const tryJump = () => {
      const m = motion.current;
      const { view: v, size: s, gap: g } = limits.current;
      const height = jumpHeight(v, { size: s, gap: g });
      const ok = canJump({
        idle: m.state === STATE.IDLE, chatOpen: chatOpen.current, busy: busy.current || queue.current.length > 0,
        pressed: Boolean(press.current), hidden: document.hidden, reduced, talking: talking.current, height,
      });
      if (ok && launch(m, { height, size: s }, reduced)) plan(nextJumpDelay(false));
      else plan(RETRY_MS);
    };
    plan(nextJumpDelay(true));
    return () => clearTimeout(t);
  }, [reduced]);
  // The chat opening (from anywhere) brings a jumping Sprig straight home
  useEffect(() => {
    if (chat.open) land(motion.current);
  }, [chat.open]);

  // Leave room under the page content, so the last buttons can scroll clear of Sprig
  useEffect(() => {
    const main = document.querySelector('main');
    if (!main) return undefined;
    main.style.setProperty('--sg-room', `${size + gap + 12}px`);
    main.classList.add('sg-room');
    return () => main.classList.remove('sg-room');
  }, [size, gap]);

  const moving = phase === STATE.DRAGGING ? 'drag' : phase === STATE.IDLE ? null : phase === STATE.PARACHUTE ? 'jump' : 'return';
  const jumping = jump !== JUMP.IDLE;
  return (
    <div
      className={clsx('sg-dock no-print', moving && `sg-${moving}`)} data-state={phase} data-jump={jumping ? jump : undefined}
      style={{ right: gap, bottom: gap, width: size, height: size }} data-testid="sprig"
    >
        <div ref={mover} className="sg-mover">
          <div
            ref={sprite}
            role="button"
            tabIndex={0}
            aria-expanded={chat.open}
            aria-label={`${name}, your StudyFlow assistant. Press Enter to ${chat.open ? 'close' : 'open'} the chat.`}
            title={`${name} · click to chat, drag to play`}
            className="sg-sprite"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onKeyDown={onKeyDown}
          >
            {/* The 32-pixel art drawn at a whole number of screen pixels per art pixel, so it stays sharp */}
            <svg viewBox="-24 -46.5 48 48" width={art} height={art} style={{ margin: (size - art) / 2 }} className="sg-figure" aria-hidden>
              {chuteOn && <Parachute ref={chute} />}
              <g ref={figure} className="sg-squash">
                <Companion
                  form={look.form ?? form} accessory={equipped.accessory} outfit={equipped.outfit} hair={equipped.hair}
                  mood={jumping && !look.action ? 'excited' : look.mood} action={look.action} actionId={look.actionId}
                />
              </g>
              {look.burst && <Burst key={look.burst.id} kind={look.burst.kind} />}
            </svg>
          </div>
          {look.bubble && !chat.open && !moving && (
            <div className="sg-bubble" role="status">{look.bubble}</div>
          )}
        </div>
    </div>
  );
}

/**
 * When the floating companion is switched off, a small still button keeps its
 * place in the corner, so the chat is always one click away.
 */
function CornerButton({ name, form, equipped, gap }) {
  const chat = useChat();
  return (
    <button
      type="button" className="sg-mini no-print" data-testid="sprig-mini" style={{ right: gap, bottom: gap }}
      aria-expanded={chat.open} aria-label={`${name}, your StudyFlow assistant. ${chat.open ? 'Close' : 'Open'} the chat.`} title={`Chat with ${name}`}
      onClick={() => { if (!chat.open) tellSprig('open'); toggleChat(); }}
    >
      {/* Head and shoulders: 20 art pixels on 40 screen pixels */}
      <svg viewBox="-15 -46.5 30 30" width="40" height="40" aria-hidden>
        <Companion form={form} accessory={equipped.accessory} outfit={equipped.outfit} hair={equipped.hair} />
      </svg>
    </button>
  );
}

const MINI = 48;

/**
 * The companion in the corner of every page and its chat. Only this corner
 * companion opens the chat: every other picture of it is just a picture.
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
    document.querySelector('[data-testid="sprig"] .sg-sprite, [data-testid="sprig-mini"]')?.focus();
  };
  return (
    <>
      {chat.open && (
        <SprigChat
          name={data.profile.companionName} level={data.level.level} formName={data.companion.formName} form={data.companion.form} equipped={data.equipped}
          right={gap} bottom={gap + (floating ? size : MINI) + 12} onClose={close}
        />
      )}
      {floating
        ? <Stage overview={data} tasks={tasks.data?.tasks} />
        : <CornerButton name={data.profile.companionName} form={data.companion.form} equipped={data.equipped} gap={gap} />}
    </>
  );
}
