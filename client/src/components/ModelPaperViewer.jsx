import { useState, useEffect, useRef } from 'react';
import {
  ArrowLeft, Printer, Download, Eye, EyeOff, CheckCircle2, Clock,
  FileText, Award, BookOpen, AlertCircle, ChevronDown, ChevronRight,
  HelpCircle, Send, RotateCcw
} from 'lucide-react';
import { Button, Card, Badge } from './ui.jsx';
import MarkdownLite from './MarkdownLite.jsx';
import { api } from '../api.js';

export default function ModelPaperViewer({ paper, onBack, subjectName }) {
  const [showMarkingScheme, setShowMarkingScheme] = useState(false);
  const [isPracticeMode, setIsPracticeMode] = useState(false);
  const [practiceAnswers, setPracticeAnswers] = useState({});
  const [selectedChoices, setSelectedChoices] = useState({});
  const [timerSeconds, setTimerSeconds] = useState((paper.durationMinutes || 180) * 60);
  const [timerRunning, setTimerRunning] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [attemptResult, setAttemptResult] = useState(null);
  const [attemptError, setAttemptError] = useState(null);

  // Timer effect for practice mode
  useEffect(() => {
    let interval = null;
    if (isPracticeMode && timerRunning && timerSeconds > 0) {
      interval = setInterval(() => {
        setTimerSeconds((prev) => (prev > 0 ? prev - 1 : 0));
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [isPracticeMode, timerRunning, timerSeconds]);

  const formatTimer = (sec) => {
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${hrs > 0 ? `${hrs}:` : ''}${mins.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const handlePrint = () => {
    window.print();
  };

  const handleDownload = (format = 'markdown') => {
    window.open(`/api/model-papers/${paper.id}/export?format=${format}`, '_blank');
  };

  const handlePracticeSubmit = async () => {
    try {
      setIsSubmitting(true);
      setAttemptError(null);
      const timeSpentMinutes = Math.round(((paper.durationMinutes || 180) * 60 - timerSeconds) / 60);
      const payload = {
        answers: practiceAnswers,
        timeSpentMinutes: Math.max(1, timeSpentMinutes),
      };
      const res = await api.post(`/model-papers/${paper.id}/attempts`, payload);
      setAttemptResult(res.attempt);
      setTimerRunning(false);
      setShowMarkingScheme(true);
    } catch (err) {
      setAttemptError(err.message || 'Failed to submit practice paper');
    } finally {
      setIsSubmitting(false);
    }
  };

  const sections = paper.sections || [];
  const instructions = paper.instructions || [];

  return (
    <div className="space-y-6">
      {/* Top action toolbar (hidden on print) */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={onBack}>
            <ArrowLeft aria-hidden className="size-4" /> Back to papers
          </Button>
          <span className="text-sm font-semibold text-slate-900 truncate max-w-md">
            {paper.title}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Practice Mode Toggle */}
          <Button
            variant={isPracticeMode ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => {
              const next = !isPracticeMode;
              setIsPracticeMode(next);
              if (next) {
                setTimerRunning(true);
                setShowMarkingScheme(false);
              } else {
                setTimerRunning(false);
              }
            }}
          >
            <Clock aria-hidden className="size-4" />
            {isPracticeMode ? 'Exit Practice' : 'Practice Exam Mode'}
          </Button>

          {/* Marking scheme toggle */}
          <Button
            variant={showMarkingScheme ? 'subtle' : 'secondary'}
            size="sm"
            onClick={() => setShowMarkingScheme((prev) => !prev)}
          >
            {showMarkingScheme ? (
              <>
                <EyeOff aria-hidden className="size-4" /> Hide Marking Scheme
              </>
            ) : (
              <>
                <Eye aria-hidden className="size-4" /> Show Marking Scheme
              </>
            )}
          </Button>

          {/* Export options */}
          <Button variant="secondary" size="sm" onClick={() => handleDownload('markdown')}>
            <Download aria-hidden className="size-4" /> Export MD
          </Button>
          <Button variant="secondary" size="sm" onClick={handlePrint}>
            <Printer aria-hidden className="size-4" /> Print / PDF
          </Button>
        </div>
      </div>

      {/* Practice Mode Banner */}
      {isPracticeMode && (
        <div className="no-print rounded-xl border border-indigo-200 bg-indigo-50/80 p-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-base font-mono font-bold text-white shadow-sm">
                <Clock aria-hidden className="size-4" />
                {formatTimer(timerSeconds)}
              </div>
              <div>
                <h4 className="text-sm font-semibold text-indigo-950">Active Examination Practice Mode</h4>
                <p className="text-xs text-indigo-700">Type your answers in the input boxes below. When finished, submit to review against the official marking scheme.</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setTimerRunning((prev) => !prev)}
              >
                {timerRunning ? 'Pause' : 'Resume'}
              </Button>
              <Button
                variant="primary"
                size="sm"
                loading={isSubmitting}
                onClick={handlePracticeSubmit}
              >
                <Send aria-hidden className="size-4" /> Submit Attempt
              </Button>
            </div>
          </div>
          {attemptError && (
            <div className="mt-3 rounded-lg bg-rose-100 p-2 text-xs text-rose-800">
              {attemptError}
            </div>
          )}
          {attemptResult && (
            <div className="mt-3 rounded-lg bg-emerald-100 p-3 text-xs text-emerald-900">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="size-4 text-emerald-600" />
                Practice attempt recorded ({attemptResult.timeSpentMinutes} min). Marking scheme revealed below.
              </div>
            </div>
          )}
        </div>
      )}

      {/* Printable Formal Examination Paper Sheet */}
      <div className="print-paper mx-auto max-w-4xl rounded-2xl border border-slate-300 bg-white p-8 md:p-12 shadow-sm font-serif">
        {/* Academic Header */}
        <div className="border-b-2 border-slate-900 pb-5 text-center">
          <div className="flex justify-between items-start mb-2">
            <span className="text-xs uppercase tracking-widest text-slate-500 font-sans font-bold">
              StudyFlow Model Examination
            </span>
            {/* Reg No Box for realistic exam paper look */}
            <div className="hidden sm:flex items-center gap-1 border border-slate-400 p-1 rounded text-[11px] font-sans">
              <span className="font-semibold mr-1">Reg. No:</span>
              {[...Array(8)].map((_, i) => (
                <span key={i} className="inline-block w-4 h-5 border border-slate-300 text-center"></span>
              ))}
            </div>
          </div>

          <h2 className="text-lg md:text-xl font-bold uppercase tracking-wider text-slate-900">
            {paper.title || 'MODEL QUESTION PAPER'}
          </h2>
          {subjectName && (
            <h3 className="text-sm md:text-base font-semibold text-slate-700 mt-0.5">
              Subject: {subjectName}
            </h3>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-300 pt-3 text-sm font-sans font-medium text-slate-800">
            <div>
              <span className="text-slate-500">Duration:</span> {paper.durationMinutes || 180} Minutes
            </div>
            <div>
              <span className="text-slate-500">Maximum Marks:</span> {paper.totalMarks || 100} Marks
            </div>
          </div>
        </div>

        {/* General Instructions */}
        {instructions.length > 0 && (
          <div className="mt-5 border-b border-slate-200 pb-4 text-xs font-sans text-slate-700">
            <h4 className="font-bold uppercase tracking-wider text-slate-900 mb-1.5">
              General Instructions:
            </h4>
            <ol className="list-decimal pl-5 space-y-1">
              {instructions.map((inst, idx) => (
                <li key={idx}>{inst}</li>
              ))}
            </ol>
          </div>
        )}

        {/* Examination Sections */}
        <div className="mt-8 space-y-10">
          {sections.map((section, sIdx) => {
            const ruleText =
              section.choiceRule === 'INTERNAL_CHOICE'
                ? `Answer ALL questions selecting either (a) OR (b) from each question`
                : section.choiceRule === 'N_OF_M'
                ? `Answer any ${section.questionsToAttempt} out of ${section.totalQuestions} questions`
                : `Answer ALL questions`;

            const calcFormula =
              section.questionsToAttempt && section.marksPerQuestion
                ? `(${section.questionsToAttempt} × ${section.marksPerQuestion} = ${section.totalMarks} Marks)`
                : `(${section.totalMarks} Marks)`;

            // Group questions if internal choice (e.g., choiceGroup or pairs)
            const questions = section.questions || [];

            return (
              <div key={section.id || sIdx} className="page-break-avoid">
                {/* Section Header */}
                <div className="text-center border-b border-slate-300 pb-2 mb-6">
                  <h3 className="text-base font-bold uppercase tracking-wider text-slate-900">
                    {section.name}
                  </h3>
                  <div className="flex flex-wrap items-center justify-center gap-3 text-xs font-sans font-medium text-slate-600 mt-1">
                    <span>{ruleText}</span>
                    <span>•</span>
                    <span className="font-bold text-slate-900">{calcFormula}</span>
                  </div>
                </div>

                {/* Section Questions */}
                <div className="space-y-6">
                  {questions.map((q, qIdx) => {
                    const isInternalOr = q.choiceType === 'OR' && q.orGroup;
                    const choiceSelected = selectedChoices[section.id]?.[q.questionNumber];

                    return (
                      <div
                        key={q.id || qIdx}
                        className="group relative rounded-lg p-3 transition-colors hover:bg-slate-50/60"
                      >
                        {/* Question row */}
                        <div className="flex items-start justify-between gap-4">
                          <div className="flex items-start gap-3 flex-1">
                            <span className="font-bold text-slate-900 font-sans min-w-[28px]">
                              {q.questionNumber}.
                            </span>
                            <div className="space-y-2 flex-1">
                              <p className="text-sm md:text-base text-slate-900 leading-relaxed">
                                {q.text}
                              </p>

                              {/* Subquestions if any */}
                              {q.subQuestions && q.subQuestions.length > 0 && (
                                <div className="pl-4 space-y-1.5 mt-2">
                                  {q.subQuestions.map((sub, subIdx) => (
                                    <div key={subIdx} className="flex items-start justify-between text-sm text-slate-800">
                                      <span>
                                        <span className="font-semibold font-sans mr-2">({sub.label || String.fromCharCode(97 + subIdx)})</span>
                                        {sub.text}
                                      </span>
                                      {sub.marks && (
                                        <span className="text-xs font-sans text-slate-500 font-semibold ml-2">
                                          ({sub.marks} marks)
                                        </span>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}

                              {/* Cognitive / Bloom Level badge (screen only) */}
                              {q.bloomLevel && (
                                <div className="no-print pt-1 flex items-center gap-2">
                                  <span className="inline-flex items-center text-[10px] uppercase font-sans font-medium text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100">
                                    {q.bloomLevel}
                                  </span>
                                  {q.topic && (
                                    <span className="text-[11px] font-sans text-slate-400">
                                      Topic: {q.topic}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Marks on right side */}
                          <div className="font-sans font-bold text-xs md:text-sm text-slate-900 shrink-0 text-right pt-0.5">
                            [{q.marks} Marks]
                          </div>
                        </div>

                        {/* If internal choice OR divider */}
                        {isInternalOr && (
                          <div className="my-4 text-center">
                            <div className="relative">
                              <div className="absolute inset-0 flex items-center" aria-hidden="true">
                                <div className="w-full border-t border-slate-300" />
                              </div>
                              <div className="relative flex justify-center">
                                <span className="bg-white px-3 text-xs font-bold font-sans uppercase tracking-widest text-slate-600">
                                  (OR)
                                </span>
                              </div>
                            </div>
                          </div>
                        )}

                        {/* Practice Mode Input Box */}
                        {isPracticeMode && (
                          <div className="no-print mt-3 pt-3 border-t border-slate-200">
                            <label className="block text-xs font-sans font-medium text-slate-700 mb-1">
                              Your Answer:
                            </label>
                            <textarea
                              rows={4}
                              placeholder="Write your response, key formulas, or steps..."
                              value={practiceAnswers[q.id || q.questionNumber] || ''}
                              onChange={(e) =>
                                setPracticeAnswers({
                                  ...practiceAnswers,
                                  [q.id || q.questionNumber]: e.target.value,
                                })
                              }
                              className="w-full rounded-lg border border-slate-300 p-2.5 text-sm font-sans text-slate-900 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
                            />
                          </div>
                        )}

                        {/* Marking Scheme & Model Answer View */}
                        {showMarkingScheme && (q.answerKey || q.markingScheme) && (
                          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 p-4 font-sans text-xs text-slate-800 space-y-3">
                            <div className="flex items-center gap-1.5 font-bold text-amber-900 uppercase tracking-wide">
                              <Award className="size-4 text-amber-600" />
                              Official Marking Scheme & Model Answer
                            </div>

                            {q.answerKey && (
                              <div>
                                <h5 className="font-semibold text-slate-900 mb-1">Model Answer / Key Points:</h5>
                                <div className="prose prose-sm max-w-none text-slate-800 bg-white/80 p-3 rounded-lg border border-amber-100">
                                  <MarkdownLite text={q.answerKey} />
                                </div>
                              </div>
                            )}

                            {q.markingScheme && (
                              <div>
                                <h5 className="font-semibold text-slate-900 mb-1">Point Breakdown & Rubric:</h5>
                                <div className="bg-white/80 p-3 rounded-lg border border-amber-100 whitespace-pre-wrap font-mono text-[11px] text-slate-700">
                                  {q.markingScheme}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Paper End Stamp */}
        <div className="mt-12 text-center text-xs font-sans uppercase tracking-widest text-slate-400 border-t border-slate-300 pt-4">
          *** END OF QUESTION PAPER ***
        </div>
      </div>
    </div>
  );
}
//
