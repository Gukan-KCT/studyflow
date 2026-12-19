import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { issueSessionToken, COOKIE_NAME } from '../src/middleware/auth.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-very-secure-1234567890';
process.env.APP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const {
  userAlice,
  userBob,
  docAlice,
  db,
  chatMock,
  tutorMock,
  updateManyMock,
  chatMessageCreateMock,
  chatMessageDeleteMock,
  chatSessionDeleteMock,
  chatSessionUpdateMock,
} = vi.hoisted(() => ({
  userAlice: { id: 'a1111111-1111-4111-a111-111111111111', email: 'alice@test.local' },
  userBob: { id: 'b2222222-2222-4222-b222-222222222222', email: 'bob@test.local' },
  docAlice: {
    id: 'd1111111-1111-4111-a111-111111111111',
    userId: 'a1111111-1111-4111-a111-111111111111',
    title: 'OS Notes',
    fileExt: 'pdf',
    subjectId: null,
  },
  db: {
    decks: [],
    cards: [],
    quizzes: [],
    questions: [],
    jobs: new Map(),
    sessions: [],
    messages: [],
    msgSeq: 1,
    sessSeq: 1,
  },
  chatMock: vi.fn(),
  tutorMock: vi.fn(),
  updateManyMock: vi.fn(),
  chatMessageCreateMock: vi.fn(),
  chatMessageDeleteMock: vi.fn(),
  chatSessionDeleteMock: vi.fn(),
  chatSessionUpdateMock: vi.fn(),
}));

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id === userAlice.id) return userAlice;
        if (where.id === userBob.id) return userBob;
        return null;
      }),
    },
    document: {
      findUnique: vi.fn(async ({ where }) => (where.id === docAlice.id ? docAlice : null)),
    },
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
    quiz: {
      create: vi.fn(async ({ data, include }) => {
        const quizId = `quiz-${db.quizzes.length + 1}`;
        const row = { id: quizId, ...data, createdAt: new Date(), updatedAt: new Date() };
        db.quizzes.push(row);
        const questions = (data.questions?.create ?? []).map((q, i) => {
          const question = { id: `q-${i}`, quizId, ...q };
          db.questions.push(question);
          return question;
        });
        return { ...row, questions: include?.questions ? questions : undefined };
      }),
    },
    generationJob: {
      findFirst: vi.fn(async ({ where }) => {
        for (const job of db.jobs.values()) {
          if (where?.status && job.status !== where.status) continue;
          return job;
        }
        return null;
      }),
      findUnique: vi.fn(async ({ where }) => db.jobs.get(where.id) ?? null),
      updateMany: (...args) => updateManyMock(...args),
    },
    chatSession: {
      findUnique: vi.fn(async ({ where, include }) => {
        const s = db.sessions.find((x) => x.id === where.id);
        if (!s) return null;
        if (!include) return s;
        return {
          ...s,
          messages: db.messages.filter((m) => m.sessionId === s.id).sort((a, b) => a.createdAt - b.createdAt),
          document: { id: docAlice.id, title: docAlice.title },
        };
      }),
      findMany: vi.fn(async ({ where }) => db.sessions.filter((s) => s.userId === where.userId)),
      create: vi.fn(async ({ data }) => {
        const row = {
          id: `50000000-0000-4000-8000-${String(Date.now() % 1000000).padStart(6, '0')}${String(db.sessSeq++).padStart(6, '0')}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        db.sessions.push(row);
        return row;
      }),
      update: (...args) => chatSessionUpdateMock(...args),
      delete: (...args) => chatSessionDeleteMock(...args),
    },
    chatMessage: {
      findMany: vi.fn(async ({ where }) => db.messages.filter((m) => m.sessionId === where.sessionId).slice(-8).reverse()),
      create: (...args) => chatMessageCreateMock(...args),
      delete: (...args) => chatMessageDeleteMock(...args),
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

// Keep real assertGrounded & assertGroundedVocabulary!
vi.mock('../src/services/documentSource.js', async (importOriginal) => ({
  ...(await importOriginal()),
  loadDocumentSource: vi.fn(async () => ({
    doc: docAlice,
    chunks: [
      {
        pageStart: 1,
        pageEnd: 1,
        content: 'Paging divides virtual memory into fixed-size pages mapped by a page table. Page faults trigger demand paging.',
      },
      {
        pageStart: 2,
        pageEnd: 2,
        content: 'Segmentation organizes memory into variable-size logical segments with protection metadata.',
      },
    ],
  })),
}));

vi.mock('../src/services/ai/provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chatCompletion: (...args) => chatMock(...args),
}));

vi.mock('../src/services/ai/tutor.js', () => ({
  tutorAnswer: (...args) => tutorMock(...args),
}));

const { generateFlashcards } = await import('../src/services/ai/flashcards.js');
const { generateQuiz } = await import('../src/services/ai/quiz.js');
const { generateTestYourself } = await import('../src/services/studyGuide.js');
const { persistJobCheckpoint, processNextJob } = await import('../src/services/jobQueue.js');
const { registerJobSubscriber, clearJobStreamState, hydrateJobSnapshot, getJobSnapshot } = await import('../src/services/jobStream.js');
const { createApp } = await import('../src/app.js');
const { AiProviderError } = await import('../src/services/ai/provider.js');

const app = createApp();
const aliceCookie = `${COOKIE_NAME}=${issueSessionToken(userAlice)}`;
const bobCookie = `${COOKIE_NAME}=${issueSessionToken(userBob)}`;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const OS_CHUNKS = [
  {
    pageStart: 1,
    pageEnd: 1,
    heading: 'Paging',
    content: 'Paging divides virtual memory into fixed-size pages mapped by a page table. Page faults trigger demand paging.',
  },
  {
    pageStart: 2,
    pageEnd: 2,
    heading: 'Segmentation',
    content: 'Segmentation organizes memory into variable-size logical segments with protection metadata.',
  },
];

function subscribeAll(jobId) {
  const events = [];
  registerJobSubscriber(jobId, {
    writeHead: vi.fn(),
    flushHeaders: vi.fn(),
    write: (chunk) => {
      const eventMatch = chunk.match(/event:\s*([^\n]+)/);
      const dataMatch = chunk.match(/data:\s*(.+)/);
      if (eventMatch && dataMatch) {
        events.push({ type: eventMatch[1].trim(), data: JSON.parse(dataMatch[1]) });
      }
    },
    end: vi.fn(),
    on: vi.fn(),
    writableEnded: false,
    destroyed: false,
  }, { headers: {}, query: {} });
  return events;
}

const originalMaxTutorRequests = process.env.MAX_TUTOR_REQUESTS;
const originalMaxPerUser = process.env.MAX_ACTIVE_TUTOR_REQUESTS_PER_USER;

beforeEach(() => {
  db.decks = [];
  db.cards = [];
  db.quizzes = [];
  db.questions = [];
  db.jobs.clear();
  db.sessions = [];
  db.messages = [];
  db.msgSeq = 1;
  db.sessSeq = 1;
  chatMock.mockReset();
  tutorMock.mockReset();
  updateManyMock.mockReset();
  chatMessageCreateMock.mockReset();
  chatMessageDeleteMock.mockReset();
  chatSessionDeleteMock.mockReset();
  chatSessionUpdateMock.mockReset();

  updateManyMock.mockImplementation(async ({ where, data }) => {
    const job = db.jobs.get(where.id);
    if (!job || (where.status && job.status !== where.status)) return { count: 0 };
    Object.assign(job, data);
    return { count: 1 };
  });
  chatMessageCreateMock.mockImplementation(async ({ data }) => {
    const row = { id: `m-${db.msgSeq++}`, createdAt: new Date(), citations: null, ...data };
    db.messages.push(row);
    return row;
  });
  chatMessageDeleteMock.mockImplementation(async ({ where }) => {
    db.messages = db.messages.filter((m) => m.id !== where.id);
  });
  chatSessionUpdateMock.mockImplementation(async ({ where, data }) => {
    const s = db.sessions.find((x) => x.id === where.id);
    if (s) Object.assign(s, data);
    return s;
  });
  chatSessionDeleteMock.mockImplementation(async ({ where }) => {
    db.sessions = db.sessions.filter((x) => x.id !== where.id);
    db.messages = db.messages.filter((m) => m.sessionId !== where.id);
  });

  if (originalMaxTutorRequests === undefined) delete process.env.MAX_TUTOR_REQUESTS;
  else process.env.MAX_TUTOR_REQUESTS = originalMaxTutorRequests;
  if (originalMaxPerUser === undefined) delete process.env.MAX_ACTIVE_TUTOR_REQUESTS_PER_USER;
  else process.env.MAX_ACTIVE_TUTOR_REQUESTS_PER_USER = originalMaxPerUser;
});

afterEach(() => {
  if (originalMaxTutorRequests === undefined) delete process.env.MAX_TUTOR_REQUESTS;
  else process.env.MAX_TUTOR_REQUESTS = originalMaxTutorRequests;
  if (originalMaxPerUser === undefined) delete process.env.MAX_ACTIVE_TUTOR_REQUESTS_PER_USER;
  else process.env.MAX_ACTIVE_TUTOR_REQUESTS_PER_USER = originalMaxPerUser;
});

describe('Remediation 1 — Grounding before persistence and emission', () => {
  it('Flash Cards: blocks ungrounded item phrasing before checkpoint or card_completed', async () => {
    const jobId = 'rem-fc-ground-1';
    const events = subscribeAll(jobId);
    const checkpoints = [];

    chatMock.mockImplementation(async ({ onDelta }) => {
      const part1 =
        '{"cards":[{"front":"What triggers demand paging?","back":"Page faults trigger demand paging in virtual memory systems. ' +
        'Virtual memory divides address spaces into fixed-size pages mapped by a page table and loaded on demand when accessed by a process. ' +
        'Protection metadata and segment bounds are checked during translation to prevent invalid memory accesses across isolated processes. ' +
        'When a page fault occurs, the operating system suspends the process, fetches the missing page from backing storage into a free physical frame, updates the page table entry, and resumes execution seamlessly."},';
      const part2 =
        '{"front":"Can I answer this question?","back":"No document content was provided in the input."}]}';
      // Deliver chunk 1 (valid grounded card) then chunk 2 (ungrounded card after >600 chars)
      onDelta(part1);
      onDelta(part2);
      return { text: part1 + part2, finishReason: 'stop' };
    });

    const deck = await generateFlashcards({
      userId: userAlice.id,
      documentId: docAlice.id,
      cardCount: 4,
      jobId,
      onCheckpoint: async (p) => { checkpoints.push(p); },
    });

    const cardEvents = events.filter((e) => e.type === 'card_completed');
    expect(cardEvents).toHaveLength(1);
    expect(cardEvents[0].data.card.front).toContain('demand paging');
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0].partials.flatMap((p) => p.cards)).toHaveLength(1);
    expect(deck.cards).toHaveLength(1);
    clearJobStreamState?.(jobId);
  });

  it('Flash Cards: blocks ALL cards before checkpoint when preamble claims no content was provided', async () => {
    const jobId = 'rem-fc-ground-preamble';
    const events = subscribeAll(jobId);
    const checkpoints = [];

    chatMock.mockImplementation(async ({ onDelta }) => {
      const payload = 'No content was provided in the document. ' + JSON.stringify({
        cards: [
          { front: 'What triggers demand paging?', back: 'Page faults trigger demand paging in virtual memory.' },
        ],
      });
      onDelta(payload);
      return { text: payload, finishReason: 'stop' };
    });

    await expect(
      generateFlashcards({
        userId: userAlice.id,
        documentId: docAlice.id,
        cardCount: 4,
        jobId,
        onCheckpoint: async (p) => { checkpoints.push(p); },
      })
    ).rejects.toThrow(/no valid flashcards|no content was provided/i);

    expect(events.filter((e) => e.type === 'card_completed')).toHaveLength(0);
    expect(checkpoints).toHaveLength(0);
    clearJobStreamState?.(jobId);
  });

  it('Quizzes: blocks ungrounded questions before checkpoint or question_completed', async () => {
    const jobId = 'rem-quiz-ground-1';
    const events = subscribeAll(jobId);
    const checkpoints = [];

    chatMock.mockImplementation(async ({ onDelta }) => {
      const part1 =
        '{"questions":[{"type":"SHORT_ANSWER","prompt":"What does a page table map?","referenceAnswer":"Virtual memory pages to physical frames, with page faults triggering demand paging. ' +
        'The operating system maintains fixed-size page entries and translates virtual addresses into physical frames during memory access. ' +
        'When a referenced page is missing from physical memory, a page fault interrupts execution so demand paging can fetch the required page from backing storage and update the table safely before resuming.",' +
        '"explanation":"Defined in the paging section covering virtual memory, page tables, and demand paging behavior."},';
      const part2 =
        '{"type":"SHORT_ANSWER","prompt":"Why is this question unanswered?","referenceAnswer":"No content was provided in your message.","explanation":"Missing context."}]}';
      onDelta(part1);
      onDelta(part2);
      return { text: part1 + part2, finishReason: 'stop' };
    });

    const quiz = await generateQuiz({
      userId: userAlice.id,
      documentId: docAlice.id,
      questionCount: 4,
      jobId,
      onCheckpoint: async (p) => { checkpoints.push(p); },
    });

    const qEvents = events.filter((e) => e.type === 'question_completed');
    expect(qEvents).toHaveLength(1);
    expect(qEvents[0].data.question.prompt).toContain('page table');
    expect(qEvents[0].data.question).not.toHaveProperty('referenceAnswer');
    expect(qEvents[0].data.question).not.toHaveProperty('explanation');
    expect(checkpoints).toHaveLength(1);
    expect(quiz.questions).toHaveLength(1);
    clearJobStreamState?.(jobId);
  });

  it('Quizzes: blocks ALL questions before checkpoint when response claims no content was provided', async () => {
    const jobId = 'rem-quiz-ground-preamble';
    const events = subscribeAll(jobId);
    const checkpoints = [];

    chatMock.mockImplementation(async ({ onDelta }) => {
      const payload = JSON.stringify({
        questions: [
          {
            type: 'SHORT_ANSWER',
            prompt: 'Why is this question unanswered?',
            referenceAnswer: 'No content was provided in your message.',
            explanation: 'Missing context.',
          },
        ],
      });
      onDelta(payload);
      return { text: payload, finishReason: 'stop' };
    });

    await expect(
      generateQuiz({
        userId: userAlice.id,
        documentId: docAlice.id,
        questionCount: 4,
        jobId,
        onCheckpoint: async (p) => { checkpoints.push(p); },
      })
    ).rejects.toThrow(/no content was provided/i);

    expect(events.filter((e) => e.type === 'question_completed')).toHaveLength(0);
    expect(checkpoints).toHaveLength(0);
    clearJobStreamState?.(jobId);
  });

  it('Study Guide test-yourself: stages candidates and never persists or emits an ungrounded batch', async () => {
    const jobId = 'rem-sg-ground-1';
    const events = subscribeAll(jobId);
    const persisted = [];

    chatMock.mockImplementation(async ({ onDelta }) => {
      const payload = JSON.stringify({
        questions: [
          { question: 'What is photosynthesis?', answer: 'Plants convert sunlight into glucose inside chloroplasts.' },
          { question: 'Who painted the Mona Lisa?', answer: 'Leonardo da Vinci painted it in Florence.' },
          { question: 'What is the capital of Mars?', answer: 'There is no official capital city on Mars.' },
        ],
      });
      onDelta(payload);
      return { text: payload, finishReason: 'stop' };
    });

    await expect(
      generateTestYourself({
        cfg: { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', apiKey: 'test-key', baseUrl: 'https://api.darkbloom.dev/v1', userId: userAlice.id },
        chunks: OS_CHUNKS,
        headingsSummary: 'Paging; Segmentation',
        count: 3,
        jobId,
        onQuestionReady: async (q) => { persisted.push(q); },
      })
    ).rejects.toThrow(/ground|ungrounded|vocabulary|content/i);

    expect(persisted).toHaveLength(0);
    expect(events.filter((e) => e.type === 'question_completed')).toHaveLength(0);
    clearJobStreamState?.(jobId);
  });

  it('Study Guide test-yourself: discards ungrounded staged items from attempt 1 before attempt 2 succeeds', async () => {
    const jobId = 'rem-sg-ground-retry';
    const events = subscribeAll(jobId);
    const persisted = [];
    let call = 0;

    chatMock.mockImplementation(async ({ onDelta }) => {
      call += 1;
      const payload = call === 1
        ? JSON.stringify({
            questions: [
              { question: 'What is photosynthesis?', answer: 'Chloroplasts absorb photons to make glucose.' },
            ],
          })
        : JSON.stringify({
            questions: [
              { question: 'What triggers demand paging?', answer: 'Page faults trigger demand paging in virtual memory.' },
              { question: 'What does a page table map?', answer: 'It maps virtual memory pages in fixed-size paging.' },
              { question: 'How does segmentation organize memory?', answer: 'Variable-size logical segments with protection metadata.' },
            ],
          });
      onDelta(payload);
      return { text: payload, finishReason: 'stop' };
    });

    const result = await generateTestYourself({
      cfg: { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', apiKey: 'test-key', baseUrl: 'https://api.darkbloom.dev/v1', userId: userAlice.id },
      chunks: OS_CHUNKS,
      headingsSummary: 'Paging; Segmentation',
      count: 3,
      jobId,
      onQuestionReady: async (q) => { persisted.push(q); },
    });

    expect(result.questions).toHaveLength(3);
    expect(persisted.some((q) => /photosynthesis/i.test(q.question))).toBe(false);
    expect(events.filter((e) => e.type === 'question_completed').some((e) => /photosynthesis/i.test(e.data.question.question))).toBe(false);
    clearJobStreamState?.(jobId);
  });
});

describe('Remediation 2 — Strict checkpoint persistence before emission', () => {
  it('persistJobCheckpoint awaits DB write BEFORE publishing job_progress', async () => {
    const jobId = 'rem-cp-order';
    db.jobs.set(jobId, { id: jobId, status: 'RUNNING', progress: {} });
    const events = subscribeAll(jobId);
    const order = [];

    updateManyMock.mockImplementationOnce(async ({ where, data }) => {
      order.push('db_start');
      await delay(20);
      db.jobs.get(where.id).progress = data.progress;
      order.push('db_done');
      return { count: 1 };
    });

    const promise = persistJobCheckpoint(jobId, { stage: 'Halfway', percent: 50 });
    await delay(5);
    expect(events.filter((e) => e.type === 'job_progress')).toHaveLength(0);

    await promise;
    expect(order).toEqual(['db_start', 'db_done']);
    expect(events.filter((e) => e.type === 'job_progress')).toHaveLength(1);
    clearJobStreamState?.(jobId);
  });

  it('persistJobCheckpoint propagates DB errors without publishing job_progress', async () => {
    const jobId = 'rem-cp-db-err';
    db.jobs.set(jobId, { id: jobId, status: 'RUNNING', progress: {} });
    const events = subscribeAll(jobId);

    updateManyMock.mockRejectedValueOnce(new Error('DB connection lost'));

    await expect(persistJobCheckpoint(jobId, { stage: 'Should fail', percent: 25 })).rejects.toThrow('DB connection lost');
    expect(events.filter((e) => e.type === 'job_progress')).toHaveLength(0);
    clearJobStreamState?.(jobId);
  });

  it('persistJobCheckpoint throws cancelled error when job is no longer RUNNING', async () => {
    const jobId = 'rem-cp-cancelled';
    db.jobs.set(jobId, { id: jobId, status: 'CANCELLED', progress: {} });
    const events = subscribeAll(jobId);

    await expect(persistJobCheckpoint(jobId, { stage: 'Late', percent: 60 })).rejects.toMatchObject({ kind: 'cancelled' });
    expect(events.filter((e) => e.type === 'job_progress')).toHaveLength(0);
    clearJobStreamState?.(jobId);
  });

  it('persistJobCheckpoint classifies COMPLETED, FAILED, deleted, nonexistent, and unexpected statuses distinctly without emitting job_progress', async () => {
    const cases = [
      { id: 'rem-cp-completed', row: { id: 'rem-cp-completed', status: 'COMPLETED', progress: {} }, expectedKind: 'not_running', expectedStatus: 'COMPLETED' },
      { id: 'rem-cp-failed', row: { id: 'rem-cp-failed', status: 'FAILED', progress: {} }, expectedKind: 'not_running', expectedStatus: 'FAILED' },
      { id: 'rem-cp-paused', row: { id: 'rem-cp-paused', status: 'PAUSED', progress: {} }, expectedKind: 'not_running', expectedStatus: 'PAUSED' },
      { id: 'rem-cp-deleted', row: null, expectedKind: 'stale_job', expectedStatus: undefined },
      { id: 'rem-cp-missing-id', row: null, expectedKind: 'stale_job', expectedStatus: undefined },
    ];

    for (const c of cases) {
      if (c.row) db.jobs.set(c.id, c.row);
      const events = subscribeAll(c.id);
      let caught = null;
      try {
        await persistJobCheckpoint(c.id, { stage: 'Late checkpoint', percent: 50 });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeTruthy();
      expect(caught.kind).toBe(c.expectedKind);
      if (c.expectedStatus !== undefined) expect(caught.jobStatus).toBe(c.expectedStatus);
      expect(events.filter((e) => e.type === 'job_progress')).toHaveLength(0);
      clearJobStreamState?.(c.id);
    }
  });

  it('executeJob fences stale workers for COMPLETED, FAILED, and deleted/missing jobs with stale RUNNING snapshot without emitting job_cancelled or job_failed', async () => {
    // 1. Deleted job while stream snapshot is still stale RUNNING
    const deletedJobId = 'rem-exec-deleted';
    db.jobs.set(deletedJobId, {
      id: deletedJobId,
      userId: userAlice.id,
      documentId: docAlice.id,
      type: 'FLASHCARDS',
      status: 'QUEUED',
      params: { cardCount: 2 },
      createdAt: new Date(),
    });
    hydrateJobSnapshot({ id: deletedJobId, status: 'RUNNING', progress: { stage: 'Working', percent: 20 } });
    const deletedEvents = subscribeAll(deletedJobId);
    let deletedBeforeIdx = 0;

    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      // Simulate job deleted externally before checkpoint fires
      db.jobs.delete(deletedJobId);
      deletedBeforeIdx = deletedEvents.length;
      const payload = JSON.stringify({
        cards: [{ front: 'What is paging?', back: 'Paging divides virtual memory into fixed-size pages.' }],
      });
      onDelta(payload);
      return { text: payload, finishReason: 'stop' };
    });

    await processNextJob({ waitForCompletion: true });
    expect(deletedEvents.slice(deletedBeforeIdx).filter((e) => ['job_progress', 'card_completed', 'job_cancelled', 'job_failed'].includes(e.type))).toHaveLength(0);
    clearJobStreamState?.(deletedJobId);

    // 2. COMPLETED job preserves terminal DB state and terminal stream snapshot
    const completedJobId = 'rem-exec-completed';
    db.jobs.set(completedJobId, {
      id: completedJobId,
      userId: userAlice.id,
      documentId: docAlice.id,
      type: 'QUIZ',
      status: 'QUEUED',
      params: { questionCount: 2 },
      createdAt: new Date(),
    });
    const completedEvents = subscribeAll(completedJobId);
    let completedBeforeIdx = 0;

    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      const row = db.jobs.get(completedJobId);
      row.status = 'COMPLETED';
      row.result = { quizId: 'quiz-winner' };
      hydrateJobSnapshot({ id: completedJobId, status: 'COMPLETED', result: { quizId: 'quiz-winner' } });
      completedBeforeIdx = completedEvents.length;
      const payload = JSON.stringify({
        questions: [{
          type: 'SHORT_ANSWER',
          prompt: 'What is demand paging?',
          referenceAnswer: 'Page faults trigger demand paging in virtual memory.',
          explanation: 'OS loads pages on demand.',
        }],
      });
      onDelta(payload);
      return { text: payload, finishReason: 'stop' };
    });

    await processNextJob({ waitForCompletion: true });
    expect(db.jobs.get(completedJobId).status).toBe('COMPLETED');
    expect(db.jobs.get(completedJobId).result).toEqual({ quizId: 'quiz-winner' });
    expect(getJobSnapshot(completedJobId).status).toBe('COMPLETED');
    expect(getJobSnapshot(completedJobId).result).toEqual({ quizId: 'quiz-winner' });
    expect(completedEvents.slice(completedBeforeIdx).filter((e) => ['job_progress', 'question_completed', 'job_cancelled', 'job_failed'].includes(e.type))).toHaveLength(0);
    clearJobStreamState?.(completedJobId);

    // 3. FAILED job preserves terminal DB state and terminal stream snapshot
    const failedJobId = 'rem-exec-failed';
    db.jobs.set(failedJobId, {
      id: failedJobId,
      userId: userAlice.id,
      documentId: docAlice.id,
      type: 'FLASHCARDS',
      status: 'QUEUED',
      params: { cardCount: 2 },
      createdAt: new Date(),
    });
    const failedEvents = subscribeAll(failedJobId);
    let failedBeforeIdx = 0;

    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      const row = db.jobs.get(failedJobId);
      row.status = 'FAILED';
      row.error = 'Prior failure';
      hydrateJobSnapshot({ id: failedJobId, status: 'FAILED', error: 'Prior failure' });
      failedBeforeIdx = failedEvents.length;
      const payload = JSON.stringify({
        cards: [{ front: 'What is segmentation?', back: 'Segmentation organizes memory into variable-size logical segments.' }],
      });
      onDelta(payload);
      return { text: payload, finishReason: 'stop' };
    });

    await processNextJob({ waitForCompletion: true });
    expect(db.jobs.get(failedJobId).status).toBe('FAILED');
    expect(db.jobs.get(failedJobId).error).toBe('Prior failure');
    expect(getJobSnapshot(failedJobId).status).toBe('FAILED');
    expect(failedEvents.slice(failedBeforeIdx).filter((e) => ['job_progress', 'card_completed', 'job_cancelled', 'job_failed'].includes(e.type))).toHaveLength(0);
    clearJobStreamState?.(failedJobId);

    // 4. Genuine CANCELLED job still emits job_cancelled and suppresses card_completed
    const cancelledJobId = 'rem-exec-cancelled';
    db.jobs.set(cancelledJobId, {
      id: cancelledJobId,
      userId: userAlice.id,
      documentId: docAlice.id,
      type: 'FLASHCARDS',
      status: 'QUEUED',
      params: { cardCount: 2 },
      createdAt: new Date(),
    });
    const cancelledEvents = subscribeAll(cancelledJobId);
    let cancelledBeforeIdx = 0;

    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      db.jobs.get(cancelledJobId).status = 'CANCELLED';
      cancelledBeforeIdx = cancelledEvents.length;
      const payload = JSON.stringify({
        cards: [{ front: 'What is demand paging?', back: 'Page faults trigger demand paging in virtual memory.' }],
      });
      onDelta(payload);
      return { text: payload, finishReason: 'stop' };
    });

    await processNextJob({ waitForCompletion: true });
    expect(db.jobs.get(cancelledJobId).status).toBe('CANCELLED');
    expect(cancelledEvents.slice(cancelledBeforeIdx).filter((e) => ['job_progress', 'card_completed'].includes(e.type))).toHaveLength(0);
    expect(cancelledEvents.slice(cancelledBeforeIdx).filter((e) => e.type === 'job_cancelled')).toHaveLength(1);
    clearJobStreamState?.(cancelledJobId);
  });

  it('Flash Cards and Quizzes suppress item events and propagate errors when onCheckpoint fails', async () => {
    const fcJobId = 'rem-fc-cp-fail';
    const fcEvents = subscribeAll(fcJobId);
    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      const payload = JSON.stringify({
        cards: [{ front: 'What is paging?', back: 'Paging divides virtual memory into fixed-size pages.' }],
      });
      onDelta(payload);
      return { text: payload, finishReason: 'stop' };
    });
    await expect(
      generateFlashcards({
        userId: userAlice.id,
        documentId: docAlice.id,
        cardCount: 4,
        jobId: fcJobId,
        onCheckpoint: async () => { throw new Error('disk full'); },
      })
    ).rejects.toThrow('disk full');
    expect(fcEvents.filter((e) => e.type === 'card_completed')).toHaveLength(0);
    clearJobStreamState?.(fcJobId);

    const quizJobId = 'rem-quiz-cp-fail';
    const quizEvents = subscribeAll(quizJobId);
    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      const payload = JSON.stringify({
        questions: [{
          type: 'SHORT_ANSWER',
          prompt: 'What is demand paging?',
          referenceAnswer: 'Page faults trigger demand paging in virtual memory.',
          explanation: 'OS loads pages on fault.',
        }],
      });
      onDelta(payload);
      return { text: payload, finishReason: 'stop' };
    });
    await expect(
      generateQuiz({
        userId: userAlice.id,
        documentId: docAlice.id,
        questionCount: 4,
        jobId: quizJobId,
        onCheckpoint: async () => { throw new Error('checkpoint write failed'); },
      })
    ).rejects.toThrow('checkpoint write failed');
    expect(quizEvents.filter((e) => e.type === 'question_completed')).toHaveLength(0);
    clearJobStreamState?.(quizJobId);
  });
});

describe('Remediation 3 & 4 — Tutor session deletion cleanup & bounded registry', () => {
  it('deleting a session during RUNNING generation aborts upstream and skips cancellation persistence', async () => {
    let sawAbort = false;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });

    tutorMock.mockImplementationOnce(async ({ signal, onDelta }) => {
      signal.addEventListener('abort', () => { sawAbort = true; release(); });
      onDelta('Partial answer before delete');
      await gate;
      throw new AiProviderError('Cancelled by user', { status: 499, kind: 'cancelled' });
    });

    const reqId = `rem-del-${Date.now()}`;
    const postPromise = new Promise((resolve) => {
      request(app)
        .post('/api/chat/messages')
        .set('Cookie', aliceCookie)
        .send({ documentId: docAlice.id, question: 'Explain demand paging', requestId: reqId })
        .end((_err, res) => resolve(res));
    });

    await delay(40);
    expect(db.sessions).toHaveLength(1);
    const sessionId = db.sessions[0].id;
    const createCountBeforeDelete = chatMessageCreateMock.mock.calls.length;
    const deleteCountBeforeDelete = chatMessageDeleteMock.mock.calls.length;

    const delRes = await request(app)
      .delete(`/api/chat/sessions/${sessionId}`)
      .set('Cookie', aliceCookie);
    expect(delRes.status).toBe(200);
    expect(sawAbort).toBe(true);

    await postPromise;
    await delay(20);

    // No assistant partial write and no redundant user-message delete after session deletion
    expect(chatMessageCreateMock.mock.calls.length).toBe(createCountBeforeDelete);
    expect(chatMessageDeleteMock.mock.calls.length).toBe(deleteCountBeforeDelete);
  });

  it('enforces per-user active cap (429) and keeps other users isolated', async () => {
    process.env.MAX_ACTIVE_TUTOR_REQUESTS_PER_USER = '1';
    let release;
    const gate = new Promise((resolve) => { release = resolve; });

    tutorMock.mockImplementation(async ({ signal }) => {
      await new Promise((res, rej) => {
        if (signal.aborted) return rej(new AiProviderError('Cancelled', { status: 499, kind: 'cancelled' }));
        signal.addEventListener('abort', () => rej(new AiProviderError('Cancelled', { status: 499, kind: 'cancelled' })));
        gate.then(() => res());
      });
      return { answer: 'Done', citations: [], telemetry: {} };
    });

    const reqId1 = `rem-cap-user-1-${Date.now()}`;
    const p1 = new Promise((resolve) => {
      request(app)
        .post('/api/chat/messages')
        .set('Cookie', aliceCookie)
        .send({ documentId: docAlice.id, question: 'First question', requestId: reqId1 })
        .end((_err, res) => resolve(res));
    });

    await delay(40);

    const blocked = await request(app)
      .post('/api/chat/messages')
      .set('Cookie', aliceCookie)
      .send({ documentId: docAlice.id, question: 'Second question', requestId: `rem-cap-user-2-${Date.now()}` });
    expect(blocked.status).toBe(429);

    // Bob is unaffected by Alice's cap (404 on Alice's doc, not 429)
    const bobCheck = await request(app)
      .post('/api/chat/messages')
      .set('Cookie', bobCookie)
      .send({ documentId: docAlice.id, question: 'Bob question', requestId: `rem-cap-bob-${Date.now()}` });
    expect(bobCheck.status).toBe(404);

    release();
    await p1;
  });

  it('evicts oldest terminal entry when global cap is reached and returns 503 if global cap is full of active entries', async () => {
    process.env.MAX_ACTIVE_TUTOR_REQUESTS_PER_USER = '5';
    process.env.MAX_TUTOR_REQUESTS = '1';

    tutorMock.mockResolvedValueOnce({ answer: 'First complete answer', citations: [], telemetry: {} });
    const req1 = `rem-global-term-1-${Date.now()}`;
    const r1 = await request(app)
      .post('/api/chat/messages')
      .set('Cookie', aliceCookie)
      .send({ documentId: docAlice.id, question: 'Completed one', requestId: req1 });
    expect(r1.status).toBe(200);

    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    tutorMock.mockImplementationOnce(async ({ signal }) => {
      await new Promise((res, rej) => {
        signal.addEventListener('abort', () => rej(new AiProviderError('Cancelled', { status: 499, kind: 'cancelled' })));
        gate.then(() => res());
      });
      return { answer: 'Second answer', citations: [], telemetry: {} };
    });

    const req2 = `rem-global-active-2-${Date.now()}`;
    const p2 = new Promise((resolve) => {
      request(app)
        .post('/api/chat/messages')
        .set('Cookie', aliceCookie)
        .send({ documentId: docAlice.id, question: 'Active one', requestId: req2 })
        .end((_err, res) => resolve(res));
    });
    await delay(40);

    // Terminal req1 was evicted to make room for req2
    const oldStatus = await request(app).get(`/api/chat/requests/${req1}`).set('Cookie', aliceCookie);
    expect(oldStatus.status).toBe(404);

    // Global cap is now occupied by RUNNING req2 -> new request gets retryable 503, req2 NOT evicted
    const busyRes = await request(app)
      .post('/api/chat/messages')
      .set('Cookie', aliceCookie)
      .send({ documentId: docAlice.id, question: 'Third blocked', requestId: `rem-global-3-${Date.now()}` });
    expect(busyRes.status).toBe(503);

    const activeStatus = await request(app).get(`/api/chat/requests/${req2}`).set('Cookie', aliceCookie);
    expect(activeStatus.status).toBe(200);
    expect(activeStatus.body.status).toBe('RUNNING');

    release();
    await p2;
  });
});
