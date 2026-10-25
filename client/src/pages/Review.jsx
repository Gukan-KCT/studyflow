import { useMemo, useState } from 'react';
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

const RATINGS = [
  { value: 'AGAIN', label: 'Again', className: 'bg-rose-100 text-rose-700 hover:bg-rose-200' },
  { value: 'HARD', label: 'Hard', className: 'bg-amber-100 text-amber-700 hover:bg-amber-200' },
  { value: 'GOOD', label: 'Good', className: 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200' },
  { value: 'EASY', label: 'Easy', className: 'bg-sky-100 text-sky-700 hover:bg-sky-200' },
];

function ReviewSession({ deckId, onExit }) {
  const queryClient = useQueryClient();
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [results, setResults] = useState({ AGAIN: 0, HARD: 0, GOOD: 0, EASY: 0 });

  const queue = useQuery({
    queryKey: ['review-queue', deckId ?? 'all'],
    queryFn: () => api.get(`/review/queue${deckId ? `?deckId=${deckId}` : ''}`),
  });

  const answer = useMutation({
    mutationFn: ({ cardId, rating }) => api.post('/review/answer', { cardId, rating }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['due-count'] }),
  });

  const cards = queue.data?.cards ?? [];

  const current = cards[index];
  const finished = queue.status === 'success' && index >= cards.length;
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

  if (queue.status === 'pending') return <Spinner label="Loading your queue…" />;
  if (queue.status === 'error') return <ErrorState error={queue.error} onRetry={queue.refetch} />;

  if (finished) {
    return (
      <Card className="mx-auto max-w-lg p-8 text-center">
        <PartyPopper aria-hidden className="mx-auto size-10 text-emerald-500" />
        <h2 className="mt-3 text-lg font-bold text-slate-900">Session complete</h2>
        <p className="mt-1 text-sm text-slate-500">You reviewed {totalResults} card{totalResults === 1 ? '' : 's'}.</p>
        <div className="mt-4 flex justify-center gap-2">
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
              setResults({ AGAIN: 0, HARD: 0, GOOD: 0, EASY: 0 });
              queue.refetch();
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
            <span>{deckId ? 'Deck review' : 'All decks'}</span>
            <span>{index + 1} of {cards.length}</span>
          </div>
          <ProgressBar value={index} max={cards.length} />
        </div>
        <Button variant="ghost" size="sm" onClick={onExit}>Exit</Button>
      </div>

      <button
        onClick={() => setFlipped((f) => !f)}
        aria-label={flipped ? 'Show question' : 'Reveal answer'}
        className={clsx(
          'flex min-h-72 w-full flex-col items-center justify-center gap-3 rounded-2xl border-2 p-8 text-center shadow-sm transition-colors',
          flipped ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200 bg-white hover:border-indigo-200'
        )}
      >
        <Badge tone={flipped ? 'green' : 'slate'}>
          {flipped ? 'Answer' : 'Question'}
          {current.deckName && !deckId ? ` · ${current.deckName}` : ''}
        </Badge>
        <p className="text-lg font-medium leading-relaxed text-slate-900">
          {flipped ? current.back : current.front}
        </p>
        <span className="mt-2 flex items-center gap-1 text-xs text-slate-400">
          {flipped ? (
            <>Click to see the question again <RotateCcw aria-hidden className="size-3" /></>
          ) : (
            <>Click to reveal the answer <Eye aria-hidden className="size-3" /></>
          )}
        </span>
      </button>

      {flipped && (
        <div className="mt-4 grid grid-cols-4 gap-2">
          {RATINGS.map((r) => (
            <button
              key={r.value}
              onClick={() => rate(r.value)}
              disabled={answer.isPending}
              className={clsx(
                'h-11 rounded-lg text-sm font-semibold transition-colors disabled:opacity-50',
                r.className
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      )}
      {!flipped && (
        <p className="mt-4 text-center text-sm text-slate-400">
          Recall the answer, then flip and rate how well you knew it.
        </p>
      )}
    </div>
  );
}

export default function Review() {
  const [params, setParams] = useSearchParams();
  const deckId = params.get('deckId');
  const [sessionActive, setSessionActive] = useState(false);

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
        <ReviewSession deckId={deckId} onExit={() => setSessionActive(false)} />
      </PageShell>
    );
  }

  return (
    <PageShell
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
          <Card>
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
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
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
