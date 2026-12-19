import { prisma } from '../../lib/prisma.js';
import { config } from '../../config.js';
import { decryptSecret } from '../crypto.js';
import { badRequest } from '../../errors.js';
import { effectiveProviderConcurrency, isLocalEndpoint, getEndpointKey } from './limiter.js';

export { effectiveProviderConcurrency, isLocalEndpoint, getEndpointKey };

export const AI_PROVIDERS = ['openai', 'anthropic', 'openai-compatible', 'gemini', 'groq'];

/** Official endpoints used when the user saves no custom base URL. */
export const PROVIDER_DEFAULT_BASE_URLS = {
  openai: 'https://api.openai.com/v1',
  groq: 'https://api.groq.com/openai/v1',
};

/**
 * Per-provider character budget for document map batches. Gateways that
 * intermittently drop large request bodies (observed with
 * api.darkbloom.dev/v1) get a much smaller default so each request stays well
 * inside reliable territory. Override via env for tuning without code changes.
 */
const DEFAULT_MAP_CHAR_LIMIT = Number(process.env.AI_MAP_CHAR_LIMIT) || 12_000;
const DARKBLOOM_MAP_CHAR_LIMIT = Number(process.env.DARKBLOOM_MAP_CHAR_LIMIT) || 4_000;

export function effectiveMapCharLimit({ provider, baseUrl } = {}) {
  const url = String(baseUrl ?? '');
  if (/darkbloom/i.test(url)) return DARKBLOOM_MAP_CHAR_LIMIT;
  return DEFAULT_MAP_CHAR_LIMIT;
}

/**
 * Direct summary character threshold. Documents up to this size are summarized
 * in a single, fast, direct streaming call. Documents exceeding this threshold
 * safely fall back to the multi-pass Map-Reduce pipeline.
 *
 * - Gateways with known payload drop issues (Darkbloom) stay strictly at 14,000 chars.
 * - Local model endpoints with verified large context (32k+) can safely accommodate
 *   up to 50,000 characters (~12,500 input tokens + prompt + 4k output = ~17k tokens),
 *   eliminating 7 to 16 chained round-trips.
 * - Overridable via process.env.AI_DIRECT_CHAR_LIMIT.
 */
export const DEFAULT_DIRECT_CHAR_LIMIT = Number(process.env.AI_DIRECT_CHAR_LIMIT) || 14_000;
export const LOCAL_DIRECT_CHAR_LIMIT = Number(process.env.AI_LOCAL_DIRECT_CHAR_LIMIT) || 50_000;

export function effectiveDirectCharLimit({ provider, baseUrl, model, isLocal } = {}) {
  const url = String(baseUrl ?? '');
  if (/darkbloom/i.test(url)) return 14_000;

  if (process.env.AI_DIRECT_CHAR_LIMIT) {
    return Number(process.env.AI_DIRECT_CHAR_LIMIT);
  }

  if (isLocalEndpoint({ provider, baseUrl, isLocal })) {
    return LOCAL_DIRECT_CHAR_LIMIT;
  }

  return DEFAULT_DIRECT_CHAR_LIMIT;
}

const DEFAULT_COMBINE_CHAR_LIMIT = Number(process.env.AI_COMBINE_CHAR_LIMIT) || 8_000;
const DARKBLOOM_COMBINE_CHAR_LIMIT = Number(process.env.DARKBLOOM_COMBINE_CHAR_LIMIT) || 6_000;

/**
 * Output-token budget for ONE study-guide section. Reasoning models spend
 * reasoning + visible text out of the same max_tokens allowance (verified on
 * Darkbloom: a 4096 cap starves list-heavy sections), so the budget scales
 * with the model's demonstrated reasoning appetite. Configurable via
 * STUDY_GUIDE_SECTION_MAX_TOKENS.
 */
const DEFAULT_SECTION_MAX_TOKENS = Number(process.env.STUDY_GUIDE_SECTION_MAX_TOKENS) || 8192;
const DARKBLOOM_SECTION_MAX_TOKENS = Number(process.env.DARKBLOOM_SECTION_MAX_TOKENS) || 16_384;
const SECTION_MAX_TOKENS_HARD_CAP = 32_768;

// Section-specific output budgets preserve educational depth where needed
// (Core Concepts) without over-allocating short sections (Overview / Quick Revision).
const STANDARD_SECTION_BUDGETS = {
  overview: 2048,
  'quick-revision': 2048,
  definitions: 3072,
  compare: 3072,
  'exam-focus': 3072,
  formulas: 4096,
  'core-concepts': 8192,
};

