import { ZodError } from 'zod';
import { Prisma } from '@prisma/client';
import { logger } from '../logger.js';
import { AppError } from '../errors.js';

export function notFoundHandler(_req, res) {
  res.status(404).json({ error: { message: 'Route not found' } });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (err instanceof ZodError) {
    const issues = err.issues.map((i) => ({
      path: i.path.join('.') || 'body',
      message: i.message,
    }));
    return res.status(400).json({ error: { message: 'Validation failed', issues } });
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      return res.status(409).json({ error: { message: 'A record with these values already exists' } });
    }
    if (err.code === 'P2025') {
      return res.status(404).json({ error: { message: 'Record not found' } });
    }
  }

  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { message: err.message, ...(err.details ? { details: err.details } : {}) } });
  }

  if (err?.type === 'entity.too.large' || err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: { message: 'Upload too large' } });
  }

  if (err?.name === 'MulterError') {
    const messages = {
      LIMIT_UNEXPECTED_FILE: 'Unexpected file field — use "file"',
      LIMIT_FILE_COUNT: 'Only one file can be uploaded at a time',
    };
    return res
      .status(400)
      .json({ error: { message: messages[err.code] ?? `Upload failed: ${err.code}` } });
  }

  const errorId = crypto.randomUUID();
  logger.error('unhandled error', { errorId, path: req.path, message: err?.message, stack: err?.stack });
  res.status(500).json({ error: { message: 'Internal server error', errorId } });
}
