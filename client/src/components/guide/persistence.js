import { api } from '../../api.js';
import { cleanProgress, emptyProgress, mergeProgress } from './state.js';

/**
 * Where the guide's progress is kept, per user:
 *  - the server (User.onboarding), so it follows the student to every device and login;
 *  - localStorage, so a refresh resumes at once and other browser tabs hear about changes.
 * Copies are merged, never overwritten (see mergeProgress).
 */

export const storageKey = (userId) => `sf-guide:${userId}`;

function readLocal(userId) {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    return raw ? cleanProgress(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeLocal(userId, progress) {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(progress));
  } catch { /* storage blocked: the server copy still works */ }
}

/** The progress to start from: what the server sent with the user, plus this browser's copy. */
export function loadProgress(userId, fromServer) {
  if (!userId) return emptyProgress();
  return mergeProgress(cleanProgress(fromServer), readLocal(userId) ?? emptyProgress());
}

export const sendProgress = (progress, keepalive) =>
  api.put('/auth/onboarding', progress, keepalive ? { keepalive: true } : undefined);

/**
 * Saves locally at once and to the server at most every `delay` ms; `now` sends
 * straight away (start, skip, a finished page). A failed send is not retried on
 * its own: the next save carries the whole value anyway.
 */
export function createSaver(userId, { send = sendProgress, delay = 1500 } = {}) {
  let timer = null;
  let pending = null;
  const push = (keepalive = false) => {
    clearTimeout(timer);
    timer = null;
    if (!pending) return;
    const body = pending;
    pending = null;
    Promise.resolve().then(() => send(body, keepalive)).catch(() => {});
  };
  return {
    /** Returns the value as stored, merged with what other tabs wrote meanwhile. */
    save(progress, { now = false } = {}) {
      const merged = mergeProgress(readLocal(userId), progress);
      writeLocal(userId, merged);
      pending = merged;
      if (now) push();
      else if (!timer) timer = setTimeout(() => push(), delay);
      return merged;
    },
    /** Send anything waiting, e.g. when the page is closed. */
    flush: () => push(true),
  };
}

/** Changes another browser tab saved. */
export function watchProgress(userId, onChange) {
  const key = storageKey(userId);
  const on = (e) => {
    if (e.key !== key || !e.newValue) return;
    try {
      onChange(cleanProgress(JSON.parse(e.newValue)));
    } catch { /* ignore a broken value */ }
  };
  window.addEventListener('storage', on);
  return () => window.removeEventListener('storage', on);
}

/**
 * One guide at a time across this user's browser tabs: resolves with a release
 * function once this tab holds the lock, and waits (without polling) while another
 * tab holds it. Browsers without the Web Locks API get it straight away.
 */
export function requestTourLock(userId, signal) {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks?.request) return Promise.resolve(() => {});
  return new Promise((resolve, reject) => {
    locks
      .request(`sf-guide:${userId}`, { signal }, () => new Promise((release) => resolve(release)))
      .catch(reject);
  });
}
