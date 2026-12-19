/*
 * The corner companion's flight around the screen. Only the floating assistant
 * does this (Sprig.jsx); the My Tree character and the previews never fly.
 * Nothing here starts on its own: the student drags it somewhere and lets go,
 * and then it sets off from there:
 *
 *   JETPACK     fires up where it was put down, then launches upwards
 *   FLYING      to the nearer side of the window, right across to the other, and up
 *   PARACHUTE   near the top the flames die and the canopy opens
 *   DESCENDING  floats all the way down, drifting and swinging, and folds the canopy
 *   RETURNING   only then the jetpack fires up again and flies it home, to the
 *               bottom-right corner, where it sets down and the flames go out
 *
 * The whole flight is one smooth curve: `x` and `y` each run through a few
 * moments in time (keys), never overshooting them, so it stays inside the
 * window and its speed never jumps from one phase to the next. The last key is
 * the corner itself, so however often it flies, nothing drifts.
 *
 * Positions are px offsets from the dock's corner (negative y is up), like every
 * other movement in motion.js. Pure functions, so every frame can be tested.
 */

/** Where a flight stands. The dock shows these as its state. */
export const PHASE = Object.freeze({
  IDLE: 'idle', JETPACK: 'jetpack', FLYING: 'flying', PARACHUTE: 'parachute', DESCENDING: 'descending', RETURNING: 'returning',
});

/** How far the parachute's canopy can reach above Sprig's own box, as a share of its size (with its sway). */
export const CANOPY_RISE = 0.4;
/** How far the jetpack's flames, sparks and smoke can reach below it. */
export const FLAME_DROP = 0.36;

const IGNITE_MS = 650; // on the spot, the jetpack sputters into life
const LAUNCH_MS = 500; // the first part of the climb still counts as the launch
const OPEN_MS = 800; // the canopy unfolds
const FOLD_MS = 450; // and folds again once it is all the way down
const REIGNITE_MS = 400; // the jetpack fires up again for the way home
const TOUCHDOWN_MS = 340; // in its corner: gives a little at the knees, and the flames go out
const EDGE = 4; // px kept free at the window's edges
const CATCH_UP = 14; // per second: how fast a leftover distance (from the hand, or a resized window) fades out

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smooth = (u) => u * u * (3 - 2 * u);
const ramp = (u, from, to) => smooth(clamp((u - from) / (to - from), 0, 1));
const lerp = (a, b, u) => a + (b - a) * u;

/**
 * A smooth curve through `keys` ([[ms, value], …]) that never overshoots them
 * (monotone cubic), standing still at both ends.
 */
export function curve(keys) {
  const n = keys.length;
  const d = keys.slice(1).map(([t, v], i) => (v - keys[i][1]) / (t - keys[i][0]));
  const m = keys.map((_, i) => {
    if (i === 0 || i === n - 1 || d[i - 1] * d[i] <= 0) return 0;
    return (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]);
  });
  return (ms) => {
    if (ms <= keys[0][0]) return keys[0][1];
    if (ms >= keys[n - 1][0]) return keys[n - 1][1];
    let i = 0;
    while (ms > keys[i + 1][0]) i += 1;
    const [t0, a] = keys[i];
    const [t1, b] = keys[i + 1];
    const h = t1 - t0;
    const u = (ms - t0) / h;
    const u2 = u * u;
    const u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * a + (u3 - 2 * u2 + u) * h * m[i] + (3 * u2 - 2 * u3) * b + (u3 - u2) * h * m[i + 1];
  };
}

/**
 * Plan a flight from `from` (where it was let go) round the window, whose edges
 * are `bounds` (motion.js boundsFor), to `home`: the bottom-right corner, { 0, 0 },
 * or its place on the open chat that covers that corner.
 *   off: how far from `from` it is drawn right now, and how fast it moves
 *        ({ x, y, vx, vy }, px and px/s); this fades out instead of jumping.
 *   like: an earlier plan whose timing to keep (the window was resized mid-flight)
 *   at:   the moment of the flight `off` belongs to
 */
