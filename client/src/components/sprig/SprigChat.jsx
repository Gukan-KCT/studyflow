import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowUpRight, Loader2, Minus, RotateCcw, Send } from 'lucide-react';
import { api } from '../../api.js';
import { useTheme } from '../../theme/ThemeContext.jsx';
import MarkdownLite from '../MarkdownLite.jsx';
import LiveCompanion from './LiveCompanion.jsx';
import MiniCompanion, { useChatMood } from './MiniCompanion.jsx';
import { suggestionsFor } from './behavior.js';
import {
  addMessage,
  attachChatRequestDraft,
  attachChatRequestMessage,
  beginChatRequest,
  cancelChatRequest,
  clearChat,
  getChat,
  isCurrentChatRequest,
  releaseChatRequest,
  removeMessage,
  setPending,
  setStreamPhase,
  tellSprig,
  updateMessage,
  useChat,
} from './store.js';

const HISTORY = 10;
const HISTORY_MESSAGE_CHAR_LIMIT = 4000;
const HISTORY_CHAR_BUDGET = 8000;
const AI_TIMEOUT = 130_000; // slightly above the server's 125s hard deadline

function clipHistoryContent(content, maxChars = HISTORY_MESSAGE_CHAR_LIMIT) {
  const str = String(content ?? '');
  if (str.length <= maxChars) return str;
  return `${str.slice(0, maxChars - 1)}…`;
}

export function buildOutgoingHistory(messages = []) {
  const tail = messages.slice(-HISTORY);
  const kept = [];
  let used = 0;
  for (let i = tail.length - 1; i >= 0; i--) {
    const m = tail[i];
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const content = clipHistoryContent(m.content, HISTORY_MESSAGE_CHAR_LIMIT);
    if (used + content.length > HISTORY_CHAR_BUDGET) break;
    kept.push({ role: m.role, content });
    used += content.length;
  }
  kept.reverse();
  while (kept.length > 0 && kept[0].role === 'assistant') kept.shift();
  return kept;
}

/** Ask Sprig: send the message with the page on screen and the recent conversation. */
export function useAsk() {
  const { pathname, search } = useLocation();
  const { theme } = useTheme() ?? {};
  const ctxRef = useRef({ pathname, search, theme });
  ctxRef.current = { pathname, search, theme };
  return useCallback(async (text) => {
    const { pathname: curPath, search: curSearch, theme: curTheme } = ctxRef.current;
    const message = text.trim();
    const chat = getChat();
    if (!message || chat.pending) return; // one at a time: no double sends
    const token = beginChatRequest();
    if (!token) return;
    const history = buildOutgoingHistory(chat.messages);
    const sent = addMessage({ role: 'user', content: message });
    attachChatRequestMessage(token, sent);
    setPending(true, null, 'waiting');
    tellSprig('sent'); // a small nod: it heard you
    let draftId = null;
    let streamedText = '';
    let finalized = false;
    const body = {
      message,
      history,
      page: { path: curPath, search: curSearch },
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      theme: curTheme ? { name: curTheme.name, mode: curTheme.mode } : null,
    };
    const applyFinalReply = (payload) => {
      if (!payload || finalized || !isCurrentChatRequest(token)) return;
      finalized = true;
      if (draftId) {
        updateMessage(draftId, { content: payload.reply, links: payload.links ?? [] }, { persist: true });
      } else {
        draftId = addMessage({ role: 'assistant', content: payload.reply, links: payload.links ?? [] });
        attachChatRequestDraft(token, draftId, Boolean(payload.reply?.trim()));
      }
      setPending(false);
      tellSprig('reply');
    };
    try {
      if (typeof api.stream === 'function') {
        const res = await api.stream(
          '/assistant/chat',
          { ...body, stream: true },
          {
            timeoutMs: AI_TIMEOUT,
            signal: token.signal,
            onEvent: ({ event, data }) => {
              if (!isCurrentChatRequest(token)) return;
              if (event === 'delta' && typeof data?.delta === 'string' && data.delta.length > 0) {
                streamedText += data.delta;
                if (!draftId) {
                  draftId = addMessage({ role: 'assistant', content: streamedText, links: [] }, { persist: false });
                  setStreamPhase('streaming');
                } else {
                  updateMessage(draftId, { content: streamedText }, { persist: false });
                }
                attachChatRequestDraft(token, draftId, Boolean(streamedText.trim()));
              } else if (event === 'done') {
                applyFinalReply(data);
              }
            },
          }
        );
        if (!isCurrentChatRequest(token)) return;
        applyFinalReply(res);
        if (!finalized) {
          if (draftId && streamedText.trim()) {
            updateMessage(draftId, { content: streamedText }, { persist: true });
            setPending(false);
          } else {
            if (draftId) removeMessage(draftId);
            removeMessage(sent);
            setPending(false, { message: 'Stream ended before a response finished.', retry: message });
          }
        }
      } else {
        const res = await api.post('/assistant/chat', body, { timeoutMs: AI_TIMEOUT, signal: token.signal });
        if (!isCurrentChatRequest(token)) return;
        applyFinalReply(res);
      }
    } catch (err) {
      if (!isCurrentChatRequest(token) || err?.name === 'AbortError') return;
      if (draftId && streamedText.trim()) {
        // Keep partial content already displayed, persist it, and surface the error
        updateMessage(draftId, { content: streamedText }, { persist: true });
        setPending(false, { message: err?.message || 'Connection interrupted', retry: null });
        return;
      }
      if (draftId) removeMessage(draftId);
      removeMessage(sent); // shown again when it is retried, never twice
      setPending(false, { message: err?.message || 'Something went wrong', retry: message });
    } finally {
      releaseChatRequest(token);
    }
  }, []);
}

