import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowUpRight, Loader2, Minus, RotateCcw, Send } from 'lucide-react';
import { api } from '../../api.js';
import { useTheme } from '../../theme/ThemeContext.jsx';
import MarkdownLite from '../MarkdownLite.jsx';
import LiveCompanion from './LiveCompanion.jsx';
import MiniCompanion, { useChatMood } from './MiniCompanion.jsx';
import { suggestionsFor } from './behavior.js';
import { addMessage, clearChat, getChat, removeMessage, setPending, tellSprig, useChat } from './store.js';

const HISTORY = 10;
const AI_TIMEOUT = 180_000; // slow and reasoning models can take a while

/** Ask Sprig: send the message with the page on screen and the recent conversation. */
export function useAsk() {
  const { pathname, search } = useLocation();
  const { theme } = useTheme() ?? {};
  return async (text) => {
    const message = text.trim();
    const chat = getChat();
    if (!message || chat.pending) return; // one at a time: no double sends
    const history = chat.messages.slice(-HISTORY).map(({ role, content }) => ({ role, content }));
    const sent = addMessage({ role: 'user', content: message });
    setPending(true);
    tellSprig('sent'); // a small nod: it heard you
    try {
      const res = await api.post('/assistant/chat', {
        message,
        history,
        page: { path: pathname, search },
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        theme: theme ? { name: theme.name, mode: theme.mode } : null,
      }, { timeoutMs: AI_TIMEOUT });
      addMessage({ role: 'assistant', content: res.reply, links: res.links ?? [] });
      setPending(false);
      tellSprig('reply');
    } catch (err) {
      removeMessage(sent); // shown again when it is retried, never twice
      setPending(false, { message: err?.message || 'Something went wrong', retry: message });
    }
  };
}

/**
 * The chat with Sprig: a small window above it. The page behind stays open,
 * interactive and scrollable; only the message list scrolls inside the window.
 */
export default function SprigChat({ name, level, formName, form, equipped = {}, right, bottom, onClose }) {
  const chat = useChat();
  const ask = useAsk();
  const { pathname } = useLocation();
  const [text, setText] = useState('');
  const list = useRef(null);
  const input = useRef(null);
  const stick = useRef(true);
  const inputId = useId();
  const titleId = useId();
  const mood = useChatMood({ text, pending: chat.pending, messages: chat.messages, error: chat.error });

  useEffect(() => { input.current?.focus(); }, []);

  // Follow new messages, unless the student scrolled up to read older ones
  const onScroll = () => {
    const el = list.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };
  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [chat.messages.length, chat.pending, chat.error]);

  const send = (value) => {
    if (getChat().pending) return;
    stick.current = true;
    ask(value ?? text);
    if (value == null) setText('');
  };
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
      <header className="flex shrink-0 items-center gap-2.5 border-b border-slate-200 px-3 py-2.5">
        <svg viewBox="-15 -46.5 30 30" className="size-10 shrink-0 rounded-xl bg-indigo-50" aria-hidden>
          <LiveCompanion form={form} accessory={equipped.accessory} outfit={equipped.outfit} hair={equipped.hair} onActivate={() => tellSprig('poke')} />
        </svg>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="truncate text-sm font-bold text-slate-900">{name}</h2>
          <p className="truncate text-[11px] text-slate-500">Level {level} · {formName} · your StudyFlow assistant</p>
        </div>
        {chat.messages.length > 0 && (
          <button type="button" onClick={clearChat} disabled={chat.pending} title="Start a new conversation" aria-label="Start a new conversation" className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40">
            <RotateCcw aria-hidden className="size-4" />
          </button>
        )}
        <button type="button" onClick={onClose} title="Minimise" aria-label={`Minimise chat with ${name}`} className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
          <Minus aria-hidden className="size-4" />
        </button>
      </header>

      <div ref={list} onScroll={onScroll} className="sg-chat-list" aria-live="polite" data-testid="sprig-chat-messages">
        <div className="max-w-[88%] rounded-2xl rounded-tl-sm border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800">
          Hi! I’m {name}, your StudyFlow assistant. Ask me about your tasks, documents, progress or where to find anything.
        </div>
        {chat.messages.length === 0 && (
          <div className="flex flex-wrap gap-1.5" aria-label="Suggestions">
            {suggestionsFor(pathname).map((q) => (
              <button key={q} type="button" onClick={() => send(q)} disabled={chat.pending} className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:border-indigo-300 hover:text-indigo-700">
                {q}
              </button>
            ))}
          </div>
        )}
        {chat.messages.map((m) => (
          <div key={m.id} className={clsx('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}>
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
        ))}
        {chat.pending && (
          <p className="flex items-center gap-2 text-xs text-slate-500" role="status"><Loader2 aria-hidden className="size-3.5 animate-spin" />{name} is looking that up…</p>
        )}
        {chat.error && (
          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {chat.error.message}
            {chat.error.retry && <button type="button" onClick={retry} className="ml-2 font-semibold underline">Try again</button>}
          </div>
        )}
      </div>

      <form className="flex shrink-0 items-end gap-2 border-t border-slate-200 p-2.5" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <label htmlFor={inputId} className="sr-only">Message {name}</label>
        <div className="sg-input">
          <MiniCompanion mood={mood} />
          <textarea
            id={inputId} ref={input} rows={1} value={text} maxLength={1000}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
            placeholder={`Ask ${name}…`}
            className="max-h-24 min-h-9 w-full flex-1 resize-none rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>
        <button type="submit" disabled={chat.pending || !text.trim()} aria-label="Send" className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50">
          {chat.pending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Send aria-hidden className="size-4" />}
        </button>
      </form>
    </section>
  );
}
