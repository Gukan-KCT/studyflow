import { resolveAiConfig } from '../ai/config.js';
import { resolveVisionCapability, scrubSecrets } from '../ai/capabilities.js';
import { isLocalEndpoint, effectiveProviderConcurrency } from '../ai/limiter.js';
import { ALLOWED_IMAGE_MIME_TYPES } from '../ai/provider.js';
import {
  classifyImageVisualType,
  shouldTileImage,
  MAX_DOCUMENT_PROCESSING_UNITS,
  MAX_TILED_IMAGES_PER_DOC,
  STANDARD_IMAGE_PU,
  TILED_IMAGE_PU,
} from './triage.js';
import { analyzeImageWithVision } from './index.js';
import { logger } from '../../logger.js';

export const DEFAULT_MAX_PU = MAX_DOCUMENT_PROCESSING_UNITS; // 15
export const DEFAULT_MAX_TILED = MAX_TILED_IMAGES_PER_DOC; // 2
export const DEFAULT_ORCHESTRATION_TIMEOUT_MS = 120_000;
export const DEFAULT_IMAGE_TIMEOUT_MS = 60_000;

/**
 * In-memory concurrency limiter (bounded worker pool) for document image analysis.
 * Enforces strict slot release on success, error, and cancellation.
 */
export class AsyncWorkerPool {
  constructor(concurrency = 2) {
    this.concurrency = Math.max(1, Math.floor(concurrency));
    this.active = 0;
    this.maxObserved = 0;
    this.queue = [];
  }

  async run(taskFn) {
    if (this.active >= this.concurrency) {
      await new Promise((resolve) => this.queue.push(resolve));
    }
    this.active++;
    this.maxObserved = Math.max(this.maxObserved, this.active);
    try {
      return await taskFn();
    } finally {
      this.active--;
      if (this.queue.length > 0) {
        const next = this.queue.shift();
        next();
      }
    }
  }
}

/**
 * Document-wide Candidate Triage for an image inventory.
 *
 * Evaluates all unique assets and their occurrences WITHOUT loading heavy image buffers.
 * Enforces:
 * - Filtering of tracking pixels, tiny icons, and recurring template logos
 * - Educational value prioritization (diagrams, flowcharts, architectures, tables)
 * - Deterministic tie-breaking (priority score -> reading order -> asset hash)
 * - Global PU budget reservation (ceiling of 15 PU, max 2 tiled images)
 *
 * @param {object} inventory - Document image inventory from harvestDocumentImages
 * @param {object} [options]
 * @param {number} [options.maxPU=15] - Maximum Processing Units for document
 * @param {number} [options.maxTiled=2] - Maximum tiled images per document
 * @returns {{ candidates: object[], selected: object[], skipped: object[], totalReservedPU: number, tiledCount: number }}
 */
