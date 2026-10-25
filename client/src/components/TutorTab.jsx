import { useEffect, useRef, useState } from 'react';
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

export default function TutorTab({ document, onJumpToPage }) {
  const queryClient = useQueryClient();
  const [sessionId, setSessionId] = useState(null);
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const scrollRef = useRef(null);

  const sessionQuery = useQuery({
    queryKey: ['chat-session', sessionId],
    queryFn: () => api.get(`/chat/sessions/${sessionId}`),
    enabled: !!sessionId,
  });

  const sessionsQuery = useQuery({
    queryKey: ['chat-sessions', document.id],
    queryFn: () => api.get(`/chat/sessions?documentId=${document.id}`),
  });

  const send = useMutation({
    mutationFn: (payload) => api.post('/chat/messages', payload, { timeoutMs: 300_000 }),
    onSuccess: (data) => {
      setError('');
      setInput('');
      setSessionId(data.sessionId);
      queryClient.invalidateQueries({ queryKey: ['chat-session', data.sessionId] });
      queryClient.invalidateQueries({ queryKey: ['chat-sessions', document.id] });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'The tutor could not answer — try again'),
  });

  const del = useMutation({
    mutationFn: (id) => api.delete(`/chat/sessions/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['chat-sessions', document.id] });
      if (deleteTarget === sessionId) setSessionId(null);
      setDeleteTarget(null);
    },
  });

  const messages = sessionQuery.data?.session?.messages ?? [];

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages.length, send.isPending]);

  const submit = (e) => {
    e.preventDefault();
    if (input.trim().length < 2) return;
    send.mutate({ documentId: document.id, sessionId: sessionId ?? undefined, question: input.trim() });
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
        {messages.length === 0 && !send.isPending && (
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
        {send.isPending && (
          <div className="flex justify-start">
            <div className="flex items-center gap-2 rounded-2xl rounded-bl-sm border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500 shadow-sm">
              <Loader2 aria-hidden className="size-4 animate-spin text-indigo-500" />
              Searching the document and thinking…
            </div>
          </div>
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
          <Button type="submit" size="icon" aria-label="Send message" loading={send.isPending} disabled={input.trim().length < 2}>
            {!send.isPending && <SendHorizonal aria-hidden className="size-4" />}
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
