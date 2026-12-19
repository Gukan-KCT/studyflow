import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

let mockSummaryStore = {};
let mockJobStore = {};

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    document: {
      findUnique: vi.fn(async () => ({ fileExt: 'pdf' })),
    },
    settings: {
      findUnique: vi.fn(async () => null),
    },
    summary: {
      findMany: vi.fn(async ({ where }) => {
        const rows = [];
        for (const [key, val] of Object.entries(mockSummaryStore)) {
          if (val.documentId === where.documentId) {
            if (!where.kind?.in || where.kind.in.includes(val.kind)) {
              rows.push(val);
            }
          }
        }
        return rows;
      }),
      upsert: vi.fn(async ({ where, create, update }) => {
        const key = `${where.documentId_kind.documentId}_${where.documentId_kind.kind}`;
        const existing = mockSummaryStore[key];
        const record = existing ? { ...existing, ...update } : { id: `sum-${Date.now()}`, ...create };
        mockSummaryStore[key] = record;
        return record;
      }),
    },
    generationJob: {
      findUnique: vi.fn(async ({ where }) => mockJobStore[where.id] ?? null),
      updateMany: vi.fn(async ({ where, data }) => {
        const job = mockJobStore[where.id];
        if (job) {
          Object.assign(job, data);
          return { count: 1 };
        }
        return { count: 0 };
      }),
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
  resolveAiConfig: vi.fn(async () => ({
    provider: 'openai-compatible',
    model: 'ternary-bonsai-2-27b',
    apiKey: 'mock-key',
    baseUrl: 'https://api.darkbloom.dev/v1',
  })),
  effectiveMapCharLimit: vi.fn(() => 4000),
  effectiveCombineCharLimit: vi.fn(() => 6000),
  effectiveDirectCharLimit: vi.fn(() => 14000),
  effectiveProviderConcurrency: vi.fn(() => 1),
  effectiveOutputTokenCeiling: vi.fn(() => 16_384),
  isReasoningModel: vi.fn(() => true),
  resolveReasoningEffort: vi.fn(() => 'low'),
}));

const mockChatCompletion = vi.fn();
vi.mock('../src/services/ai/provider.js', () => ({
  chatCompletion: (...args) => mockChatCompletion(...args),
  AiProviderError: class extends Error {
    constructor(msg, { status = 502, kind = 'provider', transient = false } = {}) {
      super(msg);
      this.status = status;
      this.kind = kind;
      this.transient = transient;
    }
  },
}));

const { generateSummary, reducePartials, batchSignature } = await import('../src/services/ai/tasks.js');
const { loadDocumentSource, assertGroundedVocabulary } = await import('../src/services/documentSource.js');
const { getJobSnapshot, publishJobEvent, hydrateJobSnapshot } = await import('../src/services/jobStream.js');

const USER_ID = 'user-iso-test-111';
const DOC_ID = 'doc-iso-test-222';

