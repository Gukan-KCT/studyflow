import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { AppError } from '../errors.js';

const ALGO = 'aes-256-gcm';
const VERSION = 'v1';

function key() {
  return Buffer.from(config.encryptionKey, 'hex');
}

/**
 * Authenticated encryption (AES-256-GCM) for secrets at rest, e.g. AI API keys.
 * The master key comes from APP_ENCRYPTION_KEY (env / secret manager in prod).
 * Format: v1:<iv b64url>:<authTag b64url>:<ciphertext b64url>
 */
export function encryptSecret(plaintext) {
  if (!config.encryptionKey) {
    throw new AppError(500, 'Encryption key not configured; cannot store secrets');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), enc.toString('base64url')].join(':');
}

export function decryptSecret(payload) {
  const [version, ivB64, tagB64, dataB64] = String(payload).split(':');
  if (version !== VERSION || !ivB64 || !tagB64 || !dataB64) {
    throw new AppError(500, 'Stored secret is malformed or was written with a different format');
  }
  if (!config.encryptionKey) {
    throw new AppError(500, 'Encryption key not configured; cannot read stored secrets');
  }
  try {
    const decipher = createDecipheriv(ALGO, key(), Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    throw new AppError(500, 'Cannot decrypt stored secret — APP_ENCRYPTION_KEY differs from the one used when saving');
  }
}

/** Masked hint for UI display: never returns the secret itself. */
export function secretHint(plaintext) {
  const tail = plaintext.slice(-4);
  return `…${tail}`;
}
//
