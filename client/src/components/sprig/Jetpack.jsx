import { useId } from 'react';
import { GRID } from './pixelArt.js';
import { PIXEL } from '../tree/Companion.jsx';

/*
 * The corner companion's jetpack, drawn in the same 32-pixel grid as the
 * character so its pixels match. Only Sprig.jsx's corner companion uses it,
 * on its flight round the screen after a drag (flights.js).
 *
 * Two tanks on its back peek out either side of the body, drawn behind the
 * character; flames, a warm glow, sparks and puffs of smoke pour from their
 * nozzles. Sprig.jsx sets the
 * flames' size every frame through `ref` (jetFrame), from the flight's thrust.
 */

const OUTLINE = '#3a2c48';
const METAL = '#9aa5b1';
const SHINE = '#dde4ec';
const SHADE = '#6f7a88';
const BAND = '#ff6b6b';
const NOZZLE = '#4a4f5a';
/** Grid columns of the left tank (4 wide); the right one is its mirror. */
const TANK_X = 6;
const TANK_TOP = 18;
const TANK_BOTTOM = 26;
/** Grid row where the flames leave the nozzles. */
export const NOZZLE_Y = 28;

function tank(x0) {
  const rects = [];
  const mirror = x0 > GRID / 2;
  for (let y = TANK_TOP; y <= TANK_BOTTOM; y += 1) {
    for (let x = x0; x < x0 + 4; x += 1) {
      const edge = x === x0 || x === x0 + 3 || y === TANK_TOP || y === TANK_BOTTOM;
      const inner = mirror ? x0 + 3 - x : x - x0; // 0 at the outer edge
      let fill = METAL;
      if (edge) fill = OUTLINE;
      else if (y === TANK_TOP + 2) fill = BAND;
      else if (inner === 1) fill = SHINE;
      else if (inner === 2 && y > TANK_TOP + 4) fill = SHADE;
      rects.push({ x, y, fill });
    }
  }
  // The nozzle under each tank
  rects.push({ x: x0 + 1, y: TANK_BOTTOM + 1, fill: NOZZLE }, { x: x0 + 2, y: TANK_BOTTOM + 1, fill: NOZZLE });
  return rects;
}
const TANKS = [...tank(TANK_X), ...tank(GRID - TANK_X - 4)];
/** Where the flames start: the middle of each nozzle. */
const JETS = [TANK_X + 2, GRID - TANK_X - 2];

/** Two flame frames that take turns (CSS), so the fire flickers in whole pixels. */
const FLAME_A = [
  { x: -1, y: 0, w: 2, h: 4, fill: '#ff6b35' }, { x: -1, y: 0, w: 2, h: 2, fill: '#ffd166' }, { x: -0.5, y: 0, w: 1, h: 1, fill: '#fff6d8' },
  { x: -0.5, y: 4, w: 1, h: 1, fill: '#ff6b35' },
];
const FLAME_B = [
  { x: -1, y: 0, w: 2, h: 3, fill: '#ff6b35' }, { x: -1, y: 0, w: 2, h: 2, fill: '#ffd166' }, { x: -0.5, y: 0, w: 1, h: 1, fill: '#fff6d8' },
  { x: -1, y: 3, w: 1, h: 1, fill: '#ff6b35' }, { x: 0, y: 4, w: 1, h: 1, fill: '#ffd166' },
];
/** Sparks drifting down from each nozzle, at staggered times (CSS). */
const SPARKS = [[-1.4, 0], [0.6, 0.18], [-0.4, 0.36], [1.1, 0.54]];

/** Puffs of smoke that grow and fade below the flames: [x, delay]. */
const PUFFS = [[-1.2, 0], [0.4, 0.3], [-0.6, 0.6]];

export default function Jetpack({ ref }) {
  const glow = `${useId()}-glow`;
  return (
    <g className="sg-jetpack" data-testid="sprig-jetpack">
      <g transform={`scale(${PIXEL}) translate(${-GRID / 2} -31)`}>
        <g shapeRendering="crispEdges">
          {TANKS.map((r) => <rect key={`${r.x},${r.y}`} x={r.x} y={r.y} width="1" height="1" fill={r.fill} />)}
        </g>
        <g ref={ref} className="sg-flames" data-testid="sprig-flames" opacity="0">
          <radialGradient id={glow}>
            <stop offset="0" stopColor="#ffb347" stopOpacity="0.75" />
            <stop offset="0.5" stopColor="#ff7b35" stopOpacity="0.32" />
            <stop offset="1" stopColor="#ff6b35" stopOpacity="0" />
          </radialGradient>
          {JETS.map((x) => <ellipse key={x} className="sg-jet-glow" cx={x} cy={NOZZLE_Y + 3} rx="5.5" ry="7" fill={`url(#${glow})`} />)}
          {JETS.map((x) => (
            <g key={x} transform={`translate(${x} ${NOZZLE_Y})`}>
              <g className="sg-flame sg-flame-a" shapeRendering="crispEdges">
                {FLAME_A.map((r, i) => <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} fill={r.fill} />)}
              </g>
              <g className="sg-flame sg-flame-b" shapeRendering="crispEdges">
                {FLAME_B.map((r, i) => <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} fill={r.fill} />)}
              </g>
              {PUFFS.map(([dx, delay]) => (
                <rect key={`puff${dx}`} className="sg-puff" x={dx} y="4.5" width="1.6" height="1.6" rx="0.4" fill="#c9ced8" style={{ animationDelay: `${delay}s` }} />
              ))}
              {SPARKS.map(([dx, delay]) => (
                <rect key={dx} className="sg-spark" x={dx} y="2" width="0.7" height="0.7" fill="#ffd166" style={{ animationDelay: `${delay}s` }} />
              ))}
            </g>
          ))}
        </g>
      </g>
    </g>
  );
}

/** The flames' transform and opacity for one frame: longer and brighter with more thrust. */
export function jetFrame({ thrust }) {
  const t = Math.max(0, Math.min(1, thrust));
  const y = NOZZLE_Y; // the nozzles, in grid rows: the flames grow down from them
  const len = 0.35 + 0.65 * t;
  return {
    transform: `translate(0 ${y}) scale(1 ${len.toFixed(3)}) translate(0 ${-y})`,
    opacity: Math.min(1, t * 2.5).toFixed(3),
  };
}