export function triageDocumentInventory(inventory, {
  maxPU = DEFAULT_MAX_PU,
  maxTiled = DEFAULT_MAX_TILED,
} = {}) {
  const assets = inventory?.assets || [];
  const occurrences = inventory?.occurrences || [];

  // 1. Group occurrences by assetHash
  const occurrencesByHash = new Map();
  for (const occ of occurrences) {
    if (!occ.assetHash) continue;
    if (!occurrencesByHash.has(occ.assetHash)) {
      occurrencesByHash.set(occ.assetHash, []);
    }
    occurrencesByHash.get(occ.assetHash).push(occ);
  }

  const scoredCandidates = [];
  const skipped = [];

  // 2. Initial filtering and scoring per unique asset
  for (const asset of assets) {
    const assetHash = asset.hash;
    const occs = occurrencesByHash.get(assetHash) || [];

    // Sort occurrences by orderIndex ascending
    occs.sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
    const firstOcc = occs[0] || {};
    const firstOrderIndex = firstOcc.orderIndex ?? 1;

    // Check MIME type
    const normMime = String(asset.mimeType || '').toLowerCase();
    if (!ALLOWED_IMAGE_MIME_TYPES.has(normMime)) {
      skipped.push({
        assetHash,
        asset,
        occurrences: occs,
        selected: false,
        skipReason: `UNSUPPORTED_MIME_TYPE: ${asset.mimeType}`,
        priorityScore: 0,
        allocatedPU: 0,
        isTiled: false,
      });
      continue;
    }

    // Check tracking pixels & micro icons
    if ((asset.width && asset.width <= 5) || (asset.height && asset.height <= 5)) {
      skipped.push({
        assetHash,
        asset,
        occurrences: occs,
        selected: false,
        skipReason: 'TRACKING_PIXEL',
        priorityScore: 0,
        allocatedPU: 0,
        isTiled: false,
      });
      continue;
    }

    // Collect OCR evidence across all occurrences of this asset
    const combinedOcrText = occs.map((o) => o.ocrText || '').filter(Boolean).join(' ');
    const combinedTokens = Array.from(new Set(occs.flatMap((o) => o.ocrTokens || [])));
    const primaryHeading = occs.find((o) => o.heading)?.heading || '';
    const surroundingText = occs.find((o) => o.surroundingText)?.surroundingText || '';

    // Check tiny decorative icons (unless explicitly marked content or with strong OCR text)
    const hasMeaningfulOcr = combinedOcrText.trim().length >= 20 || combinedTokens.length >= 3;
    if (
      !asset.isContent &&
      !hasMeaningfulOcr &&
      ((asset.width && asset.width < 60 && asset.height && asset.height < 60) ||
        (asset.sizeBytes && asset.sizeBytes < 2000))
    ) {
      skipped.push({
        assetHash,
        asset,
        occurrences: occs,
        selected: false,
        skipReason: 'TINY_DECORATIVE_ICON',
        priorityScore: 0,
        allocatedPU: 0,
        isTiled: false,
      });
      continue;
    }

    // Check template logo / recurring decorative element across slides
    if (asset.isDecorative === true || (occs.length >= 3 && (asset.width < 250 || asset.isDecorative))) {
      skipped.push({
        assetHash,
        asset,
        occurrences: occs,
        selected: false,
        skipReason: 'RECURRING_TEMPLATE_LOGO',
        priorityScore: 0,
        allocatedPU: 0,
        isTiled: false,
      });
      continue;
    }

    // Classify visual type
    const visualType = classifyImageVisualType({
      width: asset.width,
      height: asset.height,
      ocrText: combinedOcrText,
      heading: primaryHeading,
    });

    // Check tiling eligibility
    const wantsTiling = shouldTileImage({
      width: asset.width,
      height: asset.height,
      visualType,
      sizeBytes: asset.sizeBytes,
    });

    // Calculate priority score
    let priorityScore = 100;
    if (asset.isContent === true) priorityScore += 50;

    // Boost high-value educational visual structures
    if (
      visualType === 'FLOWCHART' ||
      visualType === 'ARCHITECTURE' ||
      visualType === 'TREE_GRAPH' ||
      visualType === 'TABLE' ||
      visualType === 'CHART'
    ) {
      priorityScore += 30;
    }

    // Meaningful dimensions
    if (asset.width >= 400 && asset.height >= 300) priorityScore += 20;

    // Technical OCR tokens / descriptive OCR text
    if (hasMeaningfulOcr) priorityScore += 15;

    // Heading presence
    if (primaryHeading.trim().length > 0) priorityScore += 10;

    scoredCandidates.push({
      assetHash,
      asset,
      occurrences: occs,
      primaryOccurrence: firstOcc,
      visualType,
      wantsTiling,
      priorityScore,
      firstOrderIndex,
      primaryHeading,
      surroundingText,
      combinedTokens,
      combinedOcrText,
    });
  }

  // 3. Deterministic Sorting:
  //    1. Priority score descending
  //    2. First occurrence reading order index ascending
  //    3. Asset hash lexicographically ascending (tie-breaker)
  scoredCandidates.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) {
      return b.priorityScore - a.priorityScore;
    }
    if (a.firstOrderIndex !== b.firstOrderIndex) {
      return a.firstOrderIndex - b.firstOrderIndex;
    }
    return String(a.assetHash).localeCompare(String(b.assetHash));
  });

  // 4. Global Processing Unit (PU) Allocation
  let puReserved = 0;
  let tiledCount = 0;
  const selected = [];

  for (const candidate of scoredCandidates) {
    const canTile = candidate.wantsTiling && tiledCount < maxTiled;
    const tiledCost = TILED_IMAGE_PU;
    const standardCost = STANDARD_IMAGE_PU;

    if (canTile && puReserved + tiledCost <= maxPU) {
      puReserved += tiledCost;
      tiledCount++;
      selected.push({
        ...candidate,
        selected: true,
        isTiled: true,
        allocatedPU: tiledCost,
        skipReason: null,
      });
    } else if (puReserved + standardCost <= maxPU) {
      puReserved += standardCost;
      selected.push({
        ...candidate,
        selected: true,
        isTiled: false,
        allocatedPU: standardCost,
        skipReason: null,
      });
    } else {
      skipped.push({
        assetHash: candidate.assetHash,
        asset: candidate.asset,
        occurrences: candidate.occurrences,
        selected: false,
        skipReason: 'EXCEEDS_DOCUMENT_PU_BUDGET',
        priorityScore: candidate.priorityScore,
        allocatedPU: 0,
        isTiled: false,
      });
    }
  }

  return {
    candidates: [...selected, ...skipped],
    selected,
    skipped,
    totalReservedPU: puReserved,
    tiledCount,
  };
}

