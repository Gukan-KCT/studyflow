import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { config } from '../config.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { uploadLimiter } from '../middleware/rateLimit.js';
import { notFound, badRequest, payloadTooLarge } from '../errors.js';
import { storage, generateStorageKey } from '../services/storage.js';
import { detectKind, SUPPORTED_EXTENSIONS, MIME_BY_EXT, EXT_BY_MIME } from '../services/extract/index.js';
import { queueDocumentProcessing, reprocessDocument } from '../services/documents.js';
import { prepareDocumentMarkdown } from '../services/markdownPrep.js';
import { purgeOcrCache, hashBytes } from '../services/ocr/index.js';

export const documentsRouter = Router();
documentsRouter.use(attachUser, requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
});

const PUBLIC_SELECT = {
  id: true,
  title: true,
  originalFilename: true,
  mimeType: true,
  fileExt: true,
  sizeBytes: true,
  status: true,
  errorMessage: true,
  pageCount: true,
  charCount: true,
  subjectId: true,
  subject: { select: { id: true, name: true, color: true } },
  createdAt: true,
  updatedAt: true,
  _count: { select: { chunks: true, summaries: true, decks: true, quizzes: true, chatSessions: true } },
};

async function findOwnedDocument(req) {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc || doc.userId !== req.user.id) throw notFound('Document not found');
  return doc;
}

documentsRouter.get('/documents', async (req, res, next) => {
  try {
    const querySchema = z.object({ subjectId: z.string().uuid().optional() });
    const { subjectId } = querySchema.parse(req.query);
    const documents = await prisma.document.findMany({
      where: { userId: req.user.id, ...(subjectId ? { subjectId } : {}) },
      orderBy: { createdAt: 'desc' },
      select: PUBLIC_SELECT,
    });
    res.json({ documents });
  } catch (err) {
    next(err);
  }
});

documentsRouter.post(
  '/documents',
  uploadLimiter,
  upload.single('file'),
  async (req, res, next) => {
    try {
      if (!req.file) throw badRequest('No file uploaded — attach a file under the "file" field');

      const original = req.file.originalname || 'document';
      const ext = (original.split('.').pop() || '').toLowerCase();
      if (!SUPPORTED_EXTENSIONS.includes(ext)) {
        throw badRequest(`Unsupported file type ".${ext || '(none)'}". Supported: ${SUPPORTED_EXTENSIONS.join(', ')}`);
      }
      if (req.file.size > config.maxUploadBytes) {
        throw payloadTooLarge(`File exceeds the ${config.maxUploadBytes / (1024 * 1024)}MB limit`);
      }

      // Content sniffing before anything is stored: reject unsupported or
      // mislabeled files. Full extraction (incl. scanned-PDF detection) happens
      // in processDocument so zero-text documents reach NEEDS_OCR honestly.
      const kind = detectKind(req.file.buffer, ext);
      if (kind === 'unsupported') {
        throw badRequest(`Unsupported file type ".${ext}". Supported: ${SUPPORTED_EXTENSIONS.join(', ')}`);
      }
      if (kind === 'mismatch') {
        throw badRequest(`File content does not match its ".${ext}" extension — upload rejected`);
      }

      const meta = z
        .object({
          title: z.string().trim().min(1).max(200).optional(),
          subjectId: z.string().uuid().optional(),
        })
        .parse(req.body ?? {});

      if (meta.subjectId) {
        const subject = await prisma.subject.findUnique({ where: { id: meta.subjectId } });
        if (!subject || subject.userId !== req.user.id) throw badRequest('Subject not found');
      }

      const declaredMime = req.file.mimetype || MIME_BY_EXT[ext];
      const mimeType = EXT_BY_MIME[declaredMime.split(';')[0]] === ext ? declaredMime : MIME_BY_EXT[ext];
      const storageKey = generateStorageKey(req.user.id, ext);
      await storage.put(storageKey, req.file.buffer, mimeType);

      const title = meta.title || original.replace(/\.[^.]+$/, '').trim() || original;
      const doc = await prisma.document.create({
        data: {
          userId: req.user.id,
          subjectId: meta.subjectId ?? null,
          title,
          originalFilename: original,
          storageKey,
          mimeType,
          fileExt: ext,
          sizeBytes: req.file.size,
        },
        select: PUBLIC_SELECT,
      });

      queueDocumentProcessing(doc.id);
      res.status(201).json({ document: doc });
    } catch (err) {
      next(err);
    }
  }
);

documentsRouter.get('/documents/:id', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    const document = await prisma.document.findUnique({
      where: { id: doc.id },
      select: PUBLIC_SELECT,
    });
    res.json({ document });
  } catch (err) {
    next(err);
  }
});

