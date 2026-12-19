import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  estimateCostUsd,
  isPricingConfigured,
  getPricingConfigInfo,
} from '../src/services/ai/pricing.js';
import { createAssistantLimiters, aiLimiter } from '../src/middleware/rateLimit.js';

describe('pricing configuration (cached + host-aware)', () => {
  const prevEnv = process.env.PRICING_TABLE_JSON;

  beforeEach(() => {
    delete process.env.PRICING_TABLE_JSON;
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.PRICING_TABLE_JSON;
    else process.env.PRICING_TABLE_JSON = prevEnv;
    vi.restoreAllMocks();
  });

  it('keeps unverified Requesty and Darkbloom models unpriced (null) by default', () => {
    const tokens = { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 };
    expect(
      estimateCostUsd('openai-compatible', 'google/gemma-4-31b-it', tokens, {
        baseUrl: 'https://router.requesty.ai/v1',
      })
    ).toBeNull();
    expect(
      estimateCostUsd('openai-compatible', 'ternary-bonsai-2-27b', tokens, {
        baseUrl: 'https://api.darkbloom.dev/v1',
      })
    ).toBeNull();
    expect(
      isPricingConfigured('openai-compatible', 'ternary-bonsai-2-27b', {
        baseUrl: 'https://api.darkbloom.dev/v1',
      })
    ).toBe(false);
  });

  it('supports hostname-scoped overrides without conflating openai-compatible providers', () => {
    process.env.PRICING_TABLE_JSON = JSON.stringify({
      hosts: {
        'router.requesty.ai': { 'google/gemma-4-31b-it': { input: 0, output: 0 } },
        'api.darkbloom.dev': { 'ternary-bonsai-2-27b': { input: 0.1, output: 0.5 } },
      },
    });
    const tokens = { inputTokens: 1_000_000, outputTokens: 1_000_000, totalTokens: 2_000_000 };

    // Requesty explicitly configured as $0 returns 0 (not null)
    expect(
      estimateCostUsd('openai-compatible', 'google/gemma-4-31b-it', tokens, {
        baseUrl: 'https://router.requesty.ai/v1',
      })
    ).toBe(0);

    // Darkbloom configured rate calculates accurately
    expect(
      estimateCostUsd('openai-compatible', 'ternary-bonsai-2-27b', tokens, {
        baseUrl: 'https://api.darkbloom.dev/v1/',
      })
    ).toBeCloseTo(0.6, 6);

    // Another openai-compatible host using the same model stays unpriced
    expect(
      estimateCostUsd('openai-compatible', 'google/gemma-4-31b-it', tokens, {
        baseUrl: 'https://openrouter.ai/api/v1',
      })
    ).toBeNull();
  });

  it('caches parsed PRICING_TABLE_JSON across calls and invalidates when env changes', () => {
    const parseSpy = vi.spyOn(JSON, 'parse');
    process.env.PRICING_TABLE_JSON = JSON.stringify({
      groq: { 'custom-model': { input: 1, output: 2 } },
    });
    parseSpy.mockClear();

    const tokens = { inputTokens: 1000, outputTokens: 1000 };
    expect(estimateCostUsd('groq', 'custom-model', tokens)).toBeCloseTo(0.003, 6);
    expect(estimateCostUsd('groq', 'custom-model', tokens)).toBeCloseTo(0.003, 6);
    expect(estimateCostUsd('groq', 'custom-model', tokens)).toBeCloseTo(0.003, 6);
    expect(parseSpy).toHaveBeenCalledTimes(1);

    process.env.PRICING_TABLE_JSON = JSON.stringify({
      groq: { 'custom-model': { input: 2, output: 4 } },
    });
    expect(estimateCostUsd('groq', 'custom-model', tokens)).toBeCloseTo(0.006, 6);
    expect(parseSpy).toHaveBeenCalledTimes(2);
  });

  it('handles malformed PRICING_TABLE_JSON gracefully without throwing', () => {
    process.env.PRICING_TABLE_JSON = '{not valid json';
    const info = getPricingConfigInfo();
    expect(info.envOverrideInvalid).toBe(true);
    expect(estimateCostUsd('groq', 'llama-3.3-70b-versatile', { inputTokens: 1000, outputTokens: 1000 })).not.toBeNull();
  });
});

describe('assistant per-user rate limiters', () => {
  it('throttles bursts per user without blocking other users behind the same IP and preserves aiLimiter', async () => {
    expect(typeof aiLimiter).toBe('function');

    const app = express();
    app.use((req, _res, next) => {
      const uid = req.headers['x-test-user'];
      if (uid) req.user = { id: String(uid) };
      next();
    });
    const limiters = createAssistantLimiters({ burstLimit: 2, windowLimit: 10, skipFn: () => false });
    app.post('/assistant/chat', ...limiters, (_req, res) => res.json({ ok: true }));

    // User A succeeds twice, 3rd hits 429 burst limit
    expect((await request(app).post('/assistant/chat').set('x-test-user', 'user-a')).status).toBe(200);
    expect((await request(app).post('/assistant/chat').set('x-test-user', 'user-a')).status).toBe(200);
    const blocked = await request(app).post('/assistant/chat').set('x-test-user', 'user-a');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.message).toMatch(/too quickly/i);

    // User B on the exact same IP is NOT blocked by User A
    expect((await request(app).post('/assistant/chat').set('x-test-user', 'user-b')).status).toBe(200);
  });
});
