import { useState, useEffect, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  ListChecks, Sparkles, Loader2, Trash2, RotateCcw, ChevronLeft, History,
  Share2, Copy, Check, Users, Ban, RefreshCw, ChevronDown,
} from 'lucide-react';
import { api, ApiError } from '../api.js';
import { useDocumentJobs } from '../lib/useJobs.js';
import { QUIZ_COUNT, parseCount } from '../lib/generationLimits.js';
import CountPicker, { ShortfallNotice } from './CountPicker.jsx';
import { useJobStream } from '../lib/useJobStream.js';
import { Button, Card, Badge, ProgressBar, Modal, ErrorState, Spinner, Input, Tabs } from './ui.jsx';
import QuizAttemptResult, { submitAttempt, useRefreshAttempts } from './QuizAttemptResult.jsx';
import clsx from 'clsx';

/* ── Helpers ─────────────────────────────────────────────────────────────── */

async function copyTextToClipboard(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  if (typeof document === 'undefined') throw new Error('Clipboard unavailable');
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  try {
    textarea.select();
    const ok = document.execCommand('copy');
    if (!ok) throw new Error('Copy command failed');
  } finally {
    document.body.removeChild(textarea);
  }
}

function classifyShareHost(shareUrl) {
  if (!shareUrl) return 'loopback';
  try {
    const host = new URL(shareUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host === '::1' || host.startsWith('127.')) return 'loopback';
    if (
      host.endsWith('.local') ||
      /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
      /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)
    ) {
      return 'lan';
    }
    return 'public';
  } catch {
    return shareUrl.includes('localhost') ? 'loopback' : 'public';
  }
}

/* ── Quiz runner ─────────────────────────────────────────────────────────── */

