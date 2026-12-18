import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  parseOrRecoverCards,
  buildCardBatches,
  generateFlashcards,
  GeneratedCardsSchema,
} from '../src/services/ai/flashcards.js';

process.env.NODE_ENV = 'test';

// In-memory mock database tables
let decksTable = [];
let cardsTable = [];
let reviewLogsTable = [];
let documentsTable = [];
let jobsTable = [];

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    deck: {
      create: vi.fn(async ({ data, include }) => {
        const deckId = `deck-${decksTable.length + 1}`;
        const newDeck = {
          id: deckId,
          userId: data.userId,
          documentId: data.documentId,
          subjectId: data.subjectId,
          name: data.name,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        decksTable.push(newDeck);

        const createdCards = (data.cards?.create ?? []).map((c, idx) => {
          const card = {
            id: `card-${cardsTable.length + 1}-${idx}`,
            deckId,
            userId: c.userId,
            front: c.front,
            back: c.back,
            tags: [],
            ease: 2.5,
            intervalDays: 0,
            repetitions: 0,
            dueAt: new Date(),
            lastReviewedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          cardsTable.push(card);
          return card;
        });

        return {
          ...newDeck,
          cards: include?.cards ? createdCards : undefined,
        };
      }),
      findMany: vi.fn(async ({ where }) => {
        return decksTable
          .filter((d) => {
            if (where?.userId && d.userId !== where.userId) return false;
            if (where?.documentId && d.documentId !== where.documentId) return false;
            return true;
          })
          .map((d) => ({
            ...d,
            cards: cardsTable.filter((c) => c.deckId === d.id),
          }));
      }),
      findUnique: vi.fn(async ({ where }) => {
        const found = decksTable.find((d) => d.id === where.id);
        if (!found) return null;
        return {
          ...found,
          cards: cardsTable.filter((c) => c.deckId === found.id),
        };
      }),
    },
    flashcard: {
      findMany: vi.fn(async ({ where }) => {
        return cardsTable.filter((c) => {
          if (where?.deckId && c.deckId !== where.deckId) return false;
          if (where?.userId && c.userId !== where.userId) return false;
          return true;
        });
      }),
      groupBy: vi.fn(async () => []),
      count: vi.fn(async () => cardsTable.length),
    },
    reviewLog: {
      findMany: vi.fn(async ({ where }) => {
        return reviewLogsTable.filter((r) => r.userId === where?.userId);
      }),
    },
    document: {
      findUnique: vi.fn(async ({ where }) => {
        return documentsTable.find((d) => d.id === where.id) || null;
      }),
    },
  },
}));

vi.mock('../src/services/ai/config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    resolveAiConfig: vi.fn(async () => ({
      provider: 'openai-compatible',
      model: 'ternary-bonsai-2-27b',
      apiKey: 'test-key',
      baseUrl: 'https://api.darkbloom.dev/v1',
    })),
    effectiveMapCharLimit: vi.fn(({ baseUrl } = {}) => (/darkbloom/i.test(baseUrl) ? 4000 : 12000)),
  };
});

vi.mock('../src/services/documentSource.js', () => ({
  loadDocumentSource: vi.fn(async ({ userId, documentId }) => {
    const doc = documentsTable.find((d) => d.id === documentId && d.userId === userId);
    if (!doc) throw new Error('Document not found');
    const chunks = doc.chunks || [
      { id: 'c1', content: 'Microprogramming is a process of writing microcode for control units.', pageStart: 1, pageEnd: 1 },
      { id: 'c2', content: 'Control Address Register holds the address of the microinstruction.', pageStart: 2, pageEnd: 2 },
    ];
    return { doc, chunks };
  }),
  assertGrounded: vi.fn(),
}));

vi.mock('../src/services/ai/provider.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    chatCompletion: vi.fn(),
  };
});

