import { fuseContent, hashBytes, mapLimit, OCR_CONFIG } from '../ocr/index.js';
import { openPdf, ocrPageIfNeeded, createOcrTally } from './pdfPageOcr.js';

export { countPageImages } from './pdfPageOcr.js';

function readNativeText(textContent) {
  let text = '';
  for (const item of textContent.items) {
    if (typeof item.str !== 'string') continue;
    text += item.str;
    text += item.hasEOL ? '\n' : ' ';
  }
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Extract text per page with pdfjs.
 * Native text is used as it is; local OCR runs only on scanned pages and on
 * the image areas of pages that mix text and images.
 *
 * Returns { pages: [{ page, text, isOcr }], pageCount, metadata }.
 */
export async function extractPdf(buffer, { onPage, signal } = {}) {
  const docHash = hashBytes(buffer);
  const doc = await openPdf(buffer);
  const tally = createOcrTally();
  let done = 0;

  try {
    const pageNumbers = Array.from({ length: doc.numPages }, (_, i) => i + 1);
    const pages = await mapLimit(pageNumbers, OCR_CONFIG.maxWorkers, async (pageNumber) => {
      signal?.throwIfAborted();
      const page = await doc.getPage(pageNumber);
      try {
        const nativeText = readNativeText(await page.getTextContent());
        const ocr = await ocrPageIfNeeded(page, { docHash, nativeText, tally });

        let text = nativeText;
        if (ocr?.mode === 'scanned-page') text = ocr.text;
        else if (ocr) text = fuseContent({ nativeText, ocrItems: [ocr.result], contextType: 'page' });

        return { page: pageNumber, text, isOcr: text !== nativeText };
      } finally {
        page.cleanup();
        onPage?.(++done, doc.numPages);
      }
    });

    return {
      pages,
      pageCount: doc.numPages,
      metadata: {
        scannedPagesCount: tally.scannedPages,
        ocredPagesCount: pages.filter((p) => p.isOcr).length,
        ocrFailedPages: tally.failedPages,
        ocrSkippedPages: tally.skippedPages,
      },
    };
  } finally {
    await doc.destroy();
  }
}
//
