import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '../../lib/prisma.js';
import { config } from '../../config.js';
import { AppError } from '../../errors.js';
import { sendMail } from '../mailer.js';
import { hashPassword } from './passwords.js';

/**
 * "Forgot password" links.
 *
 * - The token is 32 random bytes (base64url, 43 characters). Only its SHA-256 hash
 *   is stored, so the database alone cannot be used to reset a password.
 * - A link works once, until it expires (PASSWORD_RESET_TTL_MINUTES, default 30).
 *   Asking for a new link retires the older unused ones.
 * - The link carries the token after "#", so it is never sent to any server in a
 *   request line or Referer header; the page posts it in a request body instead.
 */
export const TOKEN_BYTES = 32;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
/** Per account: one new link a minute and at most three an hour, on top of the per-address limiter. */
export const MIN_GAP_MS = 60_000;
export const MAX_PER_HOUR = 3;
/** Used and expired links are kept this long, so an old link can still say "already used". */
const KEEP_MS = 24 * 60 * 60_000;

export const hashResetToken = (token) => createHash('sha256').update(token).digest('hex');

export function newResetToken() {
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  return { token, tokenHash: hashResetToken(token) };
}

export const resetLink = (token) => `${config.appUrl.replace(/\/+$/, '')}/reset-password#token=${token}`;

/** Why a link cannot be used. The reason is shown only to whoever holds the link. */
const LINK_ERRORS = {
  invalid: 'This password reset link is not valid. Please ask for a new one.',
  expired: 'This password reset link has expired. Please ask for a new one.',
  used: 'This password reset link has already been used. Please ask for a new one if you still need it.',
};
export class ResetLinkError extends AppError {
  constructor(reason) {
    super(400, LINK_ERRORS[reason], { reason });
    this.reason = reason;
  }
}

function emailFor(user, token, ttlMs) {
  const link = resetLink(token);
  const minutes = Math.round(ttlMs / 60_000);
  const hello = user.name ? `Hi ${user.name},` : 'Hi,';
  const text = [
    hello,
    '',
    'Someone asked to reset the password for your StudyFlow account.',
    `Open this link to choose a new password. It works once and expires in ${minutes} minutes:`,
    '',
    link,
    '',
    'If you did not ask for this, you can ignore this email: your password stays the same.',
  ].join('\n');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = `<!doctype html><html><body style="margin:0;background:#0a0b10;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#e2e8f0">
<div style="max-width:480px;margin:0 auto;padding:32px 24px">
<p style="font-size:18px;font-weight:700;color:#fff;margin:0 0 16px">StudyFlow</p>
<p style="margin:0 0 12px">${esc(hello)}</p>
<p style="margin:0 0 20px;line-height:1.5">Someone asked to reset the password for your StudyFlow account. This link works once and expires in ${minutes} minutes.</p>
<p style="margin:0 0 24px"><a href="${esc(link)}" style="display:inline-block;background:#b5d77a;color:#000;font-weight:600;text-decoration:none;padding:12px 20px;border-radius:12px">Reset my password</a></p>
<p style="margin:0 0 8px;font-size:13px;color:#94a3b8">If you did not ask for this, ignore this email: your password stays the same.</p>
</div></body></html>`;
  return { to: user.email, subject: 'Reset your StudyFlow password', text, html };
}

/**
 * Starts a reset for this address, if it belongs to an account and the account has
 * not asked too often. Says nothing to the caller about which: the route answers
 * every request with the same message.
 */
export async function requestPasswordReset(email, { now = new Date(), send = sendMail } = {}) {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, name: true } });
  if (!user) return { outcome: 'no_account' };

  const recent = await prisma.passwordResetToken.findMany({
    where: { userId: user.id, createdAt: { gte: new Date(now.getTime() - 60 * 60_000) } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  if (recent.length >= MAX_PER_HOUR || (recent[0] && now.getTime() - recent[0].createdAt.getTime() < MIN_GAP_MS)) {
    return { outcome: 'throttled' };
  }

  const { token, tokenHash } = newResetToken();
  const ttl = config.passwordResetTtlMs;
  await prisma.$transaction([
    // Only the newest link works; old used or expired ones are cleaned up after a day
    prisma.passwordResetToken.deleteMany({
      where: { userId: user.id, OR: [{ usedAt: null }, { createdAt: { lt: new Date(now.getTime() - KEEP_MS) } }] },
    }),
    prisma.passwordResetToken.create({ data: { userId: user.id, tokenHash, expiresAt: new Date(now.getTime() + ttl) } }),
  ]);
  const sent = await send(emailFor(user, token, ttl));
  return { outcome: 'sent', via: sent?.via };
}

/** The stored link for this token, if it can still be used; otherwise a ResetLinkError. */
export async function checkResetToken(token, { now = new Date() } = {}) {
  if (typeof token !== 'string' || !TOKEN_SHAPE.test(token)) throw new ResetLinkError('invalid');
  const record = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: hashResetToken(token) },
    select: { id: true, userId: true, expiresAt: true, usedAt: true },
  });
  if (!record) throw new ResetLinkError('invalid');
  if (record.usedAt) throw new ResetLinkError('used');
  if (record.expiresAt.getTime() <= now.getTime()) throw new ResetLinkError('expired');
  return record;
}

/**
 * Sets a new password with a reset link. The link is claimed and the password
 * changed in one transaction, so two requests racing with the same link cannot
 * both succeed. Sign-in sessions issued before now stop working.
 */
export async function resetPassword(token, password, { now = new Date() } = {}) {
  const record = await checkResetToken(token, { now });
  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.passwordResetToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) throw new ResetLinkError('used');
    await tx.user.update({ where: { id: record.userId }, data: { passwordHash, passwordChangedAt: now } });
    await tx.passwordResetToken.deleteMany({ where: { userId: record.userId, usedAt: null } });
  });
  return { userId: record.userId };
}
