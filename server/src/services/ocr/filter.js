import { isPlaceholderGibberish } from '../extract/pptx.js';
import { OCR_CONFIG } from './config.js';

/**
 * Assesses whether OCR extracted text meets quality and readability criteria.
 * Returns { accepted: boolean, reason: string | null, cleanText: string }.
 */
export function filterOcrText(rawText, confidence = 100, options = {}) {
  const minConfidence = options.confidenceThreshold ?? OCR_CONFIG.confidenceThreshold;
  const minChars = options.minChars ?? 4;
  const maxSymbolRatio = options.maxSymbolRatio ?? 0.35;

  if (!rawText || typeof rawText !== 'string') {
    return { accepted: false, reason: 'EMPTY_TEXT', cleanText: '' };
  }

  // Normalize newlines and whitespace
  const clean = rawText
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (clean.length < minChars) {
    return { accepted: false, reason: 'TOO_SHORT', cleanText: clean };
  }

  // Low confidence rejection
  if (confidence < minConfidence) {
    return { accepted: false, reason: 'LOW_CONFIDENCE', cleanText: clean };
  }

  // Count alphanumeric vs symbols
  const alphanumericCount = (clean.match(/[a-zA-Z0-9]/g) || []).length;
  if (alphanumericCount < minChars) {
    return { accepted: false, reason: 'INSUFFICIENT_ALPHANUMERIC', cleanText: clean };
  }

  // Symbol ratio: symbols excluding standard whitespace and basic punctuation (. , - : ; ( ) / " ' ? ! %)
  const symbolCount = (clean.match(/[^a-zA-Z0-9\s.,\-:;()/"'?!%_]/g) || []).length;
  const symbolRatio = symbolCount / clean.length;
  if (symbolRatio > maxSymbolRatio) {
    return { accepted: false, reason: 'EXCESSIVE_SYMBOLS', cleanText: clean };
  }

  // Gibberish / consonant noise check
  if (isPlaceholderGibberish(clean)) {
    return { accepted: false, reason: 'PLACEHOLDER_OR_GIBBERISH', cleanText: clean };
  }

  // Check if string consists almost entirely of repeated characters (e.g. "||||||" or "------")
  if (/^(.)\1{4,}$/.test(clean.replace(/\s/g, ''))) {
    return { accepted: false, reason: 'REPEATED_CHARS', cleanText: clean };
  }

  return { accepted: true, reason: null, cleanText: clean };
}

//
