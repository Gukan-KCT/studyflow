import { bounceBack, idleOffset } from '../sprig/behavior.js';

/**
 * How Sprig moves, for the one animation loop in Sprig.jsx. Offsets are px from
 * its home corner (negative = left / up), as everywhere else in Sprig.
 *
 * Modes: idle (floating at home), drag, return (bouncing home after a drag),
 * travel (the guide walking it somewhere) and perch (floating where the guide left it).
 */

const easeInOut = (p) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);

/** A calm walk: longer for longer distances, never more than about a second. */
export const travelMs = (distance) => Math.round(Math.min(1100, 380 + distance * 0.75));

/** Where a walk from `from` to `to` is after `t` ms: eased, with a small hop in the middle. */
export function travelPose({ from, to, ms }, t, { reduced = false } = {}) {
  if (reduced || ms <= 0 || t >= ms) return { x: to.x, y: to.y, done: true };
  const p = Math.max(0, t / ms);
  const e = easeInOut(p);
  const lift = Math.min(16, Math.hypot(to.x - from.x, to.y - from.y) * 0.05) * Math.sin(Math.PI * p);
  return { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e - lift, done: false };
}

/** Where Sprig is now, in any mode. `phase` and `done` tell the loop a move has finished. */
export function poseOf(m, now, { reduced = false } = {}) {
  if (m.mode === 'drag') return { x: m.drag.x, y: m.drag.y, squash: 0 };
  if (m.mode === 'return') return bounceBack(m.drop, now - m.releasedAt, { reduced });
  if (m.mode === 'travel') return { ...travelPose(m.travel, now - m.travel.start, { reduced }), squash: 0 };
  const base = m.mode === 'perch' ? m.perch : { x: 0, y: 0 };
  if (reduced) return { x: base.x, y: base.y, squash: 0 };
  // Ease back into floating, so it never jumps
  const ease = Math.min(1, (now - m.idleSince) / 900);
  const f = idleOffset(now);
  return { x: base.x + f.x * ease, y: base.y + f.y * ease, squash: 0 };
}
