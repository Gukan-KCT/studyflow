import { createCanvas, loadImage } from '@napi-rs/canvas';

export const MAX_LONGEST_EDGE = 1280;
export const TILE_OVERLAP_RATIO = 0.10; // 10% overlap between adjacent quadrant tiles

/**
 * Calculates new dimensions that preserve aspect ratio while bounding the longest edge to maxEdge.
 * Never upscales an image smaller than maxEdge.
 */
export function calculateFitDimensions(width, height, maxEdge = MAX_LONGEST_EDGE) {
  if (width <= maxEdge && height <= maxEdge) {
    return { width, height, scale: 1.0 };
  }

  const scale = width >= height ? maxEdge / width : maxEdge / height;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  };
}

/**
 * Optimizes an image for vision model consumption:
 * - Downscales to MAX_LONGEST_EDGE while maintaining aspect ratio
 * - Avoids unnecessary upscaling
 * - Encodes to PNG (or JPEG if size exceeds threshold)
 */
export async function optimizeImageForVision(imageBuffer, { maxEdge = MAX_LONGEST_EDGE, format = 'image/png' } = {}) {
  const img = await loadImage(imageBuffer);
  const origWidth = img.width;
  const origHeight = img.height;

  const { width: targetWidth, height: targetHeight, scale } = calculateFitDimensions(origWidth, origHeight, maxEdge);

  const canvas = createCanvas(targetWidth, targetHeight);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  // Encode
  const isJpeg = format === 'image/jpeg' || format === 'image/jpg';
  const optimizedBuffer = isJpeg ? canvas.toBuffer('image/jpeg', 85) : canvas.toBuffer('image/png');

  return {
    buffer: optimizedBuffer,
    mimeType: isJpeg ? 'image/jpeg' : 'image/png',
    originalWidth: origWidth,
    originalHeight: origHeight,
    width: targetWidth,
    height: targetHeight,
    scale,
  };
}

/**
 * Generates 1 macro overview and 4 quadrant tiles with overlap for dense diagrams.
 * Quadrants:
 * - 0: Top-Left
 * - 1: Top-Right
 * - 2: Bottom-Left
 * - 3: Bottom-Right
 */
export async function generateTiledViews(imageBuffer, { maxEdge = MAX_LONGEST_EDGE, overlapRatio = TILE_OVERLAP_RATIO } = {}) {
  const img = await loadImage(imageBuffer);
  const origW = img.width;
  const origH = img.height;

  // 1. Macro Overview
  const overview = await optimizeImageForVision(imageBuffer, { maxEdge });

  // 2. Compute quadrant boundaries with overlap
  const halfW = Math.round(origW / 2);
  const halfH = Math.round(origH / 2);
  const overlapX = Math.round(halfW * overlapRatio);
  const overlapY = Math.round(halfH * overlapRatio);

  const quadrants = [
    // Top-Left
    {
      index: 0,
      name: 'top_left',
      cropX: 0,
      cropY: 0,
      cropW: Math.min(origW, halfW + overlapX),
      cropH: Math.min(origH, halfH + overlapY),
    },
    // Top-Right
    {
      index: 1,
      name: 'top_right',
      cropX: Math.max(0, halfW - overlapX),
      cropY: 0,
      cropW: origW - Math.max(0, halfW - overlapX),
      cropH: Math.min(origH, halfH + overlapY),
    },
    // Bottom-Left
    {
      index: 2,
      name: 'bottom_left',
      cropX: 0,
      cropY: Math.max(0, halfH - overlapY),
      cropW: Math.min(origW, halfW + overlapX),
      cropH: origH - Math.max(0, halfH - overlapY),
    },
    // Bottom-Right
    {
      index: 3,
      name: 'bottom_right',
      cropX: Math.max(0, halfW - overlapX),
      cropY: Math.max(0, halfH - overlapY),
      cropW: origW - Math.max(0, halfW - overlapX),
      cropH: origH - Math.max(0, halfH - overlapY),
    },
  ];

  const tiles = [];

  for (const q of quadrants) {
    const tileCanvas = createCanvas(q.cropW, q.cropH);
    const tileCtx = tileCanvas.getContext('2d');

    // Draw slice from source img
    tileCtx.drawImage(
      img,
      q.cropX,
      q.cropY,
      q.cropW,
      q.cropH,
      0,
      0,
      q.cropW,
      q.cropH
    );

    const tileBuffer = tileCanvas.toBuffer('image/png');
    tiles.push({
      index: q.index,
      name: q.name,
      buffer: tileBuffer,
      mimeType: 'image/png',
      cropX: q.cropX,
      cropY: q.cropY,
      cropW: q.cropW,
      cropH: q.cropH,
      originalWidth: origW,
      originalHeight: origH,
    });
  }

  return {
    overview,
    tiles,
    originalWidth: origW,
    originalHeight: origH,
  };
}

/**
 * Transforms normalized tile-relative coordinates [ymin, xmin, ymax, xmax] (0-1000)
 * back to original document image normalized coordinates (0-1000).
 */
export function transformTileBBoxToOriginal(bbox, tileMeta) {
  if (!bbox || !Array.isArray(bbox) || bbox.length !== 4) return bbox;

  const [ymin_t, xmin_t, ymax_t, xmax_t] = bbox;
  const { cropX, cropY, cropW, cropH, originalWidth, originalHeight } = tileMeta;

  // Pixel coordinates in the tile crop
  const leftPx = cropX + (xmin_t / 1000) * cropW;
  const topPx = cropY + (ymin_t / 1000) * cropH;
  const rightPx = cropX + (xmax_t / 1000) * cropW;
  const bottomPx = cropY + (ymax_t / 1000) * cropH;

  // Normalized back to 0-1000 in original image
  const normLeft = Math.max(0, Math.min(1000, Math.round((leftPx / originalWidth) * 1000)));
  const normTop = Math.max(0, Math.min(1000, Math.round((topPx / originalHeight) * 1000)));
  const normRight = Math.max(0, Math.min(1000, Math.round((rightPx / originalWidth) * 1000)));
  const normBottom = Math.max(0, Math.min(1000, Math.round((bottomPx / originalHeight) * 1000)));

  return [normTop, normLeft, normBottom, normRight];
}

//