const REASONING_SECTION_BUDGETS = {
  overview: 4096,
  'quick-revision': 4096,
  definitions: 8192,
  compare: 8192,
  'exam-focus': 8192,
  formulas: 12_288,
  'core-concepts': 16_384,
};

const REASONING_EFFORT_PROVIDERS = new Set(['openai', 'openai-compatible', 'groq']);

/**
 * Whether `reasoning_effort` is verified compatible with this model/endpoint.
 * Kept separate from reasoning classification: e.g. Gemma 4 on Requesty emits
 * hidden reasoning tokens (needs the larger output budget), but sending
 * `reasoning_effort` to Requesty/Gemma 4 has not been verified compatible.
 */
export function supportsReasoningEffort({ provider, model, baseUrl } = {}) {
  const p = String(provider ?? '').toLowerCase();
  if (!REASONING_EFFORT_PROVIDERS.has(p)) return false;
  const url = String(baseUrl ?? '').toLowerCase();
  const m = String(model ?? '').toLowerCase();
  if (/requesty\.ai/i.test(url) || /gemma-4/i.test(m)) return false;
  return true;
}

/**
 * Resolve `reasoning_effort` consistently across features: sent only for
 * reasoning models on verified-compatible providers/endpoints, honoring
 * `cfg.reasoningEffort` with `'low'` fallback.
 */
export function resolveReasoningEffort(cfg = {}) {
  const reasoning =
    Boolean(cfg?.isReasoning) ||
    isReasoningModel({ provider: cfg?.provider, model: cfg?.model, baseUrl: cfg?.baseUrl });
  if (!reasoning || !supportsReasoningEffort(cfg)) return undefined;
  return cfg?.reasoningEffort || 'low';
}

/**
 * Effective output-token hard ceiling for a model config, respecting:
 *   1. providerTokenCeiling(cfg)
 *   2. user/profile cfg.outputLimit (when configured)
 *   3. SECTION_MAX_TOKENS_HARD_CAP
 */
export function effectiveOutputTokenCeiling(cfg = {}) {
  const providerCeiling = providerTokenCeiling({
    provider: cfg?.provider,
    baseUrl: cfg?.baseUrl,
    isLocal: cfg?.isLocal,
  });
  const rawLimit = Number(cfg?.outputLimit);
  const profileCeiling = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : Infinity;
  return Math.min(providerCeiling, profileCeiling, SECTION_MAX_TOKENS_HARD_CAP);
}

export function effectiveSectionMaxTokens(cfg = {}, { sectionKey } = {}) {
  const { baseUrl, provider, model, isLocal, isReasoning } = cfg;
  const url = String(baseUrl ?? '');
  const reasoning =
    /darkbloom/i.test(url) ||
    Boolean(isReasoning) ||
    isReasoningModel({ provider, model, baseUrl });
  const local = Boolean(isLocal) || isLocalEndpoint({ provider, baseUrl });
  const table = reasoning || local ? REASONING_SECTION_BUDGETS : STANDARD_SECTION_BUDGETS;
  const defaultBase = reasoning || local ? DARKBLOOM_SECTION_MAX_TOKENS : DEFAULT_SECTION_MAX_TOKENS;
  const envSectionOverride = Number(process.env.STUDY_GUIDE_SECTION_MAX_TOKENS);
  const sectionBase = sectionKey && table[sectionKey] ? table[sectionKey] : defaultBase;
  const base =
    !reasoning && !local && Number.isFinite(envSectionOverride) && envSectionOverride > 0
      ? Math.min(sectionBase, envSectionOverride)
      : sectionBase;
  return Math.min(base, effectiveOutputTokenCeiling(cfg));
}

/**
 * Output-token budget for a BUNDLED call generating multiple compatible
 * study-guide sections together. Shares one reasoning-token allowance across
 * the bundle rather than duplicating it per section, and ALWAYS respects
 * `effectiveOutputTokenCeiling(cfg)`.
 */
