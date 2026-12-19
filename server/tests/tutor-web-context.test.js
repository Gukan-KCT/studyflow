import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// No AI provider, database or real network: everything outside the tutor's
// own logic is mocked, and web lookups go through an injected fetch.
vi.mock('../src/lib/prisma.js', () => ({ prisma: {} }));
vi.mock('../src/services/ai/config.js', () => ({ resolveAiConfig: vi.fn(async () => ({})), resolveReasoningEffort: vi.fn(() => undefined), effectiveOutputTokenCeiling: vi.fn(() => 8192) }));
vi.mock('../src/services/ai/provider.js', () => ({ chatCompletion: vi.fn() }));
vi.mock('../src/services/retrieval.js', () => ({ retrieveChunks: vi.fn() }));
vi.mock('../src/services/usage.js', () => ({ newOperationId: () => 'op' }));
vi.mock('../src/services/documentSource.js', () => ({ loadDocumentSource: vi.fn(), assertGrounded: vi.fn() }));

const { tutorAnswer, citedRefs } = await import('../src/services/ai/tutor.js');
const { questionKeywords, needsWebContext, fetchWebContext } = await import('../src/services/ai/webContext.js');
const { chatCompletion } = await import('../src/services/ai/provider.js');
const { retrieveChunks } = await import('../src/services/retrieval.js');
const { loadDocumentSource } = await import('../src/services/documentSource.js');

const wiki = (pages) =>
  vi.fn(async () => ({ ok: true, json: async () => ({ query: { pages } }) }));
const RAG_PAGE = {
  index: 1,
  title: 'Retrieval-augmented generation',
  fullurl: 'https://en.wikipedia.org/wiki/Retrieval-augmented_generation',
  extract: 'Retrieval-augmented generation (RAG) is a technique that lets language models retrieve documents before generating a response.',
};

beforeEach(() => {
  chatCompletion.mockReset();
  loadDocumentSource.mockResolvedValue({ doc: { title: 'Agents', fileExt: 'pptx' } });
  delete process.env.TUTOR_WEB_LOOKUP;
});
afterEach(() => {
  delete process.env.TUTOR_WEB_LOOKUP;
});

const slide = (n, body, score = 0.4) => ({
  chunkId: `c${n}`,
  content: `## Slide ${n}: Topic ${n}\n\n<!-- page:${n} -->\n\n${body}\n\n<!-- page:${n + 1} -->`,
  pageStart: n,
  pageEnd: n + 1,
  score,
  snippet: body,
});

describe('deciding when to look outside the document', () => {
  it('stays inside the document when it covers the question', () => {
    const keywords = questionKeywords('How does the agent memory work?');
    expect(needsWebContext({ keywords, chunks: [slide(4, 'The agent memory stores past steps.')] })).toBe(false);
  });

  it('looks outside when nothing in the document matched', () => {
    const keywords = questionKeywords('What is retrieval augmented generation?');
    expect(needsWebContext({ keywords, chunks: [slide(1, 'Welcome to the course.', 0)] })).toBe(true);
  });

  it('only keeps real articles that relate to the question', async () => {
    const fetchImpl = wiki([
      RAG_PAGE,
      { index: 2, title: 'Unrelated', fullurl: 'https://en.wikipedia.org/wiki/Unrelated', extract: 'A page about gardening and nothing else at all, really.' },
      { index: 3, title: 'Spoofed', fullurl: 'https://evil.example/wiki/x', extract: 'Retrieval augmented generation copied onto a different site.' },
    ]);
    const pages = await fetchWebContext(['retrieval', 'augmented', 'generation'], { fetchImpl });
    expect(pages.map((p) => p.url)).toEqual([RAG_PAGE.fullurl]);
  });

  it('yields nothing when the lookup fails', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('offline'); });
    expect(await fetchWebContext(['retrieval'], { fetchImpl })).toEqual([]);
  });
});

describe('tutor answers with outside context', () => {
  it('adds a web citation only when the document does not cover the question and the model uses it', async () => {
    retrieveChunks.mockResolvedValue([slide(1, 'Welcome to the course.', 0)]);
    const fetchImpl = wiki([RAG_PAGE]);
    chatCompletion.mockResolvedValue({ text: 'The course opens with an overview [S1].\n\n## Beyond your document\n\nRAG retrieves documents first [W1].' });

    const { citations } = await tutorAnswer({ userId: 'u', documentId: 'd', question: 'What is retrieval augmented generation?', fetchImpl });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0][0])).not.toContain('Welcome'); // no document text leaves the server
    expect(citations).toEqual([
      expect.objectContaining({ ref: 'S1', kind: 'document', page: 1, pageEnd: 1, title: 'Topic 1' }),
      expect.objectContaining({ ref: 'W1', kind: 'web', title: RAG_PAGE.title, url: RAG_PAGE.fullurl }),
    ]);
    const prompt = chatCompletion.mock.calls[0][0];
    expect(prompt.system).toContain('primary source of truth');
    expect(prompt.messages.at(-1).content).toContain('[W1] Retrieval-augmented generation (Wikipedia)');
  });

  it('does not search the web when the document answers the question', async () => {
    retrieveChunks.mockResolvedValue([slide(4, 'The agent memory stores past steps.')]);
    const fetchImpl = wiki([RAG_PAGE]);
    chatCompletion.mockResolvedValue({ text: 'Memory stores past steps [S1].' });

    const { citations } = await tutorAnswer({ userId: 'u', documentId: 'd', question: 'How does the agent memory work?', fetchImpl });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(citations.map((c) => c.ref)).toEqual(['S1']);
    expect(chatCompletion.mock.calls[0][0].messages.at(-1).content).not.toContain('External reference');
  });

  it('never cites a web source the model did not use, nor one it made up', async () => {
    retrieveChunks.mockResolvedValue([slide(1, 'Welcome to the course.', 0)]);
    chatCompletion.mockResolvedValue({ text: 'The document only has a welcome slide [S1]. See also [W2].' });

    const { citations } = await tutorAnswer({ userId: 'u', documentId: 'd', question: 'What is retrieval augmented generation?', fetchImpl: wiki([RAG_PAGE]) });

    expect(citations.map((c) => c.ref)).toEqual(['S1']);
  });

  it('can be switched off', async () => {
    process.env.TUTOR_WEB_LOOKUP = 'off';
    retrieveChunks.mockResolvedValue([slide(1, 'Welcome to the course.', 0)]);
    const fetchImpl = wiki([RAG_PAGE]);
    chatCompletion.mockResolvedValue({ text: 'The document does not cover this.' });

    const { citations } = await tutorAnswer({ userId: 'u', documentId: 'd', question: 'What is retrieval augmented generation?', fetchImpl });

    expect(fetchImpl).not.toHaveBeenCalled();
    // nothing cited and nothing matched: no source is attached to a non-answer
    expect(citations).toEqual([]);
  });

  it('orders citations by where the answer first uses them', () => {
    expect(citedRefs('B [S3]. A [S1, W1]. C [S3][S2].')).toEqual(['S3', 'S1', 'W1', 'S2']);
  });
});
