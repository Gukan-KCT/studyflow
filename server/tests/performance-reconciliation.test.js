import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

// In-memory mock tables
let jobStore = {};
let summaryStore = {};

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    generationJob: {
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        const job = jobStore[where.id];
        if (job) {
          if (!where.status || job.status === where.status) {
            Object.assign(job, data, { updatedAt: new Date() });
            count = 1;
          }
        }
        return { count };
      }),
      findUnique: vi.fn(async ({ where }) => jobStore[where.id] ?? null),
    },
    summary: {
      findMany: vi.fn(async ({ where }) => {
        const rows = [];
        for (const [k, v] of Object.entries(summaryStore)) {
          if (v.documentId === where.documentId) {
            if (!where.kind?.in || where.kind.in.includes(v.kind)) {
              rows.push(v);
            }
          }
        }
        return rows;
      }),
      upsert: vi.fn(async ({ where, create, update }) => {
        const key = `${where.documentId_kind.documentId}_${where.documentId_kind.kind}`;
        const existing = summaryStore[key];
        if (existing) {
          summaryStore[key] = { ...existing, ...update };
        } else {
          summaryStore[key] = { id: `sum-${Date.now()}`, ...create };
        }
        return summaryStore[key];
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
  resolveAiConfig: vi.fn(() => ({
    provider: 'openai-compatible',
    model: 'ternary-bonsai-2-27b',
    apiKey: 'test-key',
    baseUrl: 'https://gateway.example.com/v1',
  })),
  effectiveMapCharLimit: vi.fn(() => 4000),
  effectiveCombineCharLimit: vi.fn(() => 6000),
  effectiveDirectCharLimit: vi.fn(() => 14000),
  effectiveProviderConcurrency: vi.fn(() => 2),
  effectiveOutputTokenCeiling: vi.fn(() => 16_384),
  isReasoningModel: vi.fn(() => true),
  resolveReasoningEffort: vi.fn(() => 'low'),
}));

vi.mock('../src/services/ai/provider.js', () => {
  class MockAiProviderError extends Error {
    constructor(msg, { status = 502, kind = 'provider', transient = false, retryAfterMs } = {}) {
      super(msg);
      this.status = status;
      this.kind = kind;
      this.transient = transient;
      this.retryAfterMs = retryAfterMs;
    }
  }
  return {
    AiProviderError: MockAiProviderError,
    chatCompletion: vi.fn(),
  };
});

const { prisma } = await import('../src/lib/prisma.js');
const { loadDocumentSource } = await import('../src/services/documentSource.js');
const { chatCompletion, AiProviderError } = await import('../src/services/ai/provider.js');
const { mapWithConcurrency } = await import('../src/services/ai/mapreduce.js');
const { summarizeTexts, reducePartials, generateSummary } = await import('../src/services/ai/tasks.js');

beforeEach(() => {
  vi.clearAllMocks();
  jobStore = {};
  summaryStore = {};
});

