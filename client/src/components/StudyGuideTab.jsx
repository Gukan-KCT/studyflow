import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft, BookOpenCheck, RefreshCw, Lightbulb, ListChecks, GitCompareArrows,
  AlertTriangle, HelpCircle, CheckCircle2, Circle, Loader2, XCircle, ChevronDown,
  ChevronRight, Sparkles, Ban, Eye, EyeOff, Compass, BookOpen, BookA, Sigma, Target, Zap,
} from 'lucide-react';
import { api, ApiError } from '../api.js';
import { useJobStream } from '../lib/useJobStream.js';
import { Button, Card, Badge, Spinner, ErrorState, ProgressBar } from './ui.jsx';
import MarkdownLite from './MarkdownLite.jsx';
import clsx from 'clsx';

const SECTION_ICONS = {
  overview: Compass,
  'core-concepts': BookOpen,
  definitions: BookA,
  formulas: Sigma,
  compare: GitCompareArrows,
  'exam-focus': Target,
  'quick-revision': Zap,
  'test-yourself': HelpCircle,
  // guides generated before sg-v2
  'big-idea': Lightbulb,
  'must-remember': ListChecks,
  traps: AlertTriangle,
};

function isTerminalJob(status) {
  return status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED';
}

/** Section display state: completed content, generating, pending, failed, N/A. */
function sectionState(section) {
  if (section.status === 'COMPLETED') {
    // Test Yourself has no markdown content — its data lives in the questions table
    if (section.key === 'test-yourself') return 'completed';
    return section.content ? 'completed' : 'not-applicable';
  }
  if (section.status === 'FAILED') return 'failed';
  if (section.status === 'GENERATING') return 'generating';
  return 'pending';
}

/* ── Contents sidebar ────────────────────────────────────────────────────── */

function ContentsPanel({ sections, activeKey, onJump, jobActive, activeSectionKey, onClose }) {
  const visible = sections.filter((s) => {
    const isLive = s.key === activeSectionKey;
    const st = sectionState(s);
    return isLive || st === 'completed' || st === 'generating' || st === 'failed';
  });
  return (
    <nav aria-label="Study guide contents" className="space-y-1">
      {visible.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Sections will appear here as they are generated…</p>}
      {visible.map((s) => {
        const isLive = s.key === activeSectionKey && s.status !== 'COMPLETED';
        const st = isLive ? 'generating' : sectionState(s);
        const Icon = SECTION_ICONS[s.key] ?? BookOpenCheck;
        return (
          <button
            key={s.key}
            onClick={() => onJump(s.key)}
            className={clsx(
              'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors',
              activeKey === s.key ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100'
            )}
          >
            {st === 'completed' ? (
              <CheckCircle2 aria-hidden className="size-4 shrink-0 text-emerald-500" />
            ) : st === 'generating' ? (
              <Loader2 aria-hidden className="size-4 shrink-0 animate-spin text-indigo-500" />
            ) : st === 'failed' ? (
              <XCircle aria-hidden className="size-4 shrink-0 text-rose-400" />
            ) : (
              <Circle aria-hidden className="size-4 shrink-0 text-slate-300" />
            )}
            <span className="flex-1 truncate">{s.title}</span>
            {st === 'not-applicable' && <span className="text-[10px] text-slate-400">N/A</span>}
          </button>
        );
      })}
      {jobActive && (
        <p className="flex items-center gap-2 px-3 pt-2 text-xs text-slate-400">
          <Loader2 aria-hidden className="size-3 animate-spin" /> More sections are being written…
        </p>
      )}
      {onClose && (
        <button onClick={onClose} className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-500 lg:hidden">
          Close contents
        </button>
      )}
    </nav>
  );
}

/* ── Test Yourself ───────────────────────────────────────────────────────── */

