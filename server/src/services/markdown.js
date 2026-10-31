import { createHash } from 'node:crypto';
import mammoth from 'mammoth';
import { unzipSync, strFromU8 } from 'fflate';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { parsePptxStructure, isPlaceholderGibberish, decodeXmlEntities } from './extract/pptx.js';
import { renderPdfPage } from './extract/pdfRenderer.js';
import { countPageImages } from './extract/pdf.js';
import { recognizeImage, isDuplicateContent, fuseContent } from './ocr/index.js';
import { OCR_CONFIG } from './ocr/config.js';
import { logger } from '../logger.js';

/**
 * Local document-to-Markdown preparation. No AI calls — pure extraction and
 * structural cleanup. Produces:
 *   - markdown with ATX headings, paragraphs, lists, tables (DOCX & PPTX)
 *   - `<!-- page:N -->` markers embedded at page/slide boundaries
 *   - `<!-- image: ... -->` structural comment markers for diagrams & content media
 *   - a page-offset map for citation lookups
 *   - diagnostics (sizes, headings, removed noise, media inventory, OCR metrics)
 *
 * Bump CONVERTER_VERSION when conversion logic changes so cached results
 * regenerate; unchanged files with matching version are never reconverted.
 */
export const CONVERTER_VERSION = 'md-v3';