/**
 * Document-wide Vision Orchestrator.
 *
 * Connects the document image inventory (Milestone 3.1) to the Core Vision Engine (Milestone 3.2).
 * Enforces:
 * - Explicit authorization gate (enableVisionProcessing)
 * - Provider vision capability check (never runs model calls on unsupported models)
 * - Tenant isolation (userId strictly enforced)
 * - Document-wide candidate triage (prioritizing educationally valuable diagrams)
 * - Shared global PU budget ceiling (default 15 PU, max 2 tiled images)
 * - Lazy buffer loading (unselected images are never loaded; selected images loaded on demand)
 * - Bounded concurrency (1 for local providers, 2 for cloud providers)
 * - Cancellation and timeout isolation
 * - Per-user semantic caching coordination
 * - Deterministic, JSON-serializable output contract
 *
 * @param {object} options
 * @param {string} options.documentId - Document ID
 * @param {string} options.userId - User ID (mandatory for tenant isolation)
 * @param {object} options.inventory - Output of harvestDocumentImages
 * @param {boolean} [options.enableVisionProcessing=false] - Explicit authorization gate
 * @param {object} [options.cfg] - Optional explicit AI provider configuration
 * @param {AbortSignal} [options.signal] - Optional cancellation signal
 * @param {number} [options.timeoutMs=120000] - Total orchestration timeout
 * @param {number} [options.imageTimeoutMs=60000] - Per-image analysis timeout
 * @param {number} [options.maxPU=15] - Maximum Processing Units for document
 * @param {number} [options.maxTiled=2] - Maximum tiled images per document
 * @param {number} [options.maxConcurrency] - Concurrency override
 * @param {boolean} [options.bypassCache=false] - Bypass semantic cache
 * @returns {Promise<object>} Structured document vision orchestration result
 */
