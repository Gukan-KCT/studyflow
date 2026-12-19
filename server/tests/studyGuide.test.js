import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

// Mock prisma with an in-memory guide store good enough for the flow
const store = {
  guide: null,
  sections: new Map(), // key -> section row
  questions: [],
  job: { id: 'job-1', status: 'RUNNING' },
};

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    documentMarkdown: { findUnique: vi.fn() },
    documentChunk: { findMany: vi.fn() },
    document: { findUnique: vi.fn() },
    studyGuide: {
      findUnique: vi.fn(),
      update: vi.fn(async ({ where, data }) => Object.assign(store.guide ?? {}, data)),
    },
    studyGuideSection: {
      findUnique: vi.fn(async ({ where: { guideId_key } }) => store.sections.get(guideId_key.key) ?? null),
      upsert: vi.fn(async ({ where: { guideId_key }, create }) => {
        const row = { ...(store.sections.get(guideId_key.key) ?? {}), key: guideId_key.key, ...create };
        store.sections.set(guideId_key.key, row);
        return row;
      }),
      update: vi.fn(async ({ where: { guideId_key }, data }) => {
        const row = { ...(store.sections.get(guideId_key.key) ?? {}), key: guideId_key.key, ...data };
        store.sections.set(guideId_key.key, row);
        return row;
      }),
      deleteMany: vi.fn(async () => store.sections.clear()),
    },
    studyGuideQuestion: {
      deleteMany: vi.fn(async () => {
        store.questions = [];
      }),
      createMany: vi.fn(async ({ data }) => {
        store.questions = data.map((q, i) => ({ id: `q${i}`, ...q }));
        return { count: data.length };
      }),
    },
    generationJob: { findFirst: vi.fn(async () => store.job) },
    $transaction: vi.fn(async (fns) => Promise.all(fns)),
  },
  waitForDatabase: vi.fn(),
}));

// Mock the AI: first call (overview) returns ungrounded garbage once, then
// grounded markdown; other calls return grounded content / questions.
const chatMock = vi.fn();
vi.mock('../src/services/ai/provider.js', () => ({
  chatCompletion: (...args) => chatMock(...args),
  scrubProviderSecrets: (s) => s,
}));

const { runStudyGuideGeneration, hasFormulaOrCode, STUDY_GUIDE_SYSTEM } = await import('../src/services/studyGuide.js');
const { prisma } = await import('../src/lib/prisma.js');

const GUIDE = {
  id: 'guide-1',
  documentId: 'doc-1',
  userId: 'user-1',
  sourceHash: 'hash-1',
  converterVersion: 'md-v1',
  promptVersion: 'sg-v1',
  provider: 'openai-compatible',
  model: 'test-model',
  status: 'PENDING',
};

const CHUNKS = [
  { idx: 0, heading: 'Paging', content: 'Paging divides memory into fixed-size pages mapped by a page table. Page faults trigger demand paging.', pageStart: 1, pageEnd: 2, charCount: 100 },
  { idx: 1, heading: 'Segmentation', content: 'Segmentation uses variable-size logical segments. Virtual memory lets processes exceed physical RAM.', pageStart: 3, pageEnd: 4, charCount: 100 },
];

function resetStore() {
  store.guide = { ...GUIDE };
  store.sections = new Map();
  store.questions = [];
  store.job = { id: 'job-1', status: 'RUNNING' };
  vi.clearAllMocks();
  prisma.documentMarkdown.findUnique.mockResolvedValue({
    status: 'READY', contentHash: 'hash-1', converterVersion: 'md-v1',
  });
  prisma.documentChunk.findMany.mockResolvedValue(CHUNKS);
  prisma.document.findUnique.mockResolvedValue({ fileExt: 'pdf' });
  prisma.studyGuide.findUnique.mockImplementation(async () => ({ ...store.guide }));
}

function groundedReply(sectionKey) {
  return `## ${sectionKey}\n\n- **Paging** uses a page table; a page fault triggers demand paging.\n- **Segmentation** uses variable segments with virtual memory.`;
}

