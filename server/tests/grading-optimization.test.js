import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { issueSessionToken, COOKIE_NAME } from '../src/middleware/auth.js';
import { isExactAnswerMatch, normalizeAnswerText } from '../src/services/ai/quiz.js';
import { reducePartials } from '../src/services/ai/tasks.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-key-123456789012345678901234';

const user1 = { id: 'usr-opt-1', email: 'opt@example.com', role: 'STUDENT' };
const token1 = issueSessionToken(user1);

const mockQuestions = [
  {
    id: 'q-mcq-1',
    idx: 0,
    type: 'MCQ',
    prompt: 'What is thread concurrency?',
    options: ['Option A', 'Option B', 'Option C'],
    correctIndex: 1,
    explanation: 'Option B is correct',
  },
  {
    id: 'q-sa-1',
    idx: 1,
    type: 'SHORT_ANSWER',
    prompt: 'Define deadlock.',
    referenceAnswer: 'A state where threads wait indefinitely for locks held by each other.',
    explanation: 'Deadlock requires mutual exclusion, hold and wait, no preemption, and circular wait.',
  },
  {
    id: 'q-sa-2',
    idx: 2,
    type: 'SHORT_ANSWER',
    prompt: 'Define race condition.',
    referenceAnswer: 'A flaw where system timing or order of execution affects correctness.',
    explanation: 'Race conditions occur with unsynchronized shared mutable state.',
  },
];

let attemptStore = {};

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    quizAttempt: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id === 'attempt-1') {
          return {
            id: 'attempt-1',
            userId: user1.id,
            status: attemptStore.status ?? 'IN_PROGRESS',
            quiz: {
              id: 'quiz-1',
              title: 'Concurrency Quiz',
              questions: mockQuestions,
            },
          };
        }
        return null;
      }),
      update: vi.fn(async ({ where, data }) => {
        attemptStore = { ...attemptStore, ...data };
        return { id: where.id, ...attemptStore };
      }),
      updateMany: vi.fn(async ({ data }) => {
        attemptStore = { ...attemptStore, ...data };
        return { count: 1 };
      }),
    },
    quiz: {
      findUnique: vi.fn(),
    },
    user: {
      findUnique: vi.fn(async ({ where }) => ({
        id: where.id,
        email: 'opt@example.com',
        name: 'Opt User',
        createdAt: new Date(),
      })),
    },
  },
  waitForDatabase: vi.fn(),
}));

const mockGradeShortAnswer = vi.fn(async ({ prompt, referenceAnswer, given }) => {
  if (given && given.includes('semantic match')) {
    return { score: 1, feedback: 'Correct semantic explanation' };
  }
  return { score: 0.5, feedback: 'Partially correct' };
});

vi.mock('../src/services/ai/quiz.js', async () => {
  const actual = await vi.importActual('../src/services/ai/quiz.js');
  return {
    ...actual,
    gradeShortAnswer: (args) => mockGradeShortAnswer(args),
  };
});

vi.mock('../src/services/ai/provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chatCompletion: vi.fn(async () => {
    const err = new Error('Gateway timeout 504');
    err.kind = 'timeout';
    throw err;
  }),
}));

const { createApp } = await import('../src/app.js');
const app = createApp();

beforeEach(() => {
  attemptStore = { status: 'IN_PROGRESS' };
  mockGradeShortAnswer.mockClear();
});

describe('Deterministic Grading Utilities', () => {
  it('normalizes answer text removing case, punctuation, and extra whitespace', () => {
    expect(normalizeAnswerText('  Deadlock!  ')).toBe('deadlock');
    expect(normalizeAnswerText('Process synchronization: mutex & semaphores.')).toBe(
      'process synchronization mutex semaphores'
    );
    expect(normalizeAnswerText('')).toBe('');
    expect(normalizeAnswerText(null)).toBe('');
  });

  it('matches verbatim and normalized answers deterministically', () => {
    expect(
      isExactAnswerMatch(
        'A state where threads wait indefinitely for locks held by each other.',
        'A state where threads wait indefinitely for locks held by each other.'
      )
    ).toBe(true);

    expect(
      isExactAnswerMatch(
        '  a state where threads wait indefinitely for locks held by each other!  ',
        'A state where threads wait indefinitely for locks held by each other.'
      )
    ).toBe(true);

    expect(
      isExactAnswerMatch(
        'A different explanation of deadlock',
        'A state where threads wait indefinitely for locks held by each other.'
      )
    ).toBe(false);

    expect(isExactAnswerMatch('', 'reference')).toBe(false);
  });
});

