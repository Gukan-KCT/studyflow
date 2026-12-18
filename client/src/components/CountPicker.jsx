import { useId, useState } from 'react';
import { COUNT_PRESETS, parseCount } from '../lib/generationLimits.js';
import { Input, Select } from './ui.jsx';

const CUSTOM = 'custom';

/**
 * How many questions or cards to generate: a preset, or any number within the
 * limits. `value` is the text as typed; parse it with parseCount before sending.
 */
export default function CountPicker({ value, onChange, limits, label }) {
  const id = useId();
  const plural = `${limits.noun}s`;
  const [custom, setCustom] = useState(() => !COUNT_PRESETS.includes(Number(value)));
  const valid = parseCount(value, limits) !== null;
  const hint = `${limits.min}–${limits.max} ${plural}`;
  return (
    <div className="flex items-start gap-2">
      <Select
        value={custom ? CUSTOM : String(value)}
        aria-label={label}
        className="w-36"
        onChange={(e) => {
          if (e.target.value === CUSTOM) {
            setCustom(true);
          } else {
            setCustom(false);
            onChange(e.target.value);
          }
        }}
      >
        {COUNT_PRESETS.filter((n) => n <= limits.max).map((n) => <option key={n} value={n}>{n} {plural}</option>)}
        <option value={CUSTOM}>Custom…</option>
      </Select>
      {custom && (
        <div className="w-24">
          <Input
            type="number" inputMode="numeric" min={limits.min} max={limits.max} step={1}
            value={value} onChange={(e) => onChange(e.target.value)} autoFocus
            aria-label={`Custom number of ${plural}`} aria-invalid={!valid} aria-describedby={`${id}-hint`}
            className={valid ? undefined : 'border-rose-400 focus:ring-rose-400'}
          />
          <p id={`${id}-hint`} className={valid ? 'mt-1 text-[11px] text-slate-500' : 'mt-1 text-[11px] font-medium text-rose-600'}>
            {valid ? `Up to ${limits.max}` : hint}
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * After a generation that made fewer than asked for: says so plainly, so a
 * shorter deck or quiz is never passed off as the number chosen.
 */
export function ShortfallNotice({ made, requested, noun, onDismiss }) {
  if (!requested || made == null || made >= requested) return null;
  return (
    <div role="status" className="flex items-center justify-between gap-3 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
      <span>
        Made {made} of the {requested} {noun}s you asked for: the document didn’t have enough distinct material for more without repeating.
      </span>
      <button type="button" onClick={onDismiss} className="shrink-0 text-sm font-medium text-amber-900 hover:underline">Dismiss</button>
    </div>
  );
}
