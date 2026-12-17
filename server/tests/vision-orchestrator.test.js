import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import * as provider from '../src/services/ai/provider.js';
import * as capabilities from '../src/services/ai/capabilities.js';
import { storage } from '../src/services/storage.js';
import {
  analyzeDocumentImages,
  triageDocumentInventory,
  AsyncWorkerPool,
  DEFAULT_MAX_PU,
  DEFAULT_MAX_TILED,
  STANDARD_IMAGE_PU,
  TILED_IMAGE_PU,
} from '../src/services/vision/orchestrator.js';

// --- Test Helpers ---

function createSyntheticImage(w = 400, h = 300, color = '#2563eb') {
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 24px sans-serif';
  ctx.fillText('Test Diagram', 20, 50);
  return canvas.toBuffer('image/png');
}

function buildMockInventory({ assets = [], occurrences = [] } = {}) {
  return {
    format: 'pptx',
    assets,
    occurrences,
    diagnostics: {
      discoveredAssets: assets.length,
      discoveredOccurrences: occurrences.length,
    },
  };
}

describe('Phase 3 Milestone 3.2 — Global Image Triage & Vision Orchestrator Suite', () => {
  const userId = 'user_student_123';
  const documentId = 'doc_test_abc';
  const dummyBuffer = createSyntheticImage(400, 300);

  const defaultCfg = {
    provider: 'darkbloom',
    model: 'ternary-bonsai-2-27b',
    apiKey: 'sk-test-secret-key-123',
    baseUrl: 'https://api.darkbloom.dev/v1',
  };

  const validModelAnalysis = {
    visualType: 'FLOWCHART',
    title: 'Authentication Pipeline',
    summary: 'OAuth 2.0 PKCE Authorization flow',
    entities: [
      { id: 'client', label: 'Single Page App', category: 'component' },
      { id: 'auth_server', label: 'Auth Gateway', category: 'process' },
    ],
    relations: [
      { id: 'r1', sourceId: 'client', targetId: 'auth_server', direction: 'directed', label: 'Auth Code Request' },
    ],
    tableCells: [],
    chart: null,
  };

  let inMemoryCache = new Map();

  beforeEach(() => {
    vi.restoreAllMocks();
    inMemoryCache.clear();

    // Default mock: capability is verified
    vi.spyOn(capabilities, 'resolveVisionCapability').mockResolvedValue({
      supported: true,
      mode: 'verified-multimodal',
      reason: 'Model supports vision',
    });

    // Default mock: storage for semantic cache
    vi.spyOn(storage, 'get').mockImplementation(async (key) => {
      const val = inMemoryCache.get(key);
      if (!val) {
        const err = new Error('Not found');
        err.code = 'ENOENT';
        throw err;
      }
      return Buffer.from(val);
    });

    vi.spyOn(storage, 'put').mockImplementation(async (key, buf) => {
      inMemoryCache.set(key, buf.toString('utf8'));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // =========================================================================
  // Section A: Feature Gates & Provider Capability
  // =========================================================================
  describe('A. Feature Gates and Provider Capability', () => {
    it('1. Vision disabled: does not load image buffers', async () => {
      let bufferLoaded = false;
      const inventory = buildMockInventory({
        assets: [
          {
            hash: 'hash_img_1',
            mimeType: 'image/png',
            width: 800,
            height: 600,
            loadBuffer: async () => {
              bufferLoaded = true;
              return dummyBuffer;
            },
          },
        ],
        occurrences: [{ occurrenceId: 'occ_1', assetHash: 'hash_img_1', orderIndex: 1 }],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: false,
        cfg: defaultCfg,
      });

      expect(res.status).toBe('DISABLED');
      expect(res.enabled).toBe(false);
      expect(bufferLoaded).toBe(false);
      expect(res.assets[0].status).toBe('SKIPPED');
      expect(res.assets[0].skipReason).toBe('VISION_DISABLED');
    });

    it('2. Vision disabled: does not make model requests', async () => {
      const chatSpy = vi.spyOn(provider, 'chatCompletion');
      const inventory = buildMockInventory({
        assets: [
          {
            hash: 'hash_img_1',
            mimeType: 'image/png',
            loadBuffer: async () => dummyBuffer,
          },
        ],
        occurrences: [{ occurrenceId: 'occ_1', assetHash: 'hash_img_1' }],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: false,
        cfg: defaultCfg,
      });

      expect(res.status).toBe('DISABLED');
      expect(chatSpy).not.toHaveBeenCalled();
    });

    it('3. Missing configuration: returns UNCONFIGURED status without calling provider', async () => {
      const chatSpy = vi.spyOn(provider, 'chatCompletion');
      const inventory = buildMockInventory({
        assets: [{ hash: 'hash_img_1', mimeType: 'image/png', loadBuffer: async () => dummyBuffer }],
        occurrences: [{ occurrenceId: 'occ_1', assetHash: 'hash_img_1' }],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: { provider: 'darkbloom', apiKey: '', isLocal: false }, // empty key
      });

      expect(res.status).toBe('UNCONFIGURED');
      expect(res.reason).toContain('not configured or missing API credentials');
      expect(chatSpy).not.toHaveBeenCalled();
    });

    it('4. Unsupported provider: returns UNSUPPORTED_PROVIDER without model request', async () => {
      vi.spyOn(capabilities, 'resolveVisionCapability').mockResolvedValueOnce({
        supported: false,
        reason: 'Model text-embedding-ada-002 does not support vision',
      });
      const chatSpy = vi.spyOn(provider, 'chatCompletion');

      const inventory = buildMockInventory({
        assets: [{ hash: 'hash_img_1', mimeType: 'image/png', loadBuffer: async () => dummyBuffer }],
        occurrences: [{ occurrenceId: 'occ_1', assetHash: 'hash_img_1' }],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: { ...defaultCfg, model: 'text-embedding-ada-002' },
      });

      expect(res.status).toBe('UNSUPPORTED_PROVIDER');
      expect(res.reason).toContain('does not support vision');
      expect(chatSpy).not.toHaveBeenCalled();
    });

    it('5. Supported provider: proceeds to analyze selected candidates', async () => {
      const chatSpy = vi.spyOn(provider, 'chatCompletion').mockResolvedValueOnce({
        text: JSON.stringify(validModelAnalysis),
      });

      const inventory = buildMockInventory({
        assets: [
          {
            hash: 'hash_img_flowchart',
            mimeType: 'image/png',
            width: 800,
            height: 600,
            isContent: true,
            loadBuffer: async () => dummyBuffer,
          },
        ],
        occurrences: [
          {
            occurrenceId: 'occ_1',
            assetHash: 'hash_img_flowchart',
            orderIndex: 1,
            heading: 'OAuth Pipeline',
            ocrText: 'Auth Code Flow Decision Process',
          },
        ],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(res.status).toBe('COMPLETED');
      expect(chatSpy).toHaveBeenCalledTimes(1);
      expect(res.stats.completedCount).toBe(1);
      expect(res.assets[0].status).toBe('COMPLETED');
      expect(res.assets[0].analysis.visualType).toBe('FLOWCHART');
    });
  });

  // =========================================================================
  // Section B: Triage and Candidate Selection
  // =========================================================================
  describe('B. Triage and Candidate Selection', () => {
    it('6. Selects relevant educational diagrams over generic items', () => {
      const inventory = buildMockInventory({
        assets: [
          {
            hash: 'hash_flowchart',
            mimeType: 'image/png',
            width: 800,
            height: 600,
            isContent: true,
          },
          {
            hash: 'hash_generic',
            mimeType: 'image/png',
            width: 200,
            height: 150,
            isContent: false,
          },
        ],
        occurrences: [
          {
            occurrenceId: 'occ_flow',
            assetHash: 'hash_flowchart',
            orderIndex: 1,
            heading: 'Process Workflow',
            ocrText: 'Start -> Decision Yes No -> End',
          },
          {
            occurrenceId: 'occ_gen',
            assetHash: 'hash_generic',
            orderIndex: 2,
            heading: 'Introduction',
          },
        ],
      });

      const triage = triageDocumentInventory(inventory);
      expect(triage.selected).toHaveLength(2);
      expect(triage.selected[0].assetHash).toBe('hash_flowchart');
      expect(triage.selected[0].priorityScore).toBeGreaterThan(triage.selected[1].priorityScore);
    });

    it('7. Skips tracking pixels, tiny icons, and recurring template logos', () => {
      const inventory = buildMockInventory({
        assets: [
          { hash: 'hash_pixel', mimeType: 'image/png', width: 1, height: 1 },
          { hash: 'hash_tiny', mimeType: 'image/png', width: 24, height: 24, sizeBytes: 500, isContent: false },
          { hash: 'hash_logo', mimeType: 'image/png', width: 150, height: 80, isDecorative: true },
        ],
        occurrences: [
          { occurrenceId: 'occ_px', assetHash: 'hash_pixel', orderIndex: 1 },
          { occurrenceId: 'occ_tn', assetHash: 'hash_tiny', orderIndex: 2 },
          { occurrenceId: 'occ_lg_1', assetHash: 'hash_logo', orderIndex: 3 },
          { occurrenceId: 'occ_lg_2', assetHash: 'hash_logo', orderIndex: 4 },
          { occurrenceId: 'occ_lg_3', assetHash: 'hash_logo', orderIndex: 5 },
        ],
      });

      const triage = triageDocumentInventory(inventory);
      expect(triage.selected).toHaveLength(0);
      expect(triage.skipped).toHaveLength(3);

      const skipReasons = triage.skipped.map((s) => s.skipReason);
      expect(skipReasons).toContain('TRACKING_PIXEL');
      expect(skipReasons).toContain('TINY_DECORATIVE_ICON');
      expect(skipReasons).toContain('RECURRING_TEMPLATE_LOGO');
    });

    it('8. Deduplicates repeated assets into a single analysis', async () => {
      const chatSpy = vi.spyOn(provider, 'chatCompletion').mockResolvedValueOnce({
        text: JSON.stringify(validModelAnalysis),
      });

      const inventory = buildMockInventory({
        assets: [
          {
            hash: 'hash_shared_diagram',
            mimeType: 'image/png',
            width: 700,
            height: 500,
            isContent: true,
            loadBuffer: async () => dummyBuffer,
          },
        ],
        occurrences: [
          { occurrenceId: 'occ_s1', assetHash: 'hash_shared_diagram', slideNumber: 1, orderIndex: 1, heading: 'Slide 1' },
          { occurrenceId: 'occ_s5', assetHash: 'hash_shared_diagram', slideNumber: 5, orderIndex: 5, heading: 'Slide 5' },
        ],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(res.stats.candidateCount).toBe(1);
      expect(res.stats.selectedCount).toBe(1);
      expect(res.stats.completedCount).toBe(1);
      // Analyzed exactly once by model
      expect(chatSpy).toHaveBeenCalledTimes(1);

      // Occurrence map links both occurrences to single asset
      expect(res.occurrenceMap['hash_shared_diagram']).toEqual(['occ_s1', 'occ_s5']);
      expect(res.assets[0].occurrences).toHaveLength(2);
    });

    it('9. Preserves complete occurrence mappings across slides', () => {
      const inventory = buildMockInventory({
        assets: [
          { hash: 'hash_a', mimeType: 'image/png', width: 500, height: 400 },
        ],
        occurrences: [
          { occurrenceId: 'occ_10', assetHash: 'hash_a', slideNumber: 2, orderIndex: 1, alt: 'Figure 1' },
          { occurrenceId: 'occ_20', assetHash: 'hash_a', slideNumber: 8, orderIndex: 2, alt: 'Figure 1 repeated' },
        ],
      });

      const triage = triageDocumentInventory(inventory);
      expect(triage.selected).toHaveLength(1);
      expect(triage.selected[0].occurrences).toHaveLength(2);
      expect(triage.selected[0].occurrences[0].occurrenceId).toBe('occ_10');
      expect(triage.selected[0].occurrences[1].occurrenceId).toBe('occ_20');
    });

    it('10. Enforces deterministic candidate ordering with tie-breaking', () => {
      // 3 candidates with identical scores and orderIndex
      const inventory = buildMockInventory({
        assets: [
          { hash: 'hash_c_zebra', mimeType: 'image/png', width: 500, height: 400 },
          { hash: 'hash_a_apple', mimeType: 'image/png', width: 500, height: 400 },
          { hash: 'hash_b_banana', mimeType: 'image/png', width: 500, height: 400 },
        ],
        occurrences: [
          { occurrenceId: 'occ_1', assetHash: 'hash_c_zebra', orderIndex: 1 },
          { occurrenceId: 'occ_2', assetHash: 'hash_a_apple', orderIndex: 1 },
          { occurrenceId: 'occ_3', assetHash: 'hash_b_banana', orderIndex: 1 },
        ],
      });

      const triage1 = triageDocumentInventory(inventory);
      const triage2 = triageDocumentInventory(inventory);

      const order1 = triage1.selected.map((s) => s.assetHash);
      const order2 = triage2.selected.map((s) => s.assetHash);

      expect(order1).toEqual(order2);
      // Deterministic tie-breaking by hash ascending: apple, banana, zebra
      expect(order1).toEqual(['hash_a_apple', 'hash_b_banana', 'hash_c_zebra']);
    });

    it('11. Boosts priority when descriptive OCR tokens are present', () => {
      const inventory = buildMockInventory({
        assets: [
          { hash: 'hash_no_ocr', mimeType: 'image/png', width: 500, height: 400 },
          { hash: 'hash_with_ocr', mimeType: 'image/png', width: 500, height: 400 },
        ],
        occurrences: [
          { occurrenceId: 'occ_1', assetHash: 'hash_no_ocr', orderIndex: 1 },
          {
            occurrenceId: 'occ_2',
            assetHash: 'hash_with_ocr',
            orderIndex: 2,
            ocrText: 'Database Cluster Replica Nodes Master',
            ocrTokens: ['Database', 'Cluster', 'Replica', 'Nodes', 'Master'],
          },
        ],
      });

      const triage = triageDocumentInventory(inventory);
      expect(triage.selected[0].assetHash).toBe('hash_with_ocr');
      expect(triage.selected[0].priorityScore).toBeGreaterThan(triage.selected[1].priorityScore);
    });

    it('12. Low-priority candidates do not displace valuable educational diagrams', () => {
      const inventory = buildMockInventory({
        assets: [
          { hash: 'hash_banner', mimeType: 'image/png', width: 300, height: 200, isContent: false },
          { hash: 'hash_architecture', mimeType: 'image/png', width: 900, height: 600, isContent: true },
        ],
        occurrences: [
          { occurrenceId: 'occ_b', assetHash: 'hash_banner', orderIndex: 1, heading: 'Chapter 1' },
          {
            occurrenceId: 'occ_a',
            assetHash: 'hash_architecture',
            orderIndex: 2,
            heading: 'System Architecture',
            ocrText: 'Microservices Gateway Database LoadBalancer',
          },
        ],
      });

      const triage = triageDocumentInventory(inventory, { maxPU: 1 });
      // Only 1 PU allowed: architecture diagram should be selected, banner dropped
      expect(triage.selected).toHaveLength(1);
      expect(triage.selected[0].assetHash).toBe('hash_architecture');
      expect(triage.skipped[0].skipReason).toBe('EXCEEDS_DOCUMENT_PU_BUDGET');
    });
  });

  // =========================================================================
  // Section C: Global Processing Unit (PU) Budget
  // =========================================================================
  describe('C. Global Processing Unit (PU) Budget', () => {
    it('13. Standard images consume 1 PU each', async () => {
      vi.spyOn(provider, 'chatCompletion').mockResolvedValue({
        text: JSON.stringify(validModelAnalysis),
      });

      const inventory = buildMockInventory({
        assets: [
          { hash: 'h1', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer },
          { hash: 'h2', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer },
        ],
        occurrences: [
          { occurrenceId: 'o1', assetHash: 'h1', orderIndex: 1 },
          { occurrenceId: 'o2', assetHash: 'h2', orderIndex: 2 },
        ],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(res.stats.puBudget).toBe(15);
      expect(res.stats.puReserved).toBe(2);
      expect(res.stats.puConsumed).toBe(2);
      expect(res.assets[0].allocatedPU).toBe(1);
      expect(res.assets[1].allocatedPU).toBe(1);
    });

    it('14. Tiled high-res diagrams consume 5 PU each', async () => {
      vi.spyOn(provider, 'chatCompletion').mockResolvedValue({
        text: JSON.stringify(validModelAnalysis),
      });

      const inventory = buildMockInventory({
        assets: [
          {
            hash: 'h_highres',
            mimeType: 'image/png',
            width: 2000,
            height: 1800,
            sizeBytes: 2_000_000,
            loadBuffer: async () => dummyBuffer,
          },
        ],
        occurrences: [
          { occurrenceId: 'o1', assetHash: 'h_highres', orderIndex: 1, heading: 'Complex Flowchart' },
        ],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(res.assets[0].isTiled).toBe(true);
      expect(res.assets[0].allocatedPU).toBe(5);
      expect(res.stats.puReserved).toBe(5);
      expect(res.stats.puConsumed).toBe(5);
      expect(res.stats.tiledAssetsCount).toBe(1);
    });

    it('15. Total reserved budget never exceeds 15 PU ceiling', () => {
      // 20 candidates of 1 PU each
      const assets = Array.from({ length: 20 }, (_, i) => ({
        hash: `h_${i}`,
        mimeType: 'image/png',
        width: 400,
        height: 300,
      }));
      const occurrences = assets.map((a, i) => ({
        occurrenceId: `occ_${i}`,
        assetHash: a.hash,
        orderIndex: i + 1,
      }));

      const triage = triageDocumentInventory(buildMockInventory({ assets, occurrences }), { maxPU: 15 });
      expect(triage.totalReservedPU).toBe(15);
      expect(triage.selected).toHaveLength(15);
      expect(triage.skipped).toHaveLength(5);
      expect(triage.skipped[0].skipReason).toBe('EXCEEDS_DOCUMENT_PU_BUDGET');
    });

    it('16. Selects no more than two tiled images per document', () => {
      // 4 candidates all eligible for tiling
      const assets = Array.from({ length: 4 }, (_, i) => ({
        hash: `h_tile_${i}`,
        mimeType: 'image/png',
        width: 2000,
        height: 1800,
        sizeBytes: 2_000_000,
      }));
      const occurrences = assets.map((a, i) => ({
        occurrenceId: `occ_${i}`,
        assetHash: a.hash,
        orderIndex: i + 1,
        heading: 'Architecture Diagram',
      }));

      const triage = triageDocumentInventory(buildMockInventory({ assets, occurrences }), {
        maxPU: 15,
        maxTiled: 2,
      });

      expect(triage.tiledCount).toBe(2);
      const tiledSelected = triage.selected.filter((s) => s.isTiled);
      const standardSelected = triage.selected.filter((s) => !s.isTiled);

      expect(tiledSelected).toHaveLength(2); // 2 * 5 = 10 PU
      expect(standardSelected).toHaveLength(2); // remaining 2 fallback to standard: 2 * 1 = 2 PU
      expect(triage.totalReservedPU).toBe(12); // 10 + 2 <= 15
    });

    it('17. Enforces one document-wide budget across all slides/pages', () => {
      const assets = [
        { hash: 's1_img', mimeType: 'image/png', width: 500, height: 400 },
        { hash: 's2_img', mimeType: 'image/png', width: 500, height: 400 },
        { hash: 's3_img', mimeType: 'image/png', width: 500, height: 400 },
      ];
      const occurrences = [
        { occurrenceId: 'o1', assetHash: 's1_img', slideNumber: 1, orderIndex: 1 },
        { occurrenceId: 'o2', assetHash: 's2_img', slideNumber: 2, orderIndex: 2 },
        { occurrenceId: 'o3', assetHash: 's3_img', slideNumber: 3, orderIndex: 3 },
      ];

      // Document ceiling of 2 PU
      const triage = triageDocumentInventory(buildMockInventory({ assets, occurrences }), { maxPU: 2 });
      expect(triage.selected).toHaveLength(2);
      expect(triage.skipped).toHaveLength(1);
      expect(triage.skipped[0].assetHash).toBe('s3_img');
    });

    it('18. Concurrent workers cannot overspend the budget', async () => {
      vi.spyOn(provider, 'chatCompletion').mockResolvedValue({
        text: JSON.stringify(validModelAnalysis),
      });

      const assets = Array.from({ length: 18 }, (_, i) => ({
        hash: `h_conc_${i}`,
        mimeType: 'image/png',
        width: 500,
        height: 400,
        loadBuffer: async () => dummyBuffer,
      }));
      const occurrences = assets.map((a, i) => ({
        occurrenceId: `occ_${i}`,
        assetHash: a.hash,
        orderIndex: i + 1,
      }));

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory: buildMockInventory({ assets, occurrences }),
        enableVisionProcessing: true,
        cfg: defaultCfg,
        maxPU: 15,
        maxConcurrency: 2,
      });

      expect(res.stats.puReserved).toBeLessThanOrEqual(15);
      expect(res.stats.puConsumed).toBeLessThanOrEqual(15);
      expect(res.stats.completedCount).toBe(15);
      expect(res.stats.skippedCount).toBe(3);
    });

    it('19. Insufficient remaining budget marks candidate as skipped', () => {
      const assets = [
        { hash: 'h_large', mimeType: 'image/png', width: 2000, height: 1800, sizeBytes: 2_000_000 },
      ];
      const occurrences = [{ occurrenceId: 'o1', assetHash: 'h_large', heading: 'Flowchart' }];

      // Budget is 0 PU
      const triage = triageDocumentInventory(buildMockInventory({ assets, occurrences }), { maxPU: 0 });
      expect(triage.selected).toHaveLength(0);
      expect(triage.skipped[0].skipReason).toBe('EXCEEDS_DOCUMENT_PU_BUDGET');
    });

    it('20. Cache-hit accounting burns 0 model PU', async () => {
      const mockAnalysis = { ...validModelAnalysis, title: 'Cached Analysis' };
      // Simulate cached entry in storage
      vi.spyOn(storage, 'get').mockResolvedValueOnce(
        Buffer.from(JSON.stringify({ userId, analysis: mockAnalysis, cachedAt: Date.now() }))
      );

      const chatSpy = vi.spyOn(provider, 'chatCompletion');

      const inventory = buildMockInventory({
        assets: [
          { hash: 'h_cached', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer },
        ],
        occurrences: [{ occurrenceId: 'o1', assetHash: 'h_cached', orderIndex: 1, heading: 'Cache Test' }],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(res.stats.cacheHitCount).toBe(1);
      expect(res.stats.completedCount).toBe(1);
      expect(res.stats.puReserved).toBe(1);
      // Consumed model PU is 0 for cache hit!
      expect(res.stats.puConsumed).toBe(0);
      expect(chatSpy).not.toHaveBeenCalled();
    });

    it('21. Provider failures consume 0 model PU', async () => {
      vi.spyOn(provider, 'chatCompletion').mockRejectedValueOnce(new Error('Model 500 Internal Error'));

      const inventory = buildMockInventory({
        assets: [
          { hash: 'h_fail', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer },
        ],
        occurrences: [{ occurrenceId: 'o1', assetHash: 'h_fail', orderIndex: 1 }],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(res.stats.failedCount).toBe(1);
      expect(res.stats.puReserved).toBe(1);
      expect(res.stats.puConsumed).toBe(0);
      expect(res.assets[0].status).toBe('FAILED');
    });
  });

  // =========================================================================
  // Section D: Lazy Loading and Resource Handling
  // =========================================================================
  describe('D. Lazy Loading and Resource Handling', () => {
    it('22. Unselected images are never loaded', async () => {
      let unselectedLoaded = false;
      let selectedLoaded = false;

      vi.spyOn(provider, 'chatCompletion').mockResolvedValueOnce({
        text: JSON.stringify(validModelAnalysis),
      });

      const inventory = buildMockInventory({
        assets: [
          {
            hash: 'h_icon',
            mimeType: 'image/png',
            width: 20,
            height: 20,
            loadBuffer: async () => {
              unselectedLoaded = true;
              return dummyBuffer;
            },
          },
          {
            hash: 'h_diagram',
            mimeType: 'image/png',
            width: 800,
            height: 600,
            isContent: true,
            loadBuffer: async () => {
              selectedLoaded = true;
              return dummyBuffer;
            },
          },
        ],
        occurrences: [
          { occurrenceId: 'o1', assetHash: 'h_icon', orderIndex: 1 },
          { occurrenceId: 'o2', assetHash: 'h_diagram', orderIndex: 2, heading: 'Educational Diagram' },
        ],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(selectedLoaded).toBe(true);
      expect(unselectedLoaded).toBe(false);
      expect(res.stats.completedCount).toBe(1);
    });

    it('23. Selected images load only when scheduled to run', async () => {
      const loadTimestamps = [];

      vi.spyOn(provider, 'chatCompletion').mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 20));
        return { text: JSON.stringify(validModelAnalysis) };
      });

      const inventory = buildMockInventory({
        assets: [
          {
            hash: 'h_a',
            mimeType: 'image/png',
            width: 500,
            height: 400,
            loadBuffer: async () => {
              loadTimestamps.push(Date.now());
              return dummyBuffer;
            },
          },
        ],
        occurrences: [{ occurrenceId: 'o1', assetHash: 'h_a', orderIndex: 1 }],
      });

      const beforeRun = Date.now();
      await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(loadTimestamps).toHaveLength(1);
      expect(loadTimestamps[0]).toBeGreaterThanOrEqual(beforeRun);
    });

    it('24. Duplicate assets are not unnecessarily reloaded multiple times', async () => {
      let loadCount = 0;
      vi.spyOn(provider, 'chatCompletion').mockResolvedValueOnce({
        text: JSON.stringify(validModelAnalysis),
      });

      const inventory = buildMockInventory({
        assets: [
          {
            hash: 'h_dup',
            mimeType: 'image/png',
            width: 500,
            height: 400,
            loadBuffer: async () => {
              loadCount++;
              return dummyBuffer;
            },
          },
        ],
        occurrences: [
          { occurrenceId: 'o1', assetHash: 'h_dup', slideNumber: 1, orderIndex: 1 },
          { occurrenceId: 'o2', assetHash: 'h_dup', slideNumber: 2, orderIndex: 2 },
          { occurrenceId: 'o3', assetHash: 'h_dup', slideNumber: 3, orderIndex: 3 },
        ],
      });

      await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(loadCount).toBe(1);
    });

    it('25. Invalid or empty buffers returned by loader are handled safely', async () => {
      const inventory = buildMockInventory({
        assets: [
          {
            hash: 'h_corrupt',
            mimeType: 'image/png',
            width: 500,
            height: 400,
            loadBuffer: async () => Buffer.alloc(0), // empty buffer
          },
        ],
        occurrences: [{ occurrenceId: 'o1', assetHash: 'h_corrupt', orderIndex: 1 }],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(res.stats.failedCount).toBe(1);
      expect(res.assets[0].status).toBe('FAILED');
      expect(res.assets[0].error).toContain('empty or invalid buffer');
    });

    it('26. Loader error in one asset does not abort unrelated analyses', async () => {
      vi.spyOn(provider, 'chatCompletion').mockResolvedValueOnce({
        text: JSON.stringify(validModelAnalysis),
      });

      const inventory = buildMockInventory({
        assets: [
          {
            hash: 'h_err',
            mimeType: 'image/png',
            width: 500,
            height: 400,
            loadBuffer: async () => {
              throw new Error('Disk read fault');
            },
          },
          {
            hash: 'h_ok',
            mimeType: 'image/png',
            width: 500,
            height: 400,
            loadBuffer: async () => dummyBuffer,
          },
        ],
        occurrences: [
          { occurrenceId: 'o1', assetHash: 'h_err', orderIndex: 1 },
          { occurrenceId: 'o2', assetHash: 'h_ok', orderIndex: 2 },
        ],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(res.status).toBe('PARTIAL');
      expect(res.stats.failedCount).toBe(1);
      expect(res.stats.completedCount).toBe(1);
      expect(res.assets.find((a) => a.assetHash === 'h_err').status).toBe('FAILED');
      expect(res.assets.find((a) => a.assetHash === 'h_ok').status).toBe('COMPLETED');
    });
  });

  // =========================================================================
  // Section E: Concurrency and Cancellation
  // =========================================================================
  describe('E. Concurrency and Cancellation', () => {
    it('27. Local provider never exceeds concurrency 1', async () => {
      let activeRequests = 0;
      let maxActiveObserved = 0;

      vi.spyOn(provider, 'chatCompletion').mockImplementation(async () => {
        activeRequests++;
        maxActiveObserved = Math.max(maxActiveObserved, activeRequests);
        await new Promise((r) => setTimeout(r, 25));
        activeRequests--;
        return { text: JSON.stringify(validModelAnalysis) };
      });

      const assets = Array.from({ length: 4 }, (_, i) => ({
        hash: `h_local_${i}`,
        mimeType: 'image/png',
        width: 500,
        height: 400,
        loadBuffer: async () => dummyBuffer,
      }));
      const occurrences = assets.map((a, i) => ({ occurrenceId: `o_${i}`, assetHash: a.hash, orderIndex: i + 1 }));

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory: buildMockInventory({ assets, occurrences }),
        enableVisionProcessing: true,
        cfg: { ...defaultCfg, baseUrl: 'http://localhost:11434/v1', isLocal: true },
      });

      expect(res.providerCategory).toBe('local');
      expect(res.concurrencyLimit).toBe(1);
      expect(maxActiveObserved).toBe(1);
      expect(res.stats.maxObservedConcurrency).toBe(1);
    });

    it('28. Cloud provider limits concurrency to 2', async () => {
      let activeRequests = 0;
      let maxActiveObserved = 0;

      vi.spyOn(provider, 'chatCompletion').mockImplementation(async () => {
        activeRequests++;
        maxActiveObserved = Math.max(maxActiveObserved, activeRequests);
        await new Promise((r) => setTimeout(r, 25));
        activeRequests--;
        return { text: JSON.stringify(validModelAnalysis) };
      });

      const assets = Array.from({ length: 5 }, (_, i) => ({
        hash: `h_cloud_${i}`,
        mimeType: 'image/png',
        width: 500,
        height: 400,
        loadBuffer: async () => dummyBuffer,
      }));
      const occurrences = assets.map((a, i) => ({ occurrenceId: `o_${i}`, assetHash: a.hash, orderIndex: i + 1 }));

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory: buildMockInventory({ assets, occurrences }),
        enableVisionProcessing: true,
        cfg: { ...defaultCfg, baseUrl: 'https://api.openai.com/v1', isLocal: false },
      });

      expect(res.providerCategory).toBe('cloud');
      expect(res.concurrencyLimit).toBe(2);
      expect(maxActiveObserved).toBeLessThanOrEqual(2);
      expect(res.stats.maxObservedConcurrency).toBeLessThanOrEqual(2);
    });

    it('29. Completion order out-of-order does not alter output array ordering', async () => {
      // First asset is slow, second asset is fast
      vi.spyOn(provider, 'chatCompletion').mockImplementation(async (options) => {
        const isFirst = options.messages[0].content[0].text.includes('First Slow');
        await new Promise((r) => setTimeout(r, isFirst ? 50 : 10));
        return { text: JSON.stringify({ ...validModelAnalysis, title: isFirst ? 'First' : 'Second' }) };
      });

      const inventory = buildMockInventory({
        assets: [
          { hash: 'h_1_slow', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer },
          { hash: 'h_2_fast', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer },
        ],
        occurrences: [
          { occurrenceId: 'o1', assetHash: 'h_1_slow', orderIndex: 1, heading: 'First Slow' },
          { occurrenceId: 'o2', assetHash: 'h_2_fast', orderIndex: 2, heading: 'Second Fast' },
        ],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
        maxConcurrency: 2,
      });

      expect(res.assets).toHaveLength(2);
      // Triage order preserved!
      expect(res.assets[0].assetHash).toBe('h_1_slow');
      expect(res.assets[1].assetHash).toBe('h_2_fast');
    });

    it('30. Cancellation via AbortSignal prevents scheduling remaining tasks', async () => {
      const controller = new AbortController();

      vi.spyOn(provider, 'chatCompletion').mockImplementation(async () => {
        controller.abort(); // abort during first task
        return { text: JSON.stringify(validModelAnalysis) };
      });

      const assets = Array.from({ length: 4 }, (_, i) => ({
        hash: `h_abort_${i}`,
        mimeType: 'image/png',
        width: 500,
        height: 400,
        loadBuffer: async () => dummyBuffer,
      }));
      const occurrences = assets.map((a, i) => ({ occurrenceId: `o_${i}`, assetHash: a.hash, orderIndex: i + 1 }));

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory: buildMockInventory({ assets, occurrences }),
        enableVisionProcessing: true,
        cfg: defaultCfg,
        signal: controller.signal,
        maxConcurrency: 1,
      });

      expect(res.status).toBe('CANCELLED');
      const cancelled = res.assets.filter((a) => a.status === 'CANCELLED');
      expect(cancelled.length).toBeGreaterThan(0);
    });

    it('31. Handles per-image timeout gracefully', async () => {
      vi.spyOn(provider, 'chatCompletion').mockImplementation(async () => {
        const err = new Error('Request timed out after 50ms');
        err.status = 504;
        throw err;
      });

      const inventory = buildMockInventory({
        assets: [
          { hash: 'h_timeout', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer },
        ],
        occurrences: [{ occurrenceId: 'o1', assetHash: 'h_timeout', orderIndex: 1 }],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
        imageTimeoutMs: 50,
      });

      expect(res.status).toBe('FAILED');
      expect(res.stats.failedCount).toBe(1);
      expect(res.assets[0].error).toContain('timed out');
    });

    it('32. No unhandled promise rejections on arbitrary worker exceptions', async () => {
      const pool = new AsyncWorkerPool(2);
      let caught = false;
      try {
        await pool.run(async () => {
          throw new Error('Explosion');
        });
      } catch {
        caught = true;
      }
      expect(caught).toBe(true);
      expect(pool.active).toBe(0);
    });
  });

  // =========================================================================
  // Section F: Cache and Output Contract
  // =========================================================================
  describe('F. Cache and Output Contract', () => {
    it('33. Rejects missing or empty userId to prevent cross-user cache reuse', async () => {
      const inventory = buildMockInventory({
        assets: [{ hash: 'h1', mimeType: 'image/png', loadBuffer: async () => dummyBuffer }],
        occurrences: [{ occurrenceId: 'o1', assetHash: 'h1' }],
      });

      const resNull = await analyzeDocumentImages({
        documentId,
        userId: null, // invalid
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });
      expect(resNull.status).toBe('ERROR');
      expect(resNull.error).toContain('tenant isolation requires a valid string user ID');

      const resEmpty = await analyzeDocumentImages({
        documentId,
        userId: '   ',
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });
      expect(resEmpty.status).toBe('ERROR');
    });

    it('34. Produces distinct cache fingerprints for differing context headings', async () => {
      const putSpy = vi.spyOn(storage, 'put');

      vi.spyOn(provider, 'chatCompletion').mockResolvedValue({
        text: JSON.stringify(validModelAnalysis),
      });

      const inventory1 = buildMockInventory({
        assets: [{ hash: 'h_context', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer }],
        occurrences: [{ occurrenceId: 'o1', assetHash: 'h_context', heading: 'Context Alpha' }],
      });

      const inventory2 = buildMockInventory({
        assets: [{ hash: 'h_context', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer }],
        occurrences: [{ occurrenceId: 'o1', assetHash: 'h_context', heading: 'Context Beta' }],
      });

      await analyzeDocumentImages({ documentId, userId, inventory: inventory1, enableVisionProcessing: true, cfg: defaultCfg });
      await analyzeDocumentImages({ documentId, userId, inventory: inventory2, enableVisionProcessing: true, cfg: defaultCfg });

      // Two different cache storage keys should have been written
      const keys = putSpy.mock.calls.map((c) => c[0]);
      expect(keys).toHaveLength(2);
      expect(keys[0]).not.toBe(keys[1]);
    });

    it('35. Accurately reports cache hits in results', async () => {
      const cachedRecord = {
        userId,
        analysis: validModelAnalysis,
        cachedAt: Date.now(),
      };
      vi.spyOn(storage, 'get').mockResolvedValueOnce(Buffer.from(JSON.stringify(cachedRecord)));

      const inventory = buildMockInventory({
        assets: [{ hash: 'h_hit', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer }],
        occurrences: [{ occurrenceId: 'o1', assetHash: 'h_hit', heading: 'Heading A' }],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(res.stats.cacheHitCount).toBe(1);
      expect(res.assets[0].cacheHit).toBe(true);
    });

    it('36. Retains all occurrence metadata in result', async () => {
      vi.spyOn(provider, 'chatCompletion').mockResolvedValueOnce({
        text: JSON.stringify(validModelAnalysis),
      });

      const inventory = buildMockInventory({
        assets: [{ hash: 'h_occ_test', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer }],
        occurrences: [
          { occurrenceId: 'occ_a', assetHash: 'h_occ_test', slideNumber: 1, orderIndex: 1, alt: 'Alt 1' },
          { occurrenceId: 'occ_b', assetHash: 'h_occ_test', slideNumber: 3, orderIndex: 2, alt: 'Alt 2' },
        ],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(res.occurrenceMap['h_occ_test']).toEqual(['occ_a', 'occ_b']);
      expect(res.assets[0].occurrences).toHaveLength(2);
      expect(res.assets[0].occurrences[0].alt).toBe('Alt 1');
      expect(res.assets[0].occurrences[1].alt).toBe('Alt 2');
    });

    it('37. Output contract is 100% JSON-serializable without buffers or functions', async () => {
      vi.spyOn(provider, 'chatCompletion').mockResolvedValueOnce({
        text: JSON.stringify(validModelAnalysis),
      });

      const inventory = buildMockInventory({
        assets: [
          { hash: 'h_serial', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer },
          { hash: 'h_skip', mimeType: 'image/png', width: 10, height: 10, loadBuffer: async () => dummyBuffer },
        ],
        occurrences: [
          { occurrenceId: 'o1', assetHash: 'h_serial', orderIndex: 1 },
          { occurrenceId: 'o2', assetHash: 'h_skip', orderIndex: 2 },
        ],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      const serialized = JSON.stringify(res);
      expect(typeof serialized).toBe('string');
      expect(serialized).not.toContain('[object Object]');

      const parsed = JSON.parse(serialized);
      expect(parsed.documentId).toBe(documentId);
      expect(parsed.assets).toHaveLength(2);
      expect(parsed.assets[0].loadBuffer).toBeUndefined();
    });

    it('38. Provider secrets and raw buffers do not appear in returned diagnostics', async () => {
      vi.spyOn(provider, 'chatCompletion').mockRejectedValueOnce(
        new Error(`Failed with apiKey sk-test-secret-key-123 and bearer sk-test-secret-key-123`)
      );

      const inventory = buildMockInventory({
        assets: [{ hash: 'h_sec', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer }],
        occurrences: [{ occurrenceId: 'o1', assetHash: 'h_sec', orderIndex: 1 }],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      const serialized = JSON.stringify(res);
      expect(serialized).not.toContain('sk-test-secret-key-123');
      expect(serialized).toContain('***REDACTED***');
    });

    it('39. Vision failure preserves existing OCR text and native metadata in occurrence records', async () => {
      vi.spyOn(provider, 'chatCompletion').mockRejectedValueOnce(new Error('Gateway timeout'));

      const inventory = buildMockInventory({
        assets: [{ hash: 'h_fail_ocr', mimeType: 'image/png', width: 500, height: 400, loadBuffer: async () => dummyBuffer }],
        occurrences: [
          {
            occurrenceId: 'o_preserved',
            assetHash: 'h_fail_ocr',
            orderIndex: 1,
            heading: 'Relational Model',
            ocrText: 'Entities(pk, fk) -> Attributes',
            ocrTokens: ['Entities', 'Attributes'],
          },
        ],
      });

      const res = await analyzeDocumentImages({
        documentId,
        userId,
        inventory,
        enableVisionProcessing: true,
        cfg: defaultCfg,
      });

      expect(res.assets[0].status).toBe('FAILED');
      const preservedOcc = res.assets[0].occurrences[0];
      expect(preservedOcc.heading).toBe('Relational Model');
      expect(preservedOcc.ocrText).toBe('Entities(pk, fk) -> Attributes');
      expect(preservedOcc.ocrTokens).toContain('Entities');
    });
  });
});

//
