import { describe, it, expect, vi } from 'vitest';
import { planQuizTasks, sampleContextChunks } from '../src/services/ai/quiz.js';
import { planCardTasks } from '../src/services/ai/flashcards.js';

describe('Batch Planning Optimization — Quiz & Flashcard Call Reduction', () => {
  // Simulate 11 batches of 4,000 chars each (representing 44,492-character slide deck)
  const elevenBatches = Array.from({ length: 11 }, (_, i) => [
    {
      idx: i,
      charCount: 4040,
      content: `Batch ${i + 1} content covering topics in module ${i + 1}: ${'x'.repeat(4000)}`,
    },
  ]);

  describe('Quiz Task Planning', () => {
    it('decouples call count from batch count: plans exactly 2 calls for 8 questions across 11 batches', () => {
      const cfg = { baseUrl: 'http://localhost:4010/v1', model: 'llama-3.3-70b-versatile' };
      const tasks = planQuizTasks(elevenBatches, 8, cfg);

      // Previously: Math.max(11, ...) = 11 calls!
      // Optimized: Math.ceil(8 / 4) = 2 calls!
      expect(tasks).toHaveLength(2);
      expect(tasks[0].taskIdx).toBe(0);
      expect(tasks[0].questionCount).toBe(4);
      expect(tasks[1].taskIdx).toBe(1);
      expect(tasks[1].questionCount).toBe(4);

      // Verify total questions planned equals requested target
      const totalPlanned = tasks.reduce((sum, t) => sum + t.questionCount, 0);
      expect(totalPlanned).toBe(8);

      // Verify topic coverage: task 0 covers earlier batches, task 1 covers later batches
      expect(tasks[0].batchIndices).toEqual([0, 1, 2, 3, 4]);
      expect(tasks[1].batchIndices).toEqual([5, 6, 7, 8, 9, 10]);
    });

    it('plans 4 tasks for a 16-question exam across 11 batches (4 questions per call)', () => {
      const cfg = { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' };
      const tasks = planQuizTasks(elevenBatches, 16, cfg);

      expect(tasks).toHaveLength(4);
      tasks.forEach((t) => expect(t.questionCount).toBe(4));
      expect(tasks.reduce((sum, t) => sum + t.questionCount, 0)).toBe(16);
    });

    it('samples context chunks evenly to stay within token budget without losing breadth', () => {
      const chunks = Array.from({ length: 10 }, (_, i) => ({
        idx: i,
        content: `Slide ${i + 1}: Key topic ${i + 1} details. ${'z'.repeat(1500)}`,
      }));

      // 10 chunks * 1500 chars = 15,000 chars. Budget = 6,000 chars.
      const sampled = sampleContextChunks(chunks, 6000);
      const totalChars = sampled.reduce((sum, c) => sum + c.content.length, 0);

      expect(totalChars).toBeLessThanOrEqual(6000);
      expect(sampled.length).toBeLessThan(chunks.length);
      // Ensures first and last regions are preserved in the sample
      expect(sampled[0].idx).toBe(0);
      expect(sampled[sampled.length - 1].idx).toBeGreaterThanOrEqual(7);
    });
  });

  describe('Flashcard Task Planning', () => {
    it('decouples call count from batch count: plans exactly 2 calls for 12 cards across 11 batches', () => {
      const cfg = { baseUrl: 'http://localhost:4010/v1', model: 'llama-3.3-70b-versatile' };
      const tasks = planCardTasks(elevenBatches, 12, cfg);

      // Previously: Math.max(11, ...) = 11 calls!
      // Optimized: Math.ceil(12 / 6) = 2 calls!
      expect(tasks).toHaveLength(2);
      expect(tasks[0].taskIdx).toBe(0);
      expect(tasks[0].cardCount).toBe(6);
      expect(tasks[1].taskIdx).toBe(1);
      expect(tasks[1].cardCount).toBe(6);

      const totalCards = tasks.reduce((sum, t) => sum + t.cardCount, 0);
      expect(totalCards).toBe(12);

      // Verify span
      expect(tasks[0].batchIndices).toEqual([0, 1, 2, 3, 4]);
      expect(tasks[1].batchIndices).toEqual([5, 6, 7, 8, 9, 10]);
    });

    it('plans 4 tasks for 24 flashcards across 11 batches', () => {
      const cfg = { baseUrl: 'http://localhost:4010/v1', model: 'llama-3.3-70b-versatile' };
      const tasks = planCardTasks(elevenBatches, 24, cfg);

      expect(tasks).toHaveLength(4);
      tasks.forEach((t) => expect(t.cardCount).toBe(6));
      expect(tasks.reduce((sum, t) => sum + t.cardCount, 0)).toBe(24);
    });
  });
});
//
