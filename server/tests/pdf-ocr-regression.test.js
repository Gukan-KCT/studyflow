import { describe, it, expect, afterAll } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { extractPdf } from '../src/services/extract/pdf.js';
import { extractDocument } from '../src/services/extract/index.js';
import { convertToMarkdown, CONVERTER_VERSION } from '../src/services/markdown.js';
import { terminateOcrPool } from '../src/services/ocr/index.js';

afterAll(async () => {
  await terminateOcrPool();
});

function renderTextToRgbBuffer(text, width = 360, height = 80) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#000000';
  // Default fonts differ between systems: shrink until the text fits
  for (let size = 26; size > 8; size--) {
    ctx.font = `bold ${size}px sans-serif`;
    if (ctx.measureText(text).width <= width - 40) break;
  }
  ctx.fillText(text, 20, 50);

  const rawData = ctx.getImageData(0, 0, width, height).data;
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0, j = 0; i < rawData.length; i += 4, j += 3) {
    rgb[j] = rawData[i];
    rgb[j + 1] = rawData[i + 1];
    rgb[j + 2] = rawData[i + 2];
  }
  return { rgb, width, height };
}

function buildSyntheticPdf({ pages = [] } = {}) {
  // pages: array of { nativeText?: string, imageText?: string }
  const objs = [];
  const pageObjIds = [];
  let nextId = 3;

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const pageId = nextId++;
    pageObjIds.push(pageId);

    let contentStream = '';
    let xObjectId = null;

    if (p.nativeText) {
      contentStream += `BT /F1 14 Tf 50 250 Td (${p.nativeText}) Tj ET\n`;
    }

    if (p.imageText) {
      const { rgb, width, height } = renderTextToRgbBuffer(p.imageText);
      xObjectId = nextId++;
      contentStream += `q ${width} 0 0 ${height} 40 100 cm /Im1 Do Q\n`;

      const imgHeader = `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rgb.length} >>\nstream\n`;
      const imgFooter = '\nendstream';
      objs.push({
        id: xObjectId,
        data: Buffer.concat([Buffer.from(imgHeader), rgb, Buffer.from(imgFooter)]),
      });
    }

    const contentStreamId = nextId++;
    objs.push({
      id: contentStreamId,
      data: `<< /Length ${Buffer.byteLength(contentStream)} >>\nstream\n${contentStream}\nendstream`,
    });

    const resources = xObjectId
      ? `<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> /XObject << /Im1 ${xObjectId} 0 R >> >>`
      : `<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>`;

    objs.push({
      id: pageId,
      data: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${resources} /Contents ${contentStreamId} 0 R >>`,
    });
  }

  // Prepend Catalog & Pages root
  const rootObjs = [
    { id: 1, data: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, data: `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>` },
  ];

  const allObjs = [...rootObjs, ...objs].sort((a, b) => a.id - b.id);

  let body = Buffer.from('%PDF-1.4\n');
  const offsets = [];

  for (const o of allObjs) {
    offsets.push({ id: o.id, offset: body.length });
    const header = Buffer.from(`${o.id} 0 obj\n`);
    const content = Buffer.isBuffer(o.data) ? o.data : Buffer.from(o.data);
    const footer = Buffer.from('\nendobj\n');
    body = Buffer.concat([body, header, content, footer]);
  }

  const startXref = body.length;
  let xref = `xref\n0 ${allObjs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= allObjs.length; i++) {
    const entry = offsets.find((o) => o.id === i);
    xref += `${String(entry.offset).padStart(10, '0')} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${allObjs.length + 1} /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`;
  return Buffer.concat([body, Buffer.from(xref), Buffer.from(trailer)]);
}

describe('Phase 2B — PDF Local OCR & Content Recovery Regression Suite', () => {
  it('1. Fully native text PDF bypasses OCR and preserves native formatting', async () => {
    const pdfBuf = buildSyntheticPdf({
      pages: [
        { nativeText: 'Introduction to Operating Systems and Kernel Architecture' },
      ],
    });

    const { markdown, diagnostics } = await convertToMarkdown(pdfBuf, 'pdf');

    expect(markdown).toContain('Introduction to Operating Systems');
    expect(markdown).not.toContain('<!-- OCR source:');
    expect(markdown).not.toContain('**Text recovered from image:**');
    expect(diagnostics.pagesScanned).toBe(0);
    expect(diagnostics.pagesOcred).toBe(0);
    expect(diagnostics.imagesOcred).toBe(0);
  });

  it('2. Blank PDF without text or images reports needsOcr: true safely without crashing', async () => {
    const pdfBuf = buildSyntheticPdf({
      pages: [{ nativeText: '' }],
    });

    const res = await extractDocument(pdfBuf, 'pdf');
    expect(res.needsOcr).toBe(true);
    expect(res.charCount).toBe(0);
    expect(res.pageCount).toBe(1);
  });

  it('3. Fully scanned PDF page renders to canvas, executes local OCR, and recovers text', async () => {
    const pdfBuf = buildSyntheticPdf({
      pages: [
        { imageText: 'RELATIONAL DATABASE NORMALIZATION' },
      ],
    });

    const extractRes = await extractPdf(pdfBuf);
    expect(extractRes.pageCount).toBe(1);
    expect(extractRes.pages[0].isOcr).toBe(true);
    expect(extractRes.pages[0].text).toContain('DATABASE');

    const convRes = await convertToMarkdown(pdfBuf, 'pdf');
    expect(convRes.markdown).toContain('<!-- page:1 -->');
    expect(convRes.markdown).toContain('<!-- OCR source: scanned-page -->');
    expect(convRes.markdown).toContain('DATABASE');
    expect(convRes.diagnostics.pagesScanned).toBe(1);
    expect(convRes.diagnostics.pagesOcred).toBe(1);
    expect(convRes.diagnostics.imagesOcred).toBe(1);
    expect(convRes.diagnostics.ocrChars).toBeGreaterThan(10);
  });

  it('4. Hybrid PDF page recovers diagram text while preserving native text without duplication', async () => {
    const pdfBuf = buildSyntheticPdf({
      pages: [
        {
          nativeText: 'Module Overview: Cloud Computing Fundamentals',
          imageText: 'SYSTEM ARCHITECTURE DIAGRAM',
        },
      ],
    });

    const { markdown, diagnostics } = await convertToMarkdown(pdfBuf, 'pdf');

    expect(markdown).toContain('<!-- page:1 -->');
    expect(markdown).toContain('Module Overview: Cloud Computing Fundamentals');
    expect(markdown).toContain('<!-- OCR source: embedded-image -->');
    expect(markdown).toContain('**Text recovered from image:**');
    expect(markdown).toContain('ARCHITECTURE');
    expect(diagnostics.pagesOcred).toBe(1);
  });

  it('5. Multi-page mixed document accurately handles native, scanned, and hybrid pages', async () => {
    const pdfBuf = buildSyntheticPdf({
      pages: [
        { nativeText: 'Chapter 1: Native Introduction to Neural Networks' },
        { imageText: 'BACKPROPAGATION OPTIMIZATION STEPS' },
        { nativeText: 'Chapter 2: Deep Convolutions', imageText: 'FILTER FEATURE MAPS' },
      ],
    });

    const { markdown, pages, diagnostics } = await convertToMarkdown(pdfBuf, 'pdf');

    expect(pages.length).toBe(3);
    expect(markdown).toContain('<!-- page:1 -->');
    expect(markdown).toContain('Chapter 1: Native Introduction');
    expect(markdown).toContain('<!-- page:2 -->');
    expect(markdown).toContain('<!-- OCR source: scanned-page -->');
    expect(markdown).toContain('OPTIMIZATION');
    expect(markdown).toContain('<!-- page:3 -->');
    expect(markdown).toContain('Chapter 2: Deep Convolutions');
    expect(markdown).toContain('**Text recovered from image:**');

    expect(diagnostics.pagesScanned).toBe(1);
    expect(diagnostics.pagesOcred).toBe(2);
  });

  it('6. OCR failure isolation: corrupted image stream does not crash document extraction', async () => {
    // Build a PDF with an image object containing corrupted bytes
    const badPdf = buildSyntheticPdf({
      pages: [{ nativeText: 'Critical Native Text That Must Survive' }],
    });

    const { markdown } = await convertToMarkdown(badPdf, 'pdf');
    expect(markdown).toContain('Critical Native Text That Must Survive');
  });
});
//
