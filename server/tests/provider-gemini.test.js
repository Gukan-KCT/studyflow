import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the official SDK before the adapter imports it
vi.mock('@google/genai', () => {
  const generateContent = vi.fn();
  const GoogleGenAI = vi.fn().mockImplementation(() => ({ models: { generateContent } }));
  return { GoogleGenAI };
});

process.env.NODE_ENV = 'test';

const { GoogleGenAI } = await import('@google/genai');
const { chatCompletion, AiProviderError } = await import('../src/services/ai/provider.js');

const CFG = {
  provider: 'gemini',
  apiKey: 'sk-gemini-test-key',
  model: 'gemini-3.8-flash',
  messages: [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'hi' },
    { role: 'user', content: 'summarize this' },
  ],
};

function geminiResponse(text) {
  return { text, candidates: [{ content: { parts: [{ text }], role: 'model' }, finishReason: 'STOP' }], modelVersion: 'models/gemini-3.8-flash' };
}

function sdkError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** Real @google/genai ApiError shape: httpStatus + JSON-string message. */
function sdkApiError(httpStatus, innerMessage) {
  const err = new Error(JSON.stringify({ error: { code: httpStatus, message: innerMessage } }));
  err.httpStatus = httpStatus;
  return err;
}

/** undici-style failure: TypeError('fetch failed') with the cause chain. */
function networkError(code, extra = {}) {
  const cause = Object.assign(new Error(`${code} failure`), { code, ...extra });
  const err = new TypeError('fetch failed');
  err.cause = cause;
  return err;
}

/** Happy-Eyeballs shape: fetch failed → AggregateError([Error(ECONNREFUSED), …]). */
function aggregatedNetworkError(code, extra = {}) {
  const inner = Object.assign(new Error(`${code} failure`), { code, ...extra });
  const aggregate = new AggregateError([inner, inner], `All attempts failed: ${code}`);
  const err = new TypeError('fetch failed');
  err.cause = aggregate;
  return err;
}

beforeEach(() => {
  vi.clearAllMocks();
  GoogleGenAI.mockImplementation(() => ({ models: { generateContent: vi.fn() } }));
});

