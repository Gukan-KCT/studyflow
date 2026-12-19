import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { notFound, conflict } from '../errors.js';
import { enqueueJob, cancelJob, publicJob } from '../services/jobQueue.js';
import { PROMPT_VERSION } from '../services/studyGuide.js';
import { resolveAiConfig } from '../services/ai/config.js';

export const guidesRouter = Router();
guidesRouter.use(attachUser, requireAuth);

async function findOwnedDocument(req) {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc || doc.userId !== req.user.id) throw notFound('Document not found');
  return doc;
}

/** Guide JSON with ordered sections + questions + version freshness flags. */
async function guidePayload(guideId, userId) {
  const guide = await prisma.studyGuide.findUnique({
    where: { id: guideId },
    include: {
      document: { select: { id: true, title: true, status: true } },
      sections: { orderBy: { idx: 'asc' } },
      questions: { orderBy: { idx: 'asc' } },
    },
  });
  if (!guide || guide.userId !== userId) throw notFound('Study guide not found');
  return guide;
}

/**
 * Compute non-throwing version/source freshness metadata for client display.
 * Does not delete or mutate existing guide data.
 */
async function guideVersionMeta(guide) {
  const outdated = Boolean(guide && guide.promptVersion !== PROMPT_VERSION);
  let sourceChanged = false;
  if (guide?.documentId && typeof prisma.documentMarkdown?.findUnique === 'function') {
    const md = await prisma.documentMarkdown.findUnique({ where: { documentId: guide.documentId } }).catch(() => null);
    if (md && md.status === 'READY') {
      sourceChanged = guide.sourceHash !== md.contentHash || guide.converterVersion !== md.converterVersion;
    }
  }
  return {
    outdated,
    sourceChanged,
    requiresRegeneration: Boolean(outdated || sourceChanged),
    currentPromptVersion: PROMPT_VERSION,
  };
}

const generateBodySchema = z.object({
  force: z.boolean().optional().default(false),
});

/**
 * Create, resume, or explicitly regenerate (`force: true`) the study guide for
 * a document. Never deletes sections/questions while another job is active.
 */