export function effectiveBundleMaxTokens(cfg = {}, sectionKeys = []) {
  const keys = Array.isArray(sectionKeys) ? sectionKeys : [];
  if (keys.length === 0) return effectiveSectionMaxTokens(cfg);
  if (keys.length === 1) return effectiveSectionMaxTokens(cfg, { sectionKey: keys[0] });

  const ceiling = effectiveOutputTokenCeiling(cfg);
  const url = String(cfg?.baseUrl ?? '');
  const reasoning =
    /darkbloom/i.test(url) ||
    Boolean(cfg?.isReasoning) ||
    isReasoningModel({ provider: cfg?.provider, model: cfg?.model, baseUrl: cfg?.baseUrl });
  const local = Boolean(cfg?.isLocal) || isLocalEndpoint({ provider: cfg?.provider, baseUrl: cfg?.baseUrl });

  const sumVisible = keys.reduce((sum, key) => sum + (STANDARD_SECTION_BUDGETS[key] ?? 2048), 0);
  const sharedReasoningOverhead = reasoning || local ? 2048 : 0;
  return Math.min(sharedReasoningOverhead + sumVisible, ceiling);
}

export function effectiveCombineCharLimit({ provider, baseUrl } = {}) {
  const url = String(baseUrl ?? '');
  if (/darkbloom/i.test(url)) return DARKBLOOM_COMBINE_CHAR_LIMIT;
  return DEFAULT_COMBINE_CHAR_LIMIT;
}

/**
 * Known default maximum output token limits supported per provider.
 * Darkbloom (OpenAI-compatible) and modern models support 8192 output tokens.
 * Standard OpenAI default is 4096 (unless modern/configured).
 * Overridable via process.env.AI_MAX_OUTPUT_TOKENS.
 */
export const PROVIDER_DEFAULT_OUTPUT_TOKEN_LIMITS = {
  gemini: 16_384,
  anthropic: 16_384,
  groq: 16_384,
  'openai-compatible': 16_384,
  openai: 8192,
};

/**
 * Return the supported hard ceiling for output tokens for the given provider/endpoint.
 * Guaranteed not to exceed verified provider capacity while accommodating large requests.
 */
export function providerTokenCeiling({ provider, baseUrl, isLocal } = {}) {
  const envLimit = Number(process.env.AI_MAX_OUTPUT_TOKENS);
  if (Number.isFinite(envLimit) && envLimit > 0) return envLimit;

  const url = String(baseUrl ?? '');
  if (/darkbloom/i.test(url)) return 16_384;
  if (isLocal || isLocalEndpoint({ provider, baseUrl })) return 16_384;
  return PROVIDER_DEFAULT_OUTPUT_TOKEN_LIMITS[provider] ?? 8192;
}

/**
 * Detect whether the provider or model exhibits reasoning/thinking behavior
 * (e.g. ternary-bonsai-2-27b on Darkbloom, o1/o3, deepseek-r1).
 * Thinking models consume 1,200–1,800 output tokens on internal chain-of-thought
 * before emitting visible output.
 */
export function isReasoningModel({ provider, model, baseUrl } = {}) {
  const url = String(baseUrl ?? '');
  const m = String(model ?? '').toLowerCase();
  return (
    /darkbloom/i.test(url) ||
    /ternary|bonsai|deepseek-r1|o1-|o3-|thinking|gemma-4/i.test(m)
  );
}

/**
 * Dynamically calculate an appropriate output-token budget based on:
 * 1. The feature (quizzes need larger allowance for MCQ options, answers, feedback; flashcards are concise).
 * 2. The planned item count for the specific provider call/batch.
 * 3. Whether the target model is a reasoning/thinking model that requires base token overhead.
 * 4. The provider's verified hard ceiling.
 */
export function calculateItemTokenBudget({ feature, itemCount, provider, baseUrl, model, cfg } = {}) {
  const effectiveProvider = provider || cfg?.provider;
  const effectiveBaseUrl = baseUrl || cfg?.baseUrl;
  const effectiveModel = model || cfg?.model;

  const count = Math.max(1, Number(itemCount) || 1);
  const reasoning =
    Boolean(cfg?.isReasoning) ||
    isReasoningModel({
      provider: effectiveProvider,
      baseUrl: effectiveBaseUrl,
      model: effectiveModel,
    });
  const ceiling = providerTokenCeiling({
    provider: effectiveProvider,
    baseUrl: effectiveBaseUrl,
    isLocal: cfg?.isLocal,
  });

  // Base allowance for system prompt, JSON wrappers, and reasoning overhead
  const baseOverhead = reasoning ? 4096 : 1024;

  // Expected tokens per structured item
  let tokensPerItem = 280; // Flashcards: front (term) + back (answer)
  if (feature === 'quiz' || feature === 'quizzes') {
    tokensPerItem = 720; // MCQ has 4 options, feedback, explanation, metadata
  } else if (feature === 'study-guide' || feature === 'test-yourself' || feature === 'study-guide-questions') {
    tokensPerItem = 560; // Question + 1-3 sentence answer + JSON formatting
  }

  const rawBudget = baseOverhead + count * tokensPerItem;
  const minFloor = reasoning ? 6144 : 3072;
  const budget = Math.max(minFloor, rawBudget);
  const rawProfileLimit = Number(cfg?.outputLimit);
  const profileCeiling =
    Number.isFinite(rawProfileLimit) && rawProfileLimit > 0 ? Math.floor(rawProfileLimit) : Infinity;

  return Math.min(budget, ceiling, profileCeiling);
}

