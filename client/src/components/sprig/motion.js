/*
 * How Sprig moves: one small physics model, stepped once per animation frame.
 *
 * Sprig's body is a point on a damped spring that chases a target. Because the
 * spring carries both position and velocity from frame to frame, every change
 * of state (grab, drag, release, the way home, settling, floating again)
 * continues smoothly from where and how fast Sprig already was: nothing jumps
 * or restarts. Offsets are px from the bottom-right anchor, so { 0, 0 } is home.
 *
 *   IDLE ──grab──▶ DRAGGING ──release──▶ RELEASED ──▶ RETURNING ──▶ SETTLING ──▶ IDLE
 *                      ▲                     │             │             │
 *                      └──────── grab ───────┴─────────────┴─────────────┘
 *
 *   IDLE ──launch──▶ PARACHUTE ──lands──▶ SETTLING ──▶ IDLE     (parachute.js draws the jump)
 *                        │ cut short (land): RETURNING from where it is; grab: DRAGGING
 *
 * Pure functions with no DOM, so the motion can be tested frame by frame.
 */

import { JUMP, jumpAt } from './parachute.js';

export const STATE = { IDLE: 'idle', DRAGGING: 'dragging', RELEASED: 'released', RETURNING: 'returning', SETTLING: 'settling', PARACHUTE: 'parachute' };

const TAU = Math.PI * 2;

/**
 * Floating while idle: a few slow sines with unrelated periods, so the motion
 * never visibly repeats. Mostly up and down (±4px), a little sideways (±1.6px)
 * and a slight sway (±1.5°).
 */
export function idlePose(ms) {
  const s = ms / 1000;
  return {
    x: 1.1 * Math.sin((TAU * s) / 7.3 + 0.6) + 0.5 * Math.sin((TAU * s) / 3.1 + 2.1),
    y: 2.9 * Math.sin((TAU * s) / 3.7) + 0.85 * Math.sin((TAU * s) / 5.9 + 1.2) + 0.3 * Math.sin((TAU * s) / 1.9 + 0.4),
    r: 1.05 * Math.sin((TAU * s) / 6.1 + 0.9) + 0.4 * Math.sin((TAU * s) / 2.7 + 2.4),
  };
}

/** Spring stiffness (per s²) and damping ratio for each state. */
const SPRING = {
  dragging: { k: 1100, zeta: 0.85 }, // follows the pointer closely, with a little weight
  released: { k: 110, zeta: 1 }, // drifts to a stop where it was let go
  returning: { k: 170, zeta: 0.66 }, // follows the way home, slightly springy
  settling: { k: 170, zeta: 0.66 }, // a small, fading overshoot at home
};
export const HOLD_MS = 280; // the pause where it was dropped
const FLOAT_IN_MS = 1200; // floating fades back in over this long
const TILT_MS = 120; // how quickly the tilt follows the movement
const MAX_TILT = 6; // degrees
const SETTLE_MAX_MS = 1800;
const JUMP_SETTLE_MS = 350;
const CANOPY_FOLD_MS = 280; // a canopy left open by a grab or a cut-short jump folds this fast
const MAX_DRIFT = 24; // px Sprig may slide on after a throw
const MAX_RELEASE_SPEED = 500; // px/s carried past the release

const smooth = (u) => u * u * (3 - 2 * u);
const easeInOut = (u) => (1 - Math.cos(Math.PI * u)) / 2; // gentle start and stop, no rush in the middle
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** How long the way home takes: longer from further away, within limits. */
export const returnMs = (distance) => clamp(700 + distance * 0.9, 800, 1700);

export function createMotion(now = 0) {
  return {
    state: STATE.IDLE, since: now, now,
    p: { x: 0, y: 0 }, v: { x: 0, y: 0 }, target: { x: 0, y: 0 },
    float: 1, // 0..1, how much idle floating is mixed in
    tilt: 0,
    path: null, // the way home: start, bend control point, sideways direction, duration
    jump: null, // a parachute jump in progress: { height, size, base }
    afterJump: false, // on its way home from a jump
    canopy: 0, // 0 folded … 1 open
    sway: 0,
    scale: { x: 1, y: 1 },
  };
}

/** Where Sprig is drawn right now (body plus floating). */
export function pose(m, reduced = false) {
  if (reduced) return { x: m.p.x, y: m.p.y, r: 0 };
  const w = smooth(m.float);
  const f = idlePose(m.now);
  return { x: m.p.x + f.x * w, y: m.p.y + f.y * w, r: m.tilt + f.r * w };
}

const enter = (m, state) => { m.state = state; m.since = m.now; };

/**
 * Pick Sprig up. The floating it was doing becomes part of its body position,
 * so it is picked up exactly where it is drawn. Returns that position: the
 * drag moves Sprig relative to it.
 */
export function grab(m, reduced = false) {
  const at = pose(m, reduced);
  m.jump = null; // a jump in the air ends here; the canopy folds away on its own
  m.afterJump = false;
  m.p = { x: at.x, y: at.y };
  m.tilt = at.r;
  m.float = 0;
  m.target = { ...m.p };
  m.path = null;
  enter(m, STATE.DRAGGING);
  return { ...m.p };
}

