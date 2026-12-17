import { useSyncExternalStore } from 'react';

/** What Sprig is doing right now, shared by every place that draws the companion. */
const IDLE = { mood: 'happy', action: null, actionId: 0, form: null };
let live = IDLE;
const watchers = new Set();
const subscribe = (fn) => { watchers.add(fn); return () => watchers.delete(fn); };

export const getLive = () => live;
export function publishLive(next) {
  if (Object.keys(next).every((k) => live[k] === next[k])) return;
  live = { ...live, ...next };
  watchers.forEach((fn) => fn());
}
export const resetLive = () => publishLive(IDLE);
export const useLive = () => useSyncExternalStore(subscribe, getLive, getLive);

/** Moments other parts of the app tell Sprig about: 'quiz' (finished) and 'poke' (clicked). */
const listeners = new Set();
export const onSprig = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const tellSprig = (type, detail) => listeners.forEach((fn) => fn(type, detail));

/** Whether Sprig may leave the tree. Remembered in this browser, like the theme. */
const KEY = 'studyflow-companion-roams';
let roams = null;
const readRoams = () => {
  if (roams === null) {
    try { roams = localStorage.getItem(KEY) !== 'false'; } catch { roams = true; }
  }
  return roams;
};
export function setRoams(value) {
  roams = value;
  try { localStorage.setItem(KEY, String(value)); } catch { /* storage blocked: applies for this visit */ }
  watchers.forEach((fn) => fn());
}
export const useRoams = () => useSyncExternalStore(subscribe, readRoams, readRoams);
