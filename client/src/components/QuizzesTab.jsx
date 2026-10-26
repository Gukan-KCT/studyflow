import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ListChecks, Sparkles, Loader2, Trash2, RotateCcw, ChevronLeft, CircleCheck, CircleX, History,
} from 'lucide-react';
import { api, ApiError } from '../api.js';
import { useDocumentJobs } from '../lib/useJobs.js';
import { Button, Card, Select, Badge, ProgressBar, Modal, ErrorState, EmptyState, Spinner } from './ui.jsx';
import clsx from 'clsx';

/* ── Quiz runner ─────────────────────────────────────────────────────────── */

function QuizRunner({ quiz, onExit }) {
  const [attemptId, setAttemptId] = useState(null);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState({});
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  const start = useMutation({
    mutationFn: () => api.post(`/quizzes/${quiz.id}/attempts`),
    onSuccess: (data) => setAttemptId(data.attempt.id),
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not start the quiz'),
  });

  const submit = useMutation({
    mutationFn: () => api.post(`/attempts/${attemptId}/submit`, { answers }, { timeoutMs: 180_000 }),
    onSuccess: (data) => setResult(data.attempt),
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
          <Button onClick={() => start.mutate()} loading={start.isPending}>Start quiz</Button>
        </div>
      </Card>
    );
  }

  if (result) {
    const pct = result.score ?? 0;
    return (
      <Card className="p-6">
        <div className="mb-5 flex flex-wrap items-center gap-4">
          <div
            className={clsx(
              'grid size-16 place-items-center rounded-full text-lg font-bold',
              pct >= 80 ? 'bg-emerald-100 text-emerald-700' : pct >= 50 ? 'bg-amber-100 text-amber-700' : 'bg-rose-100 text-rose-700'
            )}
          >
            {Math.round(pct)}%
          </div>
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              {pct >= 80 ? 'Great work!' : pct >= 50 ? 'Solid attempt' : 'Keep practicing'}
            </h3>
            <p className="text-sm text-slate-500">
              {result.correctCount} of {result.totalQuestions} questions correct · score saved to your history.
            </p>
          </div>
          <span className="flex-1" />
          <Button variant="secondary" onClick={onExit}><RotateCcw aria-hidden className="size-4" /> Back to quizzes</Button>
        </div>

        <ul className="space-y-3">
          {result.answers.map((a, i) => (
            <li key={a.questionId} className="rounded-lg border border-slate-100 p-4">
              <div className="flex items-start gap-2">
                {a.correct ? (
                  <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-emerald-500" />
                ) : (
                  <CircleX aria-hidden className="mt-0.5 size-4 shrink-0 text-rose-400" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-900">{i + 1}. {a.prompt}</p>
                  <p className="mt-1 text-sm text-slate-600">
                    Your answer:{' '}
                    <span className={a.correct ? 'text-emerald-700' : 'text-rose-600'}>
                      {a.type === 'MCQ' && quiz.questions
                        ? (quiz.questions.find((x) => x.id === a.questionId)?.options?.[Number(a.given)] ?? a.given ?? '(blank)')
                        : a.given || '(blank)'}
                    </span>
                  </p>
                  {!a.correct && a.correctIndex != null && quiz.questions && (
                    <p className="mt-0.5 text-sm text-slate-500">
                      Correct: {quiz.questions.find((x) => x.id === a.questionId)?.options?.[a.correctIndex] ?? a.correctIndex}
                    </p>
                  )}
                  {a.referenceAnswer && !a.correct && (
                    <p className="mt-0.5 text-sm text-slate-500">Model answer: {a.referenceAnswer}</p>
                  )}
                  <p className="mt-1 text-xs text-slate-400">{a.feedback}</p>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </Card>
    );
  }

  const q = quiz.questions[index];
  const isLast = index === quiz.questions.length - 1;
  return (
    <Card className="p-6">
      <div className="mb-3 flex items-center justify-between text-xs text-slate-500">
        <span>Question {index + 1} of {quiz.questions.length}</span>
        <Badge tone={q.type === 'MCQ' ? 'indigo' : 'violet'}>{q.type === 'MCQ' ? 'Multiple choice' : 'Short answer'}</Badge>
      </div>
      <ProgressBar value={index} max={quiz.questions.length} className="mb-5" />
      <p className="mb-4 text-base font-medium leading-relaxed text-slate-900">{q.prompt}</p>

      {q.type === 'MCQ' ? (
        <div className="space-y-2" role="radiogroup" aria-label="Answer options">
          {q.options.map((opt, i) => (
            <button
              key={i}
              onClick={() => setAnswers((a) => ({ ...a, [q.id]: String(i) }))}
              aria-pressed={answers[q.id] === String(i)}
              className={clsx(
                'flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors',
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
          onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
          className="min-h-28 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          placeholder="Type your answer…"
          maxLength={2000}
        />
      )}

      {error && <div role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}

      <div className="mt-5 flex justify-between">
        <Button variant="ghost" disabled={index === 0} onClick={() => setIndex((i) => i - 1)}>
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

/* ── Tab ─────────────────────────────────────────────────────────────────── */

export default function QuizzesTab({ document }) {
  const queryClient = useQueryClient();
  const [count, setCount] = useState('8');
  const [runningQuizId, setRunningQuizId] = useState(null);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);

  const { getActiveJob, cancelJob, isCancelling } = useDocumentJobs(document.id);
  const activeJob = getActiveJob('QUIZ');

  const quizzesQuery = useQuery({
    queryKey: ['document-quizzes', document.id],
    queryFn: () => api.get(`/quizzes?documentId=${document.id}`),
  });

  useEffect(() => {
    queryClient.invalidateQueries({ queryKey: ['document-quizzes', document.id] });
  }, [activeJob?.status]);

  const generate = useMutation({
    mutationFn: () =>
      api.post(`/documents/${document.id}/quizzes/generate`, { questionCount: Number(count) }),
    onSuccess: () => {
      setError('');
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

  return (
    <div className="space-y-4">
      {error && (
        <div role="alert" className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
          <Button variant="ghost" size="sm" className="ml-2" onClick={() => setError('')}>Dismiss</Button>
        </div>
      )}

      {!runningQuiz && activeJob && (
        <Card className="border-indigo-200 bg-indigo-50/40 p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="grid size-10 place-items-center rounded-lg bg-indigo-100 text-indigo-600">
                <Loader2 aria-hidden className="size-5 animate-spin" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">Generating quiz with AI</h3>
                  <Badge tone="indigo">{activeJob.status === 'QUEUED' ? 'Queued' : 'Running'}</Badge>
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
                onClick={() => cancelJob(activeJob.id)}
                disabled={isCancelling}
              >
                Cancel
              </Button>
            </div>
          </div>
          <ProgressBar value={percent} max={100} className="mt-3.5" tone="indigo" />
          <p className="mt-2 text-xs text-slate-400">Continues in the background if you switch tabs or leave.</p>
        </Card>
      )}

      {!runningQuiz && !activeJob && (
        <Card className="p-5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="grid size-10 place-items-center rounded-lg bg-indigo-50 text-indigo-600">
              <Sparkles aria-hidden className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-slate-900">Generate a quiz with AI</h3>
              <p className="text-sm text-slate-500">Multiple choice and short-answer questions from this document, graded automatically.</p>
            </div>
            <div className="flex items-center gap-2">
              <Select value={count} onChange={(e) => setCount(e.target.value)} className="w-32" aria-label="Number of questions">
                <option value="5">5 questions</option>
                <option value="8">8 questions</option>
                <option value="12">12 questions</option>
              </Select>
              <Button onClick={() => generate.mutate()} loading={generate.isPending}>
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
      {runningQuiz && <QuizRunner quiz={runningQuiz} onExit={() => setRunningQuizId(null)} />}

      {!runningQuiz && quizzesQuery.status === 'pending' && (
        <Card className="p-10 text-center"><Loader2 aria-hidden className="mx-auto size-6 animate-spin text-indigo-500" /></Card>
      )}
      {!runningQuiz && quizzesQuery.status === 'error' && (
        <ErrorState error={quizzesQuery.error} onRetry={quizzesQuery.refetch} title="Could not load quizzes" />
      )}

      {!runningQuiz && quizzesQuery.status === 'success' && quizzes.length === 0 && (
        <Card className="p-8 text-center text-sm text-slate-400">No quizzes for this document yet — generate one above.</Card>
      )}

      {!runningQuiz && quizzesQuery.status === 'success' && quizzes.length > 0 && (
        <ul className="space-y-3">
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
    </div>
  );
}
