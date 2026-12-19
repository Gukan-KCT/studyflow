import { STATE, pose, step, stopHop } from '../sprig/motion.js';

/**
 * The guide's moves, on top of Sprig's own spring model (sprig/motion.js).
 * Offsets are px from the home corner (negative = left / up), as there.
 *
 * Two states are added to the ones Sprig already has:
 *
 *   any ──walkTo──▶ WALKING ──arrives──▶ PERCHED   (beside a section, floating)
 *   any ──walkTo(home)──▶ WALKING ──near home──▶ SETTLING ──▶ IDLE   (Sprig's own ending)
 *
 * While walking, the spring chases a point that glides along an eased path with a
 * small hop, so the walk carries Sprig's speed and tilt like every other move.
 * Every other state is left to Sprig's own `step`.
 */

export const WALKING = 'walking';
export const PERCHED = 'perched';
export const isGuided = (m) => m.state === WALKING || m.state === PERCHED;

const WALK = { k: 170, zeta: 0.8 }; // a calm walk, a touch of weight
const PERCH = { k: 140, zeta: 0.9 }; // holds the spot, follows it when the page scrolls
const FLOAT_IN_MS = 1200;
const TILT_MS = 120;
const MAX_TILT = 6;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const easeInOut = (u) => (1 - Math.cos(Math.PI * u)) / 2;

/** How long a walk takes: longer for longer distances, never more than about a second. */
export const travelMs = (distance) => Math.round(Math.min(1100, 380 + distance * 0.75));

/** Start walking from wherever Sprig is drawn now, so nothing jumps. */
export function walkTo(m, to, { home = false, reduced = false } = {}) {
  const at = pose(m, reduced);
  const from = { x: at.x, y: at.y };
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  m.p = { ...from };
  m.tilt = reduced ? 0 : at.r;
  m.float = 0; // the floating it was doing is now part of its position
  m.path = null;
  m.flight = null; // the guide comes first: a flight round the screen ends here
  m.afterFlight = false;
  m.walk = { from, to: { ...to }, home, ms: reduced ? 0 : travelMs(distance), lift: reduced ? 0 : Math.min(16, distance * 0.05) };
  m.state = WALKING;
  m.since = m.now;
}

/** Stand somewhere else straight away (the page scrolled under it). */
export function perchAt(m, to) {
  if (m.state === WALKING) m.walk.to = { ...to };
  else if (m.state === PERCHED) m.target = { ...to };
}

function spring(m, { k, zeta }, dtMs) {
  const c = 2 * zeta * Math.sqrt(k);
  let left = dtMs / 1000;
  while (left > 1e-6) {
    const dt = Math.min(left, 1 / 240);
    m.v.x += (-k * (m.p.x - m.target.x) - c * m.v.x) * dt;
    m.v.y += (-k * (m.p.y - m.target.y) - c * m.v.y) * dt;
    m.p.x += m.v.x * dt;
    m.p.y += m.v.y * dt;
    left -= dt;
  }
}

/**
 * One frame. Like Sprig's `step`, plus `arrived`: true on the frame a walk ends
 * (beside the section, or close enough to home that Sprig's settling takes over).
 */
export function stepWithGuide(m, now, { reduced = false, bounds = null, ...rest } = {}) {
  if (!isGuided(m)) return { ...step(m, now, { reduced, bounds, ...rest }), arrived: false };
  stopHop(m, now); // the guide's walks and perches come first
  const dtMs = clamp(now - m.now, 0, 100);
  m.now = now;
  let arrived = false;

  if (m.state === WALKING) {
    const w = m.walk;
    const u = w.ms > 0 ? Math.min(1, (now - m.since) / w.ms) : 1;
    const e = easeInOut(u);
    m.target = { x: w.from.x + (w.to.x - w.from.x) * e, y: w.from.y + (w.to.y - w.from.y) * e - w.lift * Math.sin(Math.PI * u) };
    if (reduced) m.p = { ...m.target };
    const near = Math.hypot(m.p.x - w.to.x, m.p.y - w.to.y) < 2;
    if (u >= 1 && (reduced || near || now - m.since > w.ms + 700)) {
      m.walk = null;
      m.target = w.home ? { x: 0, y: 0 } : { ...w.to };
      m.state = w.home ? STATE.SETTLING : PERCHED;
      m.since = now;
      arrived = true;
    }
  }

  if (reduced) {
    // Calm: no floating, no tilt, straight to the spot
    m.float = 0;
    m.tilt = 0;
    m.v = { x: 0, y: 0 };
    if (m.state === PERCHED) m.p = { ...m.target };
  } else {
    spring(m, m.state === PERCHED ? PERCH : WALK, dtMs);
    m.float = Math.min(1, m.float + dtMs / FLOAT_IN_MS);
    const lean = clamp(m.v.x * 0.008, -MAX_TILT, MAX_TILT);
    m.tilt += (lean - m.tilt) * (1 - Math.exp(-dtMs / TILT_MS));
  }

  const at = pose(m, reduced);
  if (bounds) {
    at.x = clamp(at.x, bounds.minX, bounds.maxX);
    at.y = clamp(at.y, bounds.minY, bounds.maxY);
  }
  return { ...at, state: m.state, arrived };
}
