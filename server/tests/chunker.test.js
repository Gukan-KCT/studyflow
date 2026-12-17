import { describe, it, expect } from 'vitest';
import { chunkText } from '../src/services/chunker.js';

describe('chunkText', () => {
  it('splits long text into overlapping chunks with sequential idx', () => {
    const text = Array.from({ length: 60 }, (_, i) => `Sentence ${i} with some padding text to reach length.`.repeat(3)).join(' ');
    const chunks = chunkText(null, text, { maxLen: 1200, overlap: 150 });
    expect(chunks.length).toBeGreaterThan(1);
    chunks.forEach((c, i) => {
      expect(c.idx).toBe(i);
      expect(c.content.length).toBeLessThanOrEqual(1400); // maxLen + boundary slack
      expect(c.charCount).toBe(c.content.length);
    });
    // overlap: consecutive chunks share the tail/head content
    const tail = chunks[0].content.slice(-80);
    expect(chunks[1].content.includes(tail.slice(20, 60))).toBe(true);
  });

  it('tracks page metadata across page boundaries', () => {
    const pages = [
      { page: 1, text: 'A'.repeat(800) },
      { page: 2, text: 'B'.repeat(800) },
      { page: 3, text: 'C'.repeat(800) },
    ];
    const chunks = chunkText(pages, null, { maxLen: 600, overlap: 0 });
    expect(chunks[0].pageStart).toBe(1);
    expect(chunks[0].pageEnd).toBe(1);
    // a chunk that spans the page 1→2 boundary reports both
    const spanning = chunks.find((c) => c.pageStart !== c.pageEnd);
    expect(spanning).toBeDefined();
    expect(spanning.pageEnd - spanning.pageStart).toBeGreaterThanOrEqual(1);
    expect(chunks[chunks.length - 1].pageEnd).toBe(3);
  });

  it('keeps pageStart null for pageless documents', () => {
    const chunks = chunkText(null, 'x'.repeat(3000), { maxLen: 1000, overlap: 100 });
    chunks.forEach((c) => {
      expect(c.pageStart).toBeNull();
      expect(c.pageEnd).toBeNull();
    });
  });

  it('returns a single chunk for short documents', () => {
    const chunks = chunkText([{ page: 1, text: 'Short document about biology.' }], null);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].content).toContain('biology');
  });
});
//
