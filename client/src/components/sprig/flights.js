/*
 * How the corner companion flies home after a drag. Only the floating
 * assistant in the bottom-right corner does this (Sprig.jsx); the My Tree
 * character and the previews never fly. Nothing here starts on its own: the
 * direction of the student's own drag picks the way home.
 *
 *   dragged up, let go     → PARACHUTE: OPENING → DESCENT → LANDING → RETURNING → IDLE
 *   dragged down, let go   → JETPACK:   IGNITION → ASCENT → APPROACH → LANDING → RETURNING → IDLE
 *   dragged sideways       → the usual glide home, leaning into the way it goes (motion.js)
 *
 * Positions are px offsets from the corner (negative y is up), like every
 * other movement in motion.js. Each flight starts where Sprig was let go and
 * ends at exactly its resting spot (`home`: the corner { 0, 0 }, or its perch
 * on the open chat's top edge), so nothing is left over to drift.
 * Pure functions, so every frame can be tested.
 */

export const MODE = Object.freeze({ PARACHUTE: 'parachute', JETPACK: 'jetpack' });
export const PHASE = Object.freeze({
  IDLE: 'IDLE', OPENING: 'OPENING', DESCENT: 'DESCENT', IGNITION: 'IGNITION', ASCENT: 'ASCENT',
  APPROACH: 'APPROACH', LANDING: 'LANDING', RETURNING: 'RETURNING',
});

/** How far the pointer must travel before a drag picks a way home (small: there is little room under the corner). */
export const DIRECTION_MIN = 28;

/**
 * Which way a drag went, from the pointer's own travel between press and
 * release: 'up', 'down', 'left', 'right', or null for a drag too short to
 * count. Up or down only wins when it is clearly the main direction.
 */
export function dragDirection(dx, dy, min = DIRECTION_MIN) {
  if (Math.hypot(dx, dy) < min) return null;
  if (Math.abs(dy) > Math.abs(dx) * 1.15 && Math.abs(dy) >= min) return dy < 0 ? 'up' : 'down';
  if (Math.abs(dx) >= min) return dx < 0 ? 'left' : 'right';
  return null;
}

/** How far the parachute's canopy can reach above Sprig's own box, as a share of its size (with its sway). */
export const CANOPY_RISE = 0.4;
/** How far the jetpack's flames and sparks can reach below it. */
export const FLAME_DROP = 0.22;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smooth = (u) => u * u * (3 - 2 * u);
const lerp = (a, b, u) => a + (b - a) * u;
const easeIn = (u) => u * u * u; // the jetpack picks up speed
const easeOut = (u) => 1 - (1 - u) ** 3; // and brakes as it arrives

/** Phases of a flight and how long each takes (ms). */
function plan(f) {
  if (f.mode === MODE.PARACHUTE) {
    const dist = Math.hypot(f.from.x, f.from.y);
    return [
      [PHASE.OPENING, 560],
      [PHASE.DESCENT, clamp(1300 + dist * 5.5, 1800, 4200)],
      [PHASE.LANDING, 520],
    ];
  }
  const rise = Math.abs(f.apex.y - f.start.y) + Math.abs(f.apex.x - f.start.x);
  return [
    [PHASE.IGNITION, 340],
    [PHASE.ASCENT, clamp(520 + rise * 3, 650, 1250)],
    [PHASE.APPROACH, 950],
    [PHASE.LANDING, 380],
  ];
}

/**
 * Set up a flight home from `from` (where Sprig was let go). `bounds` are the
 * window's edges as offsets (motion.js boundsFor); the flight is planned so
 * the canopy or the flames stay inside them.
 */
export function planFlight(mode, at, { size, bounds, home = { x: 0, y: 0 } }) {
  // Planned around its resting spot: positions below are measured from there
  const from = { x: at.x - home.x, y: at.y - home.y };
  const minY = bounds ? bounds.minY - home.y : -Infinity;
  const maxX = bounds ? bounds.maxX - home.x : Infinity;
  const maxY = bounds ? bounds.maxY - home.y : Infinity;
  const f = { mode, from, size, home: { ...home } };
  if (mode === MODE.PARACHUTE) {
    // The canopy needs room above Sprig: if it was let go near the top, it drops a little while the canopy opens
    f.open = { x: from.x, y: Math.max(from.y, minY + size * CANOPY_RISE) };
    f.sway = Math.min(size * 0.16, 11, Math.max(0, maxX));
  } else {
    // Lifts clear of the bottom edge as it fires up, so the flames always show
    f.start = { x: from.x, y: Math.min(from.y, maxY - size * FLAME_DROP) };
    // Then up past its corner and down onto it on a gentle burn, so it really flies
    const lift = clamp(size * 1.2, 56, 96);
    f.apex = { x: from.x * 0.35, y: Math.max(Math.min(f.start.y, 0) - lift, minY + 4) };
  }
  f.phases = plan(f);
  f.total = f.phases.reduce((s, [, ms]) => s + ms, 0);
  return f;
}