const ChatHeader = memo(function ChatHeader({ name, level, formName, form, equipped, hasMessages, onClose, titleId }) {
  return (
    <header className="flex shrink-0 items-center gap-2.5 border-b border-slate-200 px-3 py-2.5">
      <svg viewBox="-15 -46.5 30 30" className="size-10 shrink-0 rounded-xl bg-indigo-50" aria-hidden>
        <LiveCompanion form={form} accessory={equipped.accessory} outfit={equipped.outfit} hair={equipped.hair} onActivate={() => tellSprig('poke')} />
      </svg>
      <div className="min-w-0 flex-1">
        <h2 id={titleId} className="truncate text-sm font-bold text-slate-900">{name}</h2>
        <p className="truncate text-[11px] text-slate-500">Level {level} · {formName} · your StudyFlow assistant</p>
      </div>
      {hasMessages && (
        <button type="button" onClick={clearChat} title="Start a new conversation" aria-label="Start a new conversation" className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
          <RotateCcw aria-hidden className="size-4" />
        </button>
      )}
      <button type="button" onClick={onClose} title="Minimise" aria-label={`Minimise chat with ${name}`} className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
        <Minus aria-hidden className="size-4" />
      </button>
    </header>
  );
});

const ChatSuggestions = memo(function ChatSuggestions({ pathname, disabled, onSelect }) {
  const items = useMemo(() => suggestionsFor(pathname), [pathname]);
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="Suggestions">
      {items.map((q) => (
        <button key={q} type="button" onClick={() => onSelect(q)} disabled={disabled} className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:border-indigo-300 hover:text-indigo-700">
          {q}
        </button>
      ))}
    </div>
  );
});

