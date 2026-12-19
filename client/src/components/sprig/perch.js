/*
 * While the chat is open, the corner companion stands on the chat window's top
 * edge, like a little creature sitting on a box: now and then it walks along
 * the edge or peeks over it. Its corner (the dock's CSS position) never
 * changes; the perch is just where it rests for now (motion.js setHome), as a
 * px offset from that corner. Pure functions, so the spot can be tested.
 */

/** Where along the chat's top edge it stands by default: near the right end, above its corner. */
export const PERCH_ALONG = 0.82;
/** How long it stands still between strolls along the edge (ms). */
export const STROLL_MS = [5000, 9000];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** The 32-pixel art's size on screen, as Sprig.jsx draws it in its box. */
export const artSize = (size) => Math.max(1, Math.round(size / 32)) * 32;

/**
 * The offset from its corner at which Sprig stands on the chat's top edge, its
 * feet on the edge, `along` (0 left … 1 right) of the way along it; null when
 * there is no room above the chat for it.
 *   chat: the chat window's box on screen { left, top, right, width }
 */
export function perchSpot(chat, view, { size, gap }, along = PERCH_ALONG) {
  if (!chat || !(chat.width > 0)) return null;
  const art = artSize(size);
  // Room in its box under the feet: the margin around the art, plus the art's shadow row, less a
  // pixel so the feet sit on the edge's border rather than above it
  const under = (size - art) / 2 + art / 32 - 1;
  const top = chat.top + under - size; // the top of its box when standing there
  if (top < 4) return null;
  const lo = chat.left + 6;
  const hi = chat.right - size - 6;
  if (hi < lo) return null;
  const left = lo + (hi - lo) * clamp(along, 0, 1);
  return { x: Math.round(left - (view.w - gap - size)), y: Math.round(chat.top + under - (view.h - gap)) };
}

/** Somewhere else along the edge to stroll to, clearly away from where it is. */
export function strollTo(along, rng = Math.random) {
  for (let i = 0; i < 20; i += 1) {
    const next = 0.06 + rng() * 0.88;
    if (Math.abs(next - along) >= 0.22) return next;
  }
  return along > 0.5 ? 0.15 : 0.85;
}

export const nextStroll = (rng = Math.random) => STROLL_MS[0] + rng() * (STROLL_MS[1] - STROLL_MS[0]);
