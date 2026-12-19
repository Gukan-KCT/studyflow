import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

// Mock prisma so telemetry tests never touch the database
vi.mock('../src/lib/prisma.js', () => ({
  prisma: { aiUsageLog: { create: vi.fn().mockResolvedValue({}) } },
  waitForDatabase: vi.fn(),
}));

const { extractUsage, trackUsage, newOperationId, newRequestId } = await import('../src/services/usage.js');
const { estimateCostUsd, PRICING_META } = await import('../src/services/ai/pricing.js');
const { prisma } = await import('../src/lib/prisma.js');
const { logger } = await import('../src/logger.js');

describe('extractUsage — provider-specific metadata', () => {
  it('parses OpenAI-style usage including cached and reasoning details', () => {
    const u = extractUsage('openai', {
      prompt_tokens: 100,
      completion_tokens: 40,
      total_tokens: 140,
      prompt_tokens_details: { cached_tokens: 60 },
      completion_tokens_details: { reasoning_tokens: 12 },
    });
    expect(u).toEqual({ inputTokens: 100, outputTokens: 40, totalTokens: 140, cachedTokens: 60, reasoningTokens: 12 });
  });

  it('parses Groq responses (reasoning tokens via reasoning_tokens field)', () => {
    const u = extractUsage('groq', { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30, reasoning_tokens: 8 });
    expect(u.reasoningTokens).toBe(8);
    expect(u.totalTokens).toBe(30);
  });

  it('parses OpenRouter-style cache_discount', () => {
    const u = extractUsage('openai-compatible', {
      prompt_tokens: 50,
      completion_tokens: 5,
      prompt_tokens_details: { cache_discount: 25 },
    });
    expect(u.cachedTokens).toBe(25);
    expect(u.totalTokens).toBe(55); // derived when the provider omits it
  });

  it('parses Gemini usageMetadata (thoughts → reasoning, cachedContent → cached)', () => {
    const u = extractUsage('gemini', {
      promptTokenCount: 1000,
      candidatesTokenCount: 200,
      totalTokenCount: 1300,
      thoughtsTokenCount: 100,
      cachedContentTokenCount: 400,
    });
    expect(u).toEqual({ inputTokens: 1000, outputTokens: 200, totalTokens: 1300, cachedTokens: 400, reasoningTokens: 100 });
  });

  it('parses Anthropic usage blocks', () => {
    const u = extractUsage('anthropic', { input_tokens: 70, output_tokens: 30, cache_read_input_tokens: 20 });
    expect(u.inputTokens).toBe(70);
    expect(u.outputTokens).toBe(30);
    expect(u.totalTokens).toBe(100);
    expect(u.cachedTokens).toBe(20);
  });

  it('returns null token counts when the provider reports no usage', () => {
    const u = extractUsage('groq', undefined);
    expect(u).toBeNull();
  });
});

describe('estimateCostUsd', () => {
  it('computes input/output cost for a priced model', () => {
    const cost = estimateCostUsd('groq', 'llama-3.3-70b-versatile', {
      inputTokens: 1_000_000, outputTokens: 1_000_000, totalTokens: 2_000_000,
    });
    // 0.59 + 0.79 = 1.38
    expect(cost).toBeCloseTo(1.38, 4);
  });

  it('bills cached tokens at the cached rate without double counting (OpenAI)', () => {
    const cost = estimateCostUsd('openai', 'gpt-4o-mini', {
      inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 500_000,
    });
    // 500k at 0.15 + 500k at 0.075 = 0.075 + 0.0375 = 0.1125
    expect(cost).toBeCloseTo(0.1125, 4);
  });

  it('returns null (cost unavailable) for unpriced models or missing tokens', () => {
    expect(estimateCostUsd('gemini', 'gemini-3.8-flash', { inputTokens: 5, outputTokens: 5 })).toBeNull();
    expect(estimateCostUsd('groq', 'llama-3.3-70b-versatile', { inputTokens: null, outputTokens: null })).toBeNull();
  });

  it('exposes pricing metadata for UI labeling', () => {
    expect(PRICING_META.disclaimer).toMatch(/Estimates only/i);
    expect(PRICING_META.updatedAt).toBeTruthy();
  });
});

