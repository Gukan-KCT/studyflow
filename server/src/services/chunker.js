/**
 * Split extracted text into overlapping chunks with page/slide metadata.
 *
 * Strategy: concatenate page texts with separators while recording each page's
 * byte range, then window across the joined text. This keeps overlap simple and
 * makes pageStart/pageEnd for every chunk exact (a chunk spanning a page break
 * reports both pages). Non-PDF/DOCX documents (no pages) come through as a
 * single null-page flow and pageStart/pageEnd stay null — the UI hides them.
 */
export function chunkText(pages, text, { maxLen = 1200, overlap = 150 } = {}) {
  const normalized = pages?.length ? pages : [{ page: null, text: text || '' }];

  let full = '';
  const marks = [];
  for (const p of normalized) {
    const start = full.length;
    full += (p.text || '') + '\n\n';
    marks.push({ page: p.page ?? null, start, end: full.length });
  }

  const pageAt = (idx) => {
    let found = null;
    for (const m of marks) {
      if (m.start <= idx) found = m.page;
      else break;
    }
    return found;
  };

  const chunks = [];
  const step = Math.max(1, maxLen - overlap);
  for (let start = 0; start < full.length; start += step) {
    let end = Math.min(start + maxLen, full.length);
    if (end < full.length) {
      // Prefer breaking at a sentence/paragraph boundary inside the last 40%.
      const slice = full.slice(start, end);
      const brk = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf('. '));
      if (brk > maxLen * 0.6) end = start + brk + 1;
    }
    const content = full.slice(start, end).trim();
    if (content.length >= 20) {
      chunks.push({
        idx: chunks.length,
        content,
        pageStart: pageAt(start),
        pageEnd: pageAt(Math.max(start, end - 1)),
        charCount: content.length,
      });
    }
    if (end >= full.length) break;
  }
  return chunks;
}
