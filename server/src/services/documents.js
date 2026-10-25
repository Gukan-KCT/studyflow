import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { storage } from './storage.js';
import { extractDocument } from './extract/index.js';
import { chunkText } from './chunker.js';

const CHUNK_BATCH = 200;

/**
 * Extract, chunk, and persist. Status transitions:
 * PENDING -> PROCESSING -> READY | NEEDS_OCR | FAILED.
 * NEEDS_OCR = scanned PDF without extractable text; reported explicitly.
 */
export async function processDocument(documentId) {
  const doc = await prisma.document.findUnique({ where: { id: documentId } });
  if (!doc || (doc.status !== 'PENDING' && doc.status !== 'FAILED')) return;

  await prisma.document.update({
    where: { id: documentId },
    data: { status: 'PROCESSING', errorMessage: null },
  });

  try {
    const buffer = await storage.get(doc.storageKey);
    const extracted = await extractDocument(buffer, doc.fileExt);

    if (extracted.needsOcr) {
      await prisma.document.update({
        where: { id: documentId },
        data: {
          status: 'NEEDS_OCR',
          errorMessage:
            'No extractable text found — this looks like a scanned PDF (images only). ' +
            'OCR is not available, so AI features cannot use this document.',
          pageCount: extracted.pageCount ?? null,
          charCount: 0,
        },
      });
      return;
    }

    const chunks = chunkText(extracted.pages, extracted.text);
    await prisma.documentChunk.deleteMany({ where: { documentId } });
    for (let i = 0; i < chunks.length; i += CHUNK_BATCH) {
      await prisma.documentChunk.createMany({
        data: chunks.slice(i, i + CHUNK_BATCH).map((c) => ({
          documentId,
          userId: doc.userId,
          idx: c.idx,
          content: c.content,
          pageStart: c.pageStart,
          pageEnd: c.pageEnd,
          charCount: c.charCount,
        })),
      });
    }

    await prisma.document.update({
      where: { id: documentId },
      data: {
        status: 'READY',
        pageCount: extracted.pageCount ?? null,
        charCount: extracted.charCount,
        errorMessage: null,
      },
    });
    logger.info('document processed', { documentId, chunks: chunks.length, chars: extracted.charCount });
    // Fire-and-forget local Markdown preparation (no AI); failures are logged
    // and can be retried via the prepare endpoint without affecting READY.
    const { queueMarkdownPreparation } = await import('./markdownPrep.js');
    queueMarkdownPreparation(documentId);
  } catch (err) {
    const message = err?.expose ? err.message : 'Document processing failed — the file may be corrupt or unsupported';
    logger.error('document processing failed', { documentId, error: err?.message });
    await prisma.document.update({
      where: { id: documentId },
      data: { status: 'FAILED', errorMessage: message },
    });
  }
}

/** Fire-and-forget wrapper so upload responses stay fast. */
export function queueDocumentProcessing(documentId) {
  processDocument(documentId).catch((err) => {
    logger.error('unexpected processing crash', { documentId, error: err?.message });
    prisma.document
      .update({
        where: { id: documentId },
        data: { status: 'FAILED', errorMessage: 'Unexpected processing error' },
      })
      .catch(() => {});
  });
}