documentsRouter.get('/documents/:id/text', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    // Prefer structure-aware Markdown chunks created by markdownPrep.js;
    // legacy plain-text chunks remain fallback so older documents render seamlessly.
    let chunks = await prisma.documentChunk.findMany({
      where: { documentId: doc.id, source: 'markdown' },
      orderBy: { idx: 'asc' },
      select: { idx: true, content: true, pageStart: true, pageEnd: true, source: true, heading: true },
    });
    if (chunks.length === 0) {
      chunks = await prisma.documentChunk.findMany({
        where: { documentId: doc.id },
        orderBy: { idx: 'asc' },
        select: { idx: true, content: true, pageStart: true, pageEnd: true, source: true, heading: true },
      });
    }

    // Include canonical full Markdown from DocumentMarkdown when available
    const mdRecord = await prisma.documentMarkdown.findUnique({
      where: { documentId: doc.id },
      select: { status: true, markdown: true, pages: true },
    });

    const pageCount = Array.isArray(mdRecord?.pages) && mdRecord.pages.length > 0
      ? mdRecord.pages.length
      : (doc.pageCount ?? null);

    res.json({
      chunks,
      markdown: mdRecord?.status === 'READY' ? mdRecord.markdown : null,
      pageCount,
      status: doc.status,
      errorMessage: doc.errorMessage,
    });
  } catch (err) {
    next(err);
  }
});

documentsRouter.patch('/documents/:id', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    const data = z
      .object({
        title: z.string().trim().min(1).max(200).optional(),
        subjectId: z.string().uuid().nullable().optional(),
      })
      .parse(req.body);
    if (data.subjectId) {
      const subject = await prisma.subject.findUnique({ where: { id: data.subjectId } });
      if (!subject || subject.userId !== req.user.id) throw badRequest('Subject not found');
    }
    const document = await prisma.document.update({
      where: { id: doc.id },
      data: {
        ...(data.title !== undefined ? { title: data.title } : {}),
        ...(data.subjectId !== undefined ? { subjectId: data.subjectId } : {}),
      },
      select: PUBLIC_SELECT,
    });
    res.json({ document });
  } catch (err) {
    next(err);
  }
});

documentsRouter.delete('/documents/:id', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    await storage.get(doc.storageKey).then((file) => purgeOcrCache(hashBytes(file))).catch(() => {});
    await storage.delete(doc.storageKey).catch((err) => {
      // File already gone is fine; anything else still allows removing the row
      req.app.get('log')?.warn?.('storage delete failed', { key: doc.storageKey, error: err?.message });
    });
    await prisma.document.delete({ where: { id: doc.id } }); // cascades chunks/summaries/decks/quizzes/chats
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Prepare (or return cached) Markdown representation — local, no AI calls. */
documentsRouter.post('/documents/:id/prepare-markdown', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    if (doc.status === 'NEEDS_OCR') {
      return res.status(422).json({ error: { message: 'No readable text was found in this document, so Markdown cannot be prepared' } });
    }
    if (doc.status !== 'READY') {
      return res.status(422).json({ error: { message: 'Document has not finished processing yet — try again in a moment' } });
    }
    const { cached, row } = await prepareDocumentMarkdown(doc.id);
    res.json({
      cached,
      markdown: {
        status: row.status,
        converterVersion: row.converterVersion,
        diagnostics: row.diagnostics,
        // preview only — full markdown stays server-side; AI features read it
        preview: row.markdown.slice(0, 400),
      },
    });
  } catch (err) {
    next(err);
  }
});

documentsRouter.get('/documents/:id/markdown', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    const row = await prisma.documentMarkdown.findUnique({ where: { documentId: doc.id } });
    if (!row) return res.status(404).json({ error: { message: 'No Markdown representation yet — call prepare-markdown first' } });
    res.json({
      markdown: {
        status: row.status,
        converterVersion: row.converterVersion,
        diagnostics: row.diagnostics,
        content: row.status === 'READY' ? row.markdown : null,
        errorMessage: row.errorMessage,
      },
    });
  } catch (err) {
    next(err);
  }
});

documentsRouter.post('/documents/:id/reprocess', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    await reprocessDocument(doc.id, { userId: req.user.id, force: req.body?.force === true });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Authenticated file download/stream (owner-scoped, storage-provider independent). */
documentsRouter.get('/documents/:id/file', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    const buffer = await storage.get(doc.storageKey);
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader(
      'Content-Disposition',
      `inline; filename*=UTF-8''${encodeURIComponent(doc.originalFilename)}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});
//
