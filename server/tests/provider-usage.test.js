import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

// Spy on the telemetry write path (mock prisma)
vi.mock('../src/lib/prisma.js', () => ({
  prisma: { aiUsageLog: { create: vi.fn().mockResolvedValue({}) } },
  waitForDatabase: vi.fn(),
}));

const { chatCompletion } = await import('../src/services/ai/provider.js');
const { prisma } = await import('../src/lib/prisma.js');

const META = { userId: 'u1', feature: 'summaries', operationId: 'op-fixed' };

function okWithUsage(usage) {
  const payload = {
    model: 'llama-3.3-70b-versatile',
    choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
    ...(usage ? { usage } : {}),
  };
  return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
}

function httpError(status, message) {
  return { ok: false, status, text: async () => JSON.stringify({ error: { message } }) };
}

function networkError(code) {
  const cause = Object.assign(new Error(`${code} failure`), { code });
  const err = new TypeError('fetch failed');
  err.cause = cause;
  throw err;
}

const CFG = {
  provider: 'groq',
  apiKey: 'gsk-test',
  model: 'llama-3.3-70b-versatile',
  messages: [{ role: 'user', content: 'hi' }],
};

beforeEach(() => {
  fetchMock.mockReset();
  prisma.aiUsageLog.create.mockClear();
});

describe('provider adapter telemetry (per-attempt, exactly once)', () => {
  it('logs one success record with provider-reported usage', async () => {
    fetchMock.mockResolvedValue(okWithUsage({ prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }));
    const result = await chatCompletion({ ...CFG, meta: META });
    expect(result.text).toBe('OK');
    expect(prisma.aiUsageLog.create).toHaveBeenCalledTimes(1);
    const arg = prisma.aiUsageLog.create.mock.calls[0][0].data;
    expect(arg.feature).toBe('summaries');
    expect(arg.operationId).toBe('op-fixed');
    expect(arg.status).toBe('success');
    expect(arg.inputTokens).toBe(12);
    expect(arg.outputTokens).toBe(8);
    expect(arg.tokensEstimated).toBe(false);
    expect(arg.costUsd).not.toBeNull(); // llama-3.3-70b is priced
  });

  it('logs a success with null tokens when the provider sends no usage metadata', async () => {
    fetchMock.mockResolvedValue(okWithUsage(undefined));
    await chatCompletion({ ...CFG, meta: META });
    const arg = prisma.aiUsageLog.create.mock.calls[0][0].data;
    expect(arg.inputTokens).toBeNull();
    expect(arg.totalTokens).toBeNull();
    expect(arg.status).toBe('success');
  });

  it('logs every retried attempt separately (stable operationId, distinct requestIds)', async () => {
    fetchMock
      .mockImplementationOnce(() => networkError('ECONNRESET')) // transient → retried
      .mockImplementationOnce(() => okWithUsage({ prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 }));
    const result = await chatCompletion({ ...CFG, meta: META });
    expect(result.text).toBe('OK');
    expect(prisma.aiUsageLog.create).toHaveBeenCalledTimes(2);

    const first = prisma.aiUsageLog.create.mock.calls[0][0].data;
    const second = prisma.aiUsageLog.create.mock.calls[1][0].data;
    expect(first.status).toBe('error');
    expect(first.errorKind).toBe('network');
    expect(second.status).toBe('success');
    expect(first.operationId).toBe('op-fixed');
    expect(second.operationId).toBe('op-fixed');
    expect(first.requestId).not.toBe(second.requestId);
  });

  it('logs provider errors (429) with the rate_limit category', async () => {
    fetchMock.mockResolvedValue(httpError(429, 'Rate limit reached (TPM)'));
    await chatCompletion({ ...CFG, meta: META }).catch(() => {});
    expect(prisma.aiUsageLog.create).toHaveBeenCalledTimes(1);
    const arg = prisma.aiUsageLog.create.mock.calls[0][0].data;
    expect(arg.status).toBe('error');
    expect(arg.errorKind).toBe('rate_limit');
  });

  it('does NOT log validation failures that happen before any provider request', async () => {
    await chatCompletion({ ...CFG, apiKey: '', meta: META }).catch(() => {});
    await chatCompletion({ ...CFG, model: '', meta: META }).catch(() => {});
    expect(prisma.aiUsageLog.create).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not double-log: one record per attempt even on auth errors (no retry)', async () => {
    fetchMock.mockResolvedValue(httpError(401, 'Invalid API Key'));
    await chatCompletion({ ...CFG, meta: META }).catch(() => {});
    expect(prisma.aiUsageLog.create).toHaveBeenCalledTimes(1);
  });

  it('keeps generation working when the usage write itself fails', async () => {
    prisma.aiUsageLog.create.mockRejectedValueOnce(new Error('telemetry db down'));
    fetchMock.mockResolvedValue(okWithUsage({ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }));
    const result = await chatCompletion({ ...CFG, meta: META });
    expect(result.text).toBe('OK'); // generation unaffected
  });

  it('works uninstrumented (no meta) without logging', async () => {
    fetchMock.mockResolvedValue(okWithUsage({ prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }));
    await chatCompletion(CFG);
    expect(prisma.aiUsageLog.create).not.toHaveBeenCalled();
  });
});
//
