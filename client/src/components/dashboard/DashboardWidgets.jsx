import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowRight, ArrowUpRight, FileText, ListChecks } from 'lucide-react';
import { Badge, Card } from '../ui.jsx';
import { DOC_TYPE_META, formatDate } from '../../lib/format.js';

/* Dashboard-only building blocks. They reuse the shared Card/Badge but add no
   styles to them, so other pages are unaffected. */

/** Section card with a consistent header row. */
export function Panel({ title, description, action, className, children }) {
  return (
    <Card className={clsx('flex flex-col', className)}>
      <div className="flex items-start justify-between gap-3 px-5 pb-1 pt-5">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
          {description && <p className="mt-0.5 text-xs text-slate-500">{description}</p>}
        </div>
        {action}
      </div>
      <div className="flex-1 px-5 pb-5 pt-4">{children}</div>
    </Card>
  );
}

export function PanelLink({ to, children }) {
  return (
    <Link
      to={to}
      className="inline-flex shrink-0 items-center gap-1 rounded-md text-xs font-medium text-indigo-600 transition-colors hover:text-indigo-500"
    >
      {children} <ArrowRight aria-hidden className="size-3.5" />
    </Link>
  );
}

/** Key metric tile. The whole tile is a link to the page with the details. */
export function StatTile({ to, icon: Icon, label, value, detail, highlight = false }) {
  return (
    <Link
      to={to}
      className={clsx(
        'group relative flex flex-col rounded-xl border p-4 transition-all duration-150',
        'hover:-translate-y-px hover:shadow-md focus-visible:outline-2',
        highlight
          ? 'border-indigo-300 bg-indigo-50 hover:border-indigo-400'
          : 'border-slate-200 bg-white hover:border-slate-300'
      )}
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        <span className={clsx('grid size-8 place-items-center rounded-lg', highlight ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-500')}>
          <Icon aria-hidden className="size-4" />
        </span>
      </div>
      <div className="mt-3 text-2xl font-semibold tracking-tight tabular-nums text-slate-900">{value}</div>
      <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-500">
        <span className="truncate">{detail}</span>
        <ArrowUpRight aria-hidden className="size-3.5 shrink-0 text-slate-300 transition-colors group-hover:text-slate-500" />
      </div>
    </Link>
  );
}

export function StatTileSkeleton() {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4" aria-hidden>
      <div className="h-3 w-20 animate-pulse rounded bg-slate-100" />
      <div className="mt-4 h-6 w-14 animate-pulse rounded bg-slate-100" />
      <div className="mt-2 h-3 w-28 animate-pulse rounded bg-slate-100" />
    </div>
  );
}

/** One quick-action row (keeps the three original Dashboard shortcuts). */
export function QuickAction({ to, icon: Icon, title, description }) {
  return (
    <Link
      to={to}
      className="group flex items-start gap-3 rounded-lg border border-transparent p-3 transition-colors hover:border-slate-200 hover:bg-slate-50"
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-indigo-50 text-indigo-600">
        <Icon aria-hidden className="size-[18px]" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1 text-sm font-medium text-slate-900">
          {title}
          <ArrowRight aria-hidden className="size-3.5 text-slate-400 transition-transform group-hover:translate-x-0.5" />
        </span>
        <span className="mt-0.5 block text-xs leading-relaxed text-slate-500">{description}</span>
      </span>
    </Link>
  );
}

const STATUS_META = {
  PENDING: { label: 'Queued', tone: 'slate' },
  PROCESSING: { label: 'Processing', tone: 'indigo' },
  READY: { label: 'Ready', tone: 'green' },
  NEEDS_OCR: { label: 'Needs OCR', tone: 'amber' },
  FAILED: { label: 'Failed', tone: 'red' },
};

export function RecentDocuments({ documents }) {
  if (documents.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-6 text-center">
        <span className="grid size-10 place-items-center rounded-full bg-slate-100 text-slate-400"><FileText aria-hidden className="size-5" /></span>
        <p className="text-sm font-medium text-slate-900">No documents yet</p>
        <p className="max-w-xs text-xs text-slate-500">Upload notes, slides or a textbook chapter to start generating study material.</p>
        <Link to="/library" className="mt-1 text-xs font-medium text-indigo-600 hover:text-indigo-500">Go to Library</Link>
      </div>
    );
  }
  return (
    <ul className="-mx-2 divide-y divide-slate-100">
      {documents.map((doc) => {
        const type = DOC_TYPE_META[doc.fileExt];
        const status = STATUS_META[doc.status] ?? STATUS_META.PENDING;
        return (
          <li key={doc.id}>
            <Link to={`/library/${doc.id}`} className="flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-slate-50">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-slate-100">
                <FileText aria-hidden className={clsx('size-4', type?.color ?? 'text-slate-500')} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-900">{doc.title}</span>
                <span className="block truncate text-xs text-slate-500">
                  {type?.label ?? doc.fileExt?.toUpperCase()}
                  {doc.subject?.name ? ` · ${doc.subject.name}` : ''} · {formatDate(doc.createdAt)}
                </span>
              </span>
              <Badge tone={status.tone}>{status.label}</Badge>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function scoreTone(score) {
  if (score >= 80) return { ring: 'text-emerald-500', text: 'text-emerald-700' };
  if (score >= 50) return { ring: 'text-amber-500', text: 'text-amber-700' };
  return { ring: 'text-rose-500', text: 'text-rose-700' };
}

/** Small circular gauge for a 0–100 score. */
function ScoreRing({ score }) {
  const r = 15;
  const c = 2 * Math.PI * r;
  const tone = scoreTone(score);
  return (
    <span className="relative grid size-10 shrink-0 place-items-center">
      <svg viewBox="0 0 36 36" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="18" cy="18" r={r} fill="none" strokeWidth="3" className="stroke-slate-100" />
        <circle
          cx="18" cy="18" r={r} fill="none" strokeWidth="3" strokeLinecap="round"
          stroke="currentColor" className={tone.ring}
          strokeDasharray={c} strokeDashoffset={c - (Math.max(0, Math.min(100, score)) / 100) * c}
        />
      </svg>
      <span className={clsx('text-[11px] font-semibold tabular-nums', tone.text)}>{Math.round(score)}</span>
    </span>
  );
}

export function RecentQuizzes({ attempts }) {
  if (attempts.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-6 text-center">
        <span className="grid size-10 place-items-center rounded-full bg-slate-100 text-slate-400"><ListChecks aria-hidden className="size-5" /></span>
        <p className="text-sm font-medium text-slate-900">No quiz attempts yet</p>
        <p className="max-w-xs text-xs text-slate-500">Generate a quiz from any document — your scores will appear here.</p>
      </div>
    );
  }
  return (
    <ul className="-mx-2 divide-y divide-slate-100">
      {attempts.map((a) => {
        const body = (
          <>
            <ScoreRing score={a.score} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-slate-900">{a.quiz.title}</span>
              <span className="block text-xs text-slate-500">
                {a.correctCount}/{a.totalQuestions} correct · {formatDate(a.finishedAt)}
              </span>
            </span>
          </>
        );
        return (
          <li key={a.id}>
            {a.quiz.documentId ? (
              <Link
                to={`/documents/${a.quiz.documentId}?tab=quiz&quiz=${a.quiz.id}&attempt=${a.id}`}
                className="flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-slate-50"
                aria-label={`Review quiz ${a.quiz.title}, score ${Math.round(a.score)}%`}
              >
                {body}
              </Link>
            ) : (
              <div className="flex items-center gap-3 px-2 py-2.5">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
