import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    document: {
      findFirst: vi.fn(),
    },
    documentChunk: { findMany: vi.fn() },
  },
  waitForDatabase: vi.fn(),
}));

const { loadDocumentSource, assertGrounded, assertGroundedVocabulary } = await import(
  '../src/services/documentSource.js'
);
const { prisma } = await import('../src/lib/prisma.js');

const UID = '11111111-1111-1111-1111-111111111111';
const DID = '22222222-2222-2222-2222-222222222222';

const doc = (overrides = {}) => ({
  id: DID, userId: UID, status: 'READY', title: 'Memory_Management', fileExt: 'pdf',
  ...overrides,
});

const chunk = (idx, content) => ({ idx, content, pageStart: idx + 1, pageEnd: idx + 1, charCount: content.length });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('loadDocumentSource — distinct per-stage errors', () => {
  it('returns usable chunks for a READY document', async () => {
    prisma.document.findFirst.mockResolvedValue(doc());
    prisma.documentChunk.findMany.mockResolvedValue([chunk(0, 'Paging maps pages via a page table.'), chunk(1, 'Segmentation uses variable segments.')]);
    const { doc: d, chunks } = await loadDocumentSource({ userId: UID, documentId: DID });
    expect(d.id).toBe(DID);
    expect(chunks).toHaveLength(2);
  });

  it('404s for missing or not-owned documents', async () => {
    prisma.document.findFirst.mockResolvedValue(null);
    await expect(loadDocumentSource({ userId: UID, documentId: DID })).rejects.toMatchObject({ status: 404 });
  });

  it('reports scanned PDFs (NEEDS_OCR) distinctly', async () => {
    prisma.document.findFirst.mockResolvedValue(doc({ status: 'NEEDS_OCR' }));
    await expect(loadDocumentSource({ userId: UID, documentId: DID })).rejects.toMatchObject({
      status: 422,
      message: expect.stringMatching(/scanned images only/),
    });
  });

  it('reports unprocessed documents distinctly', async () => {
    prisma.document.findFirst.mockResolvedValue(doc({ status: 'PROCESSING' }));
    await expect(loadDocumentSource({ userId: UID, documentId: DID })).rejects.toMatchObject({
      status: 422,
      message: expect.stringMatching(/not finished processing/),
    });
  });

  it('detects stale READY records with no persisted chunks and says how to fix it', async () => {
    prisma.document.findFirst.mockResolvedValue(doc());
    prisma.documentChunk.findMany.mockResolvedValue([]);
    await expect(loadDocumentSource({ userId: UID, documentId: DID })).rejects.toMatchObject({
      status: 422,
      message: expect.stringMatching(/Retry processing/),
    });
  });

  it('ignores whitespace-only chunk rows when counting usable text', async () => {
    prisma.document.findFirst.mockResolvedValue(doc());
    prisma.documentChunk.findMany.mockResolvedValue([chunk(0, '   \n  ')]);
    await expect(loadDocumentSource({ userId: UID, documentId: DID })).rejects.toMatchObject({ status: 422 });
  });
});

describe('assertGrounded — ungrounded model answers', () => {
  const garbage = [
    'No source content was provided in the document.',
    'The input is empty, so there is nothing to summarize.',
    '## Overview\n\nNo partial summaries or source material were provided.',
    'The supplied document contains no substantive material to summarize. It consists only of the labels "Partial summary:"',
  ];
  it.each(garbage)('rejects: %s', (text) => {
    expect(() => assertGrounded(text)).toThrow(/ungrounded|no content was provided/i);
  });

  it('accepts real grounded summaries', () => {
    expect(() =>
      assertGrounded('## Key Points\n- **Paging** divides memory into fixed-size pages mapped by a page table.\n- A page fault triggers demand paging.')
    ).not.toThrow();
  });
});

describe('assertGroundedVocabulary — final output must use source terms', () => {
  const source = [
    'Paging divides logical memory into fixed-size pages; a page fault occurs when a page is absent. The page table translates addresses.',
    'Segmentation supports variable-size segments; virtual memory and demand paging let processes exceed physical memory.',
  ];

  it('accepts output that mentions distinctive source terms', () => {
    expect(() =>
      assertGroundedVocabulary('Summary: paging uses a page table; segmentation uses segments; page faults drive demand paging in virtual memory.', source)
    ).not.toThrow();
  });

  it('rejects fluent output that shares no vocabulary with the source', () => {
    expect(() =>
      assertGroundedVocabulary('This overview explains broad conceptual foundations in a structured manner across several thematic areas.', source)
    ).toThrow(/not appear to be grounded/i);
  });

  it('passes silently when the source has no distinctive terms', () => {
    expect(() => assertGroundedVocabulary('anything', ['short txt'])).not.toThrow();
  });
});
//
