import { logger } from '../../logger.js';

/**
 * Shared inference concurrency limiter for AI endpoints.
 *
 * Requirements:
 * - Default maximum concurrent inference requests for a local model endpoint: 1.
 * - Applies across all AI features sharing that endpoint (summaries, quizzes,
 *   flashcards, study guides, AI tutor, grading, etc.).
 * - Cloud providers retain separately configurable concurrency (default 2).
 * - Identifies local endpoints not only by 'localhost' but also 127.0.0.1, ::1,
 *   0.0.0.0, .local, private LAN ranges, or explicit configuration.
 * - Queue waiting is tracked explicitly and not misreported as model inference time.
 * - Reliable slot release on success, failure, and cancellation.
 */

/** Normalize endpoint into a stable key for concurrency grouping. */
export function getEndpointKey({ provider = 'openai', baseUrl = '', model = '' } = {}) {
  const p = String(provider).toLowerCase();
  const rawUrl = String(baseUrl || '').trim().toLowerCase();
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      return `${p}:${parsed.protocol}//${parsed.host}`;
    } catch {
      return `${p}:${rawUrl.replace(/\/+$/, '')}`;
    }
  }
  return `${p}:default`;
}

/**
 * Determines whether the given endpoint configuration points to a local model server.
 * Handles:
 * - localhost, 127.0.0.1, ::1, 0.0.0.0
 * - .local mDNS hostnames
 * - Private IPv4 addresses (10.x, 192.168.x, 172.16-31.x)
 * - AI_LOCAL_HOSTS environment variable (comma-separated list of hostnames/IPs)
 * - Explicit isLocal: true option
 */
export function isLocalEndpoint({ provider, baseUrl, isLocal } = {}) {
  if (typeof isLocal === 'boolean') return isLocal;
  if (process.env.AI_IS_LOCAL === 'true' || process.env.AI_IS_LOCAL === '1') return true;

  const urlStr = String(baseUrl || '').trim();
  if (!urlStr) return false;

  let hostname = '';
  try {
    hostname = new URL(urlStr).hostname.toLowerCase();
  } catch {
    hostname = urlStr.toLowerCase();
  }

  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '0.0.0.0' ||
    hostname.endsWith('.local')
  ) {
    return true;
  }

  // Check private LAN IP ranges (e.g. running Ollama/LM Studio on a home server)
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;

  // Explicit user-configured local hosts list
  const extraHosts = (process.env.AI_LOCAL_HOSTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (extraHosts.includes(hostname)) return true;

  return false;
}

/**
 * Determine the maximum allowed concurrency for a given provider configuration.
 * Local endpoints default to 1 (to prevent severe GPU contention).
 * Cloud endpoints default to 2 (or AI_CLOUD_MAX_CONCURRENCY).
 */
export function effectiveProviderConcurrency({ provider, baseUrl, isLocal, maxConcurrency } = {}) {
  // Explicit override takes precedence
  if (Number.isFinite(Number(maxConcurrency)) && Number(maxConcurrency) > 0) {
    return Math.floor(Number(maxConcurrency));
  }
  const globalLimit = Number(process.env.AI_MAX_CONCURRENCY);
  if (Number.isFinite(globalLimit) && globalLimit > 0) {
    return Math.floor(globalLimit);
  }

  const local = isLocalEndpoint({ provider, baseUrl, isLocal });
  if (local) {
    const localLimit = Number(process.env.AI_LOCAL_MAX_CONCURRENCY);
    return Number.isFinite(localLimit) && localLimit > 0 ? Math.floor(localLimit) : 1;
  }

  const cloudLimit = Number(process.env.AI_CLOUD_MAX_CONCURRENCY);
  return Number.isFinite(cloudLimit) && cloudLimit > 0 ? Math.floor(cloudLimit) : 2;
}

export class InferenceLimiter {
  constructor() {
    /** @type {Map<string, { active: number, queue: Array<{ resolve: Function, reject: Function, signal?: AbortSignal, enqueuedAt: number }> }>} */
    this.pools = new Map();
  }

  _getPool(key) {
    let pool = this.pools.get(key);
    if (!pool) {
      pool = { active: 0, queue: [] };
      this.pools.set(key, pool);
    }
    return pool;
  }

  /**
   * Acquire an inference slot for the specified endpoint.
   * Returns { release: Function, queueWaitMs: number }.
   * Throws immediately if signal is aborted.
   */
  async acquire({ provider, baseUrl, model, isLocal, maxConcurrency, signal } = {}) {
    if (signal?.aborted) {
      const err = new Error('Inference cancelled by user');
      err.kind = 'cancelled';
      throw err;
    }

    const key = getEndpointKey({ provider, baseUrl, model });
    const pool = this._getPool(key);
    const limit = effectiveProviderConcurrency({ provider, baseUrl, isLocal, maxConcurrency });

    if (pool.active < limit) {
      pool.active += 1;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        this._dispatchNext(key);
      };
      return { release, queueWaitMs: 0 };
    }

    // Wait in queue
    const enqueuedAt = Date.now();
    return new Promise((resolve, reject) => {
      const entry = {
        resolve: (queueWaitMs) => {
          let released = false;
          const release = () => {
            if (released) return;
            released = true;
            this._dispatchNext(key);
          };
          resolve({ release, queueWaitMs });
        },
        reject,
        signal,
        enqueuedAt,
      };

      const onAbort = () => {
        const idx = pool.queue.indexOf(entry);
        if (idx !== -1) {
          pool.queue.splice(idx, 1);
        }
        signal.removeEventListener('abort', onAbort);
        const err = new Error('Inference cancelled by user');
        err.kind = 'cancelled';
        reject(err);
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      pool.queue.push(entry);
    });
  }

  _dispatchNext(key) {
    const pool = this.pools.get(key);
    if (!pool) return;

    while (pool.queue.length > 0) {
      const next = pool.queue.shift();
      if (next.signal?.aborted) {
        // Skip aborted entries in queue
        continue;
      }
      const queueWaitMs = Date.now() - next.enqueuedAt;
      next.resolve(queueWaitMs);
      return; // Slot successfully handed off to queued item; active count remains the same
    }

    // No waiting entries; release active slot
    pool.active = Math.max(0, pool.active - 1);
    if (pool.active === 0 && pool.queue.length === 0) {
      this.pools.delete(key);
    }
  }

  /** Inspection utility for testing and monitoring. */
  getStatus(key) {
    const pool = this.pools.get(key);
    return {
      active: pool?.active ?? 0,
      queued: pool?.queue.length ?? 0,
    };
  }

  /** Reset all pools (useful for tests). */
  reset() {
    for (const pool of this.pools.values()) {
      for (const entry of pool.queue) {
        const err = new Error('Inference limiter reset');
        err.kind = 'cancelled';
        entry.reject(err);
      }
    }
    this.pools.clear();
  }
}

/** Global shared inference limiter singleton. */
export const defaultInferenceLimiter = new InferenceLimiter();

//
