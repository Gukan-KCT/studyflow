import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { MessageSquareText, SendHorizonal, Loader2, Trash2, Plus, MessageSquarePlus, FileText, Globe, ExternalLink } from 'lucide-react';
import { api, ApiError } from '../api.js';
import { Button, Card, Badge, Modal, Textarea } from './ui.jsx';
import MarkdownLite from './MarkdownLite.jsx';

// Citation tags like [S2] or [S1, W1] stay in the saved answer (they are what
// maps the text to its sources) but are hidden when reading; the consolidated
// Sources list below the answer replaces them.
export function cleanAnswer(text, { streaming = false } = {}) {
  let out = String(text ?? '')
    .replace(/[ \t]*\[(?:[SW]\d+\s*[,;]?\s*)+\]/g, '')
    .replace(/[ \t]+([.,;:!?])/g, '$1');
  // mid-stream, hide a tag that has started but not closed yet ("[S", "[S1,")
  if (streaming) out = out.replace(/[ \t]*\[(?:[SW]?\d*\s*[,;]?\s*)*$/, '');
  // Models often put blank lines between list items; keep them one list so a
  // numbered list counts 1, 2, 3 instead of restarting at 1 for every item.
  const LIST_ITEM = /^([ \t]*(?:\d+[.)]|[-*])[ \t]+.*)\n(?:[ \t]*\n)+(?=[ \t]*(?:\d+[.)]|[-*])[ \t]+)/gm;
  let previous;
  do {
    previous = out;
    out = out.replace(LIST_ITEM, '$1\n');
  } while (out !== previous);
  return out;
}

const UNIT_LABEL = { pptx: 'Slide', ppt: 'Slide', pdf: 'Page' };

