import { useState, useEffect, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  Layers, Sparkles, Loader2, Trash2, Pencil, Check, X, Plus, Brain,
  ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Eye, RotateCcw,
  PartyPopper, Inbox,
} from 'lucide-react';
import { api, ApiError } from '../api.js';
import { useDocumentJobs } from '../lib/useJobs.js';
import { FLASHCARD_COUNT, parseCount } from '../lib/generationLimits.js';
import CountPicker, { ShortfallNotice } from './CountPicker.jsx';
import { useJobStream } from '../lib/useJobStream.js';
import { Button, Card, Textarea, Badge, Modal, ProgressBar, ErrorState, EmptyState, Spinner } from './ui.jsx';
import clsx from 'clsx';

export const REVIEW_RATINGS = [
  {
    value: 'AGAIN',
    label: 'Again',
    sublabel: 'Relearn (10m)',
    className: 'border border-rose-200 bg-rose-50/70 text-rose-700 hover:bg-rose-100 hover:border-rose-300',
  },
  {
    value: 'HARD',
    label: 'Hard',
    sublabel: 'Tough recall',
    className: 'border border-amber-200 bg-amber-50/70 text-amber-700 hover:bg-amber-100 hover:border-amber-300',
  },
  {
    value: 'GOOD',
    label: 'Known',
    sublabel: 'Good recall',
    className: 'border border-emerald-200 bg-emerald-50/70 text-emerald-700 hover:bg-emerald-100 hover:border-emerald-300',
  },
  {
    value: 'EASY',
    label: 'Easy',
    sublabel: 'Instant recall',
    className: 'border border-sky-200 bg-sky-50/70 text-sky-700 hover:bg-sky-100 hover:border-sky-300',
  },
];

function CardEditor({ card, deckId, onClose }) {
  const queryClient = useQueryClient();
  const [front, setFront] = useState(card.front);
  const [back, setBack] = useState(card.back);
  const [error, setError] = useState('');

  const save = useMutation({
    mutationFn: () => api.patch(`/cards/${card.id}`, { front, back }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['deck', deckId] }),
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Save failed'),
  });

  return (
    <div className="space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3.5">
      <Textarea value={front} onChange={(e) => setFront(e.target.value)} className="min-h-16" maxLength={500} placeholder="Front (question)" />
      <Textarea value={back} onChange={(e) => setBack(e.target.value)} className="min-h-16" maxLength={1200} placeholder="Back (answer)" />
      {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={onClose}><X aria-hidden className="size-3.5" /> Cancel</Button>
        <Button size="sm" onClick={() => save.mutate()} loading={save.isPending} disabled={!front.trim() || !back.trim()}>
          <Check aria-hidden className="size-3.5" /> Save
        </Button>
      </div>
    </div>
  );
}