describe('trackUsage', () => {
  beforeEach(() => {
    prisma.aiUsageLog.create.mockClear();
  });

  it('writes one record with provider-reported tokens and marks them non-estimated', async () => {
    await trackUsage({
      userId: 'u1', feature: 'summaries', operationId: 'op1', provider: 'groq', model: 'llama-3.3-70b-versatile',
      requestId: 'r1', latencyMs: 120,
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cachedTokens: null, reasoningTokens: null },
    });
    const arg = prisma.aiUsageLog.create.mock.calls[0][0].data;
    expect(arg.status).toBe('success');
    expect(arg.inputTokens).toBe(10);
    expect(arg.tokensEstimated).toBe(false);
    expect(arg.costUsd).not.toBeNull();
  });

  it('logs errors with their category and null tokens', async () => {
    await trackUsage({
      userId: 'u1', feature: 'tutor', operationId: 'op2', provider: 'gemini', model: 'm',
      requestId: 'r2', latencyMs: 30000, error: { kind: 'rate_limit' },
    });
    const arg = prisma.aiUsageLog.create.mock.calls[0][0].data;
    expect(arg.status).toBe('error');
    expect(arg.errorKind).toBe('rate_limit');
    expect(arg.inputTokens).toBeNull();
  });

  it('never throws when the database write fails', async () => {
    prisma.aiUsageLog.create.mockRejectedValueOnce(new Error('db down'));
    await expect(
      trackUsage({ userId: 'u1', feature: 'f', operationId: 'o', provider: 'p', model: 'm', latencyMs: 1 })
    ).resolves.toBeUndefined();
  });

  it('skips logging when instrumentation metadata is missing', async () => {
    await trackUsage({ provider: 'groq', model: 'm', latencyMs: 1 });
    expect(prisma.aiUsageLog.create).not.toHaveBeenCalled();
  });

  it('generates distinct request ids per attempt under one operation id', () => {
    const op = newOperationId();
    expect(newRequestId()).not.toBe(newRequestId());
    expect(op).toBeTruthy();
  });

  it('keeps null queueWaitMs and ttftMs as null rather than coercing to 0 in telemetry logs', async () => {
    const spy = vi.spyOn(logger, 'info').mockImplementation(() => {});
    try {
      await trackUsage({
        userId: 'u1',
        feature: 'assistant',
        operationId: 'op-null-ttft',
        provider: 'openai-compatible',
        model: 'm',
        requestId: 'r-null-ttft',
        latencyMs: 500,
        queueWaitMs: null,
        ttftMs: null,
        error: { kind: 'cancelled' },
      });
      expect(spy).toHaveBeenCalledWith(
        'ai inference telemetry',
        expect.objectContaining({ queueWaitMs: null, ttftMs: null, errorKind: 'cancelled' })
      );
      const arg = prisma.aiUsageLog.create.mock.calls[0][0].data;
      expect(arg.queueWaitMs).toBeNull();
      expect(arg.ttftMs).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('persists numeric queueWaitMs and ttftMs columns into AiUsageLog', async () => {
    await trackUsage({
      userId: 'u1',
      feature: 'assistant',
      operationId: 'op-q-ttft',
      provider: 'openai-compatible',
      model: 'm',
      requestId: 'r-q-ttft',
      latencyMs: 1200,
      queueWaitMs: 84.4,
      ttftMs: 412.6,
    });
    const arg = prisma.aiUsageLog.create.mock.calls[0][0].data;
    expect(arg.queueWaitMs).toBe(84);
    expect(arg.ttftMs).toBe(413);
  });
});
//
