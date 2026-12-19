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
 * Letting go of a drag sends Sprig flying round the screen (flights.js); nothing starts on its own:
 *
 *   DRAGGING ──fly──▶ FLYING ──▶ IDLE, at exactly its home
 *                      │ cut short (land, the chat opened): RETURNING from where it is
 *   DRAGGING ──release (reduced motion: no flight)──▶ RETURNING ──▶ IDLE at its home
 *
 * "Home" is where Sprig rests: always its corner { 0, 0 }, wherever it was dragged;
 * while the chat is open and covers that corner, a spot standing on the chat's top
 * edge (setHome). Every way home above ends there.
 *
 * Pure functions with no DOM, so the motion can be tested frame by frame.
 */

import { PHASE, flightAt, planFlight } from './flights.js';
import { FIRST_HOP_MS, HOP, hopAt, hopPause } from './hop.js';

export const STATE = { IDLE: 'idle', DRAGGING: 'dragging', RELEASED: 'released', RETURNING: 'returning', SETTLING: 'settling', FLYING: 'flying' };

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
const FLIGHT_SETTLE_MS = 350;
const MAX_CARRY = 900; // px/s of the hand's speed carried into a flight
const STAND_MS = 360; // floating fades into standing (and back) this fast
const CANOPY_FOLD_MS = 280; // a canopy left open by a grab or a cut-short flight folds this fast
const THRUST_FADE_MS = 220; // and the jetpack's flames die away this fast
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
    home: { x: 0, y: 0 }, // where it rests: its corner, or its perch on the open chat
    standing: false, // on a perch: it stands on the edge instead of floating
    stand: 0, // 0 floating … 1 standing, eased
    float: 1, // 0..1, how much idle floating is mixed in
    tilt: 0,
    path: null, // the way home: start, bend control point, sideways direction, duration
    flight: null, // a flight in progress (flights.js planFlight)
    flightMs: 0, // how far into it
    flightPhase: null,
    afterFlight: false, // on its way home from a flight cut short
    canopy: 0, // 0 folded … 1 open
    sway: 0,
    thrust: 0, // the jetpack's flames, 0 off … 1 full
    scale: { x: 1, y: 1 },
    hop: null, // a hop on the spot in progress (hop.js): { start, height }
    hopNow: null, // that hop right now: { phase, y, sx, sy }
    hopNext: now + FIRST_HOP_MS, // when the next hop may start
    rng: Math.random,
  };
}

/** Where Sprig is drawn right now (body plus floating). */
export function pose(m, reduced = false) {
  if (reduced) return { x: m.p.x, y: m.p.y, r: 0 };
  const w = smooth(m.float);
  const f = idlePose(m.now);
  // Standing on a perch it keeps its feet on the edge: no bobbing, just a little sway
  const s = smooth(m.stand ?? 0);
  // A hop is drawn on top of where it rests and never moves it: it always comes down where it took off
  const hop = m.hopNow?.y ?? 0;
  return { x: m.p.x + f.x * w * (1 - s), y: m.p.y + f.y * w * (1 - s) + hop, r: m.tilt + f.r * w * (1 - 0.6 * s) };
}

/** The hop's phase right now: RESTING unless a hop is under way. */
export const hopPhase = (m) => m.hopNow?.phase ?? HOP.RESTING;

export function stopHop(m, now) {
  m.hop = null;
  m.hopNow = null;
  m.hopNext = Math.max(m.hopNext ?? 0, now + FIRST_HOP_MS); // and a moment's rest before the next one
}

/**
 * Hops now and then while it rests (`allowed`: nothing else going on, motion allowed).
 * Anything else, a drag, a flight, the way home, a reaction, stops the hop at once.
 */
function stepHop(m, now, allowed, height) {
  if (!allowed || m.state !== STATE.IDLE) { stopHop(m, now); return; }
  if (!m.hop && now >= m.hopNext) m.hop = { start: now, height };
  if (!m.hop) return;
  const h = hopAt(now - m.hop.start, m.hop.height);
  if (h.done) {
    m.hop = null;
    m.hopNow = null;
    m.hopNext = now + hopPause(m.rng);
  } else m.hopNow = h;
}

/**
 * Move where Sprig rests (`home`, px offsets from its corner) and head there now
 * if it is resting or on its way home: the chat opened (its perch on the chat's
 * top edge), it walks along the edge, or the chat closed (back to { 0, 0 }).
 * `standing`: it stands on the spot rather than floating. A drag in progress is
 * left alone (letting go goes to the new home); a flight glides there instead.
 */
