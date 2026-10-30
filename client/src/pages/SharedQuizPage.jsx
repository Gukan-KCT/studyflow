import { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  ListChecks,
  CheckCircle2,
  XCircle,
  ChevronLeft,
  ChevronRight,
  Send,
  RotateCcw,
  Sparkles,
  AlertCircle,
  HelpCircle,
  User,
  GraduationCap,
} from 'lucide-react';
import clsx from 'clsx';
import { api, ApiError } from '../api.js';
import { Button, Card, Input, ProgressBar, Spinner } from '../components/ui.jsx';

export default function SharedQuizPage() {
  const { token } = useParams();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [quizData, setQuizData] = useState(null);

  // Attempt state
  const [attempt, setAttempt] = useState(null);
  const [participantName, setParticipantName] = useState('');
  const [starting, setStarting] = useState(false);

  // Active quiz-taking state
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState({});
  const [reviewOpen, setReviewOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  // Storage key to survive refresh
  const storageKey = `studyflow_shared_quiz_${token}`;

  useEffect(() => {
    let active = true;

    async function loadQuiz() {
      try {
        setLoading(true);
        setError(null);

        // 1. Fetch public quiz details
        const data = await api.get(`/shared/quiz/${token}`);
        if (!active) return;
        setQuizData(data.quiz);

        // 2. Check if there was a previous attempt in localStorage
        const savedAttemptId = localStorage.getItem(storageKey);
        if (savedAttemptId) {
          try {
            const attemptRes = await api.get(`/shared/quiz/${token}/attempts/${savedAttemptId}`);
            if (active && attemptRes.attempt) {
              setAttempt(attemptRes.attempt);
              if (attemptRes.attempt.status === 'IN_PROGRESS' && Array.isArray(attemptRes.attempt.answers)) {
                // Restore draft answers if available
                const initialAnswers = {};
                for (const a of attemptRes.attempt.answers) {
                  if (a.questionId) initialAnswers[a.questionId] = a.given;
                }
                setAnswers(initialAnswers);
              }
            }
          } catch {
            // If the saved attempt expired or was invalid, simply ignore and let them start anew
            localStorage.removeItem(storageKey);
          }
        }
      } catch (err) {
        if (!active) return;
        setError(err instanceof ApiError ? err.message : 'Unable to load this quiz.');
      } finally {
        if (active) setLoading(false);
      }
    }

    loadQuiz();
    return () => {
      active = false;
    };
  }, [token, storageKey]);

  // Handle starting a new attempt
  async function handleStart() {
    try {
      setStarting(true);
      setSubmitError('');
      const res = await api.post(`/shared/quiz/${token}/start`, {
        participantName: participantName.trim() || null,
      });
      setAttempt(res.attempt);
      localStorage.setItem(storageKey, res.attempt.id);
      setCurrentIndex(0);
      setAnswers({});
    } catch (err) {
      // Retries disabled: surface the message and fall back to the visitor's
      // existing attempt (same browser) so they can view their results.
      if (err instanceof ApiError && err.status === 409 && localStorage.getItem(storageKey)) {
        try {
          const res = await api.get(`/shared/quiz/${token}/attempts/${localStorage.getItem(storageKey)}`);
          setAttempt(res.attempt);
        } catch {
          setSubmitError(err.message);
        }
      } else {
        setSubmitError(err instanceof ApiError ? err.message : 'Could not start quiz');
      }
    } finally {
      setStarting(false);
    }
  }

  // Answer handler
  function handleSelectOption(questionId, optionIndex) {
    setAnswers((prev) => ({
      ...prev,
      [questionId]: optionIndex,
    }));
  }

  function handleShortAnswerChange(questionId, text) {
    setAnswers((prev) => ({
      ...prev,
      [questionId]: text,
    }));
  }

  // Submit attempt for grading
  async function handleSubmit() {
    if (!attempt?.id) return;
    try {
      setSubmitting(true);
      setSubmitError('');

      const answersPayload = (quizData?.questions ?? []).map((q) => ({
        questionId: q.id,
        given: answers[q.id] ?? null,
      }));

      const res = await api.post(
        `/shared/quiz/${token}/attempts/${attempt.id}/submit`,
        { answers: answersPayload },
        { timeoutMs: 180_000 }
      );

      setAttempt(res.attempt);
      setReviewOpen(false);
      // Partial grading: answers saved, some grades pending due to a provider
      // hiccup. The participant can resubmit to finish grading — the server
      // reuses already-graded answers.
      if (res.gradingIncomplete) {
        setSubmitError(
          res.message ||
            'Your answers are saved, but grading could not finish (the AI grader is temporarily unavailable). Submit again in a moment to finish grading — already-graded answers will not be re-graded.'
        );
      }
    } catch (err) {
      // Server keeps the submitted answers on the attempt — a retry submit
      // (even with an empty body) resumes grading from what was persisted.
      setSubmitError(err instanceof ApiError ? err.message : 'Submission failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  // Retake / fresh start
  function handleRetake() {
    localStorage.removeItem(storageKey);
    setAttempt(null);
    setAnswers({});
    setCurrentIndex(0);
    setReviewOpen(false);
  }

  /* ── 1. Loading screen ── */
  if (loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-4">
        <div className="text-center">
          <Spinner label="Loading shared quiz…" />
        </div>
      </div>
    );
  }

  /* ── 2. Error / Inactive / Revoked link screen ── */
  if (error || !quizData) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-4">
        <Card className="max-w-md w-full p-8 text-center shadow-lg border-slate-200">
          <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-rose-50 text-rose-500">
            <AlertCircle aria-hidden className="size-8" />
          </div>
          <h2 className="mt-4 text-xl font-bold text-slate-900">Quiz Link Unavailable</h2>
          <p className="mt-2 text-sm text-slate-600">
            {error || 'This shared quiz link is inactive, has been revoked by the owner, or has expired.'}
          </p>
          <div className="mt-6 rounded-lg bg-slate-50 p-3 text-xs text-slate-500">
            If you were given this link by a classmate or teacher, ask them to provide an active link from their StudyFlow account.
          </div>
          <div className="mt-6">
            <Link to="/login">
              <Button variant="secondary" className="w-full">
                Go to StudyFlow
              </Button>
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  const questions = quizData.questions || [];
  const currentQ = questions[currentIndex];
  const isLast = currentIndex === questions.length - 1;
  const answeredCount = Object.keys(answers).filter(
    (k) => answers[k] !== undefined && answers[k] !== null && answers[k] !== ''
  ).length;

  /* ── 3. Completed attempt results screen ── */
  if (attempt && attempt.status === 'COMPLETED') {
    const pct = attempt.score ?? 0;
    const gradedAnswers = attempt.answers || [];

    return (
      <div className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-3xl space-y-6">
          {/* Top branding */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="grid size-9 place-items-center rounded-xl bg-indigo-600 text-white shadow-xs">
                <GraduationCap className="size-5" />
              </div>
              <span className="font-semibold text-slate-900 tracking-tight">StudyFlow</span>
              <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
                Shared Quiz
              </span>
            </div>
            {attempt.participantName && (
              <span className="text-xs font-medium text-slate-500">
                Taken by <strong className="text-slate-800">{attempt.participantName}</strong>
              </span>
            )}
          </div>

          {/* Results Hero Card */}
          <Card className="p-6 sm:p-8 shadow-sm border-slate-200">
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-6">
              <div
                className={clsx(
                  'grid size-24 shrink-0 place-items-center rounded-full text-2xl font-bold tracking-tight shadow-inner',
                  pct >= 80
                    ? 'bg-emerald-100 text-emerald-700 ring-4 ring-emerald-50'
                    : pct >= 50
                    ? 'bg-amber-100 text-amber-700 ring-4 ring-amber-50'
                    : 'bg-rose-100 text-rose-700 ring-4 ring-rose-50'
                )}
              >
                {Math.round(pct)}%
              </div>
              <div className="min-w-0 flex-1 text-center sm:text-left">
                <h1 className="text-xl font-bold text-slate-900">{quizData.title}</h1>
                <p className="mt-1 text-sm text-slate-600">
                  {pct >= 80 ? 'Outstanding score! You mastered this material.' : pct >= 50 ? 'Good effort! Review the questions below to solidify your understanding.' : 'Needs more practice. Study the concepts and try again.'}
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-center sm:justify-start gap-4 text-xs font-medium text-slate-500">
                  <span>Score: {attempt.correctCount} / {attempt.totalQuestions} questions correct</span>
                  {attempt.finishedAt && (
                    <span>Completed on {new Date(attempt.finishedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  )}
                </div>
              </div>
              <Button variant="secondary" size="sm" onClick={handleRetake} className="shrink-0">
                <RotateCcw className="size-4" /> Retake quiz
              </Button>
            </div>
          </Card>

          {/* Question Breakdown */}
          <div className="space-y-4">
            <h2 className="text-base font-semibold text-slate-900">Review Answers & Explanations</h2>
            {gradedAnswers.map((a, i) => {
              const originalQ = questions.find((q) => q.id === a.questionId);
              return (
                <Card
                  key={a.questionId || i}
                  className={clsx(
                    'p-5 transition-colors border',
                    a.correct ? 'border-emerald-200 bg-white' : 'border-rose-200 bg-white'
                  )}
                >
                  <div className="flex items-start gap-3">
                    {a.correct ? (
                      <CheckCircle2 className="size-5 shrink-0 text-emerald-600 mt-0.5" />
                    ) : (
                      <XCircle className="size-5 shrink-0 text-rose-500 mt-0.5" />
                    )}
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                          Question {i + 1} · {a.type === 'MCQ' ? 'Multiple Choice' : 'Short Answer'}
                        </span>
                        <span
                          className={clsx(
                            'rounded-full px-2 py-0.5 text-xs font-medium',
                            a.correct ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                          )}
                        >
                          {a.correct ? '+1 Point' : '0 Points'}
                        </span>
                      </div>
                      <p className="text-sm font-semibold text-slate-900 leading-snug">{a.prompt}</p>

                      {/* Your Answer */}
                      <div className="rounded-lg bg-slate-50 p-3 text-sm">
                        <div className="text-xs font-medium text-slate-500">Your answer:</div>
                        <div className={clsx('mt-0.5 font-medium', a.correct ? 'text-emerald-800' : 'text-rose-700')}>
                          {a.type === 'MCQ' && originalQ?.options
                            ? originalQ.options[Number(a.given)] ?? (a.given != null ? `Option ${Number(a.given) + 1}` : '(No answer given)')
                            : a.given || '(No answer given)'}
                        </div>
                      </div>

                      {/* Correct Answer if incorrect */}
                      {!a.correct && (
                        <div className="rounded-lg bg-emerald-50/70 p-3 text-sm border border-emerald-100">
                          <div className="text-xs font-medium text-emerald-700">Correct answer:</div>
                          <div className="mt-0.5 text-emerald-900 font-medium">
                            {a.type === 'MCQ' && originalQ?.options && a.correctIndex != null
                              ? originalQ.options[a.correctIndex]
                              : a.referenceAnswer || 'Refer to explanation'}
                          </div>
                        </div>
                      )}

                      {/* Feedback or Explanation */}
                      {(a.explanation || a.feedback) && (
                        <div className="mt-2 text-xs text-slate-600 space-y-1">
                          {a.feedback && a.feedback !== a.explanation && (
                            <p>
                              <strong className="text-slate-700">Feedback: </strong>
                              {a.feedback}
                            </p>
                          )}
                          {a.explanation && (
                            <p>
                              <strong className="text-slate-700">Explanation: </strong>
                              {a.explanation}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>

          <div className="pt-4 text-center">
            <Button variant="secondary" onClick={handleRetake}>
              <RotateCcw className="size-4" /> Take this quiz again
            </Button>
          </div>
        </div>
      </div>
    );
  }

  /* ── 4. Welcome / Enter name to start screen ── */
  if (!attempt) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col justify-center px-4 py-12 sm:px-6 lg:px-8">
        <div className="mx-auto w-full max-w-md space-y-6">
          <div className="text-center space-y-2">
            <div className="mx-auto grid size-12 place-items-center rounded-2xl bg-indigo-600 text-white shadow-md">
              <GraduationCap className="size-6" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Take Shared Quiz</h1>
            <p className="text-sm text-slate-500">
              No account required. Your score and feedback will be shown immediately after submitting.
            </p>
          </div>

          <Card className="p-6 sm:p-7 shadow-sm border-slate-200 space-y-5">
            <div>
              <span className="text-xs font-semibold uppercase tracking-wider text-indigo-600">Quiz title</span>
              <h2 className="mt-1 text-lg font-bold text-slate-900 leading-snug">{quizData.title}</h2>
              <div className="mt-2 flex items-center gap-2 text-xs text-slate-500">
                <ListChecks className="size-4 text-slate-400" />
                <span>{questions.length} questions · Multiple choice & short answer</span>
              </div>
            </div>

            <div className="space-y-2">
              <label htmlFor="participant-name" className="block text-sm font-medium text-slate-700">
                Your display name <span className="text-xs text-slate-400 font-normal">(optional)</span>
              </label>
              <div className="relative">
                <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-slate-400">
                  <User className="size-4" />
                </div>
                <Input
                  id="participant-name"
                  type="text"
                  placeholder="e.g. Alex Smith"
                  value={participantName}
                  onChange={(e) => setParticipantName(e.target.value)}
                  className="pl-9"
                  maxLength={100}
                />
              </div>
              <p className="text-xs text-slate-400">
                Visible to the quiz creator so they know who took the quiz.
              </p>
            </div>

            {submitError && (
              <div role="alert" className="rounded-lg bg-rose-50 p-3 text-xs text-rose-700">
                {submitError}
              </div>
            )}

            <Button onClick={handleStart} loading={starting} className="w-full h-11 text-base">
              Start Quiz
            </Button>
          </Card>
        </div>
      </div>
    );
  }

  /* ── 5. Active Quiz-Taking Interface ── */
  const progressPct = ((currentIndex + 1) / questions.length) * 100;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Sticky Quiz Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 backdrop-blur-md px-4 py-3 sm:px-6">
        <div className="mx-auto max-w-3xl flex items-center justify-between gap-4">
          <div className="min-w-0 flex items-center gap-3">
            <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-indigo-600 text-white font-semibold text-xs">
              SF
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold text-slate-900">{quizData.title}</h2>
              <p className="text-xs text-slate-500">
                Question {currentIndex + 1} of {questions.length} · {answeredCount} answered
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setReviewOpen(true)}
              className="text-xs"
            >
              Review ({answeredCount}/{questions.length})
            </Button>
          </div>
        </div>
        <div className="mx-auto max-w-3xl mt-2.5">
          <ProgressBar value={progressPct} max={100} tone="indigo" />
        </div>
      </header>

      {/* Main Question Body */}
      <main className="flex-1 px-4 py-6 sm:px-6">
        <div className="mx-auto max-w-3xl space-y-6">
          {submitError && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700 flex items-start gap-2">
              <AlertCircle className="size-5 shrink-0 mt-0.5" />
              <div className="flex-1">{submitError}</div>
              <button onClick={() => setSubmitError('')} className="text-xs font-semibold text-rose-800 underline">
                Dismiss
              </button>
            </div>
          )}

          {currentQ && (
            <Card className="p-6 sm:p-8 shadow-sm border-slate-200">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-4 mb-5">
                <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">
                  Question {currentIndex + 1} of {questions.length}
                </span>
                <span className="text-xs font-medium text-slate-400">
                  {currentQ.type === 'MCQ' ? 'Select 1 option' : 'Short written answer'}
                </span>
              </div>

              <h3 className="text-lg font-semibold text-slate-900 leading-relaxed mb-6">
                {currentQ.prompt}
              </h3>

              {/* MCQ Options */}
              {currentQ.type === 'MCQ' && currentQ.options && (
                <div className="space-y-2.5" role="radiogroup" aria-label={currentQ.prompt}>
                  {currentQ.options.map((opt, optIdx) => {
                    const isSelected = answers[currentQ.id] === optIdx;
                    return (
                      <button
                        key={optIdx}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => handleSelectOption(currentQ.id, optIdx)}
                        className={clsx(
                          'w-full flex items-center gap-3.5 rounded-xl border p-4 text-left transition-all',
                          isSelected
                            ? 'border-indigo-600 bg-indigo-50/60 ring-2 ring-indigo-500/20 text-indigo-950 font-medium shadow-xs'
                            : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/50 text-slate-700'
                        )}
                      >
                        <div
                          className={clsx(
                            'grid size-6 shrink-0 place-items-center rounded-full border text-xs font-semibold transition-colors',
                            isSelected
                              ? 'border-indigo-600 bg-indigo-600 text-white'
                              : 'border-slate-300 bg-white text-slate-500'
                          )}
                        >
                          {String.fromCharCode(65 + optIdx)}
                        </div>
                        <span className="text-sm leading-relaxed">{opt}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* SHORT_ANSWER input */}
              {currentQ.type !== 'MCQ' && (
                <div className="space-y-2">
                  <label htmlFor={`answer-${currentQ.id}`} className="block text-xs font-medium text-slate-500">
                    Type your answer in your own words:
                  </label>
                  <textarea
                    id={`answer-${currentQ.id}`}
                    rows={4}
                    value={answers[currentQ.id] || ''}
                    onChange={(e) => handleShortAnswerChange(currentQ.id, e.target.value)}
                    placeholder="Provide a clear, concise answer based on what you have studied…"
                    className="w-full rounded-xl border border-slate-300 bg-white p-3.5 text-sm text-slate-900 placeholder:text-slate-400 shadow-xs focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <div className="flex justify-between text-xs text-slate-400">
                    <span>Graded for conceptual understanding by StudyFlow</span>
                    <span>{(answers[currentQ.id] || '').length} characters</span>
                  </div>
                </div>
              )}
            </Card>
          )}

          {/* Navigation & Submission Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <Button
              variant="secondary"
              onClick={() => setCurrentIndex((prev) => Math.max(0, prev - 1))}
              disabled={currentIndex === 0}
            >
              <ChevronLeft className="size-4" /> Previous
            </Button>

            {/* Jump Pills for questions */}
            <div className="hidden sm:flex items-center gap-1.5 overflow-x-auto py-1">
              {questions.map((q, idx) => {
                const isAnswered = answers[q.id] !== undefined && answers[q.id] !== null && answers[q.id] !== '';
                const isCurrent = idx === currentIndex;
                return (
                  <button
                    key={q.id}
                    onClick={() => setCurrentIndex(idx)}
                    title={`Question ${idx + 1} (${isAnswered ? 'Answered' : 'Unanswered'})`}
                    className={clsx(
                      'size-8 rounded-lg text-xs font-semibold transition-all',
                      isCurrent
                        ? 'bg-indigo-600 text-white ring-2 ring-indigo-600/30'
                        : isAnswered
                        ? 'bg-indigo-100 text-indigo-700 hover:bg-indigo-200'
                        : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                    )}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              {!isLast ? (
                <Button onClick={() => setCurrentIndex((prev) => Math.min(questions.length - 1, prev + 1))}>
                  Next <ChevronRight className="size-4" />
                </Button>
              ) : (
                <Button onClick={() => setReviewOpen(true)} className="bg-emerald-600 hover:bg-emerald-500">
                  <Send className="size-4" /> Submit Quiz
                </Button>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* Review & Submit Modal */}
      {reviewOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm" onClick={() => setReviewOpen(false)} />
          <Card className="relative z-10 max-w-lg w-full p-6 shadow-2xl border-slate-200 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-bold text-slate-900">Review Before Submitting</h3>
              <button
                onClick={() => setReviewOpen(false)}
                className="text-slate-400 hover:text-slate-600 rounded-md p-1"
              >
                ✕
              </button>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-600">Total questions:</span>
                <span className="font-semibold text-slate-900">{questions.length}</span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-600">Answered questions:</span>
                <span className="font-semibold text-emerald-600">{answeredCount}</span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-600">Unanswered questions:</span>
                <span className={clsx('font-semibold', questions.length - answeredCount > 0 ? 'text-amber-600' : 'text-slate-500')}>
                  {questions.length - answeredCount}
                </span>
              </div>
            </div>

            {questions.length - answeredCount > 0 && (
              <div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800 border border-amber-200">
                You have {questions.length - answeredCount} unanswered question(s). Unanswered questions will receive 0 points.
              </div>
            )}

            {/* Quick jump grid */}
            <div className="space-y-1.5">
              <span className="text-xs font-semibold text-slate-500">Jump to question:</span>
              <div className="grid grid-cols-5 sm:grid-cols-6 gap-2">
                {questions.map((q, idx) => {
                  const hasAnswer = answers[q.id] !== undefined && answers[q.id] !== null && answers[q.id] !== '';
                  return (
                    <button
                      key={q.id}
                      onClick={() => {
                        setCurrentIndex(idx);
                        setReviewOpen(false);
                      }}
                      className={clsx(
                        'flex flex-col items-center justify-center p-2 rounded-lg border text-xs font-medium transition-all',
                        hasAnswer
                          ? 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                          : 'border-slate-200 bg-slate-50 text-slate-400 hover:bg-slate-100'
                      )}
                    >
                      <span>Q{idx + 1}</span>
                      <span className="text-[10px] font-normal">{hasAnswer ? 'Done' : 'Empty'}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <Button variant="secondary" onClick={() => setReviewOpen(false)} disabled={submitting}>
                Keep editing
              </Button>
              <Button
                onClick={handleSubmit}
                loading={submitting}
                className="bg-emerald-600 hover:bg-emerald-500"
              >
                {submitting ? 'Grading answers…' : 'Confirm & Submit'}
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
