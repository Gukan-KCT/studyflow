import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    document: {
      findUnique: vi.fn(async () => ({ fileExt: 'pdf' })),
    },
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
const { resolveAiConfig } = await import('../src/services/ai/config.js');
const { chatCompletion } = await import('../src/services/ai/provider.js');
const { generateSummary, reducePartials } = await import('../src/services/ai/tasks.js');
const {
  publishJobEvent,
  getJobSnapshot,
  hydrateSummaryBatches,
} = await import('../src/services/jobStream.js');

const UID = 'user-test-streaming-1111';
const DID = 'doc-test-streaming-2222';

beforeEach(() => {
  vi.clearAllMocks();
  resolveAiConfig.mockResolvedValue({
    provider: 'openai-compatible',
    model: 'ternary-bonsai-2-27b',
    apiKey: 'mock-key',
  });
  prisma.summary.findMany.mockResolvedValue([]);
  prisma.summary.upsert.mockResolvedValue({
    id: 'sum-mock-id',
    documentId: DID,
    kind: 'COMPACT',
    content: 'Mock summary content',
  });
});

describe('Summary Streaming Architecture Suite', () => {
  it('1. Direct summary streams progressive text_delta into stream snapshot', async () => {
    const jobId = 'job-direct-summary-001';
    loadDocumentSource.mockResolvedValue({
      doc: { fileExt: 'pdf' },
      source: 'markdown',
      unit: 'page',
      chunks: [
        { pageStart: 1, pageEnd: 1, content: 'A short academic document about data structures and algorithms.' },
      ],
    });

    chatCompletion.mockImplementation(async ({ onDelta }) => {
      onDelta?.('## Overview\n');
      onDelta?.('Data structures organize memory ');
      onDelta?.('efficiently for computational access.');
      return { text: '## Overview\nData structures organize memory efficiently for computational access.' };
    });

    const summary = await generateSummary({
      userId: UID,
      documentId: DID,
      kind: 'COMPACT',
      jobId,
    });

    expect(summary).toBeDefined();
    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).toBe('## Overview\nData structures organize memory efficiently for computational access.');
  });

  it('2. Map stage streams batch_started, batch_delta, and batch_completed per batch', async () => {
    const jobId = 'job-map-stream-002';
    // 4 chunks of 4800 chars = 19,200 chars > DIRECT_CHAR_LIMIT (14,000) -> map/reduce with mapLimit 4000
    const chunkA = 'Alpha topic '.repeat(400);
    const chunkB = 'Beta topic '.repeat(400);
    const chunkC = 'Gamma topic '.repeat(400);
    const chunkD = 'Delta topic '.repeat(400);

    loadDocumentSource.mockResolvedValue({
      doc: { fileExt: 'pdf' },
      source: 'markdown',
      unit: 'page',
      chunks: [
        { pageStart: 1, pageEnd: 1, content: chunkA },
        { pageStart: 2, pageEnd: 2, content: chunkB },
        { pageStart: 3, pageEnd: 3, content: chunkC },
        { pageStart: 4, pageEnd: 4, content: chunkD },
      ],
    });

    let batchCallCount = 0;
    chatCompletion.mockImplementation(async ({ onDelta }) => {
      batchCallCount++;
      onDelta?.(`Chunk token 1 for call ${batchCallCount} `);
      onDelta?.(`Chunk token 2 for call ${batchCallCount}`);
      return { text: `Completed content for call ${batchCallCount}` };
    });

    await generateSummary({
      userId: UID,
      documentId: DID,
      kind: 'DETAILED',
      jobId,
    });

    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.batches).toBeDefined();
    const batchIndices = Object.keys(snapshot.batches).map(Number);
    expect(batchIndices.length).toBeGreaterThan(1);

    for (const idx of batchIndices) {
      expect(snapshot.batches[idx].status).toBe('completed');
      expect(snapshot.batches[idx].text).toContain('Completed content for call');
    }
  });

  it('3. Reused checkpoint batches emit batch_completed with reused: true and avoid AI call', async () => {
    const jobId = 'job-reused-stream-003';
    const chunkA = 'Persistent topic A '.repeat(400);
    const chunkB = 'Persistent topic B '.repeat(400);
    const chunkC = 'Persistent topic C '.repeat(400);
    const chunkD = 'Persistent topic D '.repeat(400);

    loadDocumentSource.mockResolvedValue({
      doc: { fileExt: 'pdf' },
      source: 'markdown',
      unit: 'page',
      chunks: [
        { pageStart: 1, pageEnd: 1, content: chunkA },
        { pageStart: 2, pageEnd: 2, content: chunkB },
        { pageStart: 3, pageEnd: 3, content: chunkC },
        { pageStart: 4, pageEnd: 4, content: chunkD },
      ],
    });

    const { batchSignature } = await import('../src/services/ai/tasks.js');
    const sig0 = batchSignature([`[page 1] ${chunkA}`], 'openai-compatible', 'ternary-bonsai-2-27b');

    prisma.summary.findMany.mockResolvedValue([
      {
        kind: 'DETAILED',
        partials: {
          provider: 'openai-compatible',
          model: 'ternary-bonsai-2-27b',
          batches: {
            '0': { sig: sig0, text: 'Previously saved summary of Part 1' },
          },
        },
      },
    ]);

    chatCompletion.mockImplementation(async ({ onDelta }) => {
      onDelta?.('Newly generated summary for Part 2');
      return { text: 'Newly generated summary for Part 2' };
    });

    await generateSummary({
      userId: UID,
      documentId: DID,
      kind: 'DETAILED',
      jobId,
    });

    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.batches['0']).toBeDefined();
    expect(snapshot.batches['0'].status).toBe('completed');
    expect(snapshot.batches['0'].reused).toBe(true);
    expect(snapshot.batches['0'].text).toBe('Previously saved summary of Part 1');
  });

  it('4. Combine stage streams combine_started, combine_delta, and combine_completed', async () => {
    const jobId = 'job-combine-stream-004';
    const partials = [
      'Summary of unit 1: Sorting and arrays',
      'Summary of unit 2: Linked lists and trees',
    ];

    chatCompletion.mockImplementation(async ({ onDelta }) => {
      onDelta?.('# Final Synthesis\n');
      onDelta?.('Data structures are unified into memory hierarchies.');
      return { text: '# Final Synthesis\nData structures are unified into memory hierarchies.' };
    });

    const result = await reducePartials(partials, {
      instruction: 'Merge into a coherent summary',
      cfg: { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b' },
      jobId,
    });

    expect(result).toContain('# Final Synthesis');
    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).toBe('# Final Synthesis\nData structures are unified into memory hierarchies.');
  });

  it('5. hydrateSummaryBatches populates stream snapshot on late subscribe or refresh', () => {
    const jobId = 'job-late-subscriber-005';
    const batchesMap = {
      '0': { text: 'Checkpoint Batch 0 text' },
      '1': { text: 'Checkpoint Batch 1 text' },
      '2': { text: 'Checkpoint Batch 2 text' },
    };

    hydrateSummaryBatches(jobId, batchesMap, 5);

    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.batches['0'].text).toBe('Checkpoint Batch 0 text');
    expect(snapshot.batches['1'].text).toBe('Checkpoint Batch 1 text');
    expect(snapshot.batches['2'].text).toBe('Checkpoint Batch 2 text');
    expect(snapshot.batches['0'].total).toBe(5);
    expect(snapshot.batches['0'].status).toBe('completed');
    expect(snapshot.batches['0'].reused).toBe(true);
  });

  it('6. Direct detailed summary streams progressive text_delta with sections and formatting', async () => {
    const jobId = 'job-direct-detailed-006';
    loadDocumentSource.mockResolvedValue({
      doc: { fileExt: 'pdf' },
      source: 'markdown',
      unit: 'page',
      chunks: [
        { pageStart: 1, pageEnd: 1, content: 'Short document about operating system scheduling.' },
      ],
    });

    chatCompletion.mockImplementation(async ({ onDelta }) => {
      onDelta?.('## CPU Scheduling\n');
      onDelta?.('- **FCFS**: First Come First Served\n');
      onDelta?.('- **Round Robin**: Time sliced preemptive scheduling\n');
      return { text: '## CPU Scheduling\n- **FCFS**: First Come First Served\n- **Round Robin**: Time sliced preemptive scheduling\n' };
    });

    const summary = await generateSummary({
      userId: UID,
      documentId: DID,
      kind: 'DETAILED',
      jobId,
    });

    expect(summary).toBeDefined();
    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).toContain('## CPU Scheduling');
    expect(snapshot.streamedText).toContain('Round Robin');
  });

  it('7. Concurrent map batches stream to distinct indexed buffers without interleaving', () => {
    const jobId = 'job-concurrent-batches-007';

    // Simulate concurrent workers streaming deltas at the same time
    publishJobEvent(jobId, 'batch_started', { batchIndex: 0, total: 2 });
    publishJobEvent(jobId, 'batch_started', { batchIndex: 1, total: 2 });

    publishJobEvent(jobId, 'batch_delta', { batchIndex: 0, total: 2, text: 'Alpha 1 ' });
    publishJobEvent(jobId, 'batch_delta', { batchIndex: 1, total: 2, text: 'Beta 1 ' });
    publishJobEvent(jobId, 'batch_delta', { batchIndex: 0, total: 2, text: 'Alpha 2' });
    publishJobEvent(jobId, 'batch_delta', { batchIndex: 1, total: 2, text: 'Beta 2' });

    publishJobEvent(jobId, 'batch_completed', { batchIndex: 0, total: 2, text: 'Alpha 1 Alpha 2' });
    publishJobEvent(jobId, 'batch_completed', { batchIndex: 1, total: 2, text: 'Beta 1 Beta 2' });

    const snapshot = getJobSnapshot(jobId);
    expect(snapshot.batches[0].text).toBe('Alpha 1 Alpha 2');
    expect(snapshot.batches[1].text).toBe('Beta 1 Beta 2');

    // Assembling in numeric key order gives exact natural document order
    const ordered = [0, 1].map((idx) => snapshot.batches[idx].text).join('\n\n');
    expect(ordered).toBe('Alpha 1 Alpha 2\n\nBeta 1 Beta 2');
  });

  it('8. Final combine pass transitions cleanly and sets streamedText for final reading', () => {
    const jobId = 'job-combine-replace-008';

    // 1. Initial working draft in map stage
    publishJobEvent(jobId, 'batch_started', { batchIndex: 0, total: 1 });
    publishJobEvent(jobId, 'batch_completed', { batchIndex: 0, total: 1, text: 'Draft section text' });

    let snapshot = getJobSnapshot(jobId);
    expect(snapshot.batches[0].text).toBe('Draft section text');

    // 2. Final combine begins -> clears draft for final pass
    publishJobEvent(jobId, 'combine_started', { level: 0, groupIndex: 0, totalGroups: 1, isFinalPass: true });
    publishJobEvent(jobId, 'clear_draft', { stage: 'final combine' });

    snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).toBe('');

    // 3. Final summary streams in
    publishJobEvent(jobId, 'combine_delta', { level: 0, groupIndex: 0, isFinalPass: true, text: '# Final Summary\nClean output' });
    publishJobEvent(jobId, 'text_delta', { text: '# Final Summary\nClean output' });

    snapshot = getJobSnapshot(jobId);
    expect(snapshot.streamedText).toBe('# Final Summary\nClean output');
    expect(snapshot.combine.draft).toBe('# Final Summary\nClean output');
  });
});
//
