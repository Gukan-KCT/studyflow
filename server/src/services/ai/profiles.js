import { prisma } from '../../lib/prisma.js';
import { logger } from '../../logger.js';
import { encryptSecret, decryptSecret, secretHint } from '../crypto.js';
import { badRequest, notFound, forbidden } from '../../errors.js';
import { AI_PROVIDERS, isReasoningModel, PROVIDER_DEFAULT_BASE_URLS } from './config.js';
import { isLocalEndpoint } from './limiter.js';
import { chatCompletion, AiProviderError } from './provider.js';
import { newOperationId } from '../usage.js';

/**
 * Valid connection test statuses:
 * - NOT_TESTED: initial state
 * - TESTING: test currently in progress
 * - CONNECTED: successfully verified
 * - DISCONNECTED: network timeout or unreachable endpoint
 * - AUTH_FAILED: invalid credentials
 * - MODEL_UNAVAILABLE: model not found or provider 404
 * - CONFIG_INVALID: malformed configuration or missing required parameters
 */
export const PROFILE_STATUSES = [
  'NOT_TESTED',
  'TESTING',
  'CONNECTED',
  'GENERATION_READY',
  'GENERATION_TEST_FAILED',
  'DISCONNECTED',
  'AUTH_FAILED',
  'MODEL_UNAVAILABLE',
  'CONFIG_INVALID',
];

/**
 * Format profile for public API responses.
 * Never exposes apiKeyEncrypted, master keys, or raw secrets.
 */
export function publicProfile(p) {
  if (!p) return null;
  return {
    id: p.id,
    name: p.name,
    provider: p.provider,
    model: p.model,
    baseUrl: p.baseUrl || null,
    hasApiKey: Boolean(p.apiKeyEncrypted),
    apiKeyHint: p.apiKeyHint || null,
    connectionType: p.connectionType || 'cloud',
    contextLimit: p.contextLimit != null ? Number(p.contextLimit) : null,
    outputLimit: p.outputLimit != null ? Number(p.outputLimit) : null,
    reasoningEffort: p.reasoningEffort || null,
    isReasoning: Boolean(p.isReasoning),
    isActive: Boolean(p.isActive),
    status: p.status || 'NOT_TESTED',
    lastTestedAt: p.lastTestedAt instanceof Date ? p.lastTestedAt.toISOString() : p.lastTestedAt || null,
    lastTestError: p.lastTestError || null,
    lastLatencyMs: p.lastLatencyMs != null ? Number(p.lastLatencyMs) : null,
    version: p.version || 1,
    createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : p.createdAt || null,
    updatedAt: p.updatedAt instanceof Date ? p.updatedAt.toISOString() : p.updatedAt || null,
  };
}

/**
 * Automatically migrate existing user settings into initial model profiles
 * so returning users never have to re-enter their configured models or keys.
 */
export async function migrateLegacySettingsToProfiles(userId) {
  const settings = await prisma.settings.findUnique({ where: { userId } });
  if (!settings) return [];

  const existingProfiles = await prisma.aiModelProfile.findMany({ where: { userId } });
  if (existingProfiles.length > 0) return existingProfiles;

  const created = [];
  const primaryProvider = settings.aiProvider || 'openai';
  const primaryModel = settings.aiModel;

  if (primaryModel) {
    const isLocal = isLocalEndpoint({ provider: primaryProvider, baseUrl: settings.aiBaseUrl });
    const isReasoning = isReasoningModel({ provider: primaryProvider, model: primaryModel, baseUrl: settings.aiBaseUrl });
    const friendlyName = `${formatProviderLabel(primaryProvider)} — ${primaryModel}`;

    const activeProfile = await prisma.aiModelProfile.create({
      data: {
        userId,
        name: friendlyName,
        provider: primaryProvider,
        model: primaryModel,
        baseUrl: settings.aiBaseUrl || null,
        apiKeyEncrypted: settings.aiApiKeyEncrypted || null,
        apiKeyHint: settings.aiApiKeyHint || null,
        connectionType: isLocal ? 'local' : 'cloud',
        isReasoning,
        isActive: true,
        status: settings.aiApiKeyEncrypted || isLocal ? 'CONNECTED' : 'NOT_TESTED',
      },
    });

    created.push(activeProfile);

    // Keep Settings.activeModelProfileId in sync
    await prisma.settings.update({
      where: { userId },
      data: { activeModelProfileId: activeProfile.id },
    }).catch(() => {});
  }

  // Also migrate any saved entries in aiProviderConfigs
  const configs = settings.aiProviderConfigs;
  if (configs && typeof configs === 'object') {
    for (const [prov, cfg] of Object.entries(configs)) {
      if (!cfg || typeof cfg !== 'object') continue;
      if (prov === primaryProvider && cfg.model === primaryModel) continue;
      if (!cfg.model) continue;

      const isLocal = isLocalEndpoint({ provider: prov, baseUrl: cfg.baseUrl });
      const profile = await prisma.aiModelProfile.create({
        data: {
          userId,
          name: `${formatProviderLabel(prov)} — ${cfg.model}`,
          provider: prov,
          model: cfg.model,
          baseUrl: cfg.baseUrl || null,
          apiKeyEncrypted: cfg.apiKeyEncrypted || null,
          apiKeyHint: cfg.apiKeyHint || null,
          connectionType: isLocal ? 'local' : 'cloud',
          isReasoning: isReasoningModel({ provider: prov, model: cfg.model, baseUrl: cfg.baseUrl }),
          isActive: false,
          status: cfg.apiKeyEncrypted || isLocal ? 'CONNECTED' : 'NOT_TESTED',
        },
      });
      created.push(profile);
    }
  }

  return created;
}

