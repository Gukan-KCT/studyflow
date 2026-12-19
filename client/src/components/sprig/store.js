import { useSyncExternalStore } from 'react';

/** What Sprig is doing right now, shared by every place that draws the companion. */
const IDLE = { mood: 'happy', action: null, actionId: 0, form: null };
let live = IDLE;
const liveWatchers = new Set();
const floatingWatchers = new Set();
const chatWatchers = new Set();
const subscribeTo = (set) => (fn) => { set.add(fn); return () => set.delete(fn); };
const notifySet = (set) => set.forEach((fn) => fn());
const subscribeLive = subscribeTo(liveWatchers);
const subscribeFloating = subscribeTo(floatingWatchers);
const subscribeChat = subscribeTo(chatWatchers);
const notifyLive = () => notifySet(liveWatchers);
const notifyFloating = () => notifySet(floatingWatchers);
const notifyChat = () => notifySet(chatWatchers);

export const getLive = () => live;
export function publishLive(next) {
  if (Object.keys(next).every((k) => live[k] === next[k])) return;
  live = { ...live, ...next };
  notifyLive();
}
export const resetLive = () => publishLive(IDLE);
export const useLive = () => useSyncExternalStore(subscribeLive, getLive, getLive);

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
  notifyFloating();
}
export const useFloating = () => useSyncExternalStore(subscribeFloating, readFloating, readFloating);

/* ── The chat ────────────────────────────────────────────────────────────── */

/**
 * The conversation with Sprig: open or not, the messages, and whether an answer
 * is on its way. Kept for this browser tab only (sessionStorage), under each
 * student's own id: it survives page changes and reloads, closing the tab
 * clears it, and another student signing in on this tab never sees it.
 */
const MAX_KEPT = 60;
let chat = { open: false, owner: null, messages: [], pending: false, streamPhase: null, error: null };
let chatEpoch = 0;
let pendingRequest = null; // { owner, epoch, controller, signal, messageId, draftMessageId, hasDraftText }
const chatKey = (owner) => `studyflow-sprig-chat:${owner}`;
const readChat = () => chat;
const abortPendingController = () => {
  if (pendingRequest?.controller) {
    const { controller } = pendingRequest;
    pendingRequest = null;
    controller.abort();
  } else {
    pendingRequest = null;
  }
};
const setChat = (patch, { persist = true } = {}) => {
  chat = { ...chat, ...patch };
  if (persist && 'messages' in patch && chat.owner) write(sessionStorage, chatKey(chat.owner), chat.messages.slice(-MAX_KEPT));
  notifyChat();
};

/** Load the signed-in student's conversation (aborting and dropping anyone else's). */
export function adoptChatOwner(owner) {
  const nextOwner = owner ?? null;
  if (chat.owner !== nextOwner) {
    abortPendingController();
    chatEpoch += 1;
    chat = {
      open: false,
      owner: nextOwner,
      messages: nextOwner ? read(sessionStorage, chatKey(nextOwner), []) : [],
      pending: false,
      streamPhase: null,
      error: null,
    };
  }
}
export const useChat = () => useSyncExternalStore(subscribeChat, readChat, readChat);
const readChatOpen = () => chat.open;
export const useChatOpen = () => useSyncExternalStore(subscribeChat, readChatOpen, readChatOpen);
export const openChat = () => { if (!chat.open) setChat({ open: true }); };
export const closeChat = () => { if (chat.open) setChat({ open: false }); };
export const toggleChat = () => setChat({ open: !chat.open });
export const clearChat = () => {
  abortPendingController();
  chatEpoch += 1;
  setChat({ messages: [], pending: false, streamPhase: null, error: null });
};
export const getChat = readChat;
export function beginChatRequest() {
  if (chat.pending) return null;
  abortPendingController();
  chatEpoch += 1;
  const controller = new AbortController();
  const token = {
    owner: chat.owner,
    epoch: chatEpoch,
    controller,
    signal: controller.signal,
    messageId: null,
    draftMessageId: null,
    hasDraftText: false,
  };
  pendingRequest = token;
  return token;
}
export const attachChatRequestMessage = (token, messageId) => {
  if (token) token.messageId = messageId;
};
export const attachChatRequestDraft = (token, draftMessageId, hasDraftText = false) => {
  if (token) {
    token.draftMessageId = draftMessageId;
    token.hasDraftText = Boolean(hasDraftText);
  }
};
export const isCurrentChatRequest = (token) => Boolean(token) && token.owner === chat.owner && token.epoch === chatEpoch;
export const releaseChatRequest = (token) => {
  if (pendingRequest === token) pendingRequest = null;
};
export function cancelChatRequest() {
  const active = pendingRequest;
  const wasPending = chat.pending || Boolean(active);
  const sameOwner = active && active.owner === chat.owner;
  const keepPartial = sameOwner && active.hasDraftText && active.draftMessageId;
  const removeIds = new Set();
  if (sameOwner && !keepPartial) {
    if (active.messageId) removeIds.add(active.messageId);
    if (active.draftMessageId) removeIds.add(active.draftMessageId);
  }
  abortPendingController();
  chatEpoch += 1;
  if (wasPending) {
    setChat({
      ...(removeIds.size > 0
        ? { messages: chat.messages.filter((m) => !removeIds.has(m.id)) }
        : keepPartial
          ? { messages: chat.messages }
          : {}),
      pending: false,
      streamPhase: null,
      error: null,
    });
  }
}
export function addMessage(m, { persist = true } = {}) {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  setChat({ messages: [...chat.messages, { id, ...m }] }, { persist });
  return id;
}
export function updateMessage(id, patch, { persist = true } = {}) {
  setChat({ messages: chat.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)) }, { persist });
}
export const removeMessage = (id) => setChat({ messages: chat.messages.filter((m) => m.id !== id) });
export const setPending = (pending, error = null, streamPhase = pending ? 'waiting' : null) =>
  setChat({ pending, streamPhase, error });
export const setStreamPhase = (streamPhase) => {
  if (chat.streamPhase !== streamPhase) setChat({ streamPhase });
};

/** For tests: forget everything kept in memory. */
export function resetStore() {
  abortPendingController();
  chatEpoch += 1;
  live = IDLE;
  floating = null;
  chat = { open: false, owner: null, messages: [], pending: false, streamPhase: null, error: null };
  notifyLive();
  notifyFloating();
  notifyChat();
}
