import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config.js';
import { devOutboxDir, mailConfigured, sendMail } from '../src/services/mailer.js';

const saved = { localPath: config.storage.localPath, host: config.mail.host, isProd: config.isProd };
afterEach(() => {
  config.storage.localPath = saved.localPath;
  config.mail.host = saved.host;
  config.isProd = saved.isProd;
});

describe('mailer', () => {
  it('without SMTP in development, writes the message to the dev outbox instead of sending it', async () => {
    config.storage.localPath = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-mail-'));
    config.mail.host = undefined;
    expect(mailConfigured()).toBe(false);
    const out = await sendMail({ to: 'ada@example.com', subject: 'Reset your StudyFlow password', text: 'link: http://x/reset-password#token=abc', html: '<p>hi</p>' });
    expect(out.via).toBe('outbox');
    expect(path.dirname(out.file)).toBe(devOutboxDir());
    const eml = await fs.readFile(out.file, 'utf8');
    expect(eml).toMatch(/^To: ada@example\.com$/m);
    expect(eml).toMatch(/^Subject: Reset your StudyFlow password$/m);
    expect(eml).toContain('reset-password#token=abc');
    await fs.rm(config.storage.localPath, { recursive: true, force: true });
  });

  it('in production without SMTP it refuses rather than pretending the email went out', async () => {
    config.mail.host = undefined;
    config.isProd = true;
    await expect(sendMail({ to: 'a@b.co', subject: 's', text: 't' })).rejects.toThrow(/SMTP_HOST/);
  });
});
