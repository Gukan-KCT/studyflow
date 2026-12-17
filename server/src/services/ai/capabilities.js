import { createCanvas } from '@napi-rs/canvas';
import crypto from 'node:crypto';
import { chatCompletion, AiProviderError } from './provider.js';
import { badRequest } from '../../errors.js';

export const PROBE_VERSION = 'v1';
export const DEFAULT_PROBE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Static registry of known multimodal vision models across major cloud providers.
 * Note: OpenAI-compatible gateways (including Darkbloom) and unknown models are
 * NOT assumed to support vision statically; they must undergo an active probe.
 */
export const KNOWN_VISION_MODELS = {
  gemini: new Set([
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-2.0-flash',
    'gemini-2.0-flash-exp',
    'gemini-1.5-flash',
    'gemini-1.5-pro',
    'gemini-flash-thinking',
  ]),
  openai: new Set([
    'gpt-4o',
    'gpt-4o-mini',
    'gpt-4-turbo',
    'chatgpt-4o-latest',
    'o1',
  ]),
  anthropic: new Set([
    'claude-3-5-sonnet',
    'claude-3-5-haiku',
    'claude-3-opus',
    'claude-3-haiku',
  ]),
  groq: new Set([
    'llama-3.2-11b-vision-preview',
    'llama-3.2-90b-vision-preview',
  ]),
};

export function isKnownVisionModel(provider, model) {
  if (!provider || !model) return false;
  const p = String(provider).toLowerCase();
  const m = String(model).toLowerCase();
  const set = KNOWN_VISION_MODELS[p];
  if (!set) return false;
  for (const known of set) {
    if (m === known || m.startsWith(known)) return true;
  }
  return false;
}

/**
 * In-memory capability resolution cache.
 * Key: SHA256(provider + ":" + normalizedBaseUrl + ":" + modelId + ":" + PROBE_VERSION)
 * Zero API keys are ever stored in the key or cache entries.
 */
const capabilityCache = new Map();

