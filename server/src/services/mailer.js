import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import nodemailer from 'nodemailer';
import { config } from '../config.js';

/**
 * Outgoing email. With SMTP_HOST set, mail goes out through that server.
 * Without it, outside production, each message is written as an .eml file to
 * <STORAGE_LOCAL_PATH>/dev-mail so the flow can be tried locally. Message bodies
 * (which can hold one-time links) are never written to the console or logs.
 */
let smtp;

export const mailConfigured = () => Boolean(config.mail.host);
export const devOutboxDir = () => path.resolve(config.storage.localPath, 'dev-mail');

function smtpTransport() {
  if (!smtp) {
    const { host, port, secure, user, pass } = config.mail;
    smtp = nodemailer.createTransport({
      host,
      port,
      secure,
      ...(user ? { auth: { user, pass } } : {}),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }
  return smtp;
}

/** Sends one message. Resolves to where it went: { via: 'smtp' } or { via: 'outbox', file }. */
export async function sendMail({ to, subject, text, html }) {
  const message = { from: config.mail.from, to, subject, text, html };
  if (mailConfigured()) {
    await smtpTransport().sendMail(message);
    return { via: 'smtp' };
  }
  if (config.isProd) throw new Error('Email is not configured: set SMTP_HOST (and SMTP_USER / SMTP_PASS) to send mail');

  const built = await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' }).sendMail(message);
  const dir = devOutboxDir();
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}.eml`);
  await fs.writeFile(file, built.message, { mode: 0o600 });
  return { via: 'outbox', file };
}
