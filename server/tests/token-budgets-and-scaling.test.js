import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  providerTokenCeiling,
  isReasoningModel,
  calculateItemTokenBudget,
  PROVIDER_DEFAULT_OUTPUT_TOKEN_LIMITS,
} from '../src/services/ai/config.js';
import {
  generateQuiz,
  parseOrRecoverQuiz,
  buildQuizBatches,
  planQuizTasks,
  SingleQuestionSchema,
  GeneratedQuizSchema,
  MAX_QUIZ_PER_CALL,
} from '../src/services/ai/quiz.js';
import {
  generateFlashcards,
  parseOrRecoverCards,
  buildCardBatches,
  planCardTasks,
  CardItemSchema,
  GeneratedCardsSchema,
  MAX_CARDS_PER_CALL,
} from '../src/services/ai/flashcards.js';

process.env.NODE_ENV = 'test';

// In-memory mock database tables
let quizzesTable = [];
let quizQuestionsTable = [];
let decksTable = [];
let cardsTable = [];
let jobsTable = [];
let documentsTable = [];

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    quiz: {
      create: vi.fn(async ({ data, include }) => {
        const quizId = `quiz-${quizzesTable.length + 1}`;
        const newQuiz = {
          id: quizId,
          userId: data.userId,
          documentId: data.documentId,
          subjectId: data.subjectId,
          title: data.title,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        quizzesTable.push(newQuiz);

        const createdQuestions = (data.questions?.create ?? []).map((q, idx) => {
          const question = {
            id: `qq-${quizQuestionsTable.length + 1}-${idx}`,
            quizId,
            idx: q.idx,
            type: q.type,
            prompt: q.prompt,
            options: q.options ?? null,
            correctIndex: q.correctIndex ?? null,
            referenceAnswer: q.referenceAnswer ?? null,
            explanation: q.explanation ?? null,
          };
          quizQuestionsTable.push(question);
          return question;
        });

        return {
          ...newQuiz,
          questions: include?.questions ? createdQuestions : undefined,
        };
      }),
    },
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
    },
    generationJob: {
      findUnique: vi.fn(async ({ where }) => {
        return jobsTable.find((j) => j.id === where.id) || null;
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        const matches = jobsTable.filter((j) => {
          if (where.id && j.id !== where.id) return false;
          if (where.status && j.status !== where.status) return false;
          return true;
        });
        for (const j of matches) {
          Object.assign(j, data);
        }
        return { count: matches.length };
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
  };
});

