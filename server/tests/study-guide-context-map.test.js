import { describe, it, expect } from 'vitest';
import {
  buildDocumentContentMap,
  selectContextChunks,
  SECTION_PROMPTS,
} from '../src/services/studyGuide.js';

describe('Study Guide Context Mapping & Prompt Conciseness Suite', () => {
  // Generate 25 chunks of 2,000 chars each = 50,000 characters total
  const fiftyKDocChunks = Array.from({ length: 25 }, (_, i) => ({
    idx: i,
    pageStart: i * 3 + 1,
    pageEnd: i * 3 + 3,
    heading: `Module ${i + 1}: ${
      i === 0
        ? 'Introduction and Core Architecture Overview'
        : i === 5
        ? 'Comparison of Memory Management Schemes: Paging versus Segmentation'
        : i === 12
        ? 'Common Misconceptions, Pitfalls, and Edge Cases'
        : i === 24
        ? 'Summary and Final Review'
        : `Topic Section ${i + 1} Deep Dive`
    }`,
    content: `Detailed lecture slides for module ${i + 1}. ${
      i === 5
        ? 'Compare paging versus segmentation: paging uses fixed blocks whereas segmentation uses variable logical segments.'
        : i === 12
        ? 'Warning: do not confuse virtual addresses with physical frames. A common mistake is assuming contiguous allocation.'
        : 'Key definitions, theorems, formulas, algorithms, time complexity, and practical examples.'
    } ${'x'.repeat(1800)}`,
  }));

  it('builds a source-grounded content map bounding context for every section', () => {
    const totalRawChars = fiftyKDocChunks.reduce((sum, c) => sum + c.content.length, 0);
    expect(totalRawChars).toBeGreaterThan(45_000);

    const { headingsSummary, sectionChunks } = buildDocumentContentMap(fiftyKDocChunks);

    // 1. Headings summary provides high-level orientation
    expect(headingsSummary).toBeTruthy();
    expect(typeof headingsSummary).toBe('string');
    expect(headingsSummary.length).toBeLessThan(1000);
    expect(headingsSummary).toContain('Module 1');

    // 2. Every section receives a bounded context subset, NEVER the full 50k chars
    const sectionKeys = ['overview', 'core-concepts', 'definitions', 'formulas', 'compare', 'exam-focus', 'quick-revision', 'test-yourself'];
    for (const key of sectionKeys) {
      const chunks = sectionChunks[key];
      expect(Array.isArray(chunks)).toBe(true);
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks.length).toBeLessThan(fiftyKDocChunks.length);

      const sectionCharBudget = chunks.reduce((sum, c) => sum + c.content.length, 0);
      // Each section is strictly bounded (max ~12,000 chars), preventing massive prefill
      expect(sectionCharBudget).toBeLessThanOrEqual(13_000);
    }
  });

  it('selects relevant keyword-matched chunks for Compare and Traps sections', () => {
    const compareChunks = selectContextChunks(fiftyKDocChunks, 'compare', 4);
    expect(compareChunks.length).toBeLessThanOrEqual(4);
    // Should prioritize chunk 5 which contains "compare", "versus", "difference"
    const hasCompareChunk = compareChunks.some((c) => c.idx === 5);
    expect(hasCompareChunk).toBe(true);

    const trapChunks = selectContextChunks(fiftyKDocChunks, 'traps', 4);
    expect(trapChunks.length).toBeLessThanOrEqual(4);
    // Should prioritize chunk 12 which contains "mistake", "warning", "confuse"
    const hasTrapChunk = trapChunks.some((c) => c.idx === 12);
    expect(hasTrapChunk).toBe(true);
  });

  it('enforces concise output bounds in section prompts to prevent verbose model generation', () => {
    expect(SECTION_PROMPTS['overview']).toMatch(/120-250 words/i);
    expect(SECTION_PROMPTS['core-concepts']).toMatch(/450-1100 words/i);
    expect(SECTION_PROMPTS['definitions']).toMatch(/6-12 most important terms/i);
    expect(SECTION_PROMPTS['compare']).toMatch(/3-6 rows/i);
    expect(SECTION_PROMPTS['exam-focus']).toMatch(/200-400 words/i);
    expect(SECTION_PROMPTS['quick-revision']).toMatch(/10-15 terse bullets/i);
  });
});

//
