import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { encryptSecret, secretHint } from '../services/crypto.js';
import { resolveAiConfig, AI_PROVIDERS } from '../services/ai/config.js';
import { chatCompletion } from '../services/ai/provider.js';
import { newOperationId } from '../services/usage.js';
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
  // Per-provider saved configuration (masked) so the UI can restore each
  // provider's model/key-hint when switching — ciphertext never leaves.
  const providers = {};
  for (const [name, cfg] of Object.entries(settings?.aiProviderConfigs ?? {})) {
    if (!cfg || typeof cfg !== 'object') continue;
    providers[name] = {
      hasApiKey: Boolean(cfg.apiKeyEncrypted),
      apiKeyHint: cfg.apiKeyHint ?? null,
      model: cfg.model ?? null,
      baseUrl: cfg.baseUrl ?? null,
    };
  }
  return {
    aiProvider: settings?.aiProvider ?? null,
    aiModel: settings?.aiModel ?? null,
    aiBaseUrl: settings?.aiBaseUrl ?? null,
    hasApiKey: Boolean(settings?.aiApiKeyEncrypted),
    apiKeyHint: settings?.aiApiKeyHint ?? null,
    providers,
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

/**
 * Saving keeps every provider's credentials independently: switching from
 * Gemini to Groq (or back) archives the previous provider's key/model into
 * aiProviderConfigs and restores the new one's saved entry, so keys are never
 * lost or re-entered when switching. apiApiKey === '' clears the current
 * provider's key; omitting the field keeps whichever key applies.
 */
settingsRouter.put('/settings/ai', async (req, res, next) => {
  try {
    const data = SaveSchema.parse(req.body);
    const existing = await prisma.settings.findUnique({ where: { userId: req.user.id } });
    const configs = { ...(existing?.aiProviderConfigs ?? {}) };
    const prevProvider = existing?.aiProvider;

    if (prevProvider && prevProvider !== data.aiProvider) {
      configs[prevProvider] = {
        ...(configs[prevProvider] ?? {}),
        apiKeyEncrypted: existing.aiApiKeyEncrypted,
        apiKeyHint: existing.aiApiKeyHint,
        model: existing.aiModel,
        baseUrl: existing.aiBaseUrl,
      };
    }

    const entry = configs[data.aiProvider] ?? {};
    let keyEncrypted;
    let apiKeyHint;
    if (data.aiApiKey !== undefined) {
      if (data.aiApiKey === '') {
        keyEncrypted = null;
        apiKeyHint = null;
      } else {
        keyEncrypted = encryptSecret(data.aiApiKey);
        apiKeyHint = secretHint(data.aiApiKey);
      }
    } else if (prevProvider === data.aiProvider) {
      keyEncrypted = existing?.aiApiKeyEncrypted ?? null;
      apiKeyHint = existing?.aiApiKeyHint ?? null;
    } else {
      keyEncrypted = entry.apiKeyEncrypted ?? null;
      apiKeyHint = entry.apiKeyHint ?? null;
    }

    const update = {
      aiProvider: data.aiProvider,
      aiModel: data.aiModel,
      aiBaseUrl: data.aiBaseUrl || null,
      aiApiKeyEncrypted: keyEncrypted,
      aiApiKeyHint: apiKeyHint,
      aiProviderConfigs: {
        ...configs,
        [data.aiProvider]: {
          apiKeyEncrypted: keyEncrypted,
          apiKeyHint,
          model: data.aiModel,
          baseUrl: data.aiBaseUrl || null,
        },
      },
    };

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
      meta: { userId: req.user.id, feature: 'connection-test', operationId: newOperationId() },
      reasoningEffort: 'low',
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
