/** True when executing inside a Vercel Serverless Function runtime. */
export const isVercel = () => process.env.VERCEL === '1';

/**
 * Registers a background promise with Vercel's request context (`waitUntil`)
 * so the serverless function stays alive until the task completes instead of
 * freezing immediately after sending an HTTP 201/202 response.
 * No-op outside Vercel.
 */
export function registerBackgroundTask(promise) {
  if (!promise) return promise;
  try {
    const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
    if (typeof ctx?.waitUntil === 'function') {
      ctx.waitUntil(promise);
    }
  } catch {
    // Not inside a Vercel request context — run normally in-process
  }
  return promise;
}