describe('Final Summary Streaming Isolation & ChatGPT Experience Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSummaryStore = {};
    mockJobStore = {};
  });

  it('1. Map-stage text never appears in snapshot.streamedText', async () => {
    const jobId = 'job-map-iso-001';
    // 4 chunks of 5000 chars = 20,000 chars (forces map-reduce under 14k limit)
    const chunks = Array.from({ length: 4 }, (_, i) => ({
      pageStart: i + 1,
      pageEnd: i + 1,
      content: `Slide ${i + 1}: Slide topic ${i + 1} raw bullets. ${'x'.repeat(4800)}`,
    }));

    loadDocumentSource.mockResolvedValue({
      doc: { fileExt: 'pptx' },
      source: 'markdown',
      unit: 'slide',
      chunks,
    });

    let callCount = 0;
    mockChatCompletion.mockImplementation(async ({ onDelta, messages }) => {
      callCount++;
      const isCombine = messages[0].content.includes('Combine the following');
      if (!isCombine) {
        // Map batch call
        onDelta?.(`[INTERMEDIATE MAP ${callCount} DELTA]`);
        const snapshotDuringMap = getJobSnapshot(jobId);
        // CRITICAL PROOF: While map batches run, streamedText MUST REMAIN EMPTY!
        expect(snapshotDuringMap.streamedText).toBe('');
        return { text: `[INTERMEDIATE MAP ${callCount} SUMMARY] Slides ${callCount}` };
      }
      // Final combine call
      onDelta?.('## Final Synthesized Overview\n');
      onDelta?.('Unified architecture synthesis.');
      return { text: '## Final Synthesized Overview\nUnified architecture synthesis.' };
    });

    await generateSummary({
      userId: USER_ID,
      documentId: DOC_ID,
      kind: 'DETAILED',
      jobId,
    });

    const finalSnapshot = getJobSnapshot(jobId);
    // MUST contain ONLY final combine synthesis
    expect(finalSnapshot.streamedText).toContain('## Final Synthesized Overview');
    expect(finalSnapshot.streamedText).toContain('Unified architecture synthesis.');
    // MUST NOT contain map-batch summaries
    expect(finalSnapshot.streamedText).not.toContain('[INTERMEDIATE MAP');
    expect(finalSnapshot.streamedText).not.toContain('Slides 1');
  });

  it('2. Intermediate combine text never appears in snapshot.streamedText', async () => {
    const jobId = 'job-combine-iso-002';
    // Multi-group combine pass (6 partials)
    const partials = Array.from({ length: 6 }, (_, i) => `Partial batch ${i + 1} summary: content.`);

    let callCount = 0;
    mockChatCompletion.mockImplementation(async ({ onDelta }) => {
      callCount++;
      if (callCount < 3) {
        onDelta?.('[INTERMEDIATE COMBINE DELTA]');
        return { text: `[INTERMEDIATE COMBINE LEVEL RESULT ${callCount}]` };
      }
      // Root final combine pass (call 3)
      onDelta?.('# Final Root Synthesis\nAll 6 parts merged.');
      return { text: '# Final Root Synthesis\nAll 6 parts merged.' };
    });

    const result = await reducePartials(partials, {
      instruction: 'Create a unified summary',
      cfg: { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b' },
      batchCharLimit: 100, // force multi-level reduction (Level 0: 2 groups, Level 1: 1 group)
      jobId,
    });

    expect(result).toBeTruthy();
    expect(callCount).toBe(3);
    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).not.toContain('[INTERMEDIATE COMBINE');
    expect(snapshot.streamedText).toContain('# Final Root Synthesis');
  });

  it('3. Direct summaries stream actual final output progressively before response resolves', async () => {
    const jobId = 'job-direct-stream-003';
    const chunks = [{ pageStart: 1, pageEnd: 1, content: 'Concise 2,000 char lecture on paging.' }];

    loadDocumentSource.mockResolvedValue({
      doc: { fileExt: 'pdf' },
      source: 'markdown',
      unit: 'page',
      chunks,
    });

    let snapshotDuringStream = null;
    mockChatCompletion.mockImplementation(async ({ onDelta }) => {
      onDelta?.('## Overview\n');
      onDelta?.('Paging divides physical memory into frames.');
      snapshotDuringStream = { ...getJobSnapshot(jobId) };
      onDelta?.(' Page tables map virtual to physical.');
      return { text: '## Overview\nPaging divides physical memory into frames. Page tables map virtual to physical.' };
    });

    await generateSummary({
      userId: USER_ID,
      documentId: DOC_ID,
      kind: 'COMPACT',
      jobId,
    });

    // Proves genuine progressive streaming: text arrived in snapshot DURING execution
    expect(snapshotDuringStream.streamedText).toBe('## Overview\nPaging divides physical memory into frames.');

    const finalSnapshot = getJobSnapshot(jobId);
    expect(finalSnapshot.streamedText).toBe(
      '## Overview\nPaging divides physical memory into frames. Page tables map virtual to physical.'
    );
  });

  it('4. Compact summaries enforce identical isolation and hide intermediate map output', async () => {
    const jobId = 'job-compact-iso-004';
    const chunks = Array.from({ length: 4 }, (_, i) => ({
      pageStart: i + 1,
      pageEnd: i + 1,
      content: `Slide ${i + 1}: Compact raw bullet ${i + 1}. ${'y'.repeat(4800)}`,
    }));

    loadDocumentSource.mockResolvedValue({
      doc: { fileExt: 'pptx' },
      source: 'markdown',
      unit: 'slide',
      chunks,
    });

    mockChatCompletion.mockImplementation(async ({ messages, onDelta }) => {
      const isCombine = messages[0].content.includes('Combine the following');
      if (!isCombine) {
        return { text: '- Intermediate Compact Bullet' };
      }
      onDelta?.('## Compact Overview\nUnified high-yield points.');
      return { text: '## Compact Overview\nUnified high-yield points.' };
    });

    await generateSummary({
      userId: USER_ID,
      documentId: DOC_ID,
      kind: 'COMPACT',
      jobId,
    });

    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).toBe('## Compact Overview\nUnified high-yield points.');
    expect(snapshot.streamedText).not.toContain('Intermediate Compact Bullet');
  });

  it('5. Final text deltas are appended in the exact generation sequence', () => {
    const jobId = 'job-order-iso-005';
    publishJobEvent(jobId, 'clear_draft', { stage: 'direct' });
    publishJobEvent(jobId, 'text_delta', { text: 'First paragraph.\n\n' });
    publishJobEvent(jobId, 'text_delta', { text: 'Second paragraph.\n\n' });
    publishJobEvent(jobId, 'text_delta', { text: 'Third paragraph.' });

    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).toBe('First paragraph.\n\nSecond paragraph.\n\nThird paragraph.');
  });

  it('6. Reconnection and hydration do not duplicate streamed text', () => {
    const jobId = 'job-reconnect-iso-006';
    publishJobEvent(jobId, 'text_delta', { text: '## Overview\nSingle copy of text.' });

    const jobRow = {
      id: jobId,
      status: 'RUNNING',
      progress: { stage: 'Writing your summary...', percent: 90 },
    };

    // Late subscribe / reconnect hydration
    hydrateJobSnapshot(jobRow);

    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).toBe('## Overview\nSingle copy of text.');
  });

  it('7. Previously completed checkpoints are reused without model calls and without leaking map text', async () => {
    const jobId = 'job-checkpoint-iso-007';
    const chunks = Array.from({ length: 2 }, (_, i) => ({
      pageStart: i + 1,
      pageEnd: i + 1,
      content: `Topic ${i + 1}: ${'z'.repeat(8000)}`,
    }));

    loadDocumentSource.mockResolvedValue({
      doc: { fileExt: 'pdf' },
      source: 'markdown',
      unit: 'page',
      chunks,
    });

    const sig0 = batchSignature([`[page 1] ${chunks[0].content}`], 'openai-compatible', 'ternary-bonsai-2-27b');
    const sig1 = batchSignature([`[page 2] ${chunks[1].content}`], 'openai-compatible', 'ternary-bonsai-2-27b');

    // Simulate both map batches already persisted in DB
    mockSummaryStore[`${DOC_ID}_DETAILED`] = {
      documentId: DOC_ID,
      kind: 'DETAILED',
      content: null,
      partials: {
        provider: 'openai-compatible',
        model: 'ternary-bonsai-2-27b',
        batches: {
          '0': { sig: sig0, text: 'Checkpointed map summary 0' },
          '1': { sig: sig1, text: 'Checkpointed map summary 1' },
        },
      },
    };

    let combineCalls = 0;
    mockChatCompletion.mockImplementation(async ({ onDelta }) => {
      combineCalls++;
      onDelta?.('## Resumed Final Synthesis\nClean result.');
      return { text: '## Resumed Final Synthesis\nClean result.' };
    });

    await generateSummary({
      userId: USER_ID,
      documentId: DOC_ID,
      kind: 'DETAILED',
      jobId,
    });

    // Zero map calls executed: only 1 combine call!
    expect(combineCalls).toBe(1);

    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).toBe('## Resumed Final Synthesis\nClean result.');
    expect(snapshot.streamedText).not.toContain('Checkpointed map summary');
  });

  it('8. Failed final attempts clear draft and do not contaminate retries or resumed output', () => {
    const jobId = 'job-failed-iso-008';

    // Attempt 1 streams partial text, then fails
    publishJobEvent(jobId, 'text_delta', { text: 'Partial failing attempt text that was cut mid-s...' });
    expect(getJobSnapshot(jobId).streamedText).toContain('Partial failing attempt');

    // Attempt 2 starts: clear_draft resets the buffer
    publishJobEvent(jobId, 'clear_draft', { stage: 'retry final' });
    expect(getJobSnapshot(jobId).streamedText).toBe('');

    // Attempt 2 streams clean text
    publishJobEvent(jobId, 'text_delta', { text: '## Clean Retry Summary\nFull content.' });
    expect(getJobSnapshot(jobId).streamedText).toBe('## Clean Retry Summary\nFull content.');
    expect(getJobSnapshot(jobId).streamedText).not.toContain('failing attempt');
  });

  it('9. Source-grounding validation and persistence occur before COMPLETED transition', async () => {
    const jobId = 'job-validation-iso-009';
    const chunks = [{ pageStart: 1, pageEnd: 1, content: 'Short document.' }];

    loadDocumentSource.mockResolvedValue({
      doc: { fileExt: 'pdf' },
      source: 'markdown',
      unit: 'page',
      chunks,
    });

    // Force grounding validation to reject the model reply
    assertGroundedVocabulary.mockImplementation(() => {
      throw new Error('Grounded vocabulary check failed: zero source term matches');
    });

    mockChatCompletion.mockResolvedValue({
      text: 'Hallucinated summary with none of the source document terms.',
    });

    await expect(
      generateSummary({
        userId: USER_ID,
        documentId: DOC_ID,
        kind: 'COMPACT',
        jobId,
      })
    ).rejects.toThrow('Grounded vocabulary check failed');

    // Job must NOT be marked COMPLETED in DB when grounding fails
    const saved = mockSummaryStore[`${DOC_ID}_COMPACT`];
    expect(saved?.content).toBeUndefined();
  });
});
//