/** Where the pointer wants Sprig to be (already kept inside the window). */
export function dragTo(m, target) {
  m.target = { x: target.x, y: target.y };
}

/** Let go: Sprig drifts on a little with the speed it had, then heads home. */
export function release(m, reduced = false) {
  if (m.state !== STATE.DRAGGING) return;
  if (reduced) {
    startReturn(m, true);
    return;
  }
  // a little momentum from the throw, never more than a short slide: the hand lets
  // go softly, so a fast fling keeps its direction but not all of its speed
  const speed = Math.hypot(m.v.x, m.v.y);
  if (speed > MAX_RELEASE_SPEED) m.v = { x: (m.v.x / speed) * MAX_RELEASE_SPEED, y: (m.v.y / speed) * MAX_RELEASE_SPEED };
  let drift = { x: m.v.x * 0.06, y: m.v.y * 0.06 };
  const far = Math.hypot(drift.x, drift.y);
  if (far > MAX_DRIFT) drift = { x: (drift.x / far) * MAX_DRIFT, y: (drift.y / far) * MAX_DRIFT };
  m.target = { x: m.p.x + drift.x, y: m.p.y + drift.y };
  enter(m, STATE.RELEASED);
}

/**
 * Start a parachute jump from where Sprig is drawn right now. Only from rest;
 * returns whether it started.
 */
export function launch(m, { height, size }, reduced = false) {
  if (m.state !== STATE.IDLE || reduced || !(height > 0)) return false;
  const at = pose(m);
  m.jump = { height, size, base: { x: at.x, y: at.y, r: at.r } };
  m.p = { x: at.x, y: at.y };
  m.v = { x: 0, y: 0 };
  m.float = 0;
  m.tilt = 0;
  enter(m, STATE.PARACHUTE);
  return true;
}

/** Cut a jump short (the chat opened, something more important happened): glide home from where it is. */
export function land(m) {
  if (m.state !== STATE.PARACHUTE) return false;
  m.jump = null;
  m.afterJump = true;
  startReturn(m, false);
  return true;
}

/** Where a jump stands: a JUMP phase name (IDLE when there is none). */
export function jumpPhase(m) {
  if (m.state === STATE.PARACHUTE) return m.jumpPhase ?? JUMP.PREPARING;
  if (m.afterJump && (m.state === STATE.RETURNING || m.state === STATE.SETTLING)) return JUMP.RETURNING;
  return JUMP.IDLE;
}

function startReturn(m, reduced) {
  const S = { ...m.p };
  const dist = Math.hypot(S.x, S.y);
  enter(m, STATE.RETURNING);
  if (dist < 1) {
    m.path = null;
    enter(m, STATE.SETTLING);
    return;
  }
  // The way home bows gently upwards (perpendicular to the straight line), like floating
  let n = { x: S.y / dist, y: -S.x / dist };
  if (n.y > 0) n = { x: -n.x, y: -n.y };
  const bend = reduced ? 0 : Math.min(70, dist * 0.22);
  m.path = {
    S, n, dist,
    C: { x: S.x / 2 + n.x * bend, y: S.y / 2 + n.y * bend },
    wobble: reduced ? 0 : Math.min(12, 3 + dist * 0.025),
    ms: reduced ? 250 : returnMs(dist),
  };
}

/** The point on the way home Sprig is chasing, `u` (0..1) of the way along. */
export function guideAt(path, u) {
  const e = easeInOut(u);
  const a = (1 - e) * (1 - e);
  const b = 2 * (1 - e) * e;
  // a sideways sine whose size fades out as it nears home
  const side = path.wobble * Math.sin(TAU * 1.5 * u) * (1 - u) ** 2;
  return { x: a * path.S.x + b * path.C.x + path.n.x * side, y: a * path.S.y + b * path.C.y + path.n.y * side };
}

function spring(m, { k, zeta }, dt) {
  const c = 2 * zeta * Math.sqrt(k);
  const ax = -k * (m.p.x - m.target.x) - c * m.v.x;
  const ay = -k * (m.p.y - m.target.y) - c * m.v.y;
  m.v.x += ax * dt;
  m.v.y += ay * dt;
  m.p.x += m.v.x * dt;
  m.p.y += m.v.y * dt;
}

/**
 * Advance to `now` (ms). `bounds` keeps the drawn position inside the window:
 * { minX, minY, maxX, maxY }. Returns the pose to draw and the state.
 */
