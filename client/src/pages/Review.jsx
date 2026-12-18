import { useMemo, useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams, Link } from 'react-router-dom';
import {
  Brain, Layers, RotateCcw, CheckCircle2, PartyPopper, Eye, ArrowRight, ChevronRight,
} from 'lucide-react';
import { api, ApiError } from '../api.js';
import PageShell from '../components/PageShell.jsx';
import {
  Card, Button, Badge, Spinner, ErrorState, EmptyState, ProgressBar,
} from '../components/ui.jsx';
import clsx from 'clsx';

export const RATINGS = [
  { value: 'AGAIN', label: 'Again', sublabel: '10m relearn', className: 'border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 hover:border-rose-300' },
  { value: 'HARD', label: 'Hard', sublabel: 'Tough recall', className: 'border border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 hover:border-amber-300' },
  { value: 'GOOD', label: 'Known', sublabel: 'Good recall', className: 'border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 hover:border-emerald-300' },
  { value: 'EASY', label: 'Easy', sublabel: 'Instant recall', className: 'border border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100 hover:border-sky-300' },
];

export function ReviewSession({ deckId, onExit }) {
  const queryClient = useQueryClient();
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [results, setResults] = useState({ AGAIN: 0, HARD: 0, GOOD: 0, EASY: 0 });

  const queue = useQuery({
    queryKey: ['review-queue', deckId ?? 'all'],
    queryFn: () => api.get(`/review/queue${deckId ? `?deckId=${deckId}` : ''}`),
  });

  const deckQuery = useQuery({
    queryKey: ['deck', deckId],
    queryFn: () => api.get(`/decks/${deckId}`),
    enabled: Boolean(deckId),
  });

  const answer = useMutation({
    mutationFn: ({ cardId, rating }) => api.post('/review/answer', { cardId, rating }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['due-count'] });
      queryClient.invalidateQueries({ queryKey: ['decks'] });
      if (deckId) queryClient.invalidateQueries({ queryKey: ['deck', deckId] });
    },
  });

  // Use due queue cards if available; if reviewing a specific deck with 0 due cards, allow reviewing ahead with all deck cards
  const queueCards = queue.data?.cards ?? [];
  const deckCards = deckQuery.data?.deck?.cards ?? [];
  const cards = queueCards.length > 0 ? queueCards : (deckId ? deckCards : []);

  const current = cards[index];
  const finished = (queue.status === 'success' || deckQuery.status === 'success') && cards.length > 0 && index >= cards.length;
  const totalResults = results.AGAIN + results.HARD + results.GOOD + results.EASY;

  const rate = (rating) => {
    if (!current || answer.isPending) return;
    answer.mutate(
      { cardId: current.id, rating },
      {
        onSuccess: () => {
          setResults((r) => ({ ...r, [rating]: r[rating] + 1 }));
          setFlipped(false);
          setIndex((i) => i + 1);
        },
      }
    );
  };

  useEffect(() => {
    if (finished || !current) return;
    const onKey = (e) => {
      if (['INPUT', 'TEXTAREA'].includes(e.target?.tagName)) return;
      if (e.key === ' ' || e.key === 'Enter') {
        if (!flipped) {
          e.preventDefault();
          setFlipped(true);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onExit();
      } else if (flipped) {
        if (e.key === '1') rate('AGAIN');
        else if (e.key === '2') rate('HARD');
        else if (e.key === '3') rate('GOOD');
        else if (e.key === '4') rate('EASY');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [flipped, finished, current, answer.isPending]);

  if (queue.status === 'pending' || (deckId && deckQuery.status === 'pending' && queueCards.length === 0)) {
    return <Spinner label="Loading your flashcards…" />;
  }

  if (queue.status === 'error') {
    return <ErrorState error={queue.error} onRetry={queue.refetch} />;
  }

  if (cards.length === 0) {
    return (
      <Card className="mx-auto max-w-lg p-8 text-center">
        <CheckCircle2 aria-hidden className="mx-auto size-10 text-emerald-500" />
        <h2 className="mt-3 text-lg font-bold text-slate-900">
          {deckId ? 'No cards due in this deck' : 'All caught up!'}
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          {deckId
            ? 'There are no cards in this deck waiting for review right now.'
            : 'You have no flashcards due across any of your decks right now.'}
        </p>
        <div className="mt-6 flex justify-center gap-2">
          <Button onClick={onExit}>Return to decks</Button>
        </div>
      </Card>
    );
  }

  if (finished) {
    return (
      <Card className="mx-auto max-w-lg p-8 text-center">
        <PartyPopper aria-hidden className="mx-auto size-10 text-emerald-500" />
        <h2 className="mt-3 text-lg font-bold text-slate-900">Session complete</h2>
        <p className="mt-1 text-sm text-slate-500">You reviewed {totalResults} card{totalResults === 1 ? '' : 's'}.</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {RATINGS.map((r) =>
            results[r.value] > 0 ? (
              <Badge key={r.value} tone="slate">{r.label}: {results[r.value]}</Badge>
            ) : null
          )}
        </div>
        <div className="mt-6 flex justify-center gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setIndex(0);
              setFlipped(false);
              setResults({ AGAIN: 0, HARD: 0, GOOD: 0, EASY: 0 });
              queue.refetch();
              if (deckId) deckQuery.refetch();
            }}
          >
            <RotateCcw aria-hidden className="size-4" /> Review again
          </Button>
          <Button onClick={onExit}>Done</Button>
        </div>
      </Card>
    );
  }

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-4 flex items-center gap-3">
        <div className="flex-1">
          <div className="mb-1.5 flex justify-between text-xs text-slate-500">
            <span>{deckQuery.data?.deck?.name ? deckQuery.data.deck.name : (deckId ? 'Deck review' : 'All decks')}</span>
            <span className="font-semibold text-slate-700">Card {index + 1} of {cards.length}</span>
          </div>
          <ProgressBar value={index + 1} max={cards.length} tone="indigo" />
        </div>
        <Button variant="ghost" size="sm" onClick={onExit}>Exit</Button>
      </div>

      <div className="rounded-2xl border-2 border-slate-200 bg-white p-6 sm:p-8 shadow-xs transition-colors">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="rounded-md bg-indigo-50 px-2.5 py-0.5 text-xs font-bold uppercase tracking-wider text-indigo-700">
              Question
            </span>
            {current.deckName && !deckId && (
              <span className="text-xs text-slate-400 truncate max-w-48">{current.deckName}</span>
            )}
          </div>
          <div className="max-h-60 overflow-y-auto px-1 py-2 text-base sm:text-lg font-medium leading-relaxed text-slate-900 break-words">
            {current.front}
          </div>
        </div>

        {!flipped ? (
          <div className="mt-8 flex flex-col items-center justify-center border-t border-slate-100 pt-6">
            <Button
              size="lg"
              className="w-full sm:w-auto min-w-44 shadow-sm font-semibold gap-2"
              onClick={() => setFlipped(true)}
            >
              <Eye aria-hidden className="size-4" /> Show answer
            </Button>
            <span className="mt-2 text-xs text-slate-400">Click or press Space</span>
          </div>
        ) : (
          <div className="mt-6 space-y-4 border-t border-slate-100 pt-5">
            <div className="flex items-center gap-2">
              <span className="rounded-md bg-emerald-50 px-2.5 py-0.5 text-xs font-bold uppercase tracking-wider text-emerald-700">
                Answer
              </span>
            </div>
            {/* Scrollable container prevents text overflow on smaller screens */}
            <div className="max-h-64 sm:max-h-80 overflow-y-auto rounded-xl bg-slate-50/80 p-4 text-sm sm:text-base text-slate-700 leading-relaxed break-words whitespace-pre-wrap border border-slate-100">
              {current.back}
            </div>

            <div className="pt-2">
              <p className="mb-2 text-center text-xs font-medium text-slate-500">
                Rate your recall to schedule next review:
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {RATINGS.map((r) => (
                  <button
                    key={r.value}
                    onClick={() => rate(r.value)}
                    disabled={answer.isPending}
                    className={clsx(
                      'flex flex-col items-center justify-center rounded-xl py-2.5 px-3 transition-all cursor-pointer disabled:opacity-50 active:scale-95',
                      r.className
                    )}
                  >
                    <span className="text-sm font-semibold">{r.label}</span>
                    <span className="text-[11px] opacity-75">{r.sublabel}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="mt-3 flex items-center justify-between text-xs text-slate-500 px-1">
        <button
          onClick={() => {
            if (index > 0) {
              setIndex((i) => i - 1);
              setFlipped(false);
            }
          }}
          disabled={index === 0}
          className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-indigo-600 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
        >
          Previous card
        </button>
        <span>
          {cards.length - (index + 1)} card{cards.length - (index + 1) === 1 ? '' : 's'} remaining
        </span>
        <button
          onClick={() => {
            if (index < cards.length - 1) {
              setIndex((i) => i + 1);
              setFlipped(false);
            }
          }}
          disabled={index >= cards.length - 1}
          className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-indigo-600 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
        >
          Next card
        </button>
      </div>
    </div>
  );
}

export default function Review() {
  const [params, setParams] = useSearchParams();
  const deckId = params.get('deckId');
  const [sessionActive, setSessionActive] = useState(Boolean(deckId));

  useEffect(() => {
    if (deckId) {
      setSessionActive(true);
    }
  }, [deckId]);

  const decks = useQuery({ queryKey: ['decks'], queryFn: () => api.get('/decks') });
  const dueCount = useQuery({
    queryKey: ['due-count'],
    queryFn: () => api.get('/decks/due/count'),
    refetchInterval: 60_000,
  });

  const totalDue = dueCount.data?.count ?? 0;
  const activeDeck = useMemo(
    () => decks.data?.decks.find((d) => d.id === deckId),
    [decks.data, deckId]
  );

  if (sessionActive) {
    return (
      <PageShell title="Review session">
        <ReviewSession
          deckId={deckId}
          onExit={() => {
            setSessionActive(false);
            setParams({});
          }}
        />
      </PageShell>
    );
  }

  return (
    <PageShell
      tour="review-header"
      title="Review"
      description="Spaced repetition keeps your memory sharp"
      actions={
        totalDue > 0 && (
          <Button onClick={() => setSessionActive(true)}>
            <Brain aria-hidden className="size-4" /> Start review ({totalDue} due)
          </Button>
        )
      }
    >
      {decks.status === 'pending' && <Spinner label="Loading decks…" />}
      {decks.status === 'error' && <ErrorState error={decks.error} onRetry={decks.refetch} />}
      {decks.status === 'success' && (
        decks.data.decks.length === 0 ? (
          <Card data-tour="review-decks">
            <EmptyState
              icon={Layers}
              title="No decks yet"
              description="Generate flashcards from a document, then review them here with spaced repetition."
              action={
                <Link to="/library">
                  <Button>
                    <ArrowRight aria-hidden className="size-4" /> Go to library
                  </Button>
                </Link>
              }
            />
          </Card>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-tour="review-decks">
            {decks.data.decks.map((deck) => (
              <Card key={deck.id} className="flex flex-col p-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold text-slate-900">{deck.name}</h3>
                    <p className="mt-0.5 truncate text-xs text-slate-400">
                      {deck.document?.title ? `from ${deck.document.title}` : 'Standalone deck'}
                    </p>
                  </div>
                  {deck.dueCount > 0 && <Badge tone="amber">{deck.dueCount} due</Badge>}
                </div>
                <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-400">
                  <Badge tone="slate">{deck._count.cards} cards</Badge>
                  {deck.subject && (
                    <Badge>
                      <span className="size-1.5 rounded-full" style={{ backgroundColor: deck.subject.color ?? '#94a3b8' }} />
                      {deck.subject.name}
                    </Badge>
                  )}
                </div>
                <div className="mt-4 flex flex-1 items-end">
                  <Button
                    size="sm"
                    variant={deck.dueCount > 0 ? 'primary' : 'secondary'}
                    className="w-full"
                    onClick={() => {
                      setParams({ deckId: deck.id });
                      setSessionActive(true);
                    }}
                  >
                    <Brain aria-hidden className="size-4" />
                    {deck.dueCount > 0 ? `Review ${deck.dueCount} due` : 'Review ahead'}
                    <ChevronRight aria-hidden className="size-4" />
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        )
      )}
      {totalDue === 0 && decks.status === 'success' && decks.data.decks.length > 0 && (
        <p className="mt-6 flex items-center justify-center gap-2 text-center text-sm text-slate-400">
          <CheckCircle2 aria-hidden className="size-4 text-emerald-500" />
          Nothing due right now — come back later or review a deck ahead of schedule.
        </p>
      )}
    </PageShell>
  );
}
//
