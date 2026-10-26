import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { storage } from './storage.js';
import { extractDocument } from './extract/index.js';
import { chunkText } from './chunker.js';
import { notFound, forbidden, conflict, badRequest } from '../errors.js';

const CHUNK_BATCH = 200;

// In-memory set of document IDs currently being processed in this instance
const activeDocumentProcessors = new Set();

/**
 * Returns true if the document is actively being processed by a local worker.
 */
export function isDocumentProcessingActive(documentId) {
  return activeDocumentProcessors.has(documentId);
}

/**
 * Extract, chunk, and persist. Status transitions:
 * PENDING -> PROCESSING -> READY | NEEDS_OCR | FAILED.
 * NEEDS_OCR = scanned PDF without extractable text; reported explicitly.
 */
export async function processDocument(documentId) {
  // Prevent duplicate concurrent processing in this instance
  if (activeDocumentProcessors.has(documentId)) {
    logger.warn('Document processing already active in worker', { documentId });
    return;
  }

  // Atomically claim the document from PENDING or FAILED status
  const claimed = await prisma.document.updateMany({
    where: {
      id: documentId,
      status: { in: ['PENDING', 'FAILED'] },
    },
    data: {
      status: 'PROCESSING',
      errorMessage: null,
    },
  });

  if (claimed.count === 0) {
    // Another worker claimed it or the document is already READY / not found
    return;
  }

  activeDocumentProcessors.add(documentId);

  try {
    const doc = await prisma.document.findUnique({ where: { id: documentId } });
    if (!doc) return;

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
    await prisma.$transaction(async (tx) => {
      await tx.documentChunk.deleteMany({ where: { documentId, source: 'legacy' } });
      for (let i = 0; i < chunks.length; i += CHUNK_BATCH) {
        await tx.documentChunk.createMany({
          data: chunks.slice(i, i + CHUNK_BATCH).map((c) => ({
            documentId,
            userId: doc.userId,
            idx: c.idx,
            content: c.content,
            pageStart: c.pageStart,
            pageEnd: c.pageEnd,
            charCount: c.charCount,
            source: 'legacy',
          })),
        });
      }

      await tx.document.update({
        where: { id: documentId },
        data: {
          status: 'READY',
          pageCount: extracted.pageCount ?? null,
          charCount: extracted.charCount,
          errorMessage: null,
        },
      });
    });

    logger.info('document processed', { documentId, chunks: chunks.length, chars: extracted.charCount });
    // Fire-and-forget local Markdown preparation (no AI); failures are logged
    // and can be retried via the prepare endpoint without affecting READY.
    const { queueMarkdownPreparation } = await import('./markdownPrep.js');
    queueMarkdownPreparation(documentId);
  } catch (err) {
    const message = err?.expose ? err.message : 'Document processing failed — the file may be corrupt or unsupported';
    logger.error('document processing failed', { documentId, error: err?.message });
    await prisma.document
      .update({
        where: { id: documentId },
        data: { status: 'FAILED', errorMessage: message },
      })
      .catch(() => {});
  } finally {
    activeDocumentProcessors.delete(documentId);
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

/**
 * Safely reprocess a document. Recovers abandoned PROCESSING documents without manual SQL edits.
 */
export async function reprocessDocument(documentId, { userId, force = false } = {}) {
  const doc = await prisma.document.findUnique({ where: { id: documentId } });
  if (!doc) throw notFound('Document not found');
  if (userId && doc.userId !== userId) throw forbidden('You do not have access to this document');

  if (isDocumentProcessingActive(documentId)) {
    throw conflict('Document extraction is actively running in this instance');
  }

  // Atomically claim the document for reprocessing by resetting to PENDING
  const allowedStatuses = ['PENDING', 'FAILED', 'READY'];
  if (force || !isDocumentProcessingActive(documentId)) {
    allowedStatuses.push('PROCESSING');
  }

  const updated = await prisma.document.updateMany({
    where: {
      id: documentId,
      status: { in: allowedStatuses },
    },
    data: { status: 'PENDING', errorMessage: null },
  });

  if (updated.count === 0) {
    throw conflict('Document is currently being processed by another worker');
  }

  queueDocumentProcessing(documentId);
  return { ok: true };
}

/**
 * Server restart recovery: safely reconciles dangling PROCESSING documents on startup.
 */
export async function reconcileDocumentsOnStartup() {
  try {
    const dangling = await prisma.document.findMany({
      where: { status: 'PROCESSING' },
      select: { id: true, title: true, charCount: true },
    });

    if (dangling.length === 0) return;

    logger.info(`Reconciling ${dangling.length} interrupted document(s) from previous process run`);
    for (const doc of dangling) {
      // If legacy chunks already exist and processing had actually completed before restart
      const chunkCount = await prisma.documentChunk.count({ where: { documentId: doc.id } });
      if (chunkCount > 0 && doc.charCount != null && doc.charCount > 0) {
        await prisma.document.update({
          where: { id: doc.id },
          data: { status: 'READY', errorMessage: null },
        });
        logger.info('Marked already-extracted document as READY', { documentId: doc.id, title: doc.title });
        // Ensure markdown is also prepared
        const { queueMarkdownPreparation } = await import('./markdownPrep.js');
        queueMarkdownPreparation(doc.id);
        continue;
      }

      // Atomically transition from PROCESSING to PENDING to recover
      const claimed = await prisma.document.updateMany({
        where: { id: doc.id, status: 'PROCESSING' },
        data: { status: 'PENDING', errorMessage: null },
      });

      if (claimed.count > 0) {
        logger.info('Queuing recovered document for processing', { documentId: doc.id, title: doc.title });
        queueDocumentProcessing(doc.id);
      }
    }
  } catch (err) {
    logger.error('Failed to reconcile documents on startup', { error: err.message });
  }
}