/**
 * Resolve the effective AI config for a user: their saved Settings (key stored
 * encrypted) with environment defaults as fallback. The plaintext key exists
 * only inside the server process, never in any API response.
 */
/**
 * Resolve the effective AI config for a user:
 * 1. Explicit feature override (highest precedence)
 * 2. Background job snapshotted profile configuration (prevents running jobs from mutating)
 * 3. Specific profile requested by ID
 * 4. User's active saved AI model profile (with auto-migration from legacy Settings)
 * 5. Legacy Settings row or environment defaults as fallback
 *
 * The plaintext key exists only inside the server process, never in any API response.
 */
export async function resolveAiConfig(userId, options = {}) {
  // 1. Explicit feature override takes highest precedence:
  if (options?.explicitCfg) {
    return options.explicitCfg;
  }

  // 2. Job-specific resolution (preserves original configuration of running/retrying jobs)
  if (options?.jobId && prisma.generationJob?.findUnique) {
    try {
      const job = await prisma.generationJob.findUnique({ where: { id: options.jobId } });
      if (job?.params?.aiConfigSnapshot) {
        const snap = job.params.aiConfigSnapshot;
        let apiKey = null;

        // Try resolving key from live profile if it still exists
        if (job.params.aiProfileId && prisma.aiModelProfile?.findFirst) {
          const liveProfile = await prisma.aiModelProfile.findFirst({
            where: { id: job.params.aiProfileId, userId },
          });
          if (liveProfile?.apiKeyEncrypted) {
            apiKey = decryptSecret(liveProfile.apiKeyEncrypted);
          }
        }

        // If key wasn't on live profile (or profile was deleted), fall back to snapshotted ciphertext
        if (!apiKey && job.params.aiApiKeyEncrypted) {
          apiKey = decryptSecret(job.params.aiApiKeyEncrypted);
        } else if (!apiKey && config.aiDefaults.apiKey) {
          apiKey = config.aiDefaults.apiKey;
        }

        const isLocal = Boolean(
          snap.isLocal ||
          snap.connectionType === 'local' ||
          isLocalEndpoint({ provider: snap.provider, baseUrl: snap.baseUrl })
        );

        if (!apiKey && !isLocal) {
          throw badRequest(
            'AI is not configured yet — set your provider, model and API key in Settings first'
          );
        }

        return {
          provider: snap.provider,
          model: snap.model,
          baseUrl: snap.baseUrl || undefined,
          apiKey,
          apiKeyEncrypted: job.params.aiApiKeyEncrypted || null,
          isLocal,
          contextLimit: snap.contextLimit || undefined,
          outputLimit: snap.outputLimit || undefined,
          isReasoning: Boolean(snap.isReasoning || isReasoningModel({ provider: snap.provider, model: snap.model, baseUrl: snap.baseUrl })),
          reasoningEffort: snap.reasoningEffort || undefined,
          profileId: job.params.aiProfileId || null,
          profileVersion: job.params.aiProfileVersion || 1,
        };
      }
    } catch (jobErr) {
      // If job lookup fails, fall through to active profile
    }
  }

  // 3. Specific profile resolution by profileId:
  if (options?.profileId && prisma.aiModelProfile?.findFirst) {
    const profile = await prisma.aiModelProfile.findFirst({
      where: { id: options.profileId, userId },
    });
    if (profile) {
      let apiKey = null;
      if (profile.apiKeyEncrypted) {
        apiKey = decryptSecret(profile.apiKeyEncrypted);
      } else if (config.aiDefaults.apiKey) {
        apiKey = config.aiDefaults.apiKey;
      }

      const isLocal = Boolean(
        profile.connectionType === 'local' ||
        isLocalEndpoint({ provider: profile.provider, baseUrl: profile.baseUrl })
      );

      if (!apiKey && !isLocal) {
        throw badRequest(
          'AI is not configured yet — set your provider, model and API key in Settings first'
        );
      }

      return {
        provider: profile.provider,
        model: profile.model,
        baseUrl: profile.baseUrl || undefined,
        apiKey,
        apiKeyEncrypted: profile.apiKeyEncrypted || null,
        isLocal,
        contextLimit: profile.contextLimit || undefined,
        outputLimit: profile.outputLimit || undefined,
        isReasoning: Boolean(profile.isReasoning || isReasoningModel({ provider: profile.provider, model: profile.model, baseUrl: profile.baseUrl })),
        reasoningEffort: profile.reasoningEffort || undefined,
        profileId: profile.id,
        profileVersion: profile.version,
      };
    }
  }

  // 4. Global active profile for the authenticated user:
  let activeProfile = null;
  if (prisma.aiModelProfile?.findFirst) {
    try {
      activeProfile = await prisma.aiModelProfile.findFirst({
        where: { userId, isActive: true },
      });

      // If no active profile, check if user needs auto-migration from legacy Settings:
      if (!activeProfile && prisma.aiModelProfile?.count) {
        const profileCount = await prisma.aiModelProfile.count({ where: { userId } });
        if (profileCount === 0) {
          const { migrateLegacySettingsToProfiles } = await import('./profiles.js');
          await migrateLegacySettingsToProfiles(userId);
          activeProfile = await prisma.aiModelProfile.findFirst({
            where: { userId, isActive: true },
          });
        }
      }
    } catch {
      // If table read fails in test mocking, fallback gracefully
    }
  }

  if (activeProfile) {
    let apiKey = null;
    if (activeProfile.apiKeyEncrypted) {
      apiKey = decryptSecret(activeProfile.apiKeyEncrypted);
    } else if (config.aiDefaults.apiKey) {
      apiKey = config.aiDefaults.apiKey;
    }

    const isLocal = Boolean(
      activeProfile.connectionType === 'local' ||
      isLocalEndpoint({ provider: activeProfile.provider, baseUrl: activeProfile.baseUrl })
    );

    if (!apiKey && !isLocal) {
      throw badRequest(
        'AI is not configured yet — set your provider, model and API key in Settings first'
      );
    }

    return {
      provider: activeProfile.provider,
      model: activeProfile.model,
      baseUrl: activeProfile.baseUrl || undefined,
      apiKey,
      apiKeyEncrypted: activeProfile.apiKeyEncrypted || null,
      isLocal,
      contextLimit: activeProfile.contextLimit || undefined,
      outputLimit: activeProfile.outputLimit || undefined,
      isReasoning: Boolean(activeProfile.isReasoning || isReasoningModel({ provider: activeProfile.provider, model: activeProfile.model, baseUrl: activeProfile.baseUrl })),
      reasoningEffort: activeProfile.reasoningEffort || undefined,
      profileId: activeProfile.id,
      profileVersion: activeProfile.version,
    };
  }

  // 5. Fallback to existing Settings row or env defaults (pure backward compatibility):
  const settings = prisma.settings?.findUnique ? await prisma.settings.findUnique({ where: { userId } }).catch(() => null) : null;

  let provider = settings?.aiProvider || config.aiDefaults.provider;
  let model = settings?.aiModel || config.aiDefaults.model;
  let baseUrl = settings?.aiBaseUrl || config.aiDefaults.baseUrl;
  let apiKey = null;

  if (settings?.aiApiKeyEncrypted) {
    apiKey = decryptSecret(settings.aiApiKeyEncrypted);
  } else if (config.aiDefaults.apiKey) {
    apiKey = config.aiDefaults.apiKey;
  }

  if (!provider) provider = 'openai';
  const isLocal = isLocalEndpoint({ provider, baseUrl });

  if ((!apiKey && !isLocal) || !model) {
    throw badRequest(
      'AI is not configured yet — set your provider, model and API key in Settings first'
    );
  }

  return {
    provider,
    apiKey,
    apiKeyEncrypted: settings?.aiApiKeyEncrypted || null,
    model,
    baseUrl: baseUrl || undefined,
    isLocal,
    isReasoning: isReasoningModel({ provider, model, baseUrl }),
    profileId: settings?.activeModelProfileId || null,
    profileVersion: 1,
  };
}
//
