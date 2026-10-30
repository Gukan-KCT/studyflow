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
const DEFAULT_SECTION_MAX_TOKENS = Number(process.env.STUDY_GUIDE_SECTION_MAX_TOKENS) || 4096;
const DARKBLOOM_SECTION_MAX_TOKENS = Number(process.env.DARKBLOOM_SECTION_MAX_TOKENS) || 8192;
const SECTION_MAX_TOKENS_HARD_CAP = 16_384;

export function effectiveSectionMaxTokens({ baseUrl } = {}) {
  const url = String(baseUrl ?? '');
  const base = /darkbloom/i.test(url) ? DARKBLOOM_SECTION_MAX_TOKENS : DEFAULT_SECTION_MAX_TOKENS;
  return Math.min(base, SECTION_MAX_TOKENS_HARD_CAP);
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
  gemini: 8192,
  anthropic: 8192,
  groq: 8192,
  'openai-compatible': 8192,
  openai: 4096,
};

/**
 * Return the supported hard ceiling for output tokens for the given provider/endpoint.
 * Guaranteed not to exceed verified provider capacity while accommodating large requests.
 */
export function providerTokenCeiling({ provider, baseUrl } = {}) {
  const envLimit = Number(process.env.AI_MAX_OUTPUT_TOKENS);
  if (Number.isFinite(envLimit) && envLimit > 0) return envLimit;

  const url = String(baseUrl ?? '');
  if (/darkbloom/i.test(url)) return 8192;
  return PROVIDER_DEFAULT_OUTPUT_TOKEN_LIMITS[provider] ?? 4096;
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
    /ternary|bonsai|deepseek-r1|o1-|o3-|thinking/i.test(m)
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
  const reasoning = isReasoningModel({
    provider: effectiveProvider,
    baseUrl: effectiveBaseUrl,
    model: effectiveModel,
  });
  const ceiling = providerTokenCeiling({
    provider: effectiveProvider,
    baseUrl: effectiveBaseUrl,
  });

  // Base allowance for system prompt, JSON wrappers, and reasoning overhead
  const baseOverhead = reasoning ? 2048 : 512;

  // Expected tokens per structured item
  let tokensPerItem = 140; // Flashcards: front (term) + back (answer)
  if (feature === 'quiz' || feature === 'quizzes') {
    tokensPerItem = 360; // MCQ has 4 options, feedback, explanation, metadata
  }

  const rawBudget = baseOverhead + count * tokensPerItem;
  const minFloor = reasoning ? 2560 : 1024;
  const budget = Math.max(minFloor, rawBudget);

  return Math.min(budget, ceiling);
}

/**
 * Resolve the effective AI config for a user: their saved Settings (key stored
 * encrypted) with environment defaults as fallback. The plaintext key exists
 * only inside the server process, never in any API response.
 */
export async function resolveAiConfig(userId) {
  const settings = await prisma.settings.findUnique({ where: { userId } });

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
  if (!apiKey || !model) {
    throw badRequest(
      'AI is not configured yet — set your provider, model and API key in Settings first'
    );
  }
  return { provider, apiKey, model, baseUrl: baseUrl || undefined };
}
