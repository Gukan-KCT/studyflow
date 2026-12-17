import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

const user = { id: 'user-1', email: 'quiz@example.test', name: 'Quiz' };
const questions = [
  { id: 'mcq', idx: 0, type: 'MCQ', prompt: 'Pick one', options: ['A', 'B'], correctIndex: 0, explanation: 'A it is.' },
  { id: 'sa1', idx: 1, type: 'SHORT_ANSWER', prompt: 'Define deadlock', referenceAnswer: 'Threads waiting on each other' },
  { id: 'sa2', idx: 2, type: 'SHORT_ANSWER', prompt: 'Define osmosis', referenceAnswer: 'Water crossing a membrane' },
];
const ANSWERS = { mcq: '0', sa1: 'stuck threads', sa2: 'water moves' };

let row;
const load = () => ({ ...structuredClone(row), quiz: { id: 'quiz-1', questions } });
vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => user) },
    quizAttempt: {
      findUnique: vi.fn(async ({ include }) => (include ? load() : structuredClone(row))),
      update: vi.fn(async ({ data }) => structuredClone(Object.assign(row, data))),
      updateMany: vi.fn(async ({ where, data }) => {
        if (row.status !== where.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
  },
}));

const CFG = { provider: 'openai-compatible', model: 'plain-model', baseUrl: 'https://ai.example.test/v1', apiKey: 'k' };
let cfg = CFG;
vi.mock('../src/services/ai/config.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resolveAiConfig: vi.fn(async () => cfg),
}));
const chat = vi.fn();
vi.mock('../src/services/ai/provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chatCompletion: (args) => chat(args),
}));

const { AiProviderError } = await import('../src/services/ai/provider.js');
const { issueSessionToken, COOKIE_NAME } = await import('../src/middleware/auth.js');
const { gradeMcq } = await import('../src/routes/quizzes.js');
const { createApp } = await import('../src/app.js');
const app = createApp();
const cookie = `${COOKIE_NAME}=${issueSessionToken(user)}`;
const submit = (answers = ANSWERS) => request(app).post('/api/attempts/att-1/submit').set('Cookie', cookie).send({ answers });

const GOOD = { text: '{"score": 1, "feedback": "Right."}' };
const asks = (args, text) => args.messages[0].content.includes(text);
const failOsmosisWith = (err) => chat.mockImplementation(async (args) => {
  if (asks(args, 'osmosis')) throw err;
  return GOOD;
});

beforeEach(() => {
  cfg = CFG;
  row = { id: 'att-1', userId: user.id, status: 'IN_PROGRESS', totalQuestions: 3, score: null, answers: [] };
  chat.mockReset().mockResolvedValue(GOOD);
});

describe('submitting a quiz when AI grading fails', () => {
  it.each([
    ['timeout', 504], ['auth', 502], ['rate_limit', 429], ['provider', 502],
  ])('keeps answers and finished grades after a %s error', async (kind, status) => {
    failOsmosisWith(new AiProviderError('grader is down', { kind, status }));
    const res = await submit();
    expect(res.status).toBe(200);
    expect(res.body.gradingIncomplete).toBe(true);
    expect(res.body.message).toMatch(/answers are saved.*grader is down/);
    expect(res.body.attempt.answers.map((a) => [a.points, Boolean(a.gradePending)])).toEqual([[1, false], [1, false], [0, true]]);
    expect(row.status).toBe('IN_PROGRESS');
    expect(row.answers.submitted).toEqual(ANSWERS);
  });

  it('does not show internal error details', async () => {
    failOsmosisWith(new Error('connect to db-host:5432 failed'));
    const res = await submit();
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('db-host');
  });

  it('finishes only the pending answer when submitted again, ignoring changed answers', async () => {
    failOsmosisWith(new AiProviderError('down', { kind: 'timeout', status: 504 }));
    await submit();
    chat.mockReset().mockResolvedValue(GOOD);
    const res = await submit({ mcq: '1' });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(asks(chat.mock.calls[0][0], 'osmosis')).toBe(true);
    expect(res.body.attempt).toMatchObject({ status: 'COMPLETED', score: 100, correctCount: 3 });
    expect(Array.isArray(row.answers)).toBe(true);
  });

  it('keeps an unreadable AI reply pending instead of scoring it zero', async () => {
    chat.mockResolvedValue({ text: 'Looks right to me.' });
    const res = await submit();
    expect(res.body.gradingIncomplete).toBe(true);
    expect(res.body.attempt.answers[1].gradePending).toBe(true);
  });

  it('rejects scores above 1 and accepts numeric text', async () => {
    chat.mockImplementation(async (args) => ({ text: asks(args, 'osmosis') ? '{"score": "1.5", "feedback": "x"}' : '{"score": "0.5", "feedback": "x"}' }));
    const res = await submit();
    expect(res.body.attempt.answers[1].points).toBe(0.5);
    expect(res.body.attempt.answers[2].gradePending).toBe(true);
  });
});

describe('submitting a quiz more than once', () => {
  it('returns the saved result for a completed attempt', async () => {
    await submit();
    chat.mockClear();
    const res = await submit({});
    expect(res.status).toBe(200);
    expect(res.body.attempt).toMatchObject({ status: 'COMPLETED', score: 100 });
    expect(chat).not.toHaveBeenCalled();
  });

  it('joins grading that is still running', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    chat.mockImplementation(async () => { await gate; return GOOD; });
    const first = submit().then((r) => r);
    await vi.waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    const second = submit().then((r) => r);
    await new Promise((r) => setTimeout(r, 50));
    release();
    const results = await Promise.all([first, second]);
    expect(results.map((r) => r.body.attempt.score)).toEqual([100, 100]);
    expect(chat).toHaveBeenCalledTimes(2);
  });
});

describe('scoring', () => {
  it.each([[''], ['  '], [null], [undefined]])('gives no point for a blank choice (%j)', (given) => {
    expect(gradeMcq(questions[0], given)).toEqual({ correct: false, points: 0 });
  });

  it('scores an unanswered quiz as zero without calling the AI', async () => {
    const res = await submit({});
    expect(res.body.attempt).toMatchObject({ status: 'COMPLETED', score: 0, correctCount: 0 });
    expect(res.body.attempt.answers[0].feedback).toBe('No answer provided');
    expect(chat).not.toHaveBeenCalled();
  });

  it('gives reasoning models room to think', async () => {
    await submit();
    const plain = chat.mock.calls[0][0].maxTokens;
    row = { ...row, status: 'IN_PROGRESS', answers: [] };
    chat.mockClear();
    cfg = { ...CFG, model: 'ternary-bonsai-2-27b' };
    await submit();
    expect(chat.mock.calls[0][0].maxTokens).toBeGreaterThanOrEqual(3072);
    expect(chat.mock.calls[0][0].maxTokens).toBeGreaterThan(plain);
  });
});

it('does not reveal correct answers before submission', async () => {
  const res = await request(app).get('/api/attempts/att-1').set('Cookie', cookie);
  expect(res.status).toBe(200);
  expect(JSON.stringify(res.body)).not.toMatch(/correctIndex|referenceAnswer/);
});
//
