import { describe, it, expect } from 'vitest';
import {
  triageDocumentImages,
  classifyImageVisualType,
  computeImageHash,
  shouldTileImage,
  MAX_DOCUMENT_PROCESSING_UNITS,
  MAX_TILED_IMAGES_PER_DOC,
} from '../src/services/vision/triage.js';

describe('Phase 3 Milestone 2 — Vision Triage Suite', () => {
  const dummyBuffer = (tag, size = 10000) => {
    const buf = Buffer.alloc(size);
    buf.write(tag);
    return buf;
  };

  it('1. Excludes recurring template logos and decorative items', () => {
    const candidates = [
      {
        id: 'logo-1',
        buffer: dummyBuffer('logo-1'),
        width: 150,
        height: 80,
        isDecorative: true,
        slideNumber: 1,
      },
      {
        id: 'logo-2',
        buffer: dummyBuffer('logo-2'),
        width: 200,
        height: 100,
        frequency: 5,
        slideNumber: 2,
      },
    ];

    const result = triageDocumentImages(candidates);
    expect(result.eligible).toHaveLength(0);
    expect(result.skipped).toHaveLength(2);
    expect(result.skipped[0].reason).toBe('RECURRING_TEMPLATE_LOGO');
    expect(result.skipped[1].reason).toBe('RECURRING_TEMPLATE_LOGO');
  });

  it('2. Excludes tiny decorative icons and tracking pixels', () => {
    const candidates = [
      {
        id: 'pixel',
        buffer: dummyBuffer('pixel', 50),
        width: 1,
        height: 1,
        slideNumber: 1,
      },
      {
        id: 'bullet-icon',
        buffer: dummyBuffer('bullet', 800),
        width: 24,
        height: 24,
        slideNumber: 2,
      },
    ];

    const result = triageDocumentImages(candidates);
    expect(result.eligible).toHaveLength(0);
    expect(result.skipped[0].reason).toBe('TRACKING_PIXEL');
    expect(result.skipped[1].reason).toBe('TINY_DECORATIVE_ICON');
  });

  it('3. Excludes duplicate image content across slides', () => {
    const sharedBuf = dummyBuffer('diagram-content', 15000);
    const candidates = [
      { id: 'img-slide-1', buffer: sharedBuf, width: 600, height: 400, slideNumber: 1 },
      { id: 'img-slide-5', buffer: sharedBuf, width: 600, height: 400, slideNumber: 5 },
    ];

    const result = triageDocumentImages(candidates);
    expect(result.eligible).toHaveLength(1);
    expect(result.eligible[0].id).toBe('img-slide-1');
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toBe('DUPLICATE_IMAGE_CONTENT');
  });

  it('4. Prioritizes explicit content diagrams and lower native text density', () => {
    const candidates = [
      {
        id: 'img-dense-slide',
        buffer: dummyBuffer('img-dense'),
        width: 500,
        height: 400,
        slideNumber: 2,
        nativeTextDensity: 0.9, // 90% text
        isContent: false,
      },
      {
        id: 'img-diagram-slide',
        buffer: dummyBuffer('img-diagram'),
        width: 500,
        height: 400,
        slideNumber: 4,
        nativeTextDensity: 0.1, // 10% text (diagram heavy)
        isContent: true,
      },
    ];

    const result = triageDocumentImages(candidates);
    expect(result.eligible).toHaveLength(2);
    // img-diagram-slide must be ranked first due to isContent + low text density
    expect(result.eligible[0].id).toBe('img-diagram-slide');
    expect(result.eligible[1].id).toBe('img-dense-slide');
  });

  it('5. Preserves slide number order when priority scores are equal', () => {
    const candidates = [
      { id: 'slide-10', buffer: dummyBuffer('img-10'), width: 500, height: 400, slideNumber: 10, isContent: true },
      { id: 'slide-3', buffer: dummyBuffer('img-3'), width: 500, height: 400, slideNumber: 3, isContent: true },
      { id: 'slide-7', buffer: dummyBuffer('img-7'), width: 500, height: 400, slideNumber: 7, isContent: true },
    ];

    const result = triageDocumentImages(candidates);
    expect(result.eligible.map((img) => img.slideNumber)).toEqual([3, 7, 10]);
  });

  it('6. Enforces maximum 15 Processing Units ceiling', () => {
    // Create 18 standard images (1 PU each)
    const candidates = Array.from({ length: 18 }, (_, i) => ({
      id: `img-${i + 1}`,
      buffer: dummyBuffer(`buffer-${i + 1}`),
      width: 500,
      height: 400,
      slideNumber: i + 1,
      isContent: true,
    }));

    const result = triageDocumentImages(candidates);
    expect(result.eligible).toHaveLength(15);
    expect(result.totalAllocatedPU).toBe(15);
    expect(result.skipped).toHaveLength(3);
    expect(result.skipped[0].reason).toBe('EXCEEDS_DOCUMENT_PU_BUDGET');
  });

  it('7. Enforces maximum 2 tiled images per document', () => {
    // Create 4 candidates that qualify for tiling (5 PU each)
    const candidates = Array.from({ length: 4 }, (_, i) => ({
      id: `dense-img-${i + 1}`,
      buffer: dummyBuffer(`dense-${i + 1}`),
      width: 2000,
      height: 1800,
      ocrText: 'flowchart decision step',
      slideNumber: i + 1,
      isContent: true,
    }));

    const result = triageDocumentImages(candidates);
    // Max 2 tiled images (5 PU each = 10 PU)
    const tiled = result.eligible.filter((img) => img.isTiled);
    expect(tiled).toHaveLength(2);
    // Remaining images that fit take 1 PU standard
    const standard = result.eligible.filter((img) => !img.isTiled);
    expect(standard.length).toBeGreaterThanOrEqual(1);
    expect(result.totalAllocatedPU).toBeLessThanOrEqual(MAX_DOCUMENT_PROCESSING_UNITS);
  });

  it('8. Rejects empty or corrupt buffers and unsupported MIME types', () => {
    const candidates = [
      { id: 'empty', buffer: Buffer.alloc(0), width: 500, height: 400 },
      { id: 'bad-mime', buffer: dummyBuffer('svg'), mimeType: 'image/svg+xml', width: 500, height: 400 },
    ];

    const result = triageDocumentImages(candidates);
    expect(result.eligible).toHaveLength(0);
    expect(result.skipped[0].reason).toBe('EMPTY_OR_CORRUPT_BUFFER');
    expect(result.skipped[1].reason).toContain('UNSUPPORTED_MIME_TYPE');
  });

  it('9. Correctly classifies visual types without rejecting wide diagrams', () => {
    expect(classifyImageVisualType({ width: 1200, height: 500 })).toBe('ARCHITECTURE'); // Aspect = 2.4
    expect(classifyImageVisualType({ ocrText: 'Start -> Decision? Yes/No -> End' })).toBe('FLOWCHART');
    expect(classifyImageVisualType({ ocrText: 'Root Node -> Left Child -> Right Child' })).toBe('TREE_GRAPH');
    expect(classifyImageVisualType({ ocrText: 'Column Header | Row Data | Total' })).toBe('TABLE');
    expect(classifyImageVisualType({ ocrText: 'Percentage breakdown on x-axis trend' })).toBe('CHART');
  });
});

//
