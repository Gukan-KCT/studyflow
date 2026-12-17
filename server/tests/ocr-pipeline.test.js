import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { zipSync, strToU8 } from 'fflate';
import {
  recognizeImage, terminateOcrPool, getOcrPoolStats, getOcrCacheStats, clearOcrMemoryCache,
  purgeOcrCache, cachedOcr, hashBytes, mapLimit, OCR_CONFIG,
} from '../src/services/ocr/index.js';
import { extractDocument, detectKind } from '../src/services/extract/index.js';
import { extractPdf } from '../src/services/extract/pdf.js';
import { convertToMarkdown } from '../src/services/markdown.js';
import { scanCanvas, scanPdf, jpegImage, maskImage, ccittImage, wordRecall, SCAN_TEXT } from './helpers/scanFactory.js';

const png = (canvas) => canvas.toBuffer('image/png');
const tinyScan = (text) => png(scanCanvas({ lines: [text] }));

beforeEach(() => clearOcrMemoryCache());
afterAll(() => terminateOcrPool());

describe('image clean-up runs only when needed', () => {
  it('leaves a clean page alone', async () => {
    const r = await recognizeImage(png(scanCanvas()));
    expect(r.steps).toEqual(['grayscale']);
    expect(wordRecall(SCAN_TEXT, r.text)).toBeGreaterThan(0.97);
  });

  it.each([
    ['tilted clockwise', { angle: 6 }, 'deskew'],
    ['tilted anticlockwise', { angle: -6 }, 'deskew'],
    ['noisy', { noise: 45 }, 'denoise'],
    ['shadowed', { shadow: 0.75 }, 'adaptive-threshold'],
    ['small-print', { scale: 0.4 }, 'upscale'],
  ])('recovers a %s page', async (_, options, step) => {
    const r = await recognizeImage(png(scanCanvas(options)));
    expect(r.steps).toContain(step);
    expect(wordRecall(SCAN_TEXT, r.text)).toBeGreaterThan(0.9);
  });

  it('does not treat diagram lines as page tilt', async () => {
    const canvas = scanCanvas({ lines: ['Process state diagram'] });
    const ctx = canvas.getContext('2d');
    ctx.lineWidth = 4;
    for (let i = 0; i < 8; i++) {
      ctx.beginPath();
      ctx.moveTo(100, 400 + i * 60);
      ctx.lineTo(1100, 400 + i * 60 + (i % 2 ? 1 : -1) * i * 25);
      ctx.stroke();
    }
    expect((await recognizeImage(png(canvas))).steps).not.toContain('deskew');
  });
});

describe('layout', () => {
  it('reads two columns one after the other', async () => {
    const canvas = scanCanvas({ lines: [] });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#111111';
    ctx.font = '22px serif';
    const words = SCAN_TEXT.replace(/[.]/g, '').toLowerCase().split(' ');
    let next = 0;
    const column = (x, marker) => {
      for (let y = 80; y < 920; y += 30) {
        let line = marker;
        while (ctx.measureText(`${line} ${words[next % words.length]}`).width < 500) line += ` ${words[next++ % words.length]}`;
        ctx.fillText(line, x, y);
      }
    };
    column(70, 'alpha');
    column(670, 'omega');
    const { text } = await recognizeImage(png(canvas));
    expect(text.match(/alpha/g).length).toBeGreaterThan(25);
    expect(text.lastIndexOf('alpha')).toBeLessThan(text.indexOf('omega'));
  });

  it('reads table rows across', async () => {
    const canvas = scanCanvas({ lines: [] });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#111111';
    ctx.font = '28px sans-serif';
    ['Process', 'Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India'].forEach((name, i) => {
      ctx.fillText(name, 120, 120 + i * 80);
      ctx.fillText(i ? `${i * 7} ms` : 'Burst', 520, 120 + i * 80);
      ctx.fillText(i ? `queue ${i}` : 'Level', 900, 120 + i * 80);
    });
    const { text } = await recognizeImage(png(canvas));
    expect(text).toMatch(/Charlie\s+21 ms\s+queue 3/);
  });

  it('reports word boxes in source pixels, also after deskewing', async () => {
    const straight = await recognizeImage(png(scanCanvas()));
    const word = straight.words.find((w) => w.text === 'Operating');
    expect(word.confidence).toBeGreaterThan(60);
    expect(straight.lines[word.line].text).toContain('Operating systems');
    expect(Math.abs(word.bbox.x0 - 170)).toBeLessThan(12);
    expect(Math.abs(word.bbox.y1 - 206)).toBeLessThan(16);

    // "Operating" starts at (170, 200); rotate that point like the page
    const tilted = await recognizeImage(png(scanCanvas({ angle: 5 })));
    const moved = tilted.words.find((w) => w.text === 'Operating').bbox;
    const rad = (5 * Math.PI) / 180;
    const x = 620 + (170 - 620) * Math.cos(rad) - (200 - 500) * Math.sin(rad);
    const y = 500 + (170 - 620) * Math.sin(rad) + (200 - 500) * Math.cos(rad);
    expect(Math.abs(moved.x0 - x)).toBeLessThan(20);
    expect(y).toBeGreaterThan(moved.y0 - 10);
    expect(y).toBeLessThan(moved.y1 + 10);
  });
});

