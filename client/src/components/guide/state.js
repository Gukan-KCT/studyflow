/**
 * The student's progress through the guide, and every change to it. Pure functions
 * over a plain value (the same shape the server stores, see server/src/services/onboarding.js):
 *
 *   { startedAt, skippedAt, completedAt,   ISO times or null
 *     tabs: { library: { done: true },      completed
 *             review: { step, at } } }      in progress; no entry = not started
 */

export const emptyProgress = () => ({ startedAt: null, skippedAt: null, completedAt: null, tabs: {} });

const TAB_KEY = /^[a-z][a-z0-9-]{0,31}$/;
const STEP_ID = /^[a-z0-9-]{1,48}$/;
const MAX_TABS = 40;
const stamp = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);

/** Anything read from storage or the server, reduced to a valid value. */
export function cleanProgress(raw) {
  if (!raw || typeof raw !== 'object') return emptyProgress();
  const tabs = {};
  for (const [key, tab] of Object.entries(raw.tabs && typeof raw.tabs === 'object' ? raw.tabs : {})) {
    if (!TAB_KEY.test(key) || !tab || typeof tab !== 'object') continue;
    if (tab.done === true) tabs[key] = { done: true };
    else if (typeof tab.step === 'string' && STEP_ID.test(tab.step)) {
      tabs[key] = { step: tab.step, at: Number.isInteger(tab.at) && tab.at >= 0 ? tab.at : 0 };
    }
  }
  return { startedAt: stamp(raw.startedAt), skippedAt: stamp(raw.skippedAt), completedAt: stamp(raw.completedAt), tabs };
}

const earliest = (a, b) => {
  if (!a) return b ?? null;
  if (!b) return a;
  return Date.parse(a) <= Date.parse(b) ? a : b;
};

/**
 * Two copies (this browser tab, another one, the server) into one: a time once set
 * stays set, a completed page stays completed, and otherwise the newest position wins.
 * The server merges the same way.
 */
export function mergeProgress(a, b) {
  const x = a ?? emptyProgress();
  const y = b ?? emptyProgress();
  const tabs = {};
  for (const key of new Set([...Object.keys(x.tabs), ...Object.keys(y.tabs)])) {
    const p = x.tabs[key];
    const q = y.tabs[key];
    if (p?.done || q?.done) tabs[key] = { done: true };
    else if (!p || !q) tabs[key] = p ?? q;
    else tabs[key] = (q.at ?? 0) >= (p.at ?? 0) ? q : p;
  }
  const keys = Object.keys(tabs).sort((k, l) => Number(Boolean(tabs[l].done)) - Number(Boolean(tabs[k].done)));
  return {
    startedAt: earliest(x.startedAt, y.startedAt),
    skippedAt: earliest(x.skippedAt, y.skippedAt),
    completedAt: earliest(x.completedAt, y.completedAt),
    tabs: Object.fromEntries(keys.slice(0, MAX_TABS).sort().map((k) => [k, tabs[k]])),
  };
}

export const sameProgress = (a, b) => JSON.stringify(mergeProgress(a, null)) === JSON.stringify(mergeProgress(b, null));

/** 'not-started' | 'in-progress' | 'completed' */
export function tabStatus(progress, key) {
  const tab = progress.tabs[key];
  if (tab?.done) return 'completed';
  return tab?.step ? 'in-progress' : 'not-started';
}
export const isTabDone = (progress, key) => tabStatus(progress, key) === 'completed';

/** Skipped, or every page seen: the guide never starts on its own again. */
export const isFinished = (progress) => Boolean(progress.skippedAt || progress.completedAt);

const iso = (now) => (now instanceof Date ? now : new Date(now)).toISOString();

export const withStarted = (progress, now = new Date()) => (progress.startedAt ? progress : { ...progress, startedAt: iso(now) });
export const withSkipped = (progress, now = new Date()) => (progress.skippedAt ? progress : { ...progress, skippedAt: iso(now) });

/** Remember where a page's tour is, so it resumes there. */
export function withStep(progress, key, stepId, at = Date.now()) {
  if (isTabDone(progress, key) || progress.tabs[key]?.step === stepId) return progress;
  return { ...progress, tabs: { ...progress.tabs, [key]: { step: stepId, at } } };
}

/** A page's tour is done; with the last of `allKeys`, so is the whole guide. */
export function withTabDone(progress, key, allKeys, now = new Date()) {
  const tabs = { ...progress.tabs, [key]: { done: true } };
  const everything = allKeys.every((k) => tabs[k]?.done);
  return { ...progress, tabs, completedAt: progress.completedAt ?? (everything ? iso(now) : null) };
}

/** Where to pick a tour up again: the saved step, or the start. */
export function resumeAt(steps, savedStepId) {
  const i = savedStepId ? steps.findIndex((s) => s.id === savedStepId) : -1;
  return i < 0 ? 0 : i;
}