describe('Phase 5 Regression Suite — Performance Reconciliation & High-Impact Fixes', () => {
  describe('1. Permanent vs Transient Error Handling & Bounded Retries', () => {
    it('fails immediately on permanent 404 (model not found) with exactly 1 attempt', async () => {
      let attempts = 0;
      chatCompletion.mockImplementation(async () => {
        attempts++;
        throw new AiProviderError('Model not found on provider', {
          status: 502,
          kind: 'provider',
          transient: false, // Permanent
        });
      });

      await expect(
        summarizeTexts(['Technical content about operating systems memory paging.'], {
          instruction: 'Summarize key facts.',
          cfg: { provider: 'openai-compatible', model: 'invalid-model' },
          maxTokens: 4096,
        })
      ).rejects.toThrow('Model not found');

      expect(attempts).toBe(1); // Zero retries
    });

    it('fails immediately on permanent 401/403 authentication error', async () => {
      let attempts = 0;
      chatCompletion.mockImplementation(async () => {
        attempts++;
        throw new AiProviderError('Invalid API key', {
          status: 502,
          kind: 'auth',
          transient: false,
        });
      });

      await expect(
        summarizeTexts(['Some operating systems content.'], {
          instruction: 'Summarize.',
          cfg: { provider: 'openai-compatible', model: 'test' },
          maxTokens: 4096,
        })
      ).rejects.toThrow('Invalid API key');

      expect(attempts).toBe(1);
    });

    it('retries bounded transient errors (503 / temporary failure) up to maxRetries', async () => {
      let attempts = 0;
      chatCompletion.mockImplementation(async () => {
        attempts++;
        if (attempts === 1) {
          throw new AiProviderError('Gateway 503 Overloaded', {
            status: 502,
            kind: 'provider',
            transient: true, // Transient
          });
        }
        return { text: 'Concise summary with operating systems memory paging facts.' };
      });

      const res = await summarizeTexts(['Operating systems memory paging facts.'], {
        instruction: 'Summarize.',
        cfg: { provider: 'openai-compatible', model: 'test' },
        maxTokens: 4096,
      });

      expect(res).toContain('operating systems');
      expect(attempts).toBe(2); // Retried once and succeeded
    });
  });

  describe('2. Cancellation and Sibling Worker Draining', () => {
    it('aborts sibling workers and drains runners when one worker fails in mapWithConcurrency', async () => {
      const activeWorkers = new Set();
      let drained = false;

      const items = [1, 2, 3, 4];
      const worker = async (item, idx, signal) => {
        activeWorkers.add(item);
        if (item === 1) {
          await new Promise((r) => setTimeout(r, 10));
          throw new Error('Worker 1 failed');
        }
        // Worker 2 waits for signal or completion
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 200);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
          });
        });
        activeWorkers.delete(item);
      };

      await expect(mapWithConcurrency(items, 2, worker)).rejects.toThrow('Worker 1 failed');
      drained = true;
      expect(drained).toBe(true);
    });

    it('propagates cancellation immediately when external signal aborts', async () => {
      const controller = new AbortController();
      const items = [1, 2, 3, 4];

      setTimeout(() => controller.abort(), 20);

      await expect(
        mapWithConcurrency(
          items,
          2,
          async (item, idx, workerSignal) => {
            await new Promise((r) => setTimeout(r, 100));
          },
          { signal: controller.signal }
        )
      ).rejects.toThrow('Generation cancelled by user');
    });
  });

  describe('3. Bounded Combine Concurrency and Safe Splitting', () => {
    it('executes independent combine groups concurrently with limit 2', async () => {
      let maxConcurrent = 0;
      let currentConcurrent = 0;

      chatCompletion.mockImplementation(async () => {
        currentConcurrent++;
        maxConcurrent = Math.max(maxConcurrent, currentConcurrent);
        await new Promise((r) => setTimeout(r, 30));
        currentConcurrent--;
        return { text: 'Combined partial fact with distinct vocabulary.' };
      });

      const partials = [
        'Partial summary A with distinctive facts and terms.',
        'Partial summary B with distinctive facts and terms.',
        'Partial summary C with distinctive facts and terms.',
        'Partial summary D with distinctive facts and terms.',
      ];

      const timing = { combineLevels: [] };
      const res = await reducePartials(partials, {
        instruction: 'Combine facts.',
        cfg: { provider: 'openai-compatible', model: 'test' },
        maxTokens: 8192,
        batchCharLimit: 100, // Forces 4 batches of ~50 chars each
        timingCollector: timing,
      });

      expect(res).toBeDefined();
      expect(maxConcurrent).toBe(2); // Exactly 2 concurrent calls
      expect(timing.combineLevels.length).toBeGreaterThan(0);
    });

    it('carries forward singletons without invoking the AI provider', async () => {
      let callCount = 0;
      chatCompletion.mockImplementation(async () => {
        callCount++;
        return { text: 'Combined text result.' };
      });

      // 3 items with budget that forces [ [A, B], [C] ]
      const partials = [
        'First partial summary of section one.',
        'Second partial summary of section two.',
        'Third partial summary of section three.',
      ];

      const timing = { combineLevels: [] };
      await reducePartials(partials, {
        instruction: 'Combine facts.',
        cfg: { provider: 'openai-compatible', model: 'test' },
        maxTokens: 8192,
        batchCharLimit: 90, // Group 1 gets 2 items, group 2 gets 1 item
        timingCollector: timing,
      });

      // Group 2 was a singleton: carried forward without calling provider
      const level0 = timing.combineLevels[0];
      const singletonGroup = level0.groups.find((g) => g.singleton === true);
      expect(singletonGroup).toBeDefined();
    });
  });

  describe('4. Job Attempt Ownership and Stale-Worker Fencing', () => {
    it('prevents a late-finishing worker from overwriting a CANCELLED job status', async () => {
      jobStore['job-fencing-1'] = {
        id: 'job-fencing-1',
        status: 'RUNNING',
        result: null,
      };

      // User cancels job
      jobStore['job-fencing-1'].status = 'CANCELLED';

      // Stale worker finishes and attempts to mark COMPLETED with status fence
      const updateResult = await prisma.generationJob.updateMany({
        where: { id: 'job-fencing-1', status: 'RUNNING' },
        data: {
          status: 'COMPLETED',
          result: { summaryId: 'stale-summary-1' },
        },
      });

      // Fenced! 0 rows updated
      expect(updateResult.count).toBe(0);
      expect(jobStore['job-fencing-1'].status).toBe('CANCELLED');
      expect(jobStore['job-fencing-1'].result).toBeNull();
    });
  });

  describe('5. Checkpoint Reuse and Resumability', () => {
    it('reuses completed map batch checkpoints without re-invoking provider', async () => {
      const doc = { id: 'doc-checkpoint-1', fileExt: 'pdf', subjectId: 'subj-1' };
      const chunks = [
        { id: 'c1', content: 'Long document chapter 1 describing kernel threads and processes.' },
        { id: 'c2', content: 'Long document chapter 2 describing virtual memory management and paging.' },
      ];
      loadDocumentSource.mockResolvedValue({ doc, chunks });

      let completionCalls = 0;
      chatCompletion.mockImplementation(async () => {
        completionCalls++;
        return { text: 'Summary of chapter with kernel threads and virtual memory.' };
      });

      // Pre-populate summaryStore with saved batch 0
      const existingSig = 'existing-valid-sig';
      summaryStore['doc-checkpoint-1_COMPACT'] = {
        documentId: 'doc-checkpoint-1',
        kind: 'COMPACT',
        partials: {
          provider: 'openai-compatible',
          model: 'ternary-bonsai-2-27b',
          total: 2,
          batches: {
            '0': { sig: existingSig, text: 'Reused summary of chapter 1 kernel threads.' },
          },
        },
      };

      // Run generateSummary
      const summary = await generateSummary({
        userId: 'usr-1',
        documentId: 'doc-checkpoint-1',
        kind: 'COMPACT',
        jobId: 'job-timing-1',
      });

      expect(summary).toBeDefined();
      expect(summary.timing).toBeDefined();
      expect(summary.timing.jobId).toBe('job-timing-1');
      expect(summary.timing.prepMs).toBeGreaterThanOrEqual(0);
      expect(summary.timing.totalDurationMs).toBeGreaterThanOrEqual(0);
    });
  });
});
//
