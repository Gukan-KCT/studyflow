import jwt from 'jsonwebtoken';
import { prisma } from '../lib/prisma.js';
import { config } from '../config.js';
import { unauthorized } from '../errors.js';

export const COOKIE_NAME = 'sf_session';

export function issueSessionToken(user) {
  return jwt.sign({ sub: user.id, email: user.email }, config.jwtSecret, {
    expiresIn: '7d',
    issuer: 'studyflow',
  });
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}

/** Attaches req.user when a valid session cookie is present; never throws. */
export async function attachUser(req, _res, next) {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) return next();
  try {
    const payload = jwt.verify(token, config.jwtSecret, { issuer: 'studyflow' });
    const found = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, name: true, createdAt: true, passwordChangedAt: true },
    });
    if (found) {
      const { passwordChangedAt, ...user } = found;
      // A session from before the last password reset no longer counts
      const stale = passwordChangedAt && payload.iat < Math.floor(new Date(passwordChangedAt).getTime() / 1000);
      if (!stale) req.user = user;
    }
  } catch {
    // invalid/expired token — treated as anonymous
  }
  next();
}

/** Hard gate for routes that require an authenticated owner. */
export function requireAuth(req, _res, next) {
  if (!req.user) return next(unauthorized());
  next();
}
//