export function DeckReview({ deck, cards, onExit, onCardUpdated, initialRevealed = false }) {
  const queryClient = useQueryClient();
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(initialRevealed);
  const [results, setResults] = useState({ AGAIN: 0, HARD: 0, GOOD: 0, EASY: 0 });
  const [finished, setFinished] = useState(false);

  const currentCard = cards[index];

  const rateMutation = useMutation({
    mutationFn: ({ cardId, rating }) => api.post('/review/answer', { cardId, rating }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['due-count'] });
      queryClient.invalidateQueries({ queryKey: ['document-decks', deck.documentId] });
      queryClient.invalidateQueries({ queryKey: ['deck', deck.id] });
      onCardUpdated?.();
    },
  });

  const handleRate = (rating) => {
    if (!currentCard || rateMutation.isPending) return;
    rateMutation.mutate(
      { cardId: currentCard.id, rating },
      {
        onSuccess: () => {
          setResults((prev) => ({ ...prev, [rating]: prev[rating] + 1 }));
          setRevealed(false);
          if (index < cards.length - 1) {
            setIndex((i) => i + 1);
          } else {
            setFinished(true);
          }
        },
      }
    );
  };

  useEffect(() => {
    if (finished) return;
    const onKey = (e) => {
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
      if (e.key === ' ' || e.key === 'Enter') {
        if (!revealed) {
          e.preventDefault();
          setRevealed(true);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onExit();
      } else if (revealed) {
        if (e.key === '1') handleRate('AGAIN');
        else if (e.key === '2') handleRate('HARD');
        else if (e.key === '3') handleRate('GOOD');
        else if (e.key === '4') handleRate('EASY');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [revealed, finished, index, currentCard]);

  if (!cards.length) {
    return (
      <div className="py-8 text-center">
        <EmptyState
          icon={Inbox}
          title="No cards to review"
          description="This deck has no cards yet. Add cards to start studying."
          action={<Button size="sm" onClick={onExit}>Back to deck</Button>}
        />
      </div>
    );
  }

  if (finished) {
    const totalRated = results.AGAIN + results.HARD + results.GOOD + results.EASY;
    return (
      <div className="py-4">
        <div className="mx-auto max-w-md rounded-2xl border border-emerald-200 bg-gradient-to-b from-emerald-50/50 to-white p-6 text-center shadow-xs">
          <PartyPopper aria-hidden className="mx-auto size-10 text-emerald-600 mb-2" />
          <h3 className="text-base font-bold text-slate-900">Deck review complete!</h3>
          <p className="mt-1 text-sm text-slate-500">
            You reviewed {totalRated} card{totalRated === 1 ? '' : 's'} in “{deck.name}”.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {REVIEW_RATINGS.map((r) =>
              results[r.value] > 0 ? (
                <Badge key={r.value} tone="slate">
                  {r.label}: {results[r.value]}
                </Badge>
              ) : null
            )}
          </div>
          <div className="mt-6 flex justify-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setIndex(0);
                setRevealed(false);
                setResults({ AGAIN: 0, HARD: 0, GOOD: 0, EASY: 0 });
                setFinished(false);
              }}
            >
              <RotateCcw aria-hidden className="size-4" /> Review again
            </Button>
            <Button size="sm" onClick={onExit}>
              Back to deck
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Header bar with progress and exit */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2">
          <Badge tone="indigo">Review mode</Badge>
          <span className="text-sm font-semibold text-slate-900">
            Card {index + 1} of {cards.length}
          </span>
          {currentCard.dueAt && new Date(currentCard.dueAt) <= new Date() && (
            <Badge tone="amber">Due now</Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onExit} className="text-slate-500 hover:text-slate-800">
            <X aria-hidden className="size-4" /> Exit review
          </Button>
        </div>
      </div>

      {/* Progress Bar */}
      <ProgressBar value={index + 1} max={cards.length} tone="indigo" />

      {/* Main Single Flashcard Surface */}
      <div
        className={clsx(
          'relative flex flex-col justify-between rounded-2xl border-2 transition-all p-6 sm:p-8',
          revealed ? 'border-emerald-200 bg-white shadow-sm' : 'border-slate-200 bg-white hover:border-indigo-200 shadow-xs'
        )}
      >
        {/* Question Side */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-indigo-700">
              Question
            </span>
            <span className="text-xs text-slate-400">
              {currentCard.repetitions > 0
                ? `${currentCard.intervalDays}d interval · ease ${currentCard.ease.toFixed(2)}`
                : 'New card'}
            </span>
          </div>
          <div className="max-h-56 overflow-y-auto px-1 py-2 text-base sm:text-lg font-medium text-slate-900 leading-relaxed break-words">
            {currentCard.front}
          </div>
        </div>

        {/* Answer Side or Reveal Prompt */}
        {!revealed ? (
          <div className="mt-8 flex flex-col items-center justify-center border-t border-slate-100 pt-6">
            <Button
              size="lg"
              className="w-full sm:w-auto min-w-48 shadow-sm font-semibold gap-2"
              onClick={() => setRevealed(true)}
            >
              <Eye aria-hidden className="size-4" /> Show answer
            </Button>
            <p className="mt-2 text-xs text-slate-400">Click or press Space to reveal</p>
          </div>
        ) : (
          <div className="mt-6 space-y-4 border-t border-slate-100 pt-5">
            <div className="flex items-center gap-2">
              <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-emerald-700">
                Answer
              </span>
            </div>
            {/* Scrollable container prevents text overflow on smaller screens */}
            <div className="max-h-64 sm:max-h-80 overflow-y-auto rounded-xl bg-slate-50/80 p-4 text-sm sm:text-base text-slate-700 leading-relaxed break-words whitespace-pre-wrap border border-slate-100">
              {currentCard.back}
            </div>

            {/* Spaced-Repetition Rating Actions */}
            <div className="pt-2">
              <p className="mb-2 text-center text-xs font-medium text-slate-500">
                Rate your recall to schedule next review:
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {REVIEW_RATINGS.map((r) => (
                  <button
                    key={r.value}
                    onClick={() => handleRate(r.value)}
                    disabled={rateMutation.isPending}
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

      {/* Navigation footer between cards */}
      <div className="flex items-center justify-between text-xs text-slate-500 px-1 pt-1">
        <button
          onClick={() => {
            if (index > 0) {
              setIndex((i) => i - 1);
              setRevealed(false);
            }
          }}
          disabled={index === 0}
          className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-indigo-600 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
        >
          <ChevronLeft aria-hidden className="size-4" /> Previous card
        </button>
        <span>
          {cards.length - (index + 1)} card{cards.length - (index + 1) === 1 ? '' : 's'} remaining
        </span>
        <button
          onClick={() => {
            if (index < cards.length - 1) {
              setIndex((i) => i + 1);
              setRevealed(false);
            }
          }}
          disabled={index >= cards.length - 1}
          className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-indigo-600 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
        >
          Next card <ChevronRight aria-hidden className="size-4" />
        </button>
      </div>
    </div>
  );
}

/** Cards due now first (most overdue first), then the rest in their usual order. */
export function dueFirst(cards, now = Date.now()) {
  const due = (c) => c.dueAt && new Date(c.dueAt).getTime() <= now;
  return [
    ...cards.filter(due).sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt)),
    ...cards.filter((c) => !due(c)),
  ];
}

export function DeckPanel({ deck, defaultOpen = false, defaultStudy = false }) {
  const queryClient = useQueryClient();
  const panel = useRef(null);
  const [open, setOpen] = useState(defaultOpen || defaultStudy);
  // The cards of the study session under way, in the order they were dealt (null: not studying)
  const [studyCards, setStudyCards] = useState(null);
  const reviewMode = studyCards !== null;
  const [editingId, setEditingId] = useState(null);
  const [adding, setAdding] = useState(false);
  const [newCard, setNewCard] = useState({ front: '', back: '' });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');

  const deckDetailsQuery = useQuery({
    queryKey: ['deck', deck.id],
    queryFn: () => api.get(`/decks/${deck.id}`),
    enabled: open,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['deck', deck.id] });
    queryClient.invalidateQueries({ queryKey: ['document-decks', deck.documentId] });
    queryClient.invalidateQueries({ queryKey: ['due-count'] });
  };

  const addCard = useMutation({
    mutationFn: () => api.post(`/decks/${deck.id}/cards`, newCard),
    onSuccess: () => {
      setNewCard({ front: '', back: '' });
      setAdding(false);
      setError('');
      invalidate();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not add card'),
  });

  const deleteCard = useMutation({
    mutationFn: (cardId) => api.delete(`/cards/${cardId}`),
    onSuccess: invalidate,
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Delete failed'),
  });

  const deleteDeck = useMutation({
    mutationFn: () => api.delete(`/decks/${deck.id}`),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: ['deck', deck.id] });
      invalidate();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Delete failed'),
  });

  const fullDeck = deckDetailsQuery.data?.deck || deck;
  const cards = fullDeck.cards ?? [];
  // Dealt once when the session starts, so refetches after each rating never reshuffle it
  const setReviewMode = (on) => setStudyCards(on ? dueFirst(cards) : null);

  // Opened from a "review due cards" link: bring the deck into view and start studying
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!defaultStudy && !defaultOpen) return;
    panel.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [defaultStudy, defaultOpen]);
  useEffect(() => {
    if (!defaultStudy || autoStarted.current || !deckDetailsQuery.data) return;
    autoStarted.current = true;
    if (cards.length > 0) setStudyCards(dueFirst(cards));
  }, [defaultStudy, deckDetailsQuery.data]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Card ref={panel}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full flex-wrap items-center gap-2 px-5 py-4 text-left cursor-pointer"
        aria-expanded={open}
      >
        <Layers aria-hidden className="size-4 text-indigo-500" />
        <span className="text-sm font-semibold text-slate-900">{deck.name}</span>
        <Badge tone="slate">{deck._count?.cards ?? cards.length} cards</Badge>
        {deck.dueCount > 0 && <Badge tone="amber">{deck.dueCount} due</Badge>}
        <span className="flex-1" />
        {open ? <ChevronUp aria-hidden className="size-4 text-slate-400" /> : <ChevronDown aria-hidden className="size-4 text-slate-400" />}
      </button>

      {open && (
        <div className="border-t border-slate-100 px-5 py-4">
          {reviewMode ? (
            <DeckReview
              deck={deck}
              cards={studyCards}
              onExit={() => setReviewMode(false)}
              onCardUpdated={invalidate}
            />
          ) : (
            <div>
              {/* Deck action controls in management mode */}
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-100 pb-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    onClick={() => setReviewMode(true)}
                    disabled={cards.length === 0}
                    className="gap-1.5 shadow-xs"
                  >
                    <Brain aria-hidden className="size-4" />
                    {deck.dueCount > 0 ? `Study deck (${deck.dueCount} due)` : 'Study deck'}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setAdding((v) => !v)} className="gap-1.5">
                    <Plus aria-hidden className="size-4" /> Add card
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-rose-600 hover:bg-rose-50"
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 aria-hidden className="size-4" /> Delete deck
                  </Button>
                </div>
              </div>

              {adding && (
                <div className="mb-4 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <Textarea value={newCard.front} onChange={(e) => setNewCard((c) => ({ ...c, front: e.target.value }))} className="min-h-16" maxLength={500} placeholder="Front (question)" />
                  <Textarea value={newCard.back} onChange={(e) => setNewCard((c) => ({ ...c, back: e.target.value }))} className="min-h-16" maxLength={1200} placeholder="Back (answer)" />
                  <div className="flex justify-end gap-1.5">
                    <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
                    <Button size="sm" onClick={() => addCard.mutate()} loading={addCard.isPending} disabled={!newCard.front.trim() || !newCard.back.trim()}>
                      Add card
                    </Button>
                  </div>
                </div>
              )}

              {error && <div role="alert" className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}

              {deckDetailsQuery.status === 'pending' ? (
                <div className="py-8 text-center"><Loader2 aria-hidden className="mx-auto size-5 animate-spin text-indigo-500" /></div>
              ) : deckDetailsQuery.status === 'error' ? (
                <ErrorState error={deckDetailsQuery.error} onRetry={deckDetailsQuery.refetch} title="Could not load cards" />
              ) : cards.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 py-10 px-4 text-center">
                  <div className="mb-2 rounded-full bg-slate-100 p-3 text-slate-400">
                    <Layers aria-hidden className="size-6 text-slate-400" />
                  </div>
                  <h4 className="text-sm font-semibold text-slate-900">No flashcards in this deck yet</h4>
                  <p className="mt-1 max-w-sm text-xs text-slate-500">
                    Click “Add card” above to create your first card, or generate cards automatically with AI.
                  </p>
                  <Button size="sm" variant="secondary" className="mt-3.5 gap-1.5" onClick={() => setAdding(true)}>
                    <Plus aria-hidden className="size-4" /> Add card
                  </Button>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-medium text-slate-400 px-1">
                    <span>{cards.length} card{cards.length === 1 ? '' : 's'} in deck</span>
                    <span>Click “Study deck” to begin</span>
                  </div>
                  <ul className="space-y-2">
                    {cards.map((card) => (
                      <li key={card.id}>
                        {editingId === card.id ? (
                          <CardEditor card={card} deckId={deck.id} onClose={() => setEditingId(null)} />
                        ) : (
                          <div className="group flex items-start justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/40 p-3.5 transition-all hover:border-slate-200 hover:bg-white hover:shadow-xs">
                            <div className="min-w-0 flex-1 space-y-1.5">
                              {/* Question row */}
                              <div className="flex items-start gap-2">
                                <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-indigo-50 text-indigo-700">
                                  Q
                                </span>
                                <p className="text-sm font-semibold text-slate-900 leading-snug break-words">
                                  {card.front}
                                </p>
                              </div>
                              {/* Answer row */}
                              <div className="flex items-start gap-2">
                                <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-slate-100 text-slate-600">
                                  A
                                </span>
                                <p className="text-sm text-slate-600 leading-relaxed break-words">
                                  {card.back}
                                </p>
                              </div>
                              {/* Card metadata */}
                              <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-slate-400">
                                {card.repetitions > 0 ? (
                                  <>
                                    <span className="font-medium text-slate-500">{card.intervalDays}d interval</span>
                                    <span>· ease {card.ease.toFixed(2)}</span>
                                    <span>· due {new Date(card.dueAt).toLocaleDateString()}</span>
                                  </>
                                ) : (
                                  <span className="text-indigo-600 font-medium">New card</span>
                                )}
                              </div>
                            </div>

                            {/* Edit & Delete Actions */}
                            <div className="flex shrink-0 items-center gap-1 opacity-70 group-hover:opacity-100 transition-opacity">
                              <button
                                aria-label="Edit card"
                                onClick={() => setEditingId(card.id)}
                                className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-indigo-600 cursor-pointer"
                              >
                                <Pencil aria-hidden className="size-3.5" />
                              </button>
                              <button
                                aria-label="Delete card"
                                onClick={() => deleteCard.mutate(card.id)}
                                className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                              >
                                <Trash2 aria-hidden className="size-3.5" />
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete deck?"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" size="sm" loading={deleteDeck.isPending} onClick={() => deleteDeck.mutate()}>
              Delete deck
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">
          “{deck.name}” and its {deck._count?.cards ?? cards.length} cards, including review history, will be permanently removed.
        </p>
      </Modal>
    </Card>
  );
}

function ActiveFlashcardJobCard({ job, onCancel, cancelling, onComplete }) {
  const stream = useJobStream(job.id, { onComplete });
  const percent = stream.progress?.percent || job.progress?.percent || (job.status === 'QUEUED' ? 5 : 30);
  const stage = stream.progress?.stage || job.progress?.stage || (job.status === 'QUEUED' ? 'Queued for processing…' : 'Generating cards…');

  return (
    <Card className="border-indigo-200 bg-indigo-50/40 p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-lg bg-indigo-100 text-indigo-600">
            <Loader2 aria-hidden className="size-5 animate-spin" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Generating flashcards with AI</h3>
              <Badge tone="indigo">{job.status === 'QUEUED' ? 'Queued' : 'Running'}</Badge>
            </div>
            <p className="text-xs text-slate-500">{stage}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-indigo-700">{percent}%</span>
          <Button
            size="sm"
            variant="ghost"
            className="text-rose-600 hover:bg-rose-50"
            onClick={onCancel}
            disabled={cancelling}
          >
            Cancel
          </Button>
        </div>
      </div>
      <ProgressBar value={percent} max={100} className="mt-3.5" tone="indigo" />

      {stream.items.length > 0 && (
        <div className="mt-4 w-full rounded-xl border border-indigo-100 bg-white p-4 shadow-xs">
          <div className="mb-2.5 flex items-center justify-between text-xs font-medium text-indigo-700 border-b border-indigo-50 pb-2">
            <span className="flex items-center gap-1.5">
              <span className="inline-block size-2 rounded-full bg-emerald-500 animate-pulse" />
              {stream.items.length} card{stream.items.length === 1 ? '' : 's'} generated & validated
            </span>
            <span className="text-[11px] text-slate-400">Saving into deck on completion</span>
          </div>
          <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
            {stream.items.map((card, idx) => {
              const cardKey = String(card.front ?? '').toLowerCase().replace(/\s+/g, ' ').trim() || idx;
              return (
                <div key={cardKey} className="rounded-lg border border-slate-100 bg-slate-50/50 p-2.5 text-xs">
                  <div className="font-semibold text-slate-800">Q: {card.front}</div>
                  <div className="mt-1 text-slate-600">A: {card.back}</div>
                </div>
              );
            })}
          </div>
          {stream.progress?.truncated && (
            <p className="mt-2 text-[11px] text-amber-700">
              A response hit the model output limit — earlier valid cards were preserved and remaining cards are being recovered.
            </p>
          )}
        </div>
      )}

      <p className="mt-2 text-xs text-slate-400">Continues in the background if you switch tabs or leave.</p>
    </Card>
  );
}

export default function FlashcardsTab({ document }) {
  const queryClient = useQueryClient();
  // ?deck=<id> opens that deck; &study=1 (from "review due cards" links) starts studying it
  const [searchParams] = useSearchParams();
  const openDeckId = searchParams.get('deck');
  const studyNow = searchParams.get('study') === '1';
  const [count, setCount] = useState(String(FLASHCARD_COUNT.default));
  const cardCount = parseCount(count, FLASHCARD_COUNT);
  const [error, setError] = useState('');

  const { getActiveJob, getRecentJob, cancelJob, isCancelling } = useDocumentJobs(document.id);
  const activeJob = getActiveJob('FLASHCARDS');
  const recentJob = getRecentJob('FLASHCARDS');
  const [dismissedJobId, setDismissedJobId] = useState(null);

  const decksQuery = useQuery({
    queryKey: ['document-decks', document.id],
    queryFn: () => api.get(`/decks?documentId=${document.id}`),
  });

  useEffect(() => {
    queryClient.invalidateQueries({ queryKey: ['document-decks', document.id] });
    queryClient.invalidateQueries({ queryKey: ['due-count'] });
  }, [activeJob?.status]);

  const generate = useMutation({
    mutationFn: () =>
      api.post(`/documents/${document.id}/decks/generate`, { cardCount }),
    onSuccess: () => {
      setError('');
      setDismissedJobId(null);
      queryClient.invalidateQueries({ queryKey: ['document-jobs', document.id] });
      queryClient.invalidateQueries({ queryKey: ['active-jobs'] });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Flashcard generation failed'),
  });

  const progress = activeJob?.progress ?? {};
  const percent = progress.percent ?? (activeJob?.status === 'QUEUED' ? 5 : 30);
  const stage = progress.stage || (activeJob?.status === 'QUEUED' ? 'Queued for processing…' : 'Generating cards…');

  const jobFailed = recentJob?.status === 'FAILED' && !activeJob && dismissedJobId !== recentJob.id;
  const finished = recentJob?.status === 'COMPLETED' && !activeJob && dismissedJobId !== recentJob.id ? recentJob.result : null;

  return (
    <div className="space-y-4">
      {finished && (
        <ShortfallNotice made={finished.cardCount} requested={finished.requested} noun="card" onDismiss={() => setDismissedJobId(recentJob.id)} />
      )}
      {error && (
        <div role="alert" className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
          <Button variant="ghost" size="sm" className="ml-2" onClick={() => setError('')}>Dismiss</Button>
        </div>
      )}

      {jobFailed && (
        <div role="alert" className="flex items-center justify-between rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <span>{recentJob.error || 'Flashcard generation failed — please try again.'}</span>
          <Button variant="ghost" size="sm" onClick={() => setDismissedJobId(recentJob.id)}>Dismiss</Button>
        </div>
      )}

      {activeJob ? (
        <ActiveFlashcardJobCard
          job={activeJob}
          onCancel={() => cancelJob(activeJob.id)}
          cancelling={isCancelling}
          onComplete={() => {
            queryClient.invalidateQueries({ queryKey: ['document-decks', document.id] });
            queryClient.invalidateQueries({ queryKey: ['due-count'] });
          }}
        />
      ) : (
        <Card className="p-5" data-tour="flash-generate">
          <div className="flex flex-wrap items-center gap-3">
            <div className="grid size-10 place-items-center rounded-lg bg-indigo-50 text-indigo-600">
              <Sparkles aria-hidden className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-slate-900">Generate flashcards with AI</h3>
              <p className="text-sm text-slate-500">Cards are validated and saved into an editable deck you can review with spaced repetition.</p>
            </div>
            <div className="flex items-center gap-2">
              <CountPicker value={count} onChange={setCount} limits={FLASHCARD_COUNT} label="Number of cards" />
              <Button onClick={() => generate.mutate()} loading={generate.isPending} disabled={cardCount === null}>
                {!generate.isPending && <Sparkles aria-hidden className="size-4" />}
                {generate.isPending ? 'Starting…' : 'Generate deck'}
              </Button>
            </div>
          </div>
        </Card>
      )}

      <div className="space-y-4" data-tour="flash-decks">
      {decksQuery.status === 'pending' && (
        <Card className="p-10 text-center"><Loader2 aria-hidden className="mx-auto size-6 animate-spin text-indigo-500" /></Card>
      )}
      {decksQuery.status === 'error' && (
        <ErrorState error={decksQuery.error} onRetry={decksQuery.refetch} title="Could not load flashcards" />
      )}
      {decksQuery.status === 'success' && decksQuery.data.decks.length === 0 && (
        <Card className="p-8 text-center text-sm text-slate-400">
          No decks for this document yet — generate one above.
        </Card>
      )}
      {decksQuery.status === 'success' && decksQuery.data.decks.map((deck) => (
        <DeckPanel key={deck.id} deck={deck} defaultOpen={deck.id === openDeckId} defaultStudy={deck.id === openDeckId && studyNow} />
      ))}
      </div>
    </div>
  );
}
//
