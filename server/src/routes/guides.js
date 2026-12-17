import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { notFound } from '../errors.js';
import { enqueueJob, cancelJob } from '../services/jobQueue.js';
import { PROMPT_VERSION } from '../services/studyGuide.js';

export const guidesRouter = Router();
guidesRouter.use(attachUser, requireAuth);

async function findOwnedDocument(req) {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc || doc.userId !== req.user.id) throw notFound('Document not found');
  return doc;
}

/** Guide JSON with ordered sections + questions (ownership enforced). */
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
 * Create or resume the study guide for a document. Idempotent:
 *  - an active job for the same document returns the existing guide + job;
 *  - a COMPLETED guide is returned as-is;
 *  - a FAILED/STALE guide resumes, reusing completed sections.
 */
guidesRouter.post('/documents/:id/study-guide', aiLimiter, async (req, res, next) => {
  try {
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

    // Invalidation inputs for this generation
    const sourceHash = md.contentHash;
    const converterVersion = md.converterVersion;
    const { resolveAiConfig } = await import('../services/ai/config.js');
    const activeCfg = await resolveAiConfig(req.user.id).catch(() => null);
    const settings = await prisma.settings.findUnique({ where: { userId: req.user.id } });
    const provider = activeCfg?.provider ?? settings?.aiProvider ?? 'openai';
    const model = activeCfg?.model ?? settings?.aiModel ?? '';

    const existing = await prisma.studyGuide.findUnique({ where: { documentId: doc.id } });
    const invalidSource =
      existing &&
      (existing.sourceHash !== sourceHash ||
        existing.converterVersion !== converterVersion ||
        existing.promptVersion !== PROMPT_VERSION ||
        existing.provider !== provider ||
        existing.model !== model);

    let guide = existing;
    if (existing && !invalidSource && existing.status === 'COMPLETED') {
      // Nothing to do — return the finished guide
      return res.json({ guide: await guidePayload(guide.id, req.user.id), job: null, reused: true });
    }

    if (!existing || invalidSource) {
      // Fresh guide (or source/settings changed: sections regenerate from scratch)
      if (existing) {
        await prisma.studyGuideSection.deleteMany({ where: { guideId: existing.id } });
        await prisma.studyGuideQuestion.deleteMany({ where: { guideId: existing.id } });
      }
      guide = await prisma.studyGuide.upsert({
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
    }

    // Enqueue (enqueueJob dedupes active jobs for the same document+type)
    const job = await enqueueJob({
      userId: req.user.id,
      documentId: doc.id,
      type: 'STUDY_GUIDE',
      params: { guideId: guide.id },
    });

    res.status(202).json({ guide: await guidePayload(guide.id, req.user.id), job, reused: false });
  } catch (err) {
    next(err);
  }
});

guidesRouter.get('/documents/:id/study-guide', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    const guide = await prisma.studyGuide.findUnique({ where: { documentId: doc.id } });
    if (!guide) return res.status(404).json({ error: { code: 'NO_GUIDE', message: 'No study guide yet for this document' } });

    // Attach the active job (if any) so the UI can poll a single endpoint
    const job = await prisma.generationJob.findFirst({
      where: { documentId: doc.id, type: 'STUDY_GUIDE', status: { in: ['QUEUED', 'RUNNING'] } },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ guide: await guidePayload(guide.id, req.user.id), job: job ?? null });
  } catch (err) {
    next(err);
  }
});

guidesRouter.get('/study-guides/:id', async (req, res, next) => {
  try {
    res.json({ guide: await guidePayload(req.params.id, req.user.id) });
  } catch (err) {
    next(err);
  }
});

guidesRouter.post('/study-guides/:id/cancel', async (req, res, next) => {
  try {
    const guide = await prisma.studyGuide.findUnique({ where: { id: req.params.id } });
    if (!guide || guide.userId !== req.user.id) throw notFound('Study guide not found');

    // Cancel the active job; the worker's fence aborts section generation
    const job = await prisma.generationJob.findFirst({
      where: { documentId: guide.documentId, type: 'STUDY_GUIDE', status: { in: ['QUEUED', 'RUNNING'] } },
      orderBy: { createdAt: 'desc' },
    });
    let cancelledJob = null;
    if (job) cancelledJob = await cancelJob(job.id, req.user.id);

    await prisma.studyGuide.update({
      where: { id: guide.id },
      data: { status: 'CANCELLED', errorMessage: 'Cancelled by user' },
    });
    res.json({ guide: await guidePayload(guide.id, req.user.id), job: cancelledJob });
  } catch (err) {
    next(err);
  }
});
//
