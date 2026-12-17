import { noise } from './treeShape.js';

/**
 * The island fills up with the same milestones that grow the tree. Each entry
 * appears at its milestone (`at`) and stays. Layers: 'back' is behind the island,
 * 'sky' in front of the tree, everything else stands on the ground. Milestones 3, 6, 10, 16, 26 and 40 are new stages of the tree itself.
 */

const Grass = ({ x, y, s = 1, color = '#4f9a4a' }) => (
  <g transform={`translate(${x} ${y}) scale(${s})`} stroke={color} strokeWidth="1.8" fill="none" strokeLinecap="round">
    <path d="M0 0Q-2 -6 -6 -9M0 0Q0 -7 1 -12M0 0Q3 -5 7 -8" />
  </g>
);
const Flower = ({ x, y, s = 1, color, heart = '#f7c948' }) => (
  <g transform={`translate(${x} ${y}) scale(${s})`}>
    <path d="M0 0Q1 -5 0 -10" stroke="#4f9a4a" strokeWidth="1.5" fill="none" strokeLinecap="round" />
    {[0, 72, 144, 216, 288].map((a) => <ellipse key={a} cx="0" cy="-13.4" rx="1.9" ry="2.7" fill={color} transform={`rotate(${a} 0 -10.6)`} />)}
    <circle cx="0" cy="-10.6" r="1.6" fill={heart} />
  </g>
);
const Tulip = ({ x, y, color }) => (
  <g transform={`translate(${x} ${y})`}>
    <path d="M0 0V-10M0 -1Q-5 -4 -5 -9M0 -1Q5 -4 5 -8" stroke="#3f8a45" strokeWidth="1.6" fill="none" strokeLinecap="round" />
    <path d="M-3.6 -16L-1.8 -13.4L0 -16.8L1.8 -13.4L3.6 -16C4.6 -10.5 2 -9 0 -9S-4.6 -10.5 -3.6 -16Z" fill={color} />
  </g>
);
const Fern = ({ x, y, s = 1 }) => (
  <g transform={`translate(${x} ${y}) scale(${s})`} stroke="#3c8552" strokeWidth="2" fill="none" strokeLinecap="round">
    <path d="M0 0Q-8 -10 -15 -8M0 0Q-5 -15 -9 -17M0 0Q1 -14 1 -20M0 0Q6 -14 11 -16M0 0Q9 -9 16 -7" />
  </g>
);
const Bush = ({ x, y, s = 1, dots }) => (
  <g transform={`translate(${x} ${y}) scale(${s})`}>
    <circle cx="-9" cy="-6" r="7.5" fill="#3f8f50" /><circle cx="9" cy="-6" r="7.5" fill="#3f8f50" /><circle cx="0" cy="-10" r="9.5" fill="#57a85f" />
    {dots && [[-9, -8], [-2, -14], [5, -10], [10, -6], [-4, -5]].map(([dx, dy]) => <circle key={dx} cx={dx} cy={dy} r="1.9" fill={dots} />)}
  </g>
);
const Reeds = ({ x, y }) => (
  <g transform={`translate(${x} ${y})`} strokeLinecap="round" fill="none">
    <path d="M-4 0Q-5 -12 -7 -20M1 0Q1 -14 1 -25M5 0Q7 -10 9 -17" stroke="#6f9a4a" strokeWidth="1.8" />
    <path d="M-7 -20v-5M1 -25v-6M9 -17v-5" stroke="#8a5a34" strokeWidth="3.4" />
  </g>
);
const Butterfly = ({ x, y, color, delay = 0 }) => (
  <g className="tr-firefly" style={{ animationDelay: `${delay}s` }}>
    <path d={`M${x} ${y}q-7 -8 -8 -1q0 5 8 3q8 2 8 -3q-1 -7 -8 1Z`} fill={color} /><path d={`M${x} ${y - 1}v5`} stroke="#4b3524" strokeWidth="1.2" strokeLinecap="round" />
  </g>
);
const Bird = ({ x, y }) => <path d={`M${x - 7} ${y - 2}q4 -4 7 2q3 -6 7 -2`} stroke="#5b6b86" strokeWidth="1.8" fill="none" strokeLinecap="round" />;

const flowers = (color, spots) => spots.map(([x, y, s]) => <Flower key={x} x={x} y={y} s={s} color={color} />);
const tufts = (spots) => spots.map(([x, y, s]) => <Grass key={x} x={x} y={y} s={s} />);

