import { GoogleGenAI } from '@google/genai';
import { config } from '../../config.js';
import { badGateway, badRequest } from '../../errors.js';

/**
 * Backend-only AI provider adapter. API keys never reach the frontend; every
 * call happens server-side with a timeout and normalized, useful errors.
 * Providers: openai | anthropic | openai-compatible | gemini.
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

/** Map a @google/genai SDK failure to a normalized AiProviderError. */
function normalizeGeminiError(err, apiKey) {
  // Never let the key (or its fragments) surface in an error message
  const scrub = (msg) => String(msg ?? '').split(apiKey).join('***');
  const status = Number(err?.status ?? err?.code ?? err?.httpStatusCode ?? NaN);
  const message = scrub(err?.message ?? err?.error?.message ?? '');

  if (err?.name === 'AbortError' || /aborted/i.test(message)) {
    throw new AiProviderError('The Gemini request was aborted — try again', { status: 504, kind: 'timeout' });
  }
  if (status === 401 || status === 403 || /API key not valid|API_KEY_INVALID|permission denied|unauthenticated/i.test(message)) {
    return new AiProviderError('Invalid Gemini API key or insufficient permissions', { status: 502, kind: 'auth' });
  }
  if (status === 404 || /model .*not found|not supported|is not available/i.test(message)) {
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
  if (status >= 500 || /overloaded|internal error|unavailable|deadline/i.test(message)) {
    return new AiProviderError(
      `Gemini is temporarily unavailable${message ? `: ${message.slice(0, 160)}` : ''} — try again shortly`,
      { status: 502, kind: 'provider' }
    );
  }
  return new AiProviderError(`Gemini request failed${message ? `: ${message.slice(0, 200)}` : ''}`, {
    status: 502,
    kind: 'provider',
  });
}

/** Gemini call via the official @google/genai SDK. Stays server-side. */
async function geminiCompletion({ apiKey, model, baseUrl, messages, system, maxTokens, temperature, timeoutMs, json }) {
  const ai = new GoogleGenAI({ apiKey, ...(baseUrl ? { httpOptions: { baseUrl } } : {}) });
  const controller = new AbortController();
  const timeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeout);

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  try {
    const response = await Promise.race([
      ai.models.generateContent({
        model,
        contents,
        config: {
          ...(system ? { systemInstruction: system } : {}),
          temperature,
          maxOutputTokens: maxTokens,
          ...(json ? { responseMimeType: 'application/json' } : {}),
          abortSignal: controller.signal,
        },
      }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new AiProviderError(
          `Gemini did not respond within ${Math.round(timeout / 1000)}s — try again or pick a faster model`,
          { status: 504, kind: 'timeout' }
        )), timeout)
      ),
    ]);

    const candidate = response?.candidates?.[0];
    if (!candidate || !response.text) {
      const reason = candidate?.finishReason ?? 'EMPTY_RESPONSE';
      if (/SAFETY|BLOCK/i.test(String(reason))) {
        throw new AiProviderError('Gemini blocked this request for safety reasons — rephrase and try again', {
          status: 502,
          kind: 'provider',
        });
      }
      throw new AiProviderError('Gemini returned an empty response — try again', { status: 502, kind: 'provider' });
    }
    return { text: response.text, model: response.modelVersion ?? model };
  } catch (err) {
    if (err instanceof AiProviderError) throw err;
    throw normalizeGeminiError(err, apiKey);
  } finally {
    clearTimeout(timer);
  }
}
/**
 * Unified chat request across providers. Returns { text, model }.
 * `json: true` asks for structured JSON output where the provider supports it
 * (OpenAI response_format / Gemini responseMimeType); callers still validate.
 */
export async function chatCompletion({ provider, apiKey, model, baseUrl, messages, system, maxTokens = 1024, temperature = 0.4, timeoutMs, json }) {
  if (!apiKey) throw badRequest('No API key configured — add one in Settings');
  if (!model) throw badRequest('No model selected — pick one in Settings');

  if (provider === 'gemini') {
    return geminiCompletion({ apiKey, model, baseUrl, messages, system, maxTokens, temperature, timeoutMs, json });
  }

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
      ...(json ? { response_format: { type: 'json_object' } } : {}),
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
