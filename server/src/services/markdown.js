import { createHash } from 'node:crypto';
import mammoth from 'mammoth';
import { unzipSync, strFromU8 } from 'fflate';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * Local document-to-Markdown preparation. No AI calls — pure extraction and
 * structural cleanup. Produces:
 *   - markdown with ATX headings, paragraphs, lists, tables (DOCX)
 *   - `<!-- page:N -->` markers embedded at page/slide boundaries
 *   - a page-offset map for citation lookups
 *   - diagnostics (sizes, headings, removed noise)
 *
 * Bump CONVERTER_VERSION when conversion logic changes so cached results
 * regenerate; unchanged files with matching version are never reconverted.
 */
export const CONVERTER_VERSION = 'md-v1';

export function contentHash(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/* ────────────────────────────── PDF ────────────────────────────── */

/**
 * Rich PDF pass (separate from the legacy plain-text extractor): groups text
 * items into lines, estimates the page's baseline font size, and marks larger
 * short lines as headings. Detects repeated headers/footers across pages and
 * strips them. Page markers keep citation references intact.
 */
async function convertPdf(buffer) {
  const doc = await getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, verbosity: 0 }).promise;
  const pageLines = []; // [{lines: [{text, height}], base}]
  const noiseCandidates = new Map(); // normalized line -> count

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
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
    page.cleanup();
    const lines = [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, v]) => ({
      text: v.text.replace(/\s+/g, ' ').trim(),
      height: v.height,
    })).filter((l) => l.text.length > 0);

    // baseline font size = the most common rounded line height on the page
    const freq = new Map();
    for (const l of lines) freq.set(Math.round(l.height), (freq.get(Math.round(l.height)) ?? 0) + 1);
    const base = [...freq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
    pageLines.push({ lines, base });

    // repeated header/footer candidates: first/last lines of each page
    for (const l of [lines[0], lines[1], lines[lines.length - 1], lines[lines.length - 2]]) {
      if (l && l.text.length > 0 && l.text.length < 100) {
        const key = l.text.toLowerCase().replace(/\d+/g, '#');
        noiseCandidates.set(key, (noiseCandidates.get(key) ?? 0) + 1);
      }
    }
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
    const { lines, base } = pageLines[p];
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
  }

  const markdown = out.join('').replace(/\n{3,}/g, '\n\n').trim();
  return { markdown, pages, diagnostics: { headings, noiseRemoved } };
}

/* ────────────────────────────── DOCX ────────────────────────────── */

const escapeMd = (s) => String(s ?? '').replace(/([\\`*_{}[\]()#+!|-])/g, '\\$1');

function htmlToMarkdown(html) {
  let md = String(html);
  md = md.replace(/<br\s*\/?>/gi, '  \n');
  md = md.replace(/<(h[1-6])[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag, inner) => {
    const level = '#'.repeat(Number(tag[1]));
    return `\n${level} ${inner.replace(/<[^>]+>/g, '').trim()}\n\n`;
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
  md = md.replace(/<[^>]+>/g, '');
  return md.replace(/\n{3,}/g, '\n\n').trim();
}

async function convertDocx(buffer) {
  const { value } = await mammoth.convertToHtml(
    { buffer },
    { styleMap: ['p[style-name=\'Title\'] => h1:fresh', 'p[style-name=\'Heading 1\'] => h1:fresh', 'p[style-name=\'Heading 2\'] => h2:fresh', 'p[style-name=\'Heading 3\'] => h3:fresh', 'p[style-name=\'Heading 4\'] => h4:fresh'] }
  );
  const markdown = htmlToMarkdown(value);
  const headings = (markdown.match(/^#{1,6} /gm) ?? []).length;
  return { markdown, pages: [], diagnostics: { headings, noiseRemoved: 0 } };
}

/* ────────────────────────────── PPTX ────────────────────────────── */

function decodeXmlEntities(input) {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function convertPptx(buffer) {
  const files = unzipSync(new Uint8Array(buffer));
  const slideNames = Object.keys(files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  slideNames.sort((a, b) => Number(a.match(/slide(\d+)\.xml$/)[1]) - Number(b.match(/slide(\d+)\.xml$/)[1]));
  if (!slideNames.length) throw new Error('No slides found in the PowerPoint file');

  const out = [];
  const pages = [];
  let headings = 0;
  slideNames.forEach((name, i) => {
    pages.push({ page: i + 1, offset: out.length });
    out.push(`<!-- page:${i + 1} -->\n`);
    const xml = strFromU8(files[name]);
    const paragraphs = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
      .map((m) => [...m[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => decodeXmlEntities(t[1])).join(''))
      .map((t) => t.trim())
      .filter(Boolean);
    if (paragraphs.length) {
      headings++;
      out.push(`\n## Slide ${i + 1}: ${paragraphs[0]}\n\n`);
      for (const p of paragraphs.slice(1)) {
        out.push(/^(?:[•▪◦‣·]|[-*]|\d{1,2}[.)])\s/.test(p) ? p.replace(/^[•▪◦‣·]\s*/, '- ').replace(/^[-*]\s+/, '- ') + '\n' : p + '\n');
      }
    }
    out.push('\n');
  });
  const markdown = out.join('').replace(/\n{3,}/g, '\n\n').trim();
  return { markdown, pages, diagnostics: { headings, noiseRemoved: 0 } };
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
    if (m && lines[i] !== undefined && i > 0) {
      if (current.lines.some((l) => l.trim())) sections.push(current);
      current = { heading: m[2].trim(), start: i, lines: [] };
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
    if (content.trim().length < 20) return;
    const key = content.slice(0, 200).toLowerCase();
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