function TestYourself({ questions }) {
  const [revealed, setRevealed] = useState({});
  if (!questions?.length) return null;
  return (
    <div className="space-y-3">
      {questions.map((q, i) => {
        const open = Boolean(revealed[i]);
        return (
          <div key={q.id ?? i} className="rounded-lg border border-slate-200 p-4">
            <p className="text-sm font-semibold text-slate-900">
              {i + 1}. {q.question}
            </p>
            <button
              type="button"
              onClick={() => setRevealed((r) => ({ ...r, [i]: !r[i] }))}
              aria-expanded={open}
              className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500"
            >
              {open ? <EyeOff aria-hidden className="size-3.5" /> : <Eye aria-hidden className="size-3.5" />}
              {open ? 'Hide answer' : 'Reveal answer'}
            </button>
            {open && (
              <div className="mt-2 rounded-md bg-emerald-50 px-3 py-2 text-sm leading-relaxed text-emerald-900" role="note">
                <MarkdownLite content={q.answer} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ── Section renderer ────────────────────────────────────────────────────── */

function SectionBlock({ section, children }) {
  const st = sectionState(section);
  return (
    <section id={`sg-${section.key}`} className="scroll-mt-24">
      <h2 className="mb-3 flex items-center gap-2 text-lg font-bold text-slate-900">
        {section.title}
        {st === 'generating' && <Loader2 aria-hidden className="size-4 animate-spin text-indigo-500" />}
      </h2>
      {children}
    </section>
  );
}

function SectionBody({ section, activeDraft }) {
  const isGenerating = section.status === 'GENERATING' || Boolean(activeDraft);
  const st = isGenerating ? 'generating' : sectionState(section);
  if (st === 'pending') {
    return <p className="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-400">Pending — this section will be generated next.</p>;
  }
  if (st === 'generating') {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 rounded-lg border border-indigo-100 bg-indigo-50/50 px-4 py-2.5 text-xs text-indigo-800">
          <Loader2 aria-hidden className="size-3.5 animate-spin text-indigo-600" />
          <span className="font-medium">Writing this section…</span>
          <span className="text-slate-400">· streams live</span>
        </div>
        {activeDraft ? (
          <div className="rounded-lg border border-indigo-100 bg-white p-4 shadow-xs">
            <MarkdownLite content={activeDraft} className="leading-relaxed text-slate-700" />
            <div className="mt-2 flex items-center gap-1.5 text-xs text-indigo-600">
              <span className="inline-block size-1.5 animate-pulse rounded-full bg-indigo-500" />
              Streaming content…
            </div>
          </div>
        ) : null}
      </div>
    );
  }
  if (st === 'failed') {
    const reasoningExhausted = /output-token budget on reasoning/i.test(section.errorMessage ?? '');
    return (
      <div role="alert" className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">
        <p className="font-medium">
          Could not generate this section because the AI response was
          {reasoningExhausted ? ' incomplete (the model ran out of its thinking budget).' : ' incomplete.'}
        </p>
        <p className="mt-1 text-rose-700/80">Your completed sections are saved. Use Resume generation to retry the remaining sections.</p>
      </div>
    );
  }
  if (st === 'not-applicable') {
    return <p className="text-sm italic text-slate-400">Not applicable for this document — the source does not support this section.</p>;
  }
  if (section.key === "test-yourself") return null; // questions render below
  // The container renders the section title as its own heading — strip a
  // leading duplicate from generated content (applies to already-saved
  // sections too, without touching stored data).
  const contentLines = (section.content ?? "").split("\n");
  let i = 0;
  while (i < contentLines.length && !contentLines[i].trim()) i += 1;
  const first = i < contentLines.length ? contentLines[i].match(/^(#{1,2})\s+(.+)$/) : null;
  if (first && first[2].trim().toLowerCase() === (section.title ?? "").trim().toLowerCase()) {
    return <MarkdownLite content={contentLines.slice(i + 1).join("\n").trim()} className="leading-relaxed text-slate-700" />;
  }
  return <MarkdownLite content={section.content} className="leading-relaxed text-slate-700" />;
}

/* ── Main tab ────────────────────────────────────────────────────────────── */

export default function StudyGuideTab({ document }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [activeKey, setActiveKey] = useState(null);
  const [mobileContentsOpen, setMobileContentsOpen] = useState(false);
  const [actionError, setActionError] = useState('');
  const mainRef = useRef(null);

  const guideQuery = useQuery({
    queryKey: ['study-guide', document.id],
    queryFn: () => api.get(`/documents/${document.id}/study-guide`),
    retry: (count, err) => (err instanceof ApiError && err.status === 404 ? false : count < 2),
  });

  const guide = guideQuery.data?.guide ?? null;
  const job = guideQuery.data?.job ?? null;
  const jobActive = job && (job.status === 'QUEUED' || job.status === 'RUNNING');
  const currentPromptVersion = guideQuery.data?.currentPromptVersion ?? null;
  const outdated = Boolean(
    guideQuery.data?.outdated ||
      (guide?.promptVersion && currentPromptVersion && guide.promptVersion !== currentPromptVersion)
  );
  const sourceChanged = Boolean(guideQuery.data?.sourceChanged);
  const requiresRegeneration = Boolean(guideQuery.data?.requiresRegeneration || outdated || sourceChanged);

  const stream = useJobStream(jobActive ? job?.id : null, {
    onSection: () => {
      queryClient.invalidateQueries({ queryKey: ['study-guide', document.id] });
    },
    onSectionFailed: () => {
      queryClient.invalidateQueries({ queryKey: ['study-guide', document.id] });
    },
    onComplete: () => {
      queryClient.invalidateQueries({ queryKey: ['study-guide', document.id] });
    },
  });

  // Fallback poll: gentle interval (15s if streaming active, 6s if not); stop entirely at terminal states
  useEffect(() => {
    if (!jobActive) return undefined;
    const interval = stream.isStreaming ? 15_000 : 6_000;
    const t = setInterval(() => queryClient.invalidateQueries({ queryKey: ['study-guide', document.id] }), interval);
    return () => clearInterval(t);
  }, [jobActive, stream.isStreaming, document.id, queryClient]);

  const generate = useMutation({
    mutationFn: (opts = {}) =>
      api.post(`/documents/${document.id}/study-guide`, opts?.force ? { force: true } : undefined),
    onSuccess: () => {
      setActionError('');
      queryClient.invalidateQueries({ queryKey: ['study-guide', document.id] });
    },
    onError: (err) => setActionError(err instanceof ApiError ? err.message : 'Could not start study guide generation'),
  });

  const cancel = useMutation({
    mutationFn: () => api.post(`/study-guides/${guide.id}/cancel`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['study-guide', document.id] }),
    onError: (err) => setActionError(err instanceof ApiError ? err.message : 'Cancellation failed'),
  });

  const baseSections = guide?.sections ?? [];
  // Overlay live SSE section states (including `section_failed`) without ever
  // hiding or overwriting already-COMPLETED sections.
  const sections = useMemo(() => {
    if (!stream.sections?.length) return baseSections;
    const byKey = new Map(stream.sections.map((s) => [s.key, s]));
    const merged = baseSections.map((s) => {
      const live = byKey.get(s.key);
      if (!live) return s;
      if (s.status === 'COMPLETED') return s;
      if (live.status === 'FAILED' || live.status === 'COMPLETED') {
        return { ...s, status: live.status, content: live.content ?? s.content, errorMessage: live.errorMessage ?? s.errorMessage };
      }
      return s;
    });
    return merged;
  }, [baseSections, stream.sections]);

  const savedQuestions = guide?.questions ?? [];
  const streamedPracticeQuestions = useMemo(
    () => (stream.items ?? []).filter((q) => q && typeof q.question === 'string' && typeof q.answer === 'string'),
    [stream.items]
  );
  // Deduplicate saved + live streamed Practice Questions cleanly in idx order
  const questions = useMemo(() => {
    if (!streamedPracticeQuestions.length) return savedQuestions;
    const out = [];
    const seen = new Set();
    const push = (q) => {
      const key = String(q?.question ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push(q);
    };
    for (const q of savedQuestions) push(q);
    for (const q of streamedPracticeQuestions) push(q);
    if (out.length > 1 && out.every((q) => typeof q.idx === 'number')) {
      out.sort((a, b) => a.idx - b.idx);
    }
    return out;
  }, [savedQuestions, streamedPracticeQuestions]);
  const completedCount = sections.filter((s) => s.status === 'COMPLETED').length;
  const generatingStage = stream.progress?.stage || job?.progress?.stage;
  const percent = stream.progress?.percent ?? job?.progress?.percent;

  const jump = (key) => {
    setActiveKey(key);
    setMobileContentsOpen(false);
    window.document.getElementById(`sg-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Track the section currently in view
  useEffect(() => {
    if (!sections.length) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            const key = e.target.id.replace('sg-', '');
            setActiveKey(key);
            break;
          }
        }
      },
      { rootMargin: '-30% 0px -60% 0px' }
    );
    sections.forEach((s) => {
      const el = window.document.getElementById(`sg-${s.key}`);
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  }, [sections]);

  // ── State: guide being checked for the first time ──
  if (guideQuery.status === 'pending' && !guide) return <Spinner label="Checking for a study guide…" />;
  if (guideQuery.status === 'error' && !guide) {
    const isNoGuide = guideQuery.error?.message?.includes('No study guide yet') || (guideQuery.error instanceof ApiError && guideQuery.error.status === 404);
    if (!isNoGuide) {
      return <ErrorState error={guideQuery.error} onRetry={guideQuery.refetch} />;
    }
  }

  const noGuide = !guide;

  return (
    <div>
      {/* Header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3" data-tour="guide-header">
        <button onClick={() => navigate('/library')} className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-indigo-600">
          <ArrowLeft aria-hidden className="size-4" /> Back
        </button>
        <div className="flex items-center gap-2">
          <BookOpenCheck aria-hidden className="size-5 text-indigo-600" />
          <h2 className="text-lg font-bold text-slate-900">Study Guide</h2>
          <span className="text-sm text-slate-400">· {document.title}</span>
        </div>
        <div className="flex items-center gap-2">
          {jobActive && (
            <Button variant="ghost" size="sm" className="text-rose-600 hover:bg-rose-50" onClick={() => cancel.mutate()} loading={cancel.isPending}>
              <Ban aria-hidden className="size-4" /> Cancel
            </Button>
          )}
          {!noGuide && !jobActive && guide.status !== 'COMPLETED' && !requiresRegeneration && (
            <Button size="sm" onClick={() => generate.mutate()} loading={generate.isPending}>
              <RefreshCw aria-hidden className="size-4" /> Resume generation
            </Button>
          )}
          {!noGuide && !jobActive && guide.status !== 'COMPLETED' && requiresRegeneration && (
            <Button size="sm" onClick={() => generate.mutate({ force: true })} loading={generate.isPending}>
              <RefreshCw aria-hidden className="size-4" /> Regenerate guide
            </Button>
          )}
          {!noGuide && !jobActive && guide.status === 'COMPLETED' && (
            <Button variant="secondary" size="sm" onClick={() => generate.mutate({ force: true })} loading={generate.isPending}>
              <RefreshCw aria-hidden className="size-4" /> {requiresRegeneration ? 'Regenerate (update format)' : 'Regenerate'}
            </Button>
          )}
        </div>
      </div>

      {actionError && (
        <div role="alert" className="mb-4 rounded-lg bg-rose-50 px-4 py-2.5 text-sm text-rose-700">{actionError}</div>
      )}
      {guideQuery.isError && guide && !actionError && (
        <div role="status" className="mb-4 flex items-center justify-between rounded-lg bg-amber-50 px-4 py-2 text-xs text-amber-800">
          <span>Could not refresh guide status ({guideQuery.error?.message || 'rate limit or network blip'}). Displaying cached content.</span>
          <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={() => guideQuery.refetch()}>Retry</Button>
        </div>
      )}

      {/* No guide yet: generation entry point */}
      {noGuide && (
        <Card className="flex flex-col items-center gap-3 p-10 text-center" data-tour="guide-body">
          <div className="grid size-12 place-items-center rounded-xl bg-indigo-50 text-indigo-600">
            <Sparkles aria-hidden className="size-6" />
          </div>
          <h3 className="text-base font-semibold text-slate-900">Generate a study guide for “{document.title}”</h3>
          <p className="max-w-md text-sm text-slate-500">
            Structured sections — Topic Overview, Core Concepts, Key Definitions, Formulas &amp; Syntax, Comparisons,
            Exam Focus &amp; Common Mistakes, Quick Revision, and Practice Questions — written from this document&apos;s content.
            Sections appear here progressively as they are written.
          </p>
          {(generate.isPending || guideQuery.isFetching) && <Spinner label="Starting…" className="py-2" />}
          <Button onClick={() => generate.mutate()} loading={generate.isPending} disabled={generate.isPending}>
            <Sparkles aria-hidden className="size-4" /> Generate study guide
          </Button>
        </Card>
      )}

      {/* Guide with progressive layout */}
      {guide && (
        <div className="grid gap-6 lg:grid-cols-[230px_1fr]" data-tour="guide-body">
          {/* Contents — sidebar on desktop, collapsible on mobile */}
          <Card className="h-fit p-3 lg:sticky lg:top-24">
            <h3 className="mb-2 px-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Contents</h3>
            <div className={clsx(mobileContentsOpen ? 'block' : 'hidden', 'lg:block')}>
              <ContentsPanel
                sections={sections}
                activeKey={activeKey}
                onJump={jump}
                jobActive={Boolean(jobActive)}
                activeSectionKey={stream.activeSection}
                onClose={() => setMobileContentsOpen(false)}
              />
            </div>
            <button
              onClick={() => setMobileContentsOpen((v) => !v)}
              aria-expanded={mobileContentsOpen}
              className="mt-1 flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium text-slate-600 lg:hidden"
            >
              Show contents ({completedCount}/{sections.length})
              {mobileContentsOpen ? <ChevronDown aria-hidden className="size-4" /> : <ChevronRight aria-hidden className="size-4" />}
            </button>
          </Card>

          {/* Main area */}
          <div ref={mainRef} className="min-w-0">
            {/* Progress while generating */}
            {jobActive && (
              <Card className="mb-5 border-indigo-100 bg-indigo-50/40 p-4">
                <div className="flex items-center gap-3">
                  <Loader2 aria-hidden className="size-5 shrink-0 animate-spin text-indigo-500" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-indigo-900">{generatingStage || 'Generating study guide…'}</p>
                    <p className="text-xs text-indigo-700">
                      {completedCount} of {sections.length} sections saved · generation continues in the background if you navigate away
                    </p>
                  </div>
                </div>
                {typeof percent === 'number' && <ProgressBar value={percent} className="mt-2.5" />}
              </Card>
            )}

            {/* Outdated-version or changed-source notice (never deletes until user regenerates) */}
            {requiresRegeneration && !jobActive && (
              <div role="status" className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                <p className="font-semibold">
                  {outdated
                    ? `Outdated study guide format (${guide.promptVersion || 'previous'}${currentPromptVersion ? ` → ${currentPromptVersion}` : ''})`
                    : 'Source document updated'}
                </p>
                <p className="mt-0.5 text-amber-800">
                  Existing content stays readable below until you regenerate. Starting a new generation will replace all previous sections so versions are never mixed.
                </p>
              </div>
            )}

            {/* Terminal failure / cancelled banner (keep completed sections readable) */}
            {(guide.status === 'FAILED' || guide.status === 'CANCELLED') && (
              <div role="alert" className="mb-5 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                <p className="font-semibold">{guide.status === 'FAILED' ? 'Generation failed' : 'Generation cancelled'}</p>
                {guide.errorMessage && <p className="mt-0.5">{guide.errorMessage}</p>}
                {completedCount > 0 && !requiresRegeneration && (
                  <p className="mt-1 text-rose-700/80">
                    {completedCount} completed section{completedCount === 1 ? '' : 's'} are kept below — resuming will only write the rest.
                  </p>
                )}
                {completedCount > 0 && requiresRegeneration && (
                  <p className="mt-1 text-rose-700/80">
                    {completedCount} previous section{completedCount === 1 ? '' : 's'} are kept below for reading, but regenerating will replace them with the current format.
                  </p>
                )}
              </div>
            )}

            {/* Sections in canonical order; optional sections the document doesn't support are left out */}
            <div className="space-y-8">
              {sections.filter((s) => s.key === stream.activeSection || sectionState(s) !== 'not-applicable').map((s) => {
                const isCurrentStreamSection = s.key === stream.activeSection && s.status !== 'COMPLETED';
                return (
                  <SectionBlock key={s.key} section={s}>
                    <SectionBody
                      section={s}
                      activeDraft={isCurrentStreamSection ? stream.textDraft : null}
                    />
                    {s.key === 'test-yourself' && questions.length > 0 && (sectionState(s) === 'completed' || isCurrentStreamSection || jobActive) && (
                      <div className="mt-4"><TestYourself questions={questions} /></div>
                    )}
                  </SectionBlock>
                );
              })}
              {sections.length === 0 && (
                <Card className="p-8 text-center text-sm text-slate-400">
                  {jobActive ? 'The first section is being written…' : 'No sections were generated.'}
                </Card>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
//
