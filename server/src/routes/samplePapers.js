import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { config } from '../config.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { uploadLimiter, aiLimiter } from '../middleware/rateLimit.js';
import { notFound, badRequest, payloadTooLarge } from '../errors.js';
import { storage, generateStorageKey } from '../services/storage.js';
import { detectKind, extractDocument, SUPPORTED_EXTENSIONS } from '../services/extract/index.js';
import { purgeOcrCache, hashBytes } from '../services/ocr/index.js';
import { analyzeSamplePaperPattern, validateAndReconcileBlueprint } from '../services/ai/patternAnalyzer.js';
import { resolveAiConfig } from '../services/ai/config.js';

export const samplePapersRouter = Router();
samplePapersRouter.use(attachUser, requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
});

async function findOwnedDocument(req) {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc || doc.userId !== req.user.id) throw notFound('Document not found');
  return doc;
}

/**
 * List all sample question papers uploaded for a document.
 */
samplePapersRouter.get('/documents/:id/sample-papers', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    const samplePapers = await prisma.sampleQuestionPaper.findMany({
      where: { documentId: doc.id, userId: req.user.id },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        documentId: true,
        title: true,
        originalFilename: true,
        mimeType: true,
        fileExt: true,
        sizeBytes: true,
        status: true,
        errorMessage: true,
        pageCount: true,
        charCount: true,
        analysisStatus: true,
        analysisError: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    res.json({ samplePapers });
  } catch (err) {
    next(err);
  }
});

/**
 * Upload a sample question paper for a document.
 */