export function planFlight(from, { home = { x: 0, y: 0 }, size, bounds, off = null, like = null, at = 0 }) {
  const L = bounds.minX + EDGE;
  const R = Math.max(L, bounds.maxX - EDGE);
  const T = bounds.minY + size * CANOPY_RISE; // room for the canopy above it
  const B = Math.max(T, bounds.maxY - size * FLAME_DROP); // and for the flames below it
  const tall = B - T;
  const wide = R - L;

  // To the side it is nearer to, across to the other, then back over the middle to open the parachute
  const fromRight = like ? like.fromRight : from.x > (L + R) / 2;
  const near = fromRight ? R : L;
  const far = fromRight ? L : R;
  const openX = far + (near - far) * 0.42;
  const lift = Math.min(from.y, B); // clear of the bottom edge first, so the flames always show
  // It comes down on the side away from its corner, so the way home is a real flight
  const lowY = T + tall * 0.74;
  const inset = Math.min(wide / 2, size * 0.5); // swinging under the canopy it needs a little room at the sides
  const lowX = clamp(openX - wide * 0.16, L + inset, R - inset);

  const times = like?.times ?? (() => {
    const t1 = IGNITE_MS;
    const t2 = t1 + clamp(800 + Math.abs(from.x - near) * 0.9, 950, 1700);
    const across = clamp(900 + wide * 0.85, 1300, 2600);
    const t3 = t2 + across;
    const t4 = t3 + clamp(700 + Math.abs(openX - far) * 0.9, 1000, 1700);
    const t5 = t4 + OPEN_MS;
    const t6 = t5 + clamp(2400 + tall * 2, 2800, 4600);
    const folded = t6 + FOLD_MS;
    const go = folded + REIGNITE_MS;
    const t7 = go + clamp(1200 + Math.hypot(home.x - lowX, home.y - lowY) * 1.3, 1600, 3000);
    return { t1, t2, t3, t4, t5, t6, folded, go, t7, end: t7 + TOUCHDOWN_MS, across };
  })();
  const { t1, t2, t3, t4, t5, t6, folded, go, t7, end, across } = times;

  return {
    from: { x: from.x, y: from.y }, home: { x: home.x, y: home.y }, size, bounds, times, total: end, off, at,
    lift, fromRight,
    // Still between t6 and go: the canopy folds and the jetpack lights before it sets off for home
    x: curve([[t1, from.x], [t2, near], [t3, far], [t4, openX], [t6, lowX], [go, lowX], [t7, home.x]]),
    // Its highest and lowest points fall between the far left and the far right, so it never stops dead on the way
    y: curve([
      [t1, lift], [t2 + across * 0.1, T + tall * 0.28], [t2 + across * 0.55, T + tall * 0.68], [t4, T], [t5, T + Math.min(14, tall)],
      [t6, lowY], [go, lowY], [t7, home.y],
    ]),
    swing: Math.min(size * 0.3, 22, inset),
    swings: Math.max(2, Math.round((t6 - t5) / 1500)),
    arch: clamp(Math.min(tall * 0.3, 220), 0, Math.max(0, Math.min(lowY, home.y) - T)), // it climbs on the way home, then comes down onto it
    phases: [
      [PHASE.JETPACK, t1 + LAUNCH_MS], [PHASE.FLYING, t4], [PHASE.PARACHUTE, t5], [PHASE.DESCENDING, folded], [PHASE.RETURNING, end],
    ],
  };
}

/** Which phase `ms` falls in, and how far through it (0..1). */
export function phaseOf(f, ms) {
  let start = 0;
  for (const [name, end] of f.phases) {
    if (ms < end) return { name, u: clamp((ms - start) / (end - start), 0, 1) };
    start = end;
  }
  return { name: PHASE.IDLE, u: 1 };
}

/** The leftover distance from the hand (or from a resize), fading out without a jolt. */
function leftover(f, ms) {
  if (!f.off) return { x: 0, y: 0 };
  const s = Math.max(0, ms - f.at) / 1000;
  const e = Math.exp(-CATCH_UP * s);
  const { x, y, vx = 0, vy = 0 } = f.off;
  return { x: (x + (vx + CATCH_UP * x) * s) * e, y: (y + (vy + CATCH_UP * y) * s) * e };
}

/**
 * The pose `ms` into a flight: { phase, x, y, r, sx, sy, canopy (0…1),
 * sway (deg), thrust (0…1), done }.
 */
