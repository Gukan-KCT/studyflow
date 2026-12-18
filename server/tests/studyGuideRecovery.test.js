import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

const store = {
  guide: null,
  sections: new Map(),
  questions: [],
  job: { id: 'job-1', status: 'RUNNING' },
};

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    documentMarkdown: { findUnique: vi.fn() },
    documentChunk: { findMany: vi.fn() },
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
      deleteMany: vi.fn(async () => { store.questions = []; }),
      createMany: vi.fn(async ({ data }) => { store.questions = data.map((q, i) => ({ id: `q${i}`, ...q })); return { count: data.length }; }),
    },
    generationJob: { findFirst: vi.fn(async () => store.job) },
    $transaction: vi.fn(async (fns) => Promise.all(fns)),
  },
  waitForDatabase: vi.fn(),
}));

const chatMock = vi.fn();
vi.mock('../src/services/ai/provider.js', () => ({ chatCompletion: (...a) => chatMock(...a) }));

const { runStudyGuideGeneration, stripDuplicateHeading } = await import('../src/services/studyGuide.js');
const { effectiveSectionMaxTokens } = await import('../src/services/ai/config.js');
const { prisma } = await import('../src/lib/prisma.js');

const GUIDE = {
  id: 'guide-1', documentId: 'doc-1', userId: 'user-1', sourceHash: 'hash-1',
  converterVersion: 'md-v1', promptVersion: 'sg-v1', provider: 'openai-compatible',
  model: 'ternary-bonsai-2-27b', status: 'PENDING',
};
const CHUNKS = [
  { idx: 0, heading: 'Paging', content: 'Paging divides memory into fixed-size pages mapped by a page table. Page faults trigger demand paging.', pageStart: 1, pageEnd: 2, charCount: 100 },
  { idx: 1, heading: 'Segmentation', content: 'Segmentation uses variable-size logical segments. Virtual memory lets processes exceed physical RAM.', pageStart: 3, pageEnd: 4, charCount: 100 },
];

function exhaustedReasoningError() {
  // Mirrors the current provider adapter: transient 'provider' error on
  // finish_reason 'length' with no visible text
  const err = new Error(
    'OpenAI-compatible provider spent its output-token budget on reasoning without producing visible text — raise the token budget or reduce item count'
  );
  err.kind = 'provider';
  err.transient = true;
  err.status = 502;
  return err;
}

const GROUNDED = (label) =>
  `## ${label}\n\n- **Paging** uses a page table; page faults trigger demand paging.\n- **Segmentation** uses variable segments and virtual memory.`;

beforeEach(() => {
  store.guide = { ...GUIDE };
  store.sections = new Map();
  store.questions = [];
  store.job = { id: 'job-1', status: 'RUNNING' };
  vi.clearAllMocks();
  prisma.documentMarkdown.findUnique.mockResolvedValue({ status: 'READY', contentHash: 'hash-1', converterVersion: 'md-v1' });
  prisma.documentChunk.findMany.mockResolvedValue(CHUNKS);
  // final return of runStudyGuideGeneration: reflect the live store
  prisma.studyGuide.findUnique.mockImplementation(async () => ({
    ...store.guide,
    sections: [...store.sections.values()].map((s) => ({ ...s })),
    questions: store.questions.map((q) => ({ ...q })),
  }));
});

function questionsReply() {
  return {
    text: JSON.stringify({
      questions: [{ question: 'How does paging use a page table?', answer: 'Paging maps pages; faults trigger demand paging.' }],
    }),
  };
}

