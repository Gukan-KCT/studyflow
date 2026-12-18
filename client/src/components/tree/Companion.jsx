import { memo } from 'react';
import clsx from 'clsx';
import { ACTION_MS } from '../sprig/behavior.js';
import { GRID, compose, poseFor } from '../sprig/pixelArt.js';
import '../sprig/sprig.css';

/** Scene units per art pixel: the 32-pixel grid fills 48 units, feet at y = 0. */
export const PIXEL = 1.5;

/** One layer of merged pixel runs. */
const Layer = memo(function Layer({ layer }) {
  return (
    <g className={clsx('px-layer', layer.className)} data-layer={layer.name}>
      {layer.rects.map((r) => <rect key={`${r.x},${r.y}`} x={r.x} y={r.y} width={r.w} height="1" fill={r.fill} />)}
    </g>
  );
});

/** A four-point twinkle, one art pixel thick. */
function Sparkle({ x, y, i }) {
  return (
    <g className="px-sparkle" style={{ animationDelay: `${i * -0.7}s` }}>
      <rect x={x} y={y - 1} width="1" height="3" />
      <rect x={x - 1} y={y} width="3" height="1" />
    </g>
  );
}

const FACE = new Set(['eyes', 'blink', 'mouth']);

/**
 * The companion: a pixel-art student built from layers (pixelArt.js), wearing
 * the chosen outfit and hair colour. The evolution form shows as the leaf
 * badge on its chest and, later, a soft aura. It may nap, but it is never sad.
 */
export default function Companion({ form, accessory, outfit, hair, celebrating, transform, mood = 'happy', action = null, actionId = 0 }) {
  const look = compose({ outfit, hair, accessory, form, mood, pose: poseFor(action) });
  const head = look.head.filter((l) => !FACE.has(l.name));
  return (
    <g
      transform={transform} aria-hidden data-mood={mood} data-action={action ?? undefined} data-outfit={look.outfit} data-hair={look.hair}
      className={clsx('sg-skin px-char', `sg-form-${look.form}`, look.fx && `px-fx-${look.fx}`, look.aura && `px-aura-${look.aura}`)}
    >
      <g transform={`scale(${PIXEL}) translate(${-GRID / 2} -31)`} shapeRendering="crispEdges">
        <Layer layer={{ name: 'shadow', className: 'sg-shadow', rects: look.shadow }} />
        <g key={actionId} className={clsx('sg-body', action && `sg-a-${action}`)} style={action ? { animationDuration: `${ACTION_MS[action]}ms` } : undefined}>
          <g className={clsx('tr-companion', celebrating && 'tr-jump')}>
            <g className="px-figure">
              {look.body.map((l) => <Layer key={l.name} layer={l} />)}
              <g className="px-head">
                <Layer layer={head[0]} />
                <g className="sg-face">{look.head.filter((l) => FACE.has(l.name)).map((l) => <Layer key={l.name} layer={l} />)}</g>
                {head.slice(1).map((l) => <Layer key={l.name} layer={l} />)}
              </g>
              {look.front.map((l) => <Layer key={l.name} layer={l} />)}
            </g>
            {look.sparkles.length > 0 && (
              <g className="px-sparkles" fill={look.fx === 'festival' ? '#ff6b9a' : '#fff3a8'}>
                {look.sparkles.map(([x, y], i) => <Sparkle key={i} x={x} y={y} i={i} />)}
              </g>
            )}
          </g>
        </g>
        {mood === 'sleepy' && (
          <g className="sg-zzz" fill="currentColor" fontSize="6" fontWeight="700" shapeRendering="auto"><text x="24" y="10">z</text><text x="27" y="5" fontSize="7.5">z</text></g>
        )}
      </g>
    </g>
  );
}