export function flightAt(f, ms) {
  const { name, u } = phaseOf(f, ms);
  if (name === PHASE.IDLE) return { phase: name, left: leftover(f, ms), x: f.home.x, y: f.home.y, r: 0, sx: 1, sy: 1, canopy: 0, sway: 0, thrust: 0, done: true };
  const { t1, t5, t6, folded, go, t7, end } = f.times;
  let x = f.x(ms);
  let y = f.y(ms);
  let sx = 1;
  let sy = 1;
  let canopy = 0;
  let sway = 0;
  let thrust = 0;
  let swingTilt = 0;
  let lean = 1; // how much it leans into the way it goes

  if (name === PHASE.JETPACK) {
    if (ms < t1) {
      // Sputters into life: a shiver and a crouch, lifting clear of the bottom edge before the flames grow
      const v = ms / t1;
      x += Math.sin(v * Math.PI * 9) * (1 - v) * 1.2;
      y = lerp(f.from.y, f.lift, smooth(Math.min(1, v / 0.35)));
      thrust = 0.8 * ramp(v, 0.35, 1);
      sx = 1 + 0.07 * smooth(v);
      sy = 1 - 0.09 * smooth(v);
    } else {
      // And up: stretched by the push
      const v = (ms - t1) / LAUNCH_MS;
      thrust = lerp(0.8, 1, smooth(v));
      sx = lerp(1.07, 0.96, smooth(v));
      sy = lerp(0.91, 1.05, smooth(v));
    }
  } else if (name === PHASE.FLYING) {
    const ease = ramp(u, 0, 0.15);
    sx = lerp(0.96, 1, ease);
    sy = lerp(1.05, 1, ease);
    thrust = 1 - 0.25 * ramp(u, 0.7, 1);
  } else if (name === PHASE.PARACHUTE) {
    // The flames die away as the canopy catches the air
    thrust = 0.75 * (1 - ramp(u, 0, 0.6));
    canopy = ramp(u, 0.1, 1);
    lean = 1 - smooth(u);
  } else if (name === PHASE.DESCENDING) {
    const down = clamp((ms - t5) / (t6 - t5), 0, 1);
    const turn = 2 * Math.PI * f.swings * down;
    const size = Math.sin(Math.PI * down);
    x += f.swing * Math.sin(turn) * size;
    swingTilt = -7 * Math.cos(turn) * size;
    sway = 5 * Math.sin(turn - 0.6) * size;
    canopy = 1 - ramp(ms, t6, folded); // all the way down: the canopy folds away
    lean = 0;
  } else if (ms < go) {
    // The canopy is gone; the jetpack sputters into life again for the way home
    const v = (ms - folded) / (go - folded);
    x += Math.sin(v * Math.PI * 7) * (1 - v) * 1.2;
    thrust = 0.9 * ramp(v, 0.2, 1);
    sx = 1 + 0.07 * smooth(v);
    sy = 1 - 0.09 * smooth(v);
  } else if (ms < t7) {
    // Up and away on full flames, over in an arc, and down onto its corner, braking
    const v = (ms - go) / (t7 - go);
    y -= f.arch * Math.sin(Math.PI * v) ** 2;
    thrust = lerp(0.9, 1, ramp(v, 0, 0.1)) - 0.35 * ramp(v, 0.6, 1);
    const push = ramp(v, 0, 0.12);
    const ease = ramp(v, 0.12, 0.35);
    sx = lerp(lerp(1.07, 0.96, push), 1, ease);
    sy = lerp(lerp(0.91, 1.05, push), 1, ease);
  } else {
    // There: the flames go out as it sets down
    const v = (ms - t7) / (end - t7);
    thrust = 0.65 * (1 - ramp(v, 0, 0.8));
    const give = Math.sin(Math.PI * v) ** 2;
    sx = 1 + 0.06 * give;
    sy = 1 - 0.08 * give;
  }

  const vx = ((f.x(ms + 8) - f.x(ms - 8)) / 16) * 1000;
  const rest = leftover(f, ms);
  x += rest.x;
  y += rest.y;
  // Near the bottom edge the flames shorten to the room there is (their length is 0.35 + 0.65 × thrust, see jetFrame)
  const room = (f.bounds.maxY + 2 - y) / (f.size * FLAME_DROP);
  thrust = clamp(Math.min(thrust, (room - 0.35) / 0.65), 0, 1);
  return { phase: name, x, y, r: 14 * Math.tanh(vx / 900) * lean + swingTilt, sx, sy, canopy, sway, thrust, done: false };
}
