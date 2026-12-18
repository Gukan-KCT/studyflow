import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { OCR_CONFIG } from './config.js';
import { logger } from '../../logger.js';

/**
 * OCR result cache, one entry per page or embedded image.
 *
 * Entries belong to a scope: the SHA-256 of the source document's bytes. An
 * unchanged file is never recognized twice, whichever stage asks first
 * (extraction, then Markdown), and an interrupted document resumes after the
 * last finished page. Entries are kept on local disk, never in remote storage.
 */

const MAX_MEMORY_ENTRIES = 300;
const memory = new Map(); // `${scope}/${id}` -> result, oldest first
const inFlight = new Map(); // same key -> promise
const stats = { hits: 0, misses: 0 };

/** Tests use memory only unless they choose a directory. */
function cacheRoot() {
  if (process.env.OCR_CACHE_DIR) return path.resolve(process.env.OCR_CACHE_DIR);
  if (process.env.NODE_ENV === 'test') return null;
  const fallback = process.env.VERCEL === '1' ? '/tmp/studyflow-storage' : './storage';
  return path.resolve(process.env.STORAGE_LOCAL_PATH || fallback, 'ocr-cache');
}

const isScope = (scope) => /^[0-9a-f]{64}$/.test(scope ?? '');

/** Settings that change the recognized text are part of the identity. */
function entryId(key) {
  const { engineVersion, pipelineVersion, renderDpi, preprocess, confidenceThreshold } = OCR_CONFIG;
  return createHash('sha256')
    .update(JSON.stringify([key, engineVersion, pipelineVersion, renderDpi, preprocess, confidenceThreshold]))
    .digest('hex');
}

function remember(id, result) {
  memory.delete(id);
  memory.set(id, result);
  if (memory.size > MAX_MEMORY_ENTRIES) memory.delete(memory.keys().next().value);
}

async function readDisk(file) {
  try {
    const result = JSON.parse(await fs.readFile(file, 'utf8'));
    return typeof result?.text === 'string' ? result : null;
  } catch {
    return null; // missing or damaged: recognize again
  }
}

async function writeDisk(file, result) {
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(result));
    await fs.rename(temp, file);
  } catch (err) {
    logger.warn('OCR cache write failed', { error: err.message });
  }
}

/**
 * Return the cached result for (scope, key), or run `recognize` once and keep
 * it. Simultaneous callers share one run. Failures are not cached, so they are
 * tried again next time.
 */
export async function cachedOcr({ scope, key, recognize }) {
  if (!isScope(scope)) return recognize();
  const name = entryId(key);
  const id = `${scope}/${name}`;

  if (memory.has(id)) {
    stats.hits++;
    const result = memory.get(id);
    remember(id, result);
    return { ...result, cached: true };
  }
  if (inFlight.has(id)) {
    stats.hits++;
    return { ...(await inFlight.get(id)), cached: true };
  }

  const run = (async () => {
    const root = cacheRoot();
    const file = root && path.join(root, scope, `${name}.json`);
    const stored = file && (await readDisk(file));
    if (stored) {
      stats.hits++;
      remember(id, stored);
      return { ...stored, cached: true };
    }
    stats.misses++;
    const result = await recognize();
    if (result.status === 'COMPLETED' || result.status?.startsWith('REJECTED_')) {
      remember(id, result);
      if (file) await writeDisk(file, result);
    }
    return result;
  })();
  inFlight.set(id, run);
  try {
    return await run;
  } finally {
    inFlight.delete(id);
  }
}

/** Forget everything recognized from a document (used when it is deleted). */
export async function purgeOcrCache(scope) {
  if (!isScope(scope)) return;
  for (const id of memory.keys()) if (id.startsWith(`${scope}/`)) memory.delete(id);
  const root = cacheRoot();
  if (root) await fs.rm(path.join(root, scope), { recursive: true, force: true }).catch(() => {});
}

export function clearOcrMemoryCache() {
  memory.clear();
  stats.hits = 0;
  stats.misses = 0;
}

export const getOcrCacheStats = () => ({ ...stats, entries: memory.size });
//
