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
