import { extractPdf } from './pdf.js';
import { extractDocx } from './docx.js';
import { extractPptx, parsePptxStructure, isPlaceholderGibberish } from './pptx.js';
import { extractTxt } from './txt.js';
import { recognizeImage, recognizeEmbeddedImage, cachedOcr, hashBytes, OCR_CONFIG } from '../ocr/index.js';
import { unprocessable } from '../../errors.js';

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'];
export const SUPPORTED_EXTENSIONS = ['pdf', 'docx', 'pptx', 'txt', 'md', ...IMAGE_EXTENSIONS];
export const MIME_BY_EXT = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};
export const EXT_BY_MIME = Object.fromEntries(Object.entries(MIME_BY_EXT).map(([k, v]) => [v.split(';')[0], k]));

const MAX_EXTRACT_CHARS = 2_000_000; // guard against pathological text files

function startsWith(buf, bytes, offset = 0) {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

/**
 * Content sniffing: verify magic bytes agree with the claimed extension so a
 * renamed executable can't pass as a document. zip-family files (docx/pptx)
 * share the PK header; the per-format extractor validates internal structure.
 */
export function detectKind(buffer, ext) {
  const isPdf = startsWith(buffer, [0x25, 0x50, 0x44, 0x46]); // %PDF-
  const isZip = startsWith(buffer, [0x50, 0x4b, 0x03, 0x04]); // PK..
  if (ext === 'pdf') return isPdf ? 'pdf' : 'mismatch';
  if (ext === 'docx' || ext === 'pptx') return isZip ? ext : 'mismatch';
  if (ext === 'png') return startsWith(buffer, [0x89, 0x50, 0x4e, 0x47]) ? 'image' : 'mismatch';
  if (ext === 'jpg' || ext === 'jpeg') return startsWith(buffer, [0xff, 0xd8, 0xff]) ? 'image' : 'mismatch';
  if (ext === 'webp') {
    const isWebp = startsWith(buffer, [0x52, 0x49, 0x46, 0x46]) && startsWith(buffer, [0x57, 0x45, 0x42, 0x50], 8);
    return isWebp ? 'image' : 'mismatch';
  }
  if (ext === 'txt' || ext === 'md') return isPdf || isZip ? 'mismatch' : 'text';
  return 'unsupported';
}

/** OCR an uploaded image. Shares its cache entry with Markdown conversion. */
export function recognizeUploadedImage(buffer) {
  return cachedOcr({
    scope: hashBytes(buffer),
    key: 'uploaded-image',
    recognize: () => recognizeImage(buffer, { sourceType: 'uploaded-image' }),
  });
}

/** Text from the images of a document that has no usable text of its own. */
async function recognizeDocumentImages(images, docHash, sourceType) {
  const texts = new Set();
  for (const image of images.filter((b) => b.length >= 2000).slice(0, OCR_CONFIG.maxImagesPerDoc)) {
    const ocr = await recognizeEmbeddedImage(image, { docHash, sourceType });
    if (ocr.accepted) texts.add(ocr.text.trim());
  }
  return [...texts].join('\n\n');
}

/**
 * Extract text from any supported document.
 * Returns { kind, pages: [{page,text}]|null, pageCount, text, needsOcr, charCount }.
 * needsOcr marks documents where neither native extraction nor OCR found
 * text — reported honestly as unprocessed rather than pretending success.
 *
 * options.onPage(done, total) reports PDF progress; options.signal cancels.
 */
export async function extractDocument(buffer, ext, options = {}) {
  const kind = detectKind(buffer, ext);
  if (kind === 'unsupported') {
    throw unprocessable(`Unsupported file type ".${ext}"`);
  }
  if (kind === 'mismatch') {
    throw unprocessable(
      `File content does not match its ".${ext}" extension — the upload was rejected`
    );
  }

  let result;
  if (kind === 'pdf') {
    const { pages, pageCount, metadata } = await extractPdf(buffer, options);
    const text = pages.map((p) => p.text).join('\n\n');
    const printable = text.replace(/\s/g, '');
    result = { kind, pages, pageCount, text, needsOcr: printable.length < 20, metadata };
  } else if (kind === 'docx') {
    const { images, ...docx } = await extractDocx(buffer);
    result = { kind, ...docx };
    // A Word file made of pasted scans has no text of its own
    if (result.text.replace(/\s/g, '').length < 20 && images.length && OCR_CONFIG.enabled) {
      const recovered = await recognizeDocumentImages(images, hashBytes(buffer), 'docx-image');
      result.text = [result.text, recovered].filter(Boolean).join('\n\n');
      result.needsOcr = result.text.replace(/\s/g, '').length < 20;
    }
  } else if (kind === 'image') {
    const ocr = OCR_CONFIG.enabled ? await recognizeUploadedImage(buffer) : null;
    if (ocr?.status === 'FAILED') throw unprocessable('This image could not be read — it may be damaged');
    const text = ocr?.accepted ? ocr.text : '';
    result = {
      kind,
      pages: [{ page: 1, text, isOcr: true }],
      pageCount: 1,
      text,
      needsOcr: text.replace(/\s/g, '').length < 20,
    };
  } else if (kind === 'pptx') {
    const { pages, pageCount, metadata } = await extractPptx(buffer);
    let text = pages.map((p) => p.text).join('\n\n');
    let printable = text.replace(/\s/g, '');
    const docHash = hashBytes(buffer);
    const hasContentImages = (metadata?.mediaInventory?.contentImages ?? 0) > 0;

    if (printable.length < 50 && hasContentImages && OCR_CONFIG.enabled) {
      try {
        const structure = parsePptxStructure(buffer);
        let ocredCount = 0;
        for (const s of structure.slides) {
          const contentImgs = (s.images || []).filter((i) => i.isContent && i.buffer);
          for (const img of contentImgs) {
            if (ocredCount >= OCR_CONFIG.maxImagesPerDoc) break;
            const ocr = await recognizeEmbeddedImage(img.buffer, { docHash, sourceType: 'slide-image' });
            if (ocr.accepted && ocr.text.trim()) {
              const ocrText = ocr.text.trim();
              if (!isPlaceholderGibberish(ocrText)) {
                const targetPage = pages.find((p) => p.page === s.page);
                if (targetPage) {
                  targetPage.text = targetPage.text ? `${targetPage.text}\n\n${ocrText}` : ocrText;
                }
                ocredCount++;
              }
            }
          }
        }
        text = pages.map((p) => p.text).join('\n\n');
        printable = text.replace(/\s/g, '');
      } catch {
        // Fall back to native check
      }
    }

    const needsOcr = printable.length < 20 || (printable.length < 50 && !OCR_CONFIG.enabled && hasContentImages);
    result = { kind, pages, pageCount, text, needsOcr, metadata };
  } else {
    result = { kind, ...(await extractTxt(buffer)) };
  }

  const charCount = (result.text || '').length;
  if (charCount > MAX_EXTRACT_CHARS) {
    throw unprocessable(
      `Document text is too large to process (${charCount.toLocaleString()} characters, limit ${MAX_EXTRACT_CHARS.toLocaleString()})`
    );
  }
  // Scanned PDFs legitimately produce zero text and are reported as NEEDS_OCR;
  // any other empty document is genuinely corrupt/empty and rejected here.
  if (charCount === 0 && !result.needsOcr) {
    throw unprocessable('No text content found in this document');
  }
  return { ...result, charCount };
}

export {
  harvestDocumentImages,
  harvestPptxImages,
  harvestDocxImages,
  harvestPdfImages,
  computeImageHash,
  parseImageDimensions,
  tokenizeOcrText,
} from './inventory.js';

//
