import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { encryptSecret, secretHint } from '../services/crypto.js';
import { resolveAiConfig, AI_PROVIDERS } from '../services/ai/config.js';
import { chatCompletion } from '../services/ai/provider.js';
import { badRequest } from '../errors.js';

export const settingsRouter = Router();
settingsRouter.use(attachUser, requireAuth);

const SaveSchema = z.object({
  aiProvider: z.enum(AI_PROVIDERS),
  aiModel: z.string().trim().min(1, 'Model is required').max(120),
  aiBaseUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => !v || /^https?:\/\//.test(v), 'Base URL must start with http:// or https://')
    .optional()
    .or(z.literal('')),
  // Omit to keep the stored key; empty string to clear; plaintext to set.
  aiApiKey: z.string().max(400).optional(),
});

function publicSettings(settings) {
  return {
    aiProvider: settings?.aiProvider ?? null,
    aiModel: settings?.aiModel ?? null,
    aiBaseUrl: settings?.aiBaseUrl ?? null,
    hasApiKey: Boolean(settings?.aiApiKeyEncrypted),
    apiKeyHint: settings?.aiApiKeyHint ?? null,
  };
}

settingsRouter.get('/settings/ai', async (req, res, next) => {
  try {
    const settings = await prisma.settings.findUnique({ where: { userId: req.user.id } });
    res.json({ settings: publicSettings(settings) });
  } catch (err) {
    next(err);
  }
});

settingsRouter.put('/settings/ai', async (req, res, next) => {
  try {
    const data = SaveSchema.parse(req.body);

    const update = {
      aiProvider: data.aiProvider,
      aiModel: data.aiModel,
      aiBaseUrl: data.aiBaseUrl || null,
    };
    if (data.aiApiKey !== undefined) {
      if (data.aiApiKey === '') {
        update.aiApiKeyEncrypted = null;
        update.aiApiKeyHint = null;
      } else {
        update.aiApiKeyEncrypted = encryptSecret(data.aiApiKey);
        update.aiApiKeyHint = secretHint(data.aiApiKey);
      }
    }

    const settings = await prisma.settings.upsert({
      where: { userId: req.user.id },
      create: { userId: req.user.id, ...update },
      update,
    });
    res.json({ settings: publicSettings(settings) });
  } catch (err) {
    next(err);
  }
});

/**
 * Connection test: always uses the stored configuration server-side. A key
 * passed in the body would be an unsaved draft — the client saves first, then
 * tests. Returns latency and a useful message; never echoes the key.
 */
settingsRouter.post('/settings/ai/test', async (req, res, next) => {
  const started = Date.now();
  try {
    const cfg = await resolveAiConfig(req.user.id);
    const { text } = await chatCompletion({
      ...cfg,
      messages: [{ role: 'user', content: 'Reply with exactly the word: OK' }],
      // Thinking-capable models can burn very small budgets on internal
      // reasoning before emitting any text; 64 keeps the probe tiny but safe.
      maxTokens: 64,
      temperature: 0,
      timeoutMs: 30_000,
    });
    res.json({
      ok: true,
      latencyMs: Date.now() - started,
      model: cfg.model,
      provider: cfg.provider,
      reply: text.trim().slice(0, 40),
    });
  } catch (err) {
    if (err?.kind || err?.status >= 500) {
      // Provider/network problems are expected test outcomes, not server
      // faults. kind + elapsedMs let the UI distinguish timeout / network /
      // auth / model / quota at a glance. The adapter scrubs secrets before
      // the message reaches here; the log line is for server-side diagnosis.
      const elapsedMs = Date.now() - started;
      logger.warn('ai connection test failed', {
        userId: req.user.id,
        kind: err.kind ?? 'provider',
        status: err.status,
        elapsedMs,
        message: err.message, // already key-scrubbed by the provider adapter
      });
      return res.json({
        ok: false,
        error: err.message,
        kind: err.kind ?? 'provider',
        elapsedMs,
      });
    }
    next(err);
  }
});
