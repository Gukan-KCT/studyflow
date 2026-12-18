import { Component, createRef, useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { prefersReducedMotion } from '../dashboard/motion.jsx';
import { ACTION_MS, pickOther } from '../sprig/behavior.js';
import { GREETING, IDLE_MOVES, idleLinesFor, reactionsFor, sceneEvents } from './sceneBuddy.js';

/**
 * The overview this scene last reacted to, kept while the student moves
 * between tabs (and cleared with the rest of the cache on sign-out).
 */
const SEEN = ['tree-buddy-seen'];
const remember = (qc, overview) => {
  qc.setQueryDefaults(SEEN, { gcTime: Infinity });
  qc.setQueryData(SEEN, overview);
};

/**
 * Called by the My Tree page: the first overview of a visit is what the
 * scene compares against when the student opens it after working on
 * another tab, so that progress is celebrated too.
 */
export function useSceneBaseline(overview) {
  const qc = useQueryClient();
  useEffect(() => {
    if (overview && qc.getQueryData(SEEN) === undefined) remember(qc, overview);
  }, [overview, qc]);
}
const BUBBLE_MS = 4600;
const FADE_MS = 320;
const IDLE_MIN = 10_000;
const IDLE_SPREAD = 7_000;
// A move counts as over a little after its animation has fully played, then the character settles
const MOVE_PAD = 120;
const SETTLE_MS = 380;

/**
 * The character inside the My Tree scene: greets on arrival, floats, dances a
 * little now and then, and celebrates real progress, one reaction at a time.
 * Only the tree scene uses it, and it says everything in its own bubble.
 */
export function useSceneBuddy(overview, { enabled = true } = {}) {
  const qc = useQueryClient();
  // Progress made since this scene was last on screen (another tab, another page)
  const [initial] = useState(() => sceneEvents(qc.getQueryData(SEEN), overview));
  const [state, setState] = useState({ action: null, actionId: 0, mood: 'happy', bubble: null });
  const reduced = useRef(prefersReducedMotion());
  const timers = useRef(new Set());
  // Quiet-moment moves wait until the character is free; celebrations wait only for each other
  const busyUntil = useRef(0);
  const queueEnd = useRef(0);
  // Moves never cut each other off: the next one starts once this one is home
  const moveEnd = useRef(0);
  const moveId = useRef(0);
  const last = useRef(overview);
  const current = useRef(overview);
  current.current = overview;

  const after = useCallback((ms, fn) => {
    const t = setTimeout(() => { timers.current.delete(t); fn(); }, ms);
    timers.current.add(t);
  }, []);

  const say = useCallback((text, live) => {
    const id = `${Date.now()}-${Math.random()}`;
    setState((s) => ({ ...s, bubble: { id, text, live, leaving: false } }));
    busyUntil.current = Math.max(busyUntil.current, Date.now() + BUBBLE_MS + FADE_MS);
    after(BUBBLE_MS, () => setState((s) => (s.bubble?.id === id ? { ...s, bubble: { ...s.bubble, leaving: true } } : s)));
    after(BUBBLE_MS + FADE_MS, () => setState((s) => (s.bubble?.id === id ? { ...s, bubble: null } : s)));
  }, [after]);

  /**
   * One move. It is only ever a temporary animation that starts and ends at
   * home (see BuddyAnchor): no position is stored, so nothing can add up.
   */
  const play = useCallback((action, mood) => {
    const move = reduced.current ? null : action;
    const ms = move ? ACTION_MS[move] : 1200;
    const id = ++moveId.current;
    setState((s) => ({ ...s, action: move, mood, actionId: id }));
    const now = Date.now();
    moveEnd.current = move ? now + ms + MOVE_PAD + SETTLE_MS : now;
    busyUntil.current = Math.max(busyUntil.current, moveEnd.current, now + ms);
    after(move ? ms + MOVE_PAD : ms, () => setState((s) => (s.actionId === id ? { ...s, action: null, mood: 'happy' } : s)));
  }, [after]);

  /**
   * Real events, most important first. They cut a greeting or a quiet-moment
   * line short; each gets its whole message time, and a new batch waits for
   * the one before it, so two celebrations never overlap.
   */
  const celebrate = useCallback((events) => {
    let at = Math.max(Date.now(), queueEnd.current, moveEnd.current);
    for (const e of reactionsFor(events)) {
      after(at - Date.now(), () => { play(e.action, e.mood); say(e.text, true); });
      at += Math.max(reduced.current ? 1200 : ACTION_MS[e.action], BUBBLE_MS) + FADE_MS + 150;
    }
    queueEnd.current = at;
    busyUntil.current = Math.max(busyUntil.current, at);
  }, [after, play, say]);

  // Arrival: celebrate what happened since the last visit, or just say hello
  useEffect(() => {
    if (!enabled) return undefined;
    const pending = timers.current;
    after(500, () => {
      if (initial.length) celebrate(initial);
      else { play('wave', 'excited'); say(GREETING, true); }
    });
    return () => { for (const t of pending) clearTimeout(t); pending.clear(); };
  }, [enabled, initial, after, celebrate, play, say]);

  // New progress while the scene is open
  useEffect(() => {
    remember(qc, overview);
    const before = last.current;
    last.current = overview;
    if (!enabled) return;
    const events = sceneEvents(before, overview);
    if (events.length) celebrate(events);
  }, [overview, enabled, qc, celebrate]);

  // Quiet moments: a little dance, wave, hop or spin, and every other time a kind word
  useEffect(() => {
    if (!enabled) return undefined;
    let tick = 0;
    let lastMove = null;
    let lastLine = null;
    let t;
    const next = () => {
      t = setTimeout(() => {
        if (typeof document !== 'undefined' && !document.hidden && Date.now() >= busyUntil.current) {
          tick += 1;
          lastMove = pickOther(IDLE_MOVES, lastMove, Math.random);
          play(lastMove, 'happy');
          if (tick % 2 === 1) {
            lastLine = pickOther(idleLinesFor(current.current), lastLine, Math.random);
            say(lastLine, false);
          }
        }
        next();
      }, IDLE_MIN + Math.random() * IDLE_SPREAD);
    };
    next();
    return () => clearTimeout(t);
  }, [enabled, play, say]);

  return state;
}

/**
 * The speech bubble, placed over the character's head inside the scene. Its
 * parent is the scene's own box (position: relative, overflow: hidden), so it
 * can never reach the rest of the page.
 */
export function SceneBubble({ bubble }) {
  if (!bubble) return null;
  return (
    <div
      key={bubble.id} className="tr-bubble" data-leaving={bubble.leaving || undefined} data-testid="tree-bubble"
      role={bubble.live ? 'status' : undefined} aria-hidden={bubble.live ? undefined : true}
    >
      {bubble.text}
    </div>
  );
}

/** The character's home on the island, in scene units (the scene is 400 × 300). */
export const BUDDY_HOME = Object.freeze({ x: 62, y: 268 });
const RETURN_MS = 450;
// Eases out with a soft overshoot, so the character settles instead of stopping dead
const RETURN_EASE = 'cubic-bezier(0.22, 1.3, 0.45, 1)';
const SETTLE = [{ transform: 'none' }, { transform: 'scale(1.04, 0.95)', offset: 0.35 }, { transform: 'none' }];

/**
 * Holds the character at its home spot. The spot is fixed here and nothing
 * ever changes it: moves play inside as temporary animations that start and
 * end at home, and the gentle float resumes once a move is over. If a move
 * ends early or another replaces it half-way, the character glides back from
 * wherever it was instead of jumping; after every move it settles softly.
 */
export class BuddyAnchor extends Component {
  home = createRef();

  getSnapshotBeforeUpdate(prev) {
    if (prev.actionId === this.props.actionId && prev.action === this.props.action) return null;
    const body = this.home.current?.querySelector('.sg-body');
    const at = body ? getComputedStyle(body).transform : '';
    return { from: at && at !== 'none' ? at : null, ended: Boolean(prev.action) && !this.props.action };
  }

  componentDidUpdate(_prev, _state, snap) {
    const el = this.home.current;
    if (!snap || typeof el?.animate !== 'function' || prefersReducedMotion()) return;
    if (snap.from) el.animate([{ transform: snap.from }, { transform: 'none' }], { duration: RETURN_MS, easing: RETURN_EASE });
    else if (snap.ended) el.animate(SETTLE, { duration: SETTLE_MS, easing: 'ease-out' });
  }

  render() {
    const { action, children } = this.props;
    return (
      <g transform={`translate(${BUDDY_HOME.x} ${BUDDY_HOME.y})`} className="tr-anchor" data-testid="tree-buddy">
        <g className="tr-buddy" data-moving={action ? '' : undefined}>
          <g ref={this.home} className="tr-home">{children}</g>
        </g>
      </g>
    );
  }
}
