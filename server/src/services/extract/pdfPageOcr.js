import path from 'node:path';
import { createRequire } from 'node:module';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { renderPdfPage } from './pdfRenderer.js';
import { recognizeImage, cachedOcr, OCR_CONFIG } from '../ocr/index.js';
import { pixelsOf } from '../ocr/preprocess.js';
import { logger } from '../../logger.js';

/**
 * Page-level OCR for PDFs, shared by plain-text extraction and Markdown
 * conversion so both see the same decision and the same cached result.
 */

const SCANNED_MAX_CHARS = 20; // fewer native characters: the page is a scan
const SPARSE_MAX_CHARS = 400; // below this a full-page image may hold the content
const MIN_REGION_AREA = 0.03; // ignore logos and icons (share of the page)
const FULL_PAGE_AREA = 0.7;

const require = createRequire(import.meta.url);
const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json')).replace(/\\/g, '/');

/**
 * Open a PDF with pdf.js's own local decoders and fonts. Without them,
 * JPEG 2000, JBIG2 and CCITT (fax) scans render as blank pages.
 */
export function openPdf(buffer) {
  return getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
    wasmUrl: `${pdfjsDir}/wasm/`,
    standardFontDataUrl: `${pdfjsDir}/standard_fonts/`,
    cMapUrl: `${pdfjsDir}/cmaps/`,
    cMapPacked: true,
  }).promise;
}

// Image masks are how many black-and-white scans are stored
const UNIT_SQUARE_OPS = new Set([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
]);
const IMAGE_OPS = new Set([
  ...UNIT_SQUARE_OPS,
  OPS.paintImageXObjectRepeat,
  OPS.paintInlineImageXObjectGroup,
  OPS.paintImageMaskXObjectGroup,
  OPS.paintImageMaskXObjectRepeat,
]);

/** Checks whether a PDF page operator list contains image operations. */
export function countPageImages(operatorList) {
  return (operatorList?.fnArray ?? []).filter((fn) => IMAGE_OPS.has(fn)).length;
}

const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

const areaOf = (r) => (r.x1 - r.x0) * (r.y1 - r.y0);
const clamp01 = (n) => Math.min(1, Math.max(0, n));

/** Where images sit on the page, as fractions of its width and height. */
function findImageRegions(page, { fnArray, argsArray }) {
  const viewport = page.getViewport({ scale: 1 });
  let matrix = viewport.transform;
  const stack = [];
  const regions = [];
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];
    if (fn === OPS.save) stack.push(matrix);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) matrix = stack.pop() ?? matrix;
    else if (fn === OPS.transform) matrix = multiply(matrix, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (args?.[0]) matrix = multiply(matrix, args[0]);
    } else if (UNIT_SQUARE_OPS.has(fn)) {
      const [a, b, c, d, e, f] = matrix;
      const xs = [e, e + a, e + c, e + a + c].map((x) => clamp01(x / viewport.width));
      const ys = [f, f + b, f + d, f + b + d].map((y) => clamp01(y / viewport.height));
      const region = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
      if (areaOf(region) > 0) regions.push(region);
    }
  }
  return mergeRegions(regions);
}

/** Join touching pieces: scanners often store one page as several strips. */
function mergeRegions(regions) {
  const gap = 0.005;
  const merged = [];
  // Pages drawn from very many tiny images are not worth comparing pairwise
  for (let region of regions.slice(0, 500)) {
    for (let i = 0; i < merged.length; i++) {
      const m = merged[i];
      const touches =
        region.x0 <= m.x1 + gap && region.x1 >= m.x0 - gap &&
        region.y0 <= m.y1 + gap && region.y1 >= m.y0 - gap;
      if (!touches) continue;
      region = {
        x0: Math.min(region.x0, m.x0), y0: Math.min(region.y0, m.y0),
        x1: Math.max(region.x1, m.x1), y1: Math.max(region.y1, m.y1),
      };
      merged.splice(i, 1);
      i = -1; // the larger region may touch earlier ones
    }
    merged.push(region);
  }
  return merged;
}

/**
 * Decide what on a page needs OCR.
 * @returns {Promise<{ mode: 'scanned-page' | 'hybrid-page', regions: object[] } | null>}
 */