const ChatMessage = memo(function ChatMessage({ message: m }) {
  return (
    <div className={clsx('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}>
      <div className={clsx('max-w-[88%] rounded-2xl px-3 py-2 text-sm', m.role === 'user' ? 'rounded-tr-sm bg-indigo-600 text-white' : 'rounded-tl-sm border border-slate-200 bg-white text-slate-800')}>
        {m.role === 'user' ? <p className="whitespace-pre-wrap break-words">{m.content}</p> : <MarkdownLite content={m.content} className="sg-chat-md break-words" />}
        {m.links?.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {m.links.map((l) => (
              <Link key={l.to} to={l.to} className="inline-flex max-w-full items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100">
                <span className="truncate">{l.label}</span><ArrowUpRight aria-hidden className="size-3 shrink-0" />
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

/** Bud on the message box. It follows the chat by itself, so a streaming reply redraws Bud and not the box. */
function Bud({ text }) {
  const { pending, messages, error } = useChat();
  return <MiniCompanion mood={useChatMood({ text, pending, messages, error })} />;
}

const ChatComposer = memo(function ChatComposer({ name, pending, onSend }) {
  const [text, setText] = useState('');
  const input = useRef(null);
  const inputId = useId();
  useEffect(() => { input.current?.focus(); }, []);

  const submit = () => {
    if (getChat().pending || !text.trim()) return;
    onSend(text);
    setText('');
  };

  return (
    <form className="flex shrink-0 items-end gap-2 border-t border-slate-200 p-2.5" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <label htmlFor={inputId} className="sr-only">Message {name}</label>
      <div className="sg-input">
        <Bud text={text} />
        <textarea
          id={inputId} ref={input} rows={1} value={text} maxLength={1000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }}
          placeholder={`Ask ${name}…`}
          className="max-h-24 min-h-9 w-full flex-1 resize-none rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
        />
      </div>
      <button type="submit" disabled={pending || !text.trim()} aria-label="Send" className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50">
        {pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Send aria-hidden className="size-4" />}
      </button>
    </form>
  );
});

/**
 * The chat with Sprig: a small window above it. The page behind stays open,
 * interactive and scrollable; only the message list scrolls inside the window.
 */
const SprigChat = memo(function SprigChat({ name, level, formName, form, equipped = {}, right, bottom, onClose }) {
  const chat = useChat();
  const ask = useAsk();
  const { pathname } = useLocation();
  const list = useRef(null);
  const stick = useRef(true);
  const titleId = useId();

  // Follow new messages, unless the student scrolled up to read older ones
  const onScroll = () => {
    const el = list.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };
  const lastContentLength = chat.messages.at(-1)?.content?.length ?? 0;
  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [chat.messages.length, lastContentLength, chat.pending, chat.streamPhase, chat.error]);

  const send = useCallback((value) => {
    if (getChat().pending) return;
    stick.current = true;
    ask(value);
  }, [ask]);
  const retry = () => {
    const last = chat.error?.retry;
    setPending(false);
    if (last) ask(last);
  };

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      className="sg-chat no-print"
      style={{ right, bottom, '--sg-chat-room': `${bottom + 12}px` }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}
      data-testid="sprig-chat"
    >
      <ChatHeader
        name={name}
        level={level}
        formName={formName}
        form={form}
        equipped={equipped}
        hasMessages={chat.messages.length > 0}
        onClose={onClose}
        titleId={titleId}
      />

      <div ref={list} onScroll={onScroll} className="sg-chat-list" aria-live="polite" data-testid="sprig-chat-messages">
        <div className="max-w-[88%] rounded-2xl rounded-tl-sm border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800">
          Hi! I’m {name}, your StudyFlow assistant. Ask me about your tasks, documents, progress or where to find anything.
        </div>
        {chat.messages.length === 0 && (
          <ChatSuggestions pathname={pathname} disabled={chat.pending} onSelect={send} />
        )}
        {chat.messages.map((m) => (
          <ChatMessage key={m.id} message={m} />
        ))}
        {chat.pending && chat.streamPhase !== 'streaming' && (
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-2 text-xs text-slate-500" role="status"><Loader2 aria-hidden className="size-3.5 animate-spin" />{name} is looking that up…</p>
            <button type="button" onClick={cancelChatRequest} aria-label="Cancel request" className="rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-800">
              Stop
            </button>
          </div>
        )}
        {chat.pending && chat.streamPhase === 'streaming' && (
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] text-slate-400" role="status">Streaming response…</p>
            <button type="button" onClick={cancelChatRequest} aria-label="Cancel request" className="rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-800">
              Stop
            </button>
          </div>
        )}
        {chat.error && (
          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {chat.error.message}
            {chat.error.retry && <button type="button" onClick={retry} className="ml-2 font-semibold underline">Try again</button>}
          </div>
        )}
      </div>

      <ChatComposer name={name} pending={chat.pending} onSend={send} />
    </section>
  );
});

export default SprigChat;
