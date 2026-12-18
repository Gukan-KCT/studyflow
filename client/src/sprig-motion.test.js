import { describe, expect, it } from 'vitest';
import { HOLD_MS, STATE, boundsFor, createMotion, dragTo, grab, guideAt, idlePose, pose, release, returnMs, step } from './components/sprig/motion.js';

// Drive the motion model frame by frame, as the browser would
const FPS = 60;
function sim({ drop = { x: -600, y: -400 }, fps = FPS, reduced = false, still = 6, bounds = null } = {}) {
  const dt = 1000 / fps;
  let t = 7000;
  const m = createMotion(t);
  const frames = [];
  const run = (n, fn) => { for (let i = 0; i < n; i += 1) { t += dt; fn?.(i); frames.push({ t, ...step(m, t, { reduced, bounds }), p: { ...m.p }, v: { ...m.v } }); } };
  run(90); // floating for a while
  const drawnBefore = pose(m, reduced);
  const base = grab(m, reduced);
  const grabbedAt = frames.length;
  run(18, (i) => dragTo(m, { x: base.x + (drop.x - base.x) * ((i + 1) / 18), y: base.y + (drop.y - base.y) * ((i + 1) / 18) }));
  run(still); // held still for a moment
  const released = frames.length;
  release(m, reduced);
  run(Math.round((5000 / 1000) * fps));
  return { m, frames, drawnBefore, base, grabbedAt, released, dt };
}
const jump = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

describe('Sprig’s motion: floating', () => {
  it('floats gently: mostly up and down, a little sideways, a slight sway', () => {
    const s = Array.from({ length: 2000 }, (_, i) => idlePose(i * 37));
    expect(Math.max(...s.map((p) => Math.abs(p.y)))).toBeLessThanOrEqual(4.1);
    expect(Math.max(...s.map((p) => p.y))).toBeGreaterThan(3);
    expect(Math.max(...s.map((p) => Math.abs(p.x)))).toBeLessThanOrEqual(1.6);
    expect(Math.max(...s.map((p) => Math.abs(p.r)))).toBeLessThanOrEqual(1.5);
    // slow and smooth: within one frame it barely moves
    for (let t = 0; t < 20000; t += 997) expect(jump(idlePose(t + 1000 / 60), idlePose(t))).toBeLessThan(0.2);
  });

  it('never visibly repeats: the float a few seconds later is not the same', () => {
    const window = (from) => Array.from({ length: 60 }, (_, i) => idlePose(from + i * 60).y);
    const a = window(0);
    for (const later of [3700, 7400, 11100]) {
      const b = window(later);
      expect(Math.max(...a.map((y, i) => Math.abs(y - b[i])))).toBeGreaterThan(0.5);
    }
  });
});

