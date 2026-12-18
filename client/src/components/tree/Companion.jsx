import clsx from 'clsx';
import { ACTION_MS } from '../sprig/behavior.js';
import '../sprig/sprig.css';

const SIZE = { bud: 0.8, sprite: 0.95, guardian: 1.12, elder: 1.22 };
const INK = '#24324a';

function Accessory({ kind }) {
  switch (kind) {
    case 'scarf':
      return <g fill="#d9534f"><rect x="-13" y="-12" width="26" height="5.5" rx="2.7" /><path d="M5 -9H11L12 3H6Z" /></g>;
    case 'glasses':
      return <g fill="#fff" fillOpacity="0.45" stroke="#33415c" strokeWidth="1.4"><circle cx="-5" cy="-20" r="4.4" /><circle cx="5" cy="-20" r="4.4" /><path d="M-0.6 -20H0.6" /></g>;
    case 'hat':
      return <g fill="#a97842"><ellipse cx="0" cy="-30" rx="17" ry="3.6" /><path d="M-9 -31C-9 -42 9 -42 9 -31Z" /><path d="M-9 -33H9V-31H-9Z" fill="#6e4a26" /></g>;
    case 'crown':
      return <path d="M-10 -30L-12 -42L-5 -36L0 -45L5 -36L12 -42L10 -30Z" fill="#ffce45" stroke="#c98d12" strokeWidth="0.8" strokeLinejoin="round" />;
    default:
      return null;
  }
}

const line = { stroke: INK, strokeWidth: 1.6, fill: 'none', strokeLinecap: 'round' };

/** Eyes and mouth for each mood. */
function Face({ mood }) {
  switch (mood) {
    case 'joy':
      return <><path d="M-7.2 -18.8Q-5 -22.6 -2.8 -18.8M2.8 -18.8Q5 -22.6 7.2 -18.8" {...line} /><path d="M-4 -16.2H4Q3.4 -10.8 0 -10.8T-4 -16.2Z" fill={INK} /><path d="M-2 -12.2Q0 -13.6 2 -12.2Q1 -10.9 0 -10.9T-2 -12.2Z" fill="#ff8a8a" /></>;
    case 'excited':
      return <><g className="tr-blink">{[-5, 5].map((x) => <g key={x}><circle cx={x} cy="-20" r="2.9" fill={INK} /><circle cx={x + 1} cy="-21.1" r="1.1" fill="#fff" /><circle cx={x - 1} cy="-19" r="0.6" fill="#fff" /></g>)}</g><path d="M-3.2 -15.8H3.2Q2.8 -11.6 0 -11.6T-3.2 -15.8Z" fill={INK} /></>;
    case 'relaxed':
      return <><path d="M-7.2 -20.2Q-5 -17.6 -2.8 -20.2M2.8 -20.2Q5 -17.6 7.2 -20.2" {...line} /><path d="M-2.6 -15.4Q0 -13 2.6 -15.4" {...line} strokeWidth="1.4" /></>;
    case 'sleepy':
      return <><path d="M-7 -19.4Q-5 -18.4 -3 -19.4M3 -19.4Q5 -18.4 7 -19.4" {...line} /><ellipse className="sg-snore" cx="0" cy="-14.4" rx="1.5" ry="1.7" fill={INK} /></>;
    default:
      return <><g className="tr-blink">{[-5, 5].map((x) => <g key={x}><circle cx={x} cy="-20" r="2.1" fill={INK} /><circle cx={x + 0.7} cy="-20.8" r="0.7" fill="#fff" /></g>)}</g><path d="M-3 -16Q0 -12.6 3 -16" {...line} strokeWidth="1.4" /></>;
  }
}

/** Arms only appear when they have something to do. */
function Arms({ action, color }) {
  const arm = { stroke: color, strokeWidth: 4.6, fill: 'none', strokeLinecap: 'round' };
  if (['cheer', 'celebrate', 'jump', 'stretch'].includes(action)) return <><path className="sg-arm-left" d="M-13 -13Q-20 -17 -19 -25" {...arm} /><path className="sg-arm-right" d="M13 -13Q20 -17 19 -25" {...arm} /></>;
  if (action === 'wave') return <path className="sg-arm-wave" d="M13 -12Q21 -15 21 -24" {...arm} />;
  if (action === 'point') return <path className="sg-arm-point" d="M13 -13Q19 -18 25 -18" {...arm} />;
  return null;
}

/**
 * A small helper that grows with the level. It may nap, but it is never sad.
 * Its colours come from the active theme (sprig.css, .sg-skin).
 */
export default function Companion({ form, accessory, celebrating, transform, mood = 'happy', action = null, actionId = 0 }) {
  const shape = SIZE[form] ? form : 'bud';
  const body = 'var(--sg-body)';
  return (
    <g transform={transform} aria-hidden data-mood={mood} data-action={action ?? undefined} className={`sg-skin sg-form-${shape}`}>
      <g transform={`scale(${SIZE[form] ?? 1})`}>
        <ellipse className="sg-shadow" cx="0" cy="1" rx="13" ry="3" fill="#000" opacity="0.14" />
        <g key={actionId} className={clsx('sg-body', action && `sg-a-${action}`)} style={action ? { animationDuration: `${ACTION_MS[action]}ms` } : undefined}>
          <g className={clsx('tr-companion', celebrating && 'tr-jump')}>
            {form === 'elder' && <circle cx="0" cy="-17" r="25" fill="var(--sg-glow)" opacity="0.4" className="tr-twinkle" />}
            {(form === 'guardian' || form === 'elder') && <><path d="M-12 -18C-28 -30 -30 -12 -13 -8Z" fill="var(--sg-wing)" opacity="0.8" /><path d="M12 -18C28 -30 30 -12 13 -8Z" fill="var(--sg-wing)" opacity="0.8" /></>}
            <Arms action={action} color={body} />
            <path d="M0 -33C14 -33 16 -18 15 -10C14 -1 8 0 0 0S-14 -1 -15 -10C-16 -18 -14 -33 0 -33Z" fill={body} stroke="var(--sg-line)" strokeWidth="0.9" strokeOpacity="0.55" />
            <ellipse cx="0" cy="-8" rx="8.5" ry="6.5" fill="#fff" opacity="0.4" />
            {accessory !== 'hat' && accessory !== 'crown' && (
              <g className="sg-leaf"><path d="M0 -32C-2 -40 -9 -42 -13 -40C-11 -34 -5 -31 0 -32Z" fill="var(--sg-leaf)" />{form !== 'bud' && <path d="M0 -32C2 -41 9 -44 14 -41C11 -35 6 -31 0 -32Z" fill="var(--sg-leaf-2)" />}</g>
            )}
            <g className="sg-face">
              <Face mood={mood} />
              <circle cx="-9" cy="-15.5" r="2" fill="var(--sg-cheek)" opacity={mood === 'joy' ? 0.9 : 0.6} /><circle cx="9" cy="-15.5" r="2" fill="var(--sg-cheek)" opacity={mood === 'joy' ? 0.9 : 0.6} />
            </g>
            <Accessory kind={accessory} />
          </g>
        </g>
        {mood === 'sleepy' && <g className="sg-zzz" fill="currentColor" fontSize="8" fontWeight="700"><text x="13" y="-30">z</text><text x="18" y="-37" fontSize="10">z</text></g>}
      </g>
    </g>
  );
}
