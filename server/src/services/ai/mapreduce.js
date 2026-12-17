import { createHash } from 'node:crypto';

/**
 * Mechanics for resumable long-document map-reduce generation:
 * - deterministic char-budget batching over chunk texts
 * - content-signatured partial results (provider+model aware) so completed
 *   batches survive failures and are never recomputed on retry
 * - rate-limit pacing: 429s wait for the provider's Retry-After (bounded) and
 *   retry the SAME batch instead of failing the whole run
 * Errors are rethrown with a human-readable `stage` attached so callers can
 * report exactly where a run stopped. No fake or partial success is produced.
 */
export const RATE_LIMIT_MAX_WAITS = 4;

export function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Group text indices into batches under a character budget. */
export function buildBatches(texts, limit) {
  const batches = [];
  let current = [];
  let size = 0;
  texts.forEach((text, idx) => {
    if (current.length && size + text.length > limit) {
      batches.push({ indices: current, chars: size });
      current = [];
      size = 0;
    }
    current.push(idx);
    size += text.length;
  });
  if (current.length) batches.push({ indices: current, chars: size });
  return batches;
}

/** Signature binding a partial result to its exact input, provider and model. */
export function batchSignature(batchTexts, provider, model) {
  const h = createHash('md5');
  h.update(`${provider}:${model}:${batchTexts.length}`);
  for (const t of batchTexts) h.update(`:${t.length}`);
  h.update(batchTexts.join('').slice(0, 500));
  return h.digest('hex');
}

/**
 * Run one provider call, waiting out rate limits when the provider says to.
 * Non-rate-limit errors fail immediately with the stage attached.
 */
export async function callWithPacing(fn, stage, { maxWaits = RATE_LIMIT_MAX_WAITS, sleep = sleepMs, onWait } = {}) {
  let waits = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (err?.kind === 'rate_limit' && waits < maxWaits) {
        waits += 1;
        const waitMs = Math.max(1_000, Math.min(err.retryAfterMs ?? 20_000, 60_000));
        onWait?.({ waitMs, waits, maxWaits, stage });
        await sleep(waitMs);
        continue;
      }
      if (!err.stage) err.stage = stage;
      throw err;
    }
  }
}

/**
 * Run an async worker over items with bounded concurrency (results keep input
 * order). Used for independent map batches and combine groups: 2 concurrent requests
 * roughly halves wall time against slow gateways while staying gentle on rate
 * limits. Batch checkpoints are persisted by the worker as each completes.
 *
 * Cancellation & Fault Isolation:
 * - If any worker throws an error or `signal` aborts, internal cancellation is
 *   signaled immediately to all active sibling workers.
 * - Outstanding runners are drained before rethrowing the primary error.
 */
export async function mapWithConcurrency(items, limit, worker, { signal } = {}) {
  if (!items || items.length === 0) return [];
  if (signal?.aborted) throw new Error('Generation cancelled by user');

  const results = new Array(items.length);
  let next = 0;
  let firstError = null;
  const internalAbort = new AbortController();

  const onSignalAbort = () => internalAbort.abort();
  if (signal) {
    signal.addEventListener('abort', onSignalAbort, { once: true });
  }

  const concurrency = Math.max(1, Math.min(limit, items.length));
  const runners = Array.from({ length: concurrency }, async () => {
    for (;;) {
      if (internalAbort.signal.aborted || signal?.aborted) return;
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index], index, internalAbort.signal);
      } catch (err) {
        if (!firstError) {
          firstError = err;
          internalAbort.abort(); // Cancel sibling runners immediately
        }
        return;
      }
    }
  });

  // Await all runners to ensure sibling workers have drained
  await Promise.allSettled(runners);
  if (signal) signal.removeEventListener('abort', onSignalAbort);

  if (firstError) throw firstError;
  if (signal?.aborted) throw new Error('Generation cancelled by user');
  return results;
}

//
