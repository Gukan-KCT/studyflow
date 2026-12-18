import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth, issueSessionToken, sessionCookieOptions, COOKIE_NAME } from '../middleware/auth.js';
import { authLimiter } from '../middleware/rateLimit.js';
import { unauthorized, conflict, badRequest } from '../errors.js';
import { OnboardingSchema, cleanOnboarding, mergeOnboarding } from '../services/onboarding.js';

export const authRouter = Router();
authRouter.use(attachUser);

const CredentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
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
    const passwordHash = await bcrypt.hash(data.password, 12);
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
    if (!user || !(await bcrypt.compare(data.password, user.passwordHash))) {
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
    const data = z.object({ current: z.string().min(1), next: z.string().min(8).max(200) }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || !(await bcrypt.compare(data.current, user.passwordHash))) {
      return next(badRequest('Current password is incorrect'));
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await bcrypt.hash(data.next, 12) },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
//
