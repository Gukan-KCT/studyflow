import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

const { db, chatMock } = vi.hoisted(() => ({
  db: { quizzes: [], questions: [], jobs: new Map() },
  chatMock: vi.fn(),
}));

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    quiz: {
      create: vi.fn(async ({ data, include }) => {
        const quizId = `quiz-${db.quizzes.length + 1}`;
        const row = { id: quizId, ...data, createdAt: new Date() };
        db.quizzes.push(row);
        const questions = (data.questions?.create ?? []).map((q, i) => {
          const item = { id: `q-${i}`, quizId, ...q };
          db.questions.push(item);
          return item;
        });
        return { ...row, questions: include?.questions ? questions : undefined };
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
    doc: { id: 'doc-1', userId: 'u1', title: 'Databases', fileExt: 'pdf', subjectId: null },
    chunks: [
      { pageStart: 1, pageEnd: 1, content: '3NF removes transitive functional dependencies between non-key attributes.' },
      { pageStart: 2, pageEnd: 2, content: 'BCNF requires every determinant to be a candidate key.' },
    ],
  })),
  assertGrounded: vi.fn(),
}));

vi.mock('../src/services/ai/provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chatCompletion: (...args) => chatMock(...args),
}));

const { generateQuiz } = await import('../src/services/ai/quiz.js');
const { registerJobSubscriber, publishJobEvent, hydrateJobSnapshot, getJobSnapshot } = await import('../src/services/jobStream.js');
const { publicJob } = await import('../src/services/jobQueue.js');

const SENTINEL_REF = 'SENTINEL_REF_ANSWER_987654';
const SENTINEL_EXP_1 = 'SENTINEL_EXPLANATION_MCQ_123456';
const SENTINEL_EXP_2 = 'SENTINEL_EXPLANATION_SA_654321';

function subscribeAll(jobId, onQuestion) {
  const chunks = [];
  registerJobSubscriber(jobId, {
    writeHead: vi.fn(),
    flushHeaders: vi.fn(),
    write: (chunk) => {
      chunks.push(chunk);
      if (chunk.includes('event: question_completed')) onQuestion?.(chunk);
    },
    end: vi.fn(),
    on: vi.fn(),
    writableEnded: false,
    destroyed: false,
  }, { headers: {}, query: {} });
  return chunks;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  db.quizzes = [];
  db.questions = [];
  db.jobs.clear();
  chatMock.mockReset();
});