export const ISLAND = [
  { at: 1, name: 'The seed has cracked open' },
  { at: 2, name: 'A first root has taken hold' },
  { at: 4, name: 'First blades of grass', draw: () => tufts([[172, 257, 0.8], [229, 258, 0.8]]) },
  { at: 5, name: 'More grass', draw: () => tufts([[184, 266, 0.9], [216, 267, 0.8]]) },
  { at: 7, name: 'A patch of clover', draw: () => [[160, 266], [166, 264], [163, 261]].map(([x, y]) => <circle key={x} cx={x} cy={y} r="3.1" fill="#57a85f" />) },
  { at: 8, name: 'Pebbles', draw: () => <><ellipse cx="240" cy="268" rx="6" ry="3.8" fill="#a3a8ad" /><ellipse cx="248" cy="270" rx="4" ry="2.7" fill="#bcc0c4" /></> },
  { at: 9, name: 'A small fern', draw: () => <Fern x={148} y={262} s={0.75} /> },
  { at: 11, name: 'Grass is spreading', draw: () => tufts([[134, 272, 1], [262, 274, 1], [200, 278, 0.9]]) },
  { at: 12, name: 'Daisies', draw: () => flowers('#ffffff', [[176, 277, 0.8], [184, 281, 0.9]]) },
  { at: 13, name: 'A second fern', draw: () => <Fern x={256} y={263} s={0.8} /> },
  { at: 14, name: 'A young bush', draw: () => <Bush x={132} y={261} s={0.75} /> },
  { at: 15, name: 'Tall grass', draw: () => tufts([[112, 276, 1.1], [290, 274, 1.1], [226, 284, 1]]) },
  { at: 17, name: 'Stepping stones', draw: () => [[196, 268, 8], [204, 277, 9], [196, 287, 11]].map(([x, y, r]) => <ellipse key={y} cx={x} cy={y} rx={r} ry={r * 0.36} fill="#c9c4b8" />) },
  { at: 18, name: 'Bluebells', draw: () => flowers('#8ea2f2', [[232, 278, 0.9], [240, 282, 1], [249, 279, 0.8]]) },
  { at: 19, name: 'A berry bush', draw: () => <Bush x={292} y={264} s={0.85} dots="#d5473c" /> },
  { at: 20, name: 'Reeds by the shore', draw: () => <Reeds x={338} y={267} /> },
  { at: 21, name: 'More daisies', draw: () => flowers('#ffffff', [[120, 284, 0.9], [129, 287, 1], [139, 285, 0.8]]) },
  { at: 22, name: 'A small pond', draw: () => <><ellipse cx="288" cy="284" rx="24" ry="6.5" fill="#6bb4dc" /><path d="M276 283h9M289 286h10" stroke="#fff" strokeOpacity="0.7" strokeLinecap="round" /></> },
  { at: 23, name: 'A butterfly', layer: 'sky', draw: () => <Butterfly x={262} y={222} color="#f2a33c" /> },
  { at: 24, name: 'Wild grass', draw: () => tufts([[92, 270, 1.1], [316, 280, 1.1], [158, 289, 1]]) },
  { at: 25, name: 'Pink flowers', draw: () => flowers('#f29bb8', [[148, 278, 1], [156, 281, 0.9], [164, 286, 1]]) },
  { at: 27, name: 'Tulips', draw: () => [[222, 291, '#e4574f'], [231, 293, '#f2b632'], [240, 291, '#e4574f']].map(([x, y, c]) => <Tulip key={x} x={x} y={y} color={c} />) },
  { at: 28, name: 'A flowering bush', draw: () => <Bush x={104} y={264} s={0.95} dots="#fbd3e0" /> },
  { at: 29, name: 'A mossy log', draw: () => <g><rect x="318" y="262" width="28" height="9" rx="4.5" fill="#8a6242" /><ellipse cx="344" cy="266.5" rx="3.4" ry="4.5" fill="#d8b48a" /><path d="M321 262Q330 258 338 262Z" fill="#57a85f" /></g> },
  { at: 30, name: 'A second butterfly', layer: 'sky', draw: () => <Butterfly x={128} y={214} color="#8f7bea" delay={-3} /> },
  { at: 31, name: 'More reeds', draw: () => <Reeds x={30} y={270} /> },
  { at: 32, name: 'Purple tulips', draw: () => [[96, 287, '#a06cd5'], [104, 290, '#c58af0'], [112, 288, '#a06cd5']].map(([x, y, c]) => <Tulip key={x} x={x} y={y} color={c} />) },
  { at: 33, name: 'Water lilies', draw: () => <><ellipse cx="281" cy="285" rx="5" ry="1.8" fill="#4f9a4a" /><circle cx="281" cy="283" r="2" fill="#fbd3e0" /><ellipse cx="300" cy="283" rx="4" ry="1.5" fill="#4f9a4a" /></> },
  { at: 34, name: 'A rabbit', draw: () => <g transform="translate(176 270)"><ellipse cx="0" cy="-5" rx="8" ry="5.6" fill="#c9a37c" /><circle cx="8" cy="-10" r="4.4" fill="#d6b491" /><path d="M6.5 -13Q4 -22 7 -22Q9 -21 8.4 -14M9.4 -14Q10 -23 12.4 -21Q13.4 -19 11 -13" fill="#d6b491" /><circle cx="9.6" cy="-10.6" r="0.9" fill="#3a2b20" /><circle cx="-8" cy="-5" r="2.4" fill="#fff" /></g> },
  { at: 35, name: 'A thick bush', draw: () => <Bush x={314} y={257} s={1} /> },
  { at: 36, name: 'A ring of flowers', draw: () => [[150, 254], [166, 251], [236, 251], [250, 254]].map(([x, y], i) => <Flower key={x} x={x} y={y} s={0.7} color={['#f2b632', '#f29bb8'][i % 2]} heart="#fff" />) },
  { at: 37, name: 'Birds overhead', layer: 'sky', draw: () => <g className="tr-cloud"><Bird x={120} y={70} /><Bird x={140} y={60} /><Bird x={102} y={58} /></g> },
  { at: 38, name: 'A snail', draw: () => <g transform="translate(262 291)"><path d="M-8 0H8Q10 -5 8 -6" stroke="#d9b48c" strokeWidth="2.6" fill="none" strokeLinecap="round" /><circle cx="-1" cy="-4" r="4.6" fill="#a8663d" /><circle cx="-1" cy="-4" r="2" fill="#d8955f" /></g> },
  { at: 39, name: 'A duck on the pond', draw: () => <g transform="translate(293 282)"><path d="M-7 -3Q0 2 7 -3Q4 -7 -1 -5Z" fill="#fff" /><circle cx="6" cy="-7" r="3" fill="#fff" /><path d="M8.6 -7l4 1l-4 1Z" fill="#f29a2e" /><circle cx="6.8" cy="-7.6" r="0.7" fill="#333" /></g> },
  { at: 40, name: 'A rainbow over the whole island', layer: 'back', draw: () => <g fill="none" strokeWidth="5" opacity="0.5">{['#f27474', '#f7b955', '#f5e36b', '#7ed491', '#79b8f2', '#a78bfa'].map((c, i) => <path key={c} d={`M${20 + i * 5} 236A${180 - i * 5} ${180 - i * 5} 0 0 1 ${380 - i * 5} 236`} stroke={c} />)}</g> },
];

