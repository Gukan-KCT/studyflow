import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { notFound, unprocessable } from '../errors.js';
import { generateSummary } from '../services/ai/tasks.js';

export const summariesRouter = Router();
summariesRouter.use(attachUser, requireAuth);

async function findOwnedDocument(req) {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc || doc.userId !== req.user.id) throw notFound('Document not found');
  return doc;
}

summariesRouter.get('/documents/:id/summaries', async (req, res, next) => {
  try {
    await findOwnedDocument(req);
    const rows = await prisma.summary.findMany({
      where: { documentId: req.params.id },
      orderBy: { createdAt: 'asc' },
    });
    const summaries = rows.map((s) => ({
      id: s.id,
      kind: s.kind,
      content: s.content,
      provider: s.provider,
      model: s.model,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      // A null content with partials means an interrupted map-reduce run:
      // expose resume progress instead of the batch internals.
      ...(s.content == null && s.partials
        ? {
            content: null,
            progress: {
              kind: s.kind,
              done: Object.keys(s.partials.batches ?? {}).length,
              total: s.partials.total ?? null,
              provider: s.partials.provider ?? null,
              model: s.partials.model ?? null,
            },
          }
        : {}),
    }));
    res.json({ summaries });
  } catch (err) {
    next(err);
  }
});

summariesRouter.post('/documents/:id/summaries/generate', aiLimiter, async (req, res, next) => {
  try {
    await findOwnedDocument(req);
    const { kind } = z.object({ kind: z.enum(['COMPACT', 'DETAILED']) }).parse(req.body ?? {});
    try {
      const summary = await generateSummary({ userId: req.user.id, documentId: req.params.id, kind });
      res.json({ summary });
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('This document')) {
        throw unprocessable(err.message);
      }
      if (err instanceof Error && err.message.includes('not configured yet')) {
        throw unprocessable(err.message);
      }
      if (err instanceof Error && err.message.includes('empty summary')) {
        throw unprocessable(err.message);
      }
      throw err;
    }
  } catch (err) {
    next(err);
  }
});
