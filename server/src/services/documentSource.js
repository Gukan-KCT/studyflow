import { prisma } from '../lib/prisma.js';
import { AppError } from '../errors.js';

/**
 * Shared document-content retrieval for every AI study feature (summaries,
 * flashcards, quizzes, tutor). Loads the owned document plus its persisted
 * extracted chunks and fails with DISTINCT, actionable errors per stage:
 *
 *   - document missing / not owned        → 404 Document not found
 *   - scanned PDF without text            → 422 NEEDS_OCR explanation
 *   - not processed successfully yet      → 422 wait-for-processing
 *   - READY but chunks missing (stale
 *     processing record / interrupted run)→ 422 reprocess instruction
 *
 * Callers can rely on receiving non-empty source text or a thrown AppError —
 * never an empty payload that would make an AI model hallucinate "no content".
 */
export async function loadDocumentSource({ userId, documentId, minChunks = 1 }) {
  const doc = await prisma.document.findFirst({ where: { id: documentId, userId } });
  if (!doc) throw new AppError(404, 'Document not found');

  if (doc.status === 'NEEDS_OCR') {
    throw new AppError(
      422,
      'This document has no extractable text (scanned images only), so AI features cannot use it'
    );
  }
  if (doc.status !== 'READY') {
    throw new AppError(422, 'This document has not finished processing yet — try again in a moment');
  }

  // Prefer structure-aware Markdown chunks once prepared; plain-text legacy
  // chunks remain the fallback so nothing breaks before conversion runs.
  let chunks = await prisma.documentChunk.findMany({
    where: { documentId, source: 'markdown' },
    orderBy: { idx: 'asc' },
    select: { idx: true, content: true, pageStart: true, pageEnd: true, charCount: true },
  });
  if (chunks.length === 0) {
    chunks = await prisma.documentChunk.findMany({
      where: { documentId },
      orderBy: { idx: 'asc' },
      select: { idx: true, content: true, pageStart: true, pageEnd: true, charCount: true },
    });
  }
  const usable = chunks.filter((c) => (c.content ?? '').trim().length > 0);
  if (usable.length < minChunks) {
    // READY without persisted chunks = stale or interrupted processing record
    throw new AppError(
      422,
      'This document is marked ready but has no saved extracted text — open it and click "Retry processing", then try again'
    );
  }
  return { doc, chunks: usable };
}

/**
 * Grounding guard: some gateway models intermittently drop large request
 * bodies and answer with "no content was provided"-style text. That must
 * never be saved as study material — fail loudly with a provider error so
 * callers can retry or the user can switch models.
 */
const UNGROUNDED_PATTERNS = [
  /no\s+(source|partial|document|input|content|text|material|extract)[\s\S]{0,60}(provid|available|includ|given|present)/i,
  /(input|document|source|content)\s+is\s+empty/i,
  /nothing\s+(was\s+)?(provided|given|to\s+summar)/i,
  /cannot\s+(summar|answer)[\s\S]{0,40}(without|no)\s+(the\s+)?(source|document|content|input)/i,
  /no\s+substantive\s+(material|content|text)/i,
  /only\s+(of\s+)?(the\s+)?labels/i,
  /consists?\s+only\s+of\s+(the\s+)?labels/i,
];

export function assertGrounded(text, context = 'generation') {
  const head = String(text ?? '').slice(0, 600);
  if (UNGROUNDED_PATTERNS.some((re) => re.test(head))) {
    const err = new AppError(
      502,
      `The model claimed no content was provided although the document text was sent — ` +
        'the provider/model responded ungrounded. Retry, or switch to a more reliable model in Settings.'
    );
    err.kind = 'provider';
    err.stage = context;
    throw err;
  }
}

/**
 * Final-output grounding check: the produced summary must share distinctive
 * vocabulary with the actual source. Guards against models that answer in
 * fluent but source-free prose (which the phrasing patterns can miss).
 * Requires at least `minHits` of the source's most distinctive terms.
 */
export function assertGroundedVocabulary(output, sourceTexts, { minHits = 2, context = 'summary' } = {}) {
  const stop = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'have', 'has',
    'will', 'can', 'its', 'into', 'their', 'which', 'when', 'each', 'other', 'such', 'also',
    'than', 'then', 'these', 'those', 'there', 'would', 'could', 'should', 'between', 'because',
  ]);
  const freq = new Map();
  for (const t of sourceTexts) {
    for (const w of String(t ?? '').toLowerCase().match(/[a-z]{6,}/g) ?? []) {
      if (stop.has(w)) continue;
      freq.set(w, (freq.get(w) ?? 0) + 1);
    }
  }
  const distinctive = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([w]) => w);
  if (distinctive.length === 0) return;
  const out = String(output ?? '').toLowerCase();
  const hits = distinctive.filter((w) => out.includes(w)).length;
  if (hits < minHits) {
    const err = new AppError(
      502,
      `The generated ${context} does not appear to be grounded in the document (none of its key terms were used). ` +
        'The provider/model likely dropped the request content — retry, or switch to a more reliable model in Settings.'
    );
    err.kind = 'provider';
    err.stage = context;
    throw err;
  }
}
//