export function computeCapabilityCacheKey({ provider, baseUrl, model }) {
  const normProvider = String(provider ?? '').trim().toLowerCase();
  const normBaseUrl = String(baseUrl ?? '').trim().toLowerCase().replace(/\/+$/, '');
  const normModel = String(model ?? '').trim().toLowerCase();
  const input = `${normProvider}:${normBaseUrl}:${normModel}:${PROBE_VERSION}`;
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function clearCapabilityCache() {
  capabilityCache.clear();
}

export function getCapabilityCacheStats() {
  return {
    size: capabilityCache.size,
    keys: Array.from(capabilityCache.keys()),
  };
}

/**
 * Redact API keys and credentials from error messages and diagnostic payloads.
 */
const CREDENTIAL_PATTERNS = [
  /AIza[0-9A-Za-z_-]{10,}/g, // Google API keys
  /sk-[0-9A-Za-z_-]{8,}/g, // OpenAI/Anthropic/Groq keys
  /(x-goog-api-key[=:]\s*)\S+/gi,
  /(authorization[=:]\s*Bearer\s+)\S+/gi,
  /(api[_-]?key[=:]\s*)\S+/gi,
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
];

export function scrubSecrets(value, apiKey) {
  let str = typeof value === 'string' ? value : JSON.stringify(value);
  if (!str) return '';
  if (apiKey && typeof apiKey === 'string' && apiKey.length > 4) {
    str = str.split(apiKey).join('***REDACTED***');
  }
  for (const re of CREDENTIAL_PATTERNS) {
    str = str.replace(re, (m, p1) => (p1 ? `${p1}***REDACTED***` : '***REDACTED***'));
  }
  return str;
}

/**
 * Deterministically generates a 64x64 PNG with a solid black triangle on a white canvas.
 * Used for active semantic vision shape recognition probing.
 */
export function createProbeTriangleImage() {
  const width = 64;
  const height = 64;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  // Solid white background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  // Solid black triangle: top (32, 10), bottom-right (54, 54), bottom-left (10, 54)
  ctx.fillStyle = '#000000';
  ctx.beginPath();
  ctx.moveTo(32, 10);
  ctx.lineTo(54, 54);
  ctx.lineTo(10, 54);
  ctx.closePath();
  ctx.fill();

  return canvas.toBuffer('image/png');
}

/**
 * Sends a single synthetic triangle probe to test if an endpoint genuinely understands images.
 * Rejects with { supported: false } if anything goes wrong, if image is ignored, or if shape is unrecognized.
 */
export async function probeMultimodalEndpoint({ provider, model, baseUrl, apiKey, signal, timeoutMs = 15_000 }) {
  if (!apiKey && provider !== 'ollama') {
    return {
      supported: false,
      reason: 'No API key provided for capability verification',
      verifiedAt: new Date().toISOString(),
    };
  }

  const probeImageBuffer = createProbeTriangleImage();
  const startedAt = Date.now();

  try {
    const probePrompt = 'Identify the geometric shape in this image. Reply with ONLY one word: circle, square, or triangle.';
    const response = await chatCompletion({
      provider,
      apiKey,
      model,
      baseUrl,
      timeoutMs,
      signal,
      maxTokens: 20,
      temperature: 0.1,
      meta: { feature: 'capability-probe' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: probePrompt },
            { type: 'image', image: probeImageBuffer, mimeType: 'image/png' },
          ],
        },
      ],
    });

    const latencyMs = Date.now() - startedAt;
    const rawText = String(response?.text ?? '').trim();
    const replyText = rawText.toLowerCase();

    // Semantic recognition check: Must recognize "triangle"
    if (replyText.includes('triangle')) {
      return {
        supported: true,
        mode: 'verified-multimodal',
        latencyMs,
        verifiedAt: new Date().toISOString(),
      };
    }

    return {
      supported: false,
      mode: 'probe-failed-recognition',
      reason: `Endpoint did not recognize the test shape (replied: "${scrubSecrets(rawText.slice(0, 80), apiKey)}")`,
      latencyMs,
      verifiedAt: new Date().toISOString(),
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const scrubbedMessage = scrubSecrets(err?.message ?? 'Unknown provider error', apiKey);
    const status = err?.status || (err instanceof AiProviderError ? err.status : 502);

    return {
      supported: false,
      mode: 'probe-error',
      status,
      reason: `Endpoint capability probe failed (${status}): ${scrubbedMessage}`,
      latencyMs,
      verifiedAt: new Date().toISOString(),
    };
  }
}

/**
 * Resolves vision capability for a configured provider, model, and endpoint.
 *
 * Checks in-memory 24-hour TTL cache first.
 * If known cloud vision model (and forceProbe is false), returns static capability.
 * Otherwise, performs active semantic shape recognition probe.
 *
 * Never crashes document processing or throws unhandled errors.
 */
export async function resolveVisionCapability({
  provider,
  model,
  baseUrl,
  apiKey,
  signal,
  timeoutMs = 15_000,
  bypassCache = false,
  forceProbe = false,
  ttlMs = DEFAULT_PROBE_TTL_MS,
} = {}) {
  if (!model) {
    return {
      supported: false,
      reason: 'No model specified for capability check',
      verifiedAt: new Date().toISOString(),
    };
  }

  const cacheKey = computeCapabilityCacheKey({ provider, baseUrl, model });

  if (!bypassCache && !forceProbe) {
    const cached = capabilityCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached, fromCache: true };
    }
  }

  // If statically recognized cloud model and probe not forced:
  if (!forceProbe && isKnownVisionModel(provider, model) && provider !== 'openai-compatible') {
    const result = {
      supported: true,
      mode: 'static-registry',
      latencyMs: 0,
      verifiedAt: new Date().toISOString(),
    };
    capabilityCache.set(cacheKey, {
      ...result,
      expiresAt: Date.now() + ttlMs,
    });
    return result;
  }

  // Active semantic probe required for OpenAI-compatible, Darkbloom, Ollama, Groq, or custom endpoints
  const probeResult = await probeMultimodalEndpoint({
    provider,
    model,
    baseUrl,
    apiKey,
    signal,
    timeoutMs,
  });

  capabilityCache.set(cacheKey, {
    ...probeResult,
    expiresAt: Date.now() + ttlMs,
  });

  return probeResult;
}
//
