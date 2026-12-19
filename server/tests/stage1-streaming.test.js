import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

const { activeCfgRef, chatCalls, chatImplRef, jobsState } = vi.hoisted(() => ({
  activeCfgRef: { current: null },
  chatCalls: [],
  chatImplRef: { current: null },
  jobsState: { rows: new Map() },
}));

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    document: { findUnique: vi.fn(async () => ({ id: 'doc-1', title: 'OS Notes', fileExt: 'pdf', subjectId: null })) },
    summary: {
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async ({ create, update }) => ({ id: 'sum-1', ...create, ...update })),
    },
    deck: {
      create: vi.fn(async ({ data }) => ({
        id: 'deck-1',
        ...data,
        cards: (data.cards?.create ?? []).map((c, i) => ({ id: `c-${i}`, ...c })),
      })),
    },
    quiz: {
      create: vi.fn(async ({ data }) => ({
        id: 'quiz-1',
        ...data,
        questions: (data.questions?.create ?? []).map((q, i) => ({ id: `q-${i}`, ...q })),
      })),
    },
    generationJob: {
      findUnique: vi.fn(async ({ where }) => jobsState.rows.get(where.id) ?? null),
    },
  },
  waitForDatabase: vi.fn(),
}));

vi.mock('../src/services/documentSource.js', () => ({
  loadDocumentSource: vi.fn(async () => ({
    doc: { id: 'doc-1', title: 'OS Notes', fileExt: 'pdf', subjectId: null },
    source: 'markdown',
    unit: 'page',
    chunks: [
      { chunkId: 'ch-1', pageStart: 1, pageEnd: 1, content: 'Paging divides virtual memory into fixed-size pages mapped by a page table.' },
    ],
  })),
  assertGrounded: vi.fn(),
  assertGroundedVocabulary: vi.fn(),
}));

vi.mock('../src/services/retrieval.js', () => ({
  retrieveChunks: vi.fn(async () => [
    { chunkId: 'ch-1', score: 1, pageStart: 1, pageEnd: 1, content: 'Paging divides virtual memory into fixed-size pages.', snippet: 'Paging...' },
  ]),
}));

vi.mock('../src/services/ai/config.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resolveAiConfig: vi.fn(async () => activeCfgRef.current),
}));

vi.mock('../src/services/ai/provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chatCompletion: vi.fn(async (opts) => {
    chatCalls.push(opts);
    return chatImplRef.current(opts);
  }),
}));

const { loadDocumentSource } = await import('../src/services/documentSource.js');
const { generateSummary } = await import('../src/services/ai/tasks.js');
const { generateFlashcards } = await import('../src/services/ai/flashcards.js');
const { generateQuiz } = await import('../src/services/ai/quiz.js');
const { tutorAnswer } = await import('../src/services/ai/tutor.js');
const { registerJobSubscriber } = await import('../src/services/jobStream.js');

beforeEach(() => {
  chatCalls.length = 0;
  jobsState.rows.clear();
  loadDocumentSource.mockResolvedValue({
    doc: { id: 'doc-1', title: 'OS Notes', fileExt: 'pdf', subjectId: null },
    source: 'markdown',
    unit: 'page',
    chunks: [
      { chunkId: 'ch-1', pageStart: 1, pageEnd: 1, content: 'Paging divides virtual memory into fixed-size pages mapped by a page table.' },
    ],
  });
});

