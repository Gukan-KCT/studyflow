import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import {
  ArrowRight, BookOpen, Brain, ChevronDown, CircleCheck, FileUp, Layers, ListChecks, MessageSquare, Route, ScrollText, Trophy,
} from 'lucide-react';

const TYPES = {
  DOCUMENT_ADDED: { label: 'Document added', icon: FileUp, tone: 'sky', group: 'documents', open: 'Open document' },
  SUMMARY_GENERATED: { label: 'Summary generated', icon: ScrollText, tone: 'accent', group: 'documents', open: 'Read summary' },
  STUDY_GUIDE_GENERATED: { label: 'Study guide ready', icon: BookOpen, tone: 'accent', group: 'documents', open: 'Open study guide' },
  FLASHCARDS_GENERATED: { label: 'Flashcards created', icon: Layers, tone: 'accent', group: 'reviews', open: 'Open flashcards' },
  CARDS_REVIEWED: { label: 'Flashcard review', icon: Brain, tone: 'accent', group: 'reviews', open: 'Go to review' },
  QUIZ_COMPLETED: { label: 'Quiz completed', icon: ListChecks, tone: 'score', group: 'quizzes', open: 'View result' },
  TUTOR_SESSION: { label: 'AI tutor session', icon: MessageSquare, tone: 'sky', group: 'tutor', open: 'Continue conversation' },
  TASK_COMPLETED: { label: 'Task completed', icon: CircleCheck, tone: 'emerald', group: 'milestones', open: null },
  MILESTONE: { label: 'Milestone', icon: Trophy, tone: 'amber', group: 'milestones', open: 'See progress' },
};

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'documents', label: 'Documents' },
  { value: 'reviews', label: 'Flashcards' },
  { value: 'quizzes', label: 'Quizzes' },
  { value: 'tutor', label: 'Tutor' },
  { value: 'milestones', label: 'Milestones' },
];

const TONES = {
  accent: 'bg-indigo-600 text-white ring-indigo-200',
  sky: 'bg-sky-500 text-white ring-sky-200',
  emerald: 'bg-emerald-500 text-white ring-emerald-200',
  amber: 'bg-amber-500 text-white ring-amber-200',
  rose: 'bg-rose-500 text-white ring-rose-200',
};

const SCORE_TEXT = { emerald: 'text-emerald-600', amber: 'text-amber-600', rose: 'text-rose-600' };
const SCORE_BAR = { emerald: 'bg-emerald-500', amber: 'bg-amber-500', rose: 'bg-rose-500' };