function callGuide(chatImpl) {
  if (chatImpl) {
    chatMock.mockImplementation(async (cfg) => {
      const r = await chatImpl(cfg);
      if (!r) throw new Error('mock returned undefined for: ' + String(cfg.messages[0].content).slice(0, 60));
      return r;
    });
  }
  return runStudyGuideGeneration({
    guide: { ...GUIDE },
    cfg: { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', apiKey: 'k', baseUrl: 'https://api.darkbloom.dev/v1' },
    onProgress: () => {},
  });
}

describe('study-guide token budgets', () => {
  it('uses the provider-aware section budget (Darkbloom 16384, default 8192)', () => {
    expect(effectiveSectionMaxTokens({ baseUrl: 'https://api.darkbloom.dev/v1' })).toBe(16_384);
    expect(effectiveSectionMaxTokens({ baseUrl: 'https://api.openai.com/v1' })).toBe(8192);
    // hard cap respected
    expect(effectiveSectionMaxTokens({ baseUrl: 'https://api.darkbloom.dev/v1' })).toBeLessThanOrEqual(32_768);
  });
});

describe('study-guide recovery ladder', () => {
  it('recovers from reasoning exhaustion with a LARGER budget (never the same request twice)', async () => {
    const budgets = [];
    chatMock.mockImplementation(async ({ messages, maxTokens }) => {
      budgets.push({ maxTokens, prompt: messages[0].content });
      // attempt 1 (overview, 16384): succeeds
      if (messages[0].content.includes('Write the "Topic Overview" section')) return { text: GROUNDED('overview') };
      // core-concepts: attempt 1 (16384) exhausted → attempt 2 (32768) succeeds
      if (messages[0].content.includes('Write the "Core Concepts" section')) {
        if (maxTokens === 16_384) throw exhaustedReasoningError();
        return { text: GROUNDED('core-concepts') };
      }
      if (messages[0].content.includes('retrieval-practice questions')) return questionsReply();
      return { text: GROUNDED('section') };
    });

    const result = await callGuide(null);
    expect(result.status).toBe('COMPLETED');
    expect(store.sections.get('core-concepts')?.status).toBe('COMPLETED');

    // first core-concepts attempt used the base Darkbloom budget (16384),
    // the recovery attempt used a strictly larger budget (32768)
    const mr = budgets.filter((b) => b.prompt.includes('Write the "Core Concepts" section'));
    expect(mr.length).toBe(2);
    expect(mr[0].maxTokens).toBe(16_384);
    expect(mr[1].maxTokens).toBe(32_768);
    // identical request NOT retried: the recovery request differs in budget
    expect(mr[0]).not.toEqual(mr[1]);
  });

  it('narrows the item scope on the final recovery attempt', async () => {
    let mustRememberAttempts = 0;
    const itemCaps = [];
    chatMock.mockImplementation(async ({ messages, maxTokens }) => {
      if (messages[0].content.includes('Write the "Topic Overview" section')) return { text: GROUNDED('overview') };
      if (messages[0].content.includes('Write the "Core Concepts" section')) {
        mustRememberAttempts += 1;
        itemCaps.push(messages[0].content.includes('Include at most'));
        if (mustRememberAttempts < 3) throw exhaustedReasoningError();
        return { text: GROUNDED('core-concepts') };
      }
      if (messages[0].content.includes('retrieval-practice questions')) return questionsReply();
      return { text: GROUNDED('section') };
    });

    await callGuide(null);
    expect(mustRememberAttempts).toBe(3);
    // attempts 1-2 keep full scope; attempt 3 adds the explicit item cap
    expect(itemCaps).toEqual([false, true, true]);
  });

  it('stops after bounded attempts and marks the section FAILED without a fake result', async () => {
    chatMock.mockImplementation(async ({ messages }) => {
      if (messages[0].content.includes('Write the "Topic Overview" section')) return { text: GROUNDED('overview') };
      if (messages[0].content.includes('Write the "Core Concepts" section')) throw exhaustedReasoningError();
      if (messages[0].content.includes('retrieval-practice questions')) return questionsReply();
      return { text: GROUNDED('section') };
    });

    await expect(callGuide(null)).rejects.toThrow();

    expect(store.sections.get('core-concepts')?.status).toBe('FAILED');
    expect(store.sections.get('core-concepts')?.content ?? null).toBeNull();
    // completed section preserved
    expect(store.sections.get('overview')?.status).toBe('COMPLETED');
    expect(store.guide.status).toBe('FAILED');
  });

  it('fails promptly on permanent auth errors (no recovery attempts)', async () => {
    chatMock.mockImplementation(async ({ messages }) => {
      if (messages[0].content.includes('Write the "Topic Overview" section')) return { text: GROUNDED('overview') };
      const err = new Error('Invalid API key or insufficient permissions — check the key in Settings');
      err.kind = 'auth';
      throw err;
    });

    await expect(callGuide(null)).rejects.toThrow(/Invalid API key/);
    const mustRememberCalls = chatMock.mock.calls.filter((c) => c[0].messages[0].content.includes('Write the "Core Concepts" section'));
    expect(mustRememberCalls.length).toBe(1); // no recovery ladder for auth
  });

  it('preserves the completed section while another section fails, then resume completes the rest', async () => {
    // Run 1: core-concepts fails permanently
    chatMock.mockImplementation(async ({ messages }) => {
      if (messages[0].content.includes('Write the "Topic Overview" section')) return { text: GROUNDED('overview') };
      if (messages[0].content.includes('Write the "Core Concepts" section')) throw exhaustedReasoningError();
      if (messages[0].content.includes('retrieval-practice questions')) return questionsReply();
      return { text: GROUNDED('section') };
    });
    await expect(callGuide(null)).rejects.toThrow();
    const bigIdeaAfterRun1 = store.sections.get('overview');
    expect(bigIdeaAfterRun1.status).toBe('COMPLETED');

    // Run 2 (resume): only non-completed sections are requested
    const requestedSections = [];
    chatMock.mockImplementation(async ({ messages }) => {
      const c = messages[0].content;
      for (const title of ['Write the "Topic Overview" section', 'Write the "Core Concepts" section', 'Write the "Comparisons" section', 'Write the "Key Definitions" section']) {
        if (c.includes(title)) requestedSections.push(title);
      }
      if (c.includes('retrieval-practice questions')) return questionsReply();
      return { text: GROUNDED('resumed') };
    });
    // restore the in-progress guide state from run 1
    store.guide = { ...GUIDE, status: 'FAILED' };
    const result = await runStudyGuideGeneration({
      guide: { ...GUIDE, status: 'FAILED' },
      cfg: { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', apiKey: 'k', baseUrl: 'https://api.darkbloom.dev/v1' },
      onProgress: () => {},
    });

    expect(result.status).toBe('COMPLETED');
    expect(requestedSections).not.toContain('Write the "Topic Overview" section'); // reused, not regenerated
    expect(requestedSections).toContain('Write the "Core Concepts" section');
    expect(store.sections.get('overview')).toBe(bigIdeaAfterRun1); // identical object → untouched
  });

  it('optional section failure does not fail the guide (omitted cleanly)', async () => {
    chatMock.mockImplementation(async ({ messages }) => {
      const c = messages[0].content;
      if (c.includes('Write the "Topic Overview" section') || c.includes('Write the "Core Concepts" section')) return { text: GROUNDED('req') };
      if (c.includes('Write the "Comparisons" section') || c.includes('Write the "Key Definitions" section')) throw exhaustedReasoningError();
      if (c.includes('retrieval-practice questions')) return questionsReply();
      return { text: GROUNDED('section') };
    });

    const result = await callGuide(null);
    // guide COMPLETES despite optional sections failing
    expect(result.status).toBe('COMPLETED');
    expect(store.sections.get('compare')?.status).toBe('FAILED');
    expect(store.sections.get('definitions')?.status).toBe('FAILED');
    expect(store.sections.get('overview')?.status).toBe('COMPLETED');
    expect(store.sections.get('core-concepts')?.status).toBe('COMPLETED');
  });
});

describe('duplicate heading strip', () => {
  it('strips a leading heading that duplicates the section title', () => {
    const md = '## The Big Idea\n\nThe real content starts here.';
    expect(stripDuplicateHeading(md, 'The Big Idea')).toBe('The real content starts here.');
  });

  it('keeps legitimate different headings', () => {
    const md = '## Background\n\nThe Big Idea is described below.\n\n## The Big Idea\n\nContent.';
    expect(stripDuplicateHeading(md, 'The Big Idea')).toBe(md);
  });

  it('leaves content untouched when there is no duplicate', () => {
    expect(stripDuplicateHeading('Plain content only.', 'The Big Idea')).toBe('Plain content only.');
  });
});

describe('reasoning-effort forwarding', () => {
  it('forwards reasoningEffort low for study-guide section calls', async () => {
    const efforts = [];
    chatMock.mockImplementation(async ({ messages, reasoningEffort }) => {
      efforts.push(reasoningEffort ?? null);
      if (messages[0].content.includes('retrieval-practice questions')) return questionsReply();
      return { text: GROUNDED('x') };
    });
    await callGuide(null);
    expect(efforts.length).toBeGreaterThan(0);
    expect(efforts.every((e) => e === 'low')).toBe(true);
  });
});
//
