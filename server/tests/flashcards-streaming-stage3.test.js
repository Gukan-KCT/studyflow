import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

const { db, chatMock } = vi.hoisted(() => ({
  db: { decks: [], cards: [], jobs: new Map() },
  chatMock: vi.fn(),
}));

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    deck: {
      create: vi.fn(async ({ data, include }) => {
        const deckId = `deck-${db.decks.length + 1}`;
        const row = { id: deckId, ...data, createdAt: new Date(), updatedAt: new Date() };
        db.decks.push(row);
        const cards = (data.cards?.create ?? []).map((c, i) => {
          const card = { id: `c-${i}`, deckId, ...c };
          db.cards.push(card);
          return card;
        });
        return { ...row, cards: include?.cards ? cards : undefined };
      }),
    },
    generationJob: {
      findUnique: vi.fn(async ({ where }) => db.jobs.get(where.id) ?? null),
    },
  },
}));

vi.mock('../src/services/ai/config.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resolveAiConfig: vi.fn(async () => ({
    provider: 'openai-compatible',
    model: 'ternary-bonsai-2-27b',
    apiKey: 'test-key',
    baseUrl: 'https://api.darkbloom.dev/v1',
  })),
  effectiveMapCharLimit: vi.fn(() => 4000),
}));

vi.mock('../src/services/documentSource.js', () => ({
  loadDocumentSource: vi.fn(async () => ({
    doc: { id: 'doc-1', userId: 'u1', title: 'Networks', fileExt: 'pdf', subjectId: null },
    chunks: [
      { pageStart: 1, pageEnd: 1, content: 'TCP provides reliable ordered byte-stream delivery using sequence numbers and ACKs.' },
      { pageStart: 2, pageEnd: 2, content: 'UDP provides connectionless best-effort datagram delivery with lower overhead.' },
    ],
  })),
  assertGrounded: vi.fn(),
}));

vi.mock('../src/services/ai/provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chatCompletion: (...args) => chatMock(...args),
}));

const { generateFlashcards } = await import('../src/services/ai/flashcards.js');
const { registerJobSubscriber, getJobSnapshot } = await import('../src/services/jobStream.js');

function subscribe(jobId) {
  const events = [];
  registerJobSubscriber(jobId, {
    writeHead: vi.fn(),
    flushHeaders: vi.fn(),
    write: (chunk) => {
      if (chunk.includes('event: card_completed')) {
        const m = chunk.match(/data:\s*(.+)/);
        if (m) events.push({ type: 'card_completed', data: JSON.parse(m[1]) });
      }
    },
    end: vi.fn(),
    on: vi.fn(),
    writableEnded: false,
    destroyed: false,
  }, { headers: {}, query: {} });
  return events;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  db.decks = [];
  db.cards = [];
  db.jobs.clear();
  chatMock.mockReset();
});

