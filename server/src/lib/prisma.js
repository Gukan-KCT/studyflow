import { PrismaClient } from '@prisma/client';
import { logger } from '../logger.js';

const globalForPrisma = globalThis;

export const prisma =
  globalForPrisma.__studyflowPrisma ??
  new PrismaClient({
    log: [
      { emit: 'event', level: 'error' },
      { emit: 'event', level: 'warn' },
    ],
  });

if (!globalForPrisma.__studyflowPrisma) {
  globalForPrisma.__studyflowPrisma = prisma;
  prisma.$on('error', (e) => logger.error('prisma error', { message: e.message }));
  prisma.$on('warn', (e) => logger.warn('prisma warning', { message: e.message }));
}

export async function waitForDatabase(maxAttempts = 30, delayMs = 1000) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return;
    } catch (err) {
      if (attempt === maxAttempts) throw err;
      logger.warn(`database not ready (attempt ${attempt}/${maxAttempts}), retrying…`, { error: err.message });
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}
//
