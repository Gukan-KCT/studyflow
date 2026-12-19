// Form controls of the dark sign-in screens: the login page and password recovery.
import { cloneElement, isValidElement, useId } from 'react';

export const darkInput =
  'h-11 w-full rounded-xl border border-white/10 bg-white/[0.04] px-3.5 text-sm text-white placeholder:text-slate-500 ' +
  'transition-colors focus:border-[#b5d77a]/70 focus:bg-white/[0.06] focus:outline-none focus:ring-2 focus:ring-[#b5d77a]/20';

/** A labelled field. `aside` sits at the right end of the label row, e.g. a "Forgot password?" link. */
export function DarkField({ label, hint, required, aside, children }) {
  const auto = useId();
  const id = (isValidElement(children) && children.props.id) || auto;
  const hintId = hint ? `${id}-hint` : undefined;
  const control = isValidElement(children)
    ? cloneElement(children, { id, ...(hintId ? { 'aria-describedby': hintId } : {}) })
    : children;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="flex items-baseline gap-1 text-[13px] font-medium text-slate-300">
          {label}
          {required && <span className="text-[#b5d77a]">*</span>}
        </label>
        {aside}
      </div>
      {control}
      {hint && <span id={hintId} className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </div>
  );
}

export const primaryButton =
  'group flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#b5d77a] text-sm font-semibold text-black ' +
  'transition-all hover:shadow-[0_0_28px_rgba(181,215,122,.45)] disabled:cursor-not-allowed disabled:opacity-70';

export function FormAlert({ tone = 'error', children }) {
  const tones = {
    error: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
    success: 'border-[#b5d77a]/30 bg-[#b5d77a]/10 text-[#dcebc0]',
  };
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`sf-enter rounded-xl border px-3 py-2 text-sm font-medium ${tones[tone]}`}>
      {children}
    </div>
  );
}
