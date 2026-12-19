import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

const { store, prismaMock } = vi.hoisted(() => {
  const store = {
    guide: null,
    sections: new Map(),
    questions: [],
    jobs: [],
    chunks: [],
    fileExt: 'pdf',
  };
  const prismaMock = {
    documentMarkdown: {
      findUnique: vi.fn(async () => ({ status: 'READY', contentHash: 'h1', converterVersion: 'md-v4' })),
    },
    documentChunk: { findMany: vi.fn(async () => store.chunks) },
    document: { findUnique: vi.fn(async () => ({ fileExt: store.fileExt })) },
    studyGuide: {
      findUnique: vi.fn(async () => ({
        ...store.guide,
        sections: [...store.sections.values()],
        questions: [...store.questions],
      })),
      update: vi.fn(async ({ data }) => Object.assign(store.guide, data)),
      updateMany: vi.fn(async ({ where, data }) => {
        if (where.status?.in && !where.status.in.includes(store.guide.status)) return { count: 0 };
        Object.assign(store.guide, data);
        return { count: 1 };
      }),
    },
    studyGuideSection: {
      findUnique: vi.fn(async ({ where: { guideId_key } }) => store.sections.get(guideId_key.key) ?? null),
      upsert: vi.fn(async ({ where: { guideId_key }, create, update }) => {
        const cur = store.sections.get(guideId_key.key);
        const row = cur ? { ...cur, ...update } : { key: guideId_key.key, ...create };
        store.sections.set(guideId_key.key, row);
        return row;
      }),
      update: vi.fn(async ({ where: { guideId_key }, data }) => {
        const cur = store.sections.get(guideId_key.key) ?? { key: guideId_key.key };
        const row = { ...cur, ...data };
        store.sections.set(guideId_key.key, row);
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        const cur = store.sections.get(where.key);
        if (cur && (!where.status?.in || where.status.in.includes(cur.status))) {
          store.sections.set(where.key, { ...cur, ...data });
          count = 1;
        }
        return { count };
      }),
    },
    studyGuideQuestion: {
      deleteMany: vi.fn(async () => { store.questions = []; }),
      createMany: vi.fn(async ({ data }) => { store.questions = data; return { count: data.length }; }),
    },
    generationJob: {
      findFirst: vi.fn(async ({ where }) =>
        store.jobs.find((j) => {
          if (where.id && j.id !== where.id) return false;
          if (where.documentId && j.documentId !== where.documentId) return false;
          if (where.type && j.type !== where.type) return false;
          if (where.status && j.status !== where.status) return false;
          return true;
        }) ?? null
      ),
      findUnique: vi.fn(async ({ where }) => store.jobs.find((j) => j.id === where.id) ?? null),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (const j of store.jobs) {
          if (where.id && j.id !== where.id) continue;
          if (where.userId && j.userId !== where.userId) continue;
          if (where.status?.in && !where.status.in.includes(j.status)) continue;
          if (typeof where.status === 'string' && j.status !== where.status) continue;
          Object.assign(j, data);
          count += 1;
        }
        return { count };
      }),
    },
    $transaction: vi.fn(async (fns) => Promise.all(fns)),
  };
  return { store, prismaMock };
});

vi.mock('../src/lib/prisma.js', () => ({ prisma: prismaMock, waitForDatabase: vi.fn() }));
const chatMock = vi.fn();
vi.mock('../src/services/ai/provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chatCompletion: (...a) => chatMock(...a),
}));

const {
  PROMPT_VERSION,
  STUDY_GUIDE_SYSTEM,
  systemPromptFor,
  SECTION_PROMPTS,
  QUESTIONS_INSTRUCTION,
  formatExcerptsForPrompt,
  parseBundledSections,
  buildExecutionPlan,
  buildDocumentContentMap,
  runStudyGuideGeneration,
} = await import('../src/services/studyGuide.js');
const { effectiveBundleMaxTokens } = await import('../src/services/ai/config.js');
const { cancelJob } = await import('../src/services/jobQueue.js');

