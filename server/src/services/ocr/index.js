import { createHash } from 'node:crypto';
import { recognizeImage } from './engine.js';
import { cachedOcr } from './pageCache.js';

export { OCR_CONFIG, resolveLangPath } from './config.js';
export { filterOcrText } from './filter.js';
export { isDuplicateContent, fuseContent } from './fusion.js';
export { recognizeImage, terminateOcrPool, getOcrPoolStats } from './engine.js';
export { cachedOcr, purgeOcrCache, clearOcrMemoryCache, getOcrCacheStats } from './pageCache.js';

export function hashBytes(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Recognize an image embedded in a document, once per distinct image. */
export function recognizeEmbeddedImage(imageBuffer, { docHash, sourceType }) {
  return cachedOcr({
    scope: docHash,
    key: `image:${hashBytes(imageBuffer)}`,
    recognize: () => recognizeImage(imageBuffer, { sourceType }),
  });
}

/** Map over items with at most `limit` running at once, keeping order. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  let failed = false;
  const lane = async () => {
    while (next < items.length && !failed) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  // Let running items settle before reporting, so callers can free resources
  const lanes = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, lane));
  const rejected = lanes.find((l) => l.status === 'rejected');
  if (rejected) throw rejected.reason;
  return results;
}
//
