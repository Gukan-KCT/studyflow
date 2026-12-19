import { useState, useEffect, useRef, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { AlignLeft, FileStack, RefreshCw, Loader2, Sparkles, ChevronDown } from 'lucide-react';
import { api, ApiError } from '../api.js';
import { useDocumentJobs } from '../lib/useJobs.js';
import { useJobStream } from '../lib/useJobStream.js';
import { Button, Card, ErrorState, Badge, ProgressBar } from './ui.jsx';
import MarkdownLite from './MarkdownLite.jsx';

const KINDS = [
  {
    kind: 'COMPACT',
    icon: AlignLeft,
    title: 'Compact summary',
    description: 'A quick overview with the key points — ideal before class or as a refresher.',
  },
  {
    kind: 'DETAILED',
    icon: FileStack,
    title: 'Detailed summary',
    description: 'Thorough section-by-section notes that preserve definitions and examples.',
  },
];

function SummaryCard({ summary, onRegenerate, regenerating }) {
  const meta = KINDS.find((k) => k.kind === summary.kind);
  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {meta && <meta.icon aria-hidden className="size-4 text-indigo-500" />}
          <h3 className="text-sm font-semibold text-slate-900">{meta?.title ?? summary.kind}</h3>
          <Badge tone="slate">{summary.model ?? 'AI'}</Badge>
        </div>
        <Button variant="ghost" size="sm" onClick={onRegenerate} loading={regenerating}>
          {!regenerating && <RefreshCw aria-hidden className="size-4" />} Regenerate
        </Button>
      </div>
      {summary.kind === 'DETAILED' ? (
        // The detailed summary can run to many screens: it scrolls inside the
        // card (header and Regenerate stay put) instead of stretching the page.
        // Height follows the viewport so small screens are never clipped.
        <div
          role="region"
          aria-label="Detailed summary"
          tabIndex={0}
          className="max-h-[60vh] overflow-y-auto overscroll-contain rounded-lg border border-slate-100 py-1 pl-4 pr-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300 sm:max-h-[min(70vh,48rem)]"
        >
          <MarkdownLite content={summary.content} />
        </div>
      ) : (
        <MarkdownLite content={summary.content} />
      )}
      <p className="mt-4 text-xs text-slate-400">
        Generated {new Date(summary.updatedAt).toLocaleString()} · saved automatically
      </p>
    </Card>
  );
}