beforeEach(() => {
  resetStore();
});

describe('runStudyGuideGeneration', () => {
  it('generates all sections and questions, persisting each as COMPLETED', async () => {
    chatMock.mockImplementation(async ({ messages }) => {
      const content = messages[0].content;
      if (content.includes('retrieval-practice questions')) {
        return {
          text: JSON.stringify({
            questions: [
              { question: 'How does paging map memory via a page table?', answer: 'Pages map through the page table; faults trigger demand paging.' },
              { question: 'What does segmentation use?', answer: 'Variable-size logical segments.' },
            ],
          }),
        };
      }
      return { text: groundedReply('section') };
    });

    const progress = [];
    const result = await runStudyGuideGeneration({
      guide: { ...GUIDE },
      cfg: { provider: 'openai-compatible', model: 'test-model', apiKey: 'k' },
      onProgress: (p) => progress.push(p),
      signal: undefined,
    });

    expect(result.status).toBe('COMPLETED');
    const required = ['overview', 'core-concepts', 'definitions', 'compare', 'exam-focus', 'quick-revision', 'test-yourself'];
    for (const key of required) {
      const row = store.sections.get(key);
      expect(row?.status).toBe('COMPLETED');
    }
    // no formulas, code or queries in this source → no Formulas & Syntax call at all
    expect(store.sections.has('formulas')).toBe(false);
    // optional sections can be N/A but must still be COMPLETED rows
    expect(store.questions.length).toBe(2);
    expect(progress.some((p) => p.stage === 'Complete')).toBe(true);
  });

  it('skips COMPLETED sections on resume (no provider call for them)', async () => {
    // Pre-complete overview and core-concepts
    store.sections.set('overview', { key: 'overview', status: 'COMPLETED', content: groundedReply('overview') });
    store.sections.set('core-concepts', { key: 'core-concepts', status: 'COMPLETED', content: groundedReply('core-concepts') });
    chatMock.mockImplementation(async ({ messages }) => {
      if (messages[0].content.includes('retrieval-practice questions')) {
        return { text: JSON.stringify({ questions: [{ question: 'Paging vs segmentation via page table?', answer: 'Paging uses fixed pages; segmentation uses variable segments.' }] }) };
      }
      return { text: groundedReply('section') };
    });

    await runStudyGuideGeneration({
      guide: { ...GUIDE },
      cfg: { provider: 'openai-compatible', model: 'test-model', apiKey: 'k' },
      onProgress: () => {},
    });

    // overview/core-concepts content unchanged (not regenerated)
    expect(store.sections.get('overview').content).toBe(groundedReply('overview'));
    expect(store.sections.get('core-concepts').content).toBe(groundedReply('core-concepts'));
    // remaining sections were written
    expect(store.sections.get('compare')?.status).toBe('COMPLETED');
    expect(store.sections.get('exam-focus')?.status).toBe('COMPLETED');
    expect(store.questions.length).toBe(1);
  });

  it('records NOT_APPLICABLE sections as COMPLETED with null content', async () => {
    chatMock.mockImplementation(async ({ messages }) => {
      if (messages[0].content.includes('retrieval-practice questions')) {
        return { text: JSON.stringify({ questions: [{ question: 'What is a page fault in demand paging?', answer: 'It triggers loading a page on demand.' }] }) };
      }
      if (messages[0].content.includes('<!-- SECTION:definitions -->') && messages[0].content.includes('<!-- SECTION:compare -->')) {
        return {
          text: `<!-- SECTION:definitions -->\nNOT_APPLICABLE\n<!-- SECTION:compare -->\nNOT_APPLICABLE\n<!-- SECTION:exam-focus -->\n${groundedReply('exam-focus')}`,
        };
      }
      if (messages[0].content.includes('<!-- SECTION:overview -->') && messages[0].content.includes('<!-- SECTION:quick-revision -->')) {
        return {
          text: `<!-- SECTION:overview -->\n${groundedReply('overview')}\n<!-- SECTION:quick-revision -->\n${groundedReply('quick-revision')}`,
        };
      }
      if (messages[0].content.includes('Write "Comparisons"') || messages[0].content.includes('Write "Key Definitions"')) {
        return { text: 'NOT_APPLICABLE' };
      }
      return { text: groundedReply('section') };
    });

    await runStudyGuideGeneration({
      guide: { ...GUIDE },
      cfg: { provider: 'openai-compatible', model: 'test-model', apiKey: 'k' },
      onProgress: () => {},
    });

    // optional sections answer NOT_APPLICABLE and are stored as COMPLETED with no content
    expect(store.sections.get('compare')?.status).toBe('COMPLETED');
    expect(store.sections.get('compare')?.content).toBeNull();
    expect(store.sections.get('definitions')?.status).toBe('COMPLETED');
    expect(store.sections.get('definitions')?.content).toBeNull();
  });

  it('rejects ungrounded section content and marks the section FAILED', async () => {
    chatMock.mockImplementation(async ({ messages }) => {
      if (messages[0].content.includes('retrieval-practice questions')) {
        return { text: JSON.stringify({ questions: [{ question: 'q from paging content about page table faults', answer: 'a paging segmentation virtual memory demand' }] }) };
      }
      // First section call returns ungrounded fluff every time (retries exhausted)
      return { text: '## Topic Overview\n\nThis document covers broad conceptual foundations across several thematic areas in a structured fashion.' };
    });

    await expect(
      runStudyGuideGeneration({
        guide: { ...GUIDE },
        cfg: { provider: 'openai-compatible', model: 'test-model', apiKey: 'k' },
        onProgress: () => {},
      })
    ).rejects.toThrow();

    expect(store.sections.get('overview')?.status).toBe('FAILED');
    expect(store.guide.status).toBe('FAILED'); // terminal state, completed sections kept
  });

  it('invalidates the guide when the source hash changed', async () => {
    prisma.documentMarkdown.findUnique.mockResolvedValue({
      status: 'READY', contentHash: 'hash-CHANGED', converterVersion: 'md-v1',
    });
    const updateSpy = prisma.studyGuide.update;

    await expect(
      runStudyGuideGeneration({
        guide: { ...GUIDE },
        cfg: { provider: 'openai-compatible', model: 'test-model', apiKey: 'k' },
        onProgress: () => {},
      })
    ).rejects.toThrow(/Source document changed/);

    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'guide-1' }, data: expect.objectContaining({ status: 'FAILED' }) })
    );
  });

  it('aborts when the job is no longer RUNNING (fencing)', async () => {
    store.job = null; // no RUNNING job → fence trips on first section
    await expect(
      runStudyGuideGeneration({
        guide: { ...GUIDE },
        cfg: { provider: 'openai-compatible', model: 'test-model', apiKey: 'k' },
        onProgress: () => {},
      })
    ).rejects.toThrow(/cancelled/i);
    expect(chatMock).not.toHaveBeenCalled();
  });

  it('aborts immediately on an already-aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runStudyGuideGeneration({
        guide: { ...GUIDE },
        cfg: { provider: 'openai-compatible', model: 'test-model', apiKey: 'k' },
        onProgress: () => {},
        signal: controller.signal,
      })
    ).rejects.toThrow(/cancelled/i);
    expect(chatMock).not.toHaveBeenCalled();
  });

  it('filters malformed questions and requires valid ones', async () => {
    chatMock.mockImplementation(async ({ messages }) => {
      if (messages[0].content.includes('retrieval-practice questions')) {
        return {
          text: JSON.stringify({
            questions: [
              { question: 'ok question about paging and the page table?', answer: 'paging answer with segmentation' },
              { question: 'x', answer: 'y' }, // too short → filtered
              { wrong: 'shape' }, // malformed → filtered
            ],
          }),
        };
      }
      return { text: groundedReply('section') };
    });

    await runStudyGuideGeneration({
      guide: { ...GUIDE },
      cfg: { provider: 'openai-compatible', model: 'test-model', apiKey: 'k' },
      onProgress: () => {},
    });
    expect(store.questions.length).toBe(1);
  });

  it('plans Formulas & Syntax only for sources with code, and labels presentation excerpts by slide', async () => {
    prisma.document.findUnique.mockResolvedValue({ fileExt: 'pptx' });
    prisma.documentChunk.findMany.mockResolvedValue([
      ...CHUNKS,
      { idx: 2, heading: 'Page replacement', content: 'Page replacement in code:\n```python\ndef evict(page_table):\n    return page_table.pop(0)\n```', pageStart: 5, pageEnd: 5, charCount: 90 },
    ]);
    const calls = [];
    chatMock.mockImplementation(async ({ system, messages }) => {
      calls.push({ system, content: messages[0].content });
      if (messages[0].content.includes('retrieval-practice questions')) {
        return {
          text: JSON.stringify({
            questions: [
              { question: 'How does paging use the page table?', answer: 'Pages map through the page table; faults trigger demand paging.' },
              { question: 'What does segmentation use?', answer: 'Variable-size logical segments.' },
              { question: 'What does evict do in page replacement?', answer: 'Removes the oldest page from the page_table.' },
            ],
          }),
        };
      }
      if (messages[0].content.includes('<!-- SECTION:overview -->') && messages[0].content.includes('<!-- SECTION:quick-revision -->')) {
        return { text: `<!-- SECTION:overview -->\n${groundedReply('overview')}\n<!-- SECTION:quick-revision -->\n${groundedReply('quick-revision')}` };
      }
      if (messages[0].content.includes('<!-- SECTION:formulas -->')) {
        return {
          text:
            `<!-- SECTION:definitions -->\n${groundedReply('definitions')}\n` +
            `<!-- SECTION:formulas -->\n\`\`\`python\ndef evict(page_table):\n    return page_table.pop(0)\n\`\`\`\n\n**Page replacement**: \`evict\` removes the oldest page from the page_table.\n` +
            `<!-- SECTION:compare -->\n${groundedReply('compare')}\n` +
            `<!-- SECTION:exam-focus -->\n${groundedReply('exam-focus')}`,
        };
      }
      return { text: groundedReply('section') };
    });

    await runStudyGuideGeneration({
      guide: { ...GUIDE },
      cfg: { provider: 'openai-compatible', model: 'test-model', apiKey: 'k' },
      onProgress: () => {},
    });

    expect(store.sections.get('formulas')?.status).toBe('COMPLETED');
    const formulaCall = calls.find((c) => c.content.includes('Write "Formulas & Syntax"'));
    expect(formulaCall.content).toContain('def evict(page_table)');
    expect(formulaCall.content).toContain('[slide 5]');
    // 8 sections bundled into 3 written calls + 1 questions call
    const sectionCalls = calls.filter((c) => !c.content.includes('retrieval-practice questions'));
    expect(sectionCalls.length).toBe(3);
    for (const c of sectionCalls) expect(c.system).toContain(STUDY_GUIDE_SYSTEM);
  });
});

describe('study guide prompt rules', () => {
  it('requires source fidelity and labels any added example as not from the document', () => {
    expect(STUDY_GUIDE_SYSTEM).toMatch(/Never invent facts/);
    expect(STUDY_GUIDE_SYSTEM).toContain('Illustrative example (not from the document)');
    expect(STUDY_GUIDE_SYSTEM).toMatch(/Never force code or formulas into subjects that do not use them/);
  });

  it('detects formulas, code and queries but not plain prose', () => {
    expect(hasFormulaOrCode({ content: 'SELECT name FROM students WHERE id = 4;' })).toBe(true);
    expect(hasFormulaOrCode({ content: 'Newton\'s second law: F = ma relates force and acceleration.' })).toBe(true);
    expect(hasFormulaOrCode({ content: '```js\nconsole.log(1)\n```' })).toBe(true);
    expect(hasFormulaOrCode({ content: 'The French Revolution began in 1789 and reshaped European politics.' })).toBe(false);
  });
});
//
