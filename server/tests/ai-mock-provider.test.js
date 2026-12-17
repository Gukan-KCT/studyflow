import { describe, it, expect, vi } from 'vitest';
import { AiMockProvider } from './helpers/aiMock.js';
import { AiProviderError } from '../src/services/ai/provider.js';

describe('Phase 4 — Deterministic AI Mock Provider Suite', () => {
  it('1. Normal successful text response', async () => {
    const mock = new AiMockProvider();
    mock.queueResponse({
      mode: 'SUCCESS',
      text: 'Deterministic summary of biology chapter',
      model: 'mock-gpt-4o',
    });

    const res = await mock.handleRequest({ prompt: 'Summarize chapter' });
    expect(res.text).toBe('Deterministic summary of biology chapter');
    expect(res.model).toBe('mock-gpt-4o');
    expect(res.finishReason).toBe('stop');
  });

  it('2. Incremental streaming response with onDelta callbacks', async () => {
    const mock = new AiMockProvider();
    mock.queueResponse({
      mode: 'SUCCESS',
      text: 'Alpha Beta Gamma',
      model: 'mock-stream',
    });

    const deltas = [];
    let startCalled = false;
    let usageReported = null;

    const res = await mock.handleRequest({
      stream: true,
      onStart: () => { startCalled = true; },
      onDelta: (chunk) => deltas.push(chunk),
      onUsage: (u) => { usageReported = u; },
    });

    expect(startCalled).toBe(true);
    expect(deltas.join('')).toBe('Alpha Beta Gamma');
    expect(usageReported).toEqual({ inputTokens: 100, outputTokens: 50, reasoningTokens: 0 });
    expect(res.text).toBe('Alpha Beta Gamma');
  });

  it('3. Delayed response simulation', async () => {
    const mock = new AiMockProvider();
    mock.queueResponse({
      mode: 'DELAYED',
      delayMs: 30,
      text: 'Delayed result',
    });

    const t0 = Date.now();
    const res = await mock.handleRequest({});
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeGreaterThanOrEqual(25);
    expect(res.text).toBe('Delayed result');
  });

  it('4. Empty response (triggers groundedness assertions)', async () => {
    const mock = new AiMockProvider();
    mock.queueResponse({ mode: 'EMPTY' });

    const res = await mock.handleRequest({});
    expect(res.text).toBe('');
  });

  it('5. Malformed JSON simulation', async () => {
    const mock = new AiMockProvider();
    mock.queueResponse({
      mode: 'MALFORMED_JSON',
      text: '{ "questions": [ { "q": "Broken JSON without closing brackets"',
    });

    const res = await mock.handleRequest({});
    expect(res.text).toContain('Broken JSON without closing brackets');
    expect(res.finishReason).toBe('length');
  });

  it('6. Provider error simulation (500 internal server error)', async () => {
    const mock = new AiMockProvider();
    mock.queueResponse({
      mode: 'PROVIDER_ERROR',
      status: 500,
      message: 'Provider overloaded',
    });

    await expect(mock.handleRequest({})).rejects.toThrow(AiProviderError);
    try {
      mock.queueResponse({ mode: 'PROVIDER_ERROR', status: 500 });
      await mock.handleRequest({});
    } catch (err) {
      expect(err.status).toBe(500);
      expect(err.kind).toBe('provider');
    }
  });

  it('7. Rate limit simulation with retry-after (429)', async () => {
    const mock = new AiMockProvider();
    mock.queueResponse({
      mode: 'RATE_LIMIT',
      retryAfterMs: 3500,
      message: 'Rate limit hit',
    });

    try {
      await mock.handleRequest({});
      expect.fail('Should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AiProviderError);
      expect(err.status).toBe(429);
      expect(err.kind).toBe('rate_limit');
      expect(err.retryAfterMs).toBe(3500);
      expect(err.transient).toBe(true);
    }
  });

  it('8. Timeout simulation (504 ETIMEDOUT)', async () => {
    const mock = new AiMockProvider();
    mock.queueResponse({ mode: 'TIMEOUT' });

    try {
      await mock.handleRequest({});
      expect.fail('Should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AiProviderError);
      expect(err.status).toBe(504);
      expect(err.kind).toBe('timeout');
    }
  });

  it('9. Aborted request cancellation via AbortSignal', async () => {
    const mock = new AiMockProvider();
    const controller = new AbortController();
    controller.abort();

    await expect(mock.handleRequest({ signal: controller.signal })).rejects.toThrow(/aborted/);
  });

  it('10. Partial stream followed by mid-stream network drop', async () => {
    const mock = new AiMockProvider();
    mock.queueResponse({ mode: 'STREAM_FAILURE' });

    const deltas = [];
    try {
      await mock.handleRequest({
        stream: true,
        onDelta: (chunk) => deltas.push(chunk),
      });
      expect.fail('Should have thrown mid-stream');
    } catch (err) {
      expect(deltas.length).toBeGreaterThan(0);
      expect(err).toBeInstanceOf(AiProviderError);
      expect(err.status).toBe(502);
      expect(err.kind).toBe('network');
    }
  });

  it('11. Reasoning output token exhaustion simulation', async () => {
    const mock = new AiMockProvider();
    mock.queueResponse({ mode: 'REASONING_ONLY_EXHAUSTION' });

    try {
      await mock.handleRequest({});
      expect.fail('Should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AiProviderError);
      expect(err.status).toBe(422);
      expect(err.message).toContain('spent its output-token budget on reasoning without producing visible text');
    }
  });

  it('12. Unexpected response structure', async () => {
    const mock = new AiMockProvider();
    mock.queueResponse({ mode: 'UNEXPECTED_FORMAT' });

    const res = await mock.handleRequest({});
    expect(res.text).toBeNull();
    expect(res.unexpectedKey).toBe('non_conforming_payload');
  });

  it('13. Sequential multi-turn call queueing and telemetry tracking', async () => {
    const mock = new AiMockProvider();
    mock.queueResponses([
      { mode: 'SUCCESS', text: 'Step 1: Map Batch A' },
      { mode: 'SUCCESS', text: 'Step 2: Map Batch B' },
      { mode: 'SUCCESS', text: 'Step 3: Combine Final' },
    ]);

    const r1 = await mock.handleRequest({ prompt: 'Batch 1' });
    const r2 = await mock.handleRequest({ prompt: 'Batch 2' });
    const r3 = await mock.handleRequest({ prompt: 'Combine' });

    expect(r1.text).toBe('Step 1: Map Batch A');
    expect(r2.text).toBe('Step 2: Map Batch B');
    expect(r3.text).toBe('Step 3: Combine Final');
    expect(mock.calls).toHaveLength(3);
    expect(mock.calls[0].options.prompt).toBe('Batch 1');
  });
});

//