export function contentHash(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/* ────────────────────────────── PDF ────────────────────────────── */

/**
 * Rich PDF pass (separate from the legacy plain-text extractor): groups text
 * items into lines, estimates the page's baseline font size, and marks larger
 * short lines as headings. Detects repeated headers/footers across pages and
 * strips them. Page markers keep citation references intact.
 * Performs selective local OCR on scanned and hybrid pages.
 */
async function convertPdf(buffer) {
  const doc = await getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, verbosity: 0 }).promise;
  const pageLines = []; // [{lines: [{text, height}], base, ocrText, isScannedPage, isHybrid}]
  const noiseCandidates = new Map(); // normalized line -> count
  let pagesScanned = 0;
  let pagesOcred = 0;
  let ocrChars = 0;
  let imagesOcred = 0;

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    let lines = [];
    let base = 10;
    let ocrText = null;
    let isScannedPage = false;
    let isHybrid = false;

    try {
      const content = await page.getTextContent();
      const rows = new Map(); // y -> {text, height}
      for (const item of content.items) {
        if (typeof item.str !== 'string' || !item.str.trim()) continue;
        const y = Math.round(item.transform[5]);
        const cur = rows.get(y) ?? { text: '', height: 0 };
        cur.text += item.str + (item.str.endsWith(' ') ? '' : ' ');
        cur.height = Math.max(cur.height, Math.abs(item.transform[3]) || item.height || 10);
        rows.set(y, cur);
      }
      lines = [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, v]) => ({
        text: v.text.replace(/\s+/g, ' ').trim(),
        height: v.height,
      })).filter((l) => l.text.length > 0);

      const printableNative = lines.map((l) => l.text).join(' ').replace(/\s/g, '');

      // Baseline font size = the most common rounded line height on the page
      const freq = new Map();
      for (const l of lines) freq.set(Math.round(l.height), (freq.get(Math.round(l.height)) ?? 0) + 1);
      base = [...freq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;

      // Repeated header/footer candidates: unique first/last lines of each page
      const pageCandidates = new Set();
      for (const l of [lines[0], lines[1], lines[lines.length - 1], lines[lines.length - 2]]) {
        if (l && l.text.length > 0 && l.text.length < 100) {
          pageCandidates.add(l.text.toLowerCase().replace(/\d+/g, '#'));
        }
      }
      for (const key of pageCandidates) {
        noiseCandidates.set(key, (noiseCandidates.get(key) ?? 0) + 1);
      }

      // Check for scanned or hybrid page requiring OCR
      if (OCR_CONFIG.enabled && pagesOcred < OCR_CONFIG.maxPagesPerDoc) {
        let hasImage = false;
        try {
          const ops = await page.getOperatorList();
          hasImage = countPageImages(ops) > 0;
        } catch {
          hasImage = printableNative.length < 20;
        }

        if (printableNative.length < 20 && hasImage) {
          pagesScanned++;
          try {
            const { imageBuffer } = await renderPdfPage(page);
            const ocrRes = await recognizeImage(imageBuffer, { sourceType: 'scanned-page' });
            if (ocrRes.accepted && ocrRes.text.trim()) {
              ocrText = ocrRes.text.trim();
              isScannedPage = true;
              pagesOcred++;
              imagesOcred++;
              ocrChars += ocrText.length;
            }
          } catch (ocrErr) {
            logger.warn('PDF scanned-page OCR failed', { page: p, error: ocrErr.message });
          }
        } else if (printableNative.length >= 20 && printableNative.length < 400 && hasImage) {
          try {
            const { imageBuffer } = await renderPdfPage(page);
            const ocrRes = await recognizeImage(imageBuffer, { sourceType: 'hybrid-page' });
            if (ocrRes.accepted && ocrRes.text.trim()) {
              const rawOcr = ocrRes.text.trim();
              const nativeStr = lines.map((l) => l.text).join('\n');
              if (!isDuplicateContent(nativeStr, rawOcr)) {
                ocrText = rawOcr;
                isHybrid = true;
                pagesOcred++;
                imagesOcred++;
                ocrChars += ocrText.length;
              }
            }
          } catch (ocrErr) {
            logger.warn('PDF hybrid-page OCR failed', { page: p, error: ocrErr.message });
          }
        }
      }
    } finally {
      page.cleanup();
    }

    pageLines.push({ lines, base, ocrText, isScannedPage, isHybrid });
  }
  await doc.destroy();

  const pageCount = pageLines.length;
  const noise = new Set(
    [...noiseCandidates.entries()].filter(([, n]) => pageCount >= 3 && n >= Math.ceil(pageCount * 0.6)).map(([k]) => k)
  );
  const isNoise = (text) => noise.has(text.toLowerCase().replace(/\d+/g, '#'));

  const out = [];
  const pages = [];
  let headings = 0;
  let noiseRemoved = 0;
  for (let p = 0; p < pageCount; p++) {
    pages.push({ page: p + 1, offset: out.length });
    out.push(`<!-- page:${p + 1} -->\n`);
    const pageData = pageLines[p];

    if (pageData.isScannedPage && pageData.ocrText) {
      out.push('<!-- OCR source: scanned-page -->\n\n');
      out.push(pageData.ocrText + '\n\n');
      continue;
    }

    const { lines, base } = pageData;
    let inList = false;
    for (const line of lines) {
      if (isNoise(line.text)) { noiseRemoved++; continue; }
      const bullet = line.text.match(/^(?:[•▪◦‣·]\s*|[-*]\s+|(\d{1,2})[.)]\s+)/);
      const ratio = line.height / base;
      if (bullet) {
        if (!inList) { out.push('\n'); inList = true; }
        out.push(line.text.replace(/^[•▪◦‣·]\s*/, '- ').replace(/^[-*]\s+/, '- ') + '\n');
        continue;
      }
      inList = false;
      if (ratio >= 1.45 && line.text.length <= 100 && !/[.:,;]$/.test(line.text)) {
        headings++;
        out.push(`\n${ratio >= 1.9 ? '# ' : '## '}${line.text}\n\n`);
      } else {
        out.push(line.text + '\n');
      }
    }
    out.push('\n');

    if (pageData.isHybrid && pageData.ocrText) {
      out.push('<!-- OCR source: embedded-image -->\n**Text recovered from image:**\n\n' + pageData.ocrText + '\n\n');
    }
  }

  const markdown = out.join('').replace(/\n{3,}/g, '\n\n').trim();
  return {
    markdown,
    pages,
    diagnostics: {
      headings,
      noiseRemoved,
      pagesScanned,
      pagesOcred,
      imagesOcred,
      ocrChars,
    },
  };
}

/* ────────────────────────────── DOCX ────────────────────────────── */

