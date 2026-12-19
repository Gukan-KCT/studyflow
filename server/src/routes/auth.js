import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth, issueSessionToken, sessionCookieOptions, COOKIE_NAME } from '../middleware/auth.js';
import { authLimiter, passwordResetLimiter, passwordResetRequestLimiter } from '../middleware/rateLimit.js';
import { unauthorized, conflict, badRequest } from '../errors.js';
import { OnboardingSchema, cleanOnboarding, mergeOnboarding } from '../services/onboarding.js';
import { logger } from '../logger.js';
import { NewPasswordSchema, hashPassword, verifyPassword } from '../services/auth/passwords.js';
import { checkResetToken, requestPasswordReset, resetPassword } from '../services/auth/passwordReset.js';

export const authRouter = Router();
authRouter.use(attachUser);

const EmailSchema = z.string().trim().toLowerCase().email('Enter a valid email').max(320);

const CredentialsSchema = z.object({
  email: EmailSchema,
  password: NewPasswordSchema,
});

const RegisterSchema = CredentialsSchema.extend({
  name: z.string().trim().min(1).max(80).optional(),
});

function sanitizeUser(user) {
  return { id: user.id, email: user.email, name: user.name, createdAt: user.createdAt };
}

authRouter.post('/auth/register', authLimiter, async (req, res, next) => {
  try {
    const data = RegisterSchema.parse(req.body);
    const existing = await prisma.user.findUnique({ where: { email: data.email } });
    if (existing) return next(conflict('An account with this email already exists'));
    const passwordHash = await hashPassword(data.password);
    const user = await prisma.user.create({
      data: { email: data.email, passwordHash, name: data.name },
    });
    res.cookie(COOKIE_NAME, issueSessionToken(user), sessionCookieOptions())
      .status(201)
      .json({ user: sanitizeUser(user) });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/auth/login', authLimiter, async (req, res, next) => {
  try {
    const data = CredentialsSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: data.email } });
    if (!user || !(await verifyPassword(data.password, user.passwordHash))) {
      return next(unauthorized('Invalid email or password'));
    }
    res.cookie(COOKIE_NAME, issueSessionToken(user), sessionCookieOptions())
      .json({ user: sanitizeUser(user) });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/auth/logout', (req, res) => {
  res.clearCookie(COOKIE_NAME, { ...sessionCookieOptions(), maxAge: undefined })
    .json({ ok: true });
});

authRouter.get('/auth/me', requireAuth, async (req, res, next) => {
  try {
    // The guide's progress rides along with the request every page load makes anyway
    const row = await prisma.user.findUnique({ where: { id: req.user.id }, select: { onboarding: true } });
    res.json({ user: { ...req.user, onboarding: cleanOnboarding(row?.onboarding) } });
  } catch (err) {
    next(err);
  }
});

/** Save how far the first-run guide got. Merged with what is stored, never replacing it. */
authRouter.put('/auth/onboarding', requireAuth, async (req, res, next) => {
  try {
    const incoming = OnboardingSchema.parse(req.body ?? {});
    const row = await prisma.user.findUnique({ where: { id: req.user.id }, select: { onboarding: true } });
    const onboarding = mergeOnboarding(cleanOnboarding(row?.onboarding), incoming);
    await prisma.user.update({ where: { id: req.user.id }, data: { onboarding } });
    res.json({ onboarding });
  } catch (err) {
    next(err);
  }
});

/** Change password: requires current password. */
authRouter.post('/auth/password', requireAuth, authLimiter, async (req, res, next) => {
  try {
    const data = z.object({ current: z.string().min(1), next: NewPasswordSchema }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || !(await verifyPassword(data.current, user.passwordHash))) {
      return next(badRequest('Current password is incorrect'));
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(data.next) },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
//

/* ── Forgot password ──────────────────────────────────────────────────────
 * 1. POST /auth/forgot-password { email }  → always the same answer.
 * 2. The email holds /reset-password#token=…; the page checks it with
 *    POST /auth/reset-password/check { token }.
 * 3. POST /auth/reset-password { token, password } sets the new password.
 * Tokens travel only in request bodies, never in URLs, and are never logged.
 */
export const RESET_REQUESTED_MESSAGE =
  'If an account exists for that email, we have sent a link to reset its password. Check your inbox and spam folder.';

const ResetTokenSchema = z.string().min(1, 'Reset link is missing its token').max(100);

authRouter.post('/auth/forgot-password', passwordResetRequestLimiter, async (req, res, next) => {
  try {
    const { email } = z.object({ email: EmailSchema }).parse(req.body ?? {});
    // Answer before looking anything up, so neither the reply nor how long it
    // takes says whether the address has an account.
    res.status(202).json({ ok: true, message: RESET_REQUESTED_MESSAGE });
    requestPasswordReset(email)
      .then((r) => { if (r.outcome === 'sent' && r.via === 'outbox') logger.info('password reset email written to the dev outbox (SMTP_HOST not set)'); })
      .catch((err) => logger.error('password reset email failed', { code: err?.code, message: err?.message }));
  } catch (err) {
    next(err);
  }
});

authRouter.post('/auth/reset-password/check', passwordResetLimiter, async (req, res, next) => {
  try {
    const { token } = z.object({ token: ResetTokenSchema }).parse(req.body ?? {});
    const record = await checkResetToken(token);
    res.json({ ok: true, expiresAt: record.expiresAt });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/auth/reset-password', passwordResetLimiter, async (req, res, next) => {
  try {
    const data = z.object({ token: ResetTokenSchema, password: NewPasswordSchema }).parse(req.body ?? {});
    await resetPassword(data.token, data.password);
    // Any session cookie this browser had belongs to the old password
    res.clearCookie(COOKIE_NAME, { ...sessionCookieOptions(), maxAge: undefined })
      .json({ ok: true, message: 'Your password has been reset. You can now sign in with your new password.' });
  } catch (err) {
    next(err);
  }
});
