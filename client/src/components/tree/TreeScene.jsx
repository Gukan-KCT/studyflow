import { useEffect, useId, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { FIRST_TREE, GROUND_Y, buildPine, buildTree, noise } from './treeShape.js';
import { prefersReducedMotion } from '../dashboard/motion.jsx';
import Companion from './Companion.jsx';
import { BuddyAnchor } from './SceneBuddy.jsx';
import { Land, Nature } from './Island.jsx';

const FOLIAGE = {
  oak: ['#2f7d46', '#3f9a57', '#62b56f'],
  maple: ['#4d7f2f', '#6b9e3c', '#93bd54'],
  cherry: ['#d9779b', '#ec9ab8', '#f8c4d6'],
  pine: ['#1f5f46', '#2a7656', '#3b8d69'],
  golden: ['#c98a12', '#e5ab2a', '#f5cc5c'],
};
const AUTUMN = ['#b4501e', '#d97a26', '#eda63c'];
const FROST = ['#6f9c95', '#93bab3', '#c3dbd7'];
const FLOWER = { oak: '#fff3c9', maple: '#ffe08a', cherry: '#ffffff', golden: '#fff7dd' };
const FRUIT = { oak: '#b5703a', maple: '#c8452f', cherry: '#b3173a', golden: '#f26d3d' };

const SKY = {
  meadow: ['#bfe3f7', '#eef8f1'],
  lake: ['#a9d8f2', '#e9f5fb'],
  mountains: ['#b7cdf0', '#f6e9e4'],
  night: ['#141a3c', '#39406f'],
};
const GROUND = {
  summer: ['#8cc977', '#6fb15f'],
  spring: ['#a4d98a', '#84c271'],
  autumn: ['#d0b46a', '#b99a52'],
  winter: ['#f4f8fb', '#dbe6ee'],
};

function foliageFor(species, season) {
  if (season === 'winter') return FROST;
  if (season === 'autumn' && species !== 'pine' && species !== 'golden') return AUTUMN;
  if (season === 'spring' && species === 'oak') return ['#4c9a4f', '#72b962', '#a5d685'];
  return FOLIAGE[species] ?? FOLIAGE.oak;
}

function Background({ kind, ids }) {
  const night = kind === 'night';
  return (
    <g>
      <rect width="400" height="300" fill={`url(#${ids}-sky)`} />
      {night ? (
        <>
          <circle cx="332" cy="48" r="18" fill="#f7f1d0" />
          <circle cx="325" cy="43" r="16" fill="#1c2248" />
          {Array.from({ length: 34 }, (_, i) => (
            <circle key={i} className="tr-twinkle" style={{ animationDelay: `${(i % 7) * 0.6}s` }} cx={noise(`sx${i}`) * 400} cy={noise(`sy${i}`) * 170} r={0.6 + noise(`sr${i}`)} fill="#fff" />
          ))}
        </>
      ) : (
        <>
          <circle cx="330" cy="50" r="20" fill="#ffe08a" />
          <g className="tr-cloud" fill="#fff" opacity="0.8"><ellipse cx="70" cy="52" rx="28" ry="9" /><ellipse cx="86" cy="45" rx="17" ry="10" /></g>
          <g className="tr-cloud tr-cloud-slow" fill="#fff" opacity="0.6"><ellipse cx="262" cy="84" rx="22" ry="7" /><ellipse cx="250" cy="79" rx="13" ry="8" /></g>
        </>
      )}
      {kind === 'mountains' && (
        <g>
          <path d="M-10 240L70 120L120 180L180 100L270 220L330 140L420 240Z" fill="#8fa3c7" />
          <path d="M70 120L52 147L66 142L76 152L87 140ZM180 100L160 127L176 122L188 134L201 128ZM330 140L315 160L328 156L338 164L346 159Z" fill="#f5f8fd" />
        </g>
      )}
      <path d="M0 226Q90 190 190 222T400 208V300H0Z" fill={night ? '#26315a' : '#a9cf9a'} opacity={kind === 'mountains' ? 0.9 : 0.8} />
      {kind === 'lake' && <><path d="M0 232Q200 214 400 232V258H0Z" fill="#6bb4dc" /><path d="M40 238h46M270 236h60M130 243h30M330 246h34" stroke="#fff" strokeOpacity="0.6" strokeLinecap="round" /></>}
    </g>
  );
}

/** Growth 0..1 is the seed, 1..2 the sprout. */
function Seedling({ growth, colors }) {
  if (growth < 1) {
    const shoot = 3 + growth * 15;
    return (
      <g>
        <ellipse cx="200" cy="251" rx="24" ry="7" fill="#7a5638" />
        {growth > 0 && <path d={`M203 238Q${206 + growth * 2} ${238 - shoot / 2} ${204 + growth * 3} ${238 - shoot}`} stroke={colors[2]} strokeWidth="2.6" fill="none" strokeLinecap="round" />}
        {growth > 0.5 && <path d={`M${204 + growth * 3} ${238 - shoot}q7 -5 8 1q-3 5 -8 -1Z`} fill={colors[1]} />}
        <path d="M193 247C193 237 200 232 205 235C211 239 208 248 200 250Z" fill="#b9814a" />
        {growth > 0.5 && <path d="M200 250Q196 254 198 258M203 249Q207 253 206 257" stroke="#d8b48a" strokeWidth="1.6" fill="none" strokeLinecap="round" />}
      </g>
    );
  }
  const p = growth - 1;
  const h = 18 + 18 * p;
  const y = GROUND_Y - h;
  const size = 0.75 + 0.3 * p;
  return (
    <g>
      <ellipse cx="200" cy="251" rx="20" ry="5.5" fill="#7a5638" />
      <path d={`M200 250Q197 ${250 - h / 2} 200 ${y}`} stroke={colors[0]} strokeWidth={2.8 + p} fill="none" strokeLinecap="round" />
      <g transform={`translate(200 ${y}) scale(${size})`}>
        <g className="tr-leaf"><path d="M0 0C-14 -16 -24 -10 -26 -3C-16 5 -6 4 0 0Z" fill={colors[1]} /></g>
        <g className="tr-leaf" style={{ '--tr-delay': '160ms' }}><path d="M0 0C14 -20 26 -14 29 -6C18 4 7 4 0 0Z" fill={colors[2]} /></g>
      </g>
      {p > 0.3 && <g transform={`translate(199 ${250 - h * 0.45}) scale(${size * 0.6})`}><g className="tr-leaf"><path d="M0 0C-14 -16 -24 -10 -26 -3C-16 5 -6 4 0 0Z" fill={colors[2]} /></g></g>}
      {p > 0.6 && <g transform={`translate(199 ${250 - h * 0.6}) scale(${size * 0.6})`}><g className="tr-leaf"><path d="M0 0C14 -20 26 -14 29 -6C18 4 7 4 0 0Z" fill={colors[1]} /></g></g>}
    </g>
  );
}

function Broadleaf({ shape, species, colors, winter }) {
  return (
    <>
      <path transform={`translate(200 251) scale(${Math.min(1, shape.branches[0].width / 12)})`} d="M-14 0Q-4 -4 -3 -13H4Q5 -4 16 0Z" fill="#6b4a32" />
      {shape.branches.map((b) => (
        <path key={b.path} className="tr-branch" pathLength="1" style={{ '--tr-delay': `${(b.level - 1) * 130}ms` }} d={b.d} stroke="#6b4a32" strokeWidth={b.width} strokeLinecap="round" fill="none" />
      ))}
      {shape.leaves.map((l, i) => (
        <g key={l.path} className="tr-leaf" style={{ '--tr-delay': `${400 + (i % 12) * 45}ms` }}>
          <circle cx={l.x} cy={l.y} r={l.r} fill={colors[l.shade]} />
          <circle cx={l.x - l.r * 0.3} cy={l.y - l.r * 0.35} r={l.r * 0.45} fill="#fff" opacity="0.12" />
          {winter && <ellipse cx={l.x} cy={l.y - l.r * 0.72} rx={l.r * 0.66} ry={l.r * 0.28} fill="#fff" opacity="0.92" />}
        </g>
      ))}
      {!winter && shape.flowers.map((f, i) => (
        <g key={f.path} className="tr-leaf" style={{ '--tr-delay': `${900 + i * 50}ms` }}>
          {[0, 72, 144, 216, 288].map((a) => (
            <circle key={a} cx={f.x + Math.sin((a * Math.PI) / 180) * 2.9} cy={f.y - Math.cos((a * Math.PI) / 180) * 2.9} r="2.2" fill={FLOWER[species]} />
          ))}
          <circle cx={f.x} cy={f.y} r="1.7" fill="#f2b632" />
        </g>
      ))}
      {shape.fruits.map((f, i) => (
        <g key={f.path} className="tr-leaf" style={{ '--tr-delay': `${1200 + i * 60}ms` }}>
          <path d={`M${f.x} ${f.y + 3}v4`} stroke="#4b3524" strokeWidth="1.2" />
          <circle cx={f.x} cy={f.y + 10} r="4" fill={FRUIT[species]} />
          <circle cx={f.x - 1.3} cy={f.y + 8.6} r="1.1" fill="#fff" opacity="0.6" />
        </g>
      ))}
    </>
  );
}

function Pine({ shape, colors, winter, growth }) {
  return (
    <>
      <path d={`M194 251L197 ${GROUND_Y - shape.height * 0.4}H203L206 251Z`} fill="#6b4a32" />
      {shape.tiers.map((t) => (
        <g key={t.i} className="tr-leaf" style={{ '--tr-delay': `${t.i * 110}ms` }}>
          <path d={`M200 ${t.top}L${200 + t.half} ${t.bottom}Q200 ${t.bottom + 9} ${200 - t.half} ${t.bottom}Z`} fill={colors[t.shade]} strokeLinejoin="round" />
          {winter && <path d={`M200 ${t.top}L${200 + t.half * 0.45} ${t.top + (t.bottom - t.top) * 0.45}Q200 ${t.top + (t.bottom - t.top) * 0.3} ${200 - t.half * 0.45} ${t.top + (t.bottom - t.top) * 0.45}Z`} fill="#fff" opacity="0.92" />}
          {growth >= 5 && [-0.5, 0.1, 0.55].map((p) => (
            <ellipse key={p} cx={200 + t.half * p} cy={t.bottom - 1} rx="2.4" ry="4" fill="#8a5a34" />
          ))}
        </g>
      ))}
      {growth >= 6 && <path className="tr-twinkle" transform={`translate(200 ${shape.top - 2})`} d="M0 -8L2.2 -2.4L8 -2.2L3.4 1.4L5 7L0 3.8L-5 7L-3.4 1.4L-8 -2.2L-2.2 -2.4Z" fill="#ffd75a" />}
    </>
  );
}

function Decoration({ kind }) {
  switch (kind) {
    case 'mushrooms':
      return <g>{[[150, 258, 1], [160, 262, 0.7], [246, 262, 0.85]].map(([x, y, s]) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${s})`}><path d="M-3 0V-8H3V0Z" fill="#f5ead6" /><path d="M-10 -8C-9 -19 9 -19 10 -8Z" fill="#d5473c" /><circle cx="-4" cy="-12" r="1.6" fill="#fff" /><circle cx="3" cy="-13" r="1.9" fill="#fff" /></g>
      ))}</g>;
    case 'lanterns':
      return <g>{[120, 280].map((x) => (
        <g key={x}><path d={`M${x} 262V218H${x + (x < 200 ? 12 : -12)}V223`} stroke="#59422f" strokeWidth="2.6" fill="none" strokeLinecap="round" /><circle className="tr-twinkle" cx={x + (x < 200 ? 12 : -12)} cy="231" r="13" fill="#ffd977" opacity="0.35" /><rect x={x + (x < 200 ? 7.5 : -16.5)} y="223" width="9" height="13" rx="3" fill="#ffc94d" stroke="#8a5a1f" /></g>
      ))}</g>;
    case 'swing':
      return <g><path d="M262 258L272 206H318L328 258" stroke="#7b5636" strokeWidth="3.4" fill="none" strokeLinecap="round" strokeLinejoin="round" /><g className="tr-swing"><path d="M286 207V240M304 207V240" stroke="#c7a36f" strokeWidth="1.4" /><rect x="282" y="239" width="26" height="4" rx="1.5" fill="#b0703c" /></g></g>;
    case 'birdhouse':
      return <g><path d="M108 262V214" stroke="#7b5636" strokeWidth="3.4" strokeLinecap="round" /><path d="M96 196H120V216H96Z" fill="#e0a765" /><path d="M91 197L108 182L125 197Z" fill="#a8452f" /><circle cx="108" cy="205" r="4" fill="#4b3524" /><path d="M108 211v4" stroke="#4b3524" strokeWidth="1.4" /></g>;
    default:
      return null;
  }
}

function Effect({ kind, season }) {
  const drops = (n, cls, render) => (
    <g>{Array.from({ length: n }, (_, i) => <g key={i} className={cls} style={{ animationDelay: `${-noise(`${cls}d${i}`) * 9}s`, animationDuration: `${7 + noise(`${cls}t${i}`) * 5}s` }}>{render(noise(`${cls}x${i}`) * 400, noise(`${cls}y${i}`), i)}</g>)}</g>
  );
  return (
    <>
      {season === 'winter' && drops(22, 'tr-fall', (x, y) => <circle cx={x} cy={-6} r={1.2 + y * 1.3} fill="#fff" />)}
      {kind === 'petals' && drops(14, 'tr-fall', (x) => <ellipse cx={x} cy={-6} rx="3.2" ry="1.9" fill="#f6a9c4" transform={`rotate(30 ${x} -6)`} />)}
      {kind === 'fireflies' && drops(12, 'tr-firefly', (x, y) => <circle cx={60 + x * 0.7} cy={110 + y * 130} r="2.1" fill="#ffec8a" />)}
    </>
  );
}

const Aurora = () => (
  <g className="tr-aurora" opacity="0.55">
    <path d="M-10 80C70 20 130 120 210 60S350 20 420 70V100C350 60 290 110 210 100S70 90 -10 120Z" fill="#6ff0c0" opacity="0.55" />
    <path d="M-10 60C90 90 150 10 230 50S360 70 420 30V56C350 90 300 60 230 80S90 120 -10 86Z" fill="#a78bfa" opacity="0.45" />
  </g>
);

/**
 * Moves from what was shown before to the new state, so that growth can be
 * watched. `start` is the last state this student saw on another page.
 */
function useGradual(growth, reached, start) {
  const [shown, setShown] = useState(() => (start && start.growth < growth && !prefersReducedMotion() ? start : { growth, reached }));
  const current = useRef(shown);
  useEffect(() => {
    const from = current.current;
    const show = (value) => { current.current = value; setShown(value); };
    if (from.growth === growth && from.reached === reached) return undefined;
    if (from.growth > growth || prefersReducedMotion()) {
      show({ growth, reached });
      return undefined;
    }
    const duration = 2600;
    let began = null;
    let last = 0;
    let frame = requestAnimationFrame(function tick(now) {
      began ??= now;
      const t = Math.min(1, (now - began) / duration);
      if (t === 1) return show({ growth, reached });
      if (now - last > 40) {
        last = now;
        const eased = t * t * (3 - 2 * t);
        show({ growth: from.growth + (growth - from.growth) * eased, reached: Math.floor(from.reached + (reached - from.reached) * eased) });
      }
      frame = requestAnimationFrame(tick);
      return undefined;
    });
    return () => cancelAnimationFrame(frame);
  }, [growth, reached]);
  return shown;
}

export const growthOf = (tree) => tree.index + tree.progress;

/**
 * The whole scene. `celebrate` is a counter: each new value plays the burst.
 * Nothing here is ever shown wilting; a pause simply leaves the tree as it is.
 * `instant` shows the tree whole at once instead of growing it in; `still`
 * also freezes the scene's motion (for small previews); `label` replaces the
 * spoken name.
 */
export default function TreeScene({ tree, equipped, companion, celebrate = 0, start, className, instant = false, still = false, label }) {
  const ids = useId().replace(/[^a-zA-Z0-9]/g, '');
  const { species, background, season, decoration, effect } = equipped;
  const colors = foliageFor(species, season);
  const winter = season === 'winter';
  const pine = species === 'pine';
  const { growth, reached } = useGradual(growthOf(tree), tree.reached, start);
  const small = growth < FIRST_TREE;
  const shape = useMemo(() => (small ? null : pine ? buildPine(growth) : buildTree(growth)), [small, pine, growth]);

  const [burst, setBurst] = useState(0);
  const seen = useRef(celebrate);
  useEffect(() => {
    if (seen.current === celebrate) return undefined;
    seen.current = celebrate;
    setBurst(celebrate);
    const t = setTimeout(() => setBurst(0), 2400);
    return () => clearTimeout(t);
  }, [celebrate]);
  const burstY = shape ? (shape.top + GROUND_Y) / 2 - 20 : 220;

  return (
    <svg
      viewBox="0 0 400 300" preserveAspectRatio="xMidYMax slice" role="img" aria-label={label ?? `Your tree: ${tree.name}`}
      className={clsx('block w-full', (instant || still) && 'tr-instant', still && 'tr-still', className)} data-species={species} data-background={background} data-season={season} data-decoration={decoration} data-effect={effect}
    >
      <defs>
        <linearGradient id={`${ids}-sky`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={(SKY[background] ?? SKY.meadow)[0]} /><stop offset="0.85" stopColor={(SKY[background] ?? SKY.meadow)[1]} /></linearGradient>
        <linearGradient id={`${ids}-ground`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={(GROUND[season] ?? GROUND.summer)[0]} /><stop offset="1" stopColor={(GROUND[season] ?? GROUND.summer)[1]} /></linearGradient>
      </defs>
      <Background kind={background} ids={ids} />
      {effect === 'aurora' && <Aurora />}
      <Nature reached={reached} layer="back" />
      <Land ids={ids} season={season} night={background === 'night'} life={growth / 6} />
      <Nature reached={reached} winter={winter} />
      <ellipse cx="200" cy="253" rx={small ? 20 : 24 + 22 * (growth / 6)} ry="4.5" fill="#000" opacity="0.12" />

      <g className="tr-sway" key={species}>
        {small && <Seedling growth={growth} colors={colors} />}
        {!small && pine && <Pine shape={shape} colors={colors} winter={winter} growth={growth} />}
        {!small && !pine && <Broadleaf shape={shape} species={species} colors={colors} winter={winter} />}
      </g>
      <Nature reached={reached} layer="sky" />
      <Decoration kind={decoration} />
      {companion && (
        // The character lives on the island: it floats, dances and celebrates here (SceneBuddy.jsx)
        <BuddyAnchor action={companion.action} actionId={companion.actionId}>
          <Companion {...companion} />
        </BuddyAnchor>
      )}
      <Effect kind={effect} season={season} />

      {burst > 0 && (
        <g key={burst}>
          {Array.from({ length: 26 }, (_, i) => {
            const a = (i / 26) * Math.PI * 2;
            const d = 70 + noise(`b${i}`) * 60;
            return <circle key={i} className="tr-burst" style={{ '--tx': `${Math.cos(a) * d}px`, '--ty': `${Math.sin(a) * d}px` }} cx="200" cy={burstY} r={2 + noise(`c${i}`) * 2.4} fill={['#ffd75a', '#ff8fb1', '#7ee0a8', '#8fb8ff'][i % 4]} />;
          })}
        </g>
      )}
    </svg>
  );
}
