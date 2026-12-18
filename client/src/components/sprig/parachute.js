/*
 * The corner companion's parachute jump: only the floating assistant in the
 * bottom-right corner does this (Sprig.jsx), never the My Tree character or
 * any preview. Pure functions, so every frame can be tested.
 *
 *   IDLE → PREPARING → ASCENDING → PARACHUTE_OPENING → FLOATING_DESCENT → LANDING → RETURNING → IDLE
 *
 * Positions are px offsets from the corner (negative y is up), like every
 * other movement in motion.js. A jump starts where the companion is drawn and
 * ends at exactly { 0, 0 }, so nothing is left over to drift.
 */

export const JUMP = Object.freeze({
  IDLE: 'IDLE', PREPARING: 'PREPARING', ASCENDING: 'ASCENDING', PARACHUTE_OPENING: 'PARACHUTE_OPENING',
  FLOATING_DESCENT: 'FLOATING_DESCENT', LANDING: 'LANDING', RETURNING: 'RETURNING',
});

/** The timed part of a jump, in order. RETURNING is the spring settle in motion.js. */
export const PHASES = Object.freeze([
  [JUMP.PREPARING, 480],
  [JUMP.ASCENDING, 620],
  [JUMP.PARACHUTE_OPENING, 540],
  [JUMP.FLOATING_DESCENT, 3400],
  [JUMP.LANDING, 560],
]);
export const JUMP_MS = PHASES.reduce((sum, [, ms]) => sum + ms, 0);

/** Occasional: the first jump soon after a page opens, then about once a minute or so. */
export const FIRST_JUMP_MS = [10_000, 18_000];
export const NEXT_JUMP_MS = [60_000, 90_000];
export const RETRY_MS = 8_000; // when it was not a good moment, look again shortly
export const nextJumpDelay = (first, rng = Math.random) => {
  const [lo, hi] = first ? FIRST_JUMP_MS : NEXT_JUMP_MS;
  return lo + (hi - lo) * rng();
};

/** How far the canopy reaches above the companion's own box, as a share of its size. */
export const CANOPY_RISE = 0.28;
const SWING = 0.26; // sideways swing, as a share of the size
const TILT = 7; // degrees of pendulum swing
const MARGIN = 10;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smooth = (u) => u * u * (3 - 2 * u);
const lerp = (a, b, u) => a + (b - a) * u;

/**
 * How high a jump may go in this window: the open canopy must stay on screen.
 * 0 means the window is too small to jump at all.
 */
export function jumpHeight(view, { size, gap }) {
  const room = view.h - gap - size - size * CANOPY_RISE - MARGIN;
  const want = clamp(view.h * 0.2, 70, 140);
  return room >= 48 ? Math.round(Math.min(want, room)) : 0;
}

/**
 * Whether now is a good moment for a jump: only when the companion is at
 * rest and nothing more important is going on.
 */
export function canJump({ idle, chatOpen, busy, pressed, hidden, reduced, talking, height }) {
  return Boolean(idle && !chatOpen && !busy && !pressed && !hidden && !reduced && !talking && height > 0);
}

/** Which timed phase `ms` falls in, and how far through it (0..1). */
export function phaseAt(ms) {
  let start = 0;
  for (const [name, len] of PHASES) {
    if (ms < start + len) return { name, u: clamp((ms - start) / len, 0, 1) };
    start += len;
  }
  return { name: JUMP.RETURNING, u: 1 };
}

/**
 * The pose `ms` into a jump. `base` is where the companion was drawn when it
 * started (its idle float), which fades out while it crouches.
 * Returns { phase, x, y, r, sx, sy, canopy (0 folded … 1 open), sway, done }.
 */
export function jumpAt(ms, { height, size = 64, base = { x: 0, y: 0, r: 0 } }) {
  const H = height;
  const A = Math.round(size * SWING);
  const { name, u } = phaseAt(ms);
  let p = { x: 0, y: 0, r: 0, sx: 1, sy: 1, canopy: 0, sway: 0 };

  if (name === JUMP.PREPARING) {
    // Crouches a little, getting ready
    const c = smooth(u);
    p = { ...p, y: 2 * c, sx: 1 + 0.08 * c, sy: 1 - 0.1 * c };
  } else if (name === JUMP.ASCENDING) {
    // Springs up fast and slows near the top; the squash turns into a stretch, then eases off
    const e = 1 - (1 - u) ** 2.4;
    const t = smooth(Math.min(1, u / 0.2));
    const back = smooth(clamp((u - 0.2) / 0.8, 0, 1));
    p = {
      ...p,
      y: lerp(2, -H, e),
      sx: u < 0.2 ? lerp(1.08, 0.94, t) : lerp(0.94, 1, back),
      sy: u < 0.2 ? lerp(0.9, 1.1, t) : lerp(1.1, 1, back),
    };
  } else if (name === JUMP.PARACHUTE_OPENING) {
    // The canopy unfolds and catches the air, lifting it a touch
    const pop = u < 1 ? 1 + 0.08 * Math.sin(Math.PI * u) : 1;
    p = { ...p, y: -H - 5 * Math.sin(Math.PI * u), canopy: smooth(u) * pop };
  } else if (name === JUMP.FLOATING_DESCENT) {
    // Drifts down, swinging gently to the left and back (never past the corner), the canopy swaying against it
    const fall = 0.75 * u + 0.25 * smooth(u);
    const swing = Math.sin(2 * Math.PI * u) ** 2;
    const ramp = smooth(Math.min(1, u * 6)) * (1 - smooth(clamp((u - 0.85) / 0.15, 0, 1)));
    p = {
      ...p,
      x: -A * swing,
      y: lerp(-H, -3, fall),
      r: -TILT * Math.sin(4 * Math.PI * u) * ramp,
      canopy: 1,
      sway: TILT * 0.6 * Math.sin(4 * Math.PI * u - 0.5) * ramp,
    };
  } else if (name === JUMP.LANDING) {
    // Touches down, gives a little at the knees, and the canopy folds away
    const down = smooth(Math.min(1, u / 0.4));
    const give = u > 0.4 ? Math.sin(Math.PI * ((u - 0.4) / 0.6)) : 0;
    p = { ...p, y: lerp(-3, 0, down), sx: 1 + 0.07 * give, sy: 1 - 0.09 * give, canopy: 1 - smooth(u) };
  }

  // Where it floated when the jump began fades out over the crouch, so it starts without a jump
  const [, prepMs] = PHASES[0];
  const keep = 1 - smooth(clamp(ms / prepMs, 0, 1));
  const done = name === JUMP.RETURNING;
  return {
    phase: name,
    x: done ? 0 : p.x + base.x * keep,
    y: done ? 0 : p.y + base.y * keep,
    r: done ? 0 : p.r + base.r * keep,
    sx: done ? 1 : p.sx,
    sy: done ? 1 : p.sy,
    canopy: done ? 0 : p.canopy,
    sway: done ? 0 : p.sway,
    done,
  };
}
