import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { AlignLeft, FileStack, RefreshCw, Loader2, Sparkles } from 'lucide-react';
import { api, ApiError } from '../api.js';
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
      <MarkdownLite content={summary.content} />
      <p className="mt-4 text-xs text-slate-400">
        Generated {new Date(summary.updatedAt).toLocaleString()} · saved automatically
      </p>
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
        {generating ? 'Generating…' : 'Resume generation'}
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
        {generating ? 'Generating…' : `Generate ${meta.title.toLowerCase()}`}
      </Button>
      <p className="mt-3 text-xs text-slate-400">
        Uses your configured AI model. Large documents are summarized in batches.
      </p>
    </Card>
  );
}

export default function SummariesTab({ document }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [failedStage, setFailedStage] = useState(null);

  const summariesQuery = useQuery({
    queryKey: ['summaries', document.id],
    queryFn: () => api.get(`/documents/${document.id}/summaries`),
  });

  const generate = useMutation({
    mutationFn: (kind) =>
      api.post(`/documents/${document.id}/summaries/generate`, { kind }, { timeoutMs: 300_000 }),
    onSuccess: () => {
      setError('');
      setFailedStage(null);
      queryClient.invalidateQueries({ queryKey: ['summaries', document.id] });
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : 'Summary generation failed');
      setFailedStage(err instanceof ApiError ? err.stage ?? null : null);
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
  const savedKinds = new Set(saved.map((s) => s.kind));
  const busyKind = generate.isPending ? generate.variables : null;

  return (
    <div className="space-y-4">
      {error && (
        <div role="alert" className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
          {failedStage && <span className="block text-xs opacity-80">Failed while: {failedStage}.</span>}
          <span className="block text-xs opacity-80">
            Completed batches are saved — generating again resumes instead of restarting.
          </span>
          <Button variant="ghost" size="sm" className="mt-1" onClick={() => setError('')}>
            Dismiss
          </Button>
        </div>
      )}

      {generate.isPending && (
        <Card className="border-indigo-200 bg-indigo-50/50 p-4">
          <div className="flex items-center gap-3">
            <Loader2 aria-hidden className="size-5 animate-spin text-indigo-500" />
            <div className="text-sm">
              <span className="font-medium text-indigo-900">
                Generating {busyKind === 'COMPACT' ? 'compact' : 'detailed'} summary…
              </span>
              <span className="text-indigo-700"> This can take up to a minute for large documents.</span>
            </div>
          </div>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {KINDS.map((meta) => {
          const existing = saved.find((s) => s.kind === meta.kind && s.content != null);
          // Interrupted detailed run: content is null, progress carries state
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

      {saved.length === 0 && !generate.isPending && (
        <p className="text-center text-xs text-slate-400">
          Saved summaries are reused across sessions until you regenerate them.
        </p>
      )}
      {savedKinds.size > 0 && saved.length > 0 && null}
    </div>
  );
}