function formatProviderLabel(provider) {
  switch (provider) {
    case 'gemini': return 'Google Gemini';
    case 'groq': return 'Groq';
    case 'anthropic': return 'Anthropic';
    case 'openai': return 'OpenAI';
    case 'openai-compatible': return 'OpenAI-Compatible';
    default: return provider;
  }
}

/**
 * List all saved profiles for a user, auto-migrating legacy settings if empty.
 */
export async function listProfiles(userId) {
  let profiles = await prisma.aiModelProfile.findMany({
    where: { userId },
    orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
  });

  if (profiles.length === 0) {
    profiles = await migrateLegacySettingsToProfiles(userId);
  }

  return profiles.map(publicProfile);
}

/**
 * Get profile with user ownership enforcement.
 */
export async function getProfile(userId, profileId) {
  const profile = await prisma.aiModelProfile.findFirst({
    where: { id: profileId, userId },
  });
  if (!profile) throw notFound('AI model profile not found');
  return profile;
}

/**
 * Create a new saved AI model profile.
 */
export async function createProfile(userId, data) {
  const {
    name,
    provider,
    model,
    baseUrl,
    apiKey,
    connectionType = 'cloud',
    contextLimit,
    outputLimit,
    reasoningEffort,
    isReasoning = false,
    activateImmediately = false,
  } = data;

  if (!name?.trim()) throw badRequest('Display name is required');
  if (!provider || !AI_PROVIDERS.includes(provider)) {
    throw badRequest(`Provider must be one of: ${AI_PROVIDERS.join(', ')}`);
  }
  if (!model?.trim()) throw badRequest('Model identifier is required');

  const isLocal = connectionType === 'local' || isLocalEndpoint({ provider, baseUrl });
  let apiKeyEncrypted = null;
  let apiKeyHint = null;

  if (apiKey?.trim()) {
    apiKeyEncrypted = encryptSecret(apiKey.trim());
    apiKeyHint = secretHint(apiKey.trim());
  } else if (!isLocal && provider !== 'openai-compatible') {
    // Check if user has an existing saved key for this provider to inherit
    const existing = await prisma.aiModelProfile.findFirst({
      where: { userId, provider, apiKeyEncrypted: { not: null } },
    });
    if (existing?.apiKeyEncrypted) {
      apiKeyEncrypted = existing.apiKeyEncrypted;
      apiKeyHint = existing.apiKeyHint;
    }
  }

  // If this is the user's first profile, automatically make it active
  const existingCount = await prisma.aiModelProfile.count({ where: { userId } });
  const shouldActivate = Boolean(activateImmediately || existingCount === 0);

  if (shouldActivate) {
    await prisma.aiModelProfile.updateMany({
      where: { userId, isActive: true },
      data: { isActive: false },
    });
  }

  const profile = await prisma.aiModelProfile.create({
    data: {
      userId,
      name: name.trim(),
      provider,
      model: model.trim(),
      baseUrl: baseUrl?.trim() || null,
      apiKeyEncrypted,
      apiKeyHint,
      connectionType: isLocal ? 'local' : 'cloud',
      contextLimit: contextLimit ? Number(contextLimit) : null,
      outputLimit: outputLimit ? Number(outputLimit) : null,
      reasoningEffort: reasoningEffort || null,
      isReasoning: Boolean(isReasoning || isReasoningModel({ provider, model, baseUrl })),
      isActive: shouldActivate,
      status: 'NOT_TESTED',
    },
  });

  if (shouldActivate) {
    await syncProfileToSettings(userId, profile);
  }

  return publicProfile(profile);
}

