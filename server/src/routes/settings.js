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
import {
  listProfiles,
  createProfile,
  updateProfile,
  deleteProfile,
  activateProfile,
  testProfile,
} from '../services/ai/profiles.js';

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
    const profiles = await listProfiles(req.user.id);
    const active = profiles.find((p) => p.isActive) || null;
    res.json({
      settings: publicSettings(settings),
      profiles,
      activeProfile: active,
    });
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

    // Sync active profile or create one if none exists
    let active = await prisma.aiModelProfile.findFirst({
      where: { userId: req.user.id, isActive: true },
    });
    if (active) {
      await prisma.aiModelProfile.update({
        where: { id: active.id },
        data: {
          provider: data.aiProvider,
          model: data.aiModel,
          baseUrl: data.aiBaseUrl || null,
          ...(keyEncrypted !== undefined ? { apiKeyEncrypted: keyEncrypted, apiKeyHint } : {}),
          status: 'NOT_TESTED',
        },
      });
    }

    const profiles = await listProfiles(req.user.id);
    const activeProf = profiles.find((p) => p.isActive) || null;

    res.json({
      settings: publicSettings(settings),
      profiles,
      activeProfile: activeProf,
    });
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
      maxTokens: 128,
      temperature: 0,
      timeoutMs: 30_000,
      meta: { userId: req.user.id, feature: 'connection-test', operationId: newOperationId() },
      reasoningEffort: 'low',
    });

    const active = await prisma.aiModelProfile.findFirst({
      where: { userId: req.user.id, isActive: true },
    });
    if (active) {
      await prisma.aiModelProfile.update({
        where: { id: active.id },
        data: {
          status: 'CONNECTED',
          lastTestedAt: new Date(),
          lastLatencyMs: Date.now() - started,
          lastTestError: null,
        },
      }).catch(() => {});
    }

    res.json({
      ok: true,
      latencyMs: Date.now() - started,
      model: cfg.model,
      provider: cfg.provider,
      reply: text.trim().slice(0, 40),
    });
  } catch (err) {
    if (err?.kind || err?.status >= 500) {
      const elapsedMs = Date.now() - started;
      logger.warn('ai connection test failed', {
        userId: req.user.id,
        kind: err.kind ?? 'provider',
        status: err.status,
        elapsedMs,
        message: err.message, // already key-scrubbed by the provider adapter
      });

      const active = await prisma.aiModelProfile.findFirst({
        where: { userId: req.user.id, isActive: true },
      });
      if (active) {
        let status = 'DISCONNECTED';
        if (err.status === 401 || err.kind === 'auth') status = 'AUTH_FAILED';
        else if (err.status === 404 || err.kind === 'model') status = 'MODEL_UNAVAILABLE';
        await prisma.aiModelProfile.update({
          where: { id: active.id },
          data: {
            status,
            lastTestedAt: new Date(),
            lastLatencyMs: elapsedMs,
            lastTestError: err.message,
          },
        }).catch(() => {});
      }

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

// ---------------------------------------------------------------------------
// Saved AI Model Profiles API
// ---------------------------------------------------------------------------

settingsRouter.get('/settings/ai/profiles', async (req, res, next) => {
  try {
    const profiles = await listProfiles(req.user.id);
    const activeProfile = profiles.find((p) => p.isActive) || null;
    res.json({ profiles, activeProfile });
  } catch (err) {
    next(err);
  }
});

const ProfileCreateSchema = z.object({
  name: z.string().trim().min(1, 'Display name is required').max(100),
  provider: z.enum(AI_PROVIDERS),
  model: z.string().trim().min(1, 'Model identifier is required').max(120),
  baseUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => !v || /^https?:\/\//.test(v), 'Base URL must start with http:// or https://')
    .optional()
    .or(z.literal('')),
  apiKey: z.string().max(400).optional(),
  connectionType: z.enum(['cloud', 'local']).optional(),
  contextLimit: z.coerce.number().int().positive().optional().nullable(),
  outputLimit: z.coerce.number().int().positive().optional().nullable(),
  reasoningEffort: z.string().optional().nullable(),
  isReasoning: z.boolean().optional(),
  activateImmediately: z.boolean().optional(),
});

settingsRouter.post('/settings/ai/profiles', async (req, res, next) => {
  try {
    const data = ProfileCreateSchema.parse(req.body);
    const profile = await createProfile(req.user.id, data);
    res.status(201).json({ profile });
  } catch (err) {
    next(err);
  }
});

const ProfileUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Display name is required').max(100).optional(),
  model: z.string().trim().min(1, 'Model identifier is required').max(120).optional(),
  baseUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => !v || /^https?:\/\//.test(v), 'Base URL must start with http:// or https://')
    .optional()
    .or(z.literal('')),
  apiKey: z.string().max(400).optional(),
  connectionType: z.enum(['cloud', 'local']).optional(),
  contextLimit: z.coerce.number().int().positive().optional().nullable(),
  outputLimit: z.coerce.number().int().positive().optional().nullable(),
  reasoningEffort: z.string().optional().nullable(),
  isReasoning: z.boolean().optional(),
});

settingsRouter.put('/settings/ai/profiles/:id', async (req, res, next) => {
  try {
    const data = ProfileUpdateSchema.parse(req.body);
    const profile = await updateProfile(req.user.id, req.params.id, data);
    res.json({ profile });
  } catch (err) {
    next(err);
  }
});

settingsRouter.delete('/settings/ai/profiles/:id', async (req, res, next) => {
  try {
    const result = await deleteProfile(req.user.id, req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

settingsRouter.post('/settings/ai/profiles/:id/test', async (req, res, next) => {
  try {
    const result = await testProfile(req.user.id, req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

settingsRouter.post('/settings/ai/profiles/:id/activate', async (req, res, next) => {
  try {
    const force = Boolean(req.body?.force);
    const result = await activateProfile(req.user.id, req.params.id, { force });
    res.json(result);
  } catch (err) {
    next(err);
  }
});
//