function QuizRunner({ quiz, onExit, onShare }) {
  const [attemptId, setAttemptId] = useState(null);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState({});
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const refreshAttempts = useRefreshAttempts();

  const start = useMutation({
    mutationFn: () => api.post(`/quizzes/${quiz.id}/attempts`),
    onMutate: () => setError(''),
    onSuccess: (data) => setAttemptId(data.attempt.id),
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not start the quiz'),
  });

  const submit = useMutation({
    mutationFn: () => submitAttempt(attemptId, answers),
    onMutate: () => setError(''),
    onSuccess: (data) => {
      setResult(data);
      refreshAttempts();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Submission failed'),
  });

  if (!attemptId) {
    return (
      <Card className="p-8 text-center">
        <ListChecks aria-hidden className="mx-auto size-8 text-indigo-500" />
        <h3 className="mt-2 text-base font-semibold text-slate-900">{quiz.title}</h3>
        <p className="mt-1 text-sm text-slate-500">
          {quiz.questionCount} questions · multiple choice and short answer · your answers are graded automatically.
        </p>
        {error && <div role="alert" className="mx-auto mt-3 max-w-sm rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}
        <div className="mt-5 flex justify-center gap-2">
          <Button variant="secondary" onClick={onExit}><ChevronLeft aria-hidden className="size-4" /> Back</Button>
          {onShare && (
            <Button variant="secondary" onClick={() => onShare(quiz)}>
              <Share2 aria-hidden className="size-4" /> Share quiz
            </Button>
          )}
          <Button onClick={() => start.mutate()} loading={start.isPending}>Start quiz</Button>
        </div>
      </Card>
    );
  }

  if (result) {
    return (
      <Card className="p-6">
        <QuizAttemptResult
          attempt={result.attempt}
          message={result.message}
          questions={quiz.questions}
          onUpdated={setResult}
          actions={
            <Button variant="secondary" onClick={onExit}><RotateCcw aria-hidden className="size-4" /> Back to quizzes</Button>
          }
        />
      </Card>
    );
  }

  const questions = quiz.questions ?? [];
  if (questions.length === 0) {
    return (
      <Card className="p-8 text-center">
        <ListChecks aria-hidden className="mx-auto size-8 text-slate-400" />
        <h3 className="mt-2 text-base font-semibold text-slate-900">{quiz.title}</h3>
        <p className="mt-1 text-sm text-slate-500">This quiz has no questions.</p>
        <div className="mt-5 flex justify-center">
          <Button variant="secondary" onClick={onExit}><ChevronLeft aria-hidden className="size-4" /> Back</Button>
        </div>
      </Card>
    );
  }

  const safeIndex = Math.min(index, questions.length - 1);
  const q = questions[safeIndex];
  const isLast = safeIndex === questions.length - 1;
  return (
    <Card className="p-6">
      <div className="mb-3 flex items-center justify-between text-xs text-slate-500">
        <span>Question {safeIndex + 1} of {questions.length}</span>
        <Badge tone={q.type === 'MCQ' ? 'indigo' : 'violet'}>{q.type === 'MCQ' ? 'Multiple choice' : 'Short answer'}</Badge>
      </div>
      <ProgressBar value={safeIndex} max={questions.length} className="mb-5" />
      <p className="mb-4 text-base font-medium leading-relaxed text-slate-900">{q.prompt}</p>

      {q.type === 'MCQ' ? (
        <div className="space-y-2" role="radiogroup" aria-label="Answer options">
          {q.options.map((opt, i) => (
            <button
              key={i}
              type="button"
              disabled={submit.isPending}
              onClick={() => setAnswers((a) => ({ ...a, [q.id]: String(i) }))}
              aria-pressed={answers[q.id] === String(i)}
              className={clsx(
                'flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors disabled:opacity-60',
                answers[q.id] === String(i)
                  ? 'border-indigo-400 bg-indigo-50 text-indigo-900'
                  : 'border-slate-200 hover:border-indigo-200 hover:bg-slate-50'
              )}
            >
              <span
                className={clsx(
                  'grid size-6 shrink-0 place-items-center rounded-full border text-xs font-semibold',
                  answers[q.id] === String(i) ? 'border-indigo-500 bg-indigo-500 text-white' : 'border-slate-300 text-slate-500'
                )}
              >
                {String.fromCharCode(65 + i)}
              </span>
              {opt}
            </button>
          ))}
        </div>
      ) : (
        <textarea
          value={answers[q.id] ?? ''}
          disabled={submit.isPending}
          onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
          className="min-h-28 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-50 disabled:opacity-60"
          placeholder="Type your answer…"
          maxLength={2000}
        />
      )}

      {error && <div role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}

      <div className="mt-5 flex justify-between">
        <Button variant="ghost" disabled={safeIndex === 0 || submit.isPending} onClick={() => setIndex((i) => Math.max(0, i - 1))}>
          <ChevronLeft aria-hidden className="size-4" /> Previous
        </Button>
        {!isLast ? (
          <Button onClick={() => setIndex((i) => i + 1)}>Next question</Button>
        ) : (
          <Button onClick={() => submit.mutate()} loading={submit.isPending} disabled={submit.isPending}>
            {submit.isPending ? 'Grading…' : 'Submit quiz'}
          </Button>
        )}
      </div>
      {submit.isPending && (
        <p className="mt-3 flex items-center gap-2 text-sm text-slate-500">
          <Loader2 aria-hidden className="size-4 animate-spin" /> Short answers are graded by AI — this may take a moment.
        </p>
      )}
    </Card>
  );
}

/* ── Share Quiz Modal ─────────────────────────────────────────────────────── */

function ShareQuizModal({ quiz, open, onClose, onViewAttempts }) {
  const queryClient = useQueryClient();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    setActionError('');
    setCopied(false);
    setCopyError(false);
  }, [open, quiz?.id]);

  const shareQuery = useQuery({
    queryKey: ['quiz-share', quiz?.id],
    queryFn: () => api.get(`/quizzes/${quiz.id}/share`),
    enabled: open && !!quiz?.id,
  });

  const createMutation = useMutation({
    mutationFn: () => api.post(`/quizzes/${quiz.id}/share`),
    onMutate: () => setActionError(''),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['quiz-share', quiz?.id] });
      if (data?.shareUrl) {
        copyTextToClipboard(data.shareUrl).then(
          () => {
            setCopied(true);
            setCopyError(false);
            setTimeout(() => setCopied(false), 2500);
          },
          () => {}
        );
      }
    },
    onError: (err) => setActionError(err instanceof ApiError ? err.message : 'Could not create share link'),
  });

  const revokeMutation = useMutation({
    mutationFn: () => api.post(`/quizzes/${quiz.id}/share/revoke`),
    onMutate: () => setActionError(''),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['quiz-share', quiz?.id] });
    },
    onError: (err) => setActionError(err instanceof ApiError ? err.message : 'Could not revoke link'),
  });

  const regenerateMutation = useMutation({
    mutationFn: () => api.post(`/quizzes/${quiz.id}/share/regenerate`),
    onMutate: () => setActionError(''),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['quiz-share', quiz?.id] });
      if (data?.shareUrl) {
        copyTextToClipboard(data.shareUrl).then(
          () => {
            setCopied(true);
            setCopyError(false);
            setTimeout(() => setCopied(false), 2500);
          },
          () => {}
        );
      }
    },
    onError: (err) => setActionError(err instanceof ApiError ? err.message : 'Could not regenerate link'),
  });

  const settingsMutation = useMutation({
    mutationFn: (patch) => api.patch(`/quizzes/${quiz.id}/share/settings`, patch),
    onMutate: () => setActionError(''),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['quiz-share', quiz?.id] });
    },
    onError: (err) => setActionError(err instanceof ApiError ? err.message : 'Could not update sharing settings'),
  });

  const shareData = shareQuery.data;
  const share = shareData?.share;
  const shareUrl = shareData?.shareUrl;
  const reachability = classifyShareHost(shareUrl);
  const totalSharedAttempts = shareData?.totalSharedAttempts ?? 0;
  const isActive = share?.isActive ?? false;
  const allowRetry = share?.allowRetry ?? true;
  const allowAiGrading = share?.allowAiGrading ?? true;

  async function handleCopy() {
    if (!shareUrl) return;
    try {
      await copyTextToClipboard(shareUrl);
      setCopied(true);
      setCopyError(false);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopyError(true);
      setCopied(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={`Share Quiz: ${quiz?.title || ''}`}>
      <div className="space-y-4">
        {actionError && (
          <div role="alert" className="rounded-lg bg-rose-50 p-3 text-xs text-rose-700">
            {actionError}
          </div>
        )}

        {shareQuery.isLoading ? (
          <div className="py-8 text-center"><Spinner label="Loading share status…" /></div>
        ) : !share ? (
          <div className="space-y-3 py-2 text-center">
            <div className="mx-auto grid size-10 place-items-center rounded-full bg-indigo-50 text-indigo-600">
              <Share2 className="size-5" />
            </div>
            <p className="text-sm text-slate-600">
              Create a public shareable link so anyone can take this quiz in their browser without an account.
            </p>
            <Button
              onClick={() => createMutation.mutate()}
              loading={createMutation.isPending}
              className="w-full"
            >
              Generate Share Link
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Sharing Status</span>
              {isActive ? (
                <Badge tone="green">Active</Badge>
              ) : (
                <Badge tone="red">Revoked</Badge>
              )}
            </div>

            {isActive && shareUrl ? (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700">Public Shareable Link</label>
                <div className="flex gap-2">
                  <Input
                    readOnly
                    value={shareUrl}
                    className="font-mono text-xs bg-slate-50 text-slate-700 select-all"
                  />
                  <Button
                    variant={copied ? 'primary' : 'secondary'}
                    onClick={handleCopy}
                    className="shrink-0 text-xs"
                  >
                    {copied ? <Check className="size-3.5 text-emerald-300" /> : <Copy className="size-3.5" />}
                    {copied ? 'Copied!' : 'Copy link'}
                  </Button>
                </div>
                {copied && (
                  <p className="text-xs font-medium text-emerald-600">Link copied to clipboard!</p>
                )}
                {copyError && (
                  <p className="text-xs text-rose-600">Could not copy automatically. Please copy the link manually.</p>
                )}
              </div>
            ) : (
              <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600 border border-slate-200">
                This link was revoked. Recipients will see an inactive message and cannot take the quiz until a new link is generated.
              </div>
            )}

            {/* Anonymous participant permissions (owner controls) */}
            {isActive && (
              <div className="space-y-2 rounded-lg border border-slate-200 p-3">
                <p className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Participant permissions</p>
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <span className="text-xs text-slate-600">
                    <span className="block font-medium text-slate-800">Allow retries</span>
                    <span className="block text-slate-500">Visitors may take the quiz more than once.</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={allowRetry}
                    disabled={settingsMutation.isPending}
                    onChange={(e) => settingsMutation.mutate({ allowRetry: e.target.checked })}
                    className="mt-0.5 size-4 shrink-0 accent-indigo-600"
                    aria-label="Allow visitors to retake this quiz"
                  />
                </label>
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <span className="text-xs text-slate-600">
                    <span className="block font-medium text-slate-800">AI-grade short answers</span>
                    <span className="block text-slate-500">
                      Uses your configured AI provider (your API quota) for non-exact short answers.
                      Disable for deterministic-only grading.
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={allowAiGrading}
                    disabled={settingsMutation.isPending}
                    onChange={(e) => settingsMutation.mutate({ allowAiGrading: e.target.checked })}
                    className="mt-0.5 size-4 shrink-0 accent-indigo-600"
                    aria-label="AI-grade short answers on the public link"
                  />
                </label>
              </div>
            )}

            {/* Reachability notice: reflects where the link actually points */}
            {reachability === 'loopback' ? (
              <div className="rounded-lg bg-amber-50/70 p-3 text-xs text-amber-800 border border-amber-200/60 leading-relaxed">
                <strong>Local testing notice:</strong> This link points to localhost — it only works on this machine.
                To share with people on other devices, set <code>APP_URL</code> in your <code>.env</code> to an externally
                reachable URL (deployed domain or an HTTPS tunnel) and restart the server, then regenerate the link.
              </div>
            ) : reachability === 'lan' ? (
              <div className="rounded-lg bg-emerald-50/70 p-3 text-xs text-emerald-800 border border-emerald-200/60 leading-relaxed">
                <strong>Local network link:</strong> Devices on your Wi-Fi / LAN can open this link without an account.
                For external internet sharing, set <code>APP_URL</code> in <code>.env</code> to a public domain or HTTPS tunnel.
              </div>
            ) : (
              <div className="rounded-lg bg-emerald-50/70 p-3 text-xs text-emerald-800 border border-emerald-200/60 leading-relaxed">
                This link points to a publicly reachable address — people on other devices can open it without an account.
              </div>
            )}

            {/* Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              {isActive ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-rose-600 hover:bg-rose-50"
                  loading={revokeMutation.isPending}
                  onClick={() => revokeMutation.mutate()}
                >
                  <Ban className="size-3.5" /> Revoke link
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={regenerateMutation.isPending}
                  onClick={() => regenerateMutation.mutate()}
                >
                  <RefreshCw className="size-3.5" /> Regenerate link
                </Button>
              )}

              <Button
                variant="subtle"
                size="sm"
                onClick={() => {
                  onClose();
                  onViewAttempts(quiz);
                }}
              >
                <Users className="size-3.5" />
                View Results ({totalSharedAttempts})
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ── Results Modal: the owner's attempts and shared-link attempts ────────── */

function AttemptScore({ attempt }) {
  if (attempt.status !== 'COMPLETED') return <Badge tone="amber">Grading not finished</Badge>;
  const score = attempt.score ?? 0;
  return (
    <Badge tone={score >= 80 ? 'green' : score >= 50 ? 'amber' : 'red'}>
      {Math.round(score)}% ({attempt.correctCount}/{attempt.totalQuestions})
    </Badge>
  );
}

function OwnAttempts({ quiz, initialAttemptId }) {
  const queryClient = useQueryClient();
  const [openId, setOpenId] = useState(initialAttemptId ?? null);
  const [message, setMessage] = useState('');

  const listQuery = useQuery({
    queryKey: ['quiz-attempts', quiz.id],
    queryFn: () => api.get(`/quizzes/${quiz.id}/attempts`),
    enabled: !openId,
  });
  const attemptQuery = useQuery({
    queryKey: ['quiz-attempt', openId],
    queryFn: () => api.get(`/attempts/${openId}`),
    enabled: !!openId,
  });

  if (openId) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={() => { setOpenId(null); setMessage(''); }}>
          <ChevronLeft aria-hidden className="size-4" /> All my attempts
        </Button>
        {attemptQuery.status === 'pending' && <Spinner label="Loading attempt…" />}
        {attemptQuery.status === 'error' && (
          <ErrorState error={attemptQuery.error} onRetry={attemptQuery.refetch} title="Could not load this attempt" />
        )}
        {attemptQuery.status === 'success' && (
          <QuizAttemptResult
            attempt={attemptQuery.data.attempt}
            questions={attemptQuery.data.questions}
            message={message}
            onUpdated={(data) => {
              setMessage(data.message ?? '');
              queryClient.setQueryData(['quiz-attempt', openId], (old) => (old ? { ...old, attempt: data.attempt } : old));
            }}
          />
        )}
      </div>
    );
  }

  if (listQuery.status === 'pending') return <Spinner label="Loading your attempts…" />;
  if (listQuery.status === 'error') {
    return <ErrorState error={listQuery.error} onRetry={listQuery.refetch} title="Could not load your attempts" />;
  }
  const attempts = listQuery.data.attempts;
  if (attempts.length === 0) {
    return <p className="py-8 text-center text-sm text-slate-500">You have not finished this quiz yet.</p>;
  }
  return (
    <ul className="space-y-2">
      {attempts.map((att) => (
        <li key={att.id}>
          <button
            type="button"
            onClick={() => setOpenId(att.id)}
            className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5 text-left transition-colors hover:bg-slate-50"
          >
            <span className="text-sm text-slate-700">
              {new Date(att.finishedAt ?? att.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
            </span>
            <AttemptScore attempt={att} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function QuizResultsModal({ quiz, open, onClose, initialView = 'mine', initialAttemptId }) {
  const [view, setView] = useState(initialView);
  return (
    <Modal open={open} onClose={onClose} title={`Results: ${quiz?.title || ''}`} wide>
      <Tabs
        className="mb-4"
        value={view}
        onChange={setView}
        tabs={[
          { value: 'mine', label: 'My attempts' },
          { value: 'shared', label: 'Shared link' },
        ]}
      />
      {quiz && (view === 'mine'
        ? <OwnAttempts quiz={quiz} initialAttemptId={initialAttemptId} />
        : <SharedAttempts quiz={quiz} />)}
    </Modal>
  );
}

function SharedAttempts({ quiz }) {
  const [expandedAttemptId, setExpandedAttemptId] = useState(null);

  const attemptsQuery = useQuery({
    queryKey: ['quiz-shared-attempts', quiz?.id],
    queryFn: () => api.get(`/quizzes/${quiz.id}/shared-attempts`),
  });

  const attempts = attemptsQuery.data?.attempts ?? [];

  return (
      <div className="space-y-4">
        {attemptsQuery.isLoading ? (
          <div className="py-8 text-center"><Spinner label="Loading participant attempts…" /></div>
        ) : attemptsQuery.isError ? (
          <ErrorState
            error={attemptsQuery.error}
            onRetry={attemptsQuery.refetch}
            title="Could not load shared attempts"
          />
        ) : attempts.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500">
            <Users className="mx-auto size-8 text-slate-300 mb-2" />
            <p className="font-semibold text-slate-700">No attempts yet</p>
            <p className="text-xs text-slate-400 mt-1">
              Share the quiz link with your classmates or friends to see their scores and submitted answers here.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-500 pb-1 border-b border-slate-100">
              <span>{attempts.length} total attempt{attempts.length === 1 ? '' : 's'}</span>
              <span>Click an attempt to view detailed answers</span>
            </div>

            <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-1">
              {attempts.map((att) => {
                const isExpanded = expandedAttemptId === att.id;
                const isCompleted = att.status === 'COMPLETED';
                const score = att.score ?? 0;
                const answers = Array.isArray(att.answers)
                  ? att.answers
                  : Array.isArray(att.answers?.graded)
                    ? att.answers.graded
                    : [];

                return (
                  <div
                    key={att.id}
                    className="rounded-xl border border-slate-200 bg-white overflow-hidden transition-all shadow-xs"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedAttemptId(isExpanded ? null : att.id)}
                      className="w-full flex items-center justify-between p-3.5 text-left hover:bg-slate-50/80 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="grid size-8 place-items-center rounded-full bg-slate-100 text-slate-600 font-semibold text-xs shrink-0">
                          {att.participantName ? att.participantName.charAt(0).toUpperCase() : '?'}
                        </div>
                        <div className="min-w-0">
                          <h4 className="text-sm font-semibold text-slate-900 truncate">
                            {att.participantName || <span className="italic text-slate-400">Anonymous Participant</span>}
                          </h4>
                          <p className="text-xs text-slate-400">
                            {att.finishedAt
                              ? new Date(att.finishedAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
                              : answers.length > 0
                                ? 'Grading not finished'
                                : 'In progress'}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        {isCompleted ? (
                          <Badge tone={score >= 80 ? 'green' : score >= 50 ? 'amber' : 'red'}>
                            {Math.round(score)}% ({att.correctCount}/{att.totalQuestions})
                          </Badge>
                        ) : (
                          <Badge tone="amber">{answers.length > 0 ? 'Grading not finished' : 'In progress'}</Badge>
                        )}
                        <ChevronDown className={clsx('size-4 text-slate-400 transition-transform', isExpanded && 'rotate-180')} />
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="border-t border-slate-100 bg-slate-50/50 p-4 space-y-3">
                        <h5 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                          Submitted Answers & Feedback
                        </h5>
                        {answers.length === 0 ? (
                          <p className="text-xs text-slate-400">No question details available.</p>
                        ) : (
                          <div className="space-y-2.5">
                            {answers.map((a, idx) => {
                              const isPartial = !a.correct && typeof a.points === 'number' && a.points > 0;
                              return (
                              <div
                                key={idx}
                                className={clsx(
                                  'rounded-lg border p-3 text-xs bg-white space-y-1',
                                  a.gradePending || isPartial
                                    ? 'border-amber-200'
                                    : a.correct ? 'border-emerald-200' : 'border-rose-200'
                                )}
                              >
                                <div className="flex items-center justify-between font-medium">
                                  <span className="text-slate-800">Q{idx + 1}: {a.prompt}</span>
                                  <span
                                    className={clsx(
                                      a.gradePending || isPartial
                                        ? 'text-amber-700'
                                        : a.correct ? 'text-emerald-700' : 'text-rose-600',
                                      'shrink-0 ml-2'
                                    )}
                                  >
                                    {a.gradePending
                                      ? 'Pending'
                                      : a.correct
                                        ? 'Correct (+1)'
                                        : isPartial
                                          ? `Partial (+${a.points})`
                                          : 'Incorrect (0)'}
                                  </span>
                                </div>
                                <div className="text-slate-600 pt-0.5">
                                  <strong>Answer:</strong>{' '}
                                  {a.type === 'MCQ' && a.options && a.given != null
                                    ? a.options[Number(a.given)] ?? a.given
                                    : a.given || <span className="italic text-slate-400">None</span>}
                                </div>
                                {!a.correct && (
                                  <div className="text-emerald-700">
                                    <strong>Expected:</strong>{' '}
                                    {a.type === 'MCQ' && a.options && a.correctIndex != null
                                      ? a.options[a.correctIndex]
                                      : a.referenceAnswer}
                                  </div>
                                )}
                                {(a.feedback || a.explanation) && (
                                  <div className="text-slate-500 italic pt-0.5">
                                    {a.feedback || a.explanation}
                                  </div>
                                )}
                              </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
  );
}

/* ── Tab ─────────────────────────────────────────────────────────────────── */

function ActiveQuizJobCard({ job, onCancel, cancelling, onComplete }) {
  const stream = useJobStream(job.id, { onComplete, onError: onComplete, onCancel: onComplete });
  const percent = stream.progress?.percent || job.progress?.percent || (job.status === 'QUEUED' ? 5 : 30);
  const stage = stream.progress?.stage || job.progress?.stage || (job.status === 'QUEUED' ? 'Queued for processing…' : 'Generating quiz questions…');

  return (
    <Card className="border-indigo-200 bg-indigo-50/40 p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-lg bg-indigo-100 text-indigo-600">
            <Loader2 aria-hidden className="size-5 animate-spin" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Generating quiz with AI</h3>
              <Badge tone="indigo">{job.status === 'QUEUED' ? 'Queued' : 'Running'}</Badge>
            </div>
            <p className="text-xs text-slate-500">{stage}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-indigo-700">{percent}%</span>
          <Button
            size="sm"
            variant="ghost"
            className="text-rose-600 hover:bg-rose-50"
            onClick={onCancel}
            disabled={cancelling}
          >
            Cancel
          </Button>
        </div>
      </div>
      <ProgressBar value={percent} max={100} className="mt-3.5" tone="indigo" />

      {stream.items.length > 0 && (
        <div className="mt-4 w-full rounded-xl border border-indigo-100 bg-white p-4 shadow-xs">
          <div className="mb-2.5 flex items-center justify-between text-xs font-medium text-indigo-700 border-b border-indigo-50 pb-2">
            <span className="flex items-center gap-1.5">
              <span className="inline-block size-2 rounded-full bg-emerald-500 animate-pulse" />
              {stream.items.length} question{stream.items.length === 1 ? '' : 's'} generated & validated
            </span>
            <span className="text-[11px] text-slate-400">Saving quiz on completion</span>
          </div>
          <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
            {stream.items.map((q, idx) => {
              const qKey = String(q.prompt ?? '').toLowerCase().trim() || idx;
              return (
                <div key={qKey} className="rounded-lg border border-slate-100 bg-slate-50/50 p-2.5 text-xs">
                  <div className="font-semibold text-slate-800">
                    {idx + 1}. {q.prompt}
                  </div>
                  {q.type === 'MCQ' && q.options && (
                    <div className="mt-1 text-slate-500 pl-3 space-y-0.5">
                      {q.options.map((opt, i) => (
                        <div key={i}>• {opt}</div>
                      ))}
                    </div>
                  )}
                  {q.type === 'SHORT_ANSWER' && (
                    <div className="mt-1 text-slate-400 italic">Short answer question</div>
                  )}
                </div>
              );
            })}
          </div>
          {stream.progress?.truncated && (
            <p className="mt-2 text-[11px] text-amber-700">
              A response hit the model output limit — earlier valid questions were preserved and remaining questions are being recovered.
            </p>
          )}
        </div>
      )}

      <p className="mt-2 text-xs text-slate-400">Continues in the background if you switch tabs or leave.</p>
    </Card>
  );
}

export default function QuizzesTab({ document }) {
  const queryClient = useQueryClient();
  const [count, setCount] = useState(String(QUIZ_COUNT.default));
  const questionCount = parseCount(count, QUIZ_COUNT);
  const [runningQuizId, setRunningQuizId] = useState(null);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [shareTarget, setShareTarget] = useState(null);
  const [resultsTarget, setResultsTarget] = useState(null); // { quiz, view, attemptId }
  const [searchParams, setSearchParams] = useSearchParams();

  const { getActiveJob, getRecentJob, cancelJob, isCancelling } = useDocumentJobs(document.id);
  const activeJob = getActiveJob('QUIZ');
  const recentJob = getRecentJob('QUIZ');
  const [dismissedJobId, setDismissedJobId] = useState(null);

  const quizzesQuery = useQuery({
    queryKey: ['document-quizzes', document.id],
    queryFn: () => api.get(`/quizzes?documentId=${document.id}`),
  });

  const prevJobStatusRef = useRef(activeJob?.status);
  useEffect(() => {
    const prev = prevJobStatusRef.current;
    prevJobStatusRef.current = activeJob?.status;
    if (prev && !activeJob?.status) {
      queryClient.invalidateQueries({ queryKey: ['document-quizzes', document.id] });
    }
  }, [activeJob?.status, document.id, queryClient]);

  const generate = useMutation({
    mutationFn: () =>
      api.post(`/documents/${document.id}/quizzes/generate`, { questionCount }),
    onSuccess: () => {
      setError('');
      setDismissedJobId(null);
      queryClient.invalidateQueries({ queryKey: ['document-jobs', document.id] });
      queryClient.invalidateQueries({ queryKey: ['active-jobs'] });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Quiz generation failed'),
  });

  const del = useMutation({
    mutationFn: (id) => api.delete(`/quizzes/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['document-quizzes', document.id] });
      setDeleteTarget(null);
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : 'Delete failed');
      setDeleteTarget(null);
    },
  });

  const quizzes = quizzesQuery.data?.quizzes ?? [];

  // "Review quiz" links open one attempt directly: ?tab=quiz&quiz=<id>&attempt=<id>
  const linkedQuizId = searchParams.get('quiz');
  const linkedQuiz = linkedQuizId ? quizzes.find((q) => q.id === linkedQuizId) : null;
  const results = resultsTarget ?? (linkedQuiz && { quiz: linkedQuiz, view: 'mine', attemptId: searchParams.get('attempt') });
  const closeResults = () => {
    setResultsTarget(null);
    if (linkedQuizId) {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('quiz');
        next.delete('attempt');
        return next;
      }, { replace: true });
    }
  };

  // The list payload has no questions; the runner fetches the full quiz itself.
  const fullQuizQuery = useQuery({
    queryKey: ['quiz', runningQuizId],
    queryFn: () => api.get(`/quizzes/${runningQuizId}`),
    enabled: !!runningQuizId,
  });
  const runningQuiz = runningQuizId ? fullQuizQuery.data?.quiz : null;

  const progress = activeJob?.progress ?? {};
  const percent = progress.percent ?? (activeJob?.status === 'QUEUED' ? 5 : 30);
  const stage = progress.stage || (activeJob?.status === 'QUEUED' ? 'Queued for processing…' : 'Generating quiz questions…');

  const jobFailed = recentJob?.status === 'FAILED' && !activeJob && dismissedJobId !== recentJob.id;
  const finished = recentJob?.status === 'COMPLETED' && !activeJob && dismissedJobId !== recentJob.id ? recentJob.result : null;

  return (
    <div className="space-y-4">
      {finished && (
        <ShortfallNotice made={finished.questionCount} requested={finished.requested} noun="question" onDismiss={() => setDismissedJobId(recentJob.id)} />
      )}
      {error && (
        <div role="alert" className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
          <Button variant="ghost" size="sm" className="ml-2" onClick={() => setError('')}>Dismiss</Button>
        </div>
      )}

      {jobFailed && (
        <div role="alert" className="flex items-center justify-between rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <span>{recentJob.error || 'Quiz generation failed — please try again.'}</span>
          <Button variant="ghost" size="sm" onClick={() => setDismissedJobId(recentJob.id)}>Dismiss</Button>
        </div>
      )}

      {!runningQuiz && activeJob && (
        <ActiveQuizJobCard
          job={activeJob}
          onCancel={() => cancelJob(activeJob.id)}
          cancelling={isCancelling}
          onComplete={() => {
            queryClient.invalidateQueries({ queryKey: ['document-quizzes', document.id] });
            queryClient.invalidateQueries({ queryKey: ['document-jobs', document.id] });
            queryClient.invalidateQueries({ queryKey: ['active-jobs'] });
          }}
        />
      )}

      {!runningQuiz && !activeJob && (
        <Card className="p-5" data-tour="quiz-generate">
          <div className="flex flex-wrap items-center gap-3">
            <div className="grid size-10 place-items-center rounded-lg bg-indigo-50 text-indigo-600">
              <Sparkles aria-hidden className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-slate-900">Generate a quiz with AI</h3>
              <p className="text-sm text-slate-500">Multiple choice and short-answer questions from this document, graded automatically.</p>
            </div>
            <div className="flex items-center gap-2">
              <CountPicker value={count} onChange={setCount} limits={QUIZ_COUNT} label="Number of questions" />
              <Button onClick={() => generate.mutate()} loading={generate.isPending} disabled={questionCount === null}>
                {!generate.isPending && <Sparkles aria-hidden className="size-4" />}
                {generate.isPending ? 'Starting…' : 'Generate quiz'}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {runningQuizId && fullQuizQuery.status === 'pending' && (
        <Card className="p-10 text-center"><Loader2 aria-hidden className="mx-auto size-6 animate-spin text-indigo-500" /></Card>
      )}
      {runningQuizId && fullQuizQuery.status === 'error' && (
        <ErrorState error={fullQuizQuery.error} onRetry={fullQuizQuery.refetch} title="Could not load quiz" />
      )}
      {runningQuiz && <QuizRunner quiz={runningQuiz} onExit={() => setRunningQuizId(null)} onShare={(q) => setShareTarget(q)} />}

      {!runningQuiz && quizzesQuery.status === 'pending' && (
        <Card className="p-10 text-center"><Loader2 aria-hidden className="mx-auto size-6 animate-spin text-indigo-500" /></Card>
      )}
      {!runningQuiz && quizzesQuery.status === 'error' && (
        <ErrorState error={quizzesQuery.error} onRetry={quizzesQuery.refetch} title="Could not load quizzes" />
      )}

      {!runningQuiz && quizzesQuery.status === 'success' && quizzes.length === 0 && (
        <Card className="p-8 text-center text-sm text-slate-400" data-tour="quiz-list">No quizzes for this document yet — generate one above.</Card>
      )}

      {!runningQuiz && quizzesQuery.status === 'success' && quizzes.length > 0 && (
        <ul className="space-y-3" data-tour="quiz-list">
          {quizzes.map((quiz) => (
            <li key={quiz.id}>
              <Card className="flex flex-wrap items-center gap-3 p-5">
                <ListChecks aria-hidden className="size-5 text-indigo-500" />
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-sm font-semibold text-slate-900">{quiz.title}</h3>
                  <p className="text-xs text-slate-400">
                    {quiz._count.questions} questions · {quiz._count.attempts} attempt{quiz._count.attempts === 1 ? '' : 's'}
                  </p>
                </div>
                {quiz.lastScore != null && (
                  <Badge tone={quiz.lastScore >= 80 ? 'green' : quiz.lastScore >= 50 ? 'amber' : 'red'}>
                    <History aria-hidden className="size-3" /> last: {Math.round(quiz.lastScore)}%
                  </Badge>
                )}
                <Button size="sm" onClick={() => setRunningQuizId(quiz.id)}>Take quiz</Button>
                <Button size="sm" variant="secondary" onClick={() => setShareTarget(quiz)}>
                  <Share2 aria-hidden className="size-3.5" /> Share
                </Button>
                <Button size="sm" variant="ghost" className="text-slate-600 hover:text-slate-900" onClick={() => setResultsTarget({ quiz, view: 'mine' })} title="View your attempts and shared results">
                  <Users aria-hidden className="size-3.5" /> Results
                </Button>
                <Button size="sm" variant="ghost" className="text-rose-600 hover:bg-rose-50" onClick={() => setDeleteTarget(quiz)} aria-label={`Delete ${quiz.title}`}>
                  <Trash2 aria-hidden className="size-4" />
                </Button>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title="Delete quiz?"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button variant="danger" size="sm" loading={del.isPending} onClick={() => del.mutate(deleteTarget.id)}>
              Delete quiz and attempts
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">“{deleteTarget?.title}” and all its saved attempts will be permanently removed.</p>
      </Modal>

      <ShareQuizModal
        quiz={shareTarget}
        open={!!shareTarget}
        onClose={() => setShareTarget(null)}
        onViewAttempts={(q) => {
          setShareTarget(null);
          setResultsTarget({ quiz: q, view: 'shared' });
        }}
      />

      {results && (
        <QuizResultsModal
          key={`${results.quiz.id}-${results.view}-${results.attemptId ?? ''}`}
          open
          quiz={results.quiz}
          initialView={results.view}
          initialAttemptId={results.attemptId}
          onClose={closeResults}
        />
      )}
    </div>
  );
}
//
