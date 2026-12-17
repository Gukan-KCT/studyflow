import { describe, it, expect, beforeAll, afterAll } from 'vitest';

process.env.APP_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.JWT_SECRET = 'test-jwt-secret-1234567890';
process.env.NODE_ENV = 'test';

const { encryptSecret, decryptSecret, secretHint } = await import('../src/services/crypto.js');

describe('secret encryption (AES-256-GCM)', () => {
  it('round-trips a secret without leaking it in the ciphertext', () => {
    const secret = 'sk-test-abcdef123456';
    const enc = encryptSecret(secret);
    expect(enc).not.toContain(secret);
    expect(enc.startsWith('v1:')).toBe(true);
    expect(decryptSecret(enc)).toBe(secret);
  });

  it('produces unique ciphertexts per call (random IV)', () => {
    expect(encryptSecret('same')).not.toBe(encryptSecret('same'));
  });

  it('rejects tampered ciphertext (authenticity)', () => {
    const enc = encryptSecret('important');
    const parts = enc.split(':');
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('AA') ? 'BB' : 'AA');
    expect(() => decryptSecret(parts.join(':'))).toThrow();
  });

  it('rejects ciphertext encrypted with a different key', async () => {
    const enc = encryptSecret('important');
    const { config } = await import('../src/config.js');
    const original = config.encryptionKey;
    config.encryptionKey = 'b'.repeat(64);
    expect(() => decryptSecret(enc)).toThrow(/differs from the one used when saving/);
    config.encryptionKey = original;
  });

  it('secretHint exposes only the last 4 characters', () => {
    expect(secretHint('sk-1234567890abcdef')).toBe('…cdef');
  });
});
//
