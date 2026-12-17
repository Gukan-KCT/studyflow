import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import clsx from 'clsx';
import Companion from '../tree/Companion.jsx';
import { newsBetween, useOverview, useTasks } from '../tree/useGame.js';
import { finishedTasks, isHome, isStudyPage, reactionsFor } from './behavior.js';
import { createDirector } from './director.js';
import { onSprig, publishLive, resetLive, useRoams } from './store.js';
import './sprig.css';

function useMedia(query) {
  return useSyncExternalStore(
    (fn) => { const m = window.matchMedia?.(query); m?.addEventListener?.('change', fn); return () => m?.removeEventListener?.('change', fn); },
    () => window.matchMedia?.(query).matches === true,
  );
}

const SHAPES = {
  heart: { path: 'M0 3C-6 -1 -4 -6 0 -3C4 -6 6 -1 0 3Z', colors: ['#ff7d9c', '#ff9db4'], n: 6 },
  star: { path: 'M0 -5L1.4 -1.4L5 0L1.4 1.4L0 5L-1.4 1.4L-5 0L-1.4 -1.4Z', colors: ['#ffd75a', '#fff0b0', '#8fb8ff'], n: 9 },
  leaf: { path: 'M0 5C-5 1 -4 -5 0 -6C4 -5 5 1 0 5Z', colors: ['#7ed08a', '#4fa05e', '#ffd75a'], n: 14 },
  confetti: { path: 'M-2 -3H2V3H-2Z', colors: ['#ffd75a', '#ff8fb1', '#7ee0a8', '#8fb8ff'], n: 14 },
};
function Burst({ kind }) {
  const { path, colors, n } = SHAPES[kind];
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2 + (i % 3) * 0.2;
    const d = 26 + ((i * 7) % 5) * 5;
    return (
      <g key={i} className="sg-bit" style={{ '--tx': `${Math.cos(a) * d}px`, '--ty': `${Math.sin(a) * d - 8}px`, animationDelay: `${(i % 4) * 60}ms` }}>
        <path d={path} fill={colors[i % colors.length]} transform={`translate(0 -18) rotate(${i * 37}) scale(0.8)`} />
      </g>
    );
  });
}

function Stage({ overview, tasks, dueCount, roams }) {
  const qc = useQueryClient();
  const { pathname, search } = useLocation();
  const small = useMedia('(max-width: 767px)');
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const home = isHome(pathname, search);
  const form = overview.companion.form;
  const size = small ? 54 : 72;

  const layer = useRef(null);
  const sprite = useRef(null);
  const director = useRef(null);
  const state = useRef(null);
  // Always the latest values, without restarting the director. On My Tree the page shows its own news.
  state.current = { size, reduced, home, roams, form, tasks, dueCount, path: pathname, quietNews: pathname === '/tree' };
  const [view, setView] = useState({ x: -size, y: 0, ms: 0, tilt: 0, lean: 0, mood: 'happy', action: null, actionId: 0, form, bubble: null, burst: null, ring: null, flying: false });

  useEffect(() => {
    const set = (patch) => {
      setView((v) => ({ ...v, ...patch }));
      const shared = Object.fromEntries(['mood', 'action', 'actionId', 'form'].filter((k) => k in patch).map((k) => [k, patch[k]]));
      if (Object.keys(shared).length) publishLive(shared);
    };
    director.current = createDirector({ layer: layer.current, sprite: sprite.current, read: () => state.current, set });
    const off = onSprig((type) => {
      if (type === 'poke') director.current.poke();
      if (type === 'quiz') {
        director.current.react({ kind: 'quiz' });
        qc.invalidateQueries({ queryKey: ['game'] }); // the quiz earned XP
      }
    });
    return () => { off(); director.current.stop(); director.current = null; resetLive(); };
  }, [qc]);

  // A task was ticked off; with the last one the list is empty
  const lastTasks = useRef(null);
  useEffect(() => {
    const done = finishedTasks(lastTasks.current, tasks);
    if (tasks) lastTasks.current = tasks;
    if (done.length === 0) return;
    director.current.react({ kind: 'task' });
    if (!tasks.some((t) => t.status === 'PENDING')) director.current.react({ kind: 'free' });
  }, [tasks]);

  // XP, milestones, achievements, levels and new tree stages
  const lastOverview = useRef(null);
  useEffect(() => {
    const before = lastOverview.current;
    lastOverview.current = overview;
    if (!before) return;
    const changed = before.companion.form !== overview.companion.form ? overview.companion.formName : null;
    for (const r of reactionsFor(newsBetween(before, overview), changed)) director.current.react(r);
  }, [overview]);

  // A new page: look around again, and greet when it is a place to study
  const greeted = useRef(isStudyPage(pathname) ? Date.now() : 0); // on arrival the director greets
  useEffect(() => {
    if (isStudyPage(pathname) && Date.now() - greeted.current > 90_000) {
      const t = setTimeout(() => { greeted.current = Date.now(); director.current?.react({ kind: 'study' }); }, 900);
      return () => clearTimeout(t);
    }
    director.current?.moved();
    return undefined;
  }, [pathname, search, roams]);
  // XP earned on other pages shows up here
  useEffect(() => {
    const query = qc.getQueryState(['game', 'overview']);
    if (query && Date.now() - query.dataUpdatedAt > 30_000) qc.invalidateQueries({ queryKey: ['game', 'overview'] });
  }, [pathname, qc]);

  const shown = roams && !home;
  const width = layer.current?.clientWidth ?? 0;
  return (
    <div ref={layer} className="sg-layer no-print" aria-hidden data-testid="sprig">
      {shown && view.ring && <div className="sg-ring" style={{ left: view.ring.x - 4, top: view.ring.y - 4, width: view.ring.w + 8, height: view.ring.h + 8 }} />}
      <div className="sg-x" style={{ '--sg-ms': `${view.ms}ms`, transform: `translate3d(${view.x}px,0,0)` }}>
        <div className="sg-y" style={{ transform: `translate3d(0,${view.y}px,0)` }}>
          <div ref={sprite} className={clsx('sg-sprite', !shown && 'sg-away', view.flying && 'sg-flying')} style={{ width: size, height: size, '--sg-lean': view.lean }}>
            <div className="sg-tilt" style={{ transform: `rotate(${view.tilt}deg)` }}>
              <svg viewBox="-24 -46 48 48" width={size} height={size} className="sg-float">
                <Companion form={view.form ?? form} accessory={overview.equipped.accessory} mood={view.mood} action={view.action} actionId={view.actionId} />
                {view.burst && <Burst key={view.burst.id} kind={view.burst.kind} />}
              </svg>
            </div>
            {view.bubble && (
              <div
                className={clsx('sg-bubble', view.y < 70 ? 'sg-below' : 'sg-above', view.x < 80 ? 'sg-start' : view.x > width - size - 80 ? 'sg-end' : 'sg-mid')}
                style={view.x < 0 ? { left: -view.x + 6 } : view.x > width - size ? { right: view.x + size - width + 6 } : undefined}
              >
                {view.bubble}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The companion on every page. It only decorates: the layer ignores the
 * pointer, is hidden from screen readers and can be switched off in Collection.
 */
export default function Sprig({ dueCount = 0 }) {
  const overview = useOverview();
  const tasks = useTasks();
  const roams = useRoams();
  if (!overview.data?.profile.companionEnabled) return null;
  return <Stage overview={overview.data} tasks={tasks.data?.tasks} dueCount={dueCount} roams={roams} />;
}
