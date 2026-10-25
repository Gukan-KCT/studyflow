import { config } from '../../config.js';
import { badGateway, badRequest } from '../../errors.js';

/**
 * Backend-only AI provider adapter. API keys never reach the frontend; every
 * call happens server-side with a timeout and normalized, useful errors.
 */

const DEFAULT_TIMEOUT_MS = 120_000;

export class AiProviderError extends Error {
  constructor(message, { status, kind } = {}) {
    super(message);
    this.status = status ?? 502;
    this.kind = kind ?? 'provider'; // 'auth' | 'rate_limit' | 'timeout' | 'provider' | 'network'
  }
}

function normalizeProviderError(status, bodyText, provider) {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText);
    detail = parsed?.error?.message ?? parsed?.message ?? '';
  } catch {
    detail = bodyText.slice(0, 200);
  }
  if (status === 401 || status === 403) {
    return new AiProviderError('Invalid API key or insufficient permissions', { status: 502, kind: 'auth' });
  }
  if (status === 429) {
    return new AiProviderError(
      `The AI provider rate limit was hit${detail ? `: ${detail}` : ''}. Wait a moment and try again.`,
      { status: 429, kind: 'rate_limit' }
    );
  }
  if (status === 404) {
    return new AiProviderError(`Model or endpoint not found on ${provider}${detail ? `: ${detail}` : ''}`, {
      status: 502,
      kind: 'provider',
    });
  }
  return new AiProviderError(
    `${provider} request failed (${status})${detail ? `: ${detail}` : ''}`,
    { status: 502, kind: 'provider' }
  );
}

async function fetchJson(url, options) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, ...init } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    if (!res.ok) throw normalizeProviderError(res.status, text, init.providerLabel ?? 'AI provider');
    return text ? JSON.parse(text) : {};
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new AiProviderError(
        `The AI provider did not respond within ${Math.round(timeoutMs / 1000)}s — check the base URL or try again`,
        { status: 504, kind: 'timeout' }
      );
    }
    if (err instanceof AiProviderError) throw err;
    throw new AiProviderError(`Could not reach the AI provider: ${err.message}`, {
      status: 502,
      kind: 'network',
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Unified chat request across providers. Returns { text, model }. */
export async function chatCompletion({ provider, apiKey, model, baseUrl, messages, system, maxTokens = 1024, temperature = 0.4, timeoutMs }) {
  if (!apiKey) throw badRequest('No API key configured — add one in Settings');
  if (!model) throw badRequest('No model selected — pick one in Settings');

  if (provider === 'anthropic') {
    const data = await fetchJson(`${baseUrl || 'https://api.anthropic.com'}/v1/messages`, {
      method: 'POST',
      providerLabel: 'Anthropic',
      timeoutMs,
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
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
      }),
    });
    const text = (data.content ?? [])
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    return { text, model: data.model ?? model };
  }

  // openai + openai-compatible share the chat-completions wire format
  const url = `${baseUrl || 'https://api.openai.com/v1'}/chat/completions`;
  const data = await fetchJson(url, {
    method: 'POST',
    providerLabel: 'OpenAI-compatible provider',
    timeoutMs,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature,
      max_tokens: maxTokens,
      messages: [
        ...(system ? [{ role: 'system', content: system }] : []),
        ...messages.map((m) => ({ role: m.role, content: m.content })),
      ],
    }),
  });
  const text = data.choices?.[0]?.message?.content ?? '';
  return { text, model: data.model ?? model };
}

export const DEFAULT_TIMEOUT_MS_EXPORT = DEFAULT_TIMEOUT_MS;
