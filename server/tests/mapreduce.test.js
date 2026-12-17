import { describe, it, expect, vi } from 'vitest';

process.env.NODE_ENV = 'test';

const { buildBatches, batchSignature, callWithPacing } = await import('../src/services/ai/mapreduce.js');
const { AiProviderError } = await import('../src/services/ai/provider.js');

function rateLimitError(retryAfterMs) {
  const err = new AiProviderError('Groq rate limit or quota was hit: TPM. Retrying.', {
    status: 429,
    kind: 'rate_limit',
    retryAfterMs,
  });
  return err;
}

describe('buildBatches', () => {
  it('groups texts under the char budget without splitting a single text', () => {
    const texts = ['a'.repeat(5000), 'b'.repeat(5000), 'c'.repeat(9000), 'd'.repeat(200)];
    const batches = buildBatches(texts, 12_000);
    // a+b = 10000 fits; c (9000) would exceed 22000 → new batch; d joins c (9200)
    expect(batches.map((b) => b.indices)).toEqual([[0, 1], [2, 3]]);
    expect(batches[1].chars).toBe(9200);
  });

  it('produces one batch for short documents', () => {
    expect(buildBatches(['short', 'doc'], 12_000)).toHaveLength(1);
  });
});

describe('batchSignature', () => {
  it('changes when provider, model or batch content changes', () => {
    const texts = ['alpha beta', 'gamma delta'];
    const base = batchSignature(texts, 'groq', 'm1');
    expect(base).toBe(batchSignature(texts, 'groq', 'm1'));
    expect(base).not.toBe(batchSignature(texts, 'gemini', 'm1'));
    expect(base).not.toBe(batchSignature(texts, 'groq', 'm2'));
    expect(base).not.toBe(batchSignature(['alpha beta', 'gamma eps'], 'groq', 'm1'));
  });
});

describe('callWithPacing', () => {
  it('waits out rate limits using the provider Retry-After and retries the same call', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const fn = vi.fn()
      .mockRejectedValueOnce(rateLimitError(1500))
      .mockRejectedValueOnce(rateLimitError(undefined)) // default 20s wait
      .mockResolvedValueOnce('done');
    const result = await callWithPacing(fn, 'summarizing batch 2 of 11', { sleep });
    expect(result).toBe('done');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenNthCalledWith(1, 1500);
    expect(sleep).toHaveBeenNthCalledWith(2, 20_000);
  });

  it('gives up after the configured number of rate-limit waits', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const fn = vi.fn().mockRejectedValue(rateLimitError(1000));
    const err = await callWithPacing(fn, 'stage', { sleep, maxWaits: 2 }).catch((e) => e);
    expect(err.kind).toBe('rate_limit');
    expect(err.stage).toBe('stage');
    expect(fn).toHaveBeenCalledTimes(3); // initial + 2 waits
  });

  it('fails immediately (no waits) for non-rate-limit errors, with the stage attached', async () => {
    const sleep = vi.fn();
    const authErr = new AiProviderError('Invalid Groq API key', { status: 502, kind: 'auth' });
    const fn = vi.fn().mockRejectedValue(authErr);
    const err = await callWithPacing(fn, 'summarizing batch 4 of 11', { sleep }).catch((e) => e);
    expect(err.kind).toBe('auth');
    expect(err.stage).toBe('summarizing batch 4 of 11');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
//
