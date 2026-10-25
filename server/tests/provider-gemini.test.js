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

  it('surfaces a timeout error when Gemini never responds', async () => {
    GoogleGenAI.mockImplementation(() => ({
      models: { generateContent: vi.fn().mockImplementation(() => new Promise(() => {})) },
    }));
    const err = await chatCompletion({ ...CFG, timeoutMs: 60 }).catch((e) => e);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.kind).toBe('timeout');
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
});