describe('Quiz Attempt Submission Optimization', () => {
  it('grades MCQ deterministically and avoids AI call for empty short answer', async () => {
    const res = await request(app)
      .post('/api/attempts/attempt-1/submit')
      .set('Cookie', `${COOKIE_NAME}=${token1}`)
      .send({
        answers: {
          'q-mcq-1': '1', // correct MCQ
          'q-sa-1': '', // empty short answer
          'q-sa-2': '   ', // whitespace short answer
        },
      });

    expect(res.status).toBe(200);
    expect(mockGradeShortAnswer).not.toHaveBeenCalled();
    const attempt = res.body.attempt;
    expect(attempt.status).toBe('COMPLETED');
    expect(attempt.score).toBe(33.3); // 1 out of 3 = 33.3%
    expect(attempt.correctCount).toBe(1);
    expect(attempt.answers).toHaveLength(3);
    expect(attempt.answers[0].correct).toBe(true);
    expect(attempt.answers[1].correct).toBe(false);
    expect(attempt.answers[1].feedback).toBe('No answer provided');
    expect(attempt.answers[2].correct).toBe(false);
    expect(attempt.answers[2].feedback).toBe('No answer provided');
  });

  it('grades verbatim short answers deterministically without AI call', async () => {
    const res = await request(app)
      .post('/api/attempts/attempt-1/submit')
      .set('Cookie', `${COOKIE_NAME}=${token1}`)
      .send({
        answers: {
          'q-mcq-1': '1', // correct MCQ
          'q-sa-1': 'a state where threads wait indefinitely for locks held by each other.', // exact match normalized
          'q-sa-2': 'A flaw where system timing or order of execution affects correctness!', // exact match with punct
        },
      });

    expect(res.status).toBe(200);
    expect(mockGradeShortAnswer).not.toHaveBeenCalled();
    const attempt = res.body.attempt;
    expect(attempt.score).toBe(100);
    expect(attempt.correctCount).toBe(3);
    expect(attempt.answers[1].correct).toBe(true);
    expect(attempt.answers[1].feedback).toBe('Correct. Matches reference answer.');
    expect(attempt.answers[2].correct).toBe(true);
    expect(attempt.answers[2].feedback).toBe('Correct. Matches reference answer.');
  });

  it('calls AI grader only for subjective/non-exact answers and evaluates in parallel', async () => {
    let concurrencyCount = 0;
    let maxConcurrency = 0;

    mockGradeShortAnswer.mockImplementation(async () => {
      concurrencyCount += 1;
      maxConcurrency = Math.max(maxConcurrency, concurrencyCount);
      await new Promise((r) => setTimeout(r, 20));
      concurrencyCount -= 1;
      return { score: 1, feedback: 'Correct semantic explanation' };
    });

    const res = await request(app)
      .post('/api/attempts/attempt-1/submit')
      .set('Cookie', `${COOKIE_NAME}=${token1}`)
      .send({
        answers: {
          'q-mcq-1': '1',
          'q-sa-1': 'threads waiting forever on resources (semantic match)',
          'q-sa-2': 'execution timing dependency causing bugs (semantic match)',
        },
      });

    expect(res.status).toBe(200);
    expect(mockGradeShortAnswer).toHaveBeenCalledTimes(2);
    expect(maxConcurrency).toBe(2); // Confirms parallel execution via Promise.all
    expect(res.body.attempt.score).toBe(100);
  });
});

describe('Summary Combine Recursion and Split Defect Fix', () => {
  it('terminates and rethrows when 2-item combine group cannot be split further', async () => {
    const timeoutErr = new Error('Gateway timeout 504');
    timeoutErr.kind = 'timeout';

    // Two small strings that splitSingleText returns null for (< 800 chars)
    const smallA = 'Short partial summary 1 about java threads.';
    const smallB = 'Short partial summary 2 about lock conditions.';

    await expect(
      reducePartials([smallA, smallB], {
        instruction: 'Combine these summaries',
        cfg: { provider: 'test', model: 'test-model' },
        maxTokens: 1000,
        stage: 'testing reduce',
        batchCharLimit: 50, // forces smallA and smallB into 2 batches
        depth: 0,
      })
    ).rejects.toThrow();
  }, 10_000);
});
//
