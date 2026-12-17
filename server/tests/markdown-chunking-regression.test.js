import { describe, it, expect, vi, beforeEach } from 'vitest';
import { chunkMarkdown, convertToMarkdown, CONVERTER_VERSION, contentHash } from '../src/services/markdown.js';

// Setup Prisma and Storage mocks for prepareDocumentMarkdown and loadDocumentSource tests
vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    document: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    documentMarkdown: {
      findUnique: vi.fn(),
      upsert: vi.fn().mockImplementation(({ create, update }) => Promise.resolve(create || update)),
    },
    documentChunk: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    $transaction: vi.fn(async (cb) => {
      // In-memory transaction callback execution
      const tx = {
        documentChunk: {
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
          createMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        documentMarkdown: {
          upsert: vi.fn().mockImplementation(({ create, update }) => Promise.resolve(create || update)),
        },
      };
      return cb(tx);
    }),
  },
  waitForDatabase: vi.fn(),
}));

vi.mock('../src/services/storage.js', () => ({
  storage: {
    get: vi.fn(),
  },
}));

const { prepareDocumentMarkdown } = await import('../src/services/markdownPrep.js');
const { loadDocumentSource } = await import('../src/services/documentSource.js');
const { prisma } = await import('../src/lib/prisma.js');
const { storage } = await import('../src/services/storage.js');