describe('Sprig’s motion: drag, release, the way home', () => {
  it('goes through the states in order and ends floating at home', () => {
    const { frames, m } = sim();
    const order = frames.map((f) => f.state).filter((s, i, all) => s !== all[i - 1]);
    expect(order).toEqual([STATE.IDLE, STATE.DRAGGING, STATE.RELEASED, STATE.RETURNING, STATE.SETTLING, STATE.IDLE]);
    expect(m.p).toEqual({ x: 0, y: 0 });
    expect(m.float).toBe(1);
  });

  it('is picked up exactly where it is drawn, mid-float, with no jump', () => {
    const { drawnBefore, base } = sim();
    expect(jump(base, drawnBefore)).toBeLessThan(1e-9);
    // and the next frame, before the pointer moves, is drawn in the same place
    let t = 3000;
    const m = createMotion(t);
    for (let i = 0; i < 50; i += 1) step(m, (t += 16));
    const drawn = pose(m);
    grab(m);
    const next = step(m, t + 16);
    expect(jump(next, drawn)).toBeLessThan(0.05);
  });

  it('follows the pointer closely but with a little weight, and catches up when it stops', () => {
    const { frames, released } = sim({ drop: { x: -600, y: -400 } });
    const lagging = frames.slice(released - 10, released - 6);
    expect(lagging.some((f) => jump(f, { x: -600, y: -400 }) > 1)).toBe(true); // a little behind while moving
    expect(jump(frames[released - 1], { x: -600, y: -400 })).toBeLessThan(4); // there once the pointer rests
  });

  it('never jumps: every frame continues smoothly from the last, through every change of state', () => {
    const { frames, released } = sim();
    for (let i = released; i < frames.length; i += 1) {
      expect(jump(frames[i], frames[i - 1])).toBeLessThan(16); // px per frame at 60fps, even at full speed
    }
    // speed carries over each change of state instead of restarting
    for (let i = released + 1; i < frames.length; i += 1) {
      if (frames[i].state !== frames[i - 1].state) {
        const before = Math.hypot(frames[i - 1].v.x, frames[i - 1].v.y);
        const after = Math.hypot(frames[i].v.x, frames[i].v.y);
        expect(Math.abs(after - before)).toBeLessThan(60); // px/s
      }
    }
  });

  it('pauses briefly where it was dropped before heading home', () => {
    const { frames, released, dt } = sim();
    const hold = frames.slice(released, released + Math.floor(HOLD_MS / dt) - 1);
    expect(hold.every((f) => f.state === STATE.RELEASED)).toBe(true);
    expect(Math.max(...hold.map((f) => jump(f.p, frames[released].p)))).toBeLessThan(12);
  });

  it('slides on a little after a throw, in the throw’s direction, but never far', () => {
    const { frames, released } = sim({ drop: { x: -700, y: -300 }, still: 0 });
    const at = frames[released - 1].p;
    const slid = frames[released + 14].p;
    expect(slid.x).toBeLessThan(at.x); // kept going left
    expect(jump(slid, at)).toBeLessThan(40);
  });

  it('comes home along a gentle curve, overshoots only slightly, and settles in about two seconds', () => {
    const drop = { x: -600, y: -400 };
    const { frames, released, dt } = sim({ drop });
    const len = Math.hypot(drop.x, drop.y);
    const after = frames.slice(released).filter((f) => f.state !== STATE.IDLE);
    const sideways = after.map((f) => Math.abs((f.p.x * drop.y - f.p.y * drop.x) / len));
    const pastHome = after.map((f) => -(f.p.x * drop.x + f.p.y * drop.y) / len);
    expect(Math.max(...sideways)).toBeGreaterThan(10); // not a rigid straight line
    expect(Math.max(...sideways)).toBeLessThan(80);
    expect(Math.max(...pastHome)).toBeGreaterThan(0.3); // a subtle overshoot...
    expect(Math.max(...pastHome)).toBeLessThan(5); // ...and only subtle
    const home = frames.findIndex((f, i) => i > released && f.state === STATE.IDLE);
    expect((home - released) * dt).toBeGreaterThan(1200);
    expect((home - released) * dt).toBeLessThan(2600);
  });

  it('tilts a little into its movement, never much', () => {
    const { frames } = sim({ drop: { x: -800, y: -50 } });
    const tilts = frames.map((f) => Math.abs(f.r));
    expect(Math.max(...tilts)).toBeGreaterThan(1.5);
    expect(Math.max(...tilts)).toBeLessThan(8);
  });

  it('carries on from where it is when grabbed again on the way home', () => {
    const dt = 1000 / FPS;
    let t = 1000;
    const m = createMotion(t);
    grab(m);
    for (let i = 0; i < 20; i += 1) { t += dt; dragTo(m, { x: -400, y: -300 }); step(m, t); }
    release(m);
    for (let i = 0; i < 45; i += 1) { t += dt; step(m, t); }
    expect(m.state).toBe(STATE.RETURNING);
    const drawn = pose(m);
    expect(jump(grab(m), drawn)).toBeLessThan(1e-9);
    expect(m.state).toBe(STATE.DRAGGING);
  });

  it('behaves the same at 30fps and survives a long pause (hidden tab) without leaping', () => {
    const { frames, m } = sim({ fps: 30 });
    expect(m.state).toBe(STATE.IDLE);
    expect(frames.every((f) => Number.isFinite(f.x) && Number.isFinite(f.y))).toBe(true);
    // a minute away counts as no more than one slow frame (100ms)
    const run = (later) => { const n = createMotion(0); grab(n); dragTo(n, { x: -500, y: -500 }); return step(n, later); };
    const paused = run(60_000);
    const slow = run(100);
    expect(paused.x).toBeCloseTo(slow.x, 6);
    expect(paused.y).toBeCloseTo(slow.y, 6);
  });

  it('stays inside the window', () => {
    const bounds = boundsFor({ w: 400, h: 300 }, { size: 56, gap: 14 });
    expect(bounds).toEqual({ minX: -(400 - 56 - 14 - 2), minY: -(300 - 56 - 14 - 2), maxX: 12, maxY: 12 });
    const { frames } = sim({ drop: { x: -328, y: -228 }, bounds });
    for (const f of frames) {
      expect(f.x).toBeGreaterThanOrEqual(bounds.minX);
      expect(f.y).toBeGreaterThanOrEqual(bounds.minY);
      expect(f.x).toBeLessThanOrEqual(bounds.maxX);
      expect(f.y).toBeLessThanOrEqual(bounds.maxY);
    }
  });

  it('with reduced motion: no floating or tilt, follows the pointer exactly, glides straight home quickly', () => {
    const { frames, released, dt, m } = sim({ reduced: true });
    expect(frames.slice(0, 90).every((f) => f.x === 0 && f.y === 0 && f.r === 0)).toBe(true);
    expect(frames[released - 1]).toMatchObject({ x: -600, y: -400 });
    const home = frames.findIndex((f, i) => i > released && f.state === STATE.IDLE);
    expect((home - released) * dt).toBeLessThanOrEqual(300);
    const way = frames.slice(released, home);
    for (const f of way) expect(Math.abs(f.x * -400 - f.y * -600)).toBeLessThan(1); // on the straight line
    expect(m.p).toEqual({ x: 0, y: 0 });
  });

  it('the way home starts at the drop point and ends exactly at home', () => {
    const path = { S: { x: -300, y: -200 }, C: { x: -100, y: -160 }, n: { x: 0.55, y: -0.83 }, wobble: 10, ms: returnMs(360) };
    expect(guideAt(path, 0)).toEqual({ x: -300, y: -200 });
    const end = guideAt(path, 1);
    expect(Math.hypot(end.x, end.y)).toBeLessThan(1e-9);
  });
});