describe('worker pool', () => {
  it('never starts more workers than configured', async () => {
    await terminateOcrPool();
    const image = tinyScan('Parallel request');
    const results = await Promise.all(Array.from({ length: 6 }, () => recognizeImage(image)));
    expect(results.every((r) => r.accepted)).toBe(true);
    expect(getOcrPoolStats().totalWorkers).toBeLessThanOrEqual(OCR_CONFIG.maxWorkers);
  });

  it('still serves waiting pages after every worker times out', async () => {
    const image = png(scanCanvas());
    const doomed = Array.from({ length: OCR_CONFIG.maxWorkers }, () => recognizeImage(image, { timeoutMs: 1 }));
    const waiting = recognizeImage(image);
    expect((await Promise.all(doomed)).every((r) => r.status === 'FAILED')).toBe(true);
    expect((await waiting).accepted).toBe(true);
  });

  it('reports a damaged image as failed', async () => {
    const r = await recognizeImage(png(scanCanvas()).subarray(0, 60));
    expect(r.status).toBe('FAILED');
    expect(r.words).toEqual([]);

    const corrupt = png(scanCanvas());
    corrupt.fill(0x5a, 12, 40);
    expect((await recognizeImage(corrupt)).status).toBe('FAILED');
  });
});

describe('PDF pages', () => {
  it.each([
    ['black-and-white mask', () => maskImage(scanCanvas()), SCAN_TEXT],
    ['CCITT fax', () => ccittImage, 'Virtual memory uses paging to extend physical memory'],
  ])('reads a %s scan', async (_, image, expected) => {
    const { pages, metadata } = await extractPdf(scanPdf([{ image: image() }]));
    expect(metadata.scannedPagesCount).toBe(1);
    expect(wordRecall(expected, pages[0].text)).toBeGreaterThan(0.9);
  });

  it('reads a figure on a page that already has plenty of native text', async () => {
    const text = Array.from({ length: 10 }, (_, i) => `Native paragraph line ${i} with ordinary selectable words in it`);
    const pdf = scanPdf([{ image: jpegImage(scanCanvas({ lines: ['Semaphore waiting queue'] })), box: [60, 60, 450, 363], text }]);
    const { markdown } = await convertToMarkdown(pdf, 'pdf');
    expect(markdown).toContain('Native paragraph line 9');
    expect(markdown).toMatch(/Semaphore waiting queue/);
    expect(markdown.match(/Native paragraph line 3/g)).toHaveLength(1);
  });

  it('skips OCR on a searchable scan (full-page image plus its text)', async () => {
    const text = Array.from({ length: 12 }, (_, i) => `Searchable text layer line ${i} with enough ordinary words`);
    await extractPdf(scanPdf([{ image: jpegImage(scanCanvas()), box: [0, 0, 595, 842], text }]));
    expect(getOcrCacheStats().misses).toBe(0);
  });

  it('keeps page order and reports progress with several pages at once', async () => {
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta'];
    const pdf = scanPdf(names.map((n) => ({ image: jpegImage(scanCanvas({ lines: [`${n} chapter begins here`] })) })));
    const onPage = vi.fn();
    const { pages } = await extractPdf(pdf, { onPage });
    expect(pages.map((p) => p.text.split(' ')[0])).toEqual(names);
    expect(onPage).toHaveBeenLastCalledWith(4, 4);
  });

  it('stops when cancelled', async () => {
    const pdf = scanPdf([{ image: jpegImage(scanCanvas()) }]);
    await expect(extractPdf(pdf, { signal: AbortSignal.abort() })).rejects.toThrow();
  });
});