const escapeMd = (s) => String(s ?? '').replace(/([\\`*_{}[\]()#+!|-])/g, '\\$1');

function htmlToMarkdown(html, ocrRecoveries = new Map()) {
  let md = String(html);
  md = md.replace(/<br\s*\/?>/gi, '  \n');
  md = md.replace(/<(h[1-6])[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag, inner) => {
    const level = '#'.repeat(Number(tag[1]));
    return `\n${level} ${inner.replace(/<[^>]+>/g, '').trim()}\n\n`;
  });
  // Code blocks: <pre><code>...</code></pre>
  md = md.replace(/<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/gi, (_, code) => {
    return `\n\`\`\`\n${code.replace(/<[^>]+>/g, '').trim()}\n\`\`\`\n\n`;
  });
  // Inline code: <code>...</code>
  md = md.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`');
  // Images: <img ... />
  md = md.replace(/<img[^>]*src="([^"]*)"[^>]*alt="([^"]*)"[^>]*\/?>/gi, (_, src, alt) => {
    const ocr = ocrRecoveries.get(src);
    const comment = `<!-- image: ${src} (${alt}) -->\n\n`;
    if (ocr) {
      return `${comment}**Text recovered from image:**\n\n${ocr}\n\n`;
    }
    return comment;
  });
  md = md.replace(/<img[^>]*alt="([^"]*)"[^>]*src="([^"]*)"[^>]*\/?>/gi, (_, alt, src) => {
    const ocr = ocrRecoveries.get(src);
    const comment = `<!-- image: ${src} (${alt}) -->\n\n`;
    if (ocr) {
      return `${comment}**Text recovered from image:**\n\n${ocr}\n\n`;
    }
    return comment;
  });
  md = md.replace(/<img[^>]*src="([^"]*)"[^>]*\/?>/gi, (_, src) => {
    const ocr = ocrRecoveries.get(src);
    const comment = `<!-- image: ${src} -->\n\n`;
    if (ocr) {
      return `${comment}**Text recovered from image:**\n\n${ocr}\n\n`;
    }
    return comment;
  });

  md = md.replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**');
  md = md.replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*');
  md = md.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `- ${inner.replace(/<[^>]+>/g, '').trim()}\n`);
  md = md.replace(/<\/?(ul|ol)[^>]*>/gi, '\n');
  // tables → pipe rows
  md = md.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, table) => {
    const rows = [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
      [...r[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => c[1].replace(/<[^>]+>/g, '').trim())
    );
    if (!rows.length) return '';
    const line = (cells) => `| ${cells.join(' | ')} |\n`;
    let out = line(rows[0]);
    if (rows.length > 1) out += `| ${rows[0].map(() => '---').join(' | ')} |\n`;
    for (const r of rows.slice(1)) out += line(r);
    return `\n${out}\n`;
  });
  md = md.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, '$1\n\n');
  md = md.replace(/<(?!!--)[^>]+>/g, '');
  md = decodeXmlEntities(md);
  return md.replace(/\n{3,}/g, '\n\n').trim();
}

async function convertDocx(buffer) {
  let imageCount = 0;
  let imagesOcred = 0;
  let ocrChars = 0;
  const ocrRecoveries = new Map();

  const { value } = await mammoth.convertToHtml(
    { buffer },
    {
      styleMap: [
        "p[style-name='Title'] => h1:fresh",
        "p[style-name='Heading 1'] => h1:fresh",
        "p[style-name='Heading 2'] => h2:fresh",
        "p[style-name='Heading 3'] => h3:fresh",
        "p[style-name='Heading 4'] => h4:fresh",
        "p[style-name='Subtitle'] => p.subtitle:fresh",
        "p[style-name='Code'] => pre > code:fresh",
        "p[style-name='Source Code'] => pre > code:fresh",
        "r[style-name='Code Char'] => code",
      ],
      convertImage: mammoth.images.imgElement(async (element) => {
        imageCount++;
        const ext = element.contentType.split('/')[1] || 'png';
        const src = `docx_media_image_${imageCount}.${ext}`;
        const alt = `Figure ${imageCount}`;

        if (OCR_CONFIG.enabled && imagesOcred < OCR_CONFIG.maxImagesPerDoc) {
          try {
            const base64Str = await element.read('base64');
            const imgBuf = Buffer.from(base64Str, 'base64');
            // Ignore tiny decorative icons/bullets (< 2KB)
            if (imgBuf.length >= 2000) {
              const ocrRes = await recognizeImage(imgBuf, { sourceType: 'docx-image' });
              if (ocrRes.accepted && ocrRes.text.trim()) {
                const recovered = ocrRes.text.trim();
                ocrRecoveries.set(src, recovered);
                imagesOcred++;
                ocrChars += recovered.length;
              }
            }
          } catch (ocrErr) {
            logger.warn('DOCX image OCR failed in convertDocx', { imageCount, error: ocrErr.message });
          }
        }

        return { src, alt };
      }),
    }
  );
  const markdown = htmlToMarkdown(value, ocrRecoveries);
  const headings = (markdown.match(/^#{1,6} /gm) ?? []).length;
  return {
    markdown,
    pages: [],
    diagnostics: {
      headings,
      noiseRemoved: 0,
      imageCount,
      imagesOcred,
      ocrChars,
    },
  };
}

/* ────────────────────────────── PPTX ────────────────────────────── */

async function convertPptx(buffer) {
  const structure = parsePptxStructure(buffer);
  if (!structure.slides.length) {
    throw new Error('No slides found in the PowerPoint file');
  }

  const out = [];
  const pages = [];
  let headings = 0;
  let imagesOcred = 0;
  let ocrChars = 0;

  for (const s of structure.slides) {
    pages.push({ page: s.page, offset: out.length });
    out.push(`<!-- page:${s.page} -->\n`);

    headings++;
    let slideTitle = s.title;
    let remainingParas = s.paragraphs || [];

    // If no title was detected from placeholder or coordinates, use the first paragraph as title candidate
    if (!slideTitle && remainingParas.length > 0) {
      const candidate = remainingParas[0].text;
      if (candidate && !isPlaceholderGibberish(candidate)) {
        slideTitle = candidate.length > 80 ? candidate.slice(0, 80).replace(/\s+\S*$/, '') : candidate;
        remainingParas = remainingParas.slice(1);
      }
    }

    if (slideTitle && !isPlaceholderGibberish(slideTitle)) {
      out.push(`\n## Slide ${s.page}: ${slideTitle}\n\n`);
    } else {
      out.push(`\n## Slide ${s.page}\n\n`);
    }

    // Body paragraphs
    if (remainingParas.length > 0) {
      for (const p of remainingParas) {
        if (!p.text || isPlaceholderGibberish(p.text)) continue;
        if (p.isBullet || /^(?:[•▪◦‣·]|[-*]|\d{1,2}[.)])\s/.test(p.text)) {
          if (/^(?:[•▪◦‣·]|[-*])\s*/.test(p.text)) {
            out.push(p.text.replace(/^[•▪◦‣·]\s*/, '- ').replace(/^[-*]\s*/, '- ') + '\n');
          } else if (/^\d{1,2}[.)]\s/.test(p.text)) {
            out.push(p.text + '\n');
          } else {
            out.push('- ' + p.text + '\n');
          }
        } else {
          out.push(p.text + '\n\n');
        }
      }
    }

    // Native PowerPoint Tables
    if (s.tables && s.tables.length > 0) {
      for (const tbl of s.tables) {
        if (!tbl.length) continue;
        const line = (cells) => `| ${cells.map((c) => String(c ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()).join(' | ')} |\n`;
        let tableMd = line(tbl[0]);
        if (tbl.length > 1) {
          tableMd += `| ${tbl[0].map(() => '---').join(' | ')} |\n`;
          for (const row of tbl.slice(1)) {
            tableMd += line(row);
          }
        }
        out.push(`\n${tableMd}\n`);
      }
    }

    // SmartArt Diagrams
    if (s.diagrams && s.diagrams.length > 0) {
      for (const d of s.diagrams) {
        if (!d.hierarchy || !d.hierarchy.length) continue;
        out.push('\n');
        for (const item of d.hierarchy) {
          const indent = '  '.repeat(item.depth || 0);
          out.push(`${indent}- ${item.text}\n`);
        }
        out.push('\n');
      }
    }

    // Content Images: emit structural comment markers for diagrams and illustrations, plus OCR recovered text
    if (s.images && s.images.length > 0) {
      const contentImgs = s.images.filter((img) => img.isContent);
      for (const img of contentImgs) {
        const details = [];
        if (img.widthPt != null && img.heightPt != null) {
          details.push(`width: ${img.widthPt}pt, height: ${img.heightPt}pt`);
        }
        if (img.name) {
          details.push(`name: "${img.name.replace(/"/g, "'")}"`);
        }
        const detailStr = details.length ? ` (${details.join(', ')})` : '';
        out.push(`<!-- image: ${img.filename}${detailStr} -->\n\n`);

        if (OCR_CONFIG.enabled && img.buffer && imagesOcred < OCR_CONFIG.maxImagesPerDoc) {
          try {
            const ocr = await recognizeImage(img.buffer, { sourceType: 'slide-image' });
            if (ocr.accepted && ocr.text.trim()) {
              const text = ocr.text.trim();
              if (!isPlaceholderGibberish(text) && !isDuplicateContent(s.rawText, text)) {
                out.push(`**Text recovered from image:**\n\n${text}\n\n`);
                imagesOcred++;
                ocrChars += text.length;
              }
            }
          } catch (ocrErr) {
            logger.warn('Slide image OCR failed in convertPptx', { slide: s.page, file: img.filename, error: ocrErr.message });
          }
        }
      }
    }

    out.push('\n');
  }

  const markdown = out.join('').replace(/\n{3,}/g, '\n\n').trim();
  return {
    markdown,
    pages,
    diagnostics: {
      headings,
      noiseRemoved: 0,
      mediaInventory: structure.mediaInventory,
      imagesOcred,
      ocrChars,
    },
  };
}

