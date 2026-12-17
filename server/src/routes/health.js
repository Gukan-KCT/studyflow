import { Router } from 'express';
import { prisma } from '../lib/prisma.js';

export const healthRouter = Router();

healthRouter.get('/health', async (_req, res, next) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ ok: true, service: 'studyflow-api', db: 'up', time: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});
//
