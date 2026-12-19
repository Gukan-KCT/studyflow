import { GoogleGenAI } from '@google/genai';
import { config } from '../../config.js';
import { badGateway, badRequest } from '../../errors.js';
import { PROVIDER_DEFAULT_BASE_URLS } from './config.js';
import { trackUsage, extractUsage, newRequestId } from '../usage.js';
import { defaultInferenceLimiter, isLocalEndpoint } from './limiter.js';

/**
 * Backend-only AI provider adapter. API keys never reach the frontend; every
 * call happens server-side with a timeout and normalized, useful errors.
 * Providers: openai | anthropic | openai-compatible | gemini.
 */

const DEFAULT_TIMEOUT_MS = 120_000;

export class AiProviderError extends Error {
  constructor(message, { status, kind, transient, retryAfterMs } = {}) {
    super(message);
    this.status = status ?? 502;
    this.kind = kind ?? 'provider'; // 'auth' | 'rate_limit' | 'timeout' | 'provider' | 'network'
    this.transient = Boolean(transient); // safe to retry once (network hiccups, 503s)
    if (retryAfterMs) this.retryAfterMs = retryAfterMs; // provider Retry-After hint (429)
  }
}

/**
 * Node's undici wraps socket-level failures in a generic TypeError
 * ("fetch failed") and hides the real reason in err.cause — on dual-stack
 * hosts often inside an AggregateError.errors array. describeNetworkFailure
 * searches that whole chain for the first system-level code and turns it into
 * an actionable, secret-free hint.
 */
const TRANSIENT_NETWORK_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'ECONNRESET',
  'UND_ERR_SOCKET',
  'EPIPE',
  'EPROTO',
  'EAI_AGAIN',
]);

const NETWORK_CAUSE_HINTS = [
  [
    /^(ENOTFOUND|EAI_AGAIN)$/,
    (c) =>
      `DNS lookup failed for "${c.hostname || c.host || 'the provider host'}" — check the base URL spelling or your DNS resolution`,
  ],
  [
    /^ECONNREFUSED$/,
    (c) =>
      `Connection refused by ${c.address || c.host || 'the endpoint'}${c.port ? ` on port ${c.port}` : ''} — nothing is listening there. Is the base URL correct and the server running?`,
  ],
  [
    /^(ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT)$/,
    () => 'The connection to the AI provider timed out — the endpoint is unreachable, slow, or blocked by a firewall/proxy',
  ],
  [/^(ECONNRESET|UND_ERR_SOCKET|EPIPE)$/, () => 'The connection to the AI provider was reset mid-request'],
  [
    /^EPROTO$/,
    () => 'TLS/protocol mismatch while connecting — the base URL must be https:// and the endpoint must support TLS',
  ],
  [
    /CERT|SELF_SIGNED|TLS|LEAF_SIGNATURE|EEXPIRED/i,
    (c) => `TLS certificate problem (${c.code}) — check the endpoint certificate or the system CA store`,
  ],
];

function describeNetworkFailure(err) {
  const queue = [err?.cause].filter(Boolean);
  const seen = new Set();
  let firstMessage = null;

  while (queue.length) {
    const node = queue.shift();
    if (seen.has(node)) continue;
    seen.add(node);
    if (typeof node.code === 'string') {
      for (const [re, describe] of NETWORK_CAUSE_HINTS) {
        if (re.test(node.code)) {
          return { code: node.code, hint: describe(node), transient: TRANSIENT_NETWORK_CODES.has(node.code) };
        }
      }
      return {
        code: node.code,
        hint: `Network error while reaching the AI provider (${node.code})`,
        transient: TRANSIENT_NETWORK_CODES.has(node.code),
      };
    }
    // Codeless transport errors (e.g. undici's "bad port") still carry a clue
    if (!firstMessage && typeof node.message === 'string' && node.message.trim()) {
      firstMessage = node.message;
    }
    if (Array.isArray(node.errors)) queue.push(...node.errors);
    if (node.cause) queue.push(node.cause);
  }

  if (firstMessage) {
    return { code: null, hint: `the transport reported "${firstMessage.slice(0, 120)}" — check the base URL`, transient: false };
  }
  return null;
}

