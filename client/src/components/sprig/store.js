import { useSyncExternalStore } from 'react';

/** What Sprig is doing right now, shared by every place that draws the companion. */
const IDLE = { mood: 'happy', action: null, actionId: 0, form: null };
let live = IDLE;
const watchers = new Set();
const subscribe = (fn) => { watchers.add(fn); return () => watchers.delete(fn); };
const notify = () => watchers.forEach((fn) => fn());

export const getLive = () => live;
export function publishLive(next) {
  if (Object.keys(next).every((k) => live[k] === next[k])) return;
  live = { ...live, ...next };
  notify();
}
export const resetLive = () => publishLive(IDLE);
export const useLive = () => useSyncExternalStore(subscribe, getLive, getLive);

/**
 * Moments other parts of the app tell Sprig about: 'quiz' (finished),
 * 'poke' (clicked in a picture), 'open' (chat opened) and 'reply' (it answered).
 */
const listeners = new Set();
export const onSprig = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const tellSprig = (type, detail) => listeners.forEach((fn) => fn(type, detail));

const read = (storage, key, fallback) => {
  try {
    const v = storage.getItem(key);
    return v == null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
};
const write = (storage, key, value) => {
  try {
    if (value == null) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch { /* storage blocked: applies for this visit */ }
};

/**
 * Whether Sprig floats in the corner of every page. Remembered in this browser,
 * like the theme (the same key as the old "wander around" switch, so a student
 * who turned that off keeps a quiet screen).
 */
const FLOATING_KEY = 'studyflow-companion-roams';
let floating = null;
const readFloating = () => {
  if (floating === null) floating = read(localStorage, FLOATING_KEY, true) !== false;
  return floating;
};
export function setFloating(value) {
  floating = Boolean(value);
  write(localStorage, FLOATING_KEY, floating);
  notify();
}
export const useFloating = () => useSyncExternalStore(subscribe, readFloating, readFloating);

/* ── The chat ────────────────────────────────────────────────────────────── */

/**
 * The conversation with Sprig: open or not, the messages, and whether an answer
 * is on its way. Kept for this browser tab only (sessionStorage), under each
 * student's own id: it survives page changes and reloads, closing the tab
 * clears it, and another student signing in on this tab never sees it.
 */
const MAX_KEPT = 60;
let chat = { open: false, owner: null, messages: [], pending: false, error: null };
const chatKey = (owner) => `studyflow-sprig-chat:${owner}`;
const readChat = () => chat;
const setChat = (patch) => {
  chat = { ...chat, ...patch };
  if ('messages' in patch && chat.owner) write(sessionStorage, chatKey(chat.owner), chat.messages.slice(-MAX_KEPT));
  notify();
};

/** Load the signed-in student's conversation (and drop anyone else's). */
export function adoptChatOwner(owner) {
  if (owner && chat.owner !== owner) {
    chat = { open: false, owner, messages: read(sessionStorage, chatKey(owner), []), pending: false, error: null };
  }
}
export const useChat = () => useSyncExternalStore(subscribe, readChat, readChat);
export const openChat = () => { if (!chat.open) setChat({ open: true }); };
export const closeChat = () => { if (chat.open) setChat({ open: false }); };
export const toggleChat = () => setChat({ open: !chat.open });
export const clearChat = () => setChat({ messages: [], error: null });
export const getChat = readChat;
export function addMessage(m) {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  setChat({ messages: [...chat.messages, { id, ...m }] });
  return id;
}
export const removeMessage = (id) => setChat({ messages: chat.messages.filter((m) => m.id !== id) });
export const setPending = (pending, error = null) => setChat({ pending, error });

/** For tests: forget everything kept in memory. */
export function resetStore() {
  live = IDLE;
  floating = null;
  chat = { open: false, owner: null, messages: [], pending: false, error: null };
  notify();
}
