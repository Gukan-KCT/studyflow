import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { config } from '../config.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { uploadLimiter } from '../middleware/rateLimit.js';
import { notFound, badRequest, payloadTooLarge, unprocessable } from '../errors.js';
import { storage, generateStorageKey } from '../services/storage.js';
import { detectKind, SUPPORTED_EXTENSIONS, MIME_BY_EXT, EXT_BY_MIME } from '../services/extract/index.js';
import { queueDocumentProcessing, reprocessDocument } from '../services/documents.js';
import { prepareDocumentMarkdown } from '../services/markdownPrep.js';
import { purgeOcrCache, hashBytes } from '../services/ocr/index.js';
import { previewKind, slidesInfo, slidePage, docxPage } from '../services/preview/index.js';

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

/** One byte range from a Range header ("bytes=a-b", "bytes=a-", "bytes=-n"), or null for the whole file. */
export function parseByteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start;
  let end;
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return { unsatisfiable: true };
  return { start, end };
}

/**
 * Authenticated file download/stream (owner-scoped, storage-provider independent).
 * Answers byte ranges, so the PDF viewer fetches only the pages being read;
 * ?download=1 saves the file instead of opening it.
 */
documentsRouter.get('/documents/:id/file', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    const buffer = await storage.get(doc.storageKey);
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader(
      'Content-Disposition',
      `${req.query.download === '1' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(doc.originalFilename)}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-cache');
    const range = req.headers.range ? parseByteRange(req.headers.range, buffer.length) : null;
    if (range?.unsatisfiable) {
      res.setHeader('Content-Range', `bytes */${buffer.length}`);
      return res.status(416).end();
    }
    if (range) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${buffer.length}`);
      res.setHeader('Content-Length', range.end - range.start + 1);
      return res.end(buffer.subarray(range.start, range.end + 1));
    }
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  } catch (err) {
    next(err);
  }
});

// Previews are pages built from the user's own file: they may hold only inline
// styles and data: pictures, and run in a sandbox even if opened directly.
const PREVIEW_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; sandbox allow-popups allow-popups-to-escape-sandbox";

function sendPreviewPage(res, html) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', PREVIEW_CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.send(html);
}

const previewFailed = (doc) =>
  unprocessable(`This ${String(doc.fileExt).toUpperCase()} file can't be previewed here. Download it to open it in its own app.`);

/** How the original file can be shown: its kind, and a deck's slide count and size. */
documentsRouter.get('/documents/:id/preview', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    const kind = previewKind(doc.fileExt);
    if (kind !== 'slides') return res.json({ kind });
    try {
      res.json({ kind, ...(await slidesInfo(doc, () => storage.get(doc.storageKey))) });
    } catch (err) {
      if (err?.code === 'ENOENT') throw err;
      res.json({ kind: 'none', reason: previewFailed(doc).message });
    }
  } catch (err) {
    next(err);
  }
});

/** One slide of a PowerPoint deck, drawn as it looks. */
documentsRouter.get('/documents/:id/preview/slides/:n', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    if (previewKind(doc.fileExt) !== 'slides') throw badRequest('This document has no slides.');
    const n = Number(req.params.n);
    if (!Number.isInteger(n) || n < 1) throw badRequest('Choose a slide number from 1.');
    let html;
    try {
      html = await slidePage(doc, n, () => storage.get(doc.storageKey));
    } catch (err) {
      if (err instanceof RangeError) throw notFound(err.message);
      if (err?.code === 'ENOENT') throw err;
      throw previewFailed(doc);
    }
    sendPreviewPage(res, html);
  } catch (err) {
    next(err);
  }
});

/** A Word document as a readable page. */
documentsRouter.get('/documents/:id/preview/docx', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    if (previewKind(doc.fileExt) !== 'docx') throw badRequest('This document is not a Word document.');
    let html;
    try {
      html = await docxPage(doc, () => storage.get(doc.storageKey));
    } catch (err) {
      if (err?.code === 'ENOENT') throw err;
      throw previewFailed(doc);
    }
    sendPreviewPage(res, html);
  } catch (err) {
    next(err);
  }
});
//