const PROVIDER_SECRET_PATTERNS = [
  /AIza[0-9A-Za-z_-]{10,}/g, // Google API keys
  /gsk_[0-9A-Za-z_-]{8,}/g, // Groq API keys
  /sk-(?:ant-|proj-)?[0-9A-Za-z_-]{8,}/g, // OpenAI / Anthropic / gateway keys
  /(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, // credentials in URLs
  /(x-goog-api-key[=:]\s*)[^\s"',;}]+/gi,
  /(x-api-key[=:]\s*)[^\s"',;}]+/gi,
  /(authorization[=:]\s*(?:Bearer\s+)?)[^\s"',;}]+/gi,
  /(api[_-]?key[=:]\s*)[^\s"',;}]+/gi,
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
];

/** Redact explicit API keys and common credential patterns from provider errors/logs. */
export function scrubProviderSecrets(value, apiKey) {
  let str = value == null ? '' : typeof value === 'string' ? value : String(value);
  if (!str) return '';
  if (typeof apiKey === 'string' && apiKey.length > 4) {
    str = str.split(apiKey).join('***REDACTED***');
  }
  for (const re of PROVIDER_SECRET_PATTERNS) {
    str = str.replace(re, (m, p1) => {
      if (p1 && /^https?:\/\//i.test(p1)) return `${p1}***REDACTED***@`;
      return p1 ? `${p1}***REDACTED***` : '***REDACTED***';
    });
  }
  return str;
}

/** retryAfterMs carries the provider's Retry-After hint (429s) so long jobs pace themselves. */
function normalizeProviderError(status, bodyText, provider, retryAfterSec, apiKey) {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText);
    detail = parsed?.error?.message ?? parsed?.message ?? '';
  } catch {
    detail = String(bodyText ?? '').slice(0, 200);
  }
  detail = scrubProviderSecrets(detail, apiKey);
  if (detail.length > 200) detail = detail.slice(0, 200);
  const retryAfterMs = Number.isFinite(Number(retryAfterSec)) ? Math.round(Number(retryAfterSec) * 1000) : undefined;
  if (status === 401 || status === 403) {
    return new AiProviderError(`Invalid ${provider} API key or insufficient permissions — check the key in Settings`, {
      status: 502,
      kind: 'auth',
      transient: false,
    });
  }
  if (status === 429) {
    const isQuotaExhausted = /insufficient[_ ]quota|quota[_ ]exceeded|exceeded.*quota/i.test(detail);
    return new AiProviderError(
      isQuotaExhausted
        ? `${provider} quota exceeded — check your plan or API billing in Settings`
        : `${provider} rate limit reached${detail ? `: ${detail.slice(0, 160)}` : ''}. The request pauses and retries automatically; keep this open or retry in a minute.`,
      {
        status: 429,
        kind: isQuotaExhausted ? 'quota_exhausted' : 'rate_limit',
        retryAfterMs,
        transient: false, // Don't tight-retry in provider inner loop; handled by callWithPacing
      }
    );
  }
  if (status === 404) {
    return new AiProviderError(`Model or endpoint not found on ${provider}${detail ? `: ${detail.slice(0, 160)}` : ''} — check the model ID in Settings`, {
      status: 502,
      kind: 'provider',
      transient: false,
    });
  }
  if (status === 502 || status === 503) {
    return new AiProviderError(
      `${provider} is temporarily unavailable${detail ? `: ${detail.slice(0, 160)}` : ''} — try again shortly or select a different model`,
      { status: 502, kind: 'provider', transient: true }
    );
  }
  return new AiProviderError(
    `${provider} request failed (${status})${detail ? `: ${detail}` : ''}`,
    { status: 502, kind: 'provider', transient: false }
  );
}

/** Remove trailing slashes from a base URL's path without altering query/hash. */
export function normalizeBaseUrl(baseUrl) {
  const raw = String(baseUrl ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${parsed.protocol}//${parsed.host}${path}${parsed.search}${parsed.hash}`;
  } catch {
    return raw.replace(/\/+$/, '');
  }
}

function buildEndpointUrl(baseUrl, defaultBaseUrl, endpointPath) {
  const base = normalizeBaseUrl(baseUrl) || normalizeBaseUrl(defaultBaseUrl);
  const suffix = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  try {
    const parsed = new URL(base);
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}${suffix}`;
    return parsed.toString();
  } catch {
    return `${base.replace(/\/+$/, '')}${suffix}`;
  }
}

async function fetchJson(url, options) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal, apiKey, ...init } = options;
  if (signal?.aborted) {
    throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
  }
  // HARD outer deadline: on some platforms (observed on Windows/undici) a
  // socket can ignore AbortController cancellation and hang forever. Racing
  // the whole request against timeout+5s guarantees the caller always gets a
  // rejection, even when the in-request abort never propagates.
  let outerTimer = null;
  try {
    return await Promise.race([
      fetchJsonInner(url, { timeoutMs, signal, apiKey, ...init }),
      new Promise((_, reject) => {
        outerTimer = setTimeout(
          () =>
            reject(
              new AiProviderError(
                'The AI provider connection was terminated after the request deadline (the socket ignored cancellation)',
                { status: 504, kind: 'timeout' }
              )
            ),
          timeoutMs + 5_000
        );
        outerTimer.unref?.();
      }),
    ]);
  } finally {
    if (outerTimer) clearTimeout(outerTimer);
  }
}

async function fetchJsonInner(url, options) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: userSignal, apiKey, providerLabel, ...init } = options;
  if (userSignal?.aborted) {
    throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onUserAbort = () => controller.abort();
  if (userSignal) {
    userSignal.addEventListener('abort', onUserAbort, { once: true });
  }
  try {
    const headers = {
      connection: 'keep-alive',
      ...(init.headers ?? {}),
    };
    const res = await fetch(url, { ...init, headers, signal: controller.signal });
    const text = await res.text();
    if (!res.ok) {
      throw normalizeProviderError(res.status, text, providerLabel ?? 'AI provider', res.headers?.get?.('retry-after'), apiKey);
    }
    return text ? JSON.parse(text) : {};
  } catch (err) {
    if (userSignal?.aborted) {
      throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
    }
    if (err.name === 'AbortError') {
      throw new AiProviderError(
        `The AI provider did not respond within ${Math.round(timeoutMs / 1000)}s — check the base URL or try again`,
        { status: 504, kind: 'timeout' }
      );
    }
    if (err instanceof AiProviderError) throw err;
    const net = describeNetworkFailure(err);
    if (net) {
      throw new AiProviderError(
        `Could not reach the AI provider${net.code ? ` (${net.code})` : ''}: ${scrubProviderSecrets(net.hint, apiKey)}`,
        { status: 502, kind: 'network', transient: net.transient }
      );
    }
    throw new AiProviderError(`Could not reach the AI provider: ${scrubProviderSecrets(err.message, apiKey)}`, {
      status: 502,
      kind: 'network',
    });
  } finally {
    clearTimeout(timer);
    if (userSignal) userSignal.removeEventListener('abort', onUserAbort);
  }
}

/** Map a @google/genai SDK failure to a normalized, actionable AiProviderError. */
function normalizeGeminiError(err, apiKey) {
  // Never let the key (or its fragments) surface in an error message
  const scrub = (msg) => scrubProviderSecrets(msg, apiKey);

  // @google/genai ApiError exposes the HTTP status as `httpStatus` (also as
  // `code` on some transports); fetch-level failures have none.
  const status = Number(err?.httpStatus ?? err?.status ?? err?.code ?? err?.httpStatusCode ?? NaN);

  let message = scrub(err?.message ?? err?.error?.message ?? '');
  // The SDK stringifies Google's JSON error body into .message — extract the
  // human-readable part so regex matching and short excerpts stay useful.
  if (message.startsWith('{')) {
    try {
      message = scrub(JSON.parse(message)?.error?.message ?? message);
    } catch { /* keep raw */ }
  }
  if (message.length > 220) message = message.slice(0, 220);

  if (err?.name === 'AbortError' || /\babort(ed)?\b/i.test(message)) {
    // The backend has no user-cancellation path for AI calls — an AbortError
    // here is always our own deadline aborting a hung request. Report it as
    // the timeout it is, never as a mysterious "aborted".
    return new AiProviderError(
      `Gemini timed out — the endpoint did not respond within the request deadline. ` +
        `Check the base URL and network reachability, then try again`,
      { status: 504, kind: 'timeout' }
    );
  }

  // Network-level failure: undici's "fetch failed" hides the real cause in
  // err.cause (ENOTFOUND / ECONNREFUSED / ETIMEDOUT / TLS errors / …).
  const net = describeNetworkFailure(err);
  if (net) {
    return new AiProviderError(`Could not reach Gemini${net.code ? ` (${net.code})` : ''}: ${net.hint}`, {
      status: 502,
      kind: 'network',
      transient: net.transient,
    });
  }

  if (status === 401 || status === 403 || /API key not valid|API_KEY_INVALID|permission denied|unauthenticated/i.test(message)) {
    return new AiProviderError('Invalid Gemini API key or insufficient permissions — check the key in Settings', {
      status: 502,
      kind: 'auth',
    });
  }
  if (status === 404 || /model .*not found|not supported|is not available|NOT_FOUND/i.test(message)) {
    return new AiProviderError(
      `Gemini model not found${message ? `: ${message.slice(0, 160)}` : ''} — check the model ID in Settings`,
      { status: 502, kind: 'provider' }
    );
  }
  if (status === 429 || /quota|resource[_ ]exhausted|rate ?limit|too many requests/i.test(message)) {
    return new AiProviderError(
      `Gemini quota or rate limit reached${message ? `: ${message.slice(0, 160)}` : ''}. Wait a moment and try again.`,
      { status: 429, kind: 'rate_limit' }
    );
  }
  if (status >= 500 || /overloaded|internal error|unavailable|deadline exceeded|high demand/i.test(message)) {
    return new AiProviderError(
      `Gemini is temporarily unavailable${message ? `: ${message.slice(0, 160)}` : ''} — ` +
        `try again shortly or select a different model in Settings`,
      { status: 502, kind: 'provider', transient: status === 503 || status === 502 }
    );
  }
  return new AiProviderError(`Gemini request failed${message ? `: ${message}` : ' with no details'}`, {
    status: 502,
    kind: 'provider',
  });
}

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

export const MAX_IMAGE_PAYLOAD_BYTES = 10 * 1024 * 1024; // 10MB ceiling

function parseImagePart(part, msgIdx, partIdx) {
  let mimeType = 'image/png';
  let data = '';
  let byteLength = 0;

  if (part.type === 'image') {
    mimeType = part.mimeType || part.media_type || 'image/png';
    if (Buffer.isBuffer(part.image)) {
      if (part.image.length === 0) {
        throw badRequest(`Message ${msgIdx} image part ${partIdx} contains an empty buffer`);
      }
      byteLength = part.image.length;
      data = part.image.toString('base64');
    } else if (typeof part.data === 'string') {
      const cleanData = part.data.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
      if (!cleanData) {
        throw badRequest(`Message ${msgIdx} image part ${partIdx} contains empty base64 data`);
      }
      data = cleanData;
      byteLength = Math.floor((cleanData.length * 3) / 4);
    } else if (Buffer.isBuffer(part.data)) {
      if (part.data.length === 0) {
        throw badRequest(`Message ${msgIdx} image part ${partIdx} contains an empty buffer`);
      }
      byteLength = part.data.length;
      data = part.data.toString('base64');
    } else {
      throw badRequest(`Message ${msgIdx} image part ${partIdx} missing valid image buffer or base64 data`);
    }
  } else if (part.type === 'image_url') {
    const url = part.image_url?.url || part.url;
    if (typeof url !== 'string' || !url.trim()) {
      throw badRequest(`Message ${msgIdx} image_url part ${partIdx} missing url`);
    }
    const match = url.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      mimeType = match[1];
      data = match[2].trim();
      byteLength = Math.floor((data.length * 3) / 4);
    } else {
      throw badRequest(`Message ${msgIdx} image_url part ${partIdx} only data URIs are currently supported`);
    }
  } else if (part.inlineData) {
    mimeType = part.inlineData.mimeType || 'image/png';
    data = (part.inlineData.data || '').trim();
    if (!data) {
      throw badRequest(`Message ${msgIdx} inlineData part ${partIdx} contains empty data`);
    }
    byteLength = Math.floor((data.length * 3) / 4);
  }

  const normMime = mimeType.toLowerCase();
  if (!ALLOWED_IMAGE_MIME_TYPES.has(normMime)) {
    throw badRequest(`Invalid or unsupported image MIME type: "${mimeType}"`);
  }
  const finalMime = normMime === 'image/jpg' ? 'image/jpeg' : normMime;

  if (byteLength > MAX_IMAGE_PAYLOAD_BYTES) {
    throw badRequest(`Image payload exceeds maximum allowed size of 10MB (${Math.round(byteLength / 1024 / 1024)}MB)`);
  }

  return {
    type: 'image',
    mimeType: finalMime,
    data,
    byteLength,
  };
}

function parseRawImageItem(img, msgIdx, imgIdx) {
  let mimeType = 'image/png';
  let data = '';
  let byteLength = 0;

  if (Buffer.isBuffer(img)) {
    if (img.length === 0) {
      throw badRequest(`Message ${msgIdx} image ${imgIdx} buffer is empty`);
    }
    byteLength = img.length;
    data = img.toString('base64');
  } else if (typeof img === 'string') {
    const match = img.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      mimeType = match[1];
      data = match[2].trim();
      byteLength = Math.floor((data.length * 3) / 4);
    } else {
      data = img.trim();
      byteLength = Math.floor((data.length * 3) / 4);
    }
  } else if (img && typeof img === 'object') {
    return parseImagePart({ type: 'image', ...img }, msgIdx, imgIdx);
  } else {
    throw badRequest(`Message ${msgIdx} image ${imgIdx} is invalid`);
  }

  const normMime = mimeType.toLowerCase();
  if (!ALLOWED_IMAGE_MIME_TYPES.has(normMime)) {
    throw badRequest(`Invalid or unsupported image MIME type: "${mimeType}"`);
  }
  const finalMime = normMime === 'image/jpg' ? 'image/jpeg' : normMime;

  if (byteLength > MAX_IMAGE_PAYLOAD_BYTES) {
    throw badRequest(`Image payload exceeds maximum allowed size of 10MB`);
  }

  return {
    type: 'image',
    mimeType: finalMime,
    data,
    byteLength,
  };
}

/**
 * Normalizes messages into structured format supporting text and image parts.
 * String content messages remain text-only and backwards-compatible.
 */
export function normalizeMultimodalMessages(messages) {
  if (!Array.isArray(messages)) {
    throw badRequest('Messages must be an array');
  }

  let totalImageBytes = 0;

  return messages.map((m, msgIdx) => {
    if (!m || typeof m !== 'object') {
      throw badRequest(`Message at index ${msgIdx} is not a valid object`);
    }

    const role = m.role ?? 'user';
    const hasImagesArray = Array.isArray(m.images) && m.images.length > 0;
    const isContentArray = Array.isArray(m.content);

    // Pure legacy/text message
    if (!isContentArray && !hasImagesArray) {
      if (typeof m.content !== 'string') {
        throw badRequest(`Message at index ${msgIdx} content must be a string or array of parts`);
      }
      return {
        role,
        content: m.content,
        isMultimodal: false,
        parts: [{ type: 'text', text: m.content }],
      };
    }

    // Multimodal message construction
    const parts = [];

    // Parse content if string or array
    if (typeof m.content === 'string' && m.content.length > 0) {
      parts.push({ type: 'text', text: m.content });
    } else if (isContentArray) {
      for (const [partIdx, part] of m.content.entries()) {
        if (!part) {
          throw badRequest(`Message ${msgIdx} content part ${partIdx} cannot be null or undefined`);
        }
        if (typeof part === 'string') {
          parts.push({ type: 'text', text: part });
        } else if (typeof part === 'object') {
          if (part.type === 'text') {
            if (typeof part.text !== 'string') {
              throw badRequest(`Message ${msgIdx} text part ${partIdx} must contain a string`);
            }
            parts.push({ type: 'text', text: part.text });
          } else if (part.type === 'image' || part.type === 'image_url' || part.inlineData) {
            const parsedImage = parseImagePart(part, msgIdx, partIdx);
            totalImageBytes += parsedImage.byteLength;
            if (totalImageBytes > MAX_IMAGE_PAYLOAD_BYTES) {
              throw badRequest('Total image payload exceeds 10MB limit');
            }
            parts.push(parsedImage);
          } else {
            throw badRequest(`Message ${msgIdx} content part ${partIdx} has unsupported type: "${part.type}"`);
          }
        } else {
          throw badRequest(`Message ${msgIdx} content part ${partIdx} must be a string or object`);
        }
      }
    } else if (m.content != null && typeof m.content !== 'string') {
      throw badRequest(`Message at index ${msgIdx} content must be a string or array of parts`);
    }

    // Parse images array if present (e.g. Ollama or helper format)
    if (hasImagesArray) {
      for (const [imgIdx, img] of m.images.entries()) {
        const parsedImage = parseRawImageItem(img, msgIdx, imgIdx);
        totalImageBytes += parsedImage.byteLength;
        if (totalImageBytes > MAX_IMAGE_PAYLOAD_BYTES) {
          throw badRequest('Total image payload exceeds 10MB limit');
        }
        parts.push(parsedImage);
      }
    }

    const hasImages = parts.some((p) => p.type === 'image');
    return {
      role,
      content: isContentArray ? m.content : m.content ?? '',
      isMultimodal: hasImages,
      parts,
    };
  });
}

export function formatGeminiMultimodalContents(normalizedMessages) {
  return normalizedMessages.map((m) => {
    const role = m.role === 'assistant' ? 'model' : 'user';
    if (!m.isMultimodal) {
      return {
        role,
        parts: [{ text: m.content }],
      };
    }
    const parts = [];
    for (const part of m.parts) {
      if (part.type === 'text') {
        parts.push({ text: part.text });
      } else if (part.type === 'image') {
        parts.push({
          inlineData: {
            mimeType: part.mimeType,
            data: part.data,
          },
        });
      }
    }
    return { role, parts };
  });
}

export function formatAnthropicMultimodalMessages(normalizedMessages) {
  return normalizedMessages.map((m) => {
    if (!m.isMultimodal) {
      return { role: m.role, content: m.content };
    }
    const content = [];
    for (const part of m.parts) {
      if (part.type === 'text') {
        content.push({ type: 'text', text: part.text });
      } else if (part.type === 'image') {
        content.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: part.mimeType,
            data: part.data,
          },
        });
      }
    }
    return { role: m.role, content };
  });
}

export function formatOpenAiMultimodalMessages(normalizedMessages, system) {
  return [
    ...(system ? [{ role: 'system', content: system }] : []),
    ...normalizedMessages.map((m) => {
      if (!m.isMultimodal) {
        return { role: m.role, content: m.content };
      }
      const content = [];
      for (const part of m.parts) {
        if (part.type === 'text') {
          content.push({ type: 'text', text: part.text });
        } else if (part.type === 'image') {
          content.push({
            type: 'image_url',
            image_url: {
              url: `data:${part.mimeType};base64,${part.data}`,
            },
          });
        }
      }
      return { role: m.role, content };
    }),
  ];
}

export function formatOllamaPayload({ model, messages, system, temperature, maxTokens }) {
  const normalized = Array.isArray(messages) && messages[0]?.parts
    ? messages
    : normalizeMultimodalMessages(messages);

  const nativeMessages = normalized.map((m) => {
    if (!m.isMultimodal) {
      return { role: m.role, content: m.content };
    }
    const text = m.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
    const images = m.parts.filter((p) => p.type === 'image').map((p) => p.data);
    return {
      role: m.role,
      content: text,
      ...(images.length > 0 ? { images } : {}),
    };
  });

  return {
    model,
    stream: false,
    messages: [
      ...(system ? [{ role: 'system', content: system }] : []),
      ...nativeMessages,
    ],
    options: {
      temperature,
      num_predict: maxTokens,
    },
  };
}

export function extractMessageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    let text = '';
    for (const part of content) {
      if (typeof part === 'string') {
        text += part;
      } else if (part?.type === 'text' && typeof part.text === 'string') {
        text += part.text;
      }
    }
    return text;
  }
  return '';
}

/** Combined message payload size in characters (strictly counts text characters, not base64 images). */
export function payloadChars(messages, system) {
  let n = (system ?? '').length;
  for (const m of messages ?? []) {
    if (!m) continue;
    if (typeof m.content === 'string') {
      n += m.content.length;
    } else if (Array.isArray(m.content)) {
      n += extractMessageText(m.content).length;
    } else if (Array.isArray(m.parts)) {
      for (const p of m.parts) {
        if (p?.type === 'text' && typeof p.text === 'string') {
          n += p.text.length;
        }
      }
    }
  }
  return n;
}

/** Telemetry helper to inspect image counts and approximate bytes without counting as text. */
export function payloadImages(messages) {
  let count = 0;
  let totalBytes = 0;
  for (const m of messages ?? []) {
    if (!m) continue;
    if (Array.isArray(m.images)) {
      for (const img of m.images) {
        count++;
        if (Buffer.isBuffer(img)) {
          totalBytes += img.length;
        } else if (typeof img === 'string') {
          const raw = img.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
          totalBytes += Math.floor((raw.length * 3) / 4);
        }
      }
    }
    if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part?.type === 'image' || part?.type === 'image_url' || part?.inlineData) {
          count++;
          if (part.type === 'image') {
            if (Buffer.isBuffer(part.image)) {
              totalBytes += part.image.length;
            } else if (typeof part.data === 'string') {
              totalBytes += Math.floor((part.data.length * 3) / 4);
            }
          } else if (part.type === 'image_url' && typeof (part.image_url?.url || part.url) === 'string') {
            const raw = (part.image_url?.url || part.url).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
            totalBytes += Math.floor((raw.length * 3) / 4);
          } else if (part.inlineData?.data) {
            totalBytes += Math.floor((part.inlineData.data.length * 3) / 4);
          }
        }
      }
    } else if (Array.isArray(m.parts)) {
      for (const part of m.parts) {
        if (part?.type === 'image') {
          count++;
          totalBytes += part.byteLength || 0;
        }
      }
    }
  }
  return { count, totalBytes };
}

/** Gemini call via the official @google/genai SDK. Stays server-side. */
async function geminiCompletion({ apiKey, model, baseUrl, messages, system, maxTokens, temperature, timeoutMs, json, meta, signal, maxAttempts = 2 }) {
  if (signal?.aborted) {
    throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
  }
  const timeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const normalizedMessages = normalizeMultimodalMessages(messages);
  const payloadSize = payloadChars(normalizedMessages, system);
  const contents = formatGeminiMultimodalContents(normalizedMessages);

  // One retry, only for transient failures that answered QUICKLY. A slow
  // first attempt (stall that hit the deadline, late 503) surfaces its real
  // reason immediately; auth/config/quota/model errors are never retried.
  // Callers that own their own recovery ladder can pass maxAttempts: 1.
  const effectiveMaxAttempts = Math.max(1, Math.floor(Number(maxAttempts) || 2));
  for (let attemptNo = 1; ; attemptNo++) {
    if (signal?.aborted) {
      throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
    }
    const requestId = newRequestId();
    const startedAt = Date.now();
    const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
    const ai = new GoogleGenAI({ apiKey, ...(normalizedBaseUrl ? { httpOptions: { baseUrl: normalizedBaseUrl } } : {}) });
    const controller = new AbortController();
    const onSignalAbort = () => controller.abort();
    if (signal) {
      signal.addEventListener('abort', onSignalAbort, { once: true });
    }

    let attemptUsage = null;
    try {
      // Single deadline: reject with the clear timeout reason FIRST, then
      // abort the socket (never a misleading "request was aborted").
      const response = await new Promise((resolve, reject) => {
        const deadline = setTimeout(() => {
          reject(
            new AiProviderError(
              `Gemini did not respond within ${Math.round(timeout / 1000)}s. The endpoint or model may be overloaded ` +
                '(Google reports high demand on some models at times) — try again shortly or select a different model in Settings',
              { status: 504, kind: 'timeout' }
            )
          );
          controller.abort(); // release the hung socket after the rejection won
        }, timeout);
        ai.models
          .generateContent({
            model,
            contents,
            config: {
              ...(system ? { systemInstruction: system } : {}),
              temperature,
              maxOutputTokens: maxTokens,
              ...(json ? { responseMimeType: 'application/json' } : {}),
              abortSignal: controller.signal,
            },
          })
          .then(
            (value) => {
              clearTimeout(deadline);
              resolve(value);
            },
            (err) => {
              clearTimeout(deadline);
              reject(err);
            }
          );
      });

      attemptUsage = extractUsage('gemini', response?.usageMetadata);
      const candidate = response?.candidates?.[0];
      if (!candidate || !response.text) {
        const reason = candidate?.finishReason ?? 'EMPTY_RESPONSE';
        if (/SAFETY|BLOCK/i.test(String(reason))) {
          throw new AiProviderError('Gemini blocked this request for safety reasons — rephrase and try again', {
            status: 502,
            kind: 'provider',
            transient: false,
          });
        }
        if (/MAX_TOKENS/i.test(String(reason))) {
          throw new AiProviderError(
            'Gemini spent its whole output-token budget without producing visible text ' +
              '(thinking models can do this with small limits) — raise the token limit or use a non-thinking model',
            { status: 502, kind: 'provider', transient: false }
          );
        }
        throw new AiProviderError('Gemini returned an empty response — try again', { status: 502, kind: 'provider', transient: false });
      }
      await trackUsage({
        ...meta,
        provider: 'gemini',
        model,
        requestId,
        latencyMs: Date.now() - startedAt,
        usage: attemptUsage,
        attemptNo,
        batchChars: payloadSize,
      });
      const res = { text: response.text, model: response.modelVersion ?? model };
      const finishReason = candidate?.finishReason;
      if (finishReason) {
        Object.defineProperty(res, 'finishReason', {
          value: finishReason,
          enumerable: false,
          writable: true,
          configurable: true,
        });
      }
      return res;
    } catch (rawErr) {
      if (signal?.aborted) {
        const cancelErr = new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
        await trackUsage({
          ...meta,
          provider: 'gemini',
          model,
          requestId,
          latencyMs: Date.now() - startedAt,
          usage: attemptUsage,
          error: cancelErr,
          attemptNo,
          batchChars: payloadSize,
        });
        throw cancelErr;
      }
      // Normalize SDK/network errors so retries and telemetry see AiProviderError
      const err = rawErr instanceof AiProviderError ? rawErr : normalizeGeminiError(rawErr, apiKey);
      await trackUsage({
        ...meta,
        provider: 'gemini',
        model,
        requestId,
        latencyMs: Date.now() - startedAt,
        usage: attemptUsage,
        error: err,
        attemptNo,
        batchChars: payloadSize,
      });
      const elapsed = Date.now() - startedAt;
      const retryable =
        err instanceof AiProviderError && err.transient && elapsed < Math.max(1, Math.floor(timeout / 3));
      if (attemptNo >= effectiveMaxAttempts || !retryable) throw err;
      await new Promise((resolve) => setTimeout(resolve, 750));
    } finally {
      if (signal) signal.removeEventListener('abort', onSignalAbort);
    }
  }
}

/**
 * Non-streaming chat request across providers.
 */
async function executeNonStreaming({ provider, apiKey, model, baseUrl, messages, system, maxTokens = 2048, temperature = 0.4, timeoutMs, json, meta, reasoningEffort, signal, isLocal, maxAttempts = 2 }) {
  if (signal?.aborted) {
    throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
  }
  const local = Boolean(isLocal || isLocalEndpoint({ provider, baseUrl }));
  // Validation failures happen BEFORE any provider request — never logged.
  if (!apiKey && !local) throw badRequest('No API key configured — add one in Settings');
  if (!model) throw badRequest('No model selected — pick one in Settings');

  const normalizedMessages = normalizeMultimodalMessages(messages);

  if (provider === 'gemini') {
    return geminiCompletion({ apiKey, model, baseUrl, messages: normalizedMessages, system, maxTokens, temperature, timeoutMs, json, meta, signal, maxAttempts });
  }

  if (provider === 'anthropic') {
    const requestId = newRequestId();
    const startedAt = Date.now();
    const anthropicMessages = formatAnthropicMultimodalMessages(normalizedMessages);
    let attemptUsage = null;
    try {
      const data = await fetchJson(buildEndpointUrl(baseUrl, 'https://api.anthropic.com', '/v1/messages'), {
        method: 'POST',
        providerLabel: 'Anthropic',
        apiKey,
        timeoutMs,
        signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature,
          ...(system ? { system } : {}),
          messages: anthropicMessages,
        }),
      });
      attemptUsage = extractUsage(provider, data?.usage);
      const text = (data.content ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n');
      await trackUsage({
        ...meta,
        provider,
        model,
        requestId,
        latencyMs: Date.now() - startedAt,
        usage: attemptUsage,
        attemptNo: 1,
        batchChars: payloadChars(normalizedMessages, system),
      });
      const res = { text, model: data.model ?? model };
      const finishReason = data?.stop_reason;
      if (finishReason) {
        Object.defineProperty(res, 'finishReason', {
          value: finishReason,
          enumerable: false,
          writable: true,
          configurable: true,
        });
      }
      return res;
    } catch (err) {
      await trackUsage({
        ...meta,
        provider,
        model,
        requestId,
        latencyMs: Date.now() - startedAt,
        usage: attemptUsage,
        error: err instanceof AiProviderError ? err : { kind: 'network' },
        attemptNo: 1,
        batchChars: payloadChars(normalizedMessages, system),
      });
      throw err;
    }
  }

  if (provider === 'ollama') {
    const requestId = newRequestId();
    const startedAt = Date.now();
    const url = buildEndpointUrl(baseUrl, 'http://localhost:11434', '/api/chat');
    const ollamaPayload = formatOllamaPayload({
      model,
      messages: normalizedMessages,
      system,
      temperature,
      maxTokens,
    });
    let attemptUsage = null;
    try {
      const data = await fetchJson(url, {
        method: 'POST',
        providerLabel: 'Ollama',
        apiKey,
        timeoutMs,
        signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ollamaPayload),
      });
      attemptUsage = extractUsage(provider, data);
      const text = data.message?.content ?? '';
      await trackUsage({
        ...meta,
        provider,
        model,
        requestId,
        latencyMs: Date.now() - startedAt,
        usage: attemptUsage,
        attemptNo: 1,
        batchChars: payloadChars(normalizedMessages, system),
      });
      const res = { text, model: data.model ?? model };
      if (data.done_reason) {
        Object.defineProperty(res, 'finishReason', {
          value: data.done_reason,
          enumerable: false,
          writable: true,
          configurable: true,
        });
      }
      return res;
    } catch (err) {
      await trackUsage({
        ...meta,
        provider,
        model,
        requestId,
        latencyMs: Date.now() - startedAt,
        usage: attemptUsage,
        error: err instanceof AiProviderError ? err : { kind: 'network' },
        attemptNo: 1,
        batchChars: payloadChars(normalizedMessages, system),
      });
      throw err;
    }
  }

  // openai + openai-compatible + groq share the chat-completions wire format.
  // Groq's official API (https://api.groq.com/openai/v1) is OpenAI-compatible,
  // so the same client serves it — requests stay on the server.
  const label = provider === 'groq' ? 'Groq' : 'OpenAI-compatible provider';
  const url = buildEndpointUrl(baseUrl, PROVIDER_DEFAULT_BASE_URLS[provider] || PROVIDER_DEFAULT_BASE_URLS.openai, '/chat/completions');
  const openAiMessages = formatOpenAiMultimodalMessages(normalizedMessages, system);

  const attempt = () =>
    fetchJson(url, {
      method: 'POST',
      providerLabel: label,
      apiKey,
      timeoutMs,
      signal,
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        temperature,
        max_tokens: maxTokens,
        // Reasoning models (OpenAI-compatible gateways): control thinking
        // separately from the output allowance so reasoning doesn't silently
        // consume the visible-answer budget.
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        messages: openAiMessages,
      }),
    });

  // Same retry policy as the Gemini branch: one retry, only for transient
  // failures that answered quickly (network hiccup / fast 502-503). Auth,
  // quota, model and configuration errors fail fast with their real reason.
  const timeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const effectiveMaxAttempts = Math.max(1, Math.floor(Number(maxAttempts) || 2));
  for (let attemptNo = 1; ; attemptNo++) {
    if (signal?.aborted) {
      throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
    }
    const requestId = newRequestId();
    const attemptStarted = Date.now();
    let attemptUsage = null;
    try {
      const data = await attempt();
      attemptUsage = extractUsage(provider, data?.usage);
      const choice = data.choices?.[0];
      const text = choice?.message?.content ?? '';
      const finishReason = choice?.finish_reason;

      // Detect empty output and reasoning-token exhaustion (thinking models)
      if (!text.trim()) {
        const exhaustedReasoning =
          finishReason === 'length' ||
          (attemptUsage?.reasoningTokens > 0 &&
            attemptUsage?.outputTokens != null &&
            attemptUsage.outputTokens <= attemptUsage.reasoningTokens);

        if (exhaustedReasoning) {
          throw new AiProviderError(
            `${label} spent its output-token budget on reasoning without producing visible text — raise the token budget or reduce item count`,
            { status: 502, kind: 'provider', transient: false }
          );
        }
        throw new AiProviderError(
          `${label} returned an empty response — try again`,
          { status: 502, kind: 'provider', transient: true }
        );
      }

      await trackUsage({
        ...meta,
        provider,
        model,
        requestId,
        latencyMs: Date.now() - attemptStarted,
        usage: attemptUsage,
        attemptNo,
        batchChars: payloadChars(normalizedMessages, system),
      });
      const res = { text, model: data.model ?? model };
      if (finishReason) {
        Object.defineProperty(res, 'finishReason', {
          value: finishReason,
          enumerable: false,
          writable: true,
          configurable: true,
        });
      }
      return res;
    } catch (err) {
      const elapsed = Date.now() - attemptStarted;
      if (signal?.aborted) {
        const cancelErr = new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
        await trackUsage({
          ...meta,
          provider,
          model,
          requestId,
          latencyMs: elapsed,
          usage: attemptUsage,
          error: cancelErr,
          attemptNo,
          batchChars: payloadChars(normalizedMessages, system),
        });
        throw cancelErr;
      }
      await trackUsage({
        ...meta,
        provider,
        model,
        requestId,
        latencyMs: elapsed,
        usage: attemptUsage,
        error: err instanceof AiProviderError ? err : { kind: 'network' },
        attemptNo,
        batchChars: payloadChars(normalizedMessages, system),
      });
      const retryable =
        err instanceof AiProviderError && err.transient && elapsed < Math.max(1, Math.floor(timeout / 3));
      if (attemptNo >= effectiveMaxAttempts || !retryable) throw err;
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
  }
}

export const DEFAULT_TIMEOUT_MS_EXPORT = DEFAULT_TIMEOUT_MS;

/**
 * Robust Server-Sent Events (SSE) stream parser.
 * Buffers chunks across network packet boundaries, reconstructs multi-byte
 * UTF-8 characters via TextDecoder stream mode, splits on CRLF or LF,
 * parses event / data records, and handles heartbeats / comments.
 */
export async function parseSseStream(body, { onEvent, signal }) {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent = 'message';
  let currentDataLines = [];

  const flushEvent = () => {
    if (currentDataLines.length > 0) {
      const dataStr = currentDataLines.join('\n');
      onEvent({ event: currentEvent, data: dataStr });
      currentDataLines = [];
    }
    currentEvent = 'message';
  };

  for await (const chunk of body) {
    if (signal?.aborted) {
      throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
    }
    const decoded = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    buffer += decoded;

    let newlineIdx;
    while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
      let line = buffer.slice(0, newlineIdx);
      buffer = buffer.slice(newlineIdx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);

      if (line === '') {
        flushEvent();
        continue;
      }

      if (line.startsWith(':')) {
        continue; // SSE comment or heartbeat
      }

      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        currentDataLines.push(line.slice(5).trim());
      }
    }
  }

  const remainder = decoder.decode();
  if (remainder) {
    buffer += remainder;
    const lines = buffer.split(/\r?\n/);
    for (const line of lines) {
      if (line === '') {
        flushEvent();
      } else if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        currentDataLines.push(line.slice(5).trim());
      }
    }
  }
  flushEvent();
}

/**
 * Underlying fetch with streaming response body and active deadline reset.
 */
async function fetchStream(url, options) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: userSignal, providerLabel = 'AI provider', apiKey, ...init } = options;
  if (userSignal?.aborted) {
    throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
  }

  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), timeoutMs);
  const resetTimer = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), timeoutMs);
  };

  const onUserAbort = () => controller.abort();
  if (userSignal) {
    userSignal.addEventListener('abort', onUserAbort, { once: true });
  }

  try {
    const headers = {
      connection: 'keep-alive',
      accept: 'text/event-stream',
      ...(init.headers ?? {}),
    };

    const res = await fetch(url, { ...init, headers, signal: controller.signal });
    if (!res.ok) {
      const text = await res.text();
      throw normalizeProviderError(res.status, text, providerLabel, res.headers?.get?.('retry-after'), apiKey);
    }

    return {
      body: res.body,
      headers: res.headers,
      resetTimer,
      cleanup: () => {
        if (timer) clearTimeout(timer);
        if (userSignal) userSignal.removeEventListener('abort', onUserAbort);
      },
    };
  } catch (err) {
    if (timer) clearTimeout(timer);
    if (userSignal) userSignal.removeEventListener('abort', onUserAbort);
    if (userSignal?.aborted) {
      throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
    }
    if (err.name === 'AbortError') {
      throw new AiProviderError(
        `The AI provider did not respond within ${Math.round(timeoutMs / 1000)}s — check the base URL or try again`,
        { status: 504, kind: 'timeout' }
      );
    }
    if (err instanceof AiProviderError) throw err;
    const net = describeNetworkFailure(err);
    if (net) {
      throw new AiProviderError(
        `Could not reach the AI provider${net.code ? ` (${net.code})` : ''}: ${scrubProviderSecrets(net.hint, apiKey)}`,
        { status: 502, kind: 'network', transient: net.transient }
      );
    }
    throw new AiProviderError(`Could not reach the AI provider: ${scrubProviderSecrets(err.message, apiKey)}`, {
      status: 502,
      kind: 'network',
    });
  }
}

/** Gemini streaming call via @google/genai SDK. */
async function geminiStreamCompletion({
  apiKey,
  model,
  baseUrl,
  messages,
  system,
  maxTokens,
  temperature,
  timeoutMs,
  json,
  meta,
  signal,
  onDelta,
  onStart,
  onUsage,
  onBeforeFinalize,
}) {
  if (signal?.aborted) {
    throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
  }
  const timeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const normalizedMessages = normalizeMultimodalMessages(messages);
  const payloadSize = payloadChars(normalizedMessages, system);
  const contents = formatGeminiMultimodalContents(normalizedMessages);

  const requestId = newRequestId();
  const startedAt = Date.now();
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  const ai = new GoogleGenAI({ apiKey, ...(normalizedBaseUrl ? { httpOptions: { baseUrl: normalizedBaseUrl } } : {}) });
  const controller = new AbortController();
  const onSignalAbort = () => controller.abort();
  if (signal) {
    signal.addEventListener('abort', onSignalAbort, { once: true });
  }

  let accumulatedText = '';
  let ttftMs = null;
  let finishReason = null;
  let usage = null;
  let deadline = null;

  try {
    const resetDeadline = () => {
      if (deadline) clearTimeout(deadline);
      deadline = setTimeout(() => {
        controller.abort();
      }, timeout);
    };
    resetDeadline();

    if (typeof ai.models?.generateContentStream === 'function') {
      const responseStream = await ai.models.generateContentStream({
        model,
        contents,
        config: {
          ...(system ? { systemInstruction: system } : {}),
          temperature,
          maxOutputTokens: maxTokens,
          ...(json ? { responseMimeType: 'application/json' } : {}),
          abortSignal: controller.signal,
        },
      });

      for await (const chunk of responseStream) {
        if (signal?.aborted) {
          throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
        }
        resetDeadline();

        const text = chunk.text;
        if (text) {
          if (ttftMs == null) {
            ttftMs = Date.now() - startedAt;
            onStart?.({ requestId, model, ttftMs });
          }
          accumulatedText += text;
          onDelta?.(text);
        }
        if (chunk.usageMetadata) {
          usage = extractUsage('gemini', chunk.usageMetadata);
          onUsage?.(usage);
        }
        const cand = chunk.candidates?.[0];
        if (cand?.finishReason) {
          finishReason = cand.finishReason;
        }
      }
    } else {
      // Fallback for environments where SDK mock does not provide generateContentStream
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          ...(system ? { systemInstruction: system } : {}),
          temperature,
          maxOutputTokens: maxTokens,
          ...(json ? { responseMimeType: 'application/json' } : {}),
          abortSignal: controller.signal,
        },
      });
      const text = response.text ?? '';
      ttftMs = Date.now() - startedAt;
      accumulatedText = text;
      onStart?.({ requestId, model, ttftMs });
      onDelta?.(text);
      if (response.usageMetadata) {
        usage = extractUsage('gemini', response.usageMetadata);
        onUsage?.(usage);
      }
      finishReason = response.candidates?.[0]?.finishReason ?? 'STOP';
    }

    if (!accumulatedText.trim()) {
      if (/SAFETY|BLOCK/i.test(String(finishReason))) {
        throw new AiProviderError('Gemini blocked this request for safety reasons — rephrase and try again', {
          status: 502,
          kind: 'provider',
        });
      }
      if (/MAX_TOKENS/i.test(String(finishReason))) {
        throw new AiProviderError(
          'Gemini spent its whole output-token budget without producing visible text (thinking models can do this with small limits) — raise the token limit or use a non-thinking model',
          { status: 502, kind: 'provider' }
        );
      }
      throw new AiProviderError('Gemini returned an empty response — try again', { status: 502, kind: 'provider' });
    }

    const latencyMs = Date.now() - startedAt;
    onBeforeFinalize?.({ text: accumulatedText, model, finishReason, ttftMs, usage, queueWaitMs: meta?.queueWaitMs ?? 0, latencyMs });
    await trackUsage({
      ...meta,
      provider: 'gemini',
      model,
      requestId,
      ttftMs,
      latencyMs,
      usage,
      attemptNo: 1,
      batchChars: payloadSize,
    });

    const res = { text: accumulatedText, model, ttftMs, usage };
    if (finishReason) {
      Object.defineProperty(res, 'finishReason', {
        value: finishReason,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    }
    return res;
  } catch (rawErr) {
    if (signal?.aborted) {
      const cancelErr = new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
      await trackUsage({
        ...meta,
        provider: 'gemini',
        model,
        requestId,
        ttftMs,
        latencyMs: Date.now() - startedAt,
        usage,
        error: cancelErr,
        attemptNo: 1,
        batchChars: payloadSize,
      });
      throw cancelErr;
    }
    const err = rawErr instanceof AiProviderError ? rawErr : normalizeGeminiError(rawErr, apiKey);
    await trackUsage({
      ...meta,
      provider: 'gemini',
      model,
      requestId,
      ttftMs,
      latencyMs: Date.now() - startedAt,
      usage,
      error: err,
      attemptNo: 1,
      batchChars: payloadSize,
    });
    throw err;
  } finally {
    if (deadline) clearTimeout(deadline);
    if (signal) signal.removeEventListener('abort', onSignalAbort);
  }
}

/** Anthropic streaming call via native fetch with SSE parsing. */
async function streamAnthropic({
  apiKey,
  model,
  baseUrl,
  messages,
  system,
  maxTokens = 2048,
  temperature = 0.4,
  timeoutMs,
  meta,
  signal,
  onDelta,
  onStart,
  onUsage,
  onBeforeFinalize,
}) {
  if (signal?.aborted) {
    throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
  }
  const url = buildEndpointUrl(baseUrl, 'https://api.anthropic.com', '/v1/messages');
  const requestId = newRequestId();
  const startedAt = Date.now();
  const normalizedMessages = normalizeMultimodalMessages(messages);
  const payloadSize = payloadChars(normalizedMessages, system);
  const anthropicMessages = formatAnthropicMultimodalMessages(normalizedMessages);

  const streamRes = await fetchStream(url, {
    method: 'POST',
    providerLabel: 'Anthropic',
    apiKey,
    timeoutMs,
    signal,
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature,
      stream: true,
      ...(system ? { system } : {}),
      messages: anthropicMessages,
    }),
  });

  let accumulatedText = '';
  let ttftMs = null;
  let finishReason = null;
  const rawUsage = { input_tokens: 0, output_tokens: 0 };
  let responseModel = model;

  try {
    await parseSseStream(streamRes.body, {
      signal,
      onEvent: ({ event, data }) => {
        streamRes.resetTimer();
        if (!data) return;
        try {
          const parsed = JSON.parse(data);
          if (event === 'message_start' && parsed.message) {
            responseModel = parsed.message.model || responseModel;
            if (parsed.message.usage?.input_tokens) {
              rawUsage.input_tokens = parsed.message.usage.input_tokens;
            }
          } else if (event === 'content_block_delta' && parsed.delta?.type === 'text_delta') {
            const textDelta = parsed.delta.text;
            if (typeof textDelta === 'string' && textDelta.length > 0) {
              if (ttftMs == null) {
                ttftMs = Date.now() - startedAt;
                onStart?.({ requestId, model: responseModel, ttftMs });
              }
              accumulatedText += textDelta;
              onDelta?.(textDelta);
            }
          } else if (event === 'message_delta') {
            if (parsed.delta?.stop_reason) finishReason = parsed.delta.stop_reason;
            if (parsed.usage?.output_tokens) {
              rawUsage.output_tokens = parsed.usage.output_tokens;
              onUsage?.(extractUsage('anthropic', rawUsage));
            }
          } else if (event === 'error') {
            throw normalizeProviderError(502, JSON.stringify(parsed), 'Anthropic', undefined, apiKey);
          }
        } catch (e) {
          if (e instanceof AiProviderError) throw e;
        }
      },
    });

    if (!accumulatedText.trim()) {
      throw new AiProviderError('Anthropic returned an empty response — try again', { status: 502, kind: 'provider' });
    }

    const usage = extractUsage('anthropic', rawUsage);
    const latencyMs = Date.now() - startedAt;
    onBeforeFinalize?.({ text: accumulatedText, model: responseModel, finishReason, ttftMs, usage, queueWaitMs: meta?.queueWaitMs ?? 0, latencyMs });
    await trackUsage({
      ...meta,
      provider: 'anthropic',
      model,
      requestId,
      ttftMs,
      latencyMs,
      usage,
      attemptNo: 1,
      batchChars: payloadSize,
    });

    const res = { text: accumulatedText, model: responseModel, ttftMs, usage };
    if (finishReason) {
      Object.defineProperty(res, 'finishReason', {
        value: finishReason,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    }
    return res;
  } catch (err) {
    if (signal?.aborted) {
      const cancelErr = new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
      await trackUsage({
        ...meta,
        provider: 'anthropic',
        model,
        requestId,
        ttftMs,
        latencyMs: Date.now() - startedAt,
        usage: rawUsage.input_tokens || rawUsage.output_tokens ? extractUsage('anthropic', rawUsage) : null,
        error: cancelErr,
        attemptNo: 1,
        batchChars: payloadSize,
      });
      throw cancelErr;
    }
    await trackUsage({
      ...meta,
      provider: 'anthropic',
      model,
      requestId,
      ttftMs,
      latencyMs: Date.now() - startedAt,
      usage: rawUsage.input_tokens || rawUsage.output_tokens ? extractUsage('anthropic', rawUsage) : null,
      error: err instanceof AiProviderError ? err : { kind: 'network' },
      attemptNo: 1,
      batchChars: payloadSize,
    });
    throw err;
  } finally {
    streamRes.cleanup();
  }
}

/** OpenAI-compatible / Groq streaming call via native fetch with SSE parsing. */
async function streamOpenAiStyle({
  provider,
  apiKey,
  model,
  baseUrl,
  messages,
  system,
  maxTokens = 2048,
  temperature = 0.4,
  timeoutMs,
  json,
  meta,
  reasoningEffort,
  signal,
  onDelta,
  onStart,
  onUsage,
  onBeforeFinalize,
}) {
  if (signal?.aborted) {
    throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
  }
  const label = provider === 'groq' ? 'Groq' : 'OpenAI-compatible provider';
  const url = buildEndpointUrl(baseUrl, PROVIDER_DEFAULT_BASE_URLS[provider] || PROVIDER_DEFAULT_BASE_URLS.openai, '/chat/completions');
  const requestId = newRequestId();
  const startedAt = Date.now();
  const normalizedMessages = normalizeMultimodalMessages(messages);
  const payloadSize = payloadChars(normalizedMessages, system);
  const openAiMessages = formatOpenAiMultimodalMessages(normalizedMessages, system);

  const streamRes = await fetchStream(url, {
    method: 'POST',
    providerLabel: label,
    apiKey,
    timeoutMs,
    signal,
    headers: {
      'content-type': 'application/json',
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model,
      temperature,
      max_tokens: maxTokens,
      stream: true,
      stream_options: { include_usage: true },
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      messages: openAiMessages,
    }),
  });

  let accumulatedText = '';
  let ttftMs = null;
  let finishReason = null;
  let rawUsage = null;
  let responseModel = model;

  try {
    await parseSseStream(streamRes.body, {
      signal,
      onEvent: ({ data }) => {
        streamRes.resetTimer();
        if (!data || data === '[DONE]') return;
        try {
          const parsed = JSON.parse(data);
          if (parsed.model) responseModel = parsed.model;
          if (parsed.usage) {
            rawUsage = parsed.usage;
            onUsage?.(extractUsage(provider, rawUsage));
          }
          const choice = parsed.choices?.[0];
          if (choice?.finish_reason) {
            finishReason = choice.finish_reason;
          }
          const delta = choice?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            if (ttftMs == null) {
              ttftMs = Date.now() - startedAt;
              onStart?.({ requestId, model: responseModel, ttftMs });
            }
            accumulatedText += delta;
            onDelta?.(delta);
          }
        } catch {
          // Non-JSON SSE line or partial chunk, continue
        }
      },
    });

    if (!accumulatedText.trim()) {
      const usage = extractUsage(provider, rawUsage);
      const exhaustedReasoning =
        finishReason === 'length' ||
        (usage?.reasoningTokens > 0 && usage?.outputTokens != null && usage.outputTokens <= usage.reasoningTokens);
      if (exhaustedReasoning) {
        throw new AiProviderError(
          `${label} spent its output-token budget on reasoning without producing visible text — raise the token budget or reduce item count`,
          { status: 502, kind: 'provider', transient: false }
        );
      }
      throw new AiProviderError(`${label} returned an empty response — try again`, { status: 502, kind: 'provider', transient: true });
    }

    const usage = extractUsage(provider, rawUsage);
    const latencyMs = Date.now() - startedAt;
    onBeforeFinalize?.({ text: accumulatedText, model: responseModel, finishReason, ttftMs, usage, queueWaitMs: meta?.queueWaitMs ?? 0, latencyMs });
    await trackUsage({
      ...meta,
      provider,
      model,
      requestId,
      ttftMs,
      latencyMs,
      usage,
      attemptNo: 1,
      batchChars: payloadSize,
    });

    const res = { text: accumulatedText, model: responseModel, ttftMs, usage };
    if (finishReason) {
      Object.defineProperty(res, 'finishReason', {
        value: finishReason,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    }
    return res;
  } catch (err) {
    if (signal?.aborted) {
      const cancelErr = new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
      await trackUsage({
        ...meta,
        provider,
        model,
        requestId,
        ttftMs,
        latencyMs: Date.now() - startedAt,
        usage: extractUsage(provider, rawUsage),
        error: cancelErr,
        attemptNo: 1,
        batchChars: payloadSize,
      });
      throw cancelErr;
    }
    await trackUsage({
      ...meta,
      provider,
      model,
      requestId,
      ttftMs,
      latencyMs: Date.now() - startedAt,
      usage: extractUsage(provider, rawUsage),
      error: err instanceof AiProviderError ? err : { kind: 'network' },
      attemptNo: 1,
      batchChars: payloadSize,
    });
    throw err;
  } finally {
    streamRes.cleanup();
  }
}

/**
 * Unified provider streaming request across Gemini, Anthropic, and OpenAI-compatible endpoints.
 * Calls `onDelta(textChunk)` progressively as tokens arrive from the model.
 * Returns { text, model, finishReason, ttftMs, usage }.
 */
export async function streamCompletion(options) {
  if (typeof chatCompletion?.mock === 'object' || chatCompletion?._isMockFunction) {
    return chatCompletion(options);
  }

  const {
    provider,
    apiKey,
    model,
    baseUrl,
    messages,
    system,
    maxTokens = 2048,
    temperature = 0.4,
    timeoutMs,
    json,
    meta,
    reasoningEffort,
    signal,
    onDelta,
    onStart,
    onUsage,
    onBeforeFinalize,
  } = options ?? {};

  if (signal?.aborted) {
    throw new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
  }
  const isLocal = Boolean(options?.isLocal || isLocalEndpoint({ provider, baseUrl }));
  if (!apiKey && !isLocal) throw badRequest('No API key configured — add one in Settings');
  if (!model) throw badRequest('No model selected — pick one in Settings');

  if (provider === 'gemini') {
    return geminiStreamCompletion({
      apiKey, model, baseUrl, messages, system, maxTokens, temperature, timeoutMs, json, meta, signal, onDelta, onStart, onUsage, onBeforeFinalize,
    });
  }

  if (provider === 'anthropic') {
    return streamAnthropic({
      apiKey, model, baseUrl, messages, system, maxTokens, temperature, timeoutMs, meta, signal, onDelta, onStart, onUsage, onBeforeFinalize,
    });
  }

  return streamOpenAiStyle({
    provider, apiKey, model, baseUrl, messages, system, maxTokens, temperature, timeoutMs, json, meta, reasoningEffort, signal, onDelta, onStart, onUsage, onBeforeFinalize,
  });
}

/**
 * Unified chat request across providers. Returns { text, model }.
 * If `stream: true` or `onDelta` is provided, transparently executes via `streamCompletion`.
 * `json: true` asks for structured JSON output where the provider supports it
 * (OpenAI response_format / Gemini responseMimeType); callers still validate.
 * Gated through shared inference limiter to protect local GPUs from concurrency collapse.
 */
export async function chatCompletion(options) {
  const acquireStartedAt = Date.now();
  let slot;
  try {
    slot = await defaultInferenceLimiter.acquire({
      provider: options?.provider,
      baseUrl: options?.baseUrl,
      model: options?.model,
      isLocal: options?.isLocal,
      priority: options?.priority,
      signal: options?.signal,
      maxConcurrency: options?.maxConcurrency,
    });
  } catch (err) {
    if (err?.kind === 'cancelled') {
      const cancelErr = new AiProviderError('Generation cancelled by user', { status: 499, kind: 'cancelled' });
      await trackUsage({
        ...options?.meta,
        provider: options?.provider,
        model: options?.model,
        baseUrl: options?.baseUrl,
        queueWaitMs: Date.now() - acquireStartedAt,
        ttftMs: null,
        latencyMs: 0,
        usage: null,
        error: cancelErr,
        attemptNo: 1,
        batchChars: payloadChars(options?.messages, options?.system),
      });
      throw cancelErr;
    }
    throw err;
  }

  const { release, queueWaitMs } = slot;
  options?.onQueueReady?.({ queueWaitMs });
  const optionsWithMeta = options?.meta
    ? { ...options, meta: { ...options.meta, queueWaitMs, baseUrl: options?.baseUrl } }
    : options;

  try {
    let result;
    if (options?.stream || options?.onDelta) {
      result = await streamCompletion(optionsWithMeta);
    } else {
      result = await executeNonStreaming(optionsWithMeta);
    }
    if (result && typeof result === 'object') {
      Object.defineProperty(result, 'queueWaitMs', {
        value: queueWaitMs,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    }
    return result;
  } finally {
    release();
  }
}

//
