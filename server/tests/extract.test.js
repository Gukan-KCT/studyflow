import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { extractDocument, detectKind, SUPPORTED_EXTENSIONS } from '../src/services/extract/index.js';
import { extractPptx } from '../src/services/extract/pptx.js';
import { extractTxt } from '../src/services/extract/txt.js';

const PDF_MAGIC = Buffer.from('%PDF-1.4\n');
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

describe('detectKind (content sniffing)', () => {
  it('accepts a real PDF', () => {
    expect(detectKind(PDF_MAGIC, 'pdf')).toBe('pdf');
  });
  it('accepts zip-family files by extension', () => {
    expect(detectKind(ZIP_MAGIC, 'docx')).toBe('docx');
    expect(detectKind(ZIP_MAGIC, 'pptx')).toBe('pptx');
  });
  it('rejects a text file renamed to .pdf', () => {
    expect(detectKind(Buffer.from('hello world'), 'pdf')).toBe('mismatch');
  });
  it('rejects a PDF renamed to .txt', () => {
    expect(detectKind(PDF_MAGIC, 'txt')).toBe('mismatch');
  });
  it('marks unknown extensions unsupported', () => {
    expect(detectKind(Buffer.from('MZ...'), 'exe')).toBe('unsupported');
  });
});

describe('extractPptx', () => {
  it('extracts slides in numeric order with slide numbers', () => {
    const zip = zipSync({
      'ppt/slides/slide10.xml': strToU8('<a:t>tenth</a:t>'),
      'ppt/slides/slide2.xml': strToU8('<a:t>second &amp; last</a:t>'),
      'ppt/slides/slide1.xml': strToU8('<a:t>first</a:t>'),
      'ppt/media/image1.png': Buffer.alloc(10),
    });
    const { pages, pageCount } = extractPptx(Buffer.from(zip));
    expect(pageCount).toBe(3);
    expect(pages.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(pages[0].text).toBe('first');
    expect(pages[1].text).toBe('second & last');
    expect(pages[2].text).toBe('tenth');
  });

  it('throws a useful error when the deck has no slides', () => {
    const zip = zipSync({ 'docProps/app.xml': strToU8('<x/>') });
    expect(() => extractPptx(Buffer.from(zip))).toThrow(/No slides found/);
  });
});

describe('extractTxt', () => {
  it('strips BOM and normalizes line endings', () => {
    const { text } = extractTxt(Buffer.from('\uFEFFline1\r\nline2\r\n\r\n\r\nline3'));
    expect(text).toBe('line1\nline2\n\nline3');
  });
});

describe('extractDocument (dispatch + guards)', () => {
  it('rejects mismatched content with a useful error', async () => {
    await expect(extractDocument(Buffer.from('not a pdf'), 'pdf')).rejects.toThrow(/does not match/);
  });

  it('rejects empty text documents', async () => {
    await expect(extractDocument(Buffer.from('   \n  '), 'txt')).rejects.toThrow(/No text content/);
  });

  it('flags zero-text PDFs as needing OCR instead of failing', async () => {
    // minimal PDF with an empty content stream (image-only scan simulation)
    const objs = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n',
      '4 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n',
    ];
    let body = '%PDF-1.4\n';
    const offs = [];
    for (const o of objs) { offs.push(body.length); body += o; }
    const xs = body.length;
    let x = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (const o of offs) x += `${String(o).padStart(10, '0')} 00000 n \n`;
    body += x + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xs}\n%%EOF\n`;

    const result = await extractDocument(Buffer.from(body, 'latin1'), 'pdf');
    expect(result.needsOcr).toBe(true);
    expect(result.charCount).toBe(0);
  });

  it('exports the supported extension list', () => {
    expect(SUPPORTED_EXTENSIONS).toContain('pdf');
    expect(SUPPORTED_EXTENSIONS).toContain('docx');
    expect(SUPPORTED_EXTENSIONS).toContain('pptx');
    expect(SUPPORTED_EXTENSIONS).toContain('txt');
  });
});
//
