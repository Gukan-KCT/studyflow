import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { renderPdfPage } from './pdfRenderer.js';
import { recognizeImage, fuseContent } from '../ocr/index.js';
import { OCR_CONFIG } from '../ocr/config.js';
import { logger } from '../../logger.js';

/**
 * Checks whether a PDF page operator list contains image operations.
 */
export function countPageImages(operatorList) {
  if (!operatorList || !operatorList.fnArray) return 0;
  let count = 0;
  const fns = operatorList.fnArray;
  for (let i = 0; i < fns.length; i++) {
    const fn = fns[i];
    if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      count++;
    }
  }
  return count;
}

/**
 * Extract text per page with pdfjs.
 * Inspects each page for native text and selectively runs local OCR
 * on scanned pages or pages lacking extractable text.
 *
 * Returns { pages: [{ page, text, isOcr }], pageCount, metadata }.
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
  let scannedPagesCount = 0;
  let ocredPagesCount = 0;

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
      let cleanedText = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      let isOcr = false;

      const printable = cleanedText.replace(/\s/g, '');

      // Check if this page requires OCR (scanned or image-based)
      if (printable.length < 20 && OCR_CONFIG.enabled && ocredPagesCount < OCR_CONFIG.maxPagesPerDoc) {
        let hasImage = true;
        try {
          const ops = await page.getOperatorList();
          hasImage = countPageImages(ops) > 0;
        } catch {
          // If operator list fails, assume image exists if printable text is empty
        }

        if (hasImage) {
          scannedPagesCount++;
          try {
            const { imageBuffer } = await renderPdfPage(page);
            const ocr = await recognizeImage(imageBuffer, { sourceType: 'scanned-page' });
            if (ocr.accepted && ocr.text.trim()) {
              cleanedText = ocr.text.trim();
              isOcr = true;
              ocredPagesCount++;
            }
          } catch (ocrErr) {
            logger.warn('Page-level OCR failed in extractPdf', { page: i, error: ocrErr.message });
          }
        }
      } else if (printable.length >= 20 && printable.length < 300 && OCR_CONFIG.enabled && ocredPagesCount < OCR_CONFIG.maxPagesPerDoc) {
        // Hybrid page with sparse native text and embedded diagram/image
        let hasImage = false;
        try {
          const ops = await page.getOperatorList();
          hasImage = countPageImages(ops) > 0;
        } catch {}

        if (hasImage) {
          try {
            const { imageBuffer } = await renderPdfPage(page);
            const ocr = await recognizeImage(imageBuffer, { sourceType: 'hybrid-page' });
            if (ocr.accepted && ocr.text.trim()) {
              const fused = fuseContent({ nativeText: cleanedText, ocrItems: [ocr], contextType: 'page' });
              if (fused && fused !== cleanedText) {
                cleanedText = fused;
                isOcr = true;
                ocredPagesCount++;
              }
            }
          } catch (ocrErr) {
            logger.warn('Hybrid-page OCR failed in extractPdf', { page: i, error: ocrErr.message });
          }
        }
      }

      pages.push({
        page: i,
        text: cleanedText,
        isOcr,
      });
    } finally {
      page.cleanup();
    }
  }

  await doc.destroy();
  return {
    pages,
    pageCount,
    metadata: {
      scannedPagesCount,
      ocredPagesCount,
    },
  };
}