export function step(m, now, { reduced = false, bounds = null } = {}) {
  const dtMs = clamp(now - m.now, 0, 100); // a slow device keeps real speed; a hidden tab never makes it leap
  m.now = now;
  const sinceMs = now - m.since;

  if (reduced) {
    // Simple and calm: no floating, no tilt, a short straight glide home
    m.float = 0;
    m.tilt = 0;
    if (m.state === STATE.DRAGGING) m.p = { ...m.target };
    else if (m.state === STATE.RETURNING && m.path) {
      const u = Math.min(1, sinceMs / m.path.ms);
      m.p = { x: m.path.S.x * (1 - u), y: m.path.S.y * (1 - u) };
      if (u >= 1) finish(m);
    } else if (m.state !== STATE.IDLE) finish(m);
    m.v = { x: 0, y: 0 };
    m.canopy = 0;
    m.sway = 0;
    m.scale = { x: 1, y: 1 };
    return { ...pose(m, true), state: m.state, jump: jumpPhase(m), canopy: 0, sway: 0, sx: 1, sy: 1 };
  }

  // A parachute jump is drawn from its own timeline; the spring takes over once it lands
  if (m.state === STATE.PARACHUTE && m.jump) {
    const j = jumpAt(sinceMs, m.jump);
    if (j.done) {
      m.jump = null;
      m.afterJump = true;
      m.p = { x: 0, y: 0 };
      m.v = { x: 0, y: 0 };
      m.target = { x: 0, y: 0 };
      enter(m, STATE.SETTLING);
    } else {
      // Keep its speed, so a grab or a cut-short jump carries on smoothly
      if (dtMs > 0) m.v = { x: ((j.x - m.p.x) * 1000) / dtMs, y: ((j.y - m.p.y) * 1000) / dtMs };
      m.p = { x: j.x, y: j.y };
      m.tilt = j.r;
      m.jumpPhase = j.phase;
      m.canopy = j.canopy;
      m.sway = j.sway;
      m.scale = { x: j.sx, y: j.sy };
      const at = pose(m);
      if (bounds) {
        at.x = clamp(at.x, bounds.minX, bounds.maxX);
        at.y = clamp(at.y, bounds.minY, bounds.maxY);
      }
      return { ...at, state: m.state, jump: m.jumpPhase, canopy: m.canopy, sway: m.sway, sx: m.scale.x, sy: m.scale.y };
    }
  }

  // State changes that depend on time and position
  if (m.state === STATE.RELEASED && sinceMs >= HOLD_MS) startReturn(m, false);
  if (m.state === STATE.RETURNING && m.path) {
    const u = Math.min(1, (now - m.since) / m.path.ms);
    m.target = guideAt(m.path, u);
    if (u >= 1) {
      m.target = { x: 0, y: 0 };
      enter(m, STATE.SETTLING);
    }
  }
  if (m.state === STATE.SETTLING) {
    m.target = { x: 0, y: 0 };
    const still = Math.hypot(m.p.x, m.p.y) < 0.25 && Math.hypot(m.v.x, m.v.y) < 5;
    // After a jump it lingers a moment while its usual float fades back in
    const waited = !m.afterJump || now - m.since >= JUMP_SETTLE_MS;
    if ((still && waited) || now - m.since > SETTLE_MAX_MS) finish(m);
  }

  // Physics, in small steps for stability
  const params = SPRING[m.state];
  if (params) {
    let left = dtMs / 1000;
    while (left > 1e-6) {
      const dt = Math.min(left, 1 / 240);
      spring(m, params, dt);
      left -= dt;
    }
  }

  // Floating fades back in after a release, and stays through the way home and into idle
  if (m.state !== STATE.DRAGGING) m.float = Math.min(1, m.float + dtMs / FLOAT_IN_MS);
  // Out of a jump the canopy folds away and any squash eases off, whatever happened
  const ease = 1 - Math.exp(-dtMs / 90);
  m.canopy = Math.max(0, m.canopy - dtMs / CANOPY_FOLD_MS);
  m.sway += (0 - m.sway) * ease;
  m.scale = { x: m.scale.x + (1 - m.scale.x) * ease, y: m.scale.y + (1 - m.scale.y) * ease };
  if (m.canopy === 0 && Math.abs(m.scale.x - 1) < 0.002 && Math.abs(m.scale.y - 1) < 0.002) m.scale = { x: 1, y: 1 };
  // Lean a little into the direction of travel
  const lean = m.state === STATE.IDLE ? 0 : clamp(m.v.x * 0.008, -MAX_TILT, MAX_TILT);
  m.tilt += (lean - m.tilt) * (1 - Math.exp(-dtMs / TILT_MS));

  const at = pose(m);
  if (bounds) {
    at.x = clamp(at.x, bounds.minX, bounds.maxX);
    at.y = clamp(at.y, bounds.minY, bounds.maxY);
  }
  return { ...at, state: m.state, jump: jumpPhase(m), canopy: m.canopy, sway: m.sway, sx: m.scale.x, sy: m.scale.y };
}

/** Home: the last fraction of a pixel is dropped (invisible) and floating carries on. */
function finish(m) {
  m.p = { x: 0, y: 0 };
  m.v = { x: 0, y: 0 };
  m.target = { x: 0, y: 0 };
  m.path = null;
  m.jump = null;
  m.afterJump = false;
  enter(m, STATE.IDLE);
}

/** The window's edges as offsets from home, so Sprig is always drawn fully on screen. */
export function boundsFor(view, { size, gap }, margin = 2) {
  return {
    minX: Math.min(0, -(view.w - size - gap - margin)),
    minY: Math.min(0, -(view.h - size - gap - margin)),
    maxX: gap - margin,
    maxY: gap - margin,
  };
}