const GROUNDED_SECTION = (label) =>
  `Paging maps virtual memory through a page table and page faults trigger demand paging (${label}). Segmentation uses variable logical segments.`;

const SMALL_CHUNKS = [
  { idx: 0, heading: 'Paging', content: '<!-- page:1 -->\n<!-- image: fig1.png (width: 400pt, height: 300pt) -->\nPaging divides memory into fixed-size pages mapped by a page table. Page faults trigger demand paging.', pageStart: 1, pageEnd: 2, charCount: 180 },
  { idx: 1, heading: 'Segmentation', content: '<!-- page:3 -->\nSegmentation uses variable-size logical segments. Virtual memory lets processes exceed physical RAM.', pageStart: 3, pageEnd: 4, charCount: 130 },
];

beforeEach(() => {
  store.guide = { id: 'g1', documentId: 'd1', userId: 'u1', sourceHash: 'h1', converterVersion: 'md-v4', promptVersion: PROMPT_VERSION, provider: 'openai', model: 'gpt-4o-mini', status: 'PENDING' };
  store.sections = new Map();
  store.questions = [];
  store.jobs = [{ id: 'j1', userId: 'u1', documentId: 'd1', type: 'STUDY_GUIDE', status: 'RUNNING' }];
  store.chunks = [...SMALL_CHUNKS];
  store.fileExt = 'pdf';
  chatMock.mockReset();
});

describe('Study Guide P1A — Prompt compression, prefix ordering & context cleanup', () => {
  it('compresses system prompts, appends technical rules only for technical docs, and keeps educational invariants', () => {
    expect(PROMPT_VERSION).toBe('sg-v3');
    const theorySys = systemPromptFor({ hasTechnical: false });
    const techSys = systemPromptFor({ hasTechnical: true });
    expect(theorySys.length).toBeLessThan(950); // down from 1,579 chars
    expect(techSys.length).toBeGreaterThan(theorySys.length);
    expect(techSys).toContain('fenced blocks');
    expect(STUDY_GUIDE_SYSTEM).toMatch(/Never invent facts/);
    expect(STUDY_GUIDE_SYSTEM).toContain('Illustrative example (not from the document)');
    expect(STUDY_GUIDE_SYSTEM).toMatch(/Never force code or formulas into subjects that do not use them/);
    expect(QUESTIONS_INSTRUCTION.length).toBeLessThan(400); // down from 574 chars
    expect(SECTION_PROMPTS['overview']).toContain('120-250 words');
    expect(SECTION_PROMPTS['core-concepts']).toContain('450-1100 words');
  });

  it('strips redundant page/image HTML comments and deduplicates identical excerpts at prompt time', () => {
    const out = formatExcerptsForPrompt([
      ...SMALL_CHUNKS,
      { idx: 2, heading: 'Dup', content: '<!-- page:5 -->\nSegmentation uses variable-size logical segments. Virtual memory lets processes exceed physical RAM.', pageStart: 5, pageEnd: 5, charCount: 110 },
    ], 'page');
    expect(out).not.toContain('<!-- page:');
    expect(out).not.toContain('<!-- image:');
    expect(out).not.toContain('width: 400pt');
    expect(out).toContain('[page 1-2]');
    expect(out.match(/Segmentation uses variable-size/g)).toHaveLength(1);
    // Stored chunks stay untouched
    expect(SMALL_CHUNKS[0].content).toContain('<!-- page:1 -->');
  });
});