describe('page cache', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ocr-'));
    vi.stubEnv('OCR_CACHE_DIR', dir);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('recognizes each page once across extraction, Markdown and a restart', async () => {
    const pdf = scanPdf([1, 2].map((n) => ({ image: jpegImage(scanCanvas({ lines: [`Cached lecture page number ${n}`] })) })));
    await extractDocument(pdf, 'pdf');
    expect(getOcrCacheStats().misses).toBe(2);
    await convertToMarkdown(pdf, 'pdf');
    expect(getOcrCacheStats().misses).toBe(2);

    clearOcrMemoryCache(); // as after a restart: only the disk copy is left
    const again = await extractDocument(pdf, 'pdf');
    expect(getOcrCacheStats()).toMatchObject({ misses: 0, hits: 2 });
    expect(again.text).toContain('Cached lecture page number');

    await purgeOcrCache(hashBytes(pdf));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('shares one run between simultaneous callers and retries failures', async () => {
    const recognize = vi.fn(async () => ({ status: 'FAILED', text: '' }));
    const call = () => cachedOcr({ scope: 'a'.repeat(64), key: 'p', recognize });
    await Promise.all([call(), call()]);
    expect(recognize).toHaveBeenCalledTimes(1);
    await call();
    expect(recognize).toHaveBeenCalledTimes(2);
  });

  it('recognizes again when a cache file is damaged', async () => {
    const recognize = vi.fn(async () => ({ status: 'COMPLETED', text: 'ok' }));
    const call = () => cachedOcr({ scope: 'b'.repeat(64), key: 'p', recognize });
    await call();
    const folder = path.join(dir, 'b'.repeat(64));
    fs.writeFileSync(path.join(folder, fs.readdirSync(folder)[0]), '{"text": "o');
    clearOcrMemoryCache();
    expect((await call()).text).toBe('ok');
    expect(recognize).toHaveBeenCalledTimes(2);
  });
});

describe('uploaded images and image-only Word files', () => {
  it.each([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp']])(
    'extracts text from .%s', async (ext, mime) => {
      const file = scanCanvas().toBuffer(mime);
      const r = await extractDocument(file, ext);
      expect(r).toMatchObject({ kind: 'image', pageCount: 1, needsOcr: false });
      expect(wordRecall(SCAN_TEXT, r.text)).toBeGreaterThan(0.95);
      const md = await convertToMarkdown(file, ext);
      expect(md.markdown).toContain('<!-- page:1 -->');
      expect(getOcrCacheStats().misses).toBe(1);
    }
  );

  it('rejects mislabeled images and flags images without text', async () => {
    expect(detectKind(Buffer.from('MZ not an image'), 'png')).toBe('mismatch');
    expect(detectKind(scanCanvas().toBuffer('image/png'), 'webp')).toBe('mismatch');
    expect((await extractDocument(png(scanCanvas({ lines: [] })), 'png')).needsOcr).toBe(true);
  });

  it('reads a Word file that contains only a pasted scan', async () => {
    const ns = 'http://schemas.openxmlformats.org';
    const docx = Buffer.from(zipSync({
      '[Content_Types].xml': strToU8(`<?xml version="1.0"?><Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
      '_rels/.rels': strToU8(`<?xml version="1.0"?><Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="r1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
      'word/_rels/document.xml.rels': strToU8(`<?xml version="1.0"?><Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="i1" Type="${ns}/officeDocument/2006/relationships/image" Target="media/a.png"/></Relationships>`),
      'word/document.xml': strToU8(`<?xml version="1.0"?><w:document xmlns:w="${ns}/wordprocessingml/2006/main" xmlns:a="${ns}/drawingml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships" xmlns:wp="${ns}/drawingml/2006/wordprocessingDrawing" xmlns:pic="${ns}/drawingml/2006/picture"><w:body><w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="i1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`),
      'word/media/a.png': new Uint8Array(png(scanCanvas())),
    }));
    const r = await extractDocument(docx, 'docx');
    expect(wordRecall(SCAN_TEXT, r.text)).toBeGreaterThan(0.95);
  });
});

it('opens no network connection', async () => {
  await terminateOcrPool();
  const connect = vi.spyOn(net.Socket.prototype, 'connect');
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  await extractDocument(scanPdf([{ image: ccittImage }]), 'pdf');
  expect(connect).not.toHaveBeenCalled();
  expect(fetchSpy.mock.calls.filter(([url]) => /^https?:/.test(String(url)))).toEqual([]);
  vi.restoreAllMocks();
});

it('mapLimit keeps order, respects the limit and surfaces errors', async () => {
  let running = 0;
  let peak = 0;
  const out = await mapLimit([3, 1, 2], 2, async (n) => {
    peak = Math.max(peak, ++running);
    await new Promise((r) => setTimeout(r, n * 5));
    running--;
    return n * 10;
  });
  expect(out).toEqual([30, 10, 20]);
  expect(peak).toBe(2);
  await expect(mapLimit([1], 2, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
});
//
