import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  computeContextFingerprint,
  computeImageCacheKey,
  getStorageCacheKey,
  getCachedVisionAnalysis,
  setCachedVisionAnalysis,
  DEFAULT_CACHE_TTL_MS,
  PROMPT_VERSION,
} from '../src/services/vision/cache.js';
import { storage } from '../src/services/storage.js';
import { SCHEMA_VERSION, PIPELINE_VERSION } from '../src/services/vision/schema.js';

describe('Phase 3 Milestone 2 — Vision Cache Suite', () => {
  const userId = 'user_12345';
  const otherUserId = 'user_99999';
  const imageHash = 'abcdef0123456789abcdef0123456789';
  const modelId = 'ternary-bonsai-2-27b';
  const mockAnalysis = {
    visualType: 'FLOWCHART',
    title: 'Authentication Flow',
    summary: 'Login process diagram',
    entities: [{ id: 'n1', label: 'Start' }],
    relations: [],
  };

  let inMemoryStore = new Map();

  beforeEach(() => {
    inMemoryStore.clear();
    vi.spyOn(storage, 'get').mockImplementation(async (key) => {
      const item = inMemoryStore.get(key);
      if (!item) {
        const err = new Error('File not found');
        err.code = 'ENOENT';
        throw err;
      }
      return Buffer.from(item);
    });

    vi.spyOn(storage, 'put').mockImplementation(async (key, buffer) => {
      inMemoryStore.set(key, buffer.toString('utf8'));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. Computes deterministic context fingerprints', () => {
    const fp1 = computeContextFingerprint({ heading: 'Chapter 1', title: 'Doc', surroundingText: 'Intro text' });
    const fp2 = computeContextFingerprint({ heading: 'Chapter 1', title: 'Doc', surroundingText: 'Intro text' });
    const fp3 = computeContextFingerprint({ heading: 'Chapter 2', title: 'Doc', surroundingText: 'Intro text' });

    expect(fp1).toBe(fp2);
    expect(fp1).not.toBe(fp3);
    expect(fp1).toHaveLength(32);
  });

  it('2. Cache miss returns null when item is not in storage', async () => {
    const res = await getCachedVisionAnalysis({
      userId,
      imageHash,
      modelId,
    });
    expect(res).toBeNull();
  });

  it('3. Cache hit returns parsed analysis after setting cache', async () => {
    const saved = await setCachedVisionAnalysis({
      userId,
      imageHash,
      modelId,
      analysis: mockAnalysis,
    });
    expect(saved).toBe(true);

    const hit = await getCachedVisionAnalysis({
      userId,
      imageHash,
      modelId,
    });
    expect(hit).not.toBeNull();
    expect(hit.visualType).toBe('FLOWCHART');
    expect(hit.title).toBe('Authentication Flow');
  });

  it('4. Expires cached entry after 30-day TTL has passed', async () => {
    const key = computeImageCacheKey({ userId, imageHash, modelId });
    const storageKey = getStorageCacheKey(userId, key);

    const expiredRecord = {
      userId,
      imageHash,
      modelId,
      cachedAt: Date.now() - (DEFAULT_CACHE_TTL_MS + 1000), // 30 days + 1s ago
      analysis: mockAnalysis,
    };
    inMemoryStore.set(storageKey, JSON.stringify(expiredRecord));

    const res = await getCachedVisionAnalysis({
      userId,
      imageHash,
      modelId,
    });
    expect(res).toBeNull();
  });

  it('5. Produces distinct cache keys when image hash changes', () => {
    const k1 = computeImageCacheKey({ userId, imageHash: 'hash_a', modelId });
    const k2 = computeImageCacheKey({ userId, imageHash: 'hash_b', modelId });
    expect(k1).not.toBe(k2);
  });

  it('6. Produces distinct cache keys when context fingerprint changes', () => {
    const k1 = computeImageCacheKey({ userId, imageHash, contextFingerprint: 'ctx_a', modelId });
    const k2 = computeImageCacheKey({ userId, imageHash, contextFingerprint: 'ctx_b', modelId });
    expect(k1).not.toBe(k2);
  });

  it('7. Produces distinct cache keys when modelId changes', () => {
    const k1 = computeImageCacheKey({ userId, imageHash, modelId: 'model_a' });
    const k2 = computeImageCacheKey({ userId, imageHash, modelId: 'model_b' });
    expect(k1).not.toBe(k2);
  });

  it('8. Produces distinct cache keys when promptVersion, schemaVersion, or pipelineVersion change', () => {
    const base = { userId, imageHash, modelId };
    const kBase = computeImageCacheKey(base);
    const kPrompt = computeImageCacheKey({ ...base, promptVersion: 'v2.0' });
    const kSchema = computeImageCacheKey({ ...base, schemaVersion: 'v2.0' });
    const kPipe = computeImageCacheKey({ ...base, pipelineVersion: 'v2.0' });

    expect(kBase).not.toBe(kPrompt);
    expect(kBase).not.toBe(kSchema);
    expect(kBase).not.toBe(kPipe);
  });

  it('9. Enforces strict tenant isolation (userB cannot retrieve userA cached entry)', async () => {
    await setCachedVisionAnalysis({
      userId,
      imageHash,
      modelId,
      analysis: mockAnalysis,
    });

    // Attempt retrieval as otherUserId
    const res = await getCachedVisionAnalysis({
      userId: otherUserId,
      imageHash,
      modelId,
    });
    expect(res).toBeNull();
  });

  it('10. Gracefully recovers from corrupted JSON in storage without throwing', async () => {
    const key = computeImageCacheKey({ userId, imageHash, modelId });
    const storageKey = getStorageCacheKey(userId, key);

    inMemoryStore.set(storageKey, 'NOT_VALID_JSON{broken');

    const res = await getCachedVisionAnalysis({
      userId,
      imageHash,
      modelId,
    });
    expect(res).toBeNull();
  });

  it('11. Fails open on storage write errors without throwing', async () => {
    vi.spyOn(storage, 'put').mockRejectedValueOnce(new Error('Disk full / S3 Access Denied'));

    const res = await setCachedVisionAnalysis({
      userId,
      imageHash,
      modelId,
      analysis: mockAnalysis,
    });
    expect(res).toBe(false);
  });

  it('12. Fails open on storage read errors without throwing', async () => {
    vi.spyOn(storage, 'get').mockRejectedValueOnce(new Error('Network timeout'));

    const res = await getCachedVisionAnalysis({
      userId,
      imageHash,
      modelId,
    });
    expect(res).toBeNull();
  });

  it('13. Generates safe storage paths without directory traversal', () => {
    const path = getStorageCacheKey('user../../malicious', 'cacheKey123');
    expect(path).not.toContain('..');
    expect(path).toBe('docs/user______malicious/vision/cache/cacheKey123.json');
  });
});
//
