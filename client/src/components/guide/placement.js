/**
 * Where the guide stands and where its bubble goes. Pure geometry on viewport
 * rectangles ({ left, top, right, bottom, width, height }), so it is testable.
 */

export const HIGHLIGHT_PAD = 6;
const EDGE = 8; // keep this far from the window's edges

export const box = (x, y, w, h) => ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h });
export const padRect = (r, pad = HIGHLIGHT_PAD) => box(r.left - pad, r.top - pad, r.width + pad * 2, r.height + pad * 2);
export const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

const overlap = (a, b) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

/** The avatar's home: the bottom-right corner, as Sprig's dock places it. */
export const homeBox = (view, size, gap) => box(view.w - gap - size, view.h - gap - size, size, size);

/**
 * A spot beside `target` for an avatar of `size`: inside the window, not over the
 * target and, as far as possible, not over any of the `obstacles` (buttons, links,
 * fields). Prefers the right side, then the left, then above and below.
 */
export function placeAvatar({ target: t, view, size, obstacles = [], margin = 10 }) {
  const nearTop = t.top + Math.min(t.height / 2, 48) - size / 2; // beside the start of tall sections
  const candidates = [
    [t.right + margin, t.top], [t.right + margin, nearTop],
    [t.left - margin - size, t.top], [t.left - margin - size, nearTop],
    [t.right - size, t.top - margin - size], [t.left, t.top - margin - size],
    [t.right - size, t.bottom + margin], [t.left, t.bottom + margin],
  ];
  const area = size * size;
  let best = null;
  for (const [cx, cy] of candidates) {
    const x = clamp(cx, EDGE, view.w - size - EDGE);
    const y = clamp(cy, EDGE, view.h - size - EDGE);
    const b = box(x, y, size, size);
    const covered = overlap(b, t) / area;
    const blocked = obstacles.reduce((sum, o) => sum + overlap(b, o), 0) / area;
    const score = covered * 100 + blocked * 40 + Math.hypot(x - cx, y - cy) * 0.15;
    if (!best || score < best.score) best = { x, y, score };
  }
  return { x: best.x, y: best.y };
}

/**
 * Where the bubble goes: beside the avatar, inside the window, off the target when
 * there is room. `tail` says which edge of the bubble points at the avatar, and where.
 */
export function placeBubble({ avatar: a, bubble: { w, h }, target, view, gap = 10 }) {
  const cy = a.top + a.height / 2;
  const cx = a.left + a.width / 2;
  const candidates = [
    ['right', a.left - gap - w, cy - h / 2], ['right', a.left - gap - w, a.bottom - h], ['right', a.left - gap - w, a.top],
    ['bottom', a.right - w, a.top - gap - h], ['bottom', cx - w / 2, a.top - gap - h], ['bottom', a.left, a.top - gap - h],
    ['left', a.right + gap, cy - h / 2], ['left', a.right + gap, a.bottom - h], ['left', a.right + gap, a.top],
    ['top', a.right - w, a.bottom + gap], ['top', cx - w / 2, a.bottom + gap], ['top', a.left, a.bottom + gap],
  ];
  const area = w * h;
  let best = null;
  for (const [edge, wantX, wantY] of candidates) {
    const x = clamp(wantX, EDGE, view.w - w - EDGE);
    const y = clamp(wantY, EDGE, view.h - h - EDGE);
    const b = box(x, y, w, h);
    const score =
      (overlap(b, a) / area) * 400 +
      (target ? (overlap(b, target) / area) * 60 : 0) +
      Math.hypot(x - wantX, y - wantY) * 0.2;
    if (!best || score < best.score) best = { x, y, edge, score };
  }
  const along = best.edge === 'left' || best.edge === 'right' ? cy - best.y : cx - best.x;
  const length = best.edge === 'left' || best.edge === 'right' ? h : w;
  return { x: best.x, y: best.y, tail: { edge: best.edge, at: clamp(along, 16, length - 16) } };
}
