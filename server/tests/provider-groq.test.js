import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

// The Groq branch uses the shared OpenAI-compatible client (Groq's API is
// officially OpenAI-compatible) — mock global fetch to exercise it offline.
const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

const { chatCompletion, AiProviderError } = await import('../src/services/ai/provider.js');

const CFG = {
  provider: 'groq',
  apiKey: 'gsk-test-key-000',
  model: 'llama-3.3-70b-versatile',
  messages: [{ role: 'user', content: 'Reply with exactly the word: OK' }],
};

function groqOk(content = 'OK', model = CFG.model) {
  const payload = {
    id: 'chatcmpl-groq',
    object: 'chat.completion',
    model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  };
  return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
}

function groqError(status, message) {
  return {
    ok: false,
    status,
    text: async () => JSON.stringify({ error: { message } }),
  };
}

/** undici-style network failure with a cause chain. */
function networkError(code) {
  const cause = Object.assign(new Error(`${code} failure`), { code });
  const err = new TypeError('fetch failed');
  err.cause = cause;
  throw err;
}

beforeEach(() => {
  fetchMock.mockReset();
  // Re-stub for every test so the real network is never touched
  vi.stubGlobal('fetch', fetchMock);
});

describe('chatCompletion — groq provider', () => {
  it('targets Groq’s official endpoint when no base URL is set', async () => {
    fetchMock.mockResolvedValue(groqOk());
    const result = await chatCompletion({ ...CFG, system: 'be brief', maxTokens: 32, temperature: 0.1, json: true });

    expect(result).toEqual({ text: 'OK', model: CFG.model });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(init.headers.authorization).toBe(`Bearer ${CFG.apiKey}`);
    const body = JSON.parse(init.body);
    expect(body.model).toBe(CFG.model);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0]).toEqual({ role: 'system', content: 'be brief' });
  });

  it('honors a custom base URL override (proxy)', async () => {
    fetchMock.mockResolvedValue(groqOk());
    await chatCompletion({ ...CFG, baseUrl: 'http://localhost:4010/v1' });
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:4010/v1/chat/completions');
  });

  it('never sends the Groq key to a Google endpoint', async () => {
    fetchMock.mockResolvedValue(groqOk());
    await chatCompletion(CFG);
    const url = fetchMock.mock.calls[0][0];
    expect(url).not.toContain('googleapis.com');
    expect(url).toContain('api.groq.com');
  });

  it('maps 401 to a Groq-labeled auth error without leaking the key', async () => {
    fetchMock.mockResolvedValue(groqError(401, 'Invalid API Key'));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.kind).toBe('auth');
    expect(err.message).toContain('Groq');
    expect(err.message).not.toContain(CFG.apiKey);
  });

  it('maps 429 to rate_limit', async () => {
    fetchMock.mockResolvedValue(groqError(429, 'Rate limit reached. Limit: 30 RPM.'));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('rate_limit');
    expect(err.message).toMatch(/Rate limit/);
  });

  it('maps 404 with an unknown model to an actionable model error', async () => {
    fetchMock.mockResolvedValue(groqError(404, 'The model `gemini-3.8-flash` does not exist'));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('provider');
    expect(err.message).toMatch(/Model or endpoint not found on Groq/);
    expect(err.message).toMatch(/model ID in Settings/);
  });

  it('retries a fast transient failure (503) once and succeeds', async () => {
    fetchMock
      .mockResolvedValueOnce(groqError(503, 'Service temporarily unavailable'))
      .mockResolvedValueOnce(groqOk());
    const result = await chatCompletion(CFG);
    expect(result.text).toBe('OK');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry auth errors', async () => {
    fetchMock.mockResolvedValue(groqError(401, 'Invalid API Key'));
    await chatCompletion(CFG).catch(() => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a slow 503 (no budget burn)', async () => {
    fetchMock.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 260));
      return groqError(503, 'Service temporarily unavailable');
    });
    const err = await chatCompletion({ ...CFG, timeoutMs: 600 }).catch((e) => e);
    expect(err.kind).toBe('provider');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports undici network causes as actionable network errors', async () => {
    fetchMock.mockImplementation(() => networkError('ENOTFOUND'));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('network');
    expect(err.message).toMatch(/DNS lookup failed/);
  });
});
//
