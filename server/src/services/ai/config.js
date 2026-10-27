import { prisma } from '../../lib/prisma.js';
import { config } from '../../config.js';
import { decryptSecret } from '../crypto.js';
import { badRequest } from '../../errors.js';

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

const DEFAULT_COMBINE_CHAR_LIMIT = Number(process.env.AI_COMBINE_CHAR_LIMIT) || 8_000;
const DARKBLOOM_COMBINE_CHAR_LIMIT = Number(process.env.DARKBLOOM_COMBINE_CHAR_LIMIT) || 6_000;

export function effectiveCombineCharLimit({ provider, baseUrl } = {}) {
  const url = String(baseUrl ?? '');
  if (/darkbloom/i.test(url)) return DARKBLOOM_COMBINE_CHAR_LIMIT;
  return DEFAULT_COMBINE_CHAR_LIMIT;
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
