/**
 * A little hop on the spot, now and then, while the corner companion rests:
 *
 *   RESTING → JUMPING_UP → FLOATING → LANDING → RESTING
 *
 * JUMPING_UP: a quick crouch (squash), then up, fast at first and slowing to the top,
 *   stretched a little at take-off.
 * FLOATING:   a short hang at the top.
 * LANDING:    down with gravity (slow, then faster), a squash on touching down, a tiny
 *   bounce, and settled.
 *
 * Pure: hopAt() gives the offset and squash for a moment of the hop. The motion model
 * (motion.js) adds the offset to where it is drawn, never to where it is, so it always
 * comes down exactly where it took off.
 */
export const HOP = { RESTING: 'RESTING', JUMPING_UP: 'JUMPING_UP', FLOATING: 'FLOATING', LANDING: 'LANDING' };

const CROUCH_MS = 110;
const RISE_MS = 290;
const HANG_MS = 170;
const FALL_MS = 260;
const SQUASH_MS = 110;
const BOUNCE_MS = 170;
const SETTLE_MS = 90;
export const HOP_MS = CROUCH_MS + RISE_MS + HANG_MS + FALL_MS + SQUASH_MS + BOUNCE_MS + SETTLE_MS; // 1200
/** Rest between hops: a few seconds, never the same twice. */
export const PAUSE_MS = [2400, 4400];
/** The first hop comes a little after it settles. */
export const FIRST_HOP_MS = 1600;

const CROUCH = { x: 1.07, y: 0.9 }; // gathering itself
const STRETCH = { x: 0.95, y: 1.07 }; // pushing off
const DROP = { x: 0.97, y: 1.04 }; // falling, a touch long
const IMPACT = { x: 1.1, y: 0.88 }; // touching down
const BOUNCE = 0.14; // of the hop's height

const smooth = (u) => u * u * (3 - 2 * u);
const mix = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
const ONE = { x: 1, y: 1 };

/** How high it hops for a companion this many px tall: about a quarter of itself. */
export const hopHeight = (size) => Math.round(Math.min(18, Math.max(10, size * 0.24)));

/** The time before the next hop. */
export const hopPause = (rng = Math.random) => PAUSE_MS[0] + rng() * (PAUSE_MS[1] - PAUSE_MS[0]);

/**
 * The hop at `ms` after it began, `height` px high: phase, upward offset `y`
 * (negative is up) and squash `sx`, `sy` (about the feet). `done` once it has settled.
 */
export function hopAt(ms, height) {
  let t = Math.max(0, ms);
  if (t < CROUCH_MS) {
    return { phase: HOP.JUMPING_UP, y: 0, ...scale(mix(ONE, CROUCH, smooth(t / CROUCH_MS))), done: false };
  }
  t -= CROUCH_MS;
  if (t < RISE_MS) {
    const u = t / RISE_MS;
    const y = -height * (1 - (1 - u) ** 3); // launched fast, slowing to the top
    const s = u < 0.25 ? mix(CROUCH, STRETCH, smooth(u / 0.25)) : mix(STRETCH, ONE, smooth((u - 0.25) / 0.75));
    return { phase: HOP.JUMPING_UP, y, ...scale(s), done: false };
  }
  t -= RISE_MS;
  if (t < HANG_MS) {
    return { phase: HOP.FLOATING, y: -height, ...scale(ONE), done: false };
  }
  t -= HANG_MS;
  if (t < FALL_MS) {
    const u = t / FALL_MS;
    return { phase: HOP.LANDING, y: -height * (1 - u * u), ...scale(mix(ONE, DROP, u * u)), done: false }; // gravity
  }
  t -= FALL_MS;
  if (t < SQUASH_MS) {
    return { phase: HOP.LANDING, y: 0, ...scale(mix(IMPACT, ONE, smooth(t / SQUASH_MS))), done: false };
  }
  t -= SQUASH_MS;
  if (t < BOUNCE_MS) {
    return { phase: HOP.LANDING, y: -height * BOUNCE * Math.sin(Math.PI * (t / BOUNCE_MS)), ...scale(ONE), done: false };
  }
  t -= BOUNCE_MS;
  if (t < SETTLE_MS) return { phase: HOP.LANDING, y: 0, ...scale(ONE), done: false };
  return { phase: HOP.RESTING, y: 0, sx: 1, sy: 1, done: true };
}

function scale(s) {
  return { sx: s.x, sy: s.y };
}
