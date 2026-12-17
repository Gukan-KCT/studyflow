import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sparkles, Loader2, CheckCircle2, AlertTriangle, X, ExternalLink } from 'lucide-react';
import { useActiveJobs } from '../lib/useJobs.js';
import { Button, Badge, ProgressBar } from './ui.jsx';

const TYPE_CONFIG = {
  SUMMARY_COMPACT: { label: 'Compact summary', tab: 'summary' },
  SUMMARY_DETAILED: { label: 'Detailed summary', tab: 'summary' },
  FLASHCARDS: { label: 'Flashcards', tab: 'flashcards' },
  QUIZ: { label: 'Quiz', tab: 'quiz' },
  STUDY_GUIDE: { label: 'Study Guide', tab: 'guide' },
  DOCUMENT_PROCESSING: { label: 'Reading document', tab: 'content' },
};

export default function GenerationIndicator() {
  const { jobs, cancelJob, isCancelling } = useActiveJobs();
  const navigate = useNavigate();
  const [dismissedCompleted, setDismissedCompleted] = useState(new Set());

  // Filter out any jobs explicitly dismissed by the user in this session
  const visibleJobs = jobs.filter((j) => !dismissedCompleted.has(j.id));

  if (!visibleJobs.length) return null;

  return (
    <aside aria-label="Active generation jobs" className="border-b border-indigo-100 bg-gradient-to-r from-indigo-50/90 via-violet-50/80 to-white px-4 py-2.5 backdrop-blur transition-all">
      <div className="mx-auto flex max-w-7xl flex-col gap-2">
        {visibleJobs.map((job) => {
          const cfg = TYPE_CONFIG[job.type] ?? { label: job.type, tab: 'content' };
          const isRunning = job.status === 'RUNNING';
          const isQueued = job.status === 'QUEUED';
          const isCompleted = job.status === 'COMPLETED';
          const isFailed = job.status === 'FAILED';
          const progress = job.progress ?? {};
          const percent = progress.percent ?? (isCompleted ? 100 : isQueued ? 5 : 25);
          const stage = progress.stage || (isQueued ? 'Queued for processing…' : isRunning ? 'Generating content…' : isCompleted ? 'Completed' : 'Failed');

          const handleNavigate = () => {
            if (job.documentId) {
              navigate(`/library/${job.documentId}?tab=${cfg.tab}`);
            }
          };

          return (
            <div
              key={job.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-indigo-100/70 bg-white/80 px-3.5 py-2 shadow-xs"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                {isCompleted ? (
                  <CheckCircle2 aria-hidden className="size-4 shrink-0 text-emerald-500" />
                ) : isFailed ? (
                  <AlertTriangle aria-hidden className="size-4 shrink-0 text-rose-500" />
                ) : (
                  <Loader2 aria-hidden className="size-4 shrink-0 animate-spin text-indigo-600" />
                )}

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      {cfg.label}
                    </span>
                    {job.document?.title && (
                      <span className="truncate text-xs text-slate-500">
                        for <strong className="font-medium text-slate-700">“{job.document.title}”</strong>
                      </span>
                    )}
                    <Badge tone={isCompleted ? 'green' : isFailed ? 'red' : isQueued ? 'slate' : 'indigo'}>
                      {isQueued ? 'Queued' : isRunning ? 'Running' : isCompleted ? 'Ready' : 'Failed'}
                    </Badge>
                  </div>

                  <div className="mt-1 flex items-center gap-3">
                    <span className="truncate text-[11px] text-slate-500">{stage}</span>
                    {(isRunning || isQueued) && percent != null && (
                      <div className="w-24 shrink-0 sm:w-32">
                        <ProgressBar value={percent} max={100} tone="indigo" />
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                {job.documentId && (
                  <Button
                    size="sm"
                    variant="subtle"
                    className="!h-7 !px-2.5 !text-xs"
                    onClick={handleNavigate}
                  >
                    <ExternalLink aria-hidden className="size-3" />
                    {isCompleted ? 'View result' : 'Open document'}
                  </Button>
                )}

                {(isRunning || isQueued) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="!h-7 !px-2 !text-xs text-slate-400 hover:text-rose-600"
                    disabled={isCancelling}
                    onClick={() => cancelJob(job.id)}
                    title="Cancel generation"
                  >
                    Cancel
                  </Button>
                )}

                {(isCompleted || isFailed) && (
                  <button
                    onClick={() => setDismissedCompleted((prev) => new Set(prev).add(job.id))}
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                    title="Dismiss notification"
                    aria-label="Dismiss"
                  >
                    <X aria-hidden className="size-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
//