describe('Stage 4 — Quiz item-by-item streaming & sentinel answer-key security', () => {
  it('streams validated unique questions live AFTER checkpoint persistence and strips ALL sentinel answers/explanations everywhere', async () => {
    const jobId = 'quiz-live-sec-001';
    const order = [];
    const rawSse = subscribeAll(jobId, () => {
      const count = order.filter((x) => x.startsWith('emit:')).length + 1;
      order.push(`emit:${count}`);
    });
    let latestPersistedJob = null;

    const onProgress = vi.fn(async (p) => {
      if (p.questionsDone && p.done === 0) order.push(`persist:${p.questionsDone}`);
      latestPersistedJob = { id: jobId, userId: 'u1', type: 'QUIZ', status: 'RUNNING', progress: p };
      // Mirror jobQueue.js: publish sanitized job_progress after persisting raw DB checkpoint
      publishJobEvent(jobId, 'job_progress', p);
    });

    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      onDelta('{"questions":[');
      // Question 1 (MCQ) split across chunks with escaped braces/quotes
      onDelta('{"type":"MCQ","prompt":"Which normal form removes \\"transitive\\" {deps}?",');
      onDelta(`"options":["1NF","3NF"],"correctIndex":1,"explanation":"${SENTINEL_EXP_1}"}`);
      await delay(20);
      const emittedAfterQ1 = order.filter((x) => x.startsWith('emit:')).length;

      // Invalid question (correctIndex out of bounds) — MUST NOT emit
      onDelta(',{"type":"MCQ","prompt":"Bad index question?","options":["A","B"],"correctIndex":5,"explanation":"bad"}');
      // Duplicate question (case/punctuation variant) — MUST NOT emit
      onDelta(',{"type":"MCQ","prompt":"which normal form removes transitive deps","options":["1NF","3NF"],"correctIndex":1}');

      // Question 2 (SHORT_ANSWER)
      onDelta(`,{"type":"SHORT_ANSWER","prompt":"Define BCNF.","referenceAnswer":"${SENTINEL_REF}","explanation":"${SENTINEL_EXP_2}"}`);
      await delay(20);
      const emittedAfterQ2 = order.filter((x) => x.startsWith('emit:')).length;
      onDelta(']}');

      expect(emittedAfterQ1).toBe(1);
      expect(emittedAfterQ2).toBe(2);

      return {
        text: JSON.stringify({
          questions: [
            { type: 'MCQ', prompt: 'Which normal form removes "transitive" {deps}?', options: ['1NF', '3NF'], correctIndex: 1, explanation: SENTINEL_EXP_1 },
            { type: 'SHORT_ANSWER', prompt: 'Define BCNF.', referenceAnswer: SENTINEL_REF, explanation: SENTINEL_EXP_2 },
          ],
        }),
        finishReason: 'stop',
      };
    });

    const quiz = await generateQuiz({
      userId: 'u1',
      documentId: 'doc-1',
      questionCount: 2,
      jobId,
      onProgress,
    });

    // 1. Exact ordering: persist strictly before question_completed emission
    expect(order).toEqual(['persist:1', 'emit:1', 'persist:2', 'emit:2']);
    expect(quiz.questions).toHaveLength(2);

    // 2. Server-side DB row RETAINS answers & explanations for grading
    expect(db.questions[0].correctIndex).toBe(1);
    expect(db.questions[0].explanation).toBe(SENTINEL_EXP_1);
    expect(db.questions[1].referenceAnswer).toBe(SENTINEL_REF);
    expect(db.questions[1].explanation).toBe(SENTINEL_EXP_2);

    // 3. NONE of the sentinels appear in live SSE (question_completed or job_progress)
    const liveStreamText = rawSse.join('');
    for (const forbidden of ['correctIndex', 'referenceAnswer', 'explanation', SENTINEL_REF, SENTINEL_EXP_1, SENTINEL_EXP_2]) {
      expect(liveStreamText).not.toContain(forbidden);
    }

    // 4. NONE appear in publicJob() REST response
    const pubJson = JSON.stringify(publicJob(latestPersistedJob));
    for (const forbidden of ['correctIndex', 'referenceAnswer', 'explanation', SENTINEL_REF, SENTINEL_EXP_1, SENTINEL_EXP_2]) {
      expect(pubJson).not.toContain(forbidden);
    }

    // 5. NONE appear in reconnect / hydrateJobSnapshot() / job_snapshot SSE
    hydrateJobSnapshot(latestPersistedJob);
    const snapJson = JSON.stringify(getJobSnapshot(jobId));
    for (const forbidden of ['correctIndex', 'referenceAnswer', 'explanation', SENTINEL_REF, SENTINEL_EXP_1, SENTINEL_EXP_2]) {
      expect(snapJson).not.toContain(forbidden);
    }
    const reconnectChunks = subscribeAll(jobId);
    const reconnectJson = reconnectChunks.join('');
    for (const forbidden of ['correctIndex', 'referenceAnswer', 'explanation', SENTINEL_REF, SENTINEL_EXP_1, SENTINEL_EXP_2]) {
      expect(reconnectJson).not.toContain(forbidden);
    }
  });

  it('streams top-up questions progressively, deduplicates against resumed checkpoints, and caps strictly at target', async () => {
    const jobId = 'quiz-topup-002';
    db.jobs.set(jobId, {
      id: jobId,
      progress: {
        partials: [
          {
            taskIdx: 0,
            questions: [{ type: 'SHORT_ANSWER', prompt: 'What is 3NF?', referenceAnswer: 'No transitive deps' }],
          },
        ],
      },
    });
    const emitted = [];
    subscribeAll(jobId, (c) => emitted.push(c));

    chatMock
      .mockImplementationOnce(async ({ onDelta }) => {
        onDelta('{"questions":[{"type":"SHORT_ANSWER","prompt":"what is 3nf","referenceAnswer":"Dup"},');
        onDelta('{"type":"MCQ","prompt":"What is BCNF?","options":["A","B"],"correctIndex":0}]}');
        return {
          text: '{"questions":[{"type":"SHORT_ANSWER","prompt":"what is 3nf","referenceAnswer":"Dup"},{"type":"MCQ","prompt":"What is BCNF?","options":["A","B"],"correctIndex":0}]}',
          finishReason: 'stop',
        };
      })
      .mockImplementationOnce(async ({ onDelta }) => {
        onDelta('{"questions":[{"type":"SHORT_ANSWER","prompt":"What is a candidate key?","referenceAnswer":"Minimal superkey"},');
        onDelta('{"type":"SHORT_ANSWER","prompt":"Extra over cap?","referenceAnswer":"Should not emit"}]}');
        await delay(15);
        expect(emitted.some((c) => c.includes('What is a candidate key?'))).toBe(true);
        return {
          text: '{"questions":[{"type":"SHORT_ANSWER","prompt":"What is a candidate key?","referenceAnswer":"Minimal superkey"},{"type":"SHORT_ANSWER","prompt":"Extra over cap?","referenceAnswer":"Should not emit"}]}',
          finishReason: 'stop',
        };
      });

    const quiz = await generateQuiz({
      userId: 'u1',
      documentId: 'doc-1',
      questionCount: 3,
      jobId,
    });

    expect(quiz.questions).toHaveLength(3);
    // Only 2 NEW unique questions emitted (resumed 3NF & over-cap extra excluded!)
    expect(emitted).toHaveLength(2);
    expect(emitted.join('')).not.toContain('Extra over cap?');
    expect(emitted.join('')).not.toContain('correctIndex');
  });

  it('cancellation blocks late question emission and persistence', async () => {
    const jobId = 'quiz-cancel-003';
    const emitted = [];
    subscribeAll(jobId, (c) => emitted.push(c));
    const ac = new AbortController();

    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      onDelta('{"questions":[{"type":"SHORT_ANSWER","prompt":"Before cancel?","referenceAnswer":"Yes"}');
      await delay(20);
      ac.abort();
      onDelta(',{"type":"SHORT_ANSWER","prompt":"After cancel?","referenceAnswer":"No"}]}');
      await delay(20);
      throw Object.assign(new Error('Generation cancelled by user'), { kind: 'cancelled' });
    });

    await expect(
      generateQuiz({ userId: 'u1', documentId: 'doc-1', questionCount: 2, jobId, signal: ac.signal })
    ).rejects.toThrow(/cancelled/i);

    expect(emitted.join('')).not.toContain('After cancel?');
    expect(db.quizzes).toHaveLength(0);
  });

  it('preserves completed questions on truncation and recovers remaining items without duplicates', async () => {
    const jobId = 'quiz-trunc-004';
    const emitted = [];
    subscribeAll(jobId, (c) => emitted.push(c));

    chatMock
      .mockImplementationOnce(async ({ onDelta }) => {
        onDelta('{"questions":[{"type":"SHORT_ANSWER","prompt":"First valid Q?","referenceAnswer":"A1"},{"type":"MCQ","prompt":"Cut');
        return {
          text: '{"questions":[{"type":"SHORT_ANSWER","prompt":"First valid Q?","referenceAnswer":"A1"},{"type":"MCQ","prompt":"Cut',
          finishReason: 'length',
        };
      })
      .mockImplementationOnce(async ({ onDelta }) => {
        onDelta('{"questions":[{"type":"SHORT_ANSWER","prompt":"first valid q","referenceAnswer":"Dup"},');
        onDelta('{"type":"SHORT_ANSWER","prompt":"Second recovered Q?","referenceAnswer":"A2"}]}');
        return {
          text: '{"questions":[{"type":"SHORT_ANSWER","prompt":"first valid q","referenceAnswer":"Dup"},{"type":"SHORT_ANSWER","prompt":"Second recovered Q?","referenceAnswer":"A2"}]}',
          finishReason: 'stop',
        };
      });

    const quiz = await generateQuiz({ userId: 'u1', documentId: 'doc-1', questionCount: 2, jobId });
    expect(quiz.questions).toHaveLength(2);
    expect(emitted).toHaveLength(2);
    expect(emitted.join('')).toContain('First valid Q?');
    expect(emitted.join('')).toContain('Second recovered Q?');
  });

  it('keeps buffered JSON fallback working when provider does not stream deltas', async () => {
    const jobId = 'quiz-buf-005';
    const emitted = [];
    subscribeAll(jobId, (c) => emitted.push(c));

    chatMock.mockResolvedValueOnce({
      text: JSON.stringify({
        questions: [
          { type: 'MCQ', prompt: 'Buffered Q1?', options: ['X', 'Y'], correctIndex: 1, explanation: SENTINEL_EXP_1 },
          { type: 'SHORT_ANSWER', prompt: 'Buffered Q2?', referenceAnswer: SENTINEL_REF },
        ],
      }),
      finishReason: 'stop',
    });

    const quiz = await generateQuiz({ userId: 'u1', documentId: 'doc-1', questionCount: 2, jobId });
    expect(quiz.questions).toHaveLength(2);
    expect(emitted).toHaveLength(2);
    expect(emitted.join('')).not.toContain(SENTINEL_EXP_1);
    expect(emitted.join('')).not.toContain(SENTINEL_REF);
  });
});