guidesRouter.post('/documents/:id/study-guide', aiLimiter, async (req, res, next) => {
  try {
    const { force } = generateBodySchema.parse(req.body ?? {});
    const doc = await findOwnedDocument(req);
    if (doc.status === 'NEEDS_OCR') {
      return res.status(422).json({
        error: { message: 'This document is a scanned PDF without extractable text — OCR is not available, so a study guide cannot be generated' },
      });
    }
    if (doc.status !== 'READY') {
      return res.status(422).json({ error: { message: 'Document has not finished processing yet — try again in a moment' } });
    }

    // Markdown representation: prepare on demand if missing (local, no AI,
    // idempotent) — documents processed before this pipeline get covered too.
    let md = await prisma.documentMarkdown.findUnique({ where: { documentId: doc.id } });
    if (!md || md.status !== 'READY') {
      try {
        const { prepareDocumentMarkdown } = await import('../services/markdownPrep.js');
        md = (await prepareDocumentMarkdown(doc.id)).row;
      } catch (err) {
        return res.status(422).json({ error: { message: `Could not prepare Markdown for this document: ${err.message}` } });
      }
    }

    // Resolve AI config honestly — surface clear 400 errors instead of enqueueing a doomed job.
    const activeCfg = await resolveAiConfig(req.user.id);
    const sourceHash = md.contentHash;
    const converterVersion = md.converterVersion;
    const provider = activeCfg.provider;
    const model = activeCfg.model;

    const existing = await prisma.studyGuide.findUnique({ where: { documentId: doc.id } });
    const invalidSource =
      existing &&
      (existing.sourceHash !== sourceHash ||
        existing.converterVersion !== converterVersion ||
        existing.promptVersion !== PROMPT_VERSION ||
        existing.provider !== provider ||
        existing.model !== model);

    // Check for any active job BEFORE touching existing sections or questions.
    const activeJob = await prisma.generationJob.findFirst({
      where: {
        userId: req.user.id,
        documentId: doc.id,
        type: 'STUDY_GUIDE',
        status: { in: ['QUEUED', 'RUNNING'] },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (activeJob) {
      if (force) {
        await cancelJob(activeJob.id, req.user.id);
      } else if (invalidSource) {
        throw conflict(
          'A study guide generation is already running for this document. Cancel it or wait for it to finish before regenerating with updated source or AI settings.'
        );
      } else {
        return res.status(202).json({
          guide: existing ? await guidePayload(existing.id, req.user.id) : null,
          job: publicJob(activeJob),
          reused: true,
        });
      }
    }

    if (existing && !invalidSource && existing.status === 'COMPLETED' && !force) {
      return res.json({ guide: await guidePayload(existing.id, req.user.id), job: null, reused: true });
    }

    let guide = existing;
    if (!existing || invalidSource || force) {
      const resetGuide = async (tx) => {
        const concurrent = await tx.generationJob.findFirst({
          where: {
            userId: req.user.id,
            documentId: doc.id,
            type: 'STUDY_GUIDE',
            status: { in: ['QUEUED', 'RUNNING'] },
          },
          select: { id: true },
        });
        if (concurrent) {
          throw conflict('A study guide generation is already running for this document.');
        }
        if (existing) {
          await tx.studyGuideSection.deleteMany({ where: { guideId: existing.id } });
          await tx.studyGuideQuestion.deleteMany({ where: { guideId: existing.id } });
        }
        return tx.studyGuide.upsert({
          where: { documentId: doc.id },
          create: {
            documentId: doc.id, userId: req.user.id, sourceHash, converterVersion,
            promptVersion: PROMPT_VERSION, provider, model, status: 'PENDING',
          },
          update: {
            sourceHash, converterVersion, promptVersion: PROMPT_VERSION, provider, model,
            status: 'PENDING', errorMessage: null,
          },
        });
      };

      guide = typeof prisma.$transaction === 'function'
        ? await prisma.$transaction(resetGuide)
        : await resetGuide(prisma);
    }

    // Enqueue (enqueueJob dedupes active jobs for the same document+type and returns publicJob)
    const job = await enqueueJob({
      userId: req.user.id,
      documentId: doc.id,
      type: 'STUDY_GUIDE',
      params: { guideId: guide.id },
    });

    res.status(202).json({ guide: await guidePayload(guide.id, req.user.id), job: publicJob(job), reused: false });
  } catch (err) {
    next(err);
  }
});

guidesRouter.get('/documents/:id/study-guide', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    const guide = await prisma.studyGuide.findUnique({ where: { documentId: doc.id } });
    if (!guide) return res.status(404).json({ error: { code: 'NO_GUIDE', message: 'No study guide yet for this document' } });

    // Attach the active job (if any) and freshness flags so the UI can distinguish
    // current-version resume from outdated-version replacement cleanly.
    const job = await prisma.generationJob.findFirst({
      where: { documentId: doc.id, type: 'STUDY_GUIDE', status: { in: ['QUEUED', 'RUNNING'] } },
      orderBy: { createdAt: 'desc' },
    });
    const payload = await guidePayload(guide.id, req.user.id);
    const meta = await guideVersionMeta(payload);
    res.json({ guide: payload, job: job ? publicJob(job) : null, ...meta });
  } catch (err) {
    next(err);
  }
});

guidesRouter.get('/study-guides/:id', async (req, res, next) => {
  try {
    const payload = await guidePayload(req.params.id, req.user.id);
    const meta = await guideVersionMeta(payload);
    res.json({ guide: payload, ...meta });
  } catch (err) {
    next(err);
  }
});

guidesRouter.post('/study-guides/:id/cancel', async (req, res, next) => {
  try {
    const guide = await prisma.studyGuide.findUnique({ where: { id: req.params.id } });
    if (!guide || guide.userId !== req.user.id) throw notFound('Study guide not found');

    // Never overwrite a successfully COMPLETED guide with CANCELLED.
    if (guide.status === 'COMPLETED') {
      return res.json({ guide: await guidePayload(guide.id, req.user.id), job: null });
    }

    // Cancel the active job; the worker's jobId fence aborts section generation.
    const job = await prisma.generationJob.findFirst({
      where: { documentId: guide.documentId, type: 'STUDY_GUIDE', status: { in: ['QUEUED', 'RUNNING'] } },
      orderBy: { createdAt: 'desc' },
    });
    let cancelledJob = null;
    if (job) cancelledJob = await cancelJob(job.id, req.user.id);

    // Only transition to CANCELLED if the guide has not already completed concurrently.
    if (cancelledJob?.status !== 'COMPLETED') {
      if (typeof prisma.studyGuide.updateMany === 'function') {
        await prisma.studyGuide.updateMany({
          where: { id: guide.id, status: { in: ['PENDING', 'GENERATING'] } },
          data: { status: 'CANCELLED', errorMessage: 'Cancelled by user' },
        });
      } else {
        await prisma.studyGuide.update({
          where: { id: guide.id },
          data: { status: 'CANCELLED', errorMessage: 'Cancelled by user' },
        });
      }
    }
    res.json({
      guide: await guidePayload(guide.id, req.user.id),
      job: cancelledJob ? publicJob(cancelledJob) : null,
    });
  } catch (err) {
    next(err);
  }
});
//