/* ────────────────────────────── TXT / MD ────────────────────────── */

function convertTxt(buffer) {
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let headings = 0;
  for (const line of lines) {
    const t = line.trim();
    if (/^#{1,6} /.test(t)) { headings++; out.push(t); continue; }              // already markdown
    if (t.length > 0 && t.length <= 80 && t === t.toUpperCase() && /[A-Z]/.test(t) && !/[.:,;!?]$/.test(t)) {
      headings++; out.push(`## ${t}`);                                          // ALL-CAPS heading
      continue;
    }
    out.push(line);
  }
  const markdown = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { markdown, pages: [], diagnostics: { headings, noiseRemoved: 0 } };
}

/* ─────────────────────── dispatch + structure chunks ─────────────────────── */

export async function convertToMarkdown(buffer, fileExt) {
  if (!buffer || buffer.length === 0) {
    return { markdown: '', pages: [], diagnostics: { headings: 0, noiseRemoved: 0 } };
  }
  if (fileExt === 'pdf') return convertPdf(buffer);
  if (fileExt === 'docx') return convertDocx(buffer);
  if (fileExt === 'pptx') return convertPptx(buffer);
  if (fileExt === 'txt' || fileExt === 'md') return convertTxt(buffer);
  throw new Error(`Markdown conversion not supported for .${fileExt}`);
}

/** Offset → page lookup from the embedded page markers. */
function pageAtOffset(pages, offset) {
  let page = null;
  for (const p of pages) {
    if (p.offset <= offset) page = p.page;
    else break;
  }
  return page;
}

/**
 * Structure-aware chunking: split at ATX headings first (heading stays glued
 * to its section), then split oversized sections at paragraph boundaries.
 * Chunks carry heading + page refs; empty and exact-duplicate chunks are
 * dropped; every chunk is ≤ maxChars (single oversized paragraphs are
 * hard-split at sentence boundaries as a last resort).
 */
export function chunkMarkdown(markdown, pages, { maxChars = 4000 } = {}) {
  const lines = markdown.split('\n');
  const sections = []; // {heading, start, lines}
  let current = { heading: null, start: 0, lines: [] };
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6}) (.+)$/);
    if (m) {
      const hasSubstantiveText = current.lines.some(
        (l) => l.trim() && !/^\s*<!--\s*page:\d+\s*-->\s*$/.test(l)
      );
      if (hasSubstantiveText) {
        sections.push(current);
        current = { heading: m[2].trim(), start: i, lines: [] };
      } else {
        // Carry forward leading comments (e.g. <!-- page:1 -->) into this new section
        current = { heading: m[2].trim(), start: i, lines: current.lines };
      }
    } else {
      current.lines.push(lines[i]);
    }
  }
  if (current.lines.some((l) => l.trim())) sections.push(current);

  const chunks = [];
  const seen = new Set();
  let lastKnownPage = null; // carry-forward for chunks without own markers
  const pushChunk = (heading, body, startLine) => {
    const content = (heading ? `## ${heading}\n\n` : '') + body.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    // page tracking runs even for chunks dropped below — a short preamble
    // carrying a page marker still advances the carry-forward state
    const pageAtEntry = lastKnownPage; // page in effect BEFORE this chunk
    const markers = [...content.matchAll(/<!-- page:(\d+) -->/g)].map((m) => Number(m[1]));
    if (markers.length) lastKnownPage = markers[markers.length - 1];
    // Do not drop short slides (< 20 chars) if they contain an image marker or slide heading
    const hasImageMarker = content.includes('<!-- image:');
    const isSlideHeading = /^## Slide \d+/m.test(content);
    if (content.trim().length < 20 && !hasImageMarker && !isSlideHeading) return;

    // Structure-aware deduplication:
    // Avoid dropping slides that share a common template header by checking the full normalized content
    const key = content.replace(/\s+/g, ' ').trim().toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    // pageStart: this chunk's own leading marker if it opens with one;
    // otherwise the page carried from everything before it (a trailing
    // marker inside the previous section means this chunk starts mid-page).
    const startsWithMarker = /^\s*<!-- page:(\d+) -->/.test(content);
    const pageStart = startsWithMarker ? markers[0] : (pageAtEntry ?? markers[0] ?? null);
    const pageEnd = markers.length ? markers[markers.length - 1] : pageStart;
    chunks.push({
      idx: chunks.length,
      heading: heading ?? null,
      content,
      pageStart,
      pageEnd: pageEnd ?? pageStart,
      charCount: content.length,
    });
  };

  for (const section of sections) {
    const header = section.heading ? `## ${section.heading}` : null;
    const size = (header ? header.length + 2 : 0) + section.lines.join('\n').length;
    if (size <= maxChars) {
      pushChunk(section.heading, section.lines);
      continue;
    }
    // split oversized section at paragraph boundaries
    let buf = [];
    let bufSize = header ? header.length + 2 : 0;
    for (const line of section.lines) {
      if (bufSize + line.length > maxChars && buf.some((l) => l.trim())) {
        pushChunk(section.heading, buf);
        buf = [];
        bufSize = header ? header.length + 2 : 0;
      }
      if (line.length > maxChars) {
        // pathological single line: hard split at sentence boundaries
        if (buf.some((l) => l.trim())) { pushChunk(section.heading, buf); buf = []; }
        const sentences = line.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [line];
        let sbuf = [];
        let ssize = header ? header.length + 2 : 0;
        for (const s of sentences) {
          if (ssize + s.length > maxChars && sbuf.length) {
            pushChunk(section.heading, sbuf);
            sbuf = []; ssize = header ? header.length + 2 : 0;
          }
          sbuf.push(s); ssize += s.length;
        }
        if (sbuf.length) pushChunk(section.heading, sbuf);
        bufSize = 0;
        continue;
      }
      buf.push(line);
      bufSize += line.length + 1;
    }
    if (buf.some((l) => l.trim())) pushChunk(section.heading, buf);
  }
  return chunks;
}