describe('Stage 3 — Flash Cards item-by-item streaming', () => {
  it('emits each validated unique card immediately while the provider stream is still open, strictly AFTER checkpoint persistence', async () => {
    const jobId = 'fc-live-001';
    const order = [];
    const events = [];
    registerJobSubscriber(jobId, {
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      write: (chunk) => {
        if (chunk.includes('event: card_completed')) {
          const m = chunk.match(/data:\s*(.+)/);
          if (m) {
            const parsed = JSON.parse(m[1]);
            events.push({ type: 'card_completed', data: parsed });
            order.push(`emit:${events.length}`);
          }
        }
      },
      end: vi.fn(),
      on: vi.fn(),
      writableEnded: false,
      destroyed: false,
    }, { headers: {}, query: {} });

    const onProgress = vi.fn(async (p) => {
      if (p.cardsDone && p.done === 0) order.push(`persist:${p.cardsDone}`);
    });

    const origWriteEvents = registerJobSubscriber;
    expect(origWriteEvents).toBeDefined();

    let releaseStream;
    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      onDelta('{"cards":[');
      // Card 1 arrives across two chunks
      onDelta('{"front":"What does TCP guarantee?","back":');
      onDelta('"Reliable ordered byte-stream delivery."}');
      await delay(20);
      // Card 1 MUST already be emitted BEFORE the provider call finishes!
      const afterCard1 = events.length;

      // Invalid card (front too short) — must NOT emit
      onDelta(',{"front":"x","back":"Invalid"}');
      // Duplicate card (case/whitespace variant) — must NOT emit
      onDelta(',{"front":"  what does  tcp guarantee? ","back":"Duplicate"}');
      // Card 2 arrives
      onDelta(',{"front":"What is UDP?","back":"Connectionless best-effort datagram delivery."}');
      await delay(20);
      const afterCard2 = events.length;

      expect(afterCard1).toBe(1);
      expect(afterCard2).toBe(2);

      await new Promise((r) => { releaseStream = r; r(); });
      onDelta(']}');
      return {
        text: '{"cards":[{"front":"What does TCP guarantee?","back":"Reliable ordered byte-stream delivery."},{"front":"x","back":"Invalid"},{"front":"  what does  tcp guarantee? ","back":"Duplicate"},{"front":"What is UDP?","back":"Connectionless best-effort datagram delivery."}]}',
        finishReason: 'stop',
      };
    });

    // Top-up returns 0 extra (mock stops)
    chatMock.mockResolvedValue({ text: '{"cards":[]}', finishReason: 'stop' });

    const deck = await generateFlashcards({
      userId: 'u1',
      documentId: 'doc-1',
      cardCount: 2,
      jobId,
      onProgress,
    });

    expect(releaseStream).toBeDefined();
    expect(deck.cards).toHaveLength(2);
    expect(events.map((e) => e.data.card.front)).toEqual([
      'What does TCP guarantee?',
      'What is UDP?',
    ]);
    // Persistence strictly preceded card_completed emission for every card
    expect(order).toEqual(['persist:1', 'emit:1', 'persist:2', 'emit:2']);
    expect(getJobSnapshot(jobId).items).toHaveLength(2);
  });

  it('streams top-up cards progressively and deduplicates against existing resumed checkpoint cards', async () => {
    const jobId = 'fc-topup-002';
    db.jobs.set(jobId, {
      id: jobId,
      progress: {
        partials: [
          {
            taskIdx: 0,
            cards: [{ front: 'What is TCP?', back: 'Reliable transport protocol.' }],
          },
        ],
      },
    });
    const events = subscribe(jobId);

    // First planned call (taskIdx 1) is short by 1 card; top-up fills it via streaming
    chatMock
      .mockImplementationOnce(async ({ onDelta }) => {
        onDelta('{"cards":[{"front":"what is tcp?","back":"Duplicate of checkpoint"},');
        onDelta('{"front":"What is UDP?","back":"Connectionless datagram protocol."}]}');
        return {
          text: '{"cards":[{"front":"what is tcp?","back":"Duplicate of checkpoint"},{"front":"What is UDP?","back":"Connectionless datagram protocol."}]}',
          finishReason: 'stop',
        };
      })
      .mockImplementationOnce(async ({ onDelta }) => {
        onDelta('{"cards":[{"front":"What are sequence numbers?","back":"Track byte order in TCP."}]}');
        await delay(15);
        expect(events.some((e) => e.data.card.front === 'What are sequence numbers?')).toBe(true);
        return {
          text: '{"cards":[{"front":"What are sequence numbers?","back":"Track byte order in TCP."}]}',
          finishReason: 'stop',
        };
      });

    const deck = await generateFlashcards({
      userId: 'u1',
      documentId: 'doc-1',
      cardCount: 3,
      jobId,
    });

    expect(deck.cards).toHaveLength(3);
    // Duplicate of resumed checkpoint was never emitted; top-up card WAS emitted progressively!
    expect(events.map((e) => e.data.card.front)).toEqual([
      'What is UDP?',
      'What are sequence numbers?',
    ]);
  });

  it('cancellation blocks late card creation and emission', async () => {
    const jobId = 'fc-cancel-003';
    const events = subscribe(jobId);
    const ac = new AbortController();

    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      onDelta('{"cards":[{"front":"Card before cancel?","back":"Allowed."}');
      await delay(20);
      ac.abort();
      // Late chunk arriving AFTER abort must be ignored
      onDelta(',{"front":"Card after cancel?","back":"Forbidden."}]}');
      await delay(20);
      throw Object.assign(new Error('Generation cancelled by user'), { kind: 'cancelled' });
    });

    await expect(
      generateFlashcards({ userId: 'u1', documentId: 'doc-1', cardCount: 2, jobId, signal: ac.signal })
    ).rejects.toThrow(/cancelled/i);

    expect(events.map((e) => e.data.card.front)).not.toContain('Card after cancel?');
    expect(db.decks).toHaveLength(0);
  });

  it('preserves earlier valid cards on truncation and recovers remaining items without duplicates', async () => {
    const jobId = 'fc-trunc-004';
    const events = subscribe(jobId);

    chatMock
      .mockImplementationOnce(async ({ onDelta }) => {
        onDelta('{"cards":[{"front":"First valid card?","back":"First answer."},{"front":"Cut off');
        return {
          text: '{"cards":[{"front":"First valid card?","back":"First answer."},{"front":"Cut off',
          finishReason: 'length',
        };
      })
      .mockImplementationOnce(async ({ onDelta }) => {
        onDelta('{"cards":[{"front":"first valid card?","back":"Dup"},');
        onDelta('{"front":"Second recovered card?","back":"Second answer."}]}');
        return {
          text: '{"cards":[{"front":"first valid card?","back":"Dup"},{"front":"Second recovered card?","back":"Second answer."}]}',
          finishReason: 'stop',
        };
      });

    const deck = await generateFlashcards({
      userId: 'u1',
      documentId: 'doc-1',
      cardCount: 2,
      jobId,
    });

    expect(deck.cards).toHaveLength(2);
    expect(events.map((e) => e.data.card.front)).toEqual([
      'First valid card?',
      'Second recovered card?',
    ]);
  });

  it('preserves existing buffered JSON mode when provider returns text without streaming deltas', async () => {
    const jobId = 'fc-buf-005';
    const events = subscribe(jobId);
    chatMock.mockResolvedValueOnce({
      text: JSON.stringify({
        cards: [
          { front: 'Buffered card 1?', back: 'Answer 1.' },
          { front: 'Buffered card 2?', back: 'Answer 2.' },
        ],
      }),
      finishReason: 'stop',
    });

    const deck = await generateFlashcards({ userId: 'u1', documentId: 'doc-1', cardCount: 2, jobId });
    expect(deck.cards).toHaveLength(2);
    expect(events).toHaveLength(2);
  });
});