/**
 * Update an existing AI model profile.
 */
export async function updateProfile(userId, profileId, data) {
  const existing = await getProfile(userId, profileId);

  const {
    name,
    model,
    baseUrl,
    apiKey,
    connectionType,
    contextLimit,
    outputLimit,
    reasoningEffort,
    isReasoning,
    status,
  } = data;

  const update = {
    version: { increment: 1 },
  };

  if (name !== undefined) {
    if (!name.trim()) throw badRequest('Display name cannot be empty');
    update.name = name.trim();
  }

  if (model !== undefined) {
    if (!model.trim()) throw badRequest('Model identifier cannot be empty');
    update.model = model.trim();
  }

  if (baseUrl !== undefined) {
    update.baseUrl = baseUrl?.trim() || null;
  }

  if (connectionType !== undefined) {
    update.connectionType = connectionType;
  }

  if (contextLimit !== undefined) {
    update.contextLimit = contextLimit ? Number(contextLimit) : null;
  }

  if (outputLimit !== undefined) {
    update.outputLimit = outputLimit ? Number(outputLimit) : null;
  }

  if (reasoningEffort !== undefined) {
    update.reasoningEffort = reasoningEffort || null;
  }

  if (isReasoning !== undefined) {
    update.isReasoning = Boolean(isReasoning);
  }

  if (status !== undefined) {
    update.status = status;
  }

  // Handle API key update:
  // - undefined: keep unchanged
  // - '': clear key
  // - string: encrypt new key
  if (apiKey !== undefined) {
    if (apiKey === '') {
      update.apiKeyEncrypted = null;
      update.apiKeyHint = null;
    } else if (apiKey.trim()) {
      update.apiKeyEncrypted = encryptSecret(apiKey.trim());
      update.apiKeyHint = secretHint(apiKey.trim());
    }
  }

  // If connection parameters changed, reset connection status to NOT_TESTED
  const connectionChanged =
    (model !== undefined && model !== existing.model) ||
    (baseUrl !== undefined && baseUrl !== existing.baseUrl) ||
    apiKey !== undefined;

  if (connectionChanged && status === undefined) {
    update.status = 'NOT_TESTED';
    update.lastTestError = null;
  }

  const updated = await prisma.aiModelProfile.update({
    where: { id: profileId },
    data: update,
  });

  if (updated.isActive) {
    await syncProfileToSettings(userId, updated);
  }

  return publicProfile(updated);
}

/**
 * Delete a saved AI model profile.
 * If active, promotes another saved profile to active.
 */
export async function deleteProfile(userId, profileId) {
  const profile = await getProfile(userId, profileId);

  await prisma.aiModelProfile.delete({
    where: { id: profileId },
  });

  if (profile.isActive) {
    // Find next available profile to activate
    const nextProfile = await prisma.aiModelProfile.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });

    if (nextProfile) {
      await prisma.aiModelProfile.update({
        where: { id: nextProfile.id },
        data: { isActive: true },
      });
      await syncProfileToSettings(userId, nextProfile);
    } else {
      await prisma.settings.update({
        where: { userId },
        data: { activeModelProfileId: null },
      }).catch(() => {});
    }
  }

  return { success: true, deletedId: profileId };
}

/**
 * Test a model connection with a lightweight probe.
 * Returns { ok, status, latencyMs, error }.
 */
