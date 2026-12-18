import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, LibraryBig } from 'lucide-react';
import { api } from '../api.js';
import PageShell from '../components/PageShell.jsx';
import { Button, Card, ErrorState, Spinner } from '../components/ui.jsx';

/** Where a deck is studied: its document's Flashcards tab, with that deck open. */
export const deckHref = (deck, { study = false } = {}) =>
  `/library/${deck.documentId}?tab=flashcards&deck=${deck.id}${study ? '&study=1' : ''}`;

/** The deck to start with: the one asked for, else the one with the most cards due. */
export function pickDueDeck(decks, deckId) {
  const withDoc = (decks ?? []).filter((d) => d.documentId);
  if (deckId) {
    const asked = withDoc.find((d) => d.id === deckId);
    if (asked) return asked;
  }
  return withDoc.filter((d) => d.dueCount > 0).sort((a, b) => b.dueCount - a.dueCount)[0] ?? null;
}

/**
 * "Review due cards" links (dashboard, progress, quests, the assistant) land here.
 * There is no separate review page: flashcards are studied in their document's
 * Flashcards tab, so this opens the deck with the most cards due, ready to study.
 */
export default function DueFlashcards() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const deckId = params.get('deckId');
  const decks = useQuery({ queryKey: ['decks'], queryFn: () => api.get('/decks') });
  const target = decks.data ? pickDueDeck(decks.data.decks, deckId) : null;

  useEffect(() => {
    if (target) navigate(deckHref(target, { study: true }), { replace: true });
  }, [target, navigate]);

  if (decks.status === 'pending' || target) return <Spinner label="Opening your flashcards…" />;
  if (decks.status === 'error') return <ErrorState error={decks.error} onRetry={decks.refetch} />;
  return (
    <PageShell title="Flashcards" description="Spaced-repetition review">
      <Card className="mx-auto max-w-lg p-8 text-center">
        <CheckCircle2 aria-hidden className="mx-auto size-10 text-emerald-500" />
        <h2 className="mt-3 text-lg font-bold text-slate-900">All caught up!</h2>
        <p className="mt-1 text-sm text-slate-500">
          No flashcards are due right now. Open a document’s Flashcards tab to study a deck or make a new one.
        </p>
        <Link to="/library" className="mt-6 inline-block">
          <Button><LibraryBig aria-hidden className="size-4" /> Go to Library</Button>
        </Link>
      </Card>
    </PageShell>
  );
}
