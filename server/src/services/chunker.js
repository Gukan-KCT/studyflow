/**
 * Split extracted text into overlapping chunks with page/slide metadata.
 *
 * Strategy: concatenate page texts with separators while recording each page's
 * byte range, then window across the joined text with a cursor that always
 * advances to (end - overlap), so sentence-boundary pullbacks can never create
 * gaps between chunks. A chunk spanning a page break reports both pages;
 * pageless documents come through as a single null-page flow and pageStart/
 * pageEnd stay null (the UI hides them).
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
  const safeOverlap = Math.min(overlap, Math.floor(maxLen / 2));
  let cursor = 0;
  while (cursor < full.length) {
    let end = Math.min(cursor + maxLen, full.length);
    if (end < full.length) {
      // Prefer breaking at a sentence/paragraph boundary inside the last 40%.
      const slice = full.slice(cursor, end);
      const brk = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf('. '));
      if (brk > maxLen * 0.6) end = cursor + brk + 1;
    }
    const content = full.slice(cursor, end).trim();
    if (content.length >= 20) {
      chunks.push({
        idx: chunks.length,
        content,
        pageStart: pageAt(cursor),
        pageEnd: pageAt(Math.max(cursor, end - 1)),
        charCount: content.length,
      });
    }
    if (end >= full.length) break;
    cursor = Math.max(cursor + 1, end - safeOverlap);
  }
  return chunks;
}
//
