import crypto from 'node:crypto';
import { ALLOWED_IMAGE_MIME_TYPES } from '../ai/provider.js';

export const MAX_DOCUMENT_PROCESSING_UNITS = 15;
export const MAX_TILED_IMAGES_PER_DOC = 2;
export const STANDARD_IMAGE_PU = 1;
export const TILED_IMAGE_PU = 5;

/**
 * Heuristically classifies an image based on source metadata, dimensions, and optional OCR evidence.
 */
export function classifyImageVisualType({ width, height, ocrText = '', name = '', heading = '' } = {}) {
  const text = (ocrText + ' ' + name + ' ' + heading).toLowerCase();

  if (/flowchart|process|workflow|step \d|start|decision|yes.*no|algorithm/i.test(text)) {
    return 'FLOWCHART';
  }
  if (/tree|hierarchy|parent|child|node|binary tree|ast/i.test(text)) {
    return 'TREE_GRAPH';
  }
  if (/architecture|microservice|layer|component|pipeline|system design|infra|database.*server/i.test(text)) {
    return 'ARCHITECTURE';
  }
  if (/table|column|row|data grid|schedule|comparison matrix/i.test(text)) {
    return 'TABLE';
  }
  if (/chart|graph|plot|percentage|histogram|bar graph|x-axis|y-axis|trend/i.test(text)) {
    return 'CHART';
  }

  // Aspect ratio heuristics: Wide diagrams are frequently architecture, timelines, or flowcharts
  const aspect = width && height ? width / height : 1.0;
  if (aspect >= 1.8) {
    return 'ARCHITECTURE';
  }
  if (aspect >= 0.8 && aspect <= 1.5 && width >= 400 && height >= 300) {
    return 'FLOWCHART';
  }

  return 'ILLUSTRATION';
}

/**
 * Computes an image buffer's SHA-256 hash.
 */
export function computeImageHash(buffer) {
  if (!buffer || !Buffer.isBuffer(buffer)) return null;
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Decides whether an image should undergo tiling optimization.
 * Tiling is justified for high-resolution, dense diagrams (width or height >= 1600px).
 */
export function shouldTileImage({ width, height, visualType, sizeBytes } = {}) {
  const isEligibleType = visualType === 'FLOWCHART' || visualType === 'ARCHITECTURE' || visualType === 'TREE_GRAPH';
  const isHighRes = (width && width >= 1600) || (height && height >= 1600) || (sizeBytes && sizeBytes >= 1_500_000);
  return Boolean(isEligibleType && isHighRes);
}

/**
 * Triages, filters, and prioritizes a list of candidate images from a document.
 * Returns { eligible: [...], skipped: [...], totalAllocatedPU: number }
 */
export function triageDocumentImages(candidateImages = [], { maxPU = MAX_DOCUMENT_PROCESSING_UNITS, maxTiled = MAX_TILED_IMAGES_PER_DOC } = {}) {
  const eligible = [];
  const skipped = [];
  const seenHashes = new Set();
  let tiledCount = 0;
  let currentPU = 0;

  // 1. Initial filtering and scoring
  const scoredCandidates = [];

  for (const img of candidateImages) {
    const {
      id,
      buffer,
      mimeType = 'image/png',
      width,
      height,
      sizeBytes = buffer?.length ?? 0,
      slideNumber,
      pageNumber,
      isContent,
      isDecorative,
      frequency = 1,
      nativeTextDensity = 1.0, // Ratio of native text (0 = low text / diagram heavy, 1 = dense text)
      ocrText = '',
      heading = '',
    } = img;

    // Check buffer validity
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
      skipped.push({ id, reason: 'EMPTY_OR_CORRUPT_BUFFER', slideNumber, pageNumber });
      continue;
    }

    // Check MIME type
    const normMime = String(mimeType).toLowerCase();
    if (!ALLOWED_IMAGE_MIME_TYPES.has(normMime)) {
      skipped.push({ id, reason: `UNSUPPORTED_MIME_TYPE: ${mimeType}`, slideNumber, pageNumber });
      continue;
    }

    // Check tracking pixels & micro icons
    if ((width && width <= 5) || (height && height <= 5)) {
      skipped.push({ id, reason: 'TRACKING_PIXEL', slideNumber, pageNumber });
      continue;
    }
    if ((width && width < 60 && height && height < 60) || sizeBytes < 2000) {
      skipped.push({ id, reason: 'TINY_DECORATIVE_ICON', slideNumber, pageNumber });
      continue;
    }

    // Check template logo / recurring decorative element
    if (isDecorative === true || frequency >= 3) {
      skipped.push({ id, reason: 'RECURRING_TEMPLATE_LOGO', slideNumber, pageNumber });
      continue;
    }

    // Check duplicates across document
    const hash = computeImageHash(buffer);
    if (seenHashes.has(hash)) {
      skipped.push({ id, reason: 'DUPLICATE_IMAGE_CONTENT', slideNumber, pageNumber });
      continue;
    }
    seenHashes.add(hash);

    // Classify visual type
    const visualType = classifyImageVisualType({ width, height, ocrText, heading });

    // Determine if candidate warrants tiling
    const isTiledCandidate = shouldTileImage({ width, height, visualType, sizeBytes });

    // Prioritization Score calculation
    // Higher score = higher priority
    let priorityScore = 100;
    if (isContent === true) priorityScore += 50;
    // Slides with low native text density rely heavily on the visual diagram:
    priorityScore += Math.round((1 - Math.min(1, nativeTextDensity)) * 40);
    // Meaningful dimensions (>400x300):
    if (width >= 400 && height >= 300) priorityScore += 20;
    // OCR evidence present:
    if (ocrText && ocrText.trim().length > 10) priorityScore += 15;

    scoredCandidates.push({
      ...img,
      hash,
      visualType,
      isTiledCandidate,
      priorityScore,
      slideNumber: slideNumber ?? pageNumber ?? 1,
    });
  }

  // 2. Sort by priority score descending, preserving slide order on ties
  scoredCandidates.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) {
      return b.priorityScore - a.priorityScore;
    }
    return a.slideNumber - b.slideNumber;
  });

  // 3. Allocate Processing Units under document ceiling
  for (const candidate of scoredCandidates) {
    const wantsTiling = candidate.isTiledCandidate && tiledCount < maxTiled;
    const requiredPU = wantsTiling ? TILED_IMAGE_PU : STANDARD_IMAGE_PU;

    if (currentPU + requiredPU > maxPU) {
      // If tiling doesn't fit, check if standard fits
      if (wantsTiling && currentPU + STANDARD_IMAGE_PU <= maxPU) {
        currentPU += STANDARD_IMAGE_PU;
        eligible.push({
          ...candidate,
          isTiled: false,
          allocatedPU: STANDARD_IMAGE_PU,
        });
      } else {
        skipped.push({
          id: candidate.id,
          reason: 'EXCEEDS_DOCUMENT_PU_BUDGET',
          slideNumber: candidate.slideNumber,
          pageNumber: candidate.pageNumber,
        });
      }
      continue;
    }

    currentPU += requiredPU;
    if (wantsTiling) tiledCount++;

    eligible.push({
      ...candidate,
      isTiled: wantsTiling,
      allocatedPU: requiredPU,
    });
  }

  return {
    eligible,
    skipped,
    totalAllocatedPU: currentPU,
  };
}

//
