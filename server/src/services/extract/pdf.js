import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * Extract text per page with pdfjs (legacy build runs in Node without a worker).
 * Returns [{ page, text }]; throws on encrypted/corrupt PDFs so callers can
 * surface a useful error instead of pretending the document was processed.
 */
export async function extractPdf(buffer) {
  const doc = await getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
  }).promise;

  const pageCount = doc.numPages;
  const pages = [];
  for (let i = 1; i <= pageCount; i++) {
    const page = await doc.getPage(i);
    try {
      const textContent = await page.getTextContent();
      let text = '';
      for (const item of textContent.items) {
        if (typeof item.str !== 'string') continue;
        text += item.str;
        if (item.hasEOL) text += '\n';
        else text += ' ';
      }
      pages.push({ page: i, text: text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() });
    } finally {
      page.cleanup();
    }
  }
  await doc.destroy();
  return { pages, pageCount };
}
