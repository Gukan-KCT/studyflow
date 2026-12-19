import { describe, it, expect, vi, beforeEach } from 'vitest';

// No AI provider or database is touched: the provider, config, retrieval and
// document lookup are mocked so only the citation mapping is exercised.
vi.mock('../src/lib/prisma.js', () => ({ prisma: {} }));
vi.mock('../src/services/ai/config.js', () => ({ resolveAiConfig: vi.fn(async () => ({})), resolveReasoningEffort: vi.fn(() => undefined), effectiveOutputTokenCeiling: vi.fn(() => 8192) }));
vi.mock('../src/services/ai/provider.js', () => ({ chatCompletion: vi.fn() }));
vi.mock('../src/services/retrieval.js', () => ({ retrieveChunks: vi.fn() }));
vi.mock('../src/services/usage.js', () => ({ newOperationId: () => 'op' }));
vi.mock('../src/services/documentSource.js', () => ({
  loadDocumentSource: vi.fn(),
  assertGrounded: vi.fn(),
}));

const { tutorAnswer } = await import('../src/services/ai/tutor.js');
const { chatCompletion } = await import('../src/services/ai/provider.js');
const { retrieveChunks } = await import('../src/services/retrieval.js');
const { loadDocumentSource } = await import('../src/services/documentSource.js');

// Stored the way the Markdown chunker stores PPTX slides: each chunk ends with
// the next slide's page marker, so pageEnd is one past the slide it holds.
const slideChunk = (n) => ({
  chunkId: `c${n}`,
  content: `## Slide ${n}: Topic ${n}\n\n<!-- page:${n} -->\n\nBody of slide ${n}\n\n<!-- page:${n + 1} -->`,
  pageStart: n,
  pageEnd: n + 1,
  snippet: `Body of slide ${n}`,
});

beforeEach(() => {
  chatCompletion.mockReset();
  chatCompletion.mockResolvedValue({ text: 'Answer [S1] and [S2].' });
});

describe('tutor citations for presentations', () => {
  it('cites the exact slide each source came from', async () => {
    loadDocumentSource.mockResolvedValue({ doc: { title: 'Deck', fileExt: 'pptx' } });
    retrieveChunks.mockResolvedValue([slideChunk(9), slideChunk(12)]);

    const { citations } = await tutorAnswer({ userId: 'u', documentId: 'd', question: 'q' });

    expect(citations.map(({ ref, page, pageEnd }) => ({ ref, page, pageEnd }))).toEqual([
      { ref: 'S1', page: 9, pageEnd: 9 },
      { ref: 'S2', page: 12, pageEnd: 12 },
    ]);
    expect(chatCompletion.mock.calls[0][0].maxTokens).toBe(8192);
    const prompt = chatCompletion.mock.calls[0][0].messages.at(-1).content;
    expect(prompt).toContain('[S1] [slide 9]');
    expect(prompt).not.toContain('slides 9-10');
  });

  it('keeps the stored page range for documents that are not presentations', async () => {
    loadDocumentSource.mockResolvedValue({ doc: { title: 'Notes', fileExt: 'pdf' } });
    retrieveChunks.mockResolvedValue([
      { chunkId: 'p1', content: 'Text', pageStart: 3, pageEnd: 4, snippet: 'Text' },
      { chunkId: 'p2', content: 'More', pageStart: 7, pageEnd: 7, snippet: 'More' },
    ]);

    const { citations } = await tutorAnswer({ userId: 'u', documentId: 'd', question: 'q' });

    expect(citations.map(({ page, pageEnd }) => [page, pageEnd])).toEqual([[3, 4], [7, 7]]);
  });

  it('keeps the stored range when a presentation chunk has no slide heading', async () => {
    loadDocumentSource.mockResolvedValue({ doc: { title: 'Deck', fileExt: 'pptx' } });
    retrieveChunks.mockResolvedValue([{ chunkId: 'x', content: 'No heading', pageStart: 5, pageEnd: 5, snippet: '' }]);
    chatCompletion.mockResolvedValue({ text: 'Answer [S1].' });

    const { citations } = await tutorAnswer({ userId: 'u', documentId: 'd', question: 'q' });

    expect(citations[0]).toMatchObject({ page: 5, pageEnd: 5 });
  });
});
