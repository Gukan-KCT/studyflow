import { useEffect, useRef, useState } from 'react';

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/** Animate a number from its previous value to `value` (instant under reduced motion). */
export function useCountUp(value, duration = 900) {
  const target = Number.isFinite(value) ? value : 0;
  const [display, setDisplay] = useState(() => (prefersReducedMotion() ? target : 0));
  const fromRef = useRef(display);

  useEffect(() => {
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
      setDisplay(target);
      fromRef.current = target;
      return undefined;
    }
    const from = fromRef.current;
    const start = performance.now();
    let frame;
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - t) ** 3;
      const next = from + (target - from) * eased;
      setDisplay(next);
      fromRef.current = next;
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, duration]);

  return display;
}

/** Renders `value` counting up; `decimals` controls rounding of the animated value. */
export function CountUp({ value, decimals = 0, suffix = '' }) {
  const shown = useCountUp(value);
  const factor = 10 ** decimals;
  return <>{(Math.round(shown * factor) / factor).toFixed(decimals)}{suffix}</>;
}
//