export function setHome(m, home, { standing = false, reduced = false } = {}) {
  m.home = { x: home.x, y: home.y };
  m.standing = standing;
  if (m.state === STATE.FLYING) {
    land(m);
    return;
  }
  if ([STATE.IDLE, STATE.SETTLING, STATE.RETURNING, STATE.RELEASED].includes(m.state)) startReturn(m, reduced);
}

/**
 * The window changed size in the middle of a flight: carry on from the same place on
 * screen, round the new window and home to its corner, wherever that is now. At rest
 * nothing is needed: the dock keeps to the corner by itself.
 * `shift`: how far the corner, which every offset is measured from, moved on screen.
 */
export function replan(m, { size, bounds, shift }) {
  if (m.state !== STATE.FLYING || !m.flight) return false;
  const now = { x: m.p.x - shift.x, y: m.p.y - shift.y };
  const { from } = m.flight;
  const plan = planFlight({
    x: clamp(from.x - shift.x, bounds.minX, bounds.maxX), y: clamp(from.y - shift.y, bounds.minY, bounds.maxY),
  }, { home: m.home, size, bounds, like: m.flight });
  const at = flightAt(plan, m.flightMs);
  m.flight = { ...plan, off: { x: now.x - at.x, y: now.y - at.y }, at: m.flightMs };
  m.p = now;
  return true;
}

const enter = (m, state) => { m.state = state; m.since = m.now; };

/**
 * Pick Sprig up. The floating it was doing becomes part of its body position,
 * so it is picked up exactly where it is drawn. Returns that position: the
 * drag moves Sprig relative to it.
 */