describe('Stage 1 — reasoningEffort parity & cfg.outputLimit enforcement', () => {
  it('omits reasoningEffort for non-reasoning OpenAI and Gemma 4/Requesty across tasks, flashcards, quiz, and tutor', async () => {
    const configs = [
      { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1', apiKey: 'k' },
      { provider: 'openai-compatible', model: 'google/gemma-4-31b-it', baseUrl: 'https://router.requesty.ai/v1', apiKey: 'k' },
    ];

    for (const cfg of configs) {
      activeCfgRef.current = cfg;
      chatCalls.length = 0;

      chatImplRef.current = async () => ({ text: 'Paging maps virtual memory through a page table efficiently.' });
      await generateSummary({ userId: 'u1', documentId: 'doc-1', kind: 'COMPACT' });
      expect('reasoningEffort' in chatCalls.at(-1)).toBe(false);

      chatImplRef.current = async () => ({
        text: JSON.stringify({
          cards: [
            { front: 'What does paging do?', back: 'Divides virtual memory into fixed-size pages.' },
            { front: 'What maps pages?', back: 'A page table maps pages to frames.' },
            { front: 'What is a page?', back: 'A fixed-size block of virtual memory.' },
          ],
        }),
      });
      await generateFlashcards({ userId: 'u1', documentId: 'doc-1', cardCount: 3 });
      expect('reasoningEffort' in chatCalls.at(-1)).toBe(false);

      chatImplRef.current = async () => ({
        text: JSON.stringify({
          questions: [
            { type: 'MCQ', prompt: 'What does paging use?', options: ['Page table', 'Stack'], correctIndex: 0, explanation: 'Secret exp' },
            { type: 'SHORT_ANSWER', prompt: 'Define a page.', referenceAnswer: 'Fixed-size block', explanation: 'Secret exp 2' },
          ],
        }),
      });
      await generateQuiz({ userId: 'u1', documentId: 'doc-1', questionCount: 2 });
      expect('reasoningEffort' in chatCalls.at(-1)).toBe(false);

      chatImplRef.current = async () => ({ text: 'Paging maps virtual memory into fixed-size pages [S1].' });
      await tutorAnswer({ userId: 'u1', documentId: 'doc-1', question: 'Explain paging' });
      expect('reasoningEffort' in chatCalls.at(-1)).toBe(false);
    }
  });

  it('sends reasoningEffort: low on Darkbloom reasoning models and honors cfg.outputLimit in flashcards & quiz', async () => {
    activeCfgRef.current = {
      provider: 'openai-compatible',
      model: 'ternary-bonsai-2-27b',
      baseUrl: 'https://api.darkbloom.dev/v1',
      apiKey: 'k',
      outputLimit: 3200,
    };

    chatImplRef.current = async () => ({
      text: JSON.stringify({
        cards: [
          { front: 'What does paging do?', back: 'Divides virtual memory into fixed-size pages.' },
          { front: 'What maps pages?', back: 'A page table maps pages to frames.' },
          { front: 'What is a page?', back: 'A fixed-size block of virtual memory.' },
        ],
      }),
    });
    await generateFlashcards({ userId: 'u1', documentId: 'doc-1', cardCount: 3 });
    expect(chatCalls.at(-1).reasoningEffort).toBe('low');
    expect(chatCalls.at(-1).maxTokens).toBeLessThanOrEqual(3200);

    const written = [];
    registerJobSubscriber('job-q-stage1', {
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      write: (d) => written.push(d),
      end: vi.fn(),
      on: vi.fn(),
      writableEnded: false,
      destroyed: false,
    }, { headers: {}, query: {} });
    written.length = 0;

    chatImplRef.current = async () => ({
      text: JSON.stringify({
        questions: [
          { type: 'MCQ', prompt: 'What does paging use?', options: ['Page table', 'Stack'], correctIndex: 0, explanation: 'Hidden explanation' },
          { type: 'SHORT_ANSWER', prompt: 'Define a page.', referenceAnswer: 'Fixed-size block', explanation: 'Hidden exp 2' },
        ],
      }),
    });
    await generateQuiz({ userId: 'u1', documentId: 'doc-1', questionCount: 2, jobId: 'job-q-stage1' });
    expect(chatCalls.at(-1).reasoningEffort).toBe('low');
    expect(chatCalls.at(-1).maxTokens).toBeLessThanOrEqual(3200);

    const sseOutput = written.join('');
    expect(sseOutput).toContain('question_completed');
    expect(sseOutput).not.toContain('correctIndex');
    expect(sseOutput).not.toContain('referenceAnswer');
    expect(sseOutput).not.toContain('Hidden explanation');
  });

  it('does not flood jobStream replay buffer with batch_delta events during Summary map stage', async () => {
    activeCfgRef.current = {
      provider: 'openai-compatible',
      model: 'ternary-bonsai-2-27b',
      baseUrl: 'https://api.darkbloom.dev/v1',
      apiKey: 'k',
    };
    const big = 'Paging memory management topic. '.repeat(200);
    loadDocumentSource.mockResolvedValue({
      doc: { id: 'doc-1', title: 'Big OS Notes', fileExt: 'pdf', subjectId: null },
      source: 'markdown',
      unit: 'page',
      chunks: [
        { pageStart: 1, pageEnd: 1, content: big },
        { pageStart: 2, pageEnd: 2, content: big },
        { pageStart: 3, pageEnd: 3, content: big },
      ],
    });

    const events = [];
    registerJobSubscriber('job-no-batch-delta', {
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      write: (d) => events.push(d),
      end: vi.fn(),
      on: vi.fn(),
      writableEnded: false,
      destroyed: false,
    }, { headers: {}, query: {} });
    events.length = 0;

    chatImplRef.current = async ({ onDelta }) => {
      onDelta?.('token-1 ');
      onDelta?.('token-2 ');
      return { text: 'Paging summary synthesis covering memory management topics.' };
    };

    await generateSummary({ userId: 'u1', documentId: 'doc-1', kind: 'DETAILED', jobId: 'job-no-batch-delta' });
    const streamLog = events.join('');
    expect(streamLog).toContain('event: batch_started');
    expect(streamLog).toContain('event: batch_completed');
    expect(streamLog).not.toContain('event: batch_delta');
    expect(streamLog).toContain('event: text_delta');
  });
});