vi.mock('../src/services/documentSource.js', () => ({
  loadDocumentSource: vi.fn(async ({ userId, documentId }) => {
    const doc = documentsTable.find((d) => d.id === documentId && d.userId === userId);
    if (!doc) throw new Error('Document not found');
    return { doc, chunks: doc.chunks || [] };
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

describe('Token Budgets & Output Scaling Suite', () => {
  let chatCompletion;

  beforeEach(async () => {
    quizzesTable = [];
    quizQuestionsTable = [];
    decksTable = [];
    cardsTable = [];
    jobsTable = [];
    documentsTable = [
      {
        id: 'doc-bench',
        userId: 'user-1',
        title: 'Distributed Systems & Operating Systems',
        fileExt: 'pdf',
        subjectId: 'sub-1',
        chunks: Array.from({ length: 8 }, (_, i) => ({
          id: `chunk-${i + 1}`,
          content: `Section ${i + 1}: Detailed principles of mutual exclusion, semaphore algorithms, and distributed transactions. ` + 'x'.repeat(500),
          pageStart: i + 1,
          pageEnd: i + 1,
        })),
      },
    ];

    const providerModule = await import('../src/services/ai/provider.js');
    chatCompletion = providerModule.chatCompletion;
    vi.clearAllMocks();
  });

  afterEach(() => {
    delete process.env.AI_MAX_OUTPUT_TOKENS;
  });

  // 1. Quiz token budgets increase appropriately for larger requested outputs
  it('1. Quiz token budgets increase appropriately for larger requested outputs', () => {
    const darkbloomCfg = {
      provider: 'openai-compatible',
      baseUrl: 'https://api.darkbloom.dev/v1',
      model: 'ternary-bonsai-2-27b',
    };

    const budget3 = calculateItemTokenBudget({ feature: 'quiz', itemCount: 3, cfg: darkbloomCfg });
    const budget6 = calculateItemTokenBudget({ feature: 'quiz', itemCount: 6, cfg: darkbloomCfg });

    expect(budget6).toBeGreaterThan(budget3);
    // Darkbloom reasoning base (2048) + 6*360 = 4208, well exceeding old 2048 limit
    expect(budget3).toBeGreaterThan(2048);
    expect(budget6).toBeGreaterThan(4000);
  });

  // 2. Flashcard token budgets increase appropriately for larger requested outputs
  it('2. Flashcard token budgets increase appropriately for larger requested outputs', () => {
    const darkbloomCfg = {
      provider: 'openai-compatible',
      baseUrl: 'https://api.darkbloom.dev/v1',
      model: 'ternary-bonsai-2-27b',
    };

    const budget4 = calculateItemTokenBudget({ feature: 'flashcards', itemCount: 4, cfg: darkbloomCfg });
    const budget8 = calculateItemTokenBudget({ feature: 'flashcards', itemCount: 8, cfg: darkbloomCfg });

    expect(budget8).toBeGreaterThan(budget4);
    // Darkbloom base reasoning (2048) + 8*140 = 3168, well exceeding old 1500 limit
    expect(budget4).toBeGreaterThan(1500);
    expect(budget8).toBeGreaterThan(3000);
  });

  // 3. Each batch receives a budget based on its actual planned item count
  it('3. Each batch receives a budget based on its actual planned item count', async () => {
    const requestedMaxTokens = [];
    chatCompletion.mockImplementation(async (params) => {
      requestedMaxTokens.push(params.maxTokens);
      return {
        text: JSON.stringify({
          questions: [
            { type: 'MCQ', prompt: `Question on ${params.messages[0].content.slice(0, 20)}?`, options: ['Opt A', 'Opt B'], correctIndex: 0 },
            { type: 'SHORT_ANSWER', prompt: 'Explain semaphores?', referenceAnswer: 'Synchronization variable.' },
          ],
        }),
        model: 'ternary-bonsai-2-27b',
      };
    });

    await generateQuiz({
      userId: 'user-1',
      documentId: 'doc-bench',
      questionCount: 10,
    });

    // 10 questions planned across batches (e.g. 5 questions per call)
    expect(requestedMaxTokens.length).toBeGreaterThanOrEqual(2);
    for (const tokens of requestedMaxTokens) {
      // Each batch receives a budget tailored to its per-call planned count (~5 items: 2048 + 5*360 = 3848)
      expect(tokens).toBeGreaterThanOrEqual(2560);
      expect(tokens).toBeLessThan(8192);
    }
  });

  // 4. The configured provider's hard token ceiling is respected
  it('4. The configured provider hard token ceiling is respected', () => {
    expect(providerTokenCeiling({ provider: 'gemini' })).toBe(16_384);
    expect(providerTokenCeiling({ provider: 'groq' })).toBe(16_384);
    expect(providerTokenCeiling({ provider: 'anthropic' })).toBe(16_384);
    expect(providerTokenCeiling({ provider: 'openai-compatible', baseUrl: 'https://api.darkbloom.dev/v1' })).toBe(16_384);
    expect(providerTokenCeiling({ provider: 'openai' })).toBe(8192);

    // Configurable override via env
    process.env.AI_MAX_OUTPUT_TOKENS = '6500';
    expect(providerTokenCeiling({ provider: 'openai' })).toBe(6500);
    expect(providerTokenCeiling({ provider: 'openai-compatible', baseUrl: 'https://api.darkbloom.dev/v1' })).toBe(6500);

    // Massive count is clamped to the ceiling
    const budgetHuge = calculateItemTokenBudget({
      feature: 'quiz',
      itemCount: 100,
      provider: 'openai',
    });
    expect(budgetHuge).toBe(6500);
  });

  // 5. Requests exceeding the per-response budget are split safely
  it('5. Requests exceeding the per-response budget are split safely into bounded tasks', () => {
    const dummyChunks = [{ id: 'c1', content: 'Distributed database consensus algorithm Paxos and Raft.' }];

    // Requesting 20 quiz questions with only 1 chunk:
    const quizBatches = buildQuizBatches(dummyChunks, 12000, 20);
    const quizTasks = planQuizTasks({ batches: quizBatches, targetQuestions: 20 });

    expect(quizTasks.length).toBeGreaterThanOrEqual(4);
    for (const t of quizTasks) {
      expect(t.plannedCount).toBeLessThanOrEqual(MAX_QUIZ_PER_CALL);
    }
    const sumQuiz = quizTasks.reduce((acc, t) => acc + t.plannedCount, 0);
    expect(sumQuiz).toBe(20);

    // Requesting 24 flashcards with 1 chunk:
    const cardBatches = buildCardBatches(dummyChunks, 12000, 24);
    const cardTasks = planCardTasks({ batches: cardBatches, targetCards: 24 });

    expect(cardTasks.length).toBeGreaterThanOrEqual(3);
    for (const t of cardTasks) {
      expect(t.plannedCount).toBeLessThanOrEqual(MAX_CARDS_PER_CALL);
    }
    const sumCards = cardTasks.reduce((acc, t) => acc + t.plannedCount, 0);
    expect(sumCards).toBe(24);
  });

  // 6. A truncated quiz response is not treated as successful
  it('6. A truncated quiz response is detected, recovered, and triggers adaptive sub-splitting', async () => {
    // 1st call returns truncated JSON with finishReason: 'length'
    const truncatedQuiz =
      '{"questions": [' +
      '{"type": "MCQ", "prompt": "What is mutual exclusion?", "options": ["One process at a time", "Concurrent writes"], "correctIndex": 0}, ' +
      '{"type": "SHORT_ANSWER", "prompt": "What is a semaphore?", "referenceAnswer": "An integer counter."}, ' +
      '{"type": "MCQ", "prompt": "What is a deadlock?", "options": ["Unfinished state...';

    let callCount = 0;
    chatCompletion.mockImplementation(async ({ messages }) => {
      callCount++;
      if (callCount === 1) {
        const res = {
          text: truncatedQuiz,
          model: 'ternary-bonsai-2-27b',
        };
        Object.defineProperty(res, 'finishReason', { value: 'length', enumerable: false });
        return res;
      }
      // Sub-split call completes the remaining questions
      return {
        text: JSON.stringify({
          questions: [
            { type: 'MCQ', prompt: 'What is starvation in OS?', options: ['Indefinite delay', 'Deadlock'], correctIndex: 0 },
            { type: 'SHORT_ANSWER', prompt: 'Define atomic operation.', referenceAnswer: 'All-or-nothing execution.' },
          ],
        }),
        model: 'ternary-bonsai-2-27b',
      };
    });

    const quiz = await generateQuiz({
      userId: 'user-1',
      documentId: 'doc-bench',
      questionCount: 4,
    });

    // Proves the truncated response was NOT accepted as complete success:
    // It rescued 2 questions from the truncated response, sub-split for the remaining, and generated 4 total!
    expect(callCount).toBeGreaterThanOrEqual(2);
    expect(quiz.questions.length).toBe(4);
    expect(quiz.questions[0].prompt).toBe('What is mutual exclusion?');
    expect(quiz.questions[1].prompt).toBe('What is a semaphore?');
    expect(quiz.questions[2].prompt).toBe('What is starvation in OS?');
  });

  // 7. A truncated flashcard response is not treated as successful
  it('7. A truncated flashcard response triggers adaptive sub-splitting to reach target', async () => {
    const truncatedCards =
      '{"cards": [' +
      '{"front": "What is a semaphore?", "back": "A synchronization primitive."}, ' +
      '{"front": "What is a mutex?", "back": "A mutual exclusion lock."}, ' +
      '{"front": "What is a spinlock?", "back": "A lock where thread loops...';

    let callCount = 0;
    chatCompletion.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        const res = {
          text: truncatedCards,
          model: 'ternary-bonsai-2-27b',
        };
        Object.defineProperty(res, 'finishReason', { value: 'length', enumerable: false });
        return res;
      }
      return {
        text: JSON.stringify({
          cards: [
            { front: 'What is starvation?', back: 'A process never receives required resources.' },
            { front: 'What is deadlock?', back: 'Processes permanently blocked waiting for each other.' },
          ],
        }),
        model: 'ternary-bonsai-2-27b',
      };
    });

    const deck = await generateFlashcards({
      userId: 'user-1',
      documentId: 'doc-bench',
      cardCount: 4,
    });

    expect(callCount).toBeGreaterThanOrEqual(2);
    expect(deck.cards.length).toBe(4);
    expect(deck.cards[0].front).toBe('What is a semaphore?');
    expect(deck.cards[1].front).toBe('What is a mutex?');
    expect(deck.cards[2].front).toBe('What is starvation?');
  });

  // 8. Valid completed batches are preserved when a later batch fails
  it('8. Valid completed batches are preserved when a later batch fails', async () => {
    let callIndex = 0;
    chatCompletion.mockImplementation(async () => {
      callIndex++;
      if (callIndex === 1) {
        return {
          text: JSON.stringify({
            questions: [
              { type: 'MCQ', prompt: 'Question Batch One A?', options: ['Yes', 'No'], correctIndex: 0 },
              { type: 'MCQ', prompt: 'Question Batch One B?', options: ['Yes', 'No'], correctIndex: 1 },
              { type: 'SHORT_ANSWER', prompt: 'Question Batch One C?', referenceAnswer: 'Answer C' },
            ],
          }),
          model: 'ternary-bonsai-2-27b',
        };
      }
      // Second batch fails completely with provider 500 error
      throw new Error('Provider 500 internal server error');
    });

    const quiz = await generateQuiz({
      userId: 'user-1',
      documentId: 'doc-bench',
      questionCount: 6,
    });

    // Batch 0 questions were NOT discarded when Batch 1 failed
    expect(quiz.questions.length).toBe(3);
    expect(quiz.questions[0].prompt).toBe('Question Batch One A?');
    expect(quiz.questions[1].prompt).toBe('Question Batch One B?');
    expect(quiz.questions[2].prompt).toBe('Question Batch One C?');
  });

  // 9. Resumption does not regenerate completed batches unnecessarily
  it('9. Resumption reuses saved checkpoints without re-calling the provider', async () => {
    const existingJob = {
      id: 'job-resumed-1',
      userId: 'user-1',
      documentId: 'doc-bench',
      type: 'QUIZ',
      status: 'RUNNING',
      progress: {
        stage: 'Generating quiz questions (1 of 2 sections)',
        partials: [
          {
            taskIdx: 0,
            questions: [
              { type: 'MCQ', prompt: 'Cached Question 1?', options: ['A', 'B'], correctIndex: 0 },
              { type: 'SHORT_ANSWER', prompt: 'Cached Question 2?', referenceAnswer: 'Ans 2' },
            ],
          },
        ],
      },
    };
    jobsTable.push(existingJob);

    let providerCalls = 0;
    chatCompletion.mockImplementation(async () => {
      providerCalls++;
      return {
        text: JSON.stringify({
          questions: [
            { type: 'MCQ', prompt: 'Newly Generated Question 3?', options: ['A', 'B'], correctIndex: 1 },
            { type: 'SHORT_ANSWER', prompt: 'Newly Generated Question 4?', referenceAnswer: 'Ans 4' },
          ],
        }),
        model: 'ternary-bonsai-2-27b',
      };
    });

    const quiz = await generateQuiz({
      userId: 'user-1',
      documentId: 'doc-bench',
      questionCount: 4,
      jobId: 'job-resumed-1',
    });

    // Task 0 was reused from checkpoint; provider was only called for Task 1
    expect(providerCalls).toBe(1);
    expect(quiz.questions.length).toBe(4);
    expect(quiz.questions[0].prompt).toBe('Cached Question 1?');
    expect(quiz.questions[1].prompt).toBe('Cached Question 2?');
    expect(quiz.questions[2].prompt).toBe('Newly Generated Question 3?');
  });

  // 10. The requested final question/card count is respected when sufficient valid output is available
  it('10. The requested final question/card count is respected when sufficient valid output is available', async () => {
    chatCompletion.mockImplementation(async () => {
      return {
        text: JSON.stringify({
          questions: Array.from({ length: 8 }, (_, i) => ({
            type: 'MCQ',
            prompt: `Unique prompt for item number ${i + 1}?`,
            options: ['Option 1', 'Option 2'],
            correctIndex: 0,
          })),
        }),
        model: 'ternary-bonsai-2-27b',
      };
    });

    const quiz = await generateQuiz({
      userId: 'user-1',
      documentId: 'doc-bench',
      questionCount: 7,
    });

    // Requested 7 questions, 8 generated per task, exactly 7 kept
    expect(quiz.questions.length).toBe(7);
  });

  // 11. Existing quiz and flashcard schema validation still works
  it('11. Existing quiz and flashcard schema validation still works', () => {
    // Flashcard schema
    expect(() => CardItemSchema.parse({ front: 'ab', back: 'test' })).toThrow(/front too short/);
    expect(() => CardItemSchema.parse({ front: 'valid front', back: '' })).toThrow(/back too short/);
    expect(CardItemSchema.parse({ front: 'valid front', back: 'valid back' })).toEqual({
      front: 'valid front',
      back: 'valid back',
    });

    // Quiz SingleQuestionSchema
    expect(() =>
      SingleQuestionSchema.parse({
        type: 'MCQ',
        prompt: 'Valid question prompt?',
        options: ['A', 'B'],
        correctIndex: 3, // out of range
      })
    ).toThrow(/correctIndex out of range/);

    expect(() =>
      SingleQuestionSchema.parse({
        type: 'MCQ',
        prompt: 'Only one option?',
        options: ['Only A'],
        correctIndex: 0,
      })
    ).toThrow();

    expect(() =>
      SingleQuestionSchema.parse({
        type: 'SHORT_ANSWER',
        prompt: 'No reference answer?',
      })
    ).toThrow();

    const validMcq = SingleQuestionSchema.parse({
      type: 'MCQ',
      prompt: 'Valid multiple choice?',
      options: ['Alpha', 'Beta'],
      correctIndex: 1,
    });
    expect(validMcq.correctIndex).toBe(1);

    const validShort = SingleQuestionSchema.parse({
      type: 'SHORT_ANSWER',
      prompt: 'Valid short answer question?',
      referenceAnswer: 'Accurate model answer.',
    });
    expect(validShort.referenceAnswer).toBe('Accurate model answer.');
  });
});
//