describe('chatCompletion — gemini provider', () => {
  it('returns response text and maps roles (assistant → model)', async () => {
    const generateContent = vi.fn().mockResolvedValue(geminiResponse('Gemini says hi'));
    GoogleGenAI.mockImplementation(() => ({ models: { generateContent } }));

    const result = await chatCompletion({ ...CFG, system: 'be brief', maxTokens: 64, temperature: 0.2 });

    expect(result).toEqual({ text: 'Gemini says hi', model: 'models/gemini-3.8-flash' });
    const [ctorArg] = GoogleGenAI.mock.calls[0];
    expect(ctorArg.apiKey).toBe(CFG.apiKey);
    expect(ctorArg.httpOptions).toBeUndefined(); // no baseUrl → official endpoint

    const arg = generateContent.mock.calls[0][0];
    expect(arg.model).toBe('gemini-3.8-flash');
    expect(arg.contents).toEqual([
      { role: 'user', parts: [{ text: 'hello' }] },
      { role: 'model', parts: [{ text: 'hi' }] },
      { role: 'user', parts: [{ text: 'summarize this' }] },
    ]);
    expect(arg.config.systemInstruction).toBe('be brief');
    expect(arg.config.maxOutputTokens).toBe(64);
    expect(arg.config.temperature).toBe(0.2);
    expect(arg.config.responseMimeType).toBeUndefined();
  });

  it('passes baseUrl through httpOptions and requests JSON when json: true', async () => {
    const generateContent = vi.fn().mockResolvedValue(geminiResponse('{"cards":[]}'));
    GoogleGenAI.mockImplementation(() => ({ models: { generateContent } }));

    await chatCompletion({ ...CFG, baseUrl: 'http://localhost:4010', json: true });

    expect(GoogleGenAI.mock.calls[0][0].httpOptions).toEqual({ baseUrl: 'http://localhost:4010' });
    expect(generateContent.mock.calls[0][0].config.responseMimeType).toBe('application/json');
  });

  it('maps 401/403 and key-invalid messages to an auth error without leaking the key', async () => {
    for (const err of [
      sdkError(401, 'Request had invalid credentials'),
      sdkError(400, `API key not valid. Please pass a valid API key (${CFG.apiKey})`),
    ]) {
      GoogleGenAI.mockImplementation(() => ({ models: { generateContent: vi.fn().mockRejectedValue(err) } }));
      const result = await chatCompletion(CFG).catch((e) => e);
      expect(result).toBeInstanceOf(AiProviderError);
      expect(result.kind).toBe('auth');
      expect(result.message).not.toContain(CFG.apiKey);
    }
  });

  it('maps 429 and quota errors to rate_limit', async () => {
    GoogleGenAI.mockImplementation(() => ({
      models: { generateContent: vi.fn().mockRejectedValue(sdkError(429, 'Resource has been exhausted')) },
    }));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('rate_limit');
    expect(err.status).toBe(429);
  });

  it('maps 404 / unknown-model errors to a provider error mentioning the model setting', async () => {
    GoogleGenAI.mockImplementation(() => ({
      models: { generateContent: vi.fn().mockRejectedValue(sdkError(404, 'models/gemini-nope is not found')) },
    }));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('provider');
    expect(err.message).toMatch(/model ID in Settings/);
  });

  it('maps 5xx / overloaded to a temporary provider error', async () => {
    GoogleGenAI.mockImplementation(() => ({
      models: { generateContent: vi.fn().mockRejectedValue(sdkError(503, 'The model is overloaded')) },
    }));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('provider');
    expect(err.message).toMatch(/temporarily unavailable/);
  });

  it('surfaces a clear timeout (never "aborted") when Gemini never responds', async () => {
    GoogleGenAI.mockImplementation(() => ({
      models: { generateContent: vi.fn().mockImplementation(() => new Promise(() => {})) },
    }));
    const err = await chatCompletion({ ...CFG, timeoutMs: 60 }).catch((e) => e);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.kind).toBe('timeout');
    expect(err.message).toMatch(/did not respond within/);
    expect(err.message).not.toMatch(/abort/i);
  });

  it('maps SDK AbortErrors (our deadline) to a timeout, not a mystery abort', async () => {
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    GoogleGenAI.mockImplementation(() => ({
      models: { generateContent: vi.fn().mockRejectedValue(abortErr) },
    }));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('timeout');
    expect(err.message).toMatch(/timed out/i);
  });

  it('reports token-budget starvation (thinking models, empty text) distinctly', async () => {
    GoogleGenAI.mockImplementation(() => ({
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: undefined,
          candidates: [{ finishReason: 'MAX_TOKENS' }],
        }),
      },
    }));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('provider');
    expect(err.message).toMatch(/token budget|token limit/i);
  });

  it('reports safety blocks and empty responses instead of pretending success', async () => {
    GoogleGenAI.mockImplementation(() => ({
      models: { generateContent: vi.fn().mockResolvedValue({ text: undefined, candidates: [{ finishReason: 'SAFETY' }] }) },
    }));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('provider');
    expect(err.message).toMatch(/safety/i);
  });

  it('still validates key and model before calling the SDK', async () => {
    await expect(chatCompletion({ ...CFG, apiKey: '' })).rejects.toThrow(/No API key/);
    await expect(chatCompletion({ ...CFG, model: '' })).rejects.toThrow(/No model/);
  });

  it('reads httpStatus (the real ApiError field) when status/code are absent', async () => {
    GoogleGenAI.mockImplementation(() => ({
      models: { generateContent: vi.fn().mockRejectedValue(sdkApiError(429, 'Resource has been exhausted')) },
    }));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('rate_limit');
    expect(err.status).toBe(429);
  });

  it('extracts the human message from JSON-string ApiError bodies', async () => {
    GoogleGenAI.mockImplementation(() => ({
      models: { generateContent: vi.fn().mockRejectedValue(sdkApiError(400, 'API key not valid. Please pass a valid API key.')) },
    }));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('auth');
    expect(err.message).not.toMatch(/^\{/); // not the raw JSON blob
  });

  it.each([
    ['ENOTFOUND', /DNS lookup failed/, 'network'],
    ['ECONNREFUSED', /Connection refused/, 'network'],
    ['ETIMEDOUT', /timed out/, 'network'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', /certificate/i, 'network'],
  ])('maps undici "fetch failed" with cause %s to an actionable message', async (code, pattern, kind) => {
    GoogleGenAI.mockImplementation(() => ({
      models: { generateContent: vi.fn().mockRejectedValue(networkError(code, code === 'ENOTFOUND' ? { hostname: 'api.example.com' } : {})) },
    }));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.kind).toBe(kind);
    expect(err.message).toMatch(pattern);
    expect(err.message).not.toContain(CFG.apiKey);
    expect(err.message).not.toBe('Gemini request failed: fetch failed');
  });

  it('unwraps Happy-Eyeballs AggregateError causes (dual-stack connection refused)', async () => {
    GoogleGenAI.mockImplementation(() => ({
      models: { generateContent: vi.fn().mockRejectedValue(aggregatedNetworkError('ECONNREFUSED', { address: '::1', port: 4010 })) },
    }));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('network');
    expect(err.message).toMatch(/Connection refused/);
    expect(err.message).toMatch(/port 4010/);
  });

  it('surfaces codeless transport causes (e.g. undici "bad port") instead of a bare fetch failed', async () => {
    const err = new TypeError('fetch failed');
    err.cause = new Error('bad port');
    GoogleGenAI.mockImplementation(() => ({ models: { generateContent: vi.fn().mockRejectedValue(err) } }));
    const result = await chatCompletion(CFG).catch((e) => e);
    expect(result.kind).toBe('network');
    expect(result.message).toMatch(/bad port/);
    expect(result.message).not.toBe('Gemini request failed: fetch failed');
  });

  it('retries once on a transient network error (ECONNRESET) and succeeds', async () => {
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(networkError('ECONNRESET'))
      .mockResolvedValueOnce(geminiResponse('recovered'));
    GoogleGenAI.mockImplementation(() => ({ models: { generateContent } }));

    const result = await chatCompletion(CFG);
    expect(result.text).toBe('recovered');
    expect(generateContent).toHaveBeenCalledTimes(2);
  });

  it('gives up after one retry on persistent transient failures', async () => {
    const generateContent = vi.fn().mockRejectedValue(networkError('ETIMEDOUT'));
    GoogleGenAI.mockImplementation(() => ({ models: { generateContent } }));

    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err.kind).toBe('network');
    expect(generateContent).toHaveBeenCalledTimes(2); // initial + single retry
  });

  it('never retries configuration or auth errors', async () => {
    for (const rejection of [
      sdkApiError(401, 'Request had invalid authentication credentials'),
      sdkApiError(404, 'models/gemini-nope is not found for API version v1beta'),
      sdkApiError(400, 'API key not valid. Please pass a valid API key.'),
    ]) {
      const generateContent = vi.fn().mockRejectedValue(rejection);
      GoogleGenAI.mockImplementation(() => ({ models: { generateContent } }));
      const err = await chatCompletion(CFG).catch((e) => e);
      expect(err).toBeInstanceOf(AiProviderError);
      expect(generateContent).toHaveBeenCalledTimes(1); // no retry
    }
  });

  it('does not retry ECONNREFUSED/ENOTFOUND (persistent configuration problems)', async () => {
    for (const code of ['ECONNREFUSED', 'ENOTFOUND']) {
      const generateContent = vi.fn().mockRejectedValue(networkError(code));
      GoogleGenAI.mockImplementation(() => ({ models: { generateContent } }));
      await chatCompletion(CFG).catch(() => {});
      expect(generateContent).toHaveBeenCalledTimes(1);
    }
  });

  it('retries a FAST 503 but surfaces a slow 503 immediately (no budget burn)', async () => {
    const overloaded = Object.assign(new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary."}}'), { httpStatus: 503 });

    // Fast 503 then success → one retry is worth it
    const fastThenOk = vi.fn().mockRejectedValueOnce(overloaded).mockResolvedValueOnce(geminiResponse('ok'));
    GoogleGenAI.mockImplementation(() => ({ models: { generateContent: fastThenOk } }));
    const ok = await chatCompletion(CFG);
    expect(ok.text).toBe('ok');
    expect(fastThenOk).toHaveBeenCalledTimes(2);

    // Slow 503 (>= timeout/3 elapsed) → report immediately, no retry
    const slow = vi.fn().mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 260));
      throw overloaded;
    });
    GoogleGenAI.mockImplementation(() => ({ models: { generateContent: slow } }));
    const err = await chatCompletion({ ...CFG, timeoutMs: 600 }).catch((e) => e);
    expect(err.kind).toBe('provider');
    expect(err.message).toMatch(/high demand|unavailable/);
    expect(err.message).toMatch(/different model/);
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('does not retry MAX_TOKENS empty responses', async () => {
    const generateContent = vi.fn().mockResolvedValue({
      text: '',
      candidates: [{ finishReason: 'MAX_TOKENS' }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 0, thoughtsTokenCount: 2048, totalTokenCount: 2148 },
    });
    GoogleGenAI.mockImplementation(() => ({ models: { generateContent } }));
    const err = await chatCompletion(CFG).catch((e) => e);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.transient).toBe(false);
    expect(err.message).toMatch(/output-token budget/);
    expect(generateContent).toHaveBeenCalledTimes(1);
  });
});
//
