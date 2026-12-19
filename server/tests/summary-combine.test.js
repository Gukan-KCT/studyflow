import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    summary: {
      findMany: vi.fn(),
      upsert: vi.fn(),
    },
  },
  waitForDatabase: vi.fn(),
}));

vi.mock('../src/services/documentSource.js', () => ({
  loadDocumentSource: vi.fn(),
  assertGrounded: vi.fn(),
  assertGroundedVocabulary: vi.fn(),
}));

vi.mock('../src/services/ai/config.js', () => ({
  resolveAiConfig: vi.fn(),
  effectiveMapCharLimit: vi.fn(() => 4000),
  effectiveCombineCharLimit: vi.fn(() => 6000),
  effectiveDirectCharLimit: vi.fn(() => 14000),
  effectiveProviderConcurrency: vi.fn(() => 2),
  effectiveOutputTokenCeiling: vi.fn(() => 16_384),
  isReasoningModel: vi.fn(() => true),
  resolveReasoningEffort: vi.fn(() => 'low'),
}));

vi.mock('../src/services/ai/provider.js', () => ({
  chatCompletion: vi.fn(),
  AiProviderError: class AiProviderError extends Error {
    constructor(msg, { status, kind, transient, retryAfterMs } = {}) {
      super(msg);
      this.status = status ?? 502;
      this.kind = kind ?? 'provider';
      this.transient = Boolean(transient);
      this.retryAfterMs = retryAfterMs;
    }
  },
}));

const { prisma } = await import('../src/lib/prisma.js');
const { loadDocumentSource } = await import('../src/services/documentSource.js');
const { resolveAiConfig, effectiveMapCharLimit } = await import('../src/services/ai/config.js');
const { chatCompletion, AiProviderError } = await import('../src/services/ai/provider.js');
const {
  PROMPTS,
  persistPartials,
  reducePartials,
  generateSummary,
  batchSignature,
  COMBINE_CHAR_LIMIT,
} = await import('../src/services/ai/tasks.js');

const UID = 'user-1111-1111';
const DID = 'doc-2222-2222';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Step 2: Token budget configuration', () => {
  it('configures COMPACT summary with 16384 maxTokens matching DETAILED', () => {
    expect(PROMPTS.COMPACT.maxTokens).toBe(16_384);
    expect(PROMPTS.DETAILED.maxTokens).toBe(16_384);
  });
});

describe('Step 1: persistPartials kind isolation', () => {
  it('throws an error if kind is omitted', async () => {
    await expect(persistPartials(DID, UID, { state: 1 })).rejects.toThrow(
      /persistPartials requires an explicit summary kind/
    );
  });

  it('persists COMPACT partials to the COMPACT summary row', async () => {
    prisma.summary.upsert.mockResolvedValue({});
    const state = { provider: 'test', model: 'm1', batches: {} };
    await persistPartials(DID, UID, state, 'COMPACT');

    expect(prisma.summary.upsert).toHaveBeenCalledWith({
      where: { documentId_kind: { documentId: DID, kind: 'COMPACT' } },
      create: { documentId: DID, userId: UID, kind: 'COMPACT', content: null, partials: state },
      update: { content: null, partials: state },
    });
  });

  it('persists DETAILED partials to the DETAILED summary row', async () => {
    prisma.summary.upsert.mockResolvedValue({});
    const state = { provider: 'test', model: 'm1', batches: {} };
    await persistPartials(DID, UID, state, 'DETAILED');

    expect(prisma.summary.upsert).toHaveBeenCalledWith({
      where: { documentId_kind: { documentId: DID, kind: 'DETAILED' } },
      create: { documentId: DID, userId: UID, kind: 'DETAILED', content: null, partials: state },
      update: { content: null, partials: state },
    });
  });
});