samplePapersRouter.post(
  '/documents/:id/sample-papers',
  uploadLimiter,
  upload.single('file'),
  async (req, res, next) => {
    try {
      const doc = await findOwnedDocument(req);
      if (!req.file) throw badRequest('No file uploaded — attach a file under the "file" field');

      const originalFilename = req.file.originalname || 'sample-paper.pdf';
      const fileExt = (originalFilename.split('.').pop() || '').toLowerCase();

      if (!SUPPORTED_EXTENSIONS.includes(fileExt)) {
        throw badRequest(`Unsupported file type ".${fileExt}". Supported: ${SUPPORTED_EXTENSIONS.join(', ')}`);
      }
      if (req.file.size > config.maxUploadBytes) {
        throw payloadTooLarge(`File exceeds the ${config.maxUploadBytes / (1024 * 1024)}MB limit`);
      }

      // Content sniffing before anything is stored
      const kind = detectKind(req.file.buffer, fileExt);
      if (kind === 'unsupported' || kind === 'mismatch') {
        throw badRequest(`File content does not match extension ".${fileExt}" — upload rejected`);
      }

      const storageKey = generateStorageKey(req.user.id, fileExt);
      await storage.put(storageKey, req.file.buffer, req.file.mimetype);

      // Local extraction
      let extraction = null;
      let status = 'READY';
      let errorMessage = null;
      try {
        extraction = await extractDocument(req.file.buffer, fileExt);
        if (extraction.needsOcr) {
          status = 'NEEDS_OCR';
          errorMessage = 'No readable text found, even with OCR. Text cannot be analyzed automatically.';
        }
      } catch (extractErr) {
        status = 'FAILED';
        errorMessage = extractErr.message;
      }

      const title = String(req.body?.title || originalFilename.replace(/\.[^/.]+$/, '')).trim().slice(0, 200);

      const samplePaper = await prisma.sampleQuestionPaper.create({
        data: {
          documentId: doc.id,
          userId: req.user.id,
          title,
          originalFilename,
          storageKey,
          mimeType: req.file.mimetype || 'application/octet-stream',
          fileExt,
          sizeBytes: req.file.size,
          status,
          errorMessage,
          pageCount: extraction?.pageCount ?? null,
          charCount: extraction?.charCount ?? 0,
          extractedText: extraction?.text ?? null,
          analysisStatus: 'NOT_ANALYZED',
        },
      });

      res.status(201).json({ samplePaper });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Get sample question paper details including text preview.
 */
samplePapersRouter.get('/sample-papers/:id', async (req, res, next) => {
  try {
    const sp = await prisma.sampleQuestionPaper.findUnique({
      where: { id: req.params.id },
    });
    if (!sp || sp.userId !== req.user.id) throw notFound('Sample paper not found');

    const preview = sp.extractedText ? sp.extractedText.slice(0, 3000) : null;
    res.json({ samplePaper: { ...sp, preview } });
  } catch (err) {
    next(err);
  }
});

/**
 * Download original sample question paper file.
 */
samplePapersRouter.get('/sample-papers/:id/file', async (req, res, next) => {
  try {
    const sp = await prisma.sampleQuestionPaper.findUnique({
      where: { id: req.params.id },
    });
    if (!sp || sp.userId !== req.user.id) throw notFound('Sample paper not found');

    const buffer = await storage.get(sp.storageKey);
    res.setHeader('Content-Type', sp.mimeType);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader(
      'Content-Disposition',
      `inline; filename*=UTF-8''${encodeURIComponent(sp.originalFilename)}`
    );
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

/**
 * Delete a sample question paper.
 */
samplePapersRouter.delete('/sample-papers/:id', async (req, res, next) => {
  try {
    const sp = await prisma.sampleQuestionPaper.findUnique({
      where: { id: req.params.id },
    });
    if (!sp || sp.userId !== req.user.id) throw notFound('Sample paper not found');

    await storage.get(sp.storageKey).then((file) => purgeOcrCache(hashBytes(file))).catch(() => {});
    await storage.delete(sp.storageKey).catch(() => {});
    await prisma.sampleQuestionPaper.delete({ where: { id: sp.id } });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * Trigger examination pattern analysis on selected sample papers.
 * Produces or updates an ExamBlueprint for the document.
 */
samplePapersRouter.post(
  '/documents/:id/sample-papers/analyze',
  aiLimiter,
  async (req, res, next) => {
    try {
      const doc = await findOwnedDocument(req);
      const schema = z.object({
        samplePaperIds: z.array(z.string().uuid()).min(1),
        blueprintTitle: z.string().optional(),
      });
      const { samplePaperIds, blueprintTitle } = schema.parse(req.body);

      const samplePapers = await prisma.sampleQuestionPaper.findMany({
        where: {
          id: { in: samplePaperIds },
          documentId: doc.id,
          userId: req.user.id,
        },
      });

      if (samplePapers.length === 0) {
        throw badRequest('No matching sample question papers found');
      }

      const readyPapers = samplePapers.filter((sp) => sp.status === 'READY' && sp.extractedText);
      if (readyPapers.length === 0) {
        throw badRequest('None of the selected sample papers have extractable text. Please ensure papers have readable text or are not scanned images.');
      }

      // Mark sample papers as ANALYZING
      await prisma.sampleQuestionPaper.updateMany({
        where: { id: { in: readyPapers.map((sp) => sp.id) } },
        data: { analysisStatus: 'ANALYZING', analysisError: null },
      });

      const cfg = await resolveAiConfig(req.user.id);
      const { blueprint: rawBlueprint, warnings, rawAnalysis } = await analyzeSamplePaperPattern({
        samplePapers: readyPapers,
        documentTitle: doc.title,
        cfg: { ...cfg, userId: req.user.id },
      });

      const validation = validateAndReconcileBlueprint(rawBlueprint);
      const bpData = validation.sanitized;

      // Update or create blueprint record
      const existingBp = await prisma.examBlueprint.findFirst({
        where: { documentId: doc.id, userId: req.user.id },
        orderBy: { updatedAt: 'desc' },
      });

      const title = blueprintTitle || bpData.title || `Blueprint — ${doc.title}`;

      let blueprintRecord = null;
      if (existingBp && !existingBp.isApproved) {
        blueprintRecord = await prisma.examBlueprint.update({
          where: { id: existingBp.id },
          data: {
            title,
            samplePaperIds: readyPapers.map((sp) => sp.id),
            totalMarks: bpData.totalMarks,
            durationMinutes: bpData.durationMinutes,
            instructions: bpData.instructions,
            sections: bpData.sections,
            difficultyProfile: bpData.difficultyProfile,
            topicDistribution: bpData.topicDistribution,
            validationStatus: validation.isValid ? (validation.warnings.length > 0 ? 'WARNING' : 'VALID') : 'INVALID',
            validationErrors: [...validation.errors, ...warnings],
          },
        });
      } else {
        const nextVersion = existingBp ? existingBp.version + 1 : 1;
        blueprintRecord = await prisma.examBlueprint.create({
          data: {
            documentId: doc.id,
            userId: req.user.id,
            title,
            version: nextVersion,
            samplePaperIds: readyPapers.map((sp) => sp.id),
            totalMarks: bpData.totalMarks,
            durationMinutes: bpData.durationMinutes,
            instructions: bpData.instructions,
            sections: bpData.sections,
            difficultyProfile: bpData.difficultyProfile,
            topicDistribution: bpData.topicDistribution,
            isApproved: false,
            isCustomized: false,
            validationStatus: validation.isValid ? (validation.warnings.length > 0 ? 'WARNING' : 'VALID') : 'INVALID',
            validationErrors: [...validation.errors, ...warnings],
          },
        });
      }

      // Mark sample papers as ANALYZED
      await prisma.sampleQuestionPaper.updateMany({
        where: { id: { in: readyPapers.map((sp) => sp.id) } },
        data: { analysisStatus: 'ANALYZED', analysisError: null },
      });

      res.json({
        blueprint: blueprintRecord,
        warnings,
      });
    } catch (err) {
      next(err);
    }
  }
);

//
