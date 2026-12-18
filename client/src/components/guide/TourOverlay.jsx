import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { placeBubble } from './placement.js';
import { isTyping } from './useTour.js';
import './guide.css';

/** Reveals `text` a couple of letters at a time; all at once with reduced motion. */
export function useTypewriter(text, reduced) {
  const [n, setN] = useState(reduced ? text.length : 0);
  useEffect(() => {
    if (reduced || n >= text.length) return undefined;
    const t = setTimeout(() => setN((v) => Math.min(text.length, v + 2)), 22);
    return () => clearTimeout(t);
  }, [n, text, reduced]);
  return reduced ? text : text.slice(0, n);
}

function Bubble({ ui, view, name, reduced, primaryRef, onNext, onPrev, onSkip }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  const text = ui.step.text;
  const typed = useTypewriter(text, reduced);
  const width = Math.min(296, view.w - 24);
  const last = ui.index === ui.total - 1;

  // The whole text is laid out from the start (the rest invisible), so the size is final
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPos(placeBubble({ avatar: ui.avatar, bubble: { w: width, h: el.offsetHeight }, target: ui.target, view }));
  }, [ui.avatar, ui.target, view, width]);

  useEffect(() => {
    if (ui.focus && !isTyping(document.activeElement)) primaryRef.current?.focus({ preventScroll: true });
  }, [ui.focus, primaryRef]);

  const onKeyDown = (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); onNext(); }
    if (e.key === 'ArrowLeft' && ui.index > 0) { e.preventDefault(); onPrev(); }
  };

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={`${name}, your StudyFlow guide`}
      aria-describedby="tg-text"
      className={`tg-bubble no-print tg-tail-${pos?.tail.edge ?? 'right'}`}
      style={{ width, left: pos?.x ?? 0, top: pos?.y ?? 0, visibility: pos ? 'visible' : 'hidden', '--tg-tail': `${pos?.tail.at ?? 24}px` }}
      onKeyDown={onKeyDown}
      data-testid="tour-bubble"
    >
      <div className="tg-head">
        <span className="tg-name">{name}</span>
        <span className="tg-count">{ui.index + 1} of {ui.total}</span>
      </div>
      <p id="tg-text" className="tg-text">
        <span className="sr-only">{text}</span>
        <span aria-hidden>{typed}<span className="tg-rest">{text.slice(typed.length)}</span></span>
      </p>
      <div className="tg-actions">
        <button type="button" className="tg-skip" onClick={onSkip}>Skip tutorial</button>
        <span className="tg-space" />
        <button type="button" className="tg-btn" onClick={onPrev} disabled={ui.index === 0}>Previous</button>
        <button type="button" ref={primaryRef} className="tg-btn tg-primary" onClick={onNext}>{last ? 'Done' : 'Next'}</button>
      </div>
    </div>
  );
}

/** The highlight around the section and the bubble beside Sprig, while a step is shown. */
export default function TourOverlay({ tour, view, name, reduced }) {
  const { ui } = tour;
  return (
    <>
      <div className="sr-only" aria-live="polite">{tour.live}</div>
      {ui?.target && (
        <div
          className="tg-highlight no-print"
          aria-hidden
          style={{ left: ui.target.left, top: ui.target.top, width: ui.target.width, height: ui.target.height }}
        />
      )}
      {ui && (
        <Bubble
          key={ui.key}
          ui={ui}
          view={view}
          name={name}
          reduced={reduced}
          primaryRef={tour.primaryRef}
          onNext={tour.next}
          onPrev={tour.prev}
          onSkip={tour.skip}
        />
      )}
    </>
  );
}
