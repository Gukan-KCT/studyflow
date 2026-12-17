/**
 * Geometry of the tree. Every branch gets its angle, length and the moment it
 * appears from its own position in the tree ("LRL"), so growing adds twigs to
 * the same tree instead of drawing a different one.
 *
 * `growth` is stage index + progress inside the stage: 0 seed, 1 sprout,
 * 2 small plant, 3 young, 4 growing, 5 mature, 6 fully developed.
 */
export const GROUND_Y = 250;
const ROOT = { x: 200, y: GROUND_Y };
export const FIRST_TREE = 2;

// Trunk length at growth 2, 3, 4, 5 and 6
const TRUNK = [20, 32, 42, 51, 58];

/** Stable number in 0..1 for a string. */
export function noise(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** `level` is the outermost ring of twigs, `part` how much of that ring has grown. */
function measure(growth) {
  const g = Math.max(FIRST_TREE, Math.min(6, growth));
  const level = Math.min(5, Math.floor(g));
  const part = g - level;
  const i = level - FIRST_TREE;
  return { level, part, trunk: TRUNK[i] + (TRUNK[i + 1] - TRUNK[i]) * part };
}

export function buildTree(growth) {
  const { level: last, part, trunk } = measure(growth);
  const branches = [];
  const leaves = [];
  const tips = [];
  const leafSize = 0.35 + 0.13 * (last - 1 + part);

  const grow = (x, y, angle, length, level, path) => {
    const bend = (noise(`${path}b`) - 0.5) * 0.25;
    const x2 = x + Math.sin(angle + bend) * length;
    const y2 = y - Math.cos(angle + bend) * length;
    const cx = x + Math.sin(angle) * length * 0.55;
    const cy = y - Math.cos(angle) * length * 0.55;
    const left = Math.max(0, last - 1 + part - level);
    branches.push({ path, level: path.length, d: `M${x.toFixed(1)} ${y.toFixed(1)}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`, width: Math.max(1.4, (left + 1) ** 1.35 * 1.15) });

    const children = ['L', 'R'].filter((side) => level + 1 < last || (level + 1 === last && noise(`${path}${side}g`) < part));
    // Leaves sit on the outer rings; the innermost of them thins out as the crown moves on
    const fade = level === last - 2 ? 1 - part : 1;
    if (children.length === 0 || (level >= last - 2 && fade > 0.05)) {
      const r = ((level >= last - 1 ? 11 : 13) + noise(`${path}r`) * 6) * leafSize * (children.length ? fade : 1);
      leaves.push({ path, x: x2, y: y2, r, shade: Math.floor(noise(`${path}s`) * 3) });
    }
    if (children.length === 0) tips.push({ path, x: x2, y: y2, pick: noise(`${path}p`) });

    const spread = 0.34 + noise(`${path}w`) * 0.24;
    const ratio = 0.72 + noise(`${path}l`) * 0.12;
    for (const side of children) grow(x2, y2, angle * 0.85 + (side === 'L' ? -spread : spread), length * ratio, level + 1, `${path}${side}`);
  };
  grow(ROOT.x, ROOT.y, 0, trunk, 0, 'T');

  // Blossom opens little by little in the mature stage, fruit in its second half
  const bloom = last === 5 ? part : 0;
  return {
    branches,
    leaves: leaves.sort((a, b) => a.shade - b.shade),
    flowers: tips.filter((t) => t.pick < 0.35 * bloom),
    fruits: tips.filter((t) => t.pick > 1 - 0.28 * Math.max(0, bloom * 2 - 1)),
    top: Math.min(...leaves.map((l) => l.y - l.r)),
  };
}

/** Pines grow in tiers instead of forks. */
export function buildPine(growth) {
  const { level, part, trunk } = measure(growth);
  const height = trunk * 3.1;
  const count = level + part;
  const tiers = Array.from({ length: Math.ceil(count) }, (_, i) => {
    const bottom = GROUND_Y - height * (0.16 + (0.72 * i) / count);
    const top = GROUND_Y - height * Math.min(1, 0.16 + (0.72 * Math.min(i + 1, count)) / count + 0.17);
    const half = height * 0.3 * (1 - (i / count) * 0.72);
    return { i, top, bottom, half, shade: i % 3 };
  });
  return { height, tiers, top: GROUND_Y - height };
}
