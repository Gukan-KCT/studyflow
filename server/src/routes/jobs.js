import { Router } from 'express';
import { z } from 'zod';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { getJob, listJobs, cancelJob } from '../services/jobQueue.js';
import { registerJobSubscriber, hydrateJobSnapshot } from '../services/jobStream.js';

export const jobsRouter = Router();
jobsRouter.use(attachUser, requireAuth);

jobsRouter.get('/jobs', async (req, res, next) => {
  try {
    const query = z
      .object({
        documentId: z.string().uuid().optional(),
        type: z.enum(['SUMMARY_COMPACT', 'SUMMARY_DETAILED', 'FLASHCARDS', 'QUIZ', 'STUDY_GUIDE', 'DOCUMENT_PROCESSING']).optional(),
        active: z
          .string()
          .optional()
          .transform((v) => v === 'true' || v === '1'),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      })
      .parse(req.query);

    const jobs = await listJobs(req.user.id, {
      documentId: query.documentId,
      type: query.type,
      activeOnly: query.active,
      limit: query.limit,
    });

    res.json({ jobs });
  } catch (err) {
    next(err);
  }
});

jobsRouter.get('/jobs/:id', async (req, res, next) => {
  try {
    const job = await getJob(req.params.id, req.user.id);
    res.json({ job });
  } catch (err) {
    next(err);
  }
});

jobsRouter.get('/jobs/:id/stream', async (req, res, next) => {
  try {
    const job = await getJob(req.params.id, req.user.id);
    hydrateJobSnapshot(job);
    registerJobSubscriber(job.id, res, req);
  } catch (err) {
    next(err);
  }
});

jobsRouter.post('/jobs/:id/cancel', async (req, res, next) => {
  try {
    const job = await cancelJob(req.params.id, req.user.id);
    res.json({ job });
  } catch (err) {
    next(err);
  }
});
//
