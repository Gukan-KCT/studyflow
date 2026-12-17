import { describe, it, expect } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import {
  calculateFitDimensions,
  optimizeImageForVision,
  generateTiledViews,
  transformTileBBoxToOriginal,
  MAX_LONGEST_EDGE,
} from '../src/services/vision/optimizer.js';

describe('Phase 3 Milestone 2 — Vision Optimizer & Tiling Suite', () => {
  function createSyntheticImage(w, h, color = '#2b5c8f') {
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, h);
    // Draw diagonal test line
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(w, h);
    ctx.stroke();
    return canvas.toBuffer('image/png');
  }

  it('1. Calculates fit dimensions preserving aspect ratio without upscaling', () => {
    // Smaller than maxEdge -> no upscaling
    const small = calculateFitDimensions(800, 600, 1280);
    expect(small).toEqual({ width: 800, height: 600, scale: 1.0 });

    // Larger than maxEdge -> downscaled preserving aspect ratio
    const largeWide = calculateFitDimensions(2560, 1440, 1280);
    expect(largeWide.width).toBe(1280);
    expect(largeWide.height).toBe(720);
    expect(largeWide.scale).toBe(0.5);

    const largeTall = calculateFitDimensions(1000, 2000, 1280);
    expect(largeTall.height).toBe(1280);
    expect(largeTall.width).toBe(640);
  });

  it('2. Optimizes standard image to PNG buffer within max edge', async () => {
    const testBuf = createSyntheticImage(1920, 1080);
    const optimized = await optimizeImageForVision(testBuf);

    expect(optimized.width).toBe(1280);
    expect(optimized.height).toBe(720);
    expect(optimized.originalWidth).toBe(1920);
    expect(optimized.originalHeight).toBe(1080);
    expect(optimized.mimeType).toBe('image/png');
    expect(Buffer.isBuffer(optimized.buffer)).toBe(true);
  });

  it('3. Encodes to JPEG when format is requested', async () => {
    const testBuf = createSyntheticImage(800, 600);
    const optimized = await optimizeImageForVision(testBuf, { format: 'image/jpeg' });

    expect(optimized.mimeType).toBe('image/jpeg');
    // JPEG magic bytes: FF D8 FF
    expect(optimized.buffer.subarray(0, 3).toString('hex')).toBe('ffd8ff');
  });

  it('4. Generates 1 macro overview and 4 quadrant tiles with overlap for dense diagrams', async () => {
    const testBuf = createSyntheticImage(2000, 1600);
    const tiled = await generateTiledViews(testBuf);

    expect(tiled.overview).toBeDefined();
    expect(tiled.overview.width).toBe(1280);
    expect(tiled.tiles).toHaveLength(4);

    const [tl, tr, bl, br] = tiled.tiles;
    expect(tl.name).toBe('top_left');
    expect(tr.name).toBe('top_right');
    expect(bl.name).toBe('bottom_left');
    expect(br.name).toBe('bottom_right');

    // Overlap verification: quadrant width must be greater than half width (1000px)
    expect(tl.cropW).toBeGreaterThan(1000);
    expect(tr.cropW).toBeGreaterThan(1000);
    expect(bl.cropH).toBeGreaterThan(800);
    expect(br.cropH).toBeGreaterThan(800);
  });

  it('5. Transforms tile-relative coordinates back to original document coordinates across all 4 quadrants', () => {
    const origW = 2000;
    const origH = 1000;
    const cropW = 1100;
    const cropH = 550;

    // Tile 0: Top-Left (cropX: 0, cropY: 0)
    const tlMeta = { cropX: 0, cropY: 0, cropW, cropH, originalWidth: origW, originalHeight: origH };
    // Tile-relative [ymin, xmin, ymax, xmax] = center of tile (500, 500, 500, 500)
    const tlTransformed = transformTileBBoxToOriginal([500, 500, 600, 600], tlMeta);
    expect(tlTransformed[0]).toBe(275); // (500/1000 * 550)/1000 * 1000 = 275
    expect(tlTransformed[1]).toBe(275); // (500/1000 * 1100)/2000 * 1000 = 275

    // Tile 3: Bottom-Right (cropX: 900, cropY: 450)
    const brMeta = { cropX: 900, cropY: 450, cropW: 1100, cropH: 550, originalWidth: origW, originalHeight: origH };
    // Top-left of BR tile (0, 0, 0, 0) maps to (450/1000, 900/2000) = (450, 450)
    const brCorner = transformTileBBoxToOriginal([0, 0, 0, 0], brMeta);
    expect(brCorner[0]).toBe(450);
    expect(brCorner[1]).toBe(450);

    // Bottom-right of BR tile (1000, 1000, 1000, 1000) maps to (1000, 1000)
    const brFarCorner = transformTileBBoxToOriginal([1000, 1000, 1000, 1000], brMeta);
    expect(brFarCorner[0]).toBe(1000);
    expect(brFarCorner[1]).toBe(1000);
  });

  it('6. Clamps transformed coordinates safely within [0, 1000] boundaries', () => {
    const meta = { cropX: 0, cropY: 0, cropW: 1000, cropH: 1000, originalWidth: 1000, originalHeight: 1000 };
    const clamped = transformTileBBoxToOriginal([-50, -50, 1200, 1200], meta);
    expect(clamped[0]).toBe(0);
    expect(clamped[1]).toBe(0);
    expect(clamped[2]).toBe(1000);
    expect(clamped[3]).toBe(1000);
  });
});

//