/** Which phase `ms` falls in, and how far through it (0..1). */
export function phaseOf(f, ms) {
  let start = 0;
  for (const [name, len] of f.phases) {
    if (ms < start + len) return { name, u: clamp((ms - start) / len, 0, 1) };
    start += len;
  }
  return { name: PHASE.RETURNING, u: 1 };
}

const REST = { x: 0, y: 0, r: 0, sx: 1, sy: 1, canopy: 0, sway: 0, thrust: 0 };

/**
 * The pose `ms` into a flight: { phase, x, y, r, sx, sy, canopy (0…1),
 * sway (deg), thrust (0…1), done }.
 */
export function flightAt(f, ms) {
  const { name, u } = phaseOf(f, ms);
  let p = { ...REST };
  if (f.mode === MODE.PARACHUTE) {
    const { from, open, sway: A } = f;
    if (name === PHASE.OPENING) {
      // The canopy unfolds above and catches the air; it settles where there is room for it
      const e = smooth(u);
      p = { ...p, x: from.x, y: lerp(from.y, open.y, e) - 4 * Math.sin(Math.PI * u), canopy: smooth(u) };
    } else if (name === PHASE.DESCENT) {
      // Drifts down and across to the corner, swinging gently under the canopy
      const across = smooth(u);
      const down = 0.8 * u + 0.2 * smooth(u);
      const swing = Math.sin(2 * Math.PI * 1.5 * u) * Math.sin(Math.PI * u);
      const ramp = Math.sin(Math.PI * u);
      p = {
        ...p,
        x: lerp(open.x, 0, across) + A * swing,
        y: lerp(open.y, -3, down),
        r: -7 * Math.cos(2 * Math.PI * 1.5 * u) * ramp * 0.9,
        canopy: 1,
        sway: 4 * Math.sin(2 * Math.PI * 1.5 * u - 0.6) * ramp,
      };
    } else if (name === PHASE.LANDING) {
      // Touches down, gives a little at the knees, and the canopy folds away
      const down = smooth(Math.min(1, u / 0.4));
      const give = u > 0.4 ? Math.sin(Math.PI * ((u - 0.4) / 0.6)) : 0;
      p = { ...p, y: lerp(-3, 0, down), sx: 1 + 0.07 * give, sy: 1 - 0.09 * give, canopy: 1 - smooth(u) };
    }
  } else {
    const { from, start, apex } = f;
    if (name === PHASE.IGNITION) {
      // The jetpack sputters into life: a shiver and a crouch, lifting clear of the bottom
      // edge first, so the flames that then grow never reach past it
      const shake = Math.sin(u * Math.PI * 9) * (1 - u) * 1.2;
      const lit = u < 0.35 ? 0 : 0.8 * smooth((u - 0.35) / 0.65);
      p = { ...p, x: from.x + shake, y: lerp(from.y, start.y, smooth(Math.min(1, u / 0.35))), sx: 1 + 0.05 * u, sy: 1 - 0.06 * u, thrust: lit };
    } else if (name === PHASE.ASCENT) {
      // Full thrust: speeds up, leaning into the climb, then eases off near the top
      const e = u < 0.6 ? 0.6 * easeIn(u / 0.6) : 0.6 + 0.4 * easeOut((u - 0.6) / 0.4);
      const dx = apex.x - start.x;
      p = {
        ...p,
        x: lerp(start.x, apex.x, e),
        y: lerp(start.y, apex.y, e),
        // A flying lean: into the way it goes, and a little forward even straight up
        r: (clamp(dx * 0.06, -9, 9) - 4) * Math.sin(Math.PI * u),
        sx: lerp(1.05, 0.97, smooth(Math.min(1, u * 3))) + 0.03 * smooth(u),
        sy: lerp(0.94, 1.04, smooth(Math.min(1, u * 3))) - 0.04 * smooth(u),
        thrust: u < 0.6 ? 1 : lerp(1, 0.55, (u - 0.6) / 0.4),
      };
    } else if (name === PHASE.APPROACH) {
      // Down onto its corner on a gentle burn, braking all the way
      const e = easeOut(u);
      p = {
        ...p,
        x: lerp(apex.x, 0, smooth(u)),
        y: lerp(apex.y, -2, e),
        r: clamp(-apex.x * 0.06, -6, 6) * Math.sin(Math.PI * u),
        thrust: lerp(0.55, 0.4, u),
      };
    } else if (name === PHASE.LANDING) {
      // Sets down, the flames die away
      const down = smooth(Math.min(1, u / 0.5));
      const give = u > 0.5 ? Math.sin(Math.PI * ((u - 0.5) / 0.5)) : 0;
      p = { ...p, y: lerp(-2, 0, down), sx: 1 + 0.05 * give, sy: 1 - 0.07 * give, thrust: 0.4 * (1 - smooth(u)) };
    }
  }
  const done = name === PHASE.RETURNING;
  const q = done ? REST : p;
  return { phase: name, ...q, x: q.x + f.home.x, y: q.y + f.home.y, done };
}
