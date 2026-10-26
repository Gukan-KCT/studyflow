import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  Layers, Sparkles, Loader2, Trash2, Pencil, Check, X, Plus, Brain, ChevronDown, ChevronUp,
} from 'lucide-react';
import { api, ApiError } from '../api.js';
import { useDocumentJobs } from '../lib/useJobs.js';
import { Button, Card, Select, Textarea, Badge, Modal, ProgressBar } from './ui.jsx';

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
    <div className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50/40 p-3">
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

function DeckPanel({ deck }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [adding, setAdding] = useState(false);
  const [newCard, setNewCard] = useState({ front: '', back: '' });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');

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

  const cards = deck.cards ?? [];
  return (
    <Card>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full flex-wrap items-center gap-2 px-5 py-4 text-left"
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
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Link to={`/review?deckId=${deck.id}`}>
              <Button size="sm">
                <Brain aria-hidden className="size-4" /> Review{deck.dueCount > 0 ? ` (${deck.dueCount} due)` : ' ahead'}
              </Button>
            </Link>
            <Button size="sm" variant="secondary" onClick={() => setAdding((v) => !v)}>
              <Plus aria-hidden className="size-4" /> Add card
            </Button>
            <Button size="sm" variant="ghost" className="text-rose-600 hover:bg-rose-50" onClick={() => setConfirmDelete(true)}>
              <Trash2 aria-hidden className="size-4" /> Delete deck
            </Button>
          </div>

          {adding && (
            <div className="mb-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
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

          {cards.length === 0 ? (
            <p className="py-4 text-center text-sm text-slate-400">No cards yet.</p>
          ) : (
            <ul className="space-y-2">
              {cards.map((card) => (
                <li key={card.id}>
                  {editingId === card.id ? (
                    <CardEditor card={card} deckId={deck.id} onClose={() => setEditingId(null)} />
                  ) : (
                    <div className="group flex items-start gap-3 rounded-lg border border-slate-100 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-900">{card.front}</p>
                        <p className="mt-0.5 text-sm text-slate-500">{card.back}</p>
                        <p className="mt-1 text-[11px] text-slate-400">
                          {card.repetitions > 0
                            ? `${card.intervalDays}d interval · ease ${card.ease.toFixed(2)} · due ${new Date(card.dueAt).toLocaleDateString()}`
                            : 'New card — never reviewed'}
                        </p>
                      </div>
                      <div className="flex shrink-0 gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                        <button aria-label="Edit card" onClick={() => setEditingId(card.id)} className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-indigo-600">
                          <Pencil aria-hidden className="size-3.5" />
                        </button>
                        <button aria-label="Delete card" onClick={() => deleteCard.mutate(card.id)} className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
                          <Trash2 aria-hidden className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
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

export default function FlashcardsTab({ document }) {
  const queryClient = useQueryClient();
  const [count, setCount] = useState('12');
  const [error, setError] = useState('');

  const { getActiveJob, cancelJob, isCancelling } = useDocumentJobs(document.id);
  const activeJob = getActiveJob('FLASHCARDS');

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
      api.post(`/documents/${document.id}/decks/generate`, { cardCount: Number(count) }),
    onSuccess: () => {
      setError('');
      queryClient.invalidateQueries({ queryKey: ['document-jobs', document.id] });
      queryClient.invalidateQueries({ queryKey: ['active-jobs'] });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Flashcard generation failed'),
  });

  const progress = activeJob?.progress ?? {};
  const percent = progress.percent ?? (activeJob?.status === 'QUEUED' ? 5 : 30);
  const stage = progress.stage || (activeJob?.status === 'QUEUED' ? 'Queued for processing…' : 'Generating cards…');

  return (
    <div className="space-y-4">
      {error && (
        <div role="alert" className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
          <Button variant="ghost" size="sm" className="ml-2" onClick={() => setError('')}>Dismiss</Button>
        </div>
      )}

      {activeJob ? (
        <Card className="border-indigo-200 bg-indigo-50/40 p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="grid size-10 place-items-center rounded-lg bg-indigo-100 text-indigo-600">
                <Loader2 aria-hidden className="size-5 animate-spin" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">Generating flashcards with AI</h3>
                  <Badge tone="indigo">{activeJob.status === 'QUEUED' ? 'Queued' : 'Running'}</Badge>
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
                onClick={() => cancelJob(activeJob.id)}
                disabled={isCancelling}
              >
                Cancel
              </Button>
            </div>
          </div>
          <ProgressBar value={percent} max={100} className="mt-3.5" tone="indigo" />
          <p className="mt-2 text-xs text-slate-400">Continues in the background if you switch tabs or leave.</p>
        </Card>
      ) : (
        <Card className="p-5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="grid size-10 place-items-center rounded-lg bg-indigo-50 text-indigo-600">
              <Sparkles aria-hidden className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-slate-900">Generate flashcards with AI</h3>
              <p className="text-sm text-slate-500">Cards are validated and saved into an editable deck you can review with spaced repetition.</p>
            </div>
            <div className="flex items-center gap-2">
              <Select value={count} onChange={(e) => setCount(e.target.value)} className="w-28" aria-label="Number of cards">
                <option value="8">8 cards</option>
                <option value="12">12 cards</option>
                <option value="16">16 cards</option>
                <option value="24">24 cards</option>
              </Select>
              <Button onClick={() => generate.mutate()} loading={generate.isPending}>
                {!generate.isPending && <Sparkles aria-hidden className="size-4" />}
                {generate.isPending ? 'Starting…' : 'Generate deck'}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {decksQuery.status === 'pending' && (
        <Card className="p-10 text-center"><Loader2 aria-hidden className="mx-auto size-6 animate-spin text-indigo-500" /></Card>
      )}
      {decksQuery.status === 'error' && <ErrorState error={decksQuery.error} onRetry={decksQuery.refetch} />}
      {decksQuery.status === 'success' && decksQuery.data.decks.length === 0 && (
        <Card className="p-8 text-center text-sm text-slate-400">
          No decks for this document yet — generate one above.
        </Card>
      )}
      {decksQuery.status === 'success' && decksQuery.data.decks.map((deck) => (
        <DeckPanel key={deck.id} deck={deck} />
      ))}
    </div>
  );
}
