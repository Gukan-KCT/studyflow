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

const DEFAULT_HIGH_PRIORITY_BURST = 3;

function maxHighPriorityBurst() {
  const raw = Number(process.env.AI_HIGH_PRIORITY_BURST);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_HIGH_PRIORITY_BURST;
}

export class InferenceLimiter {
  constructor() {
    /**
     * @type {Map<string, {
     *   active: number,
     *   highQueue: Array<{ resolve: Function, reject: Function, signal?: AbortSignal, enqueuedAt: number, onAbort?: Function }>,
     *   normalQueue: Array<{ resolve: Function, reject: Function, signal?: AbortSignal, enqueuedAt: number, onAbort?: Function }>,
     *   highStreak: number,
     * }>}
     */
    this.pools = new Map();
  }

  _getPool(key) {
    let pool = this.pools.get(key);
    if (!pool) {
      pool = { active: 0, highQueue: [], normalQueue: [], highStreak: 0 };
      this.pools.set(key, pool);
    }
    return pool;
  }

  _pruneAborted(queue) {
    while (queue.length > 0 && queue[0].signal?.aborted) {
      const stale = queue.shift();
      if (stale.onAbort && stale.signal) stale.signal.removeEventListener('abort', stale.onAbort);
    }
  }

  /**
   * Acquire an inference slot for the specified endpoint.
   * `priority: 'high'` (interactive assistant chat) is dispatched ahead of
   * `priority: 'normal'` (background batch jobs) with anti-starvation fairness:
   * after `AI_HIGH_PRIORITY_BURST` (default 3) consecutive high-priority
   * dispatches while normal work is waiting, one normal entry runs next.
   * Already-running inference operations are never preempted.
   * Returns { release: Function, queueWaitMs: number, priority: 'high' | 'normal' }.
   */
  async acquire({ provider, baseUrl, model, isLocal, maxConcurrency, priority = 'normal', signal } = {}) {
    if (signal?.aborted) {
      const err = new Error('Inference cancelled by user');
      err.kind = 'cancelled';
      throw err;
    }

    const lane = priority === 'high' ? 'high' : 'normal';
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
      return { release, queueWaitMs: 0, priority: lane };
    }

    // Wait in priority queue (FIFO within each lane)
    const queue = lane === 'high' ? pool.highQueue : pool.normalQueue;
    const enqueuedAt = Date.now();
    return new Promise((resolve, reject) => {
      const entry = {
        resolve: (queueWaitMs) => {
          if (entry.onAbort && signal) signal.removeEventListener('abort', entry.onAbort);
          let released = false;
          const release = () => {
            if (released) return;
            released = true;
            this._dispatchNext(key);
          };
          resolve({ release, queueWaitMs, priority: lane });
        },
        reject,
        signal,
        enqueuedAt,
        onAbort: null,
      };

      const onAbort = () => {
        const idx = queue.indexOf(entry);
        if (idx !== -1) queue.splice(idx, 1);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (pool.active === 0 && pool.highQueue.length === 0 && pool.normalQueue.length === 0) {
          this.pools.delete(key);
        }
        const err = new Error('Inference cancelled by user');
        err.kind = 'cancelled';
        reject(err);
      };
      entry.onAbort = onAbort;

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      queue.push(entry);
    });
  }

  _dispatchNext(key) {
    const pool = this.pools.get(key);
    if (!pool) return;

    this._pruneAborted(pool.highQueue);
    this._pruneAborted(pool.normalQueue);

    const hasHigh = pool.highQueue.length > 0;
    const hasNormal = pool.normalQueue.length > 0;

    if (hasHigh || hasNormal) {
      let next;
      if (hasHigh && hasNormal) {
        if (pool.highStreak >= maxHighPriorityBurst()) {
          next = pool.normalQueue.shift();
          pool.highStreak = 0;
        } else {
          next = pool.highQueue.shift();
          pool.highStreak += 1;
        }
      } else if (hasHigh) {
        next = pool.highQueue.shift();
      } else {
        next = pool.normalQueue.shift();
        pool.highStreak = 0;
      }

      const queueWaitMs = Date.now() - next.enqueuedAt;
      next.resolve(queueWaitMs);
      return; // Slot handed off directly; active count stays the same
    }

    // No waiting entries; release active slot
    pool.active = Math.max(0, pool.active - 1);
    pool.highStreak = 0;
    if (pool.active === 0 && pool.highQueue.length === 0 && pool.normalQueue.length === 0) {
      this.pools.delete(key);
    }
  }

  /** Inspection utility for testing and monitoring. */
  getStatus(key) {
    const pool = this.pools.get(key);
    return {
      active: pool?.active ?? 0,
      queued: (pool?.highQueue.length ?? 0) + (pool?.normalQueue.length ?? 0),
    };
  }

  /** Extended inspection utility including per-priority queue depths. */
  getQueueBreakdown(key) {
    const pool = this.pools.get(key);
    const highQueued = pool?.highQueue.length ?? 0;
    const normalQueued = pool?.normalQueue.length ?? 0;
    return {
      active: pool?.active ?? 0,
      queued: highQueued + normalQueued,
      highQueued,
      normalQueued,
    };
  }

  /** Reset all pools (useful for tests). */
  reset() {
    for (const pool of this.pools.values()) {
      for (const entry of [...pool.highQueue, ...pool.normalQueue]) {
        if (entry.onAbort && entry.signal) entry.signal.removeEventListener('abort', entry.onAbort);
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
