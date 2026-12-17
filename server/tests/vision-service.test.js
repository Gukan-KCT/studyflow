import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import * as provider from '../src/services/ai/provider.js';
import * as capabilities from '../src/services/ai/capabilities.js';
import { storage } from '../src/services/storage.js';
import { analyzeImageWithVision } from '../src/services/vision/index.js';

function createSyntheticImage(w = 200, h = 200, color = '#336699') {
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  return canvas.toBuffer('image/png');
}

describe('Phase 3 Milestone 2 — Vision Service Public Facade Suite', () => {
  const dummyBuffer = createSyntheticImage(300, 200);
  const userId = 'user_abc';
  const defaultCfg = {
    provider: 'darkbloom',
    model: 'ternary-bonsai-2-27b',
    apiKey: 'sk-test-secret-key-123',
    baseUrl: 'https://api.darkbloom.dev/v1',
  };

  let inMemoryCache = new Map();

  beforeEach(() => {
    vi.restoreAllMocks();
    inMemoryCache.clear();

    // Default mock: capability is supported
    vi.spyOn(capabilities, 'resolveVisionCapability').mockResolvedValue({
      supported: true,
      mode: 'native',
      reason: 'Model supports vision',
    });

    // Default mock: storage
    vi.spyOn(storage, 'get').mockImplementation(async (key) => {
      const val = inMemoryCache.get(key);
      if (!val) {
        const err = new Error('Not found');
        err.code = 'ENOENT';
        throw err;
      }
      return Buffer.from(val);
    });

    vi.spyOn(storage, 'put').mockImplementation(async (key, buffer) => {
      inMemoryCache.set(key, buffer.toString('utf8'));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. Returns ERROR when image buffer is missing or empty', async () => {
    const res = await analyzeImageWithVision({
      imageBuffer: null,
      enableVisionProcessing: true,
      cfg: defaultCfg,
    });

    expect(res.status).toBe('ERROR');
    expect(res.error).toContain('Missing or invalid image buffer');
  });

  it('2. Returns DISABLED without calling provider when enableVisionProcessing is false', async () => {
    const chatSpy = vi.spyOn(provider, 'chatCompletion');

    const res = await analyzeImageWithVision({
      imageBuffer: dummyBuffer,
      enableVisionProcessing: false,
      cfg: defaultCfg,
    });

    expect(res.status).toBe('DISABLED');
    expect(res.reason).toContain('enableVisionProcessing: false');
    expect(chatSpy).not.toHaveBeenCalled();
  });

  it('3. Returns UNSUPPORTED_PROVIDER when model does not support image understanding', async () => {
    vi.spyOn(capabilities, 'resolveVisionCapability').mockResolvedValueOnce({
      supported: false,
      reason: 'Configured model text-davinci-003 is a text-only model',
      mode: 'unsupported',
    });

    const chatSpy = vi.spyOn(provider, 'chatCompletion');

    const res = await analyzeImageWithVision({
      imageBuffer: dummyBuffer,
      enableVisionProcessing: true,
      cfg: { ...defaultCfg, model: 'text-davinci-003' },
    });

    expect(res.status).toBe('UNSUPPORTED_PROVIDER');
    expect(res.reason).toContain('text-only model');
    expect(chatSpy).not.toHaveBeenCalled();
  });

  it('4. Successfully processes valid model output and generates Mermaid and Markdown', async () => {
    const mockModelJson = {
      visualType: 'FLOWCHART',
      title: 'OAuth Authentication',
      summary: 'Standard authorization code grant flow',
      entities: [
        { id: 'user', label: 'End User', category: 'actor' },
        { id: 'client', label: 'Web Application', category: 'component' },
        { id: 'auth_server', label: 'Authorization Server', category: 'process' },
      ],
      relations: [
        { id: 'r1', sourceId: 'user', targetId: 'client', direction: 'directed', label: 'Clicks Login' },
        { id: 'r2', sourceId: 'client', targetId: 'auth_server', direction: 'directed', label: 'Redirects' },
      ],
      tableCells: [],
      chart: null,
    };

    const chatSpy = vi.spyOn(provider, 'chatCompletion').mockResolvedValueOnce({
      text: JSON.stringify(mockModelJson),
      usage: { inputTokens: 450, outputTokens: 210 },
    });

    const res = await analyzeImageWithVision({
      imageBuffer: dummyBuffer,
      enableVisionProcessing: true,
      cfg: defaultCfg,
      userId,
      heading: 'Auth Flow',
    });

    expect(res.status).toBe('COMPLETED');
    expect(res.analysis.visualType).toBe('FLOWCHART');
    expect(res.analysis.entities).toHaveLength(3);
    expect(res.mermaid).toContain('flowchart TD');
    expect(res.mermaid).toContain('user -->|Clicks Login| client');
    expect(res.markdown).toContain('## Visual Diagram Analysis: OAuth Authentication');
    expect(res.markdown).toContain('Standard authorization code grant flow');
    expect(res.diagnostics.cacheHit).toBe(false);
    expect(chatSpy).toHaveBeenCalledTimes(1);
  });

  it('5. Uses cached analysis on cache hit and avoids calling chatCompletion', async () => {
    const mockModelJson = {
      visualType: 'ARCHITECTURE',
      title: 'Cached Architecture',
      summary: 'Microservices setup',
      entities: [{ id: 'gw', label: 'API Gateway', category: 'component' }],
      relations: [],
      tableCells: [],
      chart: null,
    };

    const chatSpy = vi.spyOn(provider, 'chatCompletion').mockResolvedValue({
      text: JSON.stringify(mockModelJson),
    });

    // Run first time to populate cache
    const firstRes = await analyzeImageWithVision({
      imageBuffer: dummyBuffer,
      enableVisionProcessing: true,
      cfg: defaultCfg,
      userId,
      heading: 'System Design',
    });
    expect(firstRes.status).toBe('COMPLETED');
    expect(firstRes.diagnostics.cacheHit).toBe(false);
    expect(chatSpy).toHaveBeenCalledTimes(1);

    // Wait a tick for background async cache write
    await new Promise((r) => setTimeout(r, 20));

    // Run second time with identical inputs -> cache hit
    const secondRes = await analyzeImageWithVision({
      imageBuffer: dummyBuffer,
      enableVisionProcessing: true,
      cfg: defaultCfg,
      userId,
      heading: 'System Design',
    });

    expect(secondRes.status).toBe('COMPLETED');
    expect(secondRes.diagnostics.cacheHit).toBe(true);
    expect(secondRes.analysis.title).toBe('Cached Architecture');
    expect(chatSpy).toHaveBeenCalledTimes(1); // Not called a second time!
  });

  it('6. Handles malformed model output safely without crashing', async () => {
    vi.spyOn(provider, 'chatCompletion').mockResolvedValueOnce({
      text: 'Sorry, I am unable to process this image format. Please upload another.',
    });

    const res = await analyzeImageWithVision({
      imageBuffer: dummyBuffer,
      enableVisionProcessing: true,
      cfg: defaultCfg,
      userId,
    });

    expect(res.status).toBe('MALFORMED_OUTPUT');
    expect(res.error).toContain('Model returned unparseable output');
  });

  it('7. Handles semantic validation failure safely without crashing', async () => {
    // Model returns entities, but relation references a non-existent entity
    const invalidSemanticJson = {
      visualType: 'FLOWCHART',
      title: 'Faulty Diagram',
      entities: [{ id: 'node_1', label: 'First Node' }],
      relations: [{ id: 'rel_1', sourceId: 'node_1', targetId: 'phantom_non_existent' }],
    };

    vi.spyOn(provider, 'chatCompletion').mockResolvedValueOnce({
      text: JSON.stringify(invalidSemanticJson),
    });

    const res = await analyzeImageWithVision({
      imageBuffer: dummyBuffer,
      enableVisionProcessing: true,
      cfg: defaultCfg,
      userId,
    });

    expect(res.status).toBe('VALIDATION_FAILED');
    expect(res.errors[0]).toContain('phantom_non_existent');
  });

  it('8. Preserves low-confidence relations as ambiguous dashed connectors in Mermaid and Markdown', async () => {
    const uncertainModelJson = {
      visualType: 'FLOWCHART',
      title: 'Uncertain Flow',
      summary: 'Process with dashed connection',
      entities: [
        { id: 'src', label: 'Source Module', category: 'node' },
        { id: 'tgt', label: 'Target Module', category: 'node' },
      ],
      relations: [
        {
          id: 'rel_uncertain',
          sourceId: 'src',
          targetId: 'tgt',
          confidence: 0.45, // < 0.7 -> should be auto-flagged as ambiguous & INFERRED_SEMANTIC
        },
      ],
    };

    vi.spyOn(provider, 'chatCompletion').mockResolvedValueOnce({
      text: JSON.stringify(uncertainModelJson),
    });

    const res = await analyzeImageWithVision({
      imageBuffer: dummyBuffer,
      enableVisionProcessing: true,
      cfg: defaultCfg,
      userId,
    });

    expect(res.status).toBe('COMPLETED');
    expect(res.analysis.relations[0].isAmbiguous).toBe(true);
    expect(res.analysis.relations[0].provenance).toBe('INFERRED_SEMANTIC');
    expect(res.mermaid).toContain('src -.-> tgt'); // Dashed arrow
    expect(res.markdown).toContain('Ambiguous: Low visual confidence');
  });

  it('9. Handles model timeout and AbortErrors gracefully without crashing', async () => {
    vi.spyOn(provider, 'chatCompletion').mockRejectedValueOnce(
      new Error('Request timed out after 60000ms')
    );

    const res = await analyzeImageWithVision({
      imageBuffer: dummyBuffer,
      enableVisionProcessing: true,
      cfg: defaultCfg,
      userId,
    });

    expect(res.status).toBe('ERROR');
    expect(res.error).toContain('timed out');
  });

  it('10. Never exposes secret API keys in error diagnostics or error messages', async () => {
    const secretKey = 'sk-darkbloom-super-secret-key-999';
    vi.spyOn(provider, 'chatCompletion').mockRejectedValueOnce(
      new Error(`Authentication failed with key ${secretKey} at endpoint`)
    );

    const res = await analyzeImageWithVision({
      imageBuffer: dummyBuffer,
      enableVisionProcessing: true,
      cfg: { ...defaultCfg, apiKey: secretKey },
      userId,
    });

    expect(res.status).toBe('ERROR');
    expect(res.error).not.toContain(secretKey);
    expect(res.error).toContain('***REDACTED***');
  });
});
//