describe('Study Guide P1A — Section bundling, prefix ordering, progressive persistence & fallback', () => {
  it('bundles compatible small-doc sections into 4 total calls (no formulas) and shares identical prefixes', async () => {
    const calls = [];
    chatMock.mockImplementation(async (opts) => {
      const prompt = opts.messages[0].content;
      calls.push({ system: opts.system, prompt, maxTokens: opts.maxTokens });
      if (prompt.includes('retrieval-practice questions')) {
        return {
          text: JSON.stringify({
            questions: [
              { question: 'How does paging use a page table?', answer: 'Paging maps pages via the page table; faults trigger demand paging.' },
              { question: 'How does segmentation organize memory?', answer: 'Segmentation uses variable-size logical segments.' },
              { question: 'What does virtual memory enable?', answer: 'Virtual memory lets processes exceed physical RAM.' },
            ],
          }),
        };
      }
      if (prompt.includes('<!-- SECTION:overview -->') && prompt.includes('<!-- SECTION:quick-revision -->')) {
        return { text: `<!-- SECTION:overview -->\n${GROUNDED_SECTION('overview')}\n<!-- SECTION:quick-revision -->\n${GROUNDED_SECTION('quick')}` };
      }
      if (prompt.includes('<!-- SECTION:definitions -->')) {
        return { text: `<!-- SECTION:definitions -->\n${GROUNDED_SECTION('defs')}\n<!-- SECTION:compare -->\nNOT_APPLICABLE\n<!-- SECTION:exam-focus -->\n${GROUNDED_SECTION('exam')}` };
      }
      return { text: GROUNDED_SECTION('core') };
    });

    const result = await runStudyGuideGeneration({
      guide: store.guide,
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      jobId: 'j1',
    });

    expect(result.status).toBe('COMPLETED');
    // 7 sections -> 4 API calls! (overview+quick-revision, core-concepts, defs+compare+exam, test-yourself)
    expect(calls).toHaveLength(4);
    expect(result.timing.providerRequestsCount).toBe(4);
    expect(store.sections.get('compare')?.content).toBeNull(); // optional NOT_APPLICABLE preserved
    expect(store.sections.get('overview')?.status).toBe('COMPLETED');
    expect(store.sections.get('quick-revision')?.status).toBe('COMPLETED');
    expect(store.sections.get('definitions')?.status).toBe('COMPLETED');
    expect(store.sections.get('exam-focus')?.status).toBe('COMPLETED');

    // Verify prefix ordering: <document> precedes Task: on every call
    for (const c of calls) {
      expect(c.prompt.indexOf('<document>')).toBeLessThan(c.prompt.indexOf('Task:'));
    }
    // Identical shared prefix across all 3 written calls (enables prefix caching!)
    const prefixes = calls.slice(0, 3).map((c) => c.prompt.slice(0, c.prompt.indexOf('Task:')));
    expect(prefixes[0]).toBe(prefixes[1]);
    expect(prefixes[1]).toBe(prefixes[2]);
  });

  it('persists valid bundled sections and falls back standalone ONLY for missing/invalid ones', async () => {
    const standaloneKeys = [];
    chatMock.mockImplementation(async (opts) => {
      const prompt = opts.messages[0].content;
      if (prompt.includes('retrieval-practice questions')) {
        return {
          text: JSON.stringify({
            questions: [
              { question: 'How does paging use a page table?', answer: 'Paging maps pages via the page table; faults trigger demand paging.' },
              { question: 'How does segmentation organize memory?', answer: 'Segmentation uses variable-size logical segments.' },
              { question: 'What does virtual memory enable?', answer: 'Virtual memory lets processes exceed physical RAM.' },
            ],
          }),
        };
      }
      // Bundle 1 omits quick-revision -> only quick-revision should run standalone!
      if (prompt.includes('<!-- SECTION:overview -->') && prompt.includes('<!-- SECTION:quick-revision -->')) {
        return { text: `<!-- SECTION:overview -->\n${GROUNDED_SECTION('overview from bundle')}` };
      }
      if (prompt.includes('<!-- SECTION:definitions -->')) {
        // Complete failure on bundle 2 -> falls back standalone for its 3 sections
        throw Object.assign(new Error('temporary empty'), { kind: 'provider', transient: true });
      }
      if (prompt.includes('Write "Quick Revision"')) standaloneKeys.push('quick-revision');
      if (prompt.includes('Write "Core Concepts"')) standaloneKeys.push('core-concepts');
      if (prompt.includes('Write "Key Definitions"')) standaloneKeys.push('definitions');
      if (prompt.includes('Write "Comparisons"')) standaloneKeys.push('compare');
      if (prompt.includes('Write "Exam Focus')) standaloneKeys.push('exam-focus');
      return { text: GROUNDED_SECTION('fallback') };
    });

    const result = await runStudyGuideGeneration({
      guide: store.guide,
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      jobId: 'j1',
    });

    expect(result.status).toBe('COMPLETED');
    // overview from bundle was kept, NOT re-requested standalone
    expect(store.sections.get('overview')?.content).toContain('overview from bundle');
    expect(standaloneKeys).toEqual(['quick-revision', 'core-concepts', 'definitions', 'compare', 'exam-focus']);
  });

  it('does not bundle when excerpt union exceeds BUNDLE_CONTEXT_CHAR_LIMIT or only 1 section remains', () => {
    const bigA = Array.from({ length: 4 }, (_, i) => ({ idx: i, content: 'a'.repeat(3000), charCount: 3000 }));
    const bigB = Array.from({ length: 4 }, (_, i) => ({ idx: i + 10, content: 'b'.repeat(3000), charCount: 3000 }));
    const units = buildExecutionPlan(
      [{ key: 'overview', idx: 0 }, { key: 'quick-revision', idx: 1 }],
      { sectionChunks: { overview: bigA, 'quick-revision': bigB } },
      []
    );
    expect(units.map((u) => u.type)).toEqual(['single', 'single']);

    const resumeUnits = buildExecutionPlan(
      [{ key: 'quick-revision', idx: 1 }],
      { sectionChunks: { 'quick-revision': SMALL_CHUNKS } },
      SMALL_CHUNKS
    );
    expect(resumeUnits.map((u) => u.type)).toEqual(['single']);
  });

  it('caps bundled maxTokens at provider/profile ceiling while sharing reasoning overhead', () => {
    const std = { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' };
    expect(effectiveBundleMaxTokens(std, ['overview', 'quick-revision'])).toBe(4096);
    expect(effectiveBundleMaxTokens(std, ['definitions', 'compare', 'exam-focus'])).toBe(8192);
    expect(effectiveBundleMaxTokens({ ...std, outputLimit: 3000 }, ['overview', 'quick-revision'])).toBe(3000);

    const db = { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', baseUrl: 'https://api.darkbloom.dev/v1' };
    expect(effectiveBundleMaxTokens(db, ['overview', 'quick-revision'])).toBe(6144);
    expect(effectiveBundleMaxTokens(db, ['definitions', 'formulas', 'compare', 'exam-focus'])).toBe(15_360);
  });

  it('hardens bundled delimiter parsing against unknown markers, backticks, headings, punctuation, and code fences', () => {
    // Unknown marker MUST NOT truncate preceding valid section
    const unknown = parseBundledSections(
      'preamble\n<!-- SECTION:overview -->\nHello\n<!-- SECTION:unknown -->\nKeep me\n<!-- SECTION:quick-revision -->\n- Bullet',
      ['overview', 'quick-revision']
    );
    expect([...unknown.keys()]).toEqual(['overview', 'quick-revision']);
    expect(unknown.get('overview')).toContain('Hello');
    expect(unknown.get('overview')).toContain('Keep me');
    expect(unknown.get('quick-revision')).toBe('- Bullet');

    // Backtick-wrapped marker & trailing punctuation
    const variants = parseBundledSections(
      '`<!-- SECTION:definitions -->`:\nDef body.\n  <!--  section:COMPARE  -->. \nComp body.',
      ['definitions', 'compare']
    );
    expect([...variants.keys()]).toEqual(['definitions', 'compare']);
    expect(variants.get('definitions')).toBe('Def body.');
    expect(variants.get('compare')).toBe('Comp body.');

    // Canonical Markdown heading fallback when no comment markers exist
    const headingOnly = parseBundledSections(
      '## Key Definitions:\n| T | D |\n## Comparisons\n| A | B |',
      ['definitions', 'compare']
    );
    expect([...headingOnly.keys()]).toEqual(['definitions', 'compare']);
    expect(headingOnly.get('definitions')).toContain('| T | D |');
    expect(headingOnly.get('compare')).toContain('| A | B |');

    // Headings inside a comment-delimited section do NOT falsely split it
    const nestedHeading = parseBundledSections(
      '<!-- SECTION:definitions -->\n## Comparisons\nNested detail inside definitions.\n<!-- SECTION:compare -->\nReal compare.',
      ['definitions', 'compare']
    );
    expect(nestedHeading.get('definitions')).toContain('Nested detail inside definitions.');
    expect(nestedHeading.get('compare')).toBe('Real compare.');

    // Markers inside fenced code blocks are ignored
    const fenced = parseBundledSections(
      '<!-- SECTION:definitions -->\n```html\n<!-- SECTION:compare -->\n```\nAfter code.\n<!-- SECTION:compare -->\nOutside fence.',
      ['definitions', 'compare']
    );
    expect(fenced.get('definitions')).toContain('After code.');
    expect(fenced.get('compare')).toBe('Outside fence.');

    // Reordered output tracks physically last marker key for truncation detection
    const reordered = parseBundledSections(
      '<!-- SECTION:exam-focus -->\nExam done.\n<!-- SECTION:definitions -->\nDef cut',
      ['definitions', 'exam-focus']
    );
    expect(reordered.lastKey).toBe('definitions');

    // Unparseable output returns empty Map -> safe standalone fallback
    const bad = parseBundledSections('Just plain prose with no valid delimiters.', ['definitions', 'compare']);
    expect(bad.size).toBe(0);
    expect(bad.lastKey).toBeNull();
  });
});

describe('FIX 1 — Bundled truncation detection & selective standalone recovery', () => {
  const validQuestions = () => ({
    text: JSON.stringify({
      questions: [
        { question: 'How does paging use a page table?', answer: 'Paging maps pages via the page table; faults trigger demand paging.' },
        { question: 'How does segmentation organize memory?', answer: 'Segmentation uses variable-size logical segments.' },
        { question: 'What does virtual memory enable?', answer: 'Virtual memory lets processes exceed physical RAM.' },
      ],
    }),
  });

  it('preserves completed section and retries ONLY the truncated final section', async () => {
    const standalone = [];
    chatMock.mockImplementation(async (opts) => {
      const prompt = opts.messages[0].content;
      if (prompt.includes('retrieval-practice questions')) return validQuestions();
      if (prompt.includes('<!-- SECTION:overview -->') && prompt.includes('<!-- SECTION:quick-revision -->')) {
        const res = { text: `<!-- SECTION:overview -->\n${GROUNDED_SECTION('overview intact')}\n<!-- SECTION:quick-revision -->\n${GROUNDED_SECTION('truncated tail')}` };
        res.finishReason = 'length';
        return res;
      }
      if (prompt.includes('<!-- SECTION:definitions -->')) {
        return { text: `<!-- SECTION:definitions -->\n${GROUNDED_SECTION('defs')}\n<!-- SECTION:compare -->\nNOT_APPLICABLE\n<!-- SECTION:exam-focus -->\n${GROUNDED_SECTION('exam')}` };
      }
      if (prompt.includes('Write "Topic Overview"')) standalone.push('overview');
      if (prompt.includes('Write "Quick Revision"')) standalone.push('quick-revision');
      return { text: GROUNDED_SECTION('standalone') };
    });

    const result = await runStudyGuideGeneration({
      guide: store.guide,
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      jobId: 'j1',
    });
    expect(result.status).toBe('COMPLETED');
    expect(store.sections.get('overview')?.content).toContain('overview intact');
    expect(store.sections.get('quick-revision')?.content).toContain('standalone');
    expect(standalone).toEqual(['quick-revision']);
  });

  it('preserves first section when MAX_TOKENS hits mid-bundle (middle + later retry standalone)', async () => {
    const standalone = [];
    chatMock.mockImplementation(async (opts) => {
      const prompt = opts.messages[0].content;
      if (prompt.includes('retrieval-practice questions')) return validQuestions();
      if (prompt.includes('<!-- SECTION:overview -->') && prompt.includes('<!-- SECTION:quick-revision -->')) {
        return { text: `<!-- SECTION:overview -->\n${GROUNDED_SECTION('ov')}\n<!-- SECTION:quick-revision -->\n${GROUNDED_SECTION('qr')}` };
      }
      if (prompt.includes('<!-- SECTION:definitions -->')) {
        const res = { text: `<!-- SECTION:definitions -->\n${GROUNDED_SECTION('defs intact')}\n<!-- SECTION:compare -->\n${GROUNDED_SECTION('compare truncated')}` };
        res.finishReason = 'MAX_TOKENS';
        return res;
      }
      if (prompt.includes('Write "Key Definitions"')) standalone.push('definitions');
      if (prompt.includes('Write "Comparisons"')) standalone.push('compare');
      if (prompt.includes('Write "Exam Focus')) standalone.push('exam-focus');
      return { text: GROUNDED_SECTION('standalone') };
    });

    const result = await runStudyGuideGeneration({
      guide: store.guide,
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      jobId: 'j1',
    });
    expect(result.status).toBe('COMPLETED');
    expect(store.sections.get('definitions')?.content).toContain('defs intact');
    expect(store.sections.get('compare')?.content).toContain('standalone');
    expect(store.sections.get('exam-focus')?.content).toContain('standalone');
    expect(standalone).toEqual(['compare', 'exam-focus']);
  });

  it('retries ALL bundled sections when truncation hits inside the first emitted section', async () => {
    const standalone = [];
    chatMock.mockImplementation(async (opts) => {
      const prompt = opts.messages[0].content;
      if (prompt.includes('retrieval-practice questions')) return validQuestions();
      if (prompt.includes('<!-- SECTION:overview -->') && prompt.includes('<!-- SECTION:quick-revision -->')) {
        const res = { text: `<!-- SECTION:overview -->\n${GROUNDED_SECTION('first cut')}` };
        res.finishReason = 'length';
        return res;
      }
      if (prompt.includes('<!-- SECTION:definitions -->')) {
        return { text: `<!-- SECTION:definitions -->\n${GROUNDED_SECTION('defs')}\n<!-- SECTION:compare -->\nNOT_APPLICABLE\n<!-- SECTION:exam-focus -->\n${GROUNDED_SECTION('exam')}` };
      }
      if (prompt.includes('Write "Topic Overview"')) standalone.push('overview');
      if (prompt.includes('Write "Quick Revision"')) standalone.push('quick-revision');
      return { text: GROUNDED_SECTION('standalone') };
    });

    const result = await runStudyGuideGeneration({
      guide: store.guide,
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      jobId: 'j1',
    });
    expect(result.status).toBe('COMPLETED');
    expect(standalone).toEqual(['overview', 'quick-revision']);
  });
});

describe('FIX 2 — Section statuses after failed or cancelled bundle generation', () => {
  it('marks unpersisted bundle sections FAILED on permanent error and keeps prior COMPLETED sections intact', async () => {
    store.sections.set('overview', { key: 'overview', title: 'Topic Overview', idx: 0, status: 'COMPLETED', content: 'Already done' });
    chatMock.mockImplementation(async (opts) => {
      const prompt = opts.messages[0].content;
      if (prompt.includes('<!-- SECTION:definitions -->')) {
        throw Object.assign(new Error('quota exceeded'), { kind: 'quota_exhausted', status: 429 });
      }
      return { text: GROUNDED_SECTION('core') };
    });

    await expect(runStudyGuideGeneration({
      guide: store.guide,
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      jobId: 'j1',
    })).rejects.toThrow(/quota/);

    expect(store.sections.get('overview')?.status).toBe('COMPLETED');
    expect(store.sections.get('overview')?.content).toBe('Already done');
    expect(store.sections.get('definitions')?.status).toBe('FAILED');
    expect(store.sections.get('compare')?.status).toBe('FAILED');
    expect(store.sections.get('exam-focus')?.status).toBe('FAILED');
    expect(store.guide.status).toBe('FAILED');
  });

  it('marks unpersisted bundle sections FAILED on mid-stream network/timeout drop (never stuck GENERATING)', async () => {
    chatMock.mockImplementation(async (opts) => {
      opts.onDelta?.('partial...');
      throw Object.assign(new Error('stream dropped'), { kind: 'network', transient: true });
    });

    await expect(runStudyGuideGeneration({
      guide: store.guide,
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      jobId: 'j1',
    })).rejects.toThrow(/stream dropped/);

    expect(store.sections.get('overview')?.status).toBe('FAILED');
    expect(store.sections.get('quick-revision')?.status).toBe('FAILED');
  });

  it('resets unpersisted bundle sections to PENDING on cancellation without overwriting COMPLETED rows', async () => {
    store.sections.set('core-concepts', { key: 'core-concepts', title: 'Core Concepts', idx: 1, status: 'COMPLETED', content: 'Saved core' });
    const ac = new AbortController();
    chatMock.mockImplementation(async () => {
      ac.abort();
      throw Object.assign(new Error('Generation cancelled by user'), { kind: 'cancelled', status: 499 });
    });

    await expect(runStudyGuideGeneration({
      guide: store.guide,
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      signal: ac.signal,
      jobId: 'j1',
    })).rejects.toThrow(/cancelled/i);

    expect(store.sections.get('core-concepts')?.status).toBe('COMPLETED');
    expect(store.sections.get('overview')?.status).toBe('PENDING');
    expect(store.sections.get('quick-revision')?.status).toBe('PENDING');
    expect(store.guide.status).toBe('CANCELLED');
  });
});

describe('FIX 3 — Balanced chapter coverage across document sizes & edge cases', () => {
  const makeChunks = (n, builder) => Array.from({ length: n }, (_, i) => builder(i));

  it('covers start, middle, and final chapters for 6, 12, and 30 chunk documents within budgets', () => {
    const doc6 = makeChunks(6, (i) => ({
      idx: i, pageStart: i + 1, pageEnd: i + 1, heading: `Ch ${i + 1}`, charCount: 900,
      content: `**Term ${i + 1}** definition compare versus mistake. ` + 'body '.repeat(170),
    }));
    const cm6 = buildDocumentContentMap(doc6);
    expect(cm6.sectionChunks.definitions).toHaveLength(6);
    expect(cm6.sectionChunks.compare).toHaveLength(6);
    expect(cm6.sectionChunks['exam-focus']).toHaveLength(6);

    const doc12 = makeChunks(12, (i) => ({
      idx: i, pageStart: i * 2 + 1, pageEnd: i * 2 + 2, heading: `Chapter ${i + 1}`, charCount: 1800,
      content: `**Definition ${i + 1}:** compare versus warning exception. ` + 'detail '.repeat(240),
    }));
    const cm12 = buildDocumentContentMap(doc12);
    for (const key of ['core-concepts', 'definitions', 'compare', 'exam-focus', 'quick-revision']) {
      const idxs = cm12.sectionChunks[key].map((c) => c.idx);
      expect(idxs[0]).toBe(0);
      expect(idxs[idxs.length - 1]).toBe(11); // final chapter represented!
      expect(new Set(idxs).size).toBe(idxs.length); // no duplicates
      expect(cm12.sectionChunks[key].reduce((s, c) => s + c.charCount, 0)).toBeLessThanOrEqual(12_000);
    }

    const doc30 = makeChunks(30, (i) => ({
      idx: i, pageStart: i * 2 + 1, pageEnd: i * 2 + 2, heading: `Chapter ${i + 1}: Topic ${i + 1}`, charCount: 1500,
      content: `Section ${i + 1} prose content. ` + 'study '.repeat(240),
    }));
    const cm30 = buildDocumentContentMap(doc30);
    expect(cm30.headingsSummary).toContain('Chapter 1');
    expect(cm30.headingsSummary).toContain('Chapter 30'); // expands beyond first 15 headings!
    expect(cm30.headingsSummary.length).toBeLessThan(1000);
    for (const key of ['core-concepts', 'definitions', 'compare', 'exam-focus', 'quick-revision']) {
      const idxs = cm30.sectionChunks[key].map((c) => c.idx);
      expect(idxs[0]).toBe(0);
      expect(idxs[idxs.length - 1]).toBe(29);
      expect(cm30.sectionChunks[key].reduce((s, c) => s + c.charCount, 0)).toBeLessThanOrEqual(12_000);
    }
  });

  it('distributes zero-keyword docs evenly, avoids substring false positives, preserves tech chunks, and handles uneven sizes', () => {
    const zeroKw = makeChunks(14, (i) => ({
      idx: i, pageStart: i + 1, pageEnd: i + 1, heading: `Part ${i + 1}`, charCount: 1600,
      content: `She was indifferent to ordinary narratives in part ${i + 1}. ` + 'alpha '.repeat(250),
    }));
    const cmZero = buildDocumentContentMap(zeroKw);
    const cmpIdxs = cmZero.sectionChunks.compare.map((c) => c.idx);
    expect(cmpIdxs[0]).toBe(0);
    expect(cmpIdxs[cmpIdxs.length - 1]).toBe(13);

    const tech = makeChunks(12, (i) => ({
      idx: i, pageStart: i + 1, pageEnd: i + 1, heading: `Lab ${i + 1}`, charCount: 1700,
      content: (i === 11 ? '```sql\nSELECT * FROM exams;\n```\nEquation: y = mx + b\n' : '') + 'notes '.repeat(270),
    }));
    const cmTech = buildDocumentContentMap(tech);
    expect(cmTech.sectionChunks.formulas.some((c) => c.idx === 11)).toBe(true);
    expect(cmTech.sectionChunks.definitions.some((c) => c.idx === 11)).toBe(true);

    // Uneven sizes: huge early chapters must not starve tiny final chapters
    const uneven = makeChunks(10, (i) => ({
      idx: i, pageStart: i + 1, pageEnd: i + 1, heading: `Unit ${i + 1}`,
      charCount: i < 2 ? 6500 : 800,
      content: `Unit ${i + 1} content. `.repeat(i < 2 ? 360 : 45),
    }));
    const cmUneven = buildDocumentContentMap(uneven);
    const defIdxs = cmUneven.sectionChunks.definitions.map((c) => c.idx);
    expect(defIdxs[defIdxs.length - 1]).toBe(9); // tiny final chapter preserved!
    expect(cmUneven.sectionChunks.definitions.reduce((s, c) => s + c.charCount, 0)).toBeLessThanOrEqual(12_000);
  });
});

describe('cancelJob atomicity (unit mock simulating completion race)', () => {
  it('never overwrites COMPLETED back to CANCELLED when worker finishes between findUnique and updateMany', async () => {
    store.jobs = [{ id: 'race-job', userId: 'u1', documentId: 'd1', type: 'STUDY_GUIDE', status: 'RUNNING' }];
    // Simulate worker completing right after cancelJob's initial findUnique read
    prismaMock.generationJob.updateMany.mockImplementationOnce(async () => {
      store.jobs[0].status = 'COMPLETED';
      return { count: 0 };
    });

    const res = await cancelJob('race-job', 'u1');
    expect(res.status).toBe('COMPLETED');
    expect(store.jobs[0].status).toBe('COMPLETED');
  });
});