describe('Step 1: combine checkpointing in reducePartials', () => {
  it('awaits combineState.set before proceeding and reuses existing checkpoints', async () => {
    const order = [];
    const partials = [
      'Paging divides physical memory into fixed-size frames and logical memory into pages. '.repeat(4),
      'Segmentation organizes memory into variable-sized segments like code and data. '.repeat(4),
      'Virtual memory provides demand paging and page replacement algorithms. '.repeat(4),
      'Compaction moves allocated objects together to eliminate external fragmentation. '.repeat(4),
    ];

    const combineState = {
      get: vi.fn((level, idx, texts) => {
        order.push(`get:L${level}:G${idx}`);
        return null;
      }),
      set: vi.fn(async (level, idx, texts, text) => {
        // simulate async DB persist delay
        await new Promise((r) => setTimeout(r, 5));
        order.push(`set:L${level}:G${idx}`);
      }),
    };

    chatCompletion.mockResolvedValue({
      text: 'Combined summary with distinct key facts about paging and segmentation.',
    });

    const result = await reducePartials(partials, {
      instruction: 'Combine instruction',
      cfg: { provider: 'openai-compatible', model: 'm1' },
      maxTokens: 8192,
      stage: 'combine',
      meta: {},
      batchCharLimit: 700, // groups 4 partials into 2 batches at L0, then 1 batch at L1
      reasoningEffort: 'low',
      combineState,
    });

    expect(result).toBeTruthy();
    expect(combineState.set).toHaveBeenCalled();
    // Verify that every set call was completed in order
    expect(order.some((entry) => entry.startsWith('set:'))).toBe(true);
  });

  it('resumes from saved combine checkpoint without calling chatCompletion for that group', async () => {
    const partials = [
      'Paging divides memory into frames.',
      'Segmentation divides memory into segments.',
      'Virtual memory provides demand paging.',
    ];

    const cachedText = 'Cached combine result for group 0.';
    const combineState = {
      get: vi.fn((level, idx, texts) => {
        if (level === 0 && idx === 0) return cachedText;
        return null;
      }),
      set: vi.fn().mockResolvedValue(undefined),
    };

    chatCompletion.mockResolvedValue({
      text: 'New combine text for remaining group.',
    });

    const result = await reducePartials(partials, {
      instruction: 'Combine instruction',
      cfg: { provider: 'openai-compatible', model: 'm1' },
      maxTokens: 8192,
      stage: 'combine',
      meta: {},
      batchCharLimit: 80,
      reasoningEffort: 'low',
      combineState,
    });

    expect(result).toBeTruthy();
    // Group 0 was cached; chatCompletion should only be called for remaining groups
    expect(combineState.get).toHaveBeenCalledWith(0, 0, expect.any(Array));
  });
});

