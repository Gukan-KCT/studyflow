import {
  ACTION_MS, CALM, NAP_AFTER, PLAY, REACTIONS, clampTo, edgeSpot, flightMs, guidesFor, isStudyPage, moodFor, nextMove, pauseFor, pickOther,
} from './behavior.js';

const INTERACTIVE = 'a,button,input,select,textarea,label,summary,video,iframe,[role="button"],[role="checkbox"],[role="tab"],[role="slider"],[contenteditable="true"]';
const TYPING = 'input:not([type="checkbox"]):not([type="radio"]),textarea,select,[contenteditable="true"]';
const GUIDE_EVERY = 75_000;

/**
 * Runs Sprig: one chain of timers moves between resting, wandering and
 * reacting. The layer it lives in ignores the pointer completely, so hovering
 * and clicking are noticed by distance and always reach the page underneath.
 *
 * `read()` returns the current app state and `set(patch)` updates the picture.
 */
export function createDirector({ layer, sprite, read, set, rng = Math.random }) {
  const timers = new Set();
  const queue = [];
  let pos = null;
  let busy = false;
  let napping = false;
  let lastActive = Date.now();
  let lastTyped = 0;
  let lastMove = null;
  let lastPlay = null;
  let lastGuide = Date.now();
  const guided = new Set();
  let pointer = null;
  let frame = 0;
  let hoverFree = 0;
  let actionId = 0;

  const after = (ms, fn) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
  const stopChain = () => { timers.forEach(clearTimeout); timers.clear(); };

  /* ── Where things are ── */
  const main = () => layer.parentElement?.querySelector('main');
  function area() {
    // Stay left of the scrollbar
    const el = main();
    const bar = el ? el.offsetWidth - el.clientWidth : 0;
    if (layer.style.right !== `${bar}px`) layer.style.right = `${bar}px`;
    const box = layer.getBoundingClientRect();
    return { w: box.width, h: box.height, left: box.left, top: box.top };
  }
  const visible = () => read().roams && !read().home;

  /** True when nothing clickable and no text is under this place. */
  function isClear(spot, box = area()) {
    const { size } = read();
    if (typeof document.elementFromPoint !== 'function') return true;
    for (const fx of [0.14, 0.5, 0.86]) {
      for (const fy of [0.16, 0.5, 0.92]) {
        const x = spot.x + size * fx;
        const y = spot.y + size * fy;
        if (x < 0 || y < 0 || x >= box.w || y >= box.h) continue;
        const el = document.elementFromPoint(box.left + x, box.top + y);
        if (!el) continue;
        if (el.closest(INTERACTIVE)) return false;
        if (el.closest('svg,img,canvas') || [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) return false;
      }
    }
    return true;
  }

  /** Free places: standing on top of a card if possible, otherwise anywhere open on the page. */
  function findSpot({ near } = {}) {
    const box = area();
    const { size } = read();
    if (box.w < size || box.h < size) return null;
    const perches = [];
    const open = [];
    const add = (list, x, y) => { if (x >= 0 && y >= 0 && x <= box.w - size && y <= box.h - size) list.push({ x, y, tilt: 0 }); };
    for (const card of main()?.querySelectorAll('.rounded-xl') ?? []) {
      const r = card.getBoundingClientRect();
      if (r.width < size * 2 || r.height < 40) continue;
      for (const f of [0.08, 0.5, 0.92]) add(perches, r.left - box.left + (r.width - size) * f, r.top - box.top - size * 0.94);
    }
    for (let i = 0; i < 10; i++) for (let j = 0; j < 8; j++) add(open, ((box.w - size) * i) / 9, ((box.h - size) * j) / 7);
    const score = (s) => (near ? Math.hypot(s.x + size / 2 - near.x, s.y + size / 2 - near.y) : rng() * 100 + (pos && Math.hypot(s.x - pos.x, s.y - pos.y) < size ? 200 : 0));
    const firstFree = (list) => list.map((s) => [score(s), s]).sort((a, b) => a[0] - b[0]).find(([, s]) => isClear(s, box))?.[1] ?? null;
    return near ? firstFree([...perches, ...open]) : firstFree(perches) ?? firstFree(open);
  }
  function findEdge() {
    const box = area();
    const { size } = read();
    for (let i = 0; i < 9; i++) {
      const spot = edgeSpot(['right', 'bottom', 'left'][Math.floor(rng() * 3)], box, size, rng);
      if (isClear(spot, box)) return spot;
    }
    return null;
  }
  /** Nowhere free: wait behind the edge instead of covering something. */
  const tucked = () => { const box = area(); return { x: box.w + 4, y: Math.max(0, box.h - read().size * 2), tilt: 0 }; };

  /* ── Doing things ── */
  function go(spot, pace = 1) {
    const from = pos ?? spot;
    const distance = Math.hypot(spot.x - from.x, spot.y - from.y);
    const ms = read().reduced || distance < 2 ? 0 : Math.round(flightMs(distance) * pace);
    pos = spot;
    set({ x: spot.x, y: spot.y, tilt: spot.tilt ?? 0, ms, flying: ms > 0, lean: Math.sign(spot.x - from.x), bubble: null, ring: null });
    return ms;
  }
  const restMood = () => moodFor({ idleMs: Date.now() - lastActive, tasks: read().tasks });
  const settle = (extra) => set({ action: null, flying: false, bubble: null, ring: null, burst: null, mood: restMood(), form: read().form, ...extra });

  /** Play one action, then `done`. */
  function act(action, { mood, text, burst, ring, done }) {
    actionId += 1;
    const { reduced, form } = read();
    const ms = ACTION_MS[action];
    set({ action, actionId, mood: mood ?? restMood(), flying: false, ring: ring ?? null, burst: burst && !reduced ? { kind: burst, id: actionId } : null, bubble: text ?? null });
    // The new shape appears halfway, inside the flash
    if (action === 'evolve') after(reduced ? 0 : ms * 0.5, () => set({ form }));
    // Words stay long enough to read
    after(text ? Math.max(ms, 1600 + text.length * 55) : ms, done);
  }

  function rest(ms) {
    busy = false;
    const { path } = read();
    after(ms ?? pauseFor({ study: isStudyPage(path), rng }), think);
  }
  const finish = () => { settle(); if (queue.length) runNext(); else rest(); };

  function runNext() {
    stopChain();
    const r = queue.shift();
    if (!r) { finish(); return; }
    const spec = REACTIONS[r.kind];
    busy = true;
    napping = false;
    const perform = () => act(spec.action, {
      ...spec, text: r.text ? (read().quietNews ? null : r.text) : spec.lines && pickOther(spec.lines, null, rng), done: finish,
    });
    if (!visible()) {
      if (read().home) perform();
      else { queue.length = 0; finish(); }
      return;
    }
    // Celebrate next to what was just clicked; otherwise wherever there is room
    const near = r.kind === 'task' && pointer && Date.now() - pointer.at < 4000 ? toLayer(pointer) : null;
    const hidden = !pos || !isOnScreen();
    const spot = near || hidden || !isClear(pos) ? findSpot(near ? { near } : {}) : null;
    if (spot) after(go(spot, 0.6), perform);
    else if (hidden) after(go(findEdge() ?? tucked()), perform);
    else perform();
  }
  const isOnScreen = () => { const c = clampTo(pos, area(), read().size); return Math.hypot(c.x - pos.x, c.y - pos.y) < 2; };
  const toLayer = (p) => { const box = area(); return { x: p.x - box.left, y: p.y - box.top }; };

  /** Something real happened. */
  function react(reaction) {
    if (!REACTIONS[reaction.kind]) return;
    const i = queue.findIndex((q) => q.kind === reaction.kind);
    if (i >= 0) queue.splice(i, 1);
    queue.push(reaction);
    queue.sort((a, b) => REACTIONS[b.kind].priority - REACTIONS[a.kind].priority);
    queue.length = Math.min(queue.length, 4);
    if (!busy) runNext();
  }

  function relocate() {
    stopChain();
    napping = false;
    settle();
    after(go(findSpot() ?? findEdge() ?? tucked()), () => { settle(); rest(); });
  }

  function guide() {
    const { tasks, dueCount } = read();
    const box = area();
    const root = main();
    if (!root) return false;
    for (const g of guidesFor({ tasks, dueCount }, root)) {
      if (guided.has(g.key)) continue;
      const r = g.find()?.getBoundingClientRect();
      if (!r || r.width === 0 || r.top < box.top || r.bottom > box.top + box.h) continue;
      const spot = findSpot({ near: { x: r.left - box.left - read().size / 2, y: r.top - box.top + r.height / 2 } });
      if (!spot) continue;
      guided.add(g.key);
      lastGuide = Date.now();
      const ring = { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height };
      after(go(spot), () => act('point', { mood: 'excited', text: g.text, ring, done: finish }));
      return true;
    }
    return false;
  }

  function play(list, mood) {
    lastPlay = pickOther(list, lastPlay, rng);
    act(lastPlay, { mood, done: finish });
  }

  function think() {
    const state = read();
    const idle = Date.now() - lastActive;
    const typing = Date.now() - lastTyped < 8000;
    if (document.hidden || typing || document.querySelector('[role="dialog"]') || (!visible() && !state.home)) { rest(5000); return; }
    if (idle >= NAP_AFTER) {
      if (!napping) { napping = true; settle(); }
      rest(15_000);
      return;
    }
    if (visible() && (!pos || !isClear(pos))) { relocate(); return; }
    if (state.reduced) { settle(); rest(); return; }
    if (state.home) { play(idle > 20_000 ? CALM : PLAY); return; }
    if (idle > 25_000) { play(CALM); return; }
    const move = nextMove({ last: lastMove, study: isStudyPage(state.path), canGuide: Date.now() - lastGuide > GUIDE_EVERY, rng });
    lastMove = move;
    if (move === 'guide' && guide()) return;
    if (move === 'play') { play(PLAY); return; }
    const spot = move === 'edge' ? findEdge() : findSpot();
    if (!spot) { play(PLAY); return; }
    after(go(spot), () => (rng() < 0.6 ? play(move === 'edge' ? ['wave', 'look', 'wobble'] : PLAY) : finish()));
  }

  /* ── The student's pointer and keyboard ── */
  function active() {
    lastActive = Date.now();
    if (!napping) return;
    stopChain();
    act('stretch', { mood: 'happy', done: finish });
    napping = false;
  }
  /** Clicked or touched: play along, or step aside if something useful is underneath. */
  function poke(target) {
    if (busy) return;
    stopChain();
    if (target?.closest?.(INTERACTIVE)) { relocate(); return; }
    if (read().reduced) { act('wave', { mood: 'joy', done: finish }); return; }
    lastPlay = pickOther(['spin', 'jump', 'wobble', 'cheer'], lastPlay, rng);
    act(lastPlay, { mood: 'joy', burst: 'heart', done: finish });
  }
  const distanceTo = (p) => {
    const { size } = read();
    const at = toLayer(p);
    return { dx: at.x - (pos.x + size / 2), dy: at.y - (pos.y + size * 0.6), size };
  };
  function onPointerMove(e) {
    pointer = { x: e.clientX, y: e.clientY, at: pointer?.at ?? 0 };
    active();
    if (frame || !pos || !visible()) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!pos) return;
      const { dx, dy, size } = distanceTo(pointer);
      const d = Math.hypot(dx, dy) || 1;
      // Eyes follow the pointer
      sprite.style.setProperty('--look-x', `${((dx / d) * Math.min(1, d / 120) * 1.5).toFixed(2)}px`);
      sprite.style.setProperty('--look-y', `${((dy / d) * Math.min(1, d / 120) * 1.1).toFixed(2)}px`);
      if (d < size * 0.5 && !busy && Date.now() > hoverFree) {
        hoverFree = Date.now() + 4000;
        const under = document.elementFromPoint?.(pointer.x, pointer.y);
        stopChain();
        if (under?.closest(INTERACTIVE)) relocate();
        else act('wave', { mood: 'joy', done: finish });
      }
    });
  }
  function onPointerDown(e) {
    pointer = { x: e.clientX, y: e.clientY, at: Date.now() };
    active();
    if (!pos || !visible()) return;
    const { dx, dy, size } = distanceTo(pointer);
    if (Math.hypot(dx, dy) < size * 0.5) poke(e.target);
  }
  function onKeyDown(e) {
    if (e.target?.matches?.(TYPING)) lastTyped = Date.now();
    active();
  }
  function onFocus(e) {
    if (!pos || !visible() || busy || !e.target?.matches?.(INTERACTIVE)) return;
    const { size } = read();
    const box = area();
    const r = e.target.getBoundingClientRect();
    const x = pos.x + box.left;
    const y = pos.y + box.top;
    if (r.left < x + size && r.right > x && r.top < y + size && r.bottom > y) relocate();
  }
  let scrollTimer = 0;
  function onScroll(e) {
    lastActive = Date.now();
    if (!visible() || !main()?.contains(e.target)) return;
    // The page moved under Sprig: the outline no longer fits, the place may be taken
    set({ ring: null });
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => { if (pos && !busy && !isClear(pos)) relocate(); }, 250);
  }
  function onResize() {
    if (!pos || !visible()) return;
    if (!busy) relocate();
    else { const c = clampTo(pos, area(), read().size); pos = { ...c, tilt: 0 }; set({ ...pos, ms: 0 }); }
  }

  const passive = { passive: true };
  window.addEventListener('pointermove', onPointerMove, passive);
  window.addEventListener('pointerdown', onPointerDown, passive);
  window.addEventListener('keydown', onKeyDown, passive);
  window.addEventListener('focusin', onFocus);
  window.addEventListener('resize', onResize);
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });

  // Start just outside the left edge and fly in with a hello
  const start = area();
  pos = { x: -read().size, y: start.h * 0.5, tilt: 0 };
  set({ ...pos, ms: 0, form: read().form });
  let arrived = false;
  after(900, () => { arrived = true; react({ kind: isStudyPage(read().path) ? 'study' : 'hello' }); });

  return {
    react,
    poke: () => { active(); poke(null); },
    /** The page or the settings changed: look around once it has been drawn. */
    moved() {
      if (busy || !arrived) return;
      stopChain();
      settle();
      rest(visible() ? 700 : undefined);
    },
    position: () => pos,
    stop() {
      stopChain();
      clearTimeout(scrollTimer);
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onPointerMove, passive);
      window.removeEventListener('pointerdown', onPointerDown, passive);
      window.removeEventListener('keydown', onKeyDown, passive);
      window.removeEventListener('focusin', onFocus);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('scroll', onScroll, { capture: true });
    },
  };
}