function ActiveSummaryStreamingCard({ meta, job, onCancel, cancelling, onComplete }) {
  const stream = useJobStream(job.id, { onComplete });
  const containerRef = useRef(null);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);

  const percent = stream.progress?.percent || job.progress?.percent || (job.status === 'QUEUED' ? 5 : 20);

  const stage = (stream.progress?.stage || job.progress?.stage || '').trim();
  const text = (stream.streamedText || stream.continuousText || '').trim();
  const isWritingFinal = Boolean(text || stage.toLowerCase().includes('writing'));

  let statusMessage = 'Analyzing document and preparing final summary…';
  let badgeTone = 'indigo';
  let badgeText = 'Analyzing';

  if (job.status === 'QUEUED') {
    statusMessage = 'Queued for processing…';
    badgeTone = 'slate';
    badgeText = 'Queued';
  } else if (isWritingFinal) {
    statusMessage = 'Writing your summary…';
    badgeTone = 'indigo';
    badgeText = 'Writing';
  } else if (stage.toLowerCase().includes('organizing') || stage.toLowerCase().includes('combin')) {
    statusMessage = 'Organizing information and preparing final summary…';
    badgeTone = 'purple';
    badgeText = 'Organizing';
  } else {
    statusMessage = stage || 'Analyzing document and preparing final summary…';
    badgeTone = 'amber';
    badgeText = 'Analyzing';
  }

  // ChatGPT-like auto-scroll tracking
  const handleScroll = useCallback(() => {
    if (!containerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
    const nearBottom = scrollHeight - scrollTop - clientHeight < 64;
    setIsNearBottom(nearBottom);
    setShowJumpToBottom(!nearBottom && text.length > 200);
  }, [text.length]);

  useEffect(() => {
    if (isNearBottom && containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [text, isNearBottom]);

  const scrollToBottom = () => {
    if (containerRef.current) {
      containerRef.current.scrollTo({
        top: containerRef.current.scrollHeight,
        behavior: 'smooth',
      });
      setIsNearBottom(true);
      setShowJumpToBottom(false);
    }
  };

  return (
    <Card className="flex flex-col p-5 shadow-xs border-indigo-200/80 bg-white">
      {/* Header */}
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          {meta && <meta.icon aria-hidden className="size-4.5 text-indigo-500" />}
          <h3 className="text-sm font-semibold text-slate-900">{meta.title}</h3>
          <Badge tone={badgeTone}>
            <span className="mr-1.5 inline-block size-1.5 rounded-full bg-current animate-pulse" />
            {badgeText}
          </Badge>
        </div>
        <Button
          variant="ghost"
          size="xs"
          onClick={onCancel}
          disabled={cancelling}
          className="text-xs text-slate-400 hover:bg-rose-50 hover:text-rose-600"
        >
          {cancelling ? 'Cancelling…' : 'Cancel'}
        </Button>
      </div>

      {/* Subtle Progress Bar & Status Line */}
      <div className="mb-3">
        <div className="mb-1 flex items-center justify-between text-xs text-slate-500">
          <span>{statusMessage}</span>
          <span className="text-[11px] font-medium text-slate-400">{percent}%</span>
        </div>
        <div className="h-1 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full bg-indigo-500 transition-all duration-300"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>

      {/* Single Continuous Reading Area */}
      <div className="relative">
        <div
          ref={containerRef}
          onScroll={handleScroll}
          className="min-h-[220px] max-h-[500px] overflow-y-auto rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 font-sans text-sm leading-relaxed text-slate-800"
        >
          {text ? (
            <div className="prose prose-sm max-w-none text-slate-800">
              <MarkdownLite content={text} />
              {/* Subtle blinking cursor at the end of generated text */}
              <span
                aria-hidden
                className="inline-block size-2 ml-1 rounded-full bg-indigo-500 animate-pulse align-middle"
              />
            </div>
          ) : (
            <div className="flex h-40 flex-col items-center justify-center gap-2 text-slate-400">
              <Loader2 aria-hidden className="size-5 animate-spin text-indigo-400" />
              <p className="text-xs text-slate-500">Analyzing document and generating summary…</p>
            </div>
          )}
        </div>

        {/* Floating "Jump to latest" control when user scrolled up */}
        {showJumpToBottom && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-3 right-3 flex items-center gap-1.5 rounded-full bg-slate-900/85 px-3 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-xs transition-transform hover:scale-105 hover:bg-slate-900 cursor-pointer"
          >
            <span>Jump to latest</span>
            <ChevronDown aria-hidden className="size-3.5" />
          </button>
        )}
      </div>

      <div className="mt-3 flex items-center justify-between text-[11px] text-slate-400">
        <span>Continues in background even if you leave this tab</span>
        <span>Saved automatically on completion</span>
      </div>
    </Card>
  );
}

function ResumeCard({ meta, progress, onGenerate, generating }) {
  const pct = progress?.total ? Math.round((progress.done / progress.total) * 100) : null;
  const Icon = meta?.icon ?? Loader2;
  return (
    <Card className="flex flex-col items-start p-5">
      <div className="mb-3 grid size-10 place-items-center rounded-lg bg-amber-50 text-amber-600">
        <Icon aria-hidden className="size-5" />
      </div>
      <h3 className="text-sm font-semibold text-slate-900">{meta?.title ?? 'Summary'} — partially generated</h3>
      <p className="mt-1 text-sm text-slate-500">
        A previous run stopped early (usually a provider rate limit). {progress?.done ?? 0} of {progress?.total ?? '?'} batches
        are already saved and will be reused — resuming only processes the rest.
      </p>
      {pct != null && <ProgressBar value={progress.done} max={progress.total} className="mt-3" tone="amber" />}
      <Button className="mt-4" onClick={onGenerate} loading={generating}>
        {!generating && <Sparkles aria-hidden className="size-4" />}
        {generating ? 'Starting…' : 'Resume generation'}
      </Button>
    </Card>
  );
}

function GenerateCard({ meta, onGenerate, generating, disabled }) {
  const Icon = meta.icon;
  return (
    <Card className="flex flex-col items-start p-5">
      <div className="mb-3 grid size-10 place-items-center rounded-lg bg-indigo-50 text-indigo-600">
        <Icon aria-hidden className="size-5" />
      </div>
      <h3 className="text-sm font-semibold text-slate-900">{meta.title}</h3>
      <p className="mt-1 mb-4 text-sm text-slate-500">{meta.description}</p>
      <Button onClick={onGenerate} loading={generating} disabled={disabled}>
        {!generating && <Sparkles aria-hidden className="size-4" />}
        {generating ? 'Starting…' : `Generate ${meta.title.toLowerCase()}`}
      </Button>
      <p className="mt-3 text-xs text-slate-400">
        Runs in background. Large documents are summarized in batches.
      </p>
    </Card>
  );
}

export default function SummariesTab({ document }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');

  const { getActiveJob, cancelJob, isCancelling } = useDocumentJobs(document.id);
  const activeCompact = getActiveJob('SUMMARY_COMPACT');
  const activeDetailed = getActiveJob('SUMMARY_DETAILED');

  const summariesQuery = useQuery({
    queryKey: ['summaries', document.id],
    queryFn: () => api.get(`/documents/${document.id}/summaries`),
  });

  // Whenever a job completes or its status changes, refresh summaries
  useEffect(() => {
    queryClient.invalidateQueries({ queryKey: ['summaries', document.id] });
  }, [activeCompact?.status, activeDetailed?.status, document.id, queryClient]);

  const generate = useMutation({
    mutationFn: (kind) =>
      api.post(`/documents/${document.id}/summaries/generate`, { kind }),
    onSuccess: () => {
      setError('');
      queryClient.invalidateQueries({ queryKey: ['document-jobs', document.id] });
      queryClient.invalidateQueries({ queryKey: ['active-jobs'] });
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : 'Summary generation failed');
    },
  });

  if (summariesQuery.status === 'pending') {
    return (
      <Card className="p-10 text-center">
        <Loader2 aria-hidden className="mx-auto size-6 animate-spin text-indigo-500" />
      </Card>
    );
  }
  if (summariesQuery.status === 'error') {
    return <ErrorState error={summariesQuery.error} onRetry={summariesQuery.refetch} />;
  }

  const saved = summariesQuery.data.summaries ?? [];
  const busyKind = generate.isPending ? generate.variables : null;

  return (
    <div className="space-y-4">
      {error && (
        <div role="alert" className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
          <Button variant="ghost" size="sm" className="ml-2" onClick={() => setError('')}>
            Dismiss
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2" data-tour="summary-kinds">
        {KINDS.map((meta) => {
          const activeJob = meta.kind === 'COMPACT' ? activeCompact : activeDetailed;
          if (activeJob) {
            return (
              <ActiveSummaryStreamingCard
                key={meta.kind}
                meta={meta}
                job={activeJob}
                onCancel={() => cancelJob(activeJob.id)}
                cancelling={isCancelling}
                onComplete={() => queryClient.invalidateQueries({ queryKey: ['summaries', document.id] })}
              />
            );
          }

          const existing = saved.find((s) => s.kind === meta.kind && s.content != null);
          const interrupted = saved.find((s) => s.kind === meta.kind && s.content == null);

          if (interrupted) {
            return (
              <ResumeCard
                key={meta.kind}
                meta={meta}
                progress={interrupted.progress}
                generating={busyKind === meta.kind}
                onGenerate={() => generate.mutate(meta.kind)}
              />
            );
          }

          return existing ? (
            <SummaryCard
              key={meta.kind}
              summary={existing}
              regenerating={busyKind === meta.kind}
              onRegenerate={() => generate.mutate(meta.kind)}
            />
          ) : (
            <GenerateCard
              key={meta.kind}
              meta={meta}
              generating={busyKind === meta.kind}
              onGenerate={() => generate.mutate(meta.kind)}
            />
          );
        })}
      </div>

      {saved.length === 0 && !activeCompact && !activeDetailed && !generate.isPending && (
        <p className="text-center text-xs text-slate-400">
          Saved summaries are reused across sessions until you regenerate them.
        </p>
      )}
    </div>
  );
}
//
