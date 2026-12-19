import { GRID } from './pixelArt.js';
import { PIXEL } from '../tree/Companion.jsx';

/*
 * The corner companion's parachute, drawn in the same 32-pixel grid as the
 * character so its pixels match. Only Sprig.jsx's corner companion uses it,
 * on its flight round the screen after a drag (flights.js). Sprig.jsx opens,
 * folds and sways it every frame through `ref`; the character hangs from it
 * with both arms raised, holding the strings.
 */

const TOP = -8; // grid row of the canopy's top (above the character's head)
const LEFT = 1; // grid column of its left edge; it is 30 pixels wide
const HALF = [5, 8, 10, 12, 13, 14, 14, 15, 15]; // half-widths of the dome, row by row
const PANEL = 6; // pixels per coloured panel
const COLORS = ['#ff6b6b', '#ffd166', '#06d6a0', '#4d96ff', '#c77dff'];
const SEAMS = ['#c94b55', '#d9a640', '#04a37a', '#2f6fcc', '#9455c9'];
const OUTLINE = '#3a2c48';
const STRING = '#5b4a3e';
/** Where the strings meet the character: its raised hands (pixelArt ARM_UP and its mirror). */
export const HARNESS = Object.freeze({ left: { x: 5, y: 16.5 }, right: { x: 27, y: 16.5 } });
/** The point the canopy opens and sways around, in the character's own drawing units. */
export const PIVOT = Object.freeze({ x: 0, y: PIXEL * (HARNESS.left.y - 31) });

/** The canopy as pixel runs: [{ x, y, w, fill }]. */
function canopyRuns() {
  const cells = [];
  HALF.forEach((hw, r) => {
    const from = 15 - hw;
    const to = 14 + hw;
    const above = r > 0 ? HALF[r - 1] : 0;
    for (let c = from; c <= to; c += 1) {
      const edge = c === from || c === to || r === 0 || c < 15 - above || c > 14 + above;
      const panel = Math.min(COLORS.length - 1, Math.floor(c / PANEL));
      let fill = COLORS[panel];
      if (edge) fill = OUTLINE;
      else if (r >= 2 && c % PANEL === 0) fill = SEAMS[panel];
      else if (r === 2 && c >= 8 && c <= 10) fill = '#fff6d8'; // a little shine
      cells.push({ x: c, y: r, fill });
    }
  });
  // The scalloped hem: each panel bulges down a pixel between the seams
  for (let k = 0; k < COLORS.length; k += 1) {
    for (let c = k * PANEL + 1; c <= k * PANEL + PANEL - 2; c += 1) cells.push({ x: c, y: HALF.length, fill: OUTLINE });
  }
  // Merge neighbours of one colour into runs, so the canopy is a handful of rects
  const runs = [];
  for (const cell of cells) {
    const last = runs.at(-1);
    if (last && last.y === cell.y && last.fill === cell.fill && last.x + last.w === cell.x) last.w += 1;
    else runs.push({ ...cell, w: 1 });
  }
  return runs.map((run) => ({ ...run, x: run.x + LEFT, y: run.y + TOP }));
}
const RUNS = canopyRuns();
const HEM_Y = TOP + HALF.length + 1;
const STRINGS = [
  [LEFT + 1.5, HARNESS.left], [LEFT + 8.5, HARNESS.left],
  [LEFT + 21.5, HARNESS.right], [LEFT + 28.5, HARNESS.right],
];

export default function Parachute({ ref }) {
  return (
    <g ref={ref} className="sg-chute" data-testid="sprig-parachute" opacity="0" transform="scale(0)">
      <g transform={`scale(${PIXEL}) translate(${-GRID / 2} -31)`}>
        <g stroke={STRING} strokeWidth="0.45" shapeRendering="crispEdges">
          {STRINGS.map(([x, to]) => <line key={x} x1={x} y1={HEM_Y - 0.5} x2={to.x} y2={to.y} />)}
        </g>
        <g shapeRendering="crispEdges">
          {RUNS.map((r) => <rect key={`${r.x},${r.y}`} x={r.x} y={r.y} width={r.w} height="1" fill={r.fill} />)}
        </g>
      </g>
    </g>
  );
}

/** The canopy's transform and opacity for one frame: unfolds from the hands, sways around them. */
export function chuteFrame({ canopy, sway }) {
  const open = Math.max(0, Math.min(1.1, canopy));
  const sx = 0.3 + 0.7 * open;
  const sy = Math.max(0.02, open);
  return {
    transform: `translate(${PIVOT.x} ${PIVOT.y.toFixed(2)}) rotate(${sway.toFixed(2)}) scale(${sx.toFixed(3)} ${sy.toFixed(3)}) translate(${-PIVOT.x} ${(-PIVOT.y).toFixed(2)})`,
    opacity: Math.min(1, open * 3).toFixed(3),
  };
}
