/**
 * Contextual Content Fusion and Conservative Duplicate Prevention.
 *
 * Merges native extracted text with OCR-recovered text strictly within
 * the local page, slide, or image context.
 */

function normalizeForComparison(str) {
  return String(str ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Checks whether ocrText is substantially duplicated by nativeText.
 * Returns true if ocrText is already represented in nativeText.
 */
export function isDuplicateContent(nativeText, ocrText, threshold = 0.8) {
  if (!nativeText || !ocrText) return false;

  const normNative = normalizeForComparison(nativeText);
  const normOcr = normalizeForComparison(ocrText);

  if (!normNative || !normOcr) return false;

  // Direct substring check
  if (normNative.includes(normOcr)) {
    return true;
  }

  // Word overlap ratio check
  const ocrWords = normOcr.split(' ').filter((w) => w.length > 2);
  if (ocrWords.length === 0) return true;

  const nativeWordSet = new Set(normNative.split(' ').filter((w) => w.length > 2));
  let matchCount = 0;
  for (const w of ocrWords) {
    if (nativeWordSet.has(w)) {
      matchCount++;
    }
  }

  const overlapRatio = matchCount / ocrWords.length;
  // If > 80% of meaningful OCR words already exist in native text in this local context, consider it redundant
  return overlapRatio >= threshold;
}

/**
 * Fuses native text and OCR items into a unified Markdown representation.
 *
 * @param {object} params
 * @param {string} params.nativeText - Native extracted text for this page or slide
 * @param {Array<{ text: string, sourceType?: string, marker?: string, confidence?: number }>} params.ocrItems - Accepted OCR results
 * @param {'page' | 'slide' | 'docx'} params.contextType - Contextual container
 * @returns {string} - Combined Markdown string
 */
export function fuseContent({ nativeText = '', ocrItems = [], contextType = 'page' }) {
  const cleanNative = String(nativeText ?? '').trim();
  const validOcrItems = [];

  for (const item of ocrItems) {
    if (!item || !item.text || !item.text.trim()) continue;
    const text = item.text.trim();

    // Check duplicate against native text
    if (cleanNative && isDuplicateContent(cleanNative, text)) {
      continue;
    }

    // Check duplicate against already-accepted sibling OCR items on this page/slide
    const isSiblingDuplicate = validOcrItems.some((prev) => isDuplicateContent(prev.text, text));
    if (isSiblingDuplicate) {
      continue;
    }

    validOcrItems.push(item);
  }

  if (validOcrItems.length === 0) {
    return cleanNative;
  }

  const sections = [];
  if (cleanNative) {
    sections.push(cleanNative);
  }

  for (const ocr of validOcrItems) {
    const lines = [];
    if (ocr.marker) {
      lines.push(ocr.marker);
    } else if (ocr.sourceType === 'scanned-page') {
      lines.push('<!-- OCR source: scanned-page -->');
    } else {
      lines.push('<!-- OCR source: embedded-image -->');
    }

    if (contextType === 'slide' || contextType === 'docx' || (contextType === 'page' && cleanNative)) {
      lines.push('**Text recovered from image:**\n');
    }

    lines.push(ocr.text.trim());
    sections.push(lines.join('\n'));
  }

  return sections.join('\n\n').trim();
}

//
