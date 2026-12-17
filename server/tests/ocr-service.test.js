import { describe, it, expect, vi, afterEach } from 'vitest';
import { filterOcrText } from '../src/services/ocr/filter.js';
import { isDuplicateContent, fuseContent } from '../src/services/ocr/fusion.js';
import { recognizeImage, terminateOcrPool, getOcrPoolStats } from '../src/services/ocr/engine.js';
import { createCanvas } from '@napi-rs/canvas';

afterEach(async () => {
  await terminateOcrPool();
});

describe('Phase 2B — OCR Service & Content Quality Suite', () => {
  /* ──────────────────────────────────────────────────────────────────────────
   * 1. OCR Text Quality Filtering
   * ────────────────────────────────────────────────────────────────────────── */
  describe('1. OCR Text Quality Filtering', () => {
    it('accepts meaningful, high-confidence alphanumeric text', () => {
      const res = filterOcrText('Binary Search Tree (BST) operations and complexity.', 85);
      expect(res.accepted).toBe(true);
      expect(res.cleanText).toBe('Binary Search Tree (BST) operations and complexity.');
      expect(res.reason).toBeNull();
    });

    it('rejects text when confidence is below configured threshold', () => {
      const res = filterOcrText('Valid text but extremely blurry', 35, { confidenceThreshold: 50 });
      expect(res.accepted).toBe(false);
      expect(res.reason).toBe('LOW_CONFIDENCE');
    });

    it('rejects empty or whitespace-only text', () => {
      expect(filterOcrText('', 90).accepted).toBe(false);
      expect(filterOcrText('   \n  \t  ', 90).accepted).toBe(false);
    });

    it('rejects text that is too short (< 4 characters)', () => {
      const res = filterOcrText('ok', 95);
      expect(res.accepted).toBe(false);
      expect(res.reason).toBe('TOO_SHORT');
    });

    it('rejects noisy symbol clusters with excessive symbol ratio', () => {
      const res = filterOcrText('~!@#$%^&*()_+|}{":?><~`[]\\;', 90);
      expect(res.accepted).toBe(false);
      expect(res.reason).toBe('INSUFFICIENT_ALPHANUMERIC');
    });

    it('rejects repeated character noise lines', () => {
      const res = filterOcrText('----------', 90);
      expect(res.accepted).toBe(false);
    });

    it('rejects dummy template placeholder text', () => {
      const res = filterOcrText('Click to add title here', 90);
      expect(res.accepted).toBe(false);
      expect(res.reason).toBe('PLACEHOLDER_OR_GIBBERISH');
    });

    it('rejects random non-vocalic consonant noise (e.g. JHKCNSDFMVDGHJHBJHGB)', () => {
      const res = filterOcrText('JHKCNSDFMVDGHJHBJHGB', 90);
      expect(res.accepted).toBe(false);
      expect(res.reason).toBe('PLACEHOLDER_OR_GIBBERISH');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 2. Conservative Duplicate Detection
   * ────────────────────────────────────────────────────────────────────────── */
  describe('2. Conservative Duplicate Detection', () => {
    it('identifies exact substring overlap as duplicate', () => {
      const native = 'In computer science, a binary search tree is a rooted binary tree data structure.';
      const ocr = 'binary search tree is a rooted binary tree';
      expect(isDuplicateContent(native, ocr)).toBe(true);
    });

    it('identifies high word overlap (>80%) as duplicate', () => {
      const native = 'Operating systems manage hardware memory, process scheduling, and file systems.';
      const ocr = 'operating systems manage hardware memory process scheduling file systems';
      expect(isDuplicateContent(native, ocr)).toBe(true);
    });

    it('does NOT mark distinct or complementary text as duplicate', () => {
      const native = 'Lecture 14: Tree Traversal Overview.';
      const ocr = 'Inorder traversal visits left subtree, root, then right subtree.';
      expect(isDuplicateContent(native, ocr)).toBe(false);
    });

    it('handles empty strings safely', () => {
      expect(isDuplicateContent('', 'Some text')).toBe(false);
      expect(isDuplicateContent('Native text', '')).toBe(false);
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 3. Content Fusion
   * ────────────────────────────────────────────────────────────────────────── */
  describe('3. Content Fusion', () => {
    it('fuses native text and novel OCR items with clean provenance markers', () => {
      const native = '## Slide 14: Data Structures\n\nOverview of graph representations.';
      const ocrItems = [
        {
          text: 'Adjacency Matrix vs Adjacency List Space Comparison',
          sourceType: 'embedded-image',
          marker: '<!-- image: graph_chart.png -->',
        },
      ];

      const fused = fuseContent({ nativeText: native, ocrItems, contextType: 'slide' });

      expect(fused).toContain('## Slide 14: Data Structures');
      expect(fused).toContain('<!-- image: graph_chart.png -->');
      expect(fused).toContain('**Text recovered from image:**');
      expect(fused).toContain('Adjacency Matrix vs Adjacency List Space Comparison');
    });

    it('drops OCR items that duplicate native text', () => {
      const native = '## Slide 10\n\nAdjacency Matrix vs Adjacency List';
      const ocrItems = [
        {
          text: 'Adjacency Matrix vs Adjacency List',
          sourceType: 'embedded-image',
        },
      ];

      const fused = fuseContent({ nativeText: native, ocrItems, contextType: 'slide' });
      expect(fused).toBe(native);
      expect(fused).not.toContain('**Text recovered from image:**');
    });

    it('handles scanned-page context where native text is empty', () => {
      const ocrItems = [
        {
          text: 'Recovered paragraph from full-page scanned document.',
          sourceType: 'scanned-page',
        },
      ];

      const fused = fuseContent({ nativeText: '', ocrItems, contextType: 'page' });
      expect(fused).toContain('<!-- OCR source: scanned-page -->');
      expect(fused).toContain('Recovered paragraph from full-page scanned document.');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 4. OCR Engine & Worker Pool Execution
   * ────────────────────────────────────────────────────────────────────────── */
  describe('4. OCR Engine & Worker Pool Execution', () => {
    it('returns EMPTY_INPUT safely when passed null, empty, or invalid buffer', async () => {
      const res = await recognizeImage(null);
      expect(res.status).toBe('EMPTY_INPUT');
      expect(res.accepted).toBe(false);
      expect(res.text).toBe('');

      const res2 = await recognizeImage(Buffer.alloc(0));
      expect(res2.status).toBe('EMPTY_INPUT');
    });

    it('recognizes text accurately from a real synthetic rendered image', async () => {
      // Create high-contrast canvas with known text
      const canvas = createCanvas(400, 100);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 400, 100);
      ctx.fillStyle = '#000000';
      ctx.font = '32px sans-serif';
      ctx.fillText('Operating Systems', 20, 60);

      const buffer = canvas.toBuffer('image/png');
      const res = await recognizeImage(buffer, { language: 'eng' });

      expect(res.accepted).toBe(true);
      expect(res.text).toContain('Operating Systems');
      expect(res.confidence).toBeGreaterThanOrEqual(45);
      expect(res.processingTimeMs).toBeGreaterThan(0);
      expect(res.imageHash).toBeDefined();
    });

    it('reuses workers across multiple calls without leaking or spawning uncontrolled workers', async () => {
      const canvas = createCanvas(300, 80);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 300, 80);
      ctx.fillStyle = '#000000';
      ctx.font = '28px sans-serif';
      ctx.fillText('Unit Test', 20, 50);
      const buffer = canvas.toBuffer('image/png');

      // Call 1
      await recognizeImage(buffer);
      const statsAfterCall1 = getOcrPoolStats();
      expect(statsAfterCall1.totalWorkers).toBe(1);

      // Call 2 (must reuse existing idle worker)
      await recognizeImage(buffer);
      const statsAfterCall2 = getOcrPoolStats();
      expect(statsAfterCall2.totalWorkers).toBe(1);
    });

    it('enforces timeout when recognition duration exceeds limit', async () => {
      const canvas = createCanvas(200, 50);
      const buffer = canvas.toBuffer('image/png');

      // Set timeout to 1ms to trigger timeout rejection
      const res = await recognizeImage(buffer, { timeoutMs: 1 });
      expect(res.accepted).toBe(false);
      expect(res.status).toBe('FAILED');
      expect(res.error).toMatch(/timed out/i);
    });
  });
});
//
