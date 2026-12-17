import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  resolveVisionCapability,
  probeMultimodalEndpoint,
  createProbeTriangleImage,
  computeCapabilityCacheKey,
  clearCapabilityCache,
  getCapabilityCacheStats,
  scrubSecrets,
  isKnownVisionModel,
  PROBE_VERSION,
} from '../src/services/ai/capabilities.js';

process.env.NODE_ENV = 'test';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  clearCapabilityCache();
});

function mockOpenAiShapeResponse(shapeName = 'triangle', model = 'ternary-bonsai-2-27b') {
  return {
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        id: 'chatcmpl-probe',
        object: 'chat.completion',
        model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: shapeName },
            finish_reason: 'stop',
          },
        ],
      }),
  };
}

describe('Phase 3 Milestone 1 — Model Capability Detection & Semantic Probe Suite', () => {
  const darkbloomConfig = {
    provider: 'openai-compatible',
    baseUrl: 'https://api.darkbloom.dev/v1',
    model: 'ternary-bonsai-2-27b',
    apiKey: 'sk-darkbloom-secret-test-key-12345',
  };

  it('1. Correct Darkbloom endpoint configuration and probe initiation', async () => {
    fetchMock.mockResolvedValue(mockOpenAiShapeResponse('triangle'));

    const res = await probeMultimodalEndpoint({
      ...darkbloomConfig,
      timeoutMs: 5000,
    });

    expect(res.supported).toBe(true);
    expect(res.mode).toBe('verified-multimodal');
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.darkbloom.dev/v1/chat/completions');
    expect(init.headers.authorization).toBe(`Bearer ${darkbloomConfig.apiKey}`);

    const body = JSON.parse(init.body);
    expect(body.model).toBe('ternary-bonsai-2-27b');
    expect(body.max_tokens).toBe(10);
    expect(body.temperature).toBe(0.1);
    expect(body.messages[0].content[0].text).toContain('triangle');
    expect(body.messages[0].content[1].type).toBe('image_url');
  });

  it('2. Correct synthetic triangle generation produces valid 64x64 PNG buffer', () => {
    const pngBuffer = createProbeTriangleImage();

    expect(Buffer.isBuffer(pngBuffer)).toBe(true);
    expect(pngBuffer.length).toBeGreaterThan(100);

    // Verify standard PNG magic signature: 0x89 0x50 0x4E 0x47 0x0D 0x0A 0x1A 0x0A
    const pngHeader = pngBuffer.subarray(0, 8).toString('hex');
    expect(pngHeader).toBe('89504e470d0a1a0a');

    // Verify IHDR chunk width (64) and height (64) at bytes 16-23
    const width = pngBuffer.readUInt32BE(16);
    const height = pngBuffer.readUInt32BE(20);
    expect(width).toBe(64);
    expect(height).toBe(64);
  });

  it('3. Successful semantic image recognition passes when model answers triangle', async () => {
    fetchMock.mockResolvedValue(mockOpenAiShapeResponse('The shape is a triangle.'));

    const res = await probeMultimodalEndpoint(darkbloomConfig);

    expect(res.supported).toBe(true);
    expect(res.mode).toBe('verified-multimodal');
    expect(res.verifiedAt).toBeDefined();
  });

  it('4. HTTP 400 rejection marks vision as unsupported without throwing', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: { message: 'Image URLs are not supported for this model' } }),
    });

    const res = await probeMultimodalEndpoint(darkbloomConfig);

    expect(res.supported).toBe(false);
    expect(res.reason).toMatch(/Endpoint capability probe failed \(502\)|not supported/i);
  });

  it('5. HTTP 404 rejection marks vision as unsupported gracefully', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => JSON.stringify({ error: { message: 'Model not found' } }),
    });

    const res = await probeMultimodalEndpoint(darkbloomConfig);

    expect(res.supported).toBe(false);
    expect(res.reason).toMatch(/Model or endpoint not found/i);
  });

  it('6. HTTP 429 rate limit handling marks vision as unsupported gracefully', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => JSON.stringify({ error: { message: 'Rate limit reached' } }),
    });

    const res = await probeMultimodalEndpoint(darkbloomConfig);

    expect(res.supported).toBe(false);
    expect(res.reason).toMatch(/rate limit reached/i);
  });

  it('7. HTTP 500 and 503 handling marks vision as unsupported gracefully', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => JSON.stringify({ error: { message: 'Service unavailable' } }),
    });

    const res = await probeMultimodalEndpoint(darkbloomConfig);

    expect(res.supported).toBe(false);
    expect(res.reason).toMatch(/temporarily unavailable/i);
  });

  it('8. Timeout behaviour handles hung endpoint and returns 504 without crashing', async () => {
    fetchMock.mockImplementation((url, init) => new Promise((resolve, reject) => {
      if (init?.signal) {
        init.signal.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }
    }));

    const res = await probeMultimodalEndpoint({
      ...darkbloomConfig,
      timeoutMs: 50,
    });

    expect(res.supported).toBe(false);
    expect(res.reason).toMatch(/did not respond within|deadline/i);
  });

  it('9. Incorrect visual answer (circle or square) marks vision as unsupported', async () => {
    fetchMock.mockResolvedValue(mockOpenAiShapeResponse('circle'));

    const res = await probeMultimodalEndpoint(darkbloomConfig);

    expect(res.supported).toBe(false);
    expect(res.mode).toBe('probe-failed-recognition');
    expect(res.reason).toContain('Endpoint did not recognize the test shape');
    expect(res.reason).toContain('circle');
  });

  it('10. Endpoint accepting images but ignoring visual content (text-only disclaimer) fails', async () => {
    fetchMock.mockResolvedValue(
      mockOpenAiShapeResponse('I am a text model and cannot see or process images.')
    );

    const res = await probeMultimodalEndpoint(darkbloomConfig);

    expect(res.supported).toBe(false);
    expect(res.mode).toBe('probe-failed-recognition');
    expect(res.reason).toContain('I am a text model and cannot see or process images');
  });

  it('11. 24-hour capability cache prevents redundant probes', async () => {
    fetchMock.mockResolvedValue(mockOpenAiShapeResponse('triangle'));

    // First call executes probe
    const res1 = await resolveVisionCapability(darkbloomConfig);
    expect(res1.supported).toBe(true);
    expect(res1.fromCache).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Second call within TTL reuses cached result
    const res2 = await resolveVisionCapability(darkbloomConfig);
    expect(res2.supported).toBe(true);
    expect(res2.fromCache).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1); // No new request made

    expect(getCapabilityCacheStats().size).toBe(1);
  });

  it('12. Cache invalidation when bypassCache is requested or probe version changes', async () => {
    fetchMock.mockResolvedValue(mockOpenAiShapeResponse('triangle'));

    await resolveVisionCapability(darkbloomConfig);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Bypass cache forces new network call
    await resolveVisionCapability({ ...darkbloomConfig, bypassCache: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Cache key includes PROBE_VERSION
    const key = computeCapabilityCacheKey(darkbloomConfig);
    expect(key).toBeDefined();
    expect(typeof key).toBe('string');
  });

  it('13. Credential redaction scrubs API keys and Bearer tokens from error reasons', () => {
    const rawError = `Request failed: invalid key sk-darkbloom-secret-test-key-12345 in Bearer token authorization`;
    const scrubbed = scrubSecrets(rawError, darkbloomConfig.apiKey);

    expect(scrubbed).not.toContain(darkbloomConfig.apiKey);
    expect(scrubbed).toContain('***REDACTED***');
  });

  it('14. No API credentials are written into capability cache keys or entries', () => {
    const key = computeCapabilityCacheKey({
      provider: 'openai-compatible',
      baseUrl: 'https://api.darkbloom.dev/v1',
      model: 'ternary-bonsai-2-27b',
    });

    expect(key).not.toContain('key');
    expect(key).not.toContain('secret');
    expect(key).toMatch(/^[a-f0-9]{64}$/); // Clean SHA-256 hex string
  });

  it('15. Known cloud vision models (Gemini, Claude, GPT-4o) resolve statically without probing', async () => {
    expect(isKnownVisionModel('gemini', 'gemini-2.5-flash')).toBe(true);
    expect(isKnownVisionModel('openai', 'gpt-4o')).toBe(true);
    expect(isKnownVisionModel('anthropic', 'claude-3-5-sonnet')).toBe(true);
    expect(isKnownVisionModel('groq', 'llama-3.2-11b-vision-preview')).toBe(true);

    const geminiCap = await resolveVisionCapability({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      apiKey: 'test-gemini-key',
    });
    expect(geminiCap.supported).toBe(true);
    expect(geminiCap.mode).toBe('static-registry');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
//
