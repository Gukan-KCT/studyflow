import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { config } from '../config.js';

const skip = () => config.isTest;

function envPositiveInt(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function userOrIpKey(req) {
  if (req.user?.id) return `user:${req.user.id}`;
  return ipKeyGenerator(req.ip ?? '127.0.0.1');
}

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

/** Forgot-password requests: a few per address per 15 minutes, so the form cannot be used to flood inboxes. */
export const passwordResetRequestLimiter = rateLimit({
  ...base,
  windowMs: 15 * 60_000,
  limit: 5,
  message: { error: { message: 'Too many password reset requests. Please wait a few minutes and try again.' } },
});

/** Checking and using reset links. */
export const passwordResetLimiter = rateLimit({ ...base, windowMs: 15 * 60_000, limit: 20 });

/** Stricter limiter for credential endpoints. */
export const authLimiter = rateLimit({ ...base, windowMs: 15 * 60_000, limit: 20 });

/** Expensive AI generation endpoints (summaries, flashcards, quizzes, chat). */
export const aiLimiter = rateLimit({ ...base, windowMs: 15 * 60_000, limit: 60 });

/**
 * Per-user limiters for the Floating AI Personal Assistant chat.
 * Keyed by authenticated userId so students behind shared campus/Wi-Fi NATs
 * do not throttle each other, while still protecting against rapid client loops.
 * Does not change `aiLimiter` for any other AI feature.
 */
export function createAssistantLimiters({
  burstLimit = envPositiveInt('ASSISTANT_RATE_LIMIT_PER_MIN', 12),
  windowLimit = envPositiveInt('ASSISTANT_RATE_LIMIT_PER_15M', 60),
  skipFn = skip,
} = {}) {
  const shared = {
    ...base,
    skip: skipFn,
    keyGenerator: userOrIpKey,
    message: { error: { message: 'You are sending assistant messages too quickly. Please pause briefly and try again.' } },
  };
  return [
    rateLimit({ ...shared, windowMs: 60_000, limit: burstLimit }),
    rateLimit({ ...shared, windowMs: 15 * 60_000, limit: windowLimit }),
  ];
}

export const assistantLimiter = createAssistantLimiters();

/** File uploads. */
export const uploadLimiter = rateLimit({ ...base, windowMs: 60 * 60_000, limit: 30 });

/** Public shared quiz viewing. */
export const sharedQuizLimiter = rateLimit({ ...base, windowMs: 60_000, limit: 120 });

/** Public shared quiz start & submission (protects short-answer AI grading from abuse). */
export const sharedSubmitLimiter = rateLimit({ ...base, windowMs: 15 * 60_000, limit: 30 });

//
