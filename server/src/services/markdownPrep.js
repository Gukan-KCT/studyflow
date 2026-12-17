import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { storage } from './storage.js';
import { convertToMarkdown, chunkMarkdown, contentHash, CONVERTER_VERSION } from './markdown.js';
import { effectiveMapCharLimit } from './ai/config.js';

/**
 * Markdown preparation orchestrator. Idempotent: a READY row whose
 * contentHash (source file bytes) and converterVersion match is returned
 * as-is — no reconversion, no duplicate requests. Runs entirely locally
 * (no AI calls) and is safe to re-run after crashes: chunks are replaced
 * atomically per document in a transaction.
 *
 * Markdown chunks live in DocumentChunk with source='markdown' alongside the
 * legacy plain-text chunks; AI features prefer markdown chunks once present.
 */
export async function prepareDocumentMarkdown(documentId) {
  const doc = await prisma.document.findUnique({ where: { id: documentId } });
  if (!doc) throw new Error('Document not found');
  if (doc.status !== 'READY') throw new Error('Document must be processed (READY) before Markdown preparation');

  const existing = await prisma.documentMarkdown.findUnique({ where: { documentId } });
  const buffer = await storage.get(doc.storageKey);
  const hash = contentHash(buffer);

  if (existing && existing.status === 'READY' && existing.contentHash === hash && existing.converterVersion === CONVERTER_VERSION) {
    return { cached: true, row: existing };
  }

  const startedAt = Date.now();
  try {
    const { markdown, pages, diagnostics: conv } = await convertToMarkdown(buffer, doc.fileExt);
    if (!markdown || markdown.replace(/\s/g, '').length < 20) {
      throw new Error('Markdown conversion produced no usable content (scanned/image-only document with no readable text, even with OCR)');
    }

    const chunks = chunkMarkdown(markdown, pages, { maxChars: Math.max(2000, effectiveMapCharLimit({ provider: 'openai-compatible', baseUrl: doc.fileExt === 'pdf' ? 'darkbloom' : undefined })) });

    const row = await prisma.$transaction(async (tx) => {
      // Replace markdown-sourced chunks; legacy chunks stay untouched
      await tx.documentChunk.deleteMany({ where: { documentId, source: 'markdown' } });
      for (let i = 0; i < chunks.length; i += 100) {
        await tx.documentChunk.createMany({
          data: chunks.slice(i, i + 100).map((c) => ({
            documentId,
            userId: doc.userId,
            idx: c.idx,
            content: c.content,
            pageStart: c.pageStart,
            pageEnd: c.pageEnd,
            charCount: c.charCount,
            source: 'markdown',
            heading: c.heading,
          })),
        });
      }
      const diagnostics = {
        ...conv,
        originalChars: doc.charCount ?? null,
        markdownChars: markdown.length,
        chunks: chunks.length,
        elapsedMs: Date.now() - startedAt,
        converterVersion: CONVERTER_VERSION,
      };
      return tx.documentMarkdown.upsert({
        where: { documentId },
        create: {
          documentId, userId: doc.userId, contentHash: hash, converterVersion: CONVERTER_VERSION,
          status: 'READY', markdown, pages, diagnostics,
        },
        update: {
          contentHash: hash, converterVersion: CONVERTER_VERSION, status: 'READY',
          errorMessage: null, markdown, pages, diagnostics,
        },
      });
    });

    logger.info('markdown prepared', {
      documentId,
      markdownChars: markdown.length,
      chunks: chunks.length,
      headings: conv.headings,
      noiseRemoved: conv.noiseRemoved,
      pagesScanned: conv.pagesScanned || 0,
      pagesOcred: conv.pagesOcred || 0,
      imagesOcred: conv.imagesOcred || 0,
      ocrChars: conv.ocrChars || 0,
      elapsedMs: Date.now() - startedAt,
    });
    return { cached: false, row };
  } catch (err) {
    const message = err?.expose ? err.message : `Markdown conversion failed: ${err?.message ?? 'unknown error'}`;
    await prisma.documentMarkdown
      .upsert({
        where: { documentId },
        create: {
          documentId, userId: doc.userId, contentHash: hash, converterVersion: CONVERTER_VERSION,
          status: 'FAILED', errorMessage: message, markdown: '',
        },
        update: { status: 'FAILED', errorMessage: message },
      })
      .catch(() => {});
    logger.warn('markdown preparation failed', { documentId, error: message });
    throw err;
  }
}

export function queueMarkdownPreparation(documentId) {
  prepareDocumentMarkdown(documentId).catch((err) => {
    logger.warn('queued markdown preparation failed', { documentId, error: err?.message });
  });
}
//