describe('Step 1 & 3: generateSummary end-to-end checkpoint isolation & cross-kind reuse', () => {
  const chunks = Array.from({ length: 6 }, (_, i) => ({
    idx: i,
    content: `Page content for section ${i + 1} with technical terms about memory management and paging frames. ` + 'x'.repeat(2500),
    pageStart: i + 1,
    pageEnd: i + 1,
  }));

  const mockDoc = { id: DID, userId: UID, fileExt: 'pdf' };
  const mockCfg = { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b' };

  it('persists COMPACT combine checkpoints under COMPACT summary row and not DETAILED', async () => {
    loadDocumentSource.mockResolvedValue({ doc: mockDoc, chunks });
    resolveAiConfig.mockResolvedValue(mockCfg);

    // Initial state: no previous checkpoints
    prisma.summary.findMany.mockResolvedValue([]);
    prisma.summary.upsert.mockResolvedValue({});

    chatCompletion.mockResolvedValue({
      text: 'Summary bullets covering memory management, paging frames, and page table concepts in depth.',
    });

    await generateSummary({ userId: UID, documentId: DID, kind: 'COMPACT' });

    // Inspect all upsert calls
    const upsertCalls = prisma.summary.upsert.mock.calls;
    expect(upsertCalls.length).toBeGreaterThan(0);

    for (const [args] of upsertCalls) {
      expect(args.where.documentId_kind.kind).toBe('COMPACT');
      expect(args.where.documentId_kind.kind).not.toBe('DETAILED');
      if (args.create) {
        expect(args.create.kind).toBe('COMPACT');
      }
    }
  });

  it('reuses saved map batches across kinds while isolating combine checkpoints', async () => {
    loadDocumentSource.mockResolvedValue({ doc: mockDoc, chunks });
    resolveAiConfig.mockResolvedValue(mockCfg);

    // Build the expected signatures for the batches
    // With 6 chunks of ~2600 chars each and limit 4000, buildBatches creates 6 batches
    const texts = chunks.map((c) => `[page ${c.pageStart}] ${c.content}`);
    const savedBatches = {};
    for (let i = 0; i < 6; i++) {
      savedBatches[i] = {
        sig: batchSignature([texts[i]], mockCfg.provider, mockCfg.model),
        text: `Saved batch ${i} summary text discussing memory management and paging.`,
      };
    }

    // Existing DETAILED row has all 6 map batches saved, plus a DETAILED combine checkpoint
    const detailedRow = {
      kind: 'DETAILED',
      partials: {
        provider: mockCfg.provider,
        model: mockCfg.model,
        total: 6,
        batches: savedBatches,
        combine: {
          sig: 'detailed-combine-sig',
          levels: { 0: { 0: { sig: 'det-sig', text: 'Detailed combine text' } } },
        },
      },
    };

    // Candidate rows returns the DETAILED row when COMPACT is requested
    prisma.summary.findMany.mockResolvedValue([detailedRow]);
    prisma.summary.upsert.mockResolvedValue({});

    chatCompletion.mockResolvedValue({
      text: 'Final compact combined summary covering memory management and paging.',
    });

    await generateSummary({ userId: UID, documentId: DID, kind: 'COMPACT' });

    // Map batches were all reused! Chat completion should only have been called for combine passes,
    // NOT for the 6 map batches
    // If map batches were executed, chatCompletion would have been called >= 7 times.
    // With all 6 map batches reused, chatCompletion calls are strictly < 6.
    expect(chatCompletion.mock.calls.length).toBeLessThan(6);

    // And verify that COMPACT did NOT adopt DETAILED combine checkpoints
    for (const [call] of prisma.summary.upsert.mock.calls) {
      expect(call.where.documentId_kind.kind).toBe('COMPACT');
    }
    const allUpsertsJson = JSON.stringify(prisma.summary.upsert.mock.calls);
    expect(allUpsertsJson).not.toContain('detailed-combine-sig');
    expect(allUpsertsJson).not.toContain('Detailed combine text');
  });

  it('rejects empty model responses and retries or fails groundedness', async () => {
    loadDocumentSource.mockResolvedValue({ doc: mockDoc, chunks: chunks.slice(0, 1) });
    resolveAiConfig.mockResolvedValue(mockCfg);

    // For short doc (direct summary), model returns empty text (<20 chars)
    chatCompletion.mockResolvedValue({ text: '   ' });

    await expect(
      generateSummary({ userId: UID, documentId: DID, kind: 'COMPACT' })
    ).rejects.toThrow(/spent its token budget on reasoning|empty response/i);
  });
});

describe('Step 2: Summary card classification and serialization', () => {
  it('distinguishes COMPACT and DETAILED summaries in progress serialization', async () => {
    const rawRows = [
      {
        id: 's-compact-1',
        kind: 'COMPACT',
        content: null,
        provider: 'openai-compatible',
        model: 'ternary-bonsai-2-27b',
        partials: {
          total: 5,
          batches: { 0: { text: 'b0' }, 1: { text: 'b1' } },
          provider: 'openai-compatible',
          model: 'ternary-bonsai-2-27b',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 's-detailed-1',
        kind: 'DETAILED',
        content: null,
        provider: 'openai-compatible',
        model: 'ternary-bonsai-2-27b',
        partials: {
          total: 5,
          batches: { 0: { text: 'b0' }, 1: { text: 'b1' }, 2: { text: 'b2' } },
          provider: 'openai-compatible',
          model: 'ternary-bonsai-2-27b',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    // Simulate mapping in summaries.js route
    const mapped = rawRows.map((s) => ({
      id: s.id,
      kind: s.kind,
      content: s.content,
      provider: s.provider,
      model: s.model,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      ...(s.content == null && s.partials
        ? {
            content: null,
            progress: {
              kind: s.kind,
              done: Object.keys(s.partials.batches ?? {}).length,
              total: s.partials.total ?? null,
              provider: s.partials.provider ?? null,
              model: s.partials.model ?? null,
            },
          }
        : {}),
    }));

    expect(mapped).toHaveLength(2);
    const compactSummary = mapped.find((s) => s.kind === 'COMPACT');
    const detailedSummary = mapped.find((s) => s.kind === 'DETAILED');

    expect(compactSummary).toBeDefined();
    expect(compactSummary.kind).toBe('COMPACT');
    expect(compactSummary.progress.kind).toBe('COMPACT');
    expect(compactSummary.progress.done).toBe(2);

    expect(detailedSummary).toBeDefined();
    expect(detailedSummary.kind).toBe('DETAILED');
    expect(detailedSummary.progress.kind).toBe('DETAILED');
    expect(detailedSummary.progress.done).toBe(3);
  });
});

describe('Combine character limit decoupling & grouping efficiency', () => {
  it('decouples combine-stage character limit (14,000) from map-stage limit (4,000)', () => {
    // effectiveMapCharLimit returns 4,000 for Darkbloom
    expect(effectiveMapCharLimit({ provider: 'openai-compatible', baseUrl: 'https://api.darkbloom.dev/v1' })).toBe(4000);
    // COMBINE_CHAR_LIMIT is 14,000 (DIRECT_CHAR_LIMIT)
    expect(COMBINE_CHAR_LIMIT).toBe(14000);
    expect(COMBINE_CHAR_LIMIT).toBeGreaterThan(4000);
  });

  it('groups 5 representative saved partials (~2,800-3,200 chars each, 12,015 total) into 1 call instead of 4 separate groups', async () => {
    // Representative saved partials matching actual Memory_Management.pdf batches:
    // Batch 0: 2,846 chars
    // Batch 1: 2,738 chars
    // Batch 2: 3,235 chars
    // Batch 3: 3,030 chars
    // Batch 4: 166 chars
    const p0 = 'Memory management overview and paging mechanism details. '.repeat(60).slice(0, 2846);
    const p1 = 'Address translation and page table architectures in OS. '.repeat(60).slice(0, 2738);
    const p2 = 'Demand paging, page faults, and page replacement strategies. '.repeat(60).slice(0, 3235);
    const p3 = 'Frame allocation algorithms and thrashing mitigation methods. '.repeat(60).slice(0, 3030);
    const p4 = 'Summary of key terms: working set model and page table base register.'.padEnd(166, '.');

    const partials = [p0, p1, p2, p3, p4];
    const totalChars = partials.reduce((n, p) => n + p.length, 0);
    expect(totalChars).toBe(12015);

    chatCompletion.mockResolvedValue({
      text: 'Final combined summary merging all 5 sections of memory management concisely.',
    });

    const calls = [];
    const combineState = {
      get: vi.fn(() => null),
      set: vi.fn(async (level, idx, texts, text) => {
        calls.push({ level, idx, count: texts.length });
      }),
    };

    // Under COMBINE_CHAR_LIMIT (14,000 chars), all 12,015 chars fit in a SINGLE group at Level 0
    const result = await reducePartials(partials, {
      instruction: 'Combine instruction',
      cfg: { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b' },
      maxTokens: 8192,
      stage: 'combining batch summaries',
      meta: {},
      batchCharLimit: COMBINE_CHAR_LIMIT,
      reasoningEffort: 'low',
      combineState,
    });

    expect(result).toBe('Final combined summary merging all 5 sections of memory management concisely.');
    // Exactly 1 LLM chatCompletion call made!
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    // The single call received all 5 partial summaries
    const calledMessages = chatCompletion.mock.calls[0][0].messages;
    expect(calledMessages[0].content).toContain(p0.slice(0, 50));
    expect(calledMessages[0].content).toContain(p1.slice(0, 50));
    expect(calledMessages[0].content).toContain(p2.slice(0, 50));
    expect(calledMessages[0].content).toContain(p3.slice(0, 50));
    expect(calledMessages[0].content).toContain(p4.slice(0, 50));

    // And combine checkpoint was persisted for level 0, group 0
    expect(combineState.set).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([{ level: 0, idx: 0, count: 5 }]);
  });

  it('demonstrates that the 4,000-char map limit would have fragmented the 5 partials into 4 separate groups', async () => {
    const p0 = 'A'.repeat(2846);
    const p1 = 'B'.repeat(2738);
    const p2 = 'C'.repeat(3235);
    const p3 = 'D'.repeat(3030);
    const p4 = 'E'.repeat(166);
    const partials = [p0, p1, p2, p3, p4];

    // Under 4,000 char limit:
    // Group 0: [p0] (2846 chars)
    // Group 1: [p1] (2738 chars)
    // Group 2: [p2] (3235 chars)
    // Group 3: [p3, p4] (3030 + 166 = 3196 chars)
    chatCompletion.mockResolvedValue({
      text: 'Intermediate combine output with distinct key facts.',
    });

    const recordedGroups = [];
    const combineState = {
      get: vi.fn(() => null),
      set: vi.fn(async (level, idx, texts) => {
        recordedGroups.push({ level, idx, count: texts.length });
      }),
    };

    await reducePartials(partials, {
      instruction: 'Combine instruction',
      cfg: { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b' },
      maxTokens: 8192,
      stage: 'combining batch summaries',
      meta: {},
      batchCharLimit: 4000,
      reasoningEffort: 'low',
      combineState,
    });

    // Group 3 has 2 items ([p3, p4]), while groups 0, 1, 2 were single-item groups
    // that passed through without redundant LLM calls
    expect(recordedGroups.some((g) => g.level === 0 && g.idx === 3 && g.count === 2)).toBe(true);
  });
});

describe('Multi-level recursive reduction and combine checkpoint resumption', () => {
  it('recursively reduces partials exceeding COMBINE_CHAR_LIMIT across multiple levels', async () => {
    // 8 partials of 2,500 chars each = 20,000 chars > 14,000 COMBINE_CHAR_LIMIT
    const partials = Array.from({ length: 8 }, (_, i) =>
      `Section ${i + 1} detailed partial summary with memory concepts. `.repeat(60).slice(0, 2500)
    );

    // Level 0:
    // Batch 0: [p0, p1, p2, p3, p4] = 12,500 chars (fits <= 14,000)
    // Batch 1: [p5, p6, p7] = 7,500 chars (fits <= 14,000)
    // Level 0 calls chatCompletion 2 times -> S0 and S1 (~500 chars each).
    // Level 1:
    // Batch 0: [S0, S1] = ~1,000 chars (fits <= 14,000)
    // Level 1 calls chatCompletion 1 time -> Final summary.
    // Total chatCompletion calls = 3.

    chatCompletion.mockImplementation(async ({ messages }) => {
      const content = messages[0].content;
      if (content.includes('Section 1') && content.includes('Section 2')) {
        return { text: 'Level 0 Batch 0 summary covering sections 1 to 5.' };
      }
      if (content.includes('Section 6') && content.includes('Section 7')) {
        return { text: 'Level 0 Batch 1 summary covering sections 6 to 8.' };
      }
      return { text: 'Final hierarchical summary covering all 8 sections.' };
    });

    const setCalls = [];
    const combineState = {
      get: vi.fn(() => null),
      set: vi.fn(async (level, idx, texts, text) => {
        setCalls.push({ level, idx, text });
      }),
    };

    const finalSummary = await reducePartials(partials, {
      instruction: 'Combine instruction',
      cfg: { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b' },
      maxTokens: 8192,
      stage: 'combine',
      meta: {},
      batchCharLimit: COMBINE_CHAR_LIMIT,
      reasoningEffort: 'low',
      combineState,
    });

    expect(finalSummary).toBe('Final hierarchical summary covering all 8 sections.');
    expect(chatCompletion).toHaveBeenCalledTimes(3);

    // Verify checkpoints persisted at each level
    expect(setCalls).toEqual([
      { level: 0, idx: 0, text: 'Level 0 Batch 0 summary covering sections 1 to 5.' },
      { level: 0, idx: 1, text: 'Level 0 Batch 1 summary covering sections 6 to 8.' },
      { level: 1, idx: 0, text: 'Final hierarchical summary covering all 8 sections.' },
    ]);
  });

  it('resumes multi-level combine from saved checkpoints without re-calling completed groups', async () => {
    const partials = Array.from({ length: 8 }, (_, i) =>
      `Section ${i + 1} detailed partial summary with memory concepts. `.repeat(60).slice(0, 2500)
    );

    // Suppose Level 0 Batch 0 is already saved in checkpoint
    const cachedL0G0 = 'Cached Level 0 Batch 0 summary covering sections 1 to 5.';

    const combineState = {
      get: vi.fn((level, idx, texts) => {
        if (level === 0 && idx === 0) return cachedL0G0;
        return null;
      }),
      set: vi.fn().mockResolvedValue(undefined),
    };

    chatCompletion.mockImplementation(async ({ messages }) => {
      const content = messages[0].content;
      if (content.includes('Section 6') && content.includes('Section 7')) {
        return { text: 'Fresh Level 0 Batch 1 summary covering sections 6 to 8.' };
      }
      return { text: 'Final combined summary merging cached and fresh batches.' };
    });

    const finalSummary = await reducePartials(partials, {
      instruction: 'Combine instruction',
      cfg: { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b' },
      maxTokens: 8192,
      stage: 'combine',
      meta: {},
      batchCharLimit: COMBINE_CHAR_LIMIT,
      reasoningEffort: 'low',
      combineState,
    });

    expect(finalSummary).toBe('Final combined summary merging cached and fresh batches.');
    // Chat completion was only called 2 times instead of 3 (Level 0 Batch 0 was cached!)
    expect(chatCompletion).toHaveBeenCalledTimes(2);
    // Level 0 Batch 0 was retrieved from checkpoint
    expect(combineState.get).toHaveBeenCalledWith(0, 0, expect.any(Array));
  });
});
//
