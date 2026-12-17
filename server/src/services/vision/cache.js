import crypto from 'node:crypto';
import { storage } from '../storage.js';
import { SCHEMA_VERSION, PIPELINE_VERSION } from './schema.js';

export const DEFAULT_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const PROMPT_VERSION = 'v1.2';

/**
 * Computes a deterministic fingerprint for contextual text accompanying an image.
 */
export function computeContextFingerprint({ heading = '', title = '', surroundingText = '' } = {}) {
  const normHeading = String(heading).trim().toLowerCase();
  const normTitle = String(title).trim().toLowerCase();
  const normText = String(surroundingText).trim().slice(0, 300).toLowerCase();

  const raw = `${normTitle}|${normHeading}|${normText}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

/**
 * Constructs a deterministic, tenant-isolated composite cache key.
 */
export function computeImageCacheKey({
  userId,
  imageHash,
  contextFingerprint,
  modelId,
  promptVersion = PROMPT_VERSION,
  schemaVersion = SCHEMA_VERSION,
  pipelineVersion = PIPELINE_VERSION,
}) {
  const parts = [
    String(userId || 'anonymous'),
    String(imageHash || ''),
    String(contextFingerprint || ''),
    String(modelId || 'default'),
    String(promptVersion),
    String(schemaVersion),
    String(pipelineVersion),
  ];

  return crypto.createHash('sha256').update(parts.join(':')).digest('hex');
}

/**
 * Generates the safe relative storage path for a cached vision result.
 */
export function getStorageCacheKey(userId, imageCacheKey) {
  const safeUserId = String(userId).replace(/[^a-zA-Z0-9_-]/g, '_');
  return `docs/${safeUserId}/vision/cache/${imageCacheKey}.json`;
}

/**
 * Retrieves a cached vision analysis from storage.
 * Returns the cached analysis on hit, or null on miss/expiry/corruption.
 */
export async function getCachedVisionAnalysis({
  userId,
  imageHash,
  contextFingerprint,
  modelId,
  promptVersion,
  schemaVersion,
  pipelineVersion,
  ttlMs = DEFAULT_CACHE_TTL_MS,
}) {
  if (!userId || !imageHash) return null;

  const imageCacheKey = computeImageCacheKey({
    userId,
    imageHash,
    contextFingerprint,
    modelId,
    promptVersion,
    schemaVersion,
    pipelineVersion,
  });

  const storageKey = getStorageCacheKey(userId, imageCacheKey);

  try {
    const rawBuffer = await storage.get(storageKey);
    if (!rawBuffer) return null;

    const record = JSON.parse(rawBuffer.toString('utf8'));

    // Validate ownership
    if (record.userId !== userId) {
      return null;
    }

    // Check expiry
    const cachedAt = Number(record.cachedAt) || 0;
    if (Date.now() - cachedAt > ttlMs) {
      // Expired entry
      return null;
    }

    return record.analysis;
  } catch (err) {
    // If not found (ENOENT) or corrupt JSON or storage driver error, fail open
    return null;
  }
}

/**
 * Persists a validated vision analysis to storage cache.
 * Errors do not crash the caller.
 */
export async function setCachedVisionAnalysis({
  userId,
  imageHash,
  contextFingerprint,
  modelId,
  analysis,
  promptVersion,
  schemaVersion,
  pipelineVersion,
}) {
  if (!userId || !imageHash || !analysis) return false;

  const imageCacheKey = computeImageCacheKey({
    userId,
    imageHash,
    contextFingerprint,
    modelId,
    promptVersion,
    schemaVersion,
    pipelineVersion,
  });

  const storageKey = getStorageCacheKey(userId, imageCacheKey);

  const cacheRecord = {
    userId,
    imageHash,
    contextFingerprint,
    modelId,
    cachedAt: Date.now(),
    schemaVersion: schemaVersion || SCHEMA_VERSION,
    pipelineVersion: pipelineVersion || PIPELINE_VERSION,
    promptVersion: promptVersion || PROMPT_VERSION,
    analysis,
  };

  try {
    const jsonBuffer = Buffer.from(JSON.stringify(cacheRecord), 'utf8');
    await storage.put(storageKey, jsonBuffer, 'application/json');
    return true;
  } catch (err) {
    // Failed cache write must never lose valid model output
    return false;
  }
}

//
