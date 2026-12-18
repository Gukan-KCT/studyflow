import TreeScene from './TreeScene.jsx';
import { ISLAND } from './Island.jsx';

/** The tree as it looks fully developed, with everything on the island grown in. */
export const FULL_TREE = Object.freeze({
  stage: 'full', name: 'Fully developed tree', index: 6, progress: 0, reached: Math.max(...ISLAND.map((e) => e.at)),
});

const TREE_SLOTS = ['species', 'background', 'season', 'decoration', 'effect'];

/**
 * A fully grown tree dressed in the given tree settings: species, background,
 * season, decoration and effect, all in one scene. It never shows the
 * companion, so tree and avatar settings stay apart.
 */
export default function TreePreview({ equipped, className, still, label }) {
  const look = Object.fromEntries(TREE_SLOTS.map((s) => [s, equipped?.[s]]));
  return <TreeScene tree={FULL_TREE} equipped={look} className={className} instant still={still} label={label ?? 'Your fully grown tree with the chosen collection items'} />;
}
