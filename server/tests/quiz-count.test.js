import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

// Saved quizzes, in memory
let quizzes = [];

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    quiz: {
      create: vi.fn(async ({ data }) => {
        const quiz = { id: `quiz-${quizzes.length + 1}`, ...data, questions: data.questions.create.map((q, i) => ({ id: `q-${i}`, ...q })) };
        quizzes.push(quiz);
        return quiz;
      }),
    },
    generationJob: { findUnique: vi.fn(async () => null) },
  },
}));

vi.mock('../src/services/ai/config.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resolveAiConfig: vi.fn(async () => ({ provider: 'openai-compatible', model: 'test-model', apiKey: 'test-key', baseUrl: 'https://api.example.test/v1' })),
}));

vi.mock('../src/services/documentSource.js', () => ({
  loadDocumentSource: vi.fn(async () => ({
    doc: { id: 'doc-1', title: 'Databases', fileExt: 'pdf', subjectId: null },
    chunks: Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, content: `Normalisation topic ${i}: functional dependencies and normal forms.`, pageStart: i + 1, pageEnd: i + 1 })),
  })),
  assertGrounded: vi.fn(),
}));

vi.mock('../src/services/ai/provider.js', async (importOriginal) => ({ ...(await importOriginal()), chatCompletion: vi.fn() }));

const { generateQuiz } = await import('../src/services/ai/quiz.js');
const { chatCompletion } = await import('../src/services/ai/provider.js');

/** A model that writes only `per` new questions per call, each one distinct. */
function shortWriter(per) {
  let n = 0;
  return async () => ({
    text: JSON.stringify({
      questions: Array.from({ length: per }, () => {
        n += 1;
        return n % 2
          ? { type: 'MCQ', prompt: `Which normal form removes dependency ${n}?`, options: ['1NF', '2NF', '3NF', 'BCNF'], correctIndex: 2, explanation: 'Grounded.' }
          : { type: 'SHORT_ANSWER', prompt: `Explain functional dependency ${n}.`, referenceAnswer: 'X determines Y.', explanation: 'Grounded.' };
      }),
    }),
  });
}

describe('Quizzes: the number of questions the student chose', () => {
  beforeEach(() => {
    quizzes = [];
    chatCompletion.mockReset();
  });

  it.each([5, 10, 17])('generates %i questions, topping up a short model with new questions', async (questionCount) => {
    chatCompletion.mockImplementation(shortWriter(2));
    const quiz = await generateQuiz({ userId: 'u1', documentId: 'doc-1', questionCount });
    expect(quiz.questions).toHaveLength(questionCount);
    expect(new Set(quiz.questions.map((q) => q.prompt)).size).toBe(questionCount); // all different
    expect(quiz.requested).toBe(questionCount);
    // Question types, answers and keys are kept as before
    expect(quiz.questions.filter((q) => q.type === 'MCQ').every((q) => q.options.length === 4 && q.correctIndex === 2)).toBe(true);
    expect(quiz.questions.filter((q) => q.type === 'SHORT_ANSWER').every((q) => q.referenceAnswer)).toBe(true);
    expect(chatCompletion.mock.calls[0][0].messages[0].content).toMatch(/Create exactly \d+ questions?/);
  });

  it('keeps what it has, without duplicates, when the document cannot support more', async () => {
    chatCompletion.mockResolvedValue({ text: JSON.stringify({ questions: [{ type: 'SHORT_ANSWER', prompt: 'What is 3NF?', referenceAnswer: 'Third normal form.' }] }) });
    const quiz = await generateQuiz({ userId: 'u1', documentId: 'doc-1', questionCount: 20 });
    expect(quiz.questions.map((q) => q.prompt)).toEqual(['What is 3NF?']);
    expect(quiz.requested).toBe(20);
    const topUps = chatCompletion.mock.calls.filter(([req]) => /must be NEW/.test(req.messages[0].content));
    expect(topUps).toHaveLength(1); // added nothing new, so it stopped asking
  });

  it('keeps each call within the per-call size, however many are asked for', async () => {
    chatCompletion.mockImplementation(shortWriter(6));
    const quiz = await generateQuiz({ userId: 'u1', documentId: 'doc-1', questionCount: 30 });
    expect(quiz.questions).toHaveLength(30);
    for (const [req] of chatCompletion.mock.calls) {
      const n = Number(/Create exactly (\d+)/.exec(req.messages[0].content)[1]);
      expect(n).toBeLessThanOrEqual(6);
    }
  });
});