export function grab(m, reduced = false) {
  const at = pose(m, reduced);
  stopHop(m, m.now); // picked up mid-hop: from exactly where it is drawn
  m.flight = null; // a flight ends here; the canopy folds and the flames die away on their own
  m.afterFlight = false;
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
 * Let go: take off from here (where the pointer left it; Sprig catches up from where
 * it is drawn, with the speed it has), fly round the screen and home to its corner.
 * Only from a drag, never under reduced motion; returns whether it took off (if not,
 * `release` it).
 */
export function fly(m, { size, bounds }, reduced = false) {
  if (m.state !== STATE.DRAGGING || reduced) return false;
  const at = pose(m);
  const speed = Math.hypot(m.v.x, m.v.y);
  const keep = speed > MAX_CARRY ? MAX_CARRY / speed : 1;
  m.p = { x: at.x, y: at.y };
  m.float = 0;
  m.flight = planFlight(m.target, {
    home: m.home, size, bounds, off: { x: at.x - m.target.x, y: at.y - m.target.y, vx: m.v.x * keep, vy: m.v.y * keep },
  });
  m.flightMs = 0;
  m.flightPhase = m.flight.phases[0][0];
  enter(m, STATE.FLYING);
  return true;
}

/** Cut a flight short (the chat opened): glide home from where it is. */
export function land(m) {
  if (m.state !== STATE.FLYING) return false;
  m.flight = null;
  m.afterFlight = true;
  startReturn(m, false);
  return true;
}

/** Where a flight stands: a flights.js PHASE name (IDLE when there is none). */
export function flightPhase(m) {
  if (m.state === STATE.FLYING) return m.flightPhase ?? PHASE.IDLE;
  if (m.afterFlight && (m.state === STATE.RETURNING || m.state === STATE.SETTLING)) return PHASE.RETURNING;
  return PHASE.IDLE;
}

/** Head home from where it is. The path is planned around home: S is where it starts, from there. */
function startReturn(m, reduced) {
  const S = { x: m.p.x - m.home.x, y: m.p.y - m.home.y };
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
export function step(m, now, { reduced = false, bounds = null, hop = false, hopHeight = 14 } = {}) {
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
      m.p = { x: m.home.x + m.path.S.x * (1 - u), y: m.home.y + m.path.S.y * (1 - u) };
      if (u >= 1) finish(m);
    } else if (m.state !== STATE.IDLE) finish(m);
    m.v = { x: 0, y: 0 };
    m.canopy = 0;
    m.sway = 0;
    m.thrust = 0;
    m.scale = { x: 1, y: 1 };
    stopHop(m, now); // no hopping under reduced motion
    return { ...pose(m, true), state: m.state, flight: flightPhase(m), canopy: 0, sway: 0, thrust: 0, sx: 1, sy: 1, hop: HOP.RESTING };
  }

  // A flight is drawn from its own timeline, which ends standing still at exactly its home
  if (m.state === STATE.FLYING && m.flight) {
    m.flightMs += dtMs; // its own clock: a hidden tab pauses it rather than skipping to the end
    const j = flightAt(m.flight, m.flightMs);
    if (j.done) {
      m.flight = null;
      m.tilt = 0;
      if (Math.hypot(j.left.x, j.left.y) < 1) finish(m);
      else { m.afterFlight = true; startReturn(m, false); } // the window was resized just before it landed
    } else {
      // Keep its speed, so a grab or a cut-short flight carries on smoothly
      if (dtMs > 0) m.v = { x: ((j.x - m.p.x) * 1000) / dtMs, y: ((j.y - m.p.y) * 1000) / dtMs };
      m.p = { x: j.x, y: j.y };
      m.tilt = j.r;
      m.flightPhase = j.phase;
      m.canopy = j.canopy;
      m.sway = j.sway;
      m.thrust = j.thrust;
      m.scale = { x: j.sx, y: j.sy };
      stopHop(m, now);
      const at = pose(m);
      if (bounds) {
        at.x = clamp(at.x, bounds.minX, bounds.maxX);
        at.y = clamp(at.y, bounds.minY, bounds.maxY);
      }
      return {
        ...at, state: m.flightPhase, flight: m.flightPhase,
        canopy: m.canopy, sway: m.sway, thrust: m.thrust, sx: m.scale.x, sy: m.scale.y, hop: HOP.RESTING,
      };
    }
  }

  // State changes that depend on time and position
  if (m.state === STATE.RELEASED && sinceMs >= HOLD_MS) startReturn(m, false);
  if (m.state === STATE.RETURNING && m.path) {
    const u = Math.min(1, (now - m.since) / m.path.ms);
    const g = guideAt(m.path, u);
    m.target = { x: m.home.x + g.x, y: m.home.y + g.y };
    if (u >= 1) {
      m.target = { ...m.home };
      enter(m, STATE.SETTLING);
    }
  }
  if (m.state === STATE.SETTLING) {
    m.target = { ...m.home };
    const still = Math.hypot(m.p.x - m.home.x, m.p.y - m.home.y) < 0.25 && Math.hypot(m.v.x, m.v.y) < 5;
    // After a flight it lingers a moment while its usual float fades back in
    const waited = !m.afterFlight || now - m.since >= FLIGHT_SETTLE_MS;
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
  // Lands on its feet on a perch: the bobbing fades out as it arrives, and back in when it leaves
  const standNow = m.standing && (m.state === STATE.IDLE || m.state === STATE.SETTLING);
  m.stand = clamp((m.stand ?? 0) + (standNow ? 1 : -1) * (dtMs / STAND_MS), 0, 1);
  // Out of a flight the canopy folds away, the flames die and any squash eases off, whatever happened
  const ease = 1 - Math.exp(-dtMs / 90);
  m.canopy = Math.max(0, m.canopy - dtMs / CANOPY_FOLD_MS);
  m.thrust = Math.max(0, m.thrust - dtMs / THRUST_FADE_MS);
  m.sway += (0 - m.sway) * ease;
  m.scale = { x: m.scale.x + (1 - m.scale.x) * ease, y: m.scale.y + (1 - m.scale.y) * ease };
  if (m.canopy === 0 && Math.abs(m.scale.x - 1) < 0.002 && Math.abs(m.scale.y - 1) < 0.002) m.scale = { x: 1, y: 1 };
  // Lean a little into the direction of travel
  const lean = m.state === STATE.IDLE ? 0 : clamp(m.v.x * 0.008, -MAX_TILT, MAX_TILT);
  m.tilt += (lean - m.tilt) * (1 - Math.exp(-dtMs / TILT_MS));
  stepHop(m, now, hop, hopHeight);

  const at = pose(m);
  if (bounds) {
    at.x = clamp(at.x, bounds.minX, bounds.maxX);
    at.y = clamp(at.y, bounds.minY, bounds.maxY);
  }
  return {
    ...at, state: m.state, flight: flightPhase(m),
    canopy: m.canopy, sway: m.sway, thrust: m.thrust,
    sx: m.scale.x * (m.hopNow?.sx ?? 1), sy: m.scale.y * (m.hopNow?.sy ?? 1), hop: hopPhase(m),
  };
}

/** Home: the last fraction of a pixel is dropped (invisible) and floating carries on. */
function finish(m) {
  m.p = { ...m.home };
  m.v = { x: 0, y: 0 };
  m.target = { ...m.home };
  m.path = null;
  m.flight = null;
  m.afterFlight = false;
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
