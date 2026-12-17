import rateLimit from 'express-rate-limit';
import { config } from '../config.js';

const skip = () => config.isTest;

const base = {
  skip,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: { message: 'Too many requests. Please slow down and retry shortly.' } },
};

/** Light global limiter. Skips long-lived SSE streaming connections so real-time token delivery is not throttled. */
export const globalLimiter = rateLimit({
  ...base,
  windowMs: 60_000,
  limit: 600,
  skip: (req) => config.isTest || req.path?.endsWith('/stream') || req.originalUrl?.includes('/stream'),
});

/** Stricter limiter for credential endpoints. */
export const authLimiter = rateLimit({ ...base, windowMs: 15 * 60_000, limit: 20 });

/** Expensive AI generation endpoints (summaries, flashcards, quizzes, chat). */
export const aiLimiter = rateLimit({ ...base, windowMs: 15 * 60_000, limit: 60 });

/** File uploads. */
export const uploadLimiter = rateLimit({ ...base, windowMs: 60 * 60_000, limit: 30 });

/** Public shared quiz viewing. */
export const sharedQuizLimiter = rateLimit({ ...base, windowMs: 60_000, limit: 120 });

/** Public shared quiz start & submission (protects short-answer AI grading from abuse). */
export const sharedSubmitLimiter = rateLimit({ ...base, windowMs: 15 * 60_000, limit: 30 });

//