function citationTitle(citation) {
  if (citation.title) return citation.title;
  // older answers have no title: use the slide heading or the excerpt's opening words
  const text = String(citation.snippet ?? '');
  const heading = text.match(/##\s*Slide\s+\d+\s*[:.\-–]?\s*([^\n]+)/)?.[1];
  const source = (heading ?? text).replace(/<!--.*?-->/g, ' ').replace(/[#*_`…]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = source.split(' ').slice(0, 7).join(' ');
  return words.length > 60 ? `${words.slice(0, 60)}…` : words || null;
}

/** Document and web sources of one answer, each listed once. */
export function groupSources(citations = []) {
  const documents = [];
  const web = [];
  const seen = new Set();
  for (const c of citations) {
    if (!c) continue;
    if (c.kind === 'web') {
      if (!c.url || seen.has(c.url)) continue;
      seen.add(c.url);
      web.push(c);
    } else {
      const key = c.page != null ? `p${c.page}-${c.pageEnd ?? c.page}` : `c${c.chunkId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      documents.push(c);
    }
  }
  return { documents, web };
}

function SourceList({ citations, fileExt, onJump }) {
  const { documents, web } = groupSources(citations);
  if (!documents.length && !web.length) return null;
  const unit = UNIT_LABEL[fileExt] ?? 'Page';
  return (
    <div className="mt-4 border-t border-slate-100 pt-3">
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Sources</p>
      <ul className="space-y-0.5">
        {documents.map((c) => {
          const where =
            c.page == null
              ? 'Document'
              : `${unit} ${c.pageEnd > c.page ? `${c.page}–${c.pageEnd}` : c.page}`;
          const title = citationTitle(c);
          return (
            <li key={`d-${c.ref}-${c.chunkId}`}>
              <button
                type="button"
                onClick={() => onJump(c)}
                title={c.snippet?.slice(0, 200)}
                className="group flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-[13px] text-slate-600 transition-colors hover:bg-indigo-50 hover:text-indigo-700"
              >
                <FileText aria-hidden className="size-3.5 shrink-0 text-slate-400 group-hover:text-indigo-500" />
                <span className="shrink-0 font-medium text-slate-800 group-hover:text-indigo-700">{where}</span>{' '}
                {title && <span className="min-w-0 truncate">· {title}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {web.length > 0 && (
        <>
          <p className="mb-1.5 mt-2.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">From the web</p>
          <ul className="space-y-0.5">
            {web.map((c) => (
              <li key={`w-${c.url}`}>
                <a
                  href={c.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={c.snippet?.slice(0, 200)}
                  className="group flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-[13px] text-slate-600 transition-colors hover:bg-indigo-50 hover:text-indigo-700"
                >
                  <Globe aria-hidden className="size-3.5 shrink-0 text-slate-400 group-hover:text-indigo-500" />
                  <span className="min-w-0 truncate font-medium text-slate-800 group-hover:text-indigo-700">{c.title}</span>{' '}
                  <span className="shrink-0 text-slate-400">· {safeHost(c.url)}</span>
                  <ExternalLink aria-hidden className="size-3 shrink-0 text-slate-400" />
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function safeHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'external';
  }
}

// Answer typography: a step up from the rest of the UI (15px, 16px on desktop)
// with roomier lines, paragraph and list spacing, and clearer headings.
const ANSWER_PROSE =
  '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0 ' +
  '[&_p]:my-3 [&_p]:text-[15px] [&_p]:leading-7 md:[&_p]:text-base ' +
  '[&_li]:text-[15px] [&_li]:leading-7 md:[&_li]:text-base [&_li]:pl-1 ' +
  '[&_ul]:my-3 [&_ol]:my-3 [&_ul]:space-y-1.5 [&_ol]:space-y-1.5 [&_ol]:marker:font-semibold [&_ol]:marker:text-slate-500 ' +
  '[&_h3]:mb-2 [&_h3]:mt-6 [&_h3]:text-[17px] md:[&_h3]:text-lg [&_h3]:pb-1.5 ' +
  '[&_h4]:mb-1.5 [&_h4]:mt-5 [&_h4]:text-[15px] md:[&_h4]:text-base ' +
  '[&_h2]:mt-6 [&_h2]:text-lg md:[&_h2]:text-xl ' +
  '[&_strong]:font-semibold [&_strong]:text-slate-900 [&_code]:text-[0.9em]';

const ASSISTANT_BUBBLE =
  'max-w-[min(92%,46rem)] rounded-2xl rounded-bl-sm border border-slate-200 bg-white px-5 py-4 text-slate-800 shadow-sm';

function MessageBubble({ message, onJump, isUser, fileExt }) {
  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-3 text-sm text-white">
          <p className="whitespace-pre-wrap leading-relaxed">{message.content}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex justify-start">
      <div className={ASSISTANT_BUBBLE}>
        <MarkdownLite content={cleanAnswer(message.content)} className={ANSWER_PROSE} />
        <SourceList citations={message.citations} fileExt={fileExt} onJump={onJump} />
      </div>
    </div>
  );
}

function createRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tutor-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function readStored(key) {
  try {
    return window.sessionStorage.getItem(key) || null;
  } catch {
    return null;
  }
}

function writeStored(key, value) {
  try {
    if (value) window.sessionStorage.setItem(key, value);
    else window.sessionStorage.removeItem(key);
  } catch {
    /* storage unavailable: state still works for this mount */
  }
}

export default function TutorTab({ document, onJumpToPage }) {
  const queryClient = useQueryClient();
  // Scope sessionStorage keys to the authenticated user (when present) so
  // logout or account switching can never surface another user's draft or request.
  const currentUserId = queryClient.getQueryData(['me'])?.user?.id ?? null;
  const userPrefix = currentUserId ? `${currentUserId}.` : '';
  const storageKey = `studyflow.tutor.${userPrefix}${document.id}`;
  const activeUserRef = useRef(currentUserId);
  activeUserRef.current = currentUserId;

  const [sessionId, setSessionIdState] = useState(() => readStored(`${storageKey}.session`));
  const [input, setInputState] = useState(() => readStored(`${storageKey}.draft`) ?? '');
  const [activeRequestId, setActiveRequestIdState] = useState(() => readStored(`${storageKey}.requestId`));
  const setSessionId = useCallback(
    (id) => {
      setSessionIdState(id);
      writeStored(`${storageKey}.session`, id);
    },
    [storageKey]
  );
  const setInput = useCallback(
    (text) => {
      setInputState(text);
      writeStored(`${storageKey}.draft`, text);
    },
    [storageKey]
  );
  const setActiveRequestId = useCallback(
    (reqId) => {
      setActiveRequestIdState(reqId);
      writeStored(`${storageKey}.requestId`, reqId);
    },
    [storageKey]
  );
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [streamingState, setStreamingState] = useState(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const scrollRef = useRef(null);
  const viewAbortRef = useRef(null);
  const streamingTextRef = useRef('');
  const rafRef = useRef(null);
  const mountedRef = useRef(true);
  const restoreTimerRef = useRef(null);

  const isSameAccount = useCallback((capturedUserId) => {
    return mountedRef.current && (queryClient.getQueryData(['me'])?.user?.id ?? null) === capturedUserId;
  }, [queryClient]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Option A: detaching the local UI reader closes only this component's
      // SSE subscription. The backend keeps generating & saving the answer;
      // ONLY explicit Stop Generation calls POST /api/chat/cancel.
      viewAbortRef.current?.abort();
      if (restoreTimerRef.current) clearTimeout(restoreTimerRef.current);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const mergeCompletedMessages = useCallback((finalSessionId, userMessage, assistantMessage, capturedUserId) => {
    if (!finalSessionId || !isSameAccount(capturedUserId)) return;
    setSessionId(finalSessionId);
    queryClient.setQueryData(['chat-session', finalSessionId], (old) => {
      const existing = old?.session?.messages ?? [];
      const next = [
        ...existing.filter(
          (m) => m.id !== userMessage?.id && m.id !== assistantMessage?.id
        ),
      ];
      if (userMessage) next.push(userMessage);
      if (assistantMessage) next.push(assistantMessage);
      return {
        ...old,
        session: {
          ...(old?.session ?? {}),
          id: finalSessionId,
          messages: next,
        },
        activeRequest: null,
      };
    });
    queryClient.invalidateQueries({ queryKey: ['chat-session', finalSessionId] });
    queryClient.invalidateQueries({ queryKey: ['chat-sessions', document.id] });
  }, [document.id, isSameAccount, queryClient, setSessionId]);

  const sessionQuery = useQuery({
    queryKey: ['chat-session', sessionId],
    queryFn: () => api.get(`/chat/sessions/${sessionId}`),
    enabled: !!sessionId,
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
    // Left the tab while an answer was generating: the server keeps saving it,
    // so poll briefly until it appears instead of showing an unanswered question.
    refetchInterval: (query) => {
      if (streamingState) return false;
      if (query.state.data?.activeRequest) return 2000;
      const last = query.state.data?.session?.messages?.at(-1);
      const recent = last && Date.now() - new Date(last.createdAt).getTime() < 3 * 60 * 1000;
      return last?.role === 'USER' && recent ? 2500 : false;
    },
  });

  // Reset UI state immediately if the signed-in user switches accounts / logs out
  const prevUserRef = useRef(currentUserId);
  useEffect(() => {
    if (prevUserRef.current !== currentUserId) {
      prevUserRef.current = currentUserId;
      viewAbortRef.current?.abort();
      if (restoreTimerRef.current) clearTimeout(restoreTimerRef.current);
      setStreamingState(null);
      setActiveRequestIdState(null);
      setSessionIdState(readStored(`${storageKey}.session`));
      setInputState(readStored(`${storageKey}.draft`) ?? '');
      setError('');
    }
  }, [currentUserId, storageKey]);

  // Restore ongoing/just-completed request when returning to the Tutor tab
  useEffect(() => {
    const reqIdToRestore = activeRequestId || sessionQuery.data?.activeRequest?.requestId || null;
    if (!reqIdToRestore || streamingState || viewAbortRef.current) return;
    let cancelled = false;
    const capturedUserId = activeUserRef.current;

    async function pollRequest() {
      if (cancelled || !isSameAccount(capturedUserId)) return;
      try {
        const status = await api.get(`/chat/requests/${reqIdToRestore}`);
        if (cancelled || !isSameAccount(capturedUserId)) return;
        if (status.status === 'RUNNING') {
          setActiveRequestId(reqIdToRestore);
          streamingTextRef.current = status.text || '';
          setStreamingState({
            requestId: reqIdToRestore,
            userMessageId: status.userMessage?.id ?? null,
            userQuestion: status.userMessage?.content ?? '',
            assistantText: status.text || '',
            status: status.text ? 'streaming' : 'thinking',
          });
          restoreTimerRef.current = setTimeout(pollRequest, 1500);
        } else if (status.status === 'COMPLETED') {
          mergeCompletedMessages(status.sessionId, status.userMessage, status.assistantMessage, capturedUserId);
          setActiveRequestId(null);
          setStreamingState(null);
        } else if (status.status === 'CANCELLED') {
          if (status.assistantMessage) {
            mergeCompletedMessages(status.sessionId, status.userMessage, status.assistantMessage, capturedUserId);
          } else if (status.sessionId) {
            queryClient.invalidateQueries({ queryKey: ['chat-session', status.sessionId] });
          }
          setActiveRequestId(null);
          setStreamingState(null);
        } else if (status.status === 'FAILED') {
          setError(status.error?.message || 'The tutor could not answer — try again');
          setActiveRequestId(null);
          setStreamingState(null);
        }
      } catch (err) {
        if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
          setActiveRequestId(null);
          if (sessionId) queryClient.invalidateQueries({ queryKey: ['chat-session', sessionId] });
        }
      }
    }

    pollRequest();
    return () => {
      cancelled = true;
      if (restoreTimerRef.current) clearTimeout(restoreTimerRef.current);
    };
  }, [activeRequestId, sessionQuery.data?.activeRequest?.requestId, sessionId, isSameAccount, mergeCompletedMessages, queryClient, setActiveRequestId, streamingState]);

  // A remembered conversation that no longer exists (deleted elsewhere)
  useEffect(() => {
    if (sessionQuery.error instanceof ApiError && sessionQuery.error.status === 404) setSessionId(null);
  }, [sessionQuery.error, setSessionId]);

  const sessionsQuery = useQuery({
    queryKey: ['chat-sessions', document.id],
    queryFn: () => api.get(`/chat/sessions?documentId=${document.id}`),
  });

  const del = useMutation({
    mutationFn: (id) => api.delete(`/chat/sessions/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['chat-sessions', document.id] });
      if (deleteTarget === sessionId) setSessionId(null);
      setDeleteTarget(null);
    },
  });

  const isSending = Boolean(streamingState);
  // The server saves the question before it streams the answer, so a session
  // fetched mid-stream already contains it. While streaming, the question is
  // shown by the temporary bubble below; hide the saved copy until the stream
  // ends so it never appears twice.
  const messages = (sessionQuery.data?.session?.messages ?? []).filter(
    (m) => !(streamingState?.userMessageId && m.id === streamingState.userMessageId)
  );

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages.length, streamingState?.assistantText, streamingState?.status]);

  const sendMessage = async (question) => {
    setError('');
    const requestId = createRequestId();
    const capturedUserId = activeUserRef.current;
    const controller = new AbortController();
    viewAbortRef.current = controller;
    streamingTextRef.current = '';
    setActiveRequestId(requestId);

    setStreamingState({
      requestId,
      userQuestion: question,
      assistantText: '',
      status: 'thinking',
    });

    let currentSessionId = sessionId;

    const scheduleFlush = () => {
      if (!rafRef.current) {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          if (!isSameAccount(capturedUserId)) return;
          setStreamingState((prev) =>
            prev ? { ...prev, assistantText: streamingTextRef.current, status: 'streaming' } : null
          );
        });
      }
    };

    try {
      const donePayload = await api.stream(
        '/chat/messages',
        {
          documentId: document.id,
          sessionId: sessionId ?? undefined,
          question,
          stream: true,
          requestId,
        },
        {
          signal: controller.signal,
          onEvent: ({ event, data }) => {
            if (!isSameAccount(capturedUserId)) return;
            if (event === 'start') {
              if (data?.userMessage?.id) {
                setStreamingState((prev) => (prev ? { ...prev, userMessageId: data.userMessage.id } : prev));
              }
              if (data?.sessionId) {
                currentSessionId = data.sessionId;
                setSessionId(data.sessionId);
              }
            } else if (event === 'delta') {
              if (typeof data?.delta === 'string' && data.delta.length > 0) {
                streamingTextRef.current += data.delta;
                scheduleFlush();
              }
            } else if (event === 'cancelled') {
              if (rafRef.current) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = null;
              }
              if (data?.assistantMessage) {
                mergeCompletedMessages(data.sessionId || currentSessionId, data.userMessage, data.assistantMessage, capturedUserId);
              } else if (data?.sessionId || currentSessionId) {
                queryClient.invalidateQueries({ queryKey: ['chat-session', data?.sessionId || currentSessionId] });
              }
              setActiveRequestId(null);
              setStreamingState(null);
            } else if (event === 'done') {
              if (rafRef.current) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = null;
              }
              mergeCompletedMessages(
                data?.sessionId || currentSessionId,
                data?.userMessage,
                data?.assistantMessage,
                capturedUserId
              );
              setActiveRequestId(null);
              setStreamingState(null);
            }
          },
        }
      );

      // JSON fallback compatibility (when server returns non-SSE JSON)
      if (donePayload && isSameAccount(capturedUserId) && donePayload.assistantMessage) {
        mergeCompletedMessages(
          donePayload.sessionId || currentSessionId,
          donePayload.userMessage,
          donePayload.assistantMessage,
          capturedUserId
        );
        setActiveRequestId(null);
        setStreamingState(null);
      }
    } catch (err) {
      if (err?.name === 'AbortError' || !isSameAccount(capturedUserId)) return;
      setError(err?.message || 'The tutor could not answer — try again');
      setActiveRequestId(null);
      setStreamingState(null);
    } finally {
      if (viewAbortRef.current === controller) {
        viewAbortRef.current = null;
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    }
  };

  // Explicit Stop Generation (Option A): cancels upstream generation via
  // POST /api/chat/cancel instead of only aborting the browser fetch.
  const stopGeneration = useCallback(async () => {
    const reqId = streamingState?.requestId || activeRequestId;
    if (isCancelling) return;
    setIsCancelling(true);
    const capturedUserId = activeUserRef.current;
    if (restoreTimerRef.current) clearTimeout(restoreTimerRef.current);
    viewAbortRef.current?.abort();
    try {
      if (reqId) {
        const res = await api.post('/chat/cancel', { requestId: reqId });
        if (isSameAccount(capturedUserId)) {
          if (res?.assistantMessage && sessionId) {
            mergeCompletedMessages(sessionId, null, res.assistantMessage, capturedUserId);
          } else if (sessionId) {
            queryClient.invalidateQueries({ queryKey: ['chat-session', sessionId] });
          }
        }
      }
    } catch (err) {
      if (isSameAccount(capturedUserId) && !(err instanceof ApiError && err.status === 404)) {
        setError(err?.message || 'Could not stop generation');
      }
    } finally {
      if (isSameAccount(capturedUserId)) {
        setActiveRequestId(null);
        setStreamingState(null);
        setIsCancelling(false);
      }
    }
  }, [activeRequestId, isCancelling, isSameAccount, mergeCompletedMessages, queryClient, sessionId, setActiveRequestId, streamingState?.requestId]);

  const submit = (e) => {
    e.preventDefault();
    if (input.trim().length < 2 || isSending) return;
    const q = input.trim();
    setInput('');
    sendMessage(q);
  };

  return (
    <Card className="flex h-[calc(100vh-330px)] min-h-[520px] flex-col overflow-hidden !p-0">
      {/* Session bar */}
      <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5" data-tour="tutor-sessions">
        <MessageSquareText aria-hidden className="size-4 text-indigo-500" />
        <span className="text-sm font-semibold text-slate-700">AI Tutor</span>
        <Badge tone="slate">grounded in this document</Badge>
        <span className="flex-1" />
        <select
          value={sessionId ?? ''}
          onChange={(e) => setSessionId(e.target.value || null)}
          className="max-w-44 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-600"
          aria-label="Chat history"
        >
          <option value="">New conversation</option>
          {(sessionsQuery.data?.sessions ?? []).map((s) => (
            <option key={s.id} value={s.id}>{s.title.slice(0, 40)}</option>
          ))}
        </select>
        <button
          onClick={() => setSessionId(null)}
          aria-label="Start new conversation"
          title="New conversation"
          className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-indigo-600"
        >
          <MessageSquarePlus aria-hidden className="size-4" />
        </button>
        {sessionId && (
          <button
            onClick={() => setDeleteTarget(sessionId)}
            aria-label="Delete current conversation"
            title="Delete conversation"
            className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 aria-hidden className="size-4" />
          </button>
        )}
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-slate-50/60 px-4 py-4" data-tour="tutor-messages">
        {messages.length === 0 && !isSending && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <div className="rounded-full bg-indigo-50 p-3 text-indigo-400">
              <MessageSquareText aria-hidden className="size-6" />
            </div>
            <h3 className="text-sm font-semibold text-slate-900">Ask anything about “{document.title}”</h3>
            <p className="max-w-sm text-sm text-slate-500">
              The tutor answers from this document and lists the slides or pages it used. When the document doesn't cover something, it may add a little outside context, clearly marked with links.
            </p>
          </div>
        )}
        {messages.map((m) => (
          <MessageBubble
            key={m.id}
            message={m}
            isUser={m.role === 'USER'}
            onJump={onJumpToPage}
            fileExt={document.fileExt}
          />
        ))}
        {streamingState && (
          <>
            <MessageBubble
              message={{ id: 'stream-user-msg', role: 'USER', content: streamingState.userQuestion }}
              isUser={true}
              onJump={onJumpToPage}
            />
            <div className="flex justify-start">
              <div className={ASSISTANT_BUBBLE}>
                {streamingState.status === 'thinking' && !streamingState.assistantText && (
                  <div className="flex items-center gap-2 text-sm text-slate-500">
                    <Loader2 aria-hidden className="size-4 animate-spin text-indigo-500" />
                    Searching the document and thinking…
                  </div>
                )}
                {streamingState.assistantText && (
                  <>
                    <MarkdownLite content={cleanAnswer(streamingState.assistantText, { streaming: true })} className={ANSWER_PROSE} />
                    <div className="mt-2 flex items-center gap-1.5 border-t border-slate-100 pt-2 text-xs font-medium text-indigo-600">
                      <span className="inline-block size-1.5 animate-pulse rounded-full bg-indigo-500" />
                      Streaming response…
                    </div>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Composer */}
      <form onSubmit={submit} className="border-t border-slate-100 bg-white p-3" data-tour="tutor-ask">
        {error && (
          <div role="alert" className="mb-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error}
            <Button variant="ghost" size="sm" className="ml-2" onClick={() => setError('')}>Dismiss</Button>
          </div>
        )}
        <div className="flex items-end gap-2">
          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit(e);
              }
            }}
            placeholder="Ask about this document… (Enter to send, Shift+Enter for a new line)"
            className="min-h-11 flex-1 resize-none"
            maxLength={2000}
            rows={2}
          />
          <Button
            type={isSending ? 'button' : 'submit'}
            size="icon"
            aria-label={isSending ? 'Stop generation' : 'Send message'}
            disabled={isCancelling || (!isSending && input.trim().length < 2)}
            onClick={isSending ? stopGeneration : undefined}
          >
            {isSending ? (
              <span className="size-3 rounded-sm bg-rose-500" title="Stop generating" />
            ) : (
              <SendHorizonal aria-hidden className="size-4" />
            )}
          </Button>
        </div>
      </form>

      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title="Delete conversation?"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button variant="danger" size="sm" loading={del.isPending} onClick={() => del.mutate(deleteTarget)}>
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">This conversation and its messages will be permanently removed.</p>
      </Modal>
    </Card>
  );
}
//