function scoreTone(score) {
  if (score >= 80) return 'emerald';
  if (score >= 50) return 'amber';
  return 'rose';
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

function dayLabel(date, now = new Date()) {
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((startOf(now) - startOf(date)) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return dayFmt.format(date);
}

function Detail({ event }) {
  const d = event.detail ?? {};
  switch (event.type) {
    case 'QUIZ_COMPLETED': {
      const tone = scoreTone(d.score ?? 0);
      return (
        <div className="space-y-2">
          <div className="flex items-baseline justify-between text-xs text-slate-500">
            <span>{d.correctCount}/{d.totalQuestions} answers correct</span>
            <span className={clsx('text-sm font-semibold tabular-nums', SCORE_TEXT[tone])}>{Math.round(d.score ?? 0)}%</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
            <div className={clsx('sfd-bar h-full rounded-full', SCORE_BAR[tone])} style={{ width: `${Math.max(2, d.score ?? 0)}%` }} />
          </div>
        </div>
      );
    }
    case 'CARDS_REVIEWED': {
      const r = d.ratings ?? {};
      const parts = [
        ['Again', r.AGAIN, 'bg-rose-500'], ['Hard', r.HARD, 'bg-amber-500'], ['Good', r.GOOD, 'bg-indigo-500'], ['Easy', r.EASY, 'bg-emerald-500'],
      ];
      return (
        <div className="space-y-2">
          <div className="flex h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
            {parts.map(([label, n, color]) => n > 0 && <div key={label} className={color} style={{ width: `${(n / d.count) * 100}%` }} />)}
          </div>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500">
            {parts.map(([label, n, color]) => (
              <li key={label} className="flex items-center gap-1.5"><span className={clsx('size-2 rounded-full', color)} />{label} <span className="tabular-nums text-slate-700">{n ?? 0}</span></li>
            ))}
          </ul>
          {d.decks?.length > 0 && <p className="text-xs text-slate-500">Decks: {d.decks.join(', ')}</p>}
        </div>
      );
    }
    case 'DOCUMENT_ADDED': {
      const status = { READY: 'Ready to study', PROCESSING: 'Processing', PENDING: 'Queued', NEEDS_OCR: 'Needs OCR — no readable text', FAILED: 'Processing failed' }[d.status] ?? d.status;
      return (
        <p className="text-xs text-slate-500">
          {d.fileExt?.toUpperCase()}{d.pageCount ? ` · ${d.pageCount} ${d.fileExt === 'pptx' ? 'slides' : 'pages'}` : ''} · {status}
        </p>
      );
    }
    case 'SUMMARY_GENERATED':
      return <p className="text-xs text-slate-500">{d.kind} summary, grounded in this document.</p>;
    case 'TUTOR_SESSION':
      return <p className="text-xs text-slate-500">{d.answers} answer{d.answers === 1 ? '' : 's'} from the AI tutor, with page citations.</p>;
    case 'TASK_COMPLETED':
      return <p className="text-xs text-slate-500">{d.mode === 'AUTO' ? `Completed automatically after reaching the target of ${d.target}.` : 'Marked as done.'}</p>;
    case 'MILESTONE':
      return <p className="text-xs text-slate-500">Counted from your real {d.kind === 'reviews' ? 'flashcard reviews' : 'completed quizzes'}.</p>;
    default:
      return <p className="text-xs text-slate-500">Generated from this document.</p>;
  }
}

function TimelineEvent({ event, index, recent }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const meta = TYPES[event.type] ?? TYPES.MILESTONE;
  const tone = meta.tone === 'score' ? scoreTone(event.detail?.score ?? 0) : meta.tone;
  const Icon = meta.icon;
  const at = new Date(event.at);
  const delay = { '--sfd-delay': `${Math.min(index, 12) * 55}ms` };

  return (
    <li className="relative pl-11">
      <span
        aria-hidden
        style={delay}
        className={clsx(
          'sfd-node absolute left-0 top-2.5 grid size-8 place-items-center rounded-full ring-4',
          TONES[tone],
          recent && 'sfd-node-recent'
        )}
      >
        <Icon className="size-4" />
      </span>
      <div
        style={delay}
        className={clsx(
          'sfd-enter rounded-xl border bg-white transition-[border-color,box-shadow] duration-200',
          open ? 'border-slate-300 shadow-sm' : 'border-slate-200 hover:border-slate-300 hover:shadow-sm'
        )}
      >
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={panelId}
          className="flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-indigo-500"
        >
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-slate-500">
              {meta.label}
              {recent && <span className="rounded-full bg-indigo-100 px-1.5 py-px text-[10px] font-semibold normal-case tracking-normal text-indigo-700">New</span>}
            </span>
            <span className="mt-0.5 block truncate text-sm font-medium text-slate-900">{event.title}</span>
          </span>
          {event.type === 'QUIZ_COMPLETED' && (
            <span className={clsx('text-sm font-semibold tabular-nums', SCORE_TEXT[tone])}>{Math.round(event.detail?.score ?? 0)}%</span>
          )}
          <time dateTime={event.at} className="shrink-0 text-xs tabular-nums text-slate-400">{timeFmt.format(at)}</time>
          <ChevronDown aria-hidden className={clsx('size-4 shrink-0 text-slate-400 transition-transform duration-200', open && 'rotate-180')} />
        </button>
        <div id={panelId} className="sfd-collapse" data-open={open} inert={!open}>
          <div>
            <div className="flex flex-wrap items-end justify-between gap-3 border-t border-slate-100 px-3.5 pb-3 pt-2.5">
              <div className="min-w-0 flex-1"><Detail event={event} /></div>
              {event.href && meta.open && (
                <Link
                  to={event.href}
                  className="inline-flex items-center gap-1 rounded-md text-xs font-medium text-indigo-600 hover:text-indigo-500"
                >
                  {meta.open} <ArrowRight aria-hidden className="size-3.5" />
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}

export function TimelineSkeleton() {
  return (
    <div className="space-y-4" aria-hidden>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex items-center gap-3">
          <div className="sfd-skeleton size-8 rounded-full" />
          <div className="sfd-skeleton h-14 flex-1 rounded-xl" />
        </div>
      ))}
    </div>
  );
}

const PAGE = 8;
// Activities visible at once in the scroll area; the rest are a scroll away.
const VISIBLE = 4;

/** Vertical, day-grouped timeline of real learning activity. */
export default function JourneyTimeline({ events, windowDays }) {
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(PAGE);
  const scrollRef = useRef(null);
  const sentinelRef = useRef(null);
  const [fitHeight, setFitHeight] = useState(null);
  const now = Date.now();

  const filtered = useMemo(
    () => (filter === 'all' ? events : events.filter((e) => (TYPES[e.type]?.group ?? 'milestones') === filter)),
    [events, filter]
  );
  const shown = filtered.slice(0, limit);
  const groups = useMemo(() => {
    const out = [];
    for (const e of shown) {
      const label = dayLabel(new Date(e.at));
      if (out.at(-1)?.label !== label) out.push({ label, items: [] });
      out.at(-1).items.push(e);
    }
    return out;
  }, [shown]);

  const hasMore = filtered.length > limit;

  // The activity list scrolls inside the panel. Older entries are rendered a
  // page at a time as the reader nears the end of the list, so the full
  // history is never put on screen at once.
  useEffect(() => {
    const root = scrollRef.current;
    const sentinel = sentinelRef.current;
    if (!hasMore || !root || !sentinel || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setLimit((l) => l + PAGE);
      },
      { root, rootMargin: '0px 0px 160px 0px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, limit, filter]);

  // Size the scroll area to the first four activities as laid out (collapsed
  // cards, their day headings and the spacing between them), so four are
  // visible at a time on any screen width. Offsets ignore the cards' entry
  // animation; opened details are left out so the panel does not jump when a
  // card is expanded. Re-measured when the list or the panel width changes.
  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!root) return undefined;
    const measure = () => {
      const items = root.querySelectorAll('ol > li');
      if (items.length <= VISIBLE) return setFitHeight(null); // short lists keep their natural height
      const last = items[VISIBLE - 1];
      let bottom = last.offsetHeight;
      for (let el = last; el && el !== root; el = el.offsetParent) bottom += el.offsetTop;
      for (const li of [...items].slice(0, VISIBLE)) bottom -= li.querySelector('.sfd-collapse')?.offsetHeight ?? 0;
      bottom += parseFloat(getComputedStyle(root).paddingBottom) || 0;
      setFitHeight(bottom > 0 ? Math.ceil(bottom) : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [filter, events, limit]);

  const showLess = () => {
    setLimit(PAGE);
    scrollRef.current?.scrollTo?.({ top: 0 });
  };

  if (events.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-10 text-center">
        <span className="grid size-12 place-items-center rounded-full bg-indigo-50 text-indigo-600"><Route aria-hidden className="size-6" /></span>
        <p className="text-sm font-medium text-slate-900">Your learning journey starts here</p>
        <p className="max-w-sm text-xs leading-relaxed text-slate-500">
          Upload a document, review flashcards or take a quiz — every real study step will appear on this timeline.
        </p>
        <Link to="/library" className="mt-1 text-xs font-medium text-indigo-600 hover:text-indigo-500">Upload a document</Link>
      </div>
    );
  }

  let index = 0;
  return (
    <div>
      <div role="group" aria-label="Filter timeline" className="-mt-1 mb-4 flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={filter === f.value}
            onClick={() => { setFilter(f.value); setLimit(PAGE); scrollRef.current?.scrollTo?.({ top: 0 }); }}
            className={clsx(
              'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
              filter === f.value
                ? 'border-indigo-600 bg-indigo-600 text-white'
                : 'border-slate-200 text-slate-600 hover:border-slate-300 hover:text-slate-900'
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* The one scroll area of the panel: the title and filters above stay put.
          Height follows the viewport with a usable minimum; the negative
          margins give node glows and card shadows room without clipping.
          overscroll-y-auto keeps native scroll chaining: once the list reaches
          its top or bottom, the wheel, trackpad or touch scroll carries on
          with the Dashboard page (no wheel handlers, no scroll lock).
          Once measured, the height fits four activities (capped at 75vh on
          short screens); the class height is the fallback before layout. */}
      <div
        ref={scrollRef}
        role="region"
        aria-label="Learning journey activity"
        style={fitHeight ? { maxHeight: `min(${fitHeight}px, 75vh)` } : undefined}
        className="relative -mb-1 -ml-2.5 -mr-3 max-h-[clamp(18rem,60vh,34rem)] overflow-y-auto overflow-x-hidden overscroll-y-auto pb-1 pl-2.5 pr-3 pt-1"
      >
      {filtered.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">No activity of this kind in the last {windowDays} days.</p>
      ) : (
        <div className="relative" key={filter}>
          {/* Spine: a faint track with the accent line drawn over it */}
          <div aria-hidden className="absolute bottom-3 left-[15px] top-3 w-0.5 rounded-full bg-slate-200" />
          <div aria-hidden className="sfd-spine absolute bottom-3 left-[15px] top-3 w-0.5 rounded-full bg-gradient-to-b from-indigo-500 via-indigo-400 to-sky-400" />
          <div className="relative space-y-5">
            {groups.map((g) => (
              <section key={g.label} aria-label={g.label}>
                <h3 className="mb-2 pl-11 text-xs font-semibold text-slate-500">{g.label}</h3>
                <ol className="space-y-2.5">
                  {g.items.map((e) => (
                    <TimelineEvent key={e.id} event={e} index={index++} recent={now - new Date(e.at).getTime() < 86_400_000} />
                  ))}
                </ol>
              </section>
            ))}
          </div>
        </div>
      )}

      {(hasMore || limit > PAGE) && (
        <div ref={sentinelRef} className="mt-4 flex gap-4 pl-11">
          {hasMore && (
            <button
              type="button"
              onClick={() => setLimit((l) => l + PAGE)}
              className="text-xs font-medium text-indigo-600 hover:text-indigo-500"
            >
              Show earlier activity ({filtered.length - limit} more)
            </button>
          )}
          {limit > PAGE && (
            <button
              type="button"
              onClick={showLess}
              className="text-xs font-medium text-slate-500 hover:text-slate-700"
            >
              Show less
            </button>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
