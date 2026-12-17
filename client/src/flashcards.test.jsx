import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { REVIEW_RATINGS, DeckReview, DeckPanel } from './components/FlashcardsTab.jsx';
import { RATINGS, ReviewSession } from './pages/Review.jsx';

// Helper to render with required TanStack Query & Router providers
function renderWithProviders(ui, queryData = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  for (const [key, data] of Object.entries(queryData)) {
    queryClient.setQueryData(JSON.parse(key), data);
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        {ui}
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Flashcard SRS Ratings & Integration', () => {
  it('defines the 4 SM-2 spaced repetition ratings in FlashcardsTab and Review', () => {
    const tabRatings = REVIEW_RATINGS.map((r) => ({ value: r.value, label: r.label }));
    const pageRatings = RATINGS.map((r) => ({ value: r.value, label: r.label }));

    expect(tabRatings).toEqual([
      { value: 'AGAIN', label: 'Again' },
      { value: 'HARD', label: 'Hard' },
      { value: 'GOOD', label: 'Known' },
      { value: 'EASY', label: 'Easy' },
    ]);

    expect(pageRatings).toEqual([
      { value: 'AGAIN', label: 'Again' },
      { value: 'HARD', label: 'Hard' },
      { value: 'GOOD', label: 'Known' },
      { value: 'EASY', label: 'Easy' },
    ]);
  });

  it('maps "Known" recall rating to backend SM-2 GOOD enum', () => {
    const knownTab = REVIEW_RATINGS.find((r) => r.label === 'Known');
    const knownPage = RATINGS.find((r) => r.label === 'Known');

    expect(knownTab).toBeDefined();
    expect(knownTab.value).toBe('GOOD');

    expect(knownPage).toBeDefined();
    expect(knownPage.value).toBe('GOOD');
  });

  it('maps "Again" recall rating to backend SM-2 AGAIN enum', () => {
    const againTab = REVIEW_RATINGS.find((r) => r.label === 'Again');
    expect(againTab).toBeDefined();
    expect(againTab.value).toBe('AGAIN');
  });
});

describe('Review Mode UI & Experience', () => {
  const mockDeck = {
    id: 'deck-123',
    name: 'Operating Systems',
    documentId: 'doc-456',
  };

  const mockCards = [
    {
      id: 'card-1',
      front: 'What is a race condition?',
      back: 'A race condition occurs when multiple threads concurrently access shared state and the outcome depends on relative execution order.',
      ease: 2.5,
      intervalDays: 1,
      repetitions: 1,
      dueAt: new Date(Date.now() - 3600000).toISOString(),
    },
    {
      id: 'card-2',
      front: 'What is a deadlock?',
      back: 'A situation where a set of processes are blocked because each process is holding a resource and waiting for another.',
      ease: 2.5,
      intervalDays: 3,
      repetitions: 2,
      dueAt: new Date(Date.now() + 86400000).toISOString(),
    },
  ];

  it('renders single flashcard question on front and hides answer initially', () => {
    const html = renderWithProviders(
      <DeckReview deck={mockDeck} cards={mockCards} onExit={() => {}} />
    );

    // Shows single card progress
    expect(html).toContain('Card 1 of 2');
    expect(html).toContain('What is a race condition?');

    // Shows clear "Show answer" action button
    expect(html).toContain('Show answer');

    // Answer text is initially hidden
    expect(html).not.toContain('A race condition occurs when multiple threads');

    // Second card is not visible (single-card view)
    expect(html).not.toContain('What is a deadlock?');

    // Exit review control is present
    expect(html).toContain('Exit review');
  });

  it('reveals answer and spaced-repetition ratings when answer is shown', () => {
    const html = renderWithProviders(
      <DeckReview deck={mockDeck} cards={mockCards} onExit={() => {}} initialRevealed={true} />
    );

    // Question and Answer are both visible in revealed state
    expect(html).toContain('What is a race condition?');
    expect(html).toContain('A race condition occurs when multiple threads');

    // Spaced repetition rating buttons are rendered
    expect(html).toContain('Again');
    expect(html).toContain('Hard');
    expect(html).toContain('Known');
    expect(html).toContain('Easy');

    // Sublabels explaining review scheduling
    expect(html).toContain('Relearn (10m)');
    expect(html).toContain('Good recall');

    // Answer container prevents text overflow on smaller screens
    expect(html).toContain('overflow-y-auto');
    expect(html).toContain('break-words');
    expect(html).toContain('whitespace-pre-wrap');
  });

  it('renders card navigation footer and remaining card count', () => {
    const html = renderWithProviders(
      <DeckReview deck={mockDeck} cards={mockCards} onExit={() => {}} />
    );

    expect(html).toContain('Previous card');
    expect(html).toContain('Next card');
    expect(html).toContain('1 card remaining');
  });

  it('renders empty state when deck has no cards to review', () => {
    const html = renderWithProviders(
      <DeckReview deck={mockDeck} cards={[]} onExit={() => {}} />
    );

    expect(html).toContain('No cards to review');
    expect(html).toContain('Back to deck');
  });
});