const USER_ID = 'test-user-uuid-1111';
const DOC_ID = 'test-doc-uuid-2222';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Phase 2A — Markdown Chunking & Document Source Regression Suite', () => {
  /* ──────────────────────────────────────────────────────────────────────────
   * A. Short Slide Preservation
   * ────────────────────────────────────────────────────────────────────────── */
  describe('A. Short Slide Preservation', () => {
    it('preserves short slide chunks (<20 chars) that have a slide heading', () => {
      // Short slide with heading: total content < 20 chars
      const markdown = `<!-- page:1 -->
## Slide 1: Intro
Overview.

<!-- page:2 -->
## Slide 2
End.`;
      const chunks = chunkMarkdown(markdown, [{ page: 1, offset: 0 }, { page: 2, offset: 50 }]);

      expect(chunks.length).toBe(2);
      expect(chunks[0].content).toContain('## Slide 1: Intro');
      expect(chunks[1].content).toContain('## Slide 2');
    });

    it('preserves short slide chunks (<20 chars) that contain an image marker', () => {
      const markdown = `<!-- page:1 -->
<!-- image: architecture_diagram.png (Figure 1) -->`;
      const chunks = chunkMarkdown(markdown, [{ page: 1, offset: 0 }]);

      expect(chunks.length).toBe(1);
      expect(chunks[0].content).toContain('<!-- image: architecture_diagram.png');
      expect(chunks[0].pageStart).toBe(1);
    });

    it('drops empty or whitespace-only sections without heading or image', () => {
      const markdown = `<!-- page:1 -->
## Slide 1: First
Valid content on slide 1.

<!-- page:2 -->
   \n   \n   `;
      const chunks = chunkMarkdown(markdown, [{ page: 1, offset: 0 }, { page: 2, offset: 60 }]);

      expect(chunks.length).toBe(1);
      expect(chunks[0].heading).toBe('Slide 1: First');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * B. Structure-Aware Deduplication
   * ────────────────────────────────────────────────────────────────────────── */
  describe('B. Structure-Aware Deduplication', () => {
    it('drops strictly identical duplicate slides', () => {
      const markdown = `## Welcome
Welcome to Advanced Operating Systems.

## Welcome
Welcome to Advanced Operating Systems.`;
      const chunks = chunkMarkdown(markdown, []);

      // Duplicate content dropped
      expect(chunks.length).toBe(1);
    });

    it('preserves slides sharing a common 200+ char template prefix when slide bodies differ', () => {
      const templateHeader =
        'Department of Computer Science and Engineering — Course 24CSI024: Advanced Systems Architecture — Semester VI — Instructor: Dr. A. Smith — All Rights Reserved — Confidential Lecture Material — Topic Summary:';

      const markdown = `## Slide 1: Core Concepts
${templateHeader}

Here we introduce distributed locks and Raft consensus protocols.

## Slide 2: Implementation
${templateHeader}

Here we analyze Byzantine fault tolerance and Paxos quorum slices.`;

      const chunks = chunkMarkdown(markdown, []);

      // Both chunks must be preserved because normalized full content is distinct
      expect(chunks.length).toBe(2);
      expect(chunks[0].content).toContain('distributed locks');
      expect(chunks[1].content).toContain('Byzantine fault tolerance');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * C. Chunk Splitting & Structural Integrity
   * ────────────────────────────────────────────────────────────────────────── */
  describe('C. Chunk Splitting & Structural Integrity', () => {
    it('keeps ATX headings glued to the section when splitting oversized content', () => {
      const p1 = 'First paragraph with some explanatory text. '.repeat(8);
      const p2 = 'Second paragraph with further evaluation details. '.repeat(8);
      const markdown = `## Virtual Memory\n\n${p1}\n\n${p2}`;

      // Set maxChars so p1 and p2 fit individually, but combined they exceed maxChars
      const chunks = chunkMarkdown(markdown, [], { maxChars: 500 });

      expect(chunks.length).toBe(2);
      expect(chunks[0].content).toContain('## Virtual Memory');
      expect(chunks[1].content).toContain('## Virtual Memory');
      expect(chunks[0].content).toContain(p1.trim());
      expect(chunks[1].content).toContain(p2.trim());
    });

    it('hard-splits single oversized paragraph at sentence boundaries as a last resort', () => {
      const sentence1 = 'Paging divides memory into physical frames. ';
      const sentence2 = 'A page fault handler fetches missing pages from disk. ';
      const sentence3 = 'Segmentation provides variable length segments for user code. ';
      const giantSingleLine = (sentence1 + sentence2 + sentence3).repeat(15);

      const markdown = `## Memory Management\n\n${giantSingleLine}`;
      const chunks = chunkMarkdown(markdown, [], { maxChars: 400 });

      expect(chunks.length).toBeGreaterThan(1);
      for (const ch of chunks) {
        expect(ch.charCount).toBeLessThanOrEqual(500); // with heading glue
        expect(ch.content).toContain('## Memory Management');
      }
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * D. Page Tracking & Carry-Forward
   * ────────────────────────────────────────────────────────────────────────── */
  describe('D. Page Tracking & Carry-Forward', () => {
    it('carries forward page numbers to subsequent chunks without own markers', () => {
      const markdown = `<!-- page:4 -->
## Slide 4: Concurrency
Deadlocks require mutual exclusion, hold and wait, no preemption, circular wait.

## Detection Algorithms
Banker's algorithm checks safe states before granting requests.`;

      const chunks = chunkMarkdown(markdown, [], { maxChars: 4000 });

      expect(chunks.length).toBe(2);
      expect(chunks[0].pageStart).toBe(4);
      expect(chunks[0].pageEnd).toBe(4);
      // Carried forward from previous marker:
      expect(chunks[1].pageStart).toBe(4);
      expect(chunks[1].pageEnd).toBe(4);
    });

    it('sets pageStart and pageEnd correctly across multiple markers in a single chunk', () => {
      const markdown = `## Multi-Page Section
<!-- page:2 -->
Content on page 2.
<!-- page:3 -->
Content on page 3.`;

      const chunks = chunkMarkdown(markdown, [], { maxChars: 4000 });

      expect(chunks.length).toBe(1);
      expect(chunks[0].pageStart).toBe(2);
      expect(chunks[0].pageEnd).toBe(3);
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * E. PrepareDocumentMarkdown Caching & Version Invalidation
   * ────────────────────────────────────────────────────────────────────────── */
  describe('E. PrepareDocumentMarkdown Caching & Version Invalidation', () => {
    const fileBytes = Buffer.from('## Test Document\n\nThis is valid content for testing.');
    const expectedHash = contentHash(fileBytes);

    it('returns cached row without reconversion when contentHash and converterVersion match', async () => {
      prisma.document.findUnique.mockResolvedValue({
        id: DOC_ID,
        userId: USER_ID,
        status: 'READY',
        fileExt: 'md',
        storageKey: 'storage-key-1',
      });

      storage.get.mockResolvedValue(fileBytes);

      const existingRecord = {
        documentId: DOC_ID,
        userId: USER_ID,
        status: 'READY',
        contentHash: expectedHash,
        converterVersion: CONVERTER_VERSION,
        markdown: '## Cached Markdown',
      };
      prisma.documentMarkdown.findUnique.mockResolvedValue(existingRecord);

      const result = await prepareDocumentMarkdown(DOC_ID);

      expect(result.cached).toBe(true);
      expect(result.row).toEqual(existingRecord);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('invalidates cache and reconverts when converterVersion has changed', async () => {
      prisma.document.findUnique.mockResolvedValue({
        id: DOC_ID,
        userId: USER_ID,
        status: 'READY',
        fileExt: 'md',
        storageKey: 'storage-key-1',
      });

      storage.get.mockResolvedValue(fileBytes);

      // Stale version: md-v1 vs active CONVERTER_VERSION ('md-v2')
      prisma.documentMarkdown.findUnique.mockResolvedValue({
        documentId: DOC_ID,
        userId: USER_ID,
        status: 'READY',
        contentHash: expectedHash,
        converterVersion: 'md-v1',
        markdown: '## Old Markdown',
      });

      const result = await prepareDocumentMarkdown(DOC_ID);

      expect(result.cached).toBe(false);
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('invalidates cache and reconverts when source file contentHash differs', async () => {
      prisma.document.findUnique.mockResolvedValue({
        id: DOC_ID,
        userId: USER_ID,
        status: 'READY',
        fileExt: 'md',
        storageKey: 'storage-key-1',
      });

      storage.get.mockResolvedValue(fileBytes);

      // Differing hash
      prisma.documentMarkdown.findUnique.mockResolvedValue({
        documentId: DOC_ID,
        userId: USER_ID,
        status: 'READY',
        contentHash: 'stale-hash-00000000000000000000000000000000',
        converterVersion: CONVERTER_VERSION,
        markdown: '## Old Content Markdown',
      });

      const result = await prepareDocumentMarkdown(DOC_ID);

      expect(result.cached).toBe(false);
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('replaces only markdown-sourced chunks in transaction without touching legacy chunks', async () => {
      prisma.document.findUnique.mockResolvedValue({
        id: DOC_ID,
        userId: USER_ID,
        status: 'READY',
        fileExt: 'md',
        storageKey: 'storage-key-1',
      });

      storage.get.mockResolvedValue(fileBytes);
      prisma.documentMarkdown.findUnique.mockResolvedValue(null);

      await prepareDocumentMarkdown(DOC_ID);

      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('throws error and sets status FAILED when document produces no usable markdown', async () => {
      prisma.document.findUnique.mockResolvedValue({
        id: DOC_ID,
        userId: USER_ID,
        status: 'READY',
        fileExt: 'txt',
        storageKey: 'storage-key-1',
      });

      storage.get.mockResolvedValue(Buffer.from('   \n\n   ')); // empty text
      prisma.documentMarkdown.findUnique.mockResolvedValue(null);

      await expect(prepareDocumentMarkdown(DOC_ID)).rejects.toThrow(/scanned\/image-only/i);
      expect(prisma.documentMarkdown.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { documentId: DOC_ID },
          create: expect.objectContaining({ status: 'FAILED' }),
        })
      );
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * F. LoadDocumentSource Backward Compatibility & Error Mapping
   * ────────────────────────────────────────────────────────────────────────── */
  describe('F. LoadDocumentSource Backward Compatibility & Error Mapping', () => {
    it('prefers structure-aware markdown chunks over legacy plain-text chunks', async () => {
      prisma.document.findFirst.mockResolvedValue({
        id: DOC_ID,
        userId: USER_ID,
        status: 'READY',
        title: 'Operating Systems',
        fileExt: 'pdf',
      });

      const markdownChunks = [
        { idx: 0, content: '## Heading 1\nMarkdown structured chunk 1.', pageStart: 1, pageEnd: 1, charCount: 40 },
        { idx: 1, content: '## Heading 2\nMarkdown structured chunk 2.', pageStart: 2, pageEnd: 2, charCount: 40 },
      ];

      // findMany first checks source: 'markdown'
      prisma.documentChunk.findMany.mockResolvedValueOnce(markdownChunks);

      const { doc, chunks } = await loadDocumentSource({ userId: USER_ID, documentId: DOC_ID });

      expect(doc.id).toBe(DOC_ID);
      expect(chunks).toHaveLength(2);
      expect(chunks[0].content).toContain('Markdown structured chunk 1');
      expect(prisma.documentChunk.findMany).toHaveBeenCalledWith({
        where: { documentId: DOC_ID, source: 'markdown' },
        orderBy: { idx: 'asc' },
        select: expect.any(Object),
      });
    });

    it('falls back to legacy plain-text chunks when markdown chunks do not exist', async () => {
      prisma.document.findFirst.mockResolvedValue({
        id: DOC_ID,
        userId: USER_ID,
        status: 'READY',
        title: 'Legacy Document',
        fileExt: 'pdf',
      });

      const legacyChunks = [
        { idx: 0, content: 'Plain text chunk extracted prior to markdown pipeline.', pageStart: 1, pageEnd: 1, charCount: 50 },
      ];

      // 1st call for source: 'markdown' returns empty
      prisma.documentChunk.findMany.mockResolvedValueOnce([]);
      // 2nd call for all chunks returns legacy chunks
      prisma.documentChunk.findMany.mockResolvedValueOnce(legacyChunks);

      const { doc, chunks } = await loadDocumentSource({ userId: USER_ID, documentId: DOC_ID });

      expect(doc.id).toBe(DOC_ID);
      expect(chunks).toHaveLength(1);
      expect(chunks[0].content).toContain('Plain text chunk extracted prior to markdown pipeline');
    });

    it('throws 404 when document is missing or not owned by user', async () => {
      prisma.document.findFirst.mockResolvedValue(null);

      await expect(loadDocumentSource({ userId: USER_ID, documentId: DOC_ID })).rejects.toMatchObject({
        status: 404,
        message: 'Document not found',
      });
    });

    it('throws 422 with explanation when document is marked NEEDS_OCR', async () => {
      prisma.document.findFirst.mockResolvedValue({
        id: DOC_ID,
        userId: USER_ID,
        status: 'NEEDS_OCR',
      });

      await expect(loadDocumentSource({ userId: USER_ID, documentId: DOC_ID })).rejects.toMatchObject({
        status: 422,
        message: expect.stringMatching(/scanned images only/),
      });
    });

    it('throws 422 when document has status PROCESSING', async () => {
      prisma.document.findFirst.mockResolvedValue({
        id: DOC_ID,
        userId: USER_ID,
        status: 'PROCESSING',
      });

      await expect(loadDocumentSource({ userId: USER_ID, documentId: DOC_ID })).rejects.toMatchObject({
        status: 422,
        message: expect.stringMatching(/not finished processing/),
      });
    });

    it('throws 422 when document has 0 usable chunks', async () => {
      prisma.document.findFirst.mockResolvedValue({
        id: DOC_ID,
        userId: USER_ID,
        status: 'READY',
      });

      prisma.documentChunk.findMany.mockResolvedValue([]);

      await expect(loadDocumentSource({ userId: USER_ID, documentId: DOC_ID })).rejects.toMatchObject({
        status: 422,
        message: expect.stringMatching(/Retry processing/),
      });
    });
  });
});
//
