import { Readable } from 'node:stream';
import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

// Spy on the telemetry write path (mock prisma)
vi.mock('../src/lib/prisma.js', () => ({
  prisma: { aiUsageLog: { create: vi.fn().mockResolvedValue({}) } },
  waitForDatabase: vi.fn(),
}));

const { chatCompletion, normalizeBaseUrl } = await import('../src/services/ai/provider.js');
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

  it('does not retry reasoning exhaustion or length-cut empty output and records consumed tokens including reasoningTokens', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          model: 'ternary-bonsai-2-27b',
          choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }],
          usage: {
            prompt_tokens: 900,
            completion_tokens: 2048,
            total_tokens: 2948,
            completion_tokens_details: { reasoning_tokens: 2048 },
          },
        }),
    });
    const err = await chatCompletion({
      provider: 'openai-compatible',
      baseUrl: 'https://api.darkbloom.dev/v1',
      apiKey: 'sk-test-secret-123456',
      model: 'ternary-bonsai-2-27b',
      messages: [{ role: 'user', content: 'hi' }],
      meta: { userId: 'u1', feature: 'assistant', operationId: 'op-exhaust' },
    }).catch((e) => e);

    expect(err.transient).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(prisma.aiUsageLog.create).toHaveBeenCalledTimes(1);
    const arg = prisma.aiUsageLog.create.mock.calls[0][0].data;
    expect(arg.status).toBe('error');
    expect(arg.inputTokens).toBe(900);
    expect(arg.outputTokens).toBe(2048);
    expect(arg.totalTokens).toBe(2948);
    expect(arg.reasoningTokens).toBe(2048);
  });

  it('does not retry reasoning exhaustion even without finish_reason=length when all output tokens were reasoning', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          model: 'ternary-bonsai-2-27b',
          choices: [{ index: 0, message: { role: 'assistant', content: '   ' }, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: 300,
            completion_tokens: 512,
            total_tokens: 812,
            completion_tokens_details: { reasoning_tokens: 512 },
          },
        }),
    });
    const err = await chatCompletion({
      provider: 'openai-compatible',
      baseUrl: 'https://api.darkbloom.dev/v1',
      apiKey: 'sk-test-secret-123456',
      model: 'ternary-bonsai-2-27b',
      messages: [{ role: 'user', content: 'hi' }],
      meta: { userId: 'u1', feature: 'assistant', operationId: 'op-exhaust-2' },
    }).catch((e) => e);

    expect(err.transient).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(prisma.aiUsageLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.aiUsageLog.create.mock.calls[0][0].data.reasoningTokens).toBe(512);
  });

  it('scrubs echoed API keys and bearer tokens from provider error messages', async () => {
    const secret = 'custom-secret-key-987654';
    fetchMock.mockResolvedValue(
      httpError(429, `Rate limit for ${secret}, Authorization: Bearer sk-proj-abcdef12345678, key=AIzaSyDummyKey123456789`)
    );
    const err = await chatCompletion({ ...CFG, apiKey: secret, meta: META }).catch((e) => e);
    expect(err.message).not.toContain(secret);
    expect(err.message).not.toContain('sk-proj-abcdef12345678');
    expect(err.message).not.toContain('AIzaSyDummyKey123456789');
    expect(err.message).toContain('***REDACTED***');
  });

  it('normalizes trailing slashes in base URLs without corrupting paths or query params', async () => {
    expect(normalizeBaseUrl('https://api.darkbloom.dev/v1/')).toBe('https://api.darkbloom.dev/v1');
    expect(normalizeBaseUrl('https://api.darkbloom.dev/v1///')).toBe('https://api.darkbloom.dev/v1');
    expect(normalizeBaseUrl('https://api.darkbloom.dev/v1')).toBe('https://api.darkbloom.dev/v1');
    expect(normalizeBaseUrl('http://localhost:11434/')).toBe('http://localhost:11434');
    expect(normalizeBaseUrl('https://proxy.example.com/v1/?api-version=2025-01')).toBe(
      'https://proxy.example.com/v1?api-version=2025-01'
    );

    fetchMock.mockResolvedValue(okWithUsage({ prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }));
    await chatCompletion({ ...CFG, baseUrl: 'https://api.darkbloom.dev/v1///' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.darkbloom.dev/v1/chat/completions');

    fetchMock.mockResolvedValue(okWithUsage({ prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }));
    await chatCompletion({ ...CFG, baseUrl: 'https://proxy.example.com/v1/?api-version=2025-01' });
    expect(fetchMock.mock.calls[1][0]).toBe('https://proxy.example.com/v1/chat/completions?api-version=2025-01');
  });

  it('clears the outer deadline timer after success, failure, and cancellation', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');

    // Success
    fetchMock.mockResolvedValueOnce(okWithUsage({ prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }));
    await chatCompletion({ ...CFG, timeoutMs: 30_000 });
    expect(clearSpy.mock.calls.length).toBeGreaterThanOrEqual(2); // inner + outer

    // Failure (non-retryable 401)
    clearSpy.mockClear();
    fetchMock.mockResolvedValueOnce(httpError(401, 'Invalid API key'));
    await chatCompletion({ ...CFG, timeoutMs: 30_000 }).catch(() => {});
    expect(clearSpy.mock.calls.length).toBeGreaterThanOrEqual(2); // inner + outer

    // Cancellation
    clearSpy.mockClear();
    const ac = new AbortController();
    fetchMock.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      }, { once: true });
      setTimeout(() => ac.abort(), 5);
    }));
    await chatCompletion({ ...CFG, timeoutMs: 30_000, signal: ac.signal }).catch(() => {});
    expect(clearSpy.mock.calls.length).toBeGreaterThanOrEqual(2); // inner + outer

    clearSpy.mockRestore();
  });

  it('calls onBeforeFinalize before awaiting usage write on streams and logs cancelled streams with queue/ttft telemetry', async () => {
    const order = [];
    prisma.aiUsageLog.create.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push('usage-persisted');
      return {};
    });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: Readable.from([
        'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"!"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}\n\n',
        'data: [DONE]\n\n',
      ]),
    });

    const result = await chatCompletion({
      ...CFG,
      stream: true,
      priority: 'high',
      meta: { userId: 'u1', feature: 'assistant', operationId: 'op-stream-1' },
      onDelta: () => {},
      onBeforeFinalize: () => order.push('done-emitted'),
    });
    expect(result.text).toBe('Hi!');
    expect(order).toEqual(['done-emitted', 'usage-persisted']);
    expect(prisma.aiUsageLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.aiUsageLog.create.mock.calls[0][0].data.totalTokens).toBe(12);

    // Aborted stream records errorKind: 'cancelled'
    prisma.aiUsageLog.create.mockClear();
    const ac = new AbortController();
    async function* slowStream() {
      yield 'data: {"choices":[{"delta":{"content":"First"}}]}\n\n';
      ac.abort();
      await new Promise((r) => setTimeout(r, 50));
    }
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: Readable.from(slowStream()),
    });
    await chatCompletion({
      ...CFG,
      stream: true,
      priority: 'high',
      signal: ac.signal,
      meta: { userId: 'u1', feature: 'assistant', operationId: 'op-stream-cancel' },
    }).catch(() => {});
    expect(prisma.aiUsageLog.create).toHaveBeenCalledTimes(1);
    const cancelRow = prisma.aiUsageLog.create.mock.calls[0][0].data;
    expect(cancelRow.status).toBe('error');
    expect(cancelRow.errorKind).toBe('cancelled');
  });
});
//
