import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { storage } from './storage.js';
import { extractDocument } from './extract/index.js';
import { chunkText } from './chunker.js';
import { notFound, forbidden, conflict, badRequest } from '../errors.js';
import { registerBackgroundTask } from '../lib/serverless.js';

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
 * NEEDS_OCR = neither the file nor local OCR yielded text; reported explicitly.
 *
 * options.onProgress receives { stage, percent }; options.signal cancels.
 */
export async function processDocument(documentId, { onProgress, signal, deferMarkdown = false } = {}) {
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
    const extracted = await extractDocument(buffer, doc.fileExt, {
      signal,
      onPage: (done, total) =>
        onProgress?.({ stage: `Reading page ${done} of ${total}`, percent: Math.round((done / total) * 90) }),
    });
    signal?.throwIfAborted();

    if (extracted.needsOcr) {
      await prisma.document.update({
        where: { id: documentId },
        data: {
          status: 'NEEDS_OCR',
          errorMessage:
            'No readable text found, even after scanning the images for text (OCR). ' +
            'A sharper or better-lit scan may work.',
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
    if (!deferMarkdown) {
      const { queueMarkdownPreparation } = await import('./markdownPrep.js');
      queueMarkdownPreparation(documentId);
    }
  } catch (err) {
    const message = signal?.aborted
      ? 'Processing was cancelled'
      : err?.expose ? err.message : 'Document processing failed — the file may be corrupt or unsupported';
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

/**
 * Job-queue entry point: extraction (with OCR), then Markdown preparation,
 * which reuses the OCR results from the first step.
 */
export async function runDocumentJob(documentId, { onProgress, signal } = {}) {
  // Left over from a run that a server restart interrupted
  if (!isDocumentProcessingActive(documentId)) {
    await prisma.document.updateMany({
      where: { id: documentId, status: 'PROCESSING' },
      data: { status: 'PENDING' },
    });
  }

  let doc;
  do {
    onProgress?.({ stage: 'Reading document', percent: 5 });
    await processDocument(documentId, { onProgress, signal, deferMarkdown: true });

    doc = await prisma.document.findUnique({ where: { id: documentId } });
    if (!doc) throw new Error('Document was deleted');
    if (doc.status === 'FAILED') throw new Error(doc.errorMessage || 'Document processing failed');
    if (doc.status === 'READY') {
      onProgress?.({ stage: 'Preparing study text', percent: 92 });
      const { prepareDocumentMarkdown } = await import('./markdownPrep.js');
      // Plain text is already saved; Markdown can be prepared again on demand
      await prepareDocumentMarkdown(documentId).catch(() => {});
      doc = await prisma.document.findUnique({ where: { id: documentId } });
    }
    // PENDING here means a retry was requested while this job was finishing
  } while (doc?.status === 'PENDING' && !signal?.aborted);

  return { documentStatus: doc?.status ?? null };
}

/** Plain text needs no OCR and finishes instantly, so it skips the queue. */
const isPlainText = (fileExt) => fileExt === 'txt' || fileExt === 'md';

/** Queue processing in the background so upload responses stay fast. */
export function queueDocumentProcessing(documentId) {
  registerBackgroundTask(
    enqueueDocument(documentId).catch((err) => {
      // For example when the job-type migration has not been applied yet
      logger.warn('job queue unavailable, processing document directly', { documentId, error: err?.message });
      return processDirectly(documentId);
    })
  );
}

async function enqueueDocument(documentId) {
  const doc = await prisma.document.findUnique({ where: { id: documentId } });
  if (!doc) return;
  if (isPlainText(doc.fileExt)) {
    await processDirectly(documentId);
    return;
  }
  const { enqueueJob } = await import('./jobQueue.js');
  await enqueueJob({ userId: doc.userId, documentId, type: 'DOCUMENT_PROCESSING' });
}

function processDirectly(documentId) {
  return registerBackgroundTask(
    processDocument(documentId).catch((err) => {
      logger.error('unexpected processing crash', { documentId, error: err?.message });
      return prisma.document
        .update({
          where: { id: documentId },
          data: { status: 'FAILED', errorMessage: 'Unexpected processing error' },
        })
        .catch(() => {});
    })
  );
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
  const allowedStatuses = ['PENDING', 'FAILED', 'READY', 'NEEDS_OCR'];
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
    // Documents with a live job are resumed by the job queue instead
    const jobs = await prisma.generationJob.findMany({
      where: { type: 'DOCUMENT_PROCESSING', status: { in: ['QUEUED', 'RUNNING'] } },
    });
    const queuedIds = new Set(jobs.map((j) => j.documentId));
    for (const doc of dangling) {
      if (queuedIds.has(doc.id)) continue;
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

//
