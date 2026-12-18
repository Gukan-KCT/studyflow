import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { REVIEW_RATINGS, DeckReview, DeckPanel, dueFirst } from './components/FlashcardsTab.jsx';
import { deckHref, pickDueDeck } from './pages/DueFlashcards.jsx';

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
  it('defines the 4 SM-2 spaced repetition ratings in FlashcardsTab', () => {
    const tabRatings = REVIEW_RATINGS.map((r) => ({ value: r.value, label: r.label }));

    expect(tabRatings).toEqual([
      { value: 'AGAIN', label: 'Again' },
      { value: 'HARD', label: 'Hard' },
      { value: 'GOOD', label: 'Known' },
      { value: 'EASY', label: 'Easy' },
    ]);
  });

  it('maps "Known" recall rating to backend SM-2 GOOD enum', () => {
    const knownTab = REVIEW_RATINGS.find((r) => r.label === 'Known');

    expect(knownTab).toBeDefined();
    expect(knownTab.value).toBe('GOOD');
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
    expect(html).not.toContain('Full-screen review'); // studied right here: there is no separate Review page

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

describe('Due flashcards (no separate Review page)', () => {
  const decks = [
    { id: 'd1', documentId: 'doc-1', dueCount: 2 },
    { id: 'd2', documentId: 'doc-2', dueCount: 7 },
    { id: 'd3', documentId: 'doc-3', dueCount: 0 },
    { id: 'd4', documentId: null, dueCount: 9 }, // not in a document: cannot be opened in a tab
  ];

  it('opens the deck with the most cards due, or the one a link asked for', () => {
    expect(pickDueDeck(decks).id).toBe('d2');
    expect(pickDueDeck(decks, 'd3').id).toBe('d3');
    expect(pickDueDeck(decks, 'missing').id).toBe('d2');
    expect(pickDueDeck(decks.map((d) => ({ ...d, dueCount: 0 })))).toBeNull();
  });

  it('studies a deck in its document\'s Flashcards tab', () => {
    expect(deckHref(decks[1], { study: true })).toBe('/library/doc-2?tab=flashcards&deck=d2&study=1');
    expect(deckHref(decks[0])).toBe('/library/doc-1?tab=flashcards&deck=d1');
  });

  it('deals the cards that are due first, most overdue first, then the rest in order', () => {
    const now = Date.parse('2026-12-18T12:00:00Z');
    const cards = [
      { id: 'later', dueAt: '2026-12-25T00:00:00Z' },
      { id: 'due-recent', dueAt: '2026-12-18T11:00:00Z' },
      { id: 'new' },
      { id: 'due-old', dueAt: '2026-12-10T00:00:00Z' },
    ];
    expect(dueFirst(cards, now).map((c) => c.id)).toEqual(['due-old', 'due-recent', 'later', 'new']);
  });
});