describe('Deck Management Mode UI', () => {
  const mockDeckWithCards = {
    id: 'deck-os',
    name: 'OS Fundamentals',
    documentId: 'doc-os',
    dueCount: 3,
    _count: { cards: 1 },
    cards: [
      {
        id: 'c-1',
        front: 'What is thrashing?',
        back: 'High paging activity causing CPU utilization to plummet.',
        ease: 2.5,
        intervalDays: 2,
        repetitions: 2,
        dueAt: new Date().toISOString(),
      },
    ],
  };

  const mockEmptyDeck = {
    id: 'deck-empty',
    name: 'Empty Deck',
    documentId: 'doc-empty',
    dueCount: 0,
    _count: { cards: 0 },
    cards: [],
  };

  it('renders deck header with title, card count, and due badge', () => {
    const html = renderWithProviders(
      <DeckPanel deck={mockDeckWithCards} />
    );

    expect(html).toContain('OS Fundamentals');
    expect(html).toContain('1 cards');
    expect(html).toContain('3 due');
  });

  it('renders management controls and compact card list when open', () => {
    const html = renderWithProviders(
      <DeckPanel deck={mockDeckWithCards} defaultOpen={true} />,
      {
        [JSON.stringify(['deck', mockDeckWithCards.id])]: { deck: mockDeckWithCards },
      }
    );

    // Management controls
    expect(html).toContain('Study deck (3 due)');
    expect(html).toContain('Add card');
    expect(html).toContain('Delete deck');
    expect(html).toContain('Full-screen review');

    // Compact question/answer list with distinct Q and A indicators
    expect(html).toContain('What is thrashing?');
    expect(html).toContain('High paging activity causing CPU utilization to plummet.');
    expect(html).toContain('Q');
    expect(html).toContain('A');

    // Accessible edit and delete card actions
    expect(html).toContain('aria-label="Edit card"');
    expect(html).toContain('aria-label="Delete card"');
  });

  it('renders helpful empty state when deck contains no cards', () => {
    const html = renderWithProviders(
      <DeckPanel deck={mockEmptyDeck} defaultOpen={true} />,
      {
        [JSON.stringify(['deck', mockEmptyDeck.id])]: { deck: mockEmptyDeck },
      }
    );

    expect(html).toContain('No flashcards in this deck yet');
    expect(html).toContain('Click “Add card” above to create your first card');
  });
});

describe('ReviewSession Component (Full-Screen Page)', () => {
  const mockQueueCards = [
    {
      id: 'q-1',
      deckId: 'deck-1',
      deckName: 'System Architecture',
      front: 'What is Amdahl’s Law?',
      back: 'Gives the theoretical speedup in latency of the execution of a task at fixed workload that can be expected of a system whose resources are improved.',
    },
  ];

  it('renders review card with question on front, hidden answer, and progress', () => {
    const html = renderWithProviders(
      <ReviewSession deckId="deck-1" onExit={() => {}} />,
      {
        [JSON.stringify(['review-queue', 'deck-1'])]: { cards: mockQueueCards, total: 1 },
        [JSON.stringify(['deck', 'deck-1'])]: { deck: { id: 'deck-1', name: 'System Architecture', cards: mockQueueCards } },
      }
    );

    expect(html).toContain('System Architecture');
    expect(html).toContain('Card 1 of 1');
    expect(html).toContain('What is Amdahl’s Law?');
    expect(html).toContain('Show answer');
    expect(html).not.toContain('Gives the theoretical speedup');
  });

  it('renders empty queue state when no cards are due across all decks', () => {
    const html = renderWithProviders(
      <ReviewSession onExit={() => {}} />,
      {
        [JSON.stringify(['review-queue', 'all'])]: { cards: [], total: 0 },
      }
    );

    expect(html).toContain('All caught up!');
    expect(html).toContain('Return to decks');
  });

  it('supports reviewing ahead with all deck cards when queue has 0 due cards for deck', () => {
    const html = renderWithProviders(
      <ReviewSession deckId="deck-1" onExit={() => {}} />,
      {
        [JSON.stringify(['review-queue', 'deck-1'])]: { cards: [], total: 0 },
        [JSON.stringify(['deck', 'deck-1'])]: { deck: { id: 'deck-1', name: 'System Architecture', cards: mockQueueCards } },
      }
    );

    expect(html).toContain('System Architecture');
    expect(html).toContain('Card 1 of 1');
    expect(html).toContain('What is Amdahl’s Law?');
    expect(html).toContain('Show answer');
  });
});
//
