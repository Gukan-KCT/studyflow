import { describe, it, expect } from 'vitest';
import { GeneratedCardsSchema } from '../src/services/ai/flashcards.js';
import { GeneratedQuizSchema } from '../src/services/ai/quiz.js';

describe('GeneratedCardsSchema (flashcards)', () => {
  it('accepts valid cards and trims nothing silently', () => {
    const parsed = GeneratedCardsSchema.parse({
      cards: [{ front: 'What is ATP?', back: 'Adenosine triphosphate, the energy currency.' }],
    });
    expect(parsed.cards).toHaveLength(1);
  });

  it('rejects empty decks and oversized fields', () => {
    expect(() => GeneratedCardsSchema.parse({ cards: [] })).toThrow();
    expect(() =>
      GeneratedCardsSchema.parse({ cards: [{ front: 'x'.repeat(501), back: 'ok' }] })
    ).toThrow();
    expect(() => GeneratedCardsSchema.parse({ cards: [{ front: 'ok', back: '' }] })).toThrow();
  });
});

describe('GeneratedQuizSchema', () => {
  it('accepts MCQ and short-answer questions', () => {
    const parsed = GeneratedQuizSchema.parse({
      questions: [
        { type: 'MCQ', prompt: 'What does DNA carry?', options: ['Genetic info', 'Oxygen'], correctIndex: 0 },
        { type: 'SHORT_ANSWER', prompt: 'Explain mitosis.', referenceAnswer: 'Cell division producing two identical cells.' },
      ],
    });
    expect(parsed.questions).toHaveLength(2);
  });

  it('rejects correctIndex pointing outside the options', () => {
    const bad = {
      questions: [
        { type: 'MCQ', prompt: 'Pick one.', options: ['A', 'B'], correctIndex: 2 },
      ],
    };
    expect(() => GeneratedQuizSchema.parse(bad)).toThrow(/correctIndex/);
  });

  it('rejects MCQs with fewer than two options and short answers without a reference', () => {
    expect(() =>
      GeneratedQuizSchema.parse({ questions: [{ type: 'MCQ', prompt: 'Only one?', options: ['A'], correctIndex: 0 }] })
    ).toThrow();
    expect(() =>
      GeneratedQuizSchema.parse({ questions: [{ type: 'SHORT_ANSWER', prompt: 'Explain gravity.' }] })
    ).toThrow();
  });
});
//