export async function testModelConnection({ provider, model, baseUrl, apiKey, connectionType, userId, isReasoning = false, reasoningEffort = null }) {
  const startedAt = Date.now();
  const isLocal = connectionType === 'local' || isLocalEndpoint({ provider, baseUrl });

  if (!apiKey && !isLocal) {
    return {
      ok: false,
      status: 'CONFIG_INVALID',
      latencyMs: 0,
      error: 'An API key is required for cloud providers. Please provide an API key.',
      details: { stage: 'config' },
    };
  }

  const details = {
    stage: 'connectivity',
    modelListed: null,
    reasoningEffortSupported: null,
    generationAttempted: false,
    ttftMs: null,
  };

  // ── Stage 1: connectivity + authentication + model listing ─────────────
  // GET /models is a cheap, bounded request that verifies reachability and
  // credentials without spending ANY reasoning or generation budget.
  let stage1ModelIds = null;
  let stage1Status = null; // HTTP status of the /models probe, when received
  try {
    const base = String(baseUrl || PROVIDER_DEFAULT_BASE_URLS[provider] || '').replace(/\/+$/, '');
    const res = await fetch(`${base}/models`, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(10_000),
    });
    stage1Status = res.status;
    if (res.status === 401 || res.status === 403) {
      // Preserve the endpoint's own reason (sanitized — bodies never contain keys)
      let reason = '';
      try {
        const body = await res.json();
        reason = String(body?.error?.message ?? body?.message ?? '').slice(0, 200);
      } catch { /* body not JSON */ }
      return {
        ok: false,
        status: 'AUTH_FAILED',
        latencyMs: Date.now() - startedAt,
        error:
          'The endpoint rejected the credentials (authentication failed).' +
          (reason ? ` Endpoint said: ${reason}` : ''),
        details,
      };
    }
    if (res.ok) {
      try {
        const body = await res.json();
        const ids = Array.isArray(body?.data)
          ? body.data.map((m) => m.id).filter(Boolean)
          : Array.isArray(body)
            ? body.map((m) => m.id ?? m).filter(Boolean)
            : [];
        stage1ModelIds = ids;
        if (ids.length > 0) details.modelListed = ids.includes(model);
      } catch { /* non-JSON body — still reachable */ }
    }
    // Other statuses (404/405/…) mean the runtime does not implement /models —
    // reachability is still proven by having received a response; continue.
  } catch (err) {
    // Transport failure: endpoint cannot be reached.
    return {
      ok: false,
      status: 'DISCONNECTED',
      latencyMs: Date.now() - startedAt,
      error: `Could not reach the endpoint: ${err?.message ?? 'network error'}`,
      details,
    };
  }

  // ── Stage 2: generation verification with a reasoning-aware budget ──────
  details.stage = 'generation';
  details.generationAttempted = true;

  // Reasoning models spend reasoning + visible text from one allowance: a
  // small test budget starves them. Scale the test budget to the model type.
  const baseBudget = isReasoning || isLocal ? 8192 : 1024;
  let maxTokens = Math.min(baseBudget, 16_384);
  let effort = reasoningEffort ?? (isReasoning ? 'low' : null);

  const classifyGenerationError = (err) => {
    if (err.status === 401 || err.kind === 'auth') return 'AUTH_FAILED';
    if (err.status === 404 || err.kind === 'model' || /model.*not.*found/i.test(err.message ?? '')) return 'MODEL_UNAVAILABLE';
    if (err.kind === 'timeout' || /timeout|etimedout/i.test(err.message ?? '')) return 'DISCONNECTED';
    if (err.kind === 'network' || /connection refused|econnrefused/i.test(err.message ?? '')) return 'DISCONNECTED';
    if (err.status === 400 || err.kind === 'config') return 'CONFIG_INVALID';
    return 'GENERATION_TEST_FAILED';
  };

  const finish = (status, error, reply) => ({
    ok: status === 'GENERATION_READY' || status === 'CONNECTED',
    status,
    latencyMs: Date.now() - startedAt,
    error,
    reply: reply ?? null,
    details,
  });

  let attemptErr = null;
  let replyText = null;
  for (let genAttempt = 1; genAttempt <= 2; genAttempt++) {
    try {
      const result = await chatCompletion({
        provider,
        model,
        baseUrl: baseUrl || undefined,
        apiKey: apiKey || 'dummy-local-key',
        isLocal,
        messages: [{ role: 'user', content: 'Reply with exactly the word: OK' }],
        maxTokens,
        temperature: 0,
        // Local runtimes decode slowly and reasoning models think before
        // speaking — a short test timeout misreads slowness as failure.
        timeoutMs: isLocal ? 90_000 : 30_000,
        reasoningEffort: effort,
        meta: { userId, feature: 'connection-test', operationId: newOperationId() },
      });
      replyText = (result.text ?? '').trim();
      if (result.ttftMs != null) details.ttftMs = result.ttftMs;
      break;
    } catch (err) {
      attemptErr = err;
      // Some runtimes reject reasoning_effort with a 400 naming the parameter:
      // retry once WITHOUT it so the connection itself can still be verified.
      if (
        genAttempt === 1 &&
        err.status === 400 &&
        effort != null &&
        /reasoning|effort|unknown (field|parameter)|unrecognized/i.test(err.message ?? '')
      ) {
        details.reasoningEffortSupported = false;
        effort = null;
        continue;
      }
      break;
    }
  }

  if (replyText != null && replyText.length > 0) {
    details.reasoningEffortSupported = details.reasoningEffortSupported ?? (effort != null);
    return finish('GENERATION_READY', null, replyText);
  }

  // No usable visible text was produced. Preserve the actual diagnostic.
  const diagnostic = attemptErr
    ? attemptErr.message || 'Generation request failed'
    : 'The model produced no visible output (reasoning consumed the response budget).';

  // Permanent conditions keep their specific statuses even without visible text
  if (attemptErr && (attemptErr.kind === 'auth' || attemptErr.status === 401 || attemptErr.status === 403)) {
    return finish(
      'AUTH_FAILED',
      'The endpoint rejected the credentials (authentication failed).' +
        (diagnostic ? ` Endpoint said: ${diagnostic.slice(0, 200)}` : '')
    );
  }
  if (attemptErr && (attemptErr.status === 404 || attemptErr.kind === 'model')) {
    return finish('MODEL_UNAVAILABLE', `The configured model is not available on this endpoint: ${diagnostic.slice(0, 200)}`);
  }

  return finish('GENERATION_TEST_FAILED', diagnostic);
}

