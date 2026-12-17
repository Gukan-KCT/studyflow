import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, CircleX, Clock } from 'lucide-react';
import clsx from 'clsx';
import { api, ApiError } from '../api.js';
import { Button } from './ui.jsx';
import { tellSprig } from './sprig/store.js';

/**
 * Submit an attempt and wait for grading. The server keeps grading after a
 * browser timeout, and submitting again joins that work or returns the saved
 * result, so slow (local) models still end in a result.
 */
export async function submitAttempt(attemptId, answers = {}) {
  for (let round = 1; ; round++) {
    try {
      const result = await api.post(`/attempts/${attemptId}/submit`, { answers }, { timeoutMs: 180_000 });
      if (result?.attempt?.status === 'COMPLETED') tellSprig('quiz');
      return result;
    } catch (err) {
      if (err?.status !== 408 || round >= 5) throw err;
    }
  }
}

/** Refresh everything that shows attempt counts or scores. */
export function useRefreshAttempts() {
  const queryClient = useQueryClient();
  return () => {
    for (const key of ['document-quizzes', 'quiz-attempts', 'quiz-attempt', 'progress']) {
      queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
}

function givenText(answer, question) {
  if (answer.given == null || answer.given === '') return '(blank)';
  if (answer.type !== 'MCQ') return answer.given;
  return question?.options?.[Number(answer.given)] ?? answer.given;
}

/** Score and per-question feedback for one of the owner's attempts, complete or partly graded. */
export default function QuizAttemptResult({ attempt, questions = [], message, onUpdated, actions }) {
  const refresh = useRefreshAttempts();
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState('');
  const answers = attempt.answers ?? [];
  const waiting = answers.filter((a) => a.gradePending).length;
  const incomplete = attempt.status !== 'COMPLETED';
  const pct = attempt.score ?? 0;

  async function finishGrading() {
    setFinishing(true);
    setError('');
    try {
      const data = await submitAttempt(attempt.id);
      onUpdated?.(data);
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Grading failed — please try again');
    } finally {
      setFinishing(false);
    }
  }

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-4">
        <div
          className={clsx(
            'grid size-16 place-items-center rounded-full text-lg font-bold',
            incomplete || (pct >= 50 && pct < 80)
              ? 'bg-amber-100 text-amber-700'
              : pct >= 80 ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'
          )}
        >
          {incomplete ? <Clock aria-hidden className="size-6" /> : `${Math.round(pct)}%`}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-slate-900">
            {incomplete ? 'Grading not finished' : pct >= 80 ? 'Great work!' : pct >= 50 ? 'Solid attempt' : 'Keep practicing'}
          </h3>
          <p className="text-sm text-slate-500">
            {incomplete
              ? waiting > 0
                ? `${waiting} of ${attempt.totalQuestions} answers still need grading · your answers are saved.`
                : 'Your answers are saved.'
              : `${attempt.correctCount} of ${attempt.totalQuestions} questions correct · score saved to your history.`}
          </p>
        </div>
        {actions}
      </div>

      {incomplete && (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <span className="min-w-0 flex-1">{message || 'The AI could not grade all of your answers yet.'}</span>
          <Button size="sm" onClick={finishGrading} loading={finishing}>
            {finishing ? 'Grading…' : 'Finish grading'}
          </Button>
        </div>
      )}
      {error && <div role="alert" className="mb-4 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}

      <ul className="space-y-3">
        {answers.map((a, i) => {
          const question = questions.find((q) => q.id === a.questionId);
          const isPartial = !a.gradePending && !a.correct && typeof a.points === 'number' && a.points > 0;
          return (
            <li key={a.questionId} className="rounded-lg border border-slate-100 p-4">
              <div className="flex items-start gap-2">
                {a.gradePending ? (
                  <Clock aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-500" />
                ) : a.correct ? (
                  <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-emerald-500" />
                ) : isPartial ? (
                  <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-500" />
                ) : (
                  <CircleX aria-hidden className="mt-0.5 size-4 shrink-0 text-rose-400" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-900">{i + 1}. {a.prompt}</p>
                  <p className="mt-1 text-sm text-slate-600">
                    Your answer:{' '}
                    <span className={a.gradePending ? 'text-slate-800' : a.correct ? 'text-emerald-700' : isPartial ? 'text-amber-700' : 'text-rose-600'}>
                      {givenText(a, question)}
                    </span>
                    {isPartial && <span className="ml-2 text-xs font-medium text-amber-600">(+{a.points} pt)</span>}
                  </p>
                  {!a.correct && a.correctIndex != null && (
                    <p className="mt-0.5 text-sm text-slate-500">
                      Correct: {question?.options?.[a.correctIndex] ?? a.correctIndex}
                    </p>
                  )}
                  {a.referenceAnswer && !a.correct && (
                    <p className="mt-0.5 text-sm text-slate-500">Model answer: {a.referenceAnswer}</p>
                  )}
                  <p className="mt-1 text-xs text-slate-400">{a.feedback}</p>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
//
