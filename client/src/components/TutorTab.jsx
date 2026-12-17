import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { MessageSquareText, SendHorizonal, Loader2, Trash2, Quote, Plus, MessageSquarePlus } from 'lucide-react';
import { api, ApiError } from '../api.js';
import { Button, Card, Badge, Modal, Textarea } from './ui.jsx';
import MarkdownLite from './MarkdownLite.jsx';

function CitationChip({ citation, documentId, onJump }) {
  const label =
    citation.page != null
      ? `S: ${citation.pageEnd > citation.page ? `${citation.page}–${citation.pageEnd}` : citation.page}`
      : 'Source';
  return (
    <button
      onClick={() => onJump(citation)}
      title={citation.snippet?.slice(0, 200)}
      className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-100"
    >
      <Quote aria-hidden className="size-3" /> {citation.ref} · {label}
    </button>
  );
}

function MessageBubble({ message, onJump, isUser }) {
  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm ${
          isUser ? 'rounded-br-sm bg-indigo-600 text-white' : 'rounded-bl-sm border border-slate-200 bg-white text-slate-800 shadow-sm'
        }`}
      >
        {isUser ? (
          <p className="whitespace-pre-wrap leading-relaxed">{message.content}</p>
        ) : (
          <>
            <MarkdownLite content={message.content} className="leading-relaxed [&_p]:my-1" />
            {message.citations?.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5 border-t border-slate-100 pt-2">
                {message.citations.map((c) => (
                  <CitationChip key={`${message.id}-${c.ref}`} citation={c} onJump={onJump} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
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
  // The active conversation and the unsent draft are kept per document in
  // sessionStorage. Switching workspace tabs (including via a citation click)
  // unmounts this component; before, it came back with no session selected,
  // which looked like a brand-new conversation. Only "New conversation" clears it.
  const storageKey = `studyflow.tutor.${document.id}`;
  const [sessionId, setSessionIdState] = useState(() => readStored(`${storageKey}.session`));
  const [input, setInputState] = useState(() => readStored(`${storageKey}.draft`) ?? '');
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
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [streamingState, setStreamingState] = useState(null);
  const scrollRef = useRef(null);
  const streamAbortRef = useRef(null);
  const streamingTextRef = useRef('');
  const rafRef = useRef(null);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const sessionQuery = useQuery({
    queryKey: ['chat-session', sessionId],
    queryFn: () => api.get(`/chat/sessions/${sessionId}`),
    enabled: !!sessionId,
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
    // Left the tab while an answer was streaming: the server still saves it, so
    // poll briefly until it appears instead of showing an unanswered question.
    refetchInterval: (query) => {
      if (streamingState) return false;
      const last = query.state.data?.session?.messages?.at(-1);
      const recent = last && Date.now() - new Date(last.createdAt).getTime() < 3 * 60 * 1000;
      return last?.role === 'USER' && recent ? 2500 : false;
    },
  });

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
    const controller = new AbortController();
    streamAbortRef.current = controller;
    streamingTextRef.current = '';

    setStreamingState({
      userQuestion: question,
      assistantText: '',
      status: 'thinking',
    });

    let currentSessionId = sessionId;

    try {
      const res = await fetch('/api/chat/messages', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          documentId: document.id,
          sessionId: sessionId ?? undefined,
          question,
          stream: true,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        let errMessage = `Request failed (${res.status})`;
        try {
          const errData = await res.json();
          errMessage = errData?.error?.message ?? errMessage;
        } catch {}
        throw new Error(errMessage);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let currentEvent = 'message';

      const scheduleFlush = () => {
        if (!rafRef.current) {
          rafRef.current = requestAnimationFrame(() => {
            rafRef.current = null;
            setStreamingState((prev) =>
              prev ? { ...prev, assistantText: streamingTextRef.current, status: 'streaming' } : null
            );
          });
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (line.startsWith('event: ')) {
            currentEvent = line.slice(7).trim();
          } else if (line.startsWith('data: ')) {
            const raw = line.slice(6);
            try {
              const data = JSON.parse(raw);
              if (currentEvent === 'session_info') {
                if (data.userMessage?.id) {
                  setStreamingState((prev) => (prev ? { ...prev, userMessageId: data.userMessage.id } : prev));
                }
                if (data.sessionId) {
                  currentSessionId = data.sessionId;
                  setSessionId(data.sessionId);
                }
              } else if (currentEvent === 'text_delta') {
                if (data.delta) {
                  streamingTextRef.current += data.delta;
                  scheduleFlush();
                }
              } else if (currentEvent === 'message_completed') {
                if (rafRef.current) {
                  cancelAnimationFrame(rafRef.current);
                  rafRef.current = null;
                }
                const finalSessionId = data.sessionId || currentSessionId;
                if (finalSessionId) {
                  setSessionId(finalSessionId);
                  queryClient.setQueryData(['chat-session', finalSessionId], (old) => {
                    const existing = old?.session?.messages ?? [];
                    const next = [
                      ...existing.filter(
                        (m) => m.id !== data.userMessage?.id && m.id !== data.assistantMessage?.id
                      ),
                    ];
                    if (data.userMessage) next.push(data.userMessage);
                    if (data.assistantMessage) next.push(data.assistantMessage);
                    return {
                      ...old,
                      session: {
                        ...(old?.session ?? {}),
                        id: finalSessionId,
                        messages: next,
                      },
                    };
                  });
                  queryClient.invalidateQueries({ queryKey: ['chat-session', finalSessionId] });
                  queryClient.invalidateQueries({ queryKey: ['chat-sessions', document.id] });
                }
                setStreamingState(null);
                return;
              } else if (currentEvent === 'error') {
                throw new Error(data.message || 'The tutor could not answer');
              }
            } catch (jsonErr) {
              if (currentEvent === 'error') throw jsonErr;
            }
            currentEvent = 'message';
          }
        }
      }
      setStreamingState(null);
    } catch (err) {
      if (err.name === 'AbortError') return;
      setError(err.message || 'The tutor could not answer — try again');
      setStreamingState(null);
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    }
  };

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
      <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5">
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
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-slate-50/60 px-4 py-4">
        {messages.length === 0 && !isSending && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <div className="rounded-full bg-indigo-50 p-3 text-indigo-400">
              <MessageSquareText aria-hidden className="size-6" />
            </div>
            <h3 className="text-sm font-semibold text-slate-900">Ask anything about “{document.title}”</h3>
            <p className="max-w-sm text-sm text-slate-500">
              The tutor searches this document and answers with page references. It only uses your document's content.
            </p>
          </div>
        )}
        {messages.map((m) => (
          <MessageBubble
            key={m.id}
            message={m}
            isUser={m.role === 'USER'}
            onJump={onJumpToPage}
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
              <div className="max-w-[85%] rounded-2xl rounded-bl-sm border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800 shadow-sm">
                {streamingState.status === 'thinking' && !streamingState.assistantText && (
                  <div className="flex items-center gap-2 text-slate-500">
                    <Loader2 aria-hidden className="size-4 animate-spin text-indigo-500" />
                    Searching the document and thinking…
                  </div>
                )}
                {streamingState.assistantText && (
                  <>
                    <MarkdownLite content={streamingState.assistantText} className="leading-relaxed [&_p]:my-1" />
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
      <form onSubmit={submit} className="border-t border-slate-100 bg-white p-3">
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
            disabled={!isSending && input.trim().length < 2}
            onClick={isSending ? () => streamAbortRef.current?.abort() : undefined}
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