/**
 * Test a saved profile by ID: runs the two-stage connection test
 * (connectivity probe + generation verification) and persists the result.
 */
export async function testProfile(userId, profileId) {
  const profile = await getProfile(userId, profileId);

  let apiKey = null;
  if (profile.apiKeyEncrypted) {
    apiKey = decryptSecret(profile.apiKeyEncrypted);
  }

  await prisma.aiModelProfile.update({
    where: { id: profileId },
    data: { status: 'TESTING' },
  });

  const result = await testModelConnection({
    provider: profile.provider,
    model: profile.model,
    baseUrl: profile.baseUrl,
    apiKey,
    connectionType: profile.connectionType,
    isReasoning: profile.isReasoning,
    reasoningEffort: profile.reasoningEffort,
    userId,
  });

  const updated = await prisma.aiModelProfile.update({
    where: { id: profileId },
    data: {
      status: result.status,
      lastTestedAt: new Date(),
      lastLatencyMs: result.latencyMs,
      lastTestError: result.error,
    },
  });

  return {
    ...result,
    profile: publicProfile(updated),
  };
}

export async function activateProfile(userId, profileId, { force = false } = {}) {
  const profile = await getProfile(userId, profileId);

  // If the profile is not yet tested or currently failed, verify connection first
  if (!['CONNECTED', 'GENERATION_READY'].includes(profile.status) && !force) {
    const testRes = await testProfile(userId, profileId);
    if (!testRes.ok) {
      throw badRequest(
        `Cannot activate model "${profile.name}": connection test failed (${testRes.error}). Check endpoint and credentials first.`
      );
    }
  }

  // Atomically activate this profile and deactivate others
  await prisma.$transaction([
    prisma.aiModelProfile.updateMany({
      where: { userId, isActive: true },
      data: { isActive: false },
    }),
    prisma.aiModelProfile.update({
      where: { id: profileId },
      data: { isActive: true },
    }),
  ]);

  const active = await prisma.aiModelProfile.findUnique({ where: { id: profileId } });
  await syncProfileToSettings(userId, active);

  logger.info('Activated AI model profile', {
    userId,
    profileId,
    name: active.name,
    provider: active.provider,
    model: active.model,
  });

  return {
    ok: true,
    profile: publicProfile(active),
  };
}

/**
 * Synchronize active profile with Settings table for seamless backward compatibility.
 */
async function syncProfileToSettings(userId, profile) {
  const existing = await prisma.settings.findUnique({ where: { userId } });
  const configs = { ...(existing?.aiProviderConfigs ?? {}) };

  configs[profile.provider] = {
    apiKeyEncrypted: profile.apiKeyEncrypted,
    apiKeyHint: profile.apiKeyHint,
    model: profile.model,
    baseUrl: profile.baseUrl,
  };

  await prisma.settings.upsert({
    where: { userId },
    create: {
      userId,
      aiProvider: profile.provider,
      aiModel: profile.model,
      aiBaseUrl: profile.baseUrl,
      aiApiKeyEncrypted: profile.apiKeyEncrypted,
      aiApiKeyHint: profile.apiKeyHint,
      activeModelProfileId: profile.id,
      aiProviderConfigs: configs,
    },
    update: {
      aiProvider: profile.provider,
      aiModel: profile.model,
      aiBaseUrl: profile.baseUrl,
      aiApiKeyEncrypted: profile.apiKeyEncrypted,
      aiApiKeyHint: profile.apiKeyHint,
      activeModelProfileId: profile.id,
      aiProviderConfigs: configs,
    },
  });
}

//