export async function analyzeDocumentImages({
  documentId,
  userId,
  inventory,
  enableVisionProcessing = false,
  cfg: explicitCfg = null,
  signal = null,
  timeoutMs = DEFAULT_ORCHESTRATION_TIMEOUT_MS,
  imageTimeoutMs = DEFAULT_IMAGE_TIMEOUT_MS,
  maxPU = DEFAULT_MAX_PU,
  maxTiled = DEFAULT_MAX_TILED,
  maxConcurrency = null,
  bypassCache = false,
} = {}) {
  const startedAt = Date.now();

  // 1. Mandatory Tenant Isolation Check
  if (!userId || typeof userId !== 'string' || userId.trim().length === 0) {
    return {
      documentId: documentId || null,
      userId: null,
      status: 'ERROR',
      enabled: Boolean(enableVisionProcessing),
      error: 'Missing or invalid userId: tenant isolation requires a valid string user ID',
      stats: {
        totalAssets: inventory?.assets?.length ?? 0,
        totalOccurrences: inventory?.occurrences?.length ?? 0,
        candidateCount: 0,
        selectedCount: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        cacheHitCount: 0,
        puBudget: maxPU,
        puReserved: 0,
        puConsumed: 0,
        tiledAssetsCount: 0,
        maxObservedConcurrency: 0,
        elapsedMs: Date.now() - startedAt,
      },
      assets: [],
      occurrenceMap: {},
      diagnostics: {
        startedAt: new Date(startedAt).toISOString(),
        completedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startedAt,
        errors: ['Missing or invalid userId: tenant isolation requires a valid string user ID'],
        warnings: [],
      },
    };
  }

  const rawAssets = inventory?.assets || [];
  const rawOccurrences = inventory?.occurrences || [];

  // Build occurrence map: assetHash -> [occurrenceIds]
  const occurrenceMap = {};
  for (const occ of rawOccurrences) {
    if (occ.assetHash && occ.occurrenceId) {
      if (!occurrenceMap[occ.assetHash]) occurrenceMap[occ.assetHash] = [];
      occurrenceMap[occ.assetHash].push(occ.occurrenceId);
    }
  }

  // 2. Empty Inventory Fast-path
  if (rawAssets.length === 0) {
    return {
      documentId: documentId || null,
      userId,
      status: 'COMPLETED',
      enabled: Boolean(enableVisionProcessing),
      provider: null,
      model: null,
      providerCategory: 'cloud',
      concurrencyLimit: 2,
      stats: {
        totalAssets: 0,
        totalOccurrences: 0,
        candidateCount: 0,
        selectedCount: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        cacheHitCount: 0,
        puBudget: maxPU,
        puReserved: 0,
        puConsumed: 0,
        tiledAssetsCount: 0,
        maxObservedConcurrency: 0,
        elapsedMs: Date.now() - startedAt,
      },
      assets: [],
      occurrenceMap: {},
      diagnostics: {
        startedAt: new Date(startedAt).toISOString(),
        completedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startedAt,
        errors: [],
        warnings: ['Document contains no embedded image assets'],
      },
    };
  }

  // 3. Explicit Authorization Gate
  if (!enableVisionProcessing) {
    return {
      documentId: documentId || null,
      userId,
      status: 'DISABLED',
      enabled: false,
      reason: 'Vision processing is disabled by configuration (enableVisionProcessing: false)',
      provider: null,
      model: null,
      providerCategory: 'cloud',
      concurrencyLimit: 0,
      stats: {
        totalAssets: rawAssets.length,
        totalOccurrences: rawOccurrences.length,
        candidateCount: 0,
        selectedCount: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: rawAssets.length,
        cacheHitCount: 0,
        puBudget: maxPU,
        puReserved: 0,
        puConsumed: 0,
        tiledAssetsCount: 0,
        maxObservedConcurrency: 0,
        elapsedMs: Date.now() - startedAt,
      },
      assets: rawAssets.map((a) => ({
        assetHash: a.hash,
        originalFilename: a.originalFilename,
        mimeType: a.mimeType,
        status: 'SKIPPED',
        selected: false,
        skipReason: 'VISION_DISABLED',
        priorityScore: 0,
        visualType: 'UNKNOWN',
        isTiled: false,
        allocatedPU: 0,
        consumedPU: 0,
        cacheHit: false,
        visionStatus: 'DISABLED',
        analysis: null,
        mermaid: null,
        markdown: null,
        warnings: [],
        error: null,
        occurrences: (occurrenceMap[a.hash] || []).map((id) => {
          const found = rawOccurrences.find((o) => o.occurrenceId === id);
          return sanitizeOccurrence(found);
        }),
        diagnostics: {},
      })),
      occurrenceMap,
      diagnostics: {
        startedAt: new Date(startedAt).toISOString(),
        completedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startedAt,
        errors: [],
        warnings: ['Vision processing was skipped because enableVisionProcessing is false'],
      },
    };
  }

  // 4. Resolve AI Provider Configuration
  let cfg = null;
  try {
    cfg = explicitCfg || (await resolveAiConfig(userId));
  } catch (cfgErr) {
    logger.warn('Failed to resolve AI config for vision orchestration', { error: cfgErr.message, userId });
  }

  if (!cfg || (!cfg.apiKey && !cfg.isLocal)) {
    return {
      documentId: documentId || null,
      userId,
      status: 'UNCONFIGURED',
      enabled: true,
      reason: 'AI provider is not configured or missing API credentials',
      provider: cfg?.provider || null,
      model: cfg?.model || null,
      providerCategory: 'cloud',
      concurrencyLimit: 0,
      stats: {
        totalAssets: rawAssets.length,
        totalOccurrences: rawOccurrences.length,
        candidateCount: 0,
        selectedCount: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: rawAssets.length,
        cacheHitCount: 0,
        puBudget: maxPU,
        puReserved: 0,
        puConsumed: 0,
        tiledAssetsCount: 0,
        maxObservedConcurrency: 0,
        elapsedMs: Date.now() - startedAt,
      },
      assets: rawAssets.map((a) => ({
        assetHash: a.hash,
        originalFilename: a.originalFilename,
        mimeType: a.mimeType,
        status: 'SKIPPED',
        selected: false,
        skipReason: 'PROVIDER_UNCONFIGURED',
        priorityScore: 0,
        visualType: 'UNKNOWN',
        isTiled: false,
        allocatedPU: 0,
        consumedPU: 0,
        cacheHit: false,
        visionStatus: 'UNCONFIGURED',
        analysis: null,
        mermaid: null,
        markdown: null,
        warnings: [],
        error: null,
        occurrences: (occurrenceMap[a.hash] || []).map((id) => {
          const found = rawOccurrences.find((o) => o.occurrenceId === id);
          return sanitizeOccurrence(found);
        }),
        diagnostics: {},
      })),
      occurrenceMap,
      diagnostics: {
        startedAt: new Date(startedAt).toISOString(),
        completedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startedAt,
        errors: ['AI provider is not configured or missing API credentials'],
        warnings: [],
      },
    };
  }

  // 5. Verify Provider Multimodal Vision Capability
  let capability = null;
  try {
    capability = await resolveVisionCapability({
      provider: cfg.provider,
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      signal,
    });
  } catch (capErr) {
    capability = { supported: false, reason: capErr.message };
  }

  if (!capability || !capability.supported) {
    return {
      documentId: documentId || null,
      userId,
      status: 'UNSUPPORTED_PROVIDER',
      enabled: true,
      reason: capability?.reason || `Configured model ${cfg.model} does not support image understanding`,
      provider: cfg.provider,
      model: cfg.model,
      providerCategory: isLocalEndpoint({ provider: cfg.provider, baseUrl: cfg.baseUrl, isLocal: cfg.isLocal })
        ? 'local'
        : 'cloud',
      concurrencyLimit: 0,
      stats: {
        totalAssets: rawAssets.length,
        totalOccurrences: rawOccurrences.length,
        candidateCount: 0,
        selectedCount: 0,
        completedCount: 0,
        failedCount: 0,
        skippedCount: rawAssets.length,
        cacheHitCount: 0,
        puBudget: maxPU,
        puReserved: 0,
        puConsumed: 0,
        tiledAssetsCount: 0,
        maxObservedConcurrency: 0,
        elapsedMs: Date.now() - startedAt,
      },
      assets: rawAssets.map((a) => ({
        assetHash: a.hash,
        originalFilename: a.originalFilename,
        mimeType: a.mimeType,
        status: 'SKIPPED',
        selected: false,
        skipReason: 'UNSUPPORTED_PROVIDER',
        priorityScore: 0,
        visualType: 'UNKNOWN',
        isTiled: false,
        allocatedPU: 0,
        consumedPU: 0,
        cacheHit: false,
        visionStatus: 'UNSUPPORTED_PROVIDER',
        analysis: null,
        mermaid: null,
        markdown: null,
        warnings: [],
        error: capability?.reason || 'Model does not support vision',
        occurrences: (occurrenceMap[a.hash] || []).map((id) => {
          const found = rawOccurrences.find((o) => o.occurrenceId === id);
          return sanitizeOccurrence(found);
        }),
        diagnostics: {},
      })),
      occurrenceMap,
      diagnostics: {
        startedAt: new Date(startedAt).toISOString(),
        completedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startedAt,
        errors: [capability?.reason || `Configured model ${cfg.model} does not support image understanding`],
        warnings: [],
      },
    };
  }

  // 6. Concurrency Limit Determination
  const isLocal = isLocalEndpoint({
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    isLocal: cfg.isLocal,
  });
  const concurrencyLimit = effectiveProviderConcurrency({
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    isLocal,
    maxConcurrency,
  });

  const pool = new AsyncWorkerPool(concurrencyLimit);

  // 7. Document-wide Candidate Triage (Zero eager buffer loading!)
  const triage = triageDocumentInventory(inventory, { maxPU, maxTiled });
  const { candidates, selected, skipped, totalReservedPU, tiledCount } = triage;

  let completedCount = 0;
  let failedCount = 0;
  let cacheHitCount = 0;
  let totalConsumedPU = 0;
  const executionErrors = [];
  const executionWarnings = [];

  // 8. Bounded Concurrent Execution for Selected Candidates
  // Pre-allocate results array mapped by candidate assetHash to preserve deterministic triage ordering
  const resultMap = new Map();

  // Populate skipped items immediately
  for (const sk of skipped) {
    resultMap.set(sk.assetHash, {
      assetHash: sk.assetHash,
      originalFilename: sk.asset?.originalFilename || null,
      mimeType: sk.asset?.mimeType || null,
      status: 'SKIPPED',
      selected: false,
      skipReason: sk.skipReason,
      priorityScore: sk.priorityScore,
      visualType: 'UNKNOWN',
      isTiled: false,
      allocatedPU: 0,
      consumedPU: 0,
      cacheHit: false,
      visionStatus: 'SKIPPED',
      analysis: null,
      mermaid: null,
      markdown: null,
      warnings: [],
      error: null,
      occurrences: (sk.occurrences || []).map(sanitizeOccurrence),
      diagnostics: {},
    });
  }

  // Execute selected candidates
  const tasks = selected.map((candidate) => async () => {
    const { assetHash, asset, occurrences: candOccs, primaryOccurrence, isTiled, allocatedPU } = candidate;

    // Check cancellation before work begins
    if (signal?.aborted) {
      resultMap.set(assetHash, {
        assetHash,
        originalFilename: asset?.originalFilename || null,
        mimeType: asset?.mimeType || null,
        status: 'CANCELLED',
        selected: true,
        skipReason: null,
        priorityScore: candidate.priorityScore,
        visualType: candidate.visualType,
        isTiled,
        allocatedPU,
        consumedPU: 0,
        cacheHit: false,
        visionStatus: 'CANCELLED',
        analysis: null,
        mermaid: null,
        markdown: null,
        warnings: [],
        error: 'Operation cancelled via AbortSignal',
        occurrences: candOccs.map(sanitizeOccurrence),
        diagnostics: {},
      });
      return;
    }

    const itemStart = Date.now();
    let loadedBuffer = null;

    try {
      // 9. Lazy Buffer Loading: ONLY load buffer now that asset is scheduled!
      if (typeof asset.loadBuffer !== 'function') {
        throw new Error('Asset does not provide a loadBuffer loader function');
      }

      loadedBuffer = await asset.loadBuffer();
      if (!loadedBuffer || !Buffer.isBuffer(loadedBuffer) || loadedBuffer.length === 0) {
        throw new Error('Asset loader returned an empty or invalid buffer');
      }

      // 10. Execute Core Vision Engine
      const visionResult = await analyzeImageWithVision({
        imageBuffer: loadedBuffer,
        mimeType: asset.mimeType,
        userId,
        documentId,
        slideNumber: primaryOccurrence?.slideNumber ?? null,
        pageNumber: primaryOccurrence?.pageNumber ?? null,
        heading: candidate.primaryHeading,
        title: primaryOccurrence?.heading || candidate.primaryHeading,
        surroundingText: candidate.surroundingText,
        ocrTokens: candidate.combinedTokens,
        enableVisionProcessing: true,
        cfg,
        signal,
        timeoutMs: imageTimeoutMs,
        bypassCache,
      });

      const isCompleted = visionResult.status === 'COMPLETED';
      const isCacheHit = Boolean(visionResult.diagnostics?.cacheHit);

      if (isCompleted) {
        completedCount++;
        if (isCacheHit) {
          cacheHitCount++;
          // Cache hit: 0 fresh model inference PU consumed
        } else {
          totalConsumedPU += allocatedPU;
        }

        resultMap.set(assetHash, {
          assetHash,
          originalFilename: asset.originalFilename || null,
          mimeType: asset.mimeType,
          status: 'COMPLETED',
          selected: true,
          skipReason: null,
          priorityScore: candidate.priorityScore,
          visualType: candidate.visualType,
          isTiled,
          allocatedPU,
          consumedPU: isCacheHit ? 0 : allocatedPU,
          cacheHit: isCacheHit,
          visionStatus: visionResult.status,
          analysis: visionResult.analysis || null,
          mermaid: visionResult.mermaid || null,
          markdown: visionResult.markdown || null,
          warnings: visionResult.warnings || [],
          error: null,
          occurrences: candOccs.map(sanitizeOccurrence),
          diagnostics: {
            ...visionResult.diagnostics,
            elapsedMs: Date.now() - itemStart,
          },
        });
      } else {
        // Model failure, validation error, or malformed output
        failedCount++;
        const safeError = scrubSecrets(visionResult.error || visionResult.errors?.join(', ') || 'Vision analysis failed', cfg.apiKey);
        executionErrors.push(`Asset ${assetHash.slice(0, 8)} failed: ${safeError}`);

        resultMap.set(assetHash, {
          assetHash,
          originalFilename: asset.originalFilename || null,
          mimeType: asset.mimeType,
          status: 'FAILED',
          selected: true,
          skipReason: null,
          priorityScore: candidate.priorityScore,
          visualType: candidate.visualType,
          isTiled,
          allocatedPU,
          consumedPU: 0, // Unsuccessful inference does not burn active model PU
          cacheHit: false,
          visionStatus: visionResult.status,
          analysis: null,
          mermaid: null,
          markdown: null,
          warnings: visionResult.warnings || [],
          error: safeError,
          occurrences: candOccs.map(sanitizeOccurrence),
          diagnostics: {
            ...visionResult.diagnostics,
            elapsedMs: Date.now() - itemStart,
          },
        });
      }
    } catch (err) {
      failedCount++;
      const safeError = scrubSecrets(err?.message || 'Unknown asset processing error', cfg?.apiKey);
      executionErrors.push(`Asset ${assetHash.slice(0, 8)} error: ${safeError}`);

      resultMap.set(assetHash, {
        assetHash,
        originalFilename: asset?.originalFilename || null,
        mimeType: asset?.mimeType || null,
        status: 'FAILED',
        selected: true,
        skipReason: null,
        priorityScore: candidate.priorityScore,
        visualType: candidate.visualType,
        isTiled,
        allocatedPU,
        consumedPU: 0,
        cacheHit: false,
        visionStatus: 'ERROR',
        analysis: null,
        mermaid: null,
        markdown: null,
        warnings: [],
        error: safeError,
        occurrences: candOccs.map(sanitizeOccurrence),
        diagnostics: {
          elapsedMs: Date.now() - itemStart,
        },
      });
    } finally {
      // Immediate garbage collection hint: clear buffer reference
      loadedBuffer = null;
    }
  });

  // Run all tasks through worker pool
  await Promise.all(tasks.map((task) => pool.run(task)));

  // 11. Compile Deterministic Output
  // Preserve exact sorted order of candidates (selected first in triage order, then skipped in order)
  const finalAssets = candidates.map((c) => resultMap.get(c.assetHash)).filter(Boolean);

  let overallStatus = 'COMPLETED';
  if (signal?.aborted) {
    overallStatus = 'CANCELLED';
  } else if (selected.length > 0 && completedCount === 0 && failedCount > 0) {
    overallStatus = 'FAILED';
  } else if (failedCount > 0) {
    overallStatus = 'PARTIAL';
  } else if (selected.length === 0) {
    overallStatus = 'COMPLETED';
    executionWarnings.push('No visual assets were selected for analysis (all were skipped or filtered by triage)');
  }

  return {
    documentId: documentId || null,
    userId,
    status: overallStatus,
    enabled: true,
    provider: cfg.provider,
    model: cfg.model,
    providerCategory: isLocal ? 'local' : 'cloud',
    concurrencyLimit,
    stats: {
      totalAssets: rawAssets.length,
      totalOccurrences: rawOccurrences.length,
      candidateCount: candidates.length,
      selectedCount: selected.length,
      completedCount,
      failedCount,
      skippedCount: skipped.length,
      cacheHitCount,
      puBudget: maxPU,
      puReserved: totalReservedPU,
      puConsumed: totalConsumedPU,
      tiledAssetsCount: tiledCount,
      maxObservedConcurrency: pool.maxObserved,
      elapsedMs: Date.now() - startedAt,
    },
    assets: finalAssets,
    occurrenceMap,
    diagnostics: {
      startedAt: new Date(startedAt).toISOString(),
      completedAt: new Date().toISOString(),
      elapsedMs: Date.now() - startedAt,
      errors: executionErrors,
      warnings: executionWarnings,
    },
  };
}

/**
 * Sanitizes an occurrence record to guarantee strict JSON-serializability
 * and avoid accidental memory retention of raw buffers or internal DOM nodes.
 */
function sanitizeOccurrence(occ) {
  if (!occ || typeof occ !== 'object') return null;
  return {
    occurrenceId: occ.occurrenceId || null,
    slideNumber: occ.slideNumber ?? null,
    pageNumber: occ.pageNumber ?? null,
    orderIndex: occ.orderIndex ?? 1,
    position: occ.position || null,
    alt: occ.alt || null,
    heading: occ.heading || null,
    surroundingText: occ.surroundingText || '',
    ocrText: occ.ocrText || null,
    ocrTokens: Array.isArray(occ.ocrTokens) ? [...occ.ocrTokens] : [],
    classificationHint: occ.classificationHint || null,
    provenance: occ.provenance || null,
  };
}

//