export const unlockedAt = (milestone) => ISLAND.find((e) => e.at === milestone)?.name ?? null;

const SAND = { winter: ['#eef2f5', '#d4dde4'], default: ['#f0dfb2', '#d9bf86'] };

/** Water, beach and a lawn that widens as the tree grows. `life` is 0..1. */
export function Land({ ids, season, night, life }) {
  const sand = SAND[season] ?? SAND.default;
  return (
    <g>
      <rect y="234" width="400" height="66" fill={night ? '#22406e' : '#7cc0e3'} />
      {Array.from({ length: 9 }, (_, i) => <path key={i} d={`M${noise(`wx${i}`) * 380} ${239 + (i % 3) * 5}h${12 + noise(`ww${i}`) * 18}`} stroke="#fff" strokeOpacity="0.4" strokeLinecap="round" />)}
      <ellipse cx="200" cy="275" rx="196" ry="33" fill={sand[1]} />
      <ellipse cx="200" cy="272" rx="190" ry="30" fill={sand[0]} />
      <ellipse cx="200" cy={256 + 15 * life} rx={34 + 138 * life} ry={8 + 17 * life} fill={`url(#${ids}-ground)`} />
      {night && <ellipse cx="200" cy="275" rx="196" ry="33" fill="#141a3c" opacity="0.36" />}
    </g>
  );
}

export function Nature({ reached, layer = 'ground', winter }) {
  return (
    <g opacity={winter && layer === 'ground' ? 0.85 : 1}>
      {ISLAND.filter((e) => e.draw && e.at <= reached && (e.layer ?? 'ground') === layer).map((e) => <g key={e.at} className="tr-leaf" data-milestone={e.at}>{e.draw()}</g>)}
    </g>
  );
}
