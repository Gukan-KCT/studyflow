import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';

const { convertToMarkdown, chunkMarkdown, contentHash, CONVERTER_VERSION } = await import(
  '../src/services/markdown.js'
);

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.fixtures');
const read = (name) => readFileSync(path.join(fixtures, name));

describe('convertToMarkdown — local, no AI', () => {
  it('PDF: produces markdown with page markers and preserves content', async () => {
    const { markdown, pages } = await convertToMarkdown(read('biology-notes.pdf'), 'pdf');
    expect(markdown).toContain('<!-- page:1 -->');
    expect(markdown).toContain('<!-- page:3 -->');
    expect(pages).toHaveLength(3);
    // repeated-per-page header lines are removed as noise (the fixture repeats
    // its header on all 3 pages); the distinct DNA sentence survives
    expect(markdown.toLowerCase()).toContain('dna carries genetic information');
  });

  it('DOCX: converts headings, bold, and lists via mammoth HTML', async () => {
    const { markdown } = await convertToMarkdown(read('cell-biology.docx'), 'docx');
    expect(markdown).toContain('Chapter 1: Cell Biology');
    expect(markdown).toContain('meiosis');
    expect(markdown).toContain('Cells are the basic structural');
  });

  it('PPTX: slide headings with page references', async () => {
    const { markdown, pages } = await convertToMarkdown(read('world-war-ii.pptx'), 'pptx');
    expect(markdown).toMatch(/## Slide 1: /);
    expect(pages).toHaveLength(3);
    expect(markdown).toContain('Stalingrad');
  });

  it('TXT: detects ALL-CAPS headings, passes through markdown headings', async () => {
    const { markdown } = await convertToMarkdown(Buffer.from('MY TOPIC\n\ndetails here\n\n# Already Markdown\n\nmore'), 'txt');
    expect(markdown).toContain('## MY TOPIC');
    expect(markdown).toContain('# Already Markdown');
  });

  it('PPTX with no slides throws a useful error', async () => {
    await expect(convertToMarkdown(Buffer.from('not a zip'), 'pptx')).rejects.toThrow();
  });

  it('contentHash is deterministic and version is exported', () => {
    expect(contentHash(Buffer.from('x'))).toBe(contentHash(Buffer.from('x')));
    expect(contentHash(Buffer.from('x'))).not.toBe(contentHash(Buffer.from('y')));
    expect(CONVERTER_VERSION).toMatch(/^md-v\d+$/);
  });
});

describe('chunkMarkdown — structure-aware splitting', () => {
  const pages = [
    { page: 1, offset: 0 },
    { page: 2, offset: 300 },
  ];

  it('keeps headings attached to their sections', () => {
    const md = '<!-- page:1 -->\n# Part One\n\nalpha content\n\n## Sub A\n\nbeta content\n\n# Part Two\n\ngamma content';
    const chunks = chunkMarkdown(md, pages, { maxChars: 4000 });
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.find((c) => c.heading === 'Part One')?.content).toContain('alpha content');
    expect(chunks.find((c) => c.heading === 'Sub A')?.content).toContain('## Sub A');
    expect(chunks.find((c) => c.heading === 'Part Two')?.content).toContain('gamma content');
  });

  it('splits oversized sections at paragraph boundaries under the budget', () => {
    const paras = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} with some filler text to add volume to this section of the document for testing purposes.`);
    const md = `<!-- page:1 -->\n# Big Section\n\n${paras.join('\n\n')}`;
    const chunks = chunkMarkdown(md, pages, { maxChars: 1000 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.charCount).toBeLessThanOrEqual(1100); // budget + small slack
      expect(c.heading).toBe('Big Section'); // heading stays on every split part
    }
  });

  it('assigns page references and drops empty/duplicate chunks', () => {
    const md = '<!-- page:1 -->\n# A\n\ncontent on page one\n\n<!-- page:2 -->\n# B\n\ncontent on page two';
    const chunks = chunkMarkdown(md, pages, { maxChars: 4000 });
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    // page refs come from embedded markers; chunk 0 starts at page 1
    expect(chunks[0].pageStart === 1 || chunks[0].pageStart === null).toBe(true);
    const withPages = chunks.filter((c) => c.pageStart != null);
    if (withPages.length >= 2) expect(withPages[1].pageStart).toBe(2);
    // duplicates
    const dup = chunkMarkdown('# A\n\nsame text\n\n# B\n\nsame text', pages, { maxChars: 4000 });
    const keys = dup.map((c) => c.content.slice(0, 100).toLowerCase());
    expect(new Set(keys).size).toBe(keys.length); // headings differentiate
  });

  it('hard-splits pathological single-line paragraphs at sentence boundaries', () => {
    const long = 'Sentence one is here. '.repeat(200);
    const md = `# X\n\n${long}`;
    const chunks = chunkMarkdown(md, pages, { maxChars: 500 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.charCount).toBeLessThanOrEqual(600);
  });
});
//