describe('Flashcard Generation & Truncation Recovery Regression Suite', () => {
  let chatCompletion;

  beforeEach(async () => {
    decksTable = [];
    cardsTable = [];
    reviewLogsTable = [];
    documentsTable = [
      {
        id: 'doc-micro',
        userId: 'user-1',
        title: '4.Microprogrammed Control Unit',
        fileExt: 'pptx',
        subjectId: 'sub-1',
        chunks: Array.from({ length: 10 }, (_, i) => ({
          id: `chunk-${i + 1}`,
          content: `Slide ${i + 1}: Microprogrammed control unit concepts and microinstruction formatting.`,
          pageStart: i + 1,
          pageEnd: i + 1,
        })),
      },
    ];

    const providerModule = await import('../src/services/ai/provider.js');
    chatCompletion = providerModule.chatCompletion;
    vi.clearAllMocks();
  });

  it('1. A successful provider response creates a persisted deck with cards', async () => {
    chatCompletion.mockResolvedValue({
      text: JSON.stringify({
        cards: [
          { front: 'What is microprogramming?', back: 'A method of executing control logic using microinstructions.' },
          { front: 'What is CAR?', back: 'Control Address Register holding the microinstruction address.' },
          { front: 'What is Control Memory?', back: 'ROM/RAM holding microprograms.' },
          { front: 'What is a sequencer?', back: 'Hardware determining next microinstruction address.' },
        ],
      }),
      model: 'ternary-bonsai-2-27b',
    });

    const deck = await generateFlashcards({
      userId: 'user-1',
      documentId: 'doc-micro',
      cardCount: 4,
    });

    expect(deck).toBeDefined();
    expect(deck.id).toBeDefined();
    expect(deck.cards.length).toBe(4);
    expect(decksTable.length).toBe(1);
    expect(cardsTable.length).toBe(4);
    expect(cardsTable[0].front).toBe('What is microprogramming?');
  });

  it('2. The expected card count is validated and capped to requested target', async () => {
    const rawCards = Array.from({ length: 20 }, (_, i) => ({
      front: `Question ${i + 1}?`,
      back: `Answer ${i + 1}.`,
    }));
    chatCompletion.mockResolvedValue({
      text: JSON.stringify({ cards: rawCards }),
      model: 'ternary-bonsai-2-27b',
    });

    const deck = await generateFlashcards({
      userId: 'user-1',
      documentId: 'doc-micro',
      cardCount: 8,
    });

    expect(deck.cards.length).toBe(8);
  });

  it('3. Bounded recovery parses completed cards from a truncated output and does not silently fail', async () => {
    // Truncated response simulating output token cutoff
    const truncatedText =
      '{"cards": [' +
      '{"front": "What is CAR?", "back": "Control Address Register."}, ' +
      '{"front": "What is Control Memory?", "back": "ROM holding microcode."}, ' +
      '{"front": "What is a microinstruction?", "back": "Incomplete text...';

    chatCompletion.mockResolvedValue({
      text: truncatedText,
      model: 'ternary-bonsai-2-27b',
      finishReason: 'length',
    });

    const recovered = parseOrRecoverCards(truncatedText);
    expect(recovered.length).toBe(2);
    expect(recovered[0].front).toBe('What is CAR?');
    expect(recovered[1].front).toBe('What is Control Memory?');

    const deck = await generateFlashcards({
      userId: 'user-1',
      documentId: 'doc-micro',
      cardCount: 4,
    });

    expect(deck.cards.length).toBe(2);
    expect(decksTable.length).toBe(1);
  });

  it('4. A completely malformed or empty response throws sanitized error and does not create an empty deck', async () => {
    chatCompletion.mockResolvedValue({
      text: '   ',
      model: 'ternary-bonsai-2-27b',
    });

    await expect(
      generateFlashcards({
        userId: 'user-1',
        documentId: 'doc-micro',
        cardCount: 8,
      })
    ).rejects.toThrow(/No valid flashcards could be generated/);

    expect(decksTable.length).toBe(0);
    expect(cardsTable.length).toBe(0);
  });

  it('5. Completed deck has retrievable cards in PostgreSQL', async () => {
    chatCompletion.mockResolvedValue({
      text: JSON.stringify({
        cards: [
          { front: 'Term 1', back: 'Def 1' },
          { front: 'Term 2', back: 'Def 2' },
        ],
      }),
      model: 'ternary-bonsai-2-27b',
    });

    const deck = await generateFlashcards({
      userId: 'user-1',
      documentId: 'doc-micro',
      cardCount: 4,
    });

    const foundCards = cardsTable.filter((c) => c.deckId === deck.id);
    expect(foundCards.length).toBe(2);
    expect(foundCards[0].deckId).toBe(deck.id);
  });

  it('6. Uses the correct document ID and user ID on deck and cards', async () => {
    chatCompletion.mockResolvedValue({
      text: JSON.stringify({
        cards: [{ front: 'Term 1', back: 'Def 1' }],
      }),
      model: 'ternary-bonsai-2-27b',
    });

    const deck = await generateFlashcards({
      userId: 'user-1',
      documentId: 'doc-micro',
      cardCount: 4,
    });

    expect(deck.userId).toBe('user-1');
    expect(deck.documentId).toBe('doc-micro');
    expect(deck.subjectId).toBe('sub-1');
    expect(cardsTable[0].userId).toBe('user-1');
  });

  it('7. Existing decks and review history remain intact when generating a new deck', async () => {
    // Pre-existing deck with review logs
    decksTable.push({
      id: 'existing-deck-1',
      userId: 'user-1',
      documentId: 'doc-micro',
      name: 'Old Deck',
      createdAt: new Date('2026-10-01'),
      updatedAt: new Date('2026-10-01'),
    });
    cardsTable.push({
      id: 'old-card-1',
      deckId: 'existing-deck-1',
      userId: 'user-1',
      front: 'Old Question',
      back: 'Old Answer',
      repetitions: 3,
      intervalDays: 10,
    });
    reviewLogsTable.push({
      id: 'log-1',
      userId: 'user-1',
      cardId: 'old-card-1',
      rating: 'GOOD',
    });

    chatCompletion.mockResolvedValue({
      text: JSON.stringify({
        cards: [{ front: 'New Question', back: 'New Answer' }],
      }),
      model: 'ternary-bonsai-2-27b',
    });

    const newDeck = await generateFlashcards({
      userId: 'user-1',
      documentId: 'doc-micro',
      cardCount: 4,
    });

    expect(decksTable.length).toBe(2);
    expect(decksTable.some((d) => d.id === 'existing-deck-1')).toBe(true);
    expect(cardsTable.some((c) => c.id === 'old-card-1')).toBe(true);
    expect(reviewLogsTable.length).toBe(1);
    expect(newDeck.id).not.toBe('existing-deck-1');
  });

  it('8. The 12-card selection is respected when sufficient valid output is available', async () => {
    const twelveCards = Array.from({ length: 14 }, (_, i) => ({
      front: `Microprogrammed Concept ${i + 1}`,
      back: `Description ${i + 1}`,
    }));

    chatCompletion.mockResolvedValue({
      text: JSON.stringify({ cards: twelveCards }),
      model: 'ternary-bonsai-2-27b',
    });

    const deck = await generateFlashcards({
      userId: 'user-1',
      documentId: 'doc-micro',
      cardCount: 12,
    });

    expect(deck.cards.length).toBe(12);
  });

  it('9. buildCardBatches applies provider-aware limits and bounds card counts per batch', () => {
    const chunks = Array.from({ length: 15 }, (_, i) => ({
      id: `c-${i}`,
      content: 'x'.repeat(400), // 15 * 400 = 6000 chars
    }));

    // For Darkbloom (4000 maxChars), 6000 chars is divided into 2 batches
    const darkbloomBatches = buildCardBatches(chunks, 4000, 12);
    expect(darkbloomBatches.length).toBeGreaterThanOrEqual(2);

    // Standard 12000 limit with 12 cards desired batches (Math.ceil(12/8) = 2)
    const batches = buildCardBatches(chunks, 12000, 12);
    expect(batches.length).toBeGreaterThanOrEqual(1);
  });

  it('10. parseOrRecoverCards handles markdown fences, unescaped whitespace, and schema violations', () => {
    const fenced =
      '```json\n' +
      '{\n' +
      '  "cards": [\n' +
      '    {"front": "What is ROM?", "back": "Read Only Memory"},\n' +
      '    {"front": "What is RAM?", "back": "Random Access Memory"}\n' +
      '  ]\n' +
      '}\n' +
      '```';

    const cards = parseOrRecoverCards(fenced);
    expect(cards.length).toBe(2);
    expect(cards[0].front).toBe('What is ROM?');
    expect(cards[1].front).toBe('What is RAM?');
  });

  /* ── Custom quantities ─────────────────────────────────────────────────── */

  // Each call writes only `per` new cards (a model that stops short), numbered so they are all distinct
  const shortWriter = (per) => {
    let n = 0;
    return async () => ({ text: JSON.stringify({ cards: Array.from({ length: per }, () => { n += 1; return { front: `Distinct question ${n}?`, back: `Answer ${n}.` }; }) }) });
  };

  it('11. asks for exactly the number chosen, and tops up a shortfall with new cards until it is reached', async () => {
    chatCompletion.mockImplementation(shortWriter(3));
    const deck = await generateFlashcards({ userId: 'user-1', documentId: 'doc-micro', cardCount: 10 });
    expect(deck.cards).toHaveLength(10);
    expect(new Set(deck.cards.map((c) => c.front)).size).toBe(10); // all different, none copied to make up the number
    expect(deck.requested).toBe(10);
    const prompts = chatCompletion.mock.calls.map(([req]) => req.messages[0].content);
    expect(prompts[0]).toMatch(/Create exactly \d+ cards/);
    expect(prompts.at(-1)).toMatch(/must be NEW: do not repeat or rephrase any of these existing card fronts:\n- Distinct question 1\?/);
    expect(chatCompletion.mock.calls.length).toBeLessThanOrEqual(2 + 10); // the planned calls plus a bounded number of top-ups
  });

  it('12. never pads with duplicates when the document runs out of material, and stops asking', async () => {
    chatCompletion.mockResolvedValue({ text: JSON.stringify({ cards: [{ front: 'Only fact?', back: 'This one.' }, { front: 'Second fact?', back: 'That one.' }] }) });
    const deck = await generateFlashcards({ userId: 'user-1', documentId: 'doc-micro', cardCount: 15 });
    expect(deck.cards.map((c) => c.front)).toEqual(['Only fact?', 'Second fact?']);
    expect(deck.requested).toBe(15);
    const planned = chatCompletion.mock.calls.filter(([req]) => !/must be NEW/.test(req.messages[0].content)).length;
    expect(chatCompletion.mock.calls.length).toBe(planned + 1); // one top-up added nothing new, so it stopped
  });

  it('13. honours small and larger custom counts within the limits', async () => {
    for (const cardCount of [1, 5, 23]) {
      chatCompletion.mockReset();
      chatCompletion.mockImplementation(shortWriter(8));
      const deck = await generateFlashcards({ userId: 'user-1', documentId: 'doc-micro', cardCount });
      expect(deck.cards).toHaveLength(cardCount);
    }
  });
});
//