export async function planPageOcr(page, nativeText) {
  const nativeChars = nativeText.replace(/\s/g, '').length;
  let ops;
  try {
    ops = await page.getOperatorList();
  } catch {
    // Unreadable drawing commands: only worth rendering if there is no text
    return nativeChars < SCANNED_MAX_CHARS ? { mode: 'scanned-page', regions: [] } : null;
  }
  if (countPageImages(ops) === 0) return null;
  if (nativeChars < SCANNED_MAX_CHARS) return { mode: 'scanned-page', regions: [] };

  const regions = findImageRegions(page, ops).filter((r) => {
    const area = areaOf(r);
    // A full-page image behind plenty of text is an already searchable scan
    // or a background, so its content is in the native text
    return area >= MIN_REGION_AREA && (area < FULL_PAGE_AREA || nativeChars < SPARSE_MAX_CHARS);
  });
  return regions.length ? { mode: 'hybrid-page', regions } : null;
}

async function recognizePage(page, { mode, regions }) {
  const { canvas, width, height } = await renderPdfPage(page, {
    scale: OCR_CONFIG.renderDpi / 72,
    maxDimension: OCR_CONFIG.maxDimension,
    asCanvas: true,
  });
  const ctx = canvas.getContext('2d');
  const areas = regions.length ? regions : [{ x0: 0, y0: 0, x1: 1, y1: 1 }];
  const results = [];
  for (const r of areas) {
    const x = Math.floor(r.x0 * width);
    const y = Math.floor(r.y0 * height);
    const w = Math.max(1, Math.min(width, Math.ceil(r.x1 * width)) - x);
    const h = Math.max(1, Math.min(height, Math.ceil(r.y1 * height)) - y);
    const result = await recognizeImage(pixelsOf(ctx, x, y, w, h), { sourceType: mode });
    const onPage = (item) => ({
      ...item,
      bbox: { x0: item.bbox.x0 + x, y0: item.bbox.y0 + y, x1: item.bbox.x1 + x, y1: item.bbox.y1 + y },
    });
    results.push({ ...result, words: result.words.map(onPage), lines: result.lines.map(onPage) });
  }
  const size = { pageWidth: width, pageHeight: height };
  if (results.length === 1) return { ...results[0], ...size };

  // `line` on a word is its index in `lines`, so shift it when joining
  const accepted = results.filter((r) => r.accepted);
  const failed = results.find((r) => r.status === 'FAILED');
  const lines = [];
  const words = [];
  for (const r of accepted) {
    const offset = lines.length;
    lines.push(...r.lines);
    words.push(...r.words.map((word) => ({ ...word, line: word.line + offset })));
  }
  return {
    ...(accepted[0] ?? results[0]),
    ...size,
    text: accepted.map((r) => r.text).join('\n\n'),
    rawText: accepted.map((r) => r.rawText).join('\n'),
    lines,
    words,
    confidence: accepted.length
      ? Math.round(accepted.reduce((sum, r) => sum + r.confidence, 0) / accepted.length)
      : 0,
    processingTimeMs: results.reduce((sum, r) => sum + r.processingTimeMs, 0),
    accepted: accepted.length > 0,
    // Reported as failed so a partly read page is retried, not cached
    ...(failed ? { status: 'FAILED', error: failed.error } : {}),
  };
}

/** Tracks OCR work and problems across the pages of one document. */
export function createOcrTally() {
  return { attempted: 0, scannedPages: 0, failedPages: [], skippedPages: [] };
}

/**
 * Run OCR on a page if it needs it. Never throws: one bad page must not lose
 * the rest of the document, so problems are recorded in the tally.
 *
 * @returns {Promise<{ mode: string, text: string, result: object } | null>}
 */
export async function ocrPageIfNeeded(page, { docHash, nativeText, tally }) {
  if (!OCR_CONFIG.enabled) return null;
  const pageNumber = page.pageNumber;
  try {
    const plan = await planPageOcr(page, nativeText);
    if (!plan) return null;
    if (plan.mode === 'scanned-page') tally.scannedPages++;
    if (tally.attempted >= OCR_CONFIG.maxPagesPerDoc) {
      tally.skippedPages.push(pageNumber);
      return null;
    }
    tally.attempted++;

    const result = await cachedOcr({
      scope: docHash,
      key: `pdf-page:${pageNumber}:${JSON.stringify(plan)}`,
      recognize: () => recognizePage(page, plan),
    });
    if (result.status === 'FAILED') tally.failedPages.push(pageNumber);
    const text = result.accepted ? result.text.trim() : '';
    return text ? { mode: plan.mode, text, result } : null;
  } catch (err) {
    tally.failedPages.push(pageNumber);
    logger.warn('PDF page OCR failed', { page: pageNumber, error: err.message });
    return null;
  }
}
//
