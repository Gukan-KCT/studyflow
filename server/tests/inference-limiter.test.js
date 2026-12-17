import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getEndpointKey,
  isLocalEndpoint,
  effectiveProviderConcurrency,
  InferenceLimiter,
} from '../src/services/ai/limiter.js';

describe('Inference Limiter Suite', () => {
  let limiter;

  beforeEach(() => {
    limiter = new InferenceLimiter();
    delete process.env.AI_MAX_CONCURRENCY;
    delete process.env.AI_LOCAL_MAX_CONCURRENCY;
    delete process.env.AI_CLOUD_MAX_CONCURRENCY;
    delete process.env.AI_LOCAL_HOSTS;
    delete process.env.AI_IS_LOCAL;
  });

  describe('Endpoint Detection & Concurrency Policy', () => {
    it('normalizes endpoint keys correctly', () => {
      expect(getEndpointKey({ provider: 'OpenAI-Compatible', baseUrl: 'http://localhost:11434/v1' }))
        .toBe('openai-compatible:http://localhost:11434');
      expect(getEndpointKey({ provider: 'gemini' }))
        .toBe('gemini:default');
    });

    it('identifies local endpoints correctly', () => {
      expect(isLocalEndpoint({ baseUrl: 'http://localhost:11434/v1' })).toBe(true);
      expect(isLocalEndpoint({ baseUrl: 'http://127.0.0.1:1234/v1' })).toBe(true);
      expect(isLocalEndpoint({ baseUrl: 'http://192.168.1.50:8000/v1' })).toBe(true);
      expect(isLocalEndpoint({ baseUrl: 'http://my-rig.local:5000/v1' })).toBe(true);
      expect(isLocalEndpoint({ baseUrl: 'https://api.openai.com/v1' })).toBe(false);
      expect(isLocalEndpoint({ baseUrl: 'https://api.groq.com/openai/v1' })).toBe(false);
    });

    it('supports custom AI_LOCAL_HOSTS configuration', () => {
      process.env.AI_LOCAL_HOSTS = 'gpu-box,ai-workstation.internal';
      expect(isLocalEndpoint({ baseUrl: 'http://gpu-box:8080/v1' })).toBe(true);
      expect(isLocalEndpoint({ baseUrl: 'http://ai-workstation.internal:8000/v1' })).toBe(true);
      expect(isLocalEndpoint({ baseUrl: 'https://api.darkbloom.dev/v1' })).toBe(false);
    });

    it('enforces concurrency 1 for local endpoints by default', () => {
      expect(effectiveProviderConcurrency({ baseUrl: 'http://localhost:11434/v1' })).toBe(1);
      expect(effectiveProviderConcurrency({ baseUrl: 'http://127.0.0.1:1234/v1' })).toBe(1);
    });

    it('enforces concurrency 2 for cloud providers by default', () => {
      expect(effectiveProviderConcurrency({ baseUrl: 'https://api.openai.com/v1' })).toBe(2);
      expect(effectiveProviderConcurrency({ provider: 'gemini' })).toBe(2);
    });

    it('allows explicit overrides via env or config', () => {
      process.env.AI_LOCAL_MAX_CONCURRENCY = '3';
      expect(effectiveProviderConcurrency({ baseUrl: 'http://localhost:11434/v1' })).toBe(3);

      expect(effectiveProviderConcurrency({ baseUrl: 'http://localhost:11434/v1', maxConcurrency: 4 })).toBe(4);
    });
  });

  describe('Slot Acquisition, Queueing & Cancellation', () => {
    it('allows 1 slot immediately for local endpoint and queues the second', async () => {
      const cfg = { provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1' };

      const slot1 = await limiter.acquire(cfg);
      expect(slot1.queueWaitMs).toBe(0);
      expect(limiter.getStatus(getEndpointKey(cfg))).toEqual({ active: 1, queued: 0 });

      let slot2Acquired = false;
      const slot2Promise = limiter.acquire(cfg).then((s) => {
        slot2Acquired = true;
        return s;
      });

      // Slot 2 should be queued
      await new Promise((r) => setTimeout(r, 20));
      expect(slot2Acquired).toBe(false);
      expect(limiter.getStatus(getEndpointKey(cfg))).toEqual({ active: 1, queued: 1 });

      // Release slot 1
      slot1.release();

      const slot2 = await slot2Promise;
      expect(slot2Acquired).toBe(true);
      expect(slot2.queueWaitMs).toBeGreaterThanOrEqual(15);
      expect(limiter.getStatus(getEndpointKey(cfg))).toEqual({ active: 1, queued: 0 });

      slot2.release();
      expect(limiter.getStatus(getEndpointKey(cfg))).toEqual({ active: 0, queued: 0 });
    });

    it('allows 2 concurrent slots for cloud endpoints', async () => {
      const cfg = { provider: 'openai', baseUrl: 'https://api.openai.com/v1' };

      const slot1 = await limiter.acquire(cfg);
      const slot2 = await limiter.acquire(cfg);

      expect(slot1.queueWaitMs).toBe(0);
      expect(slot2.queueWaitMs).toBe(0);
      expect(limiter.getStatus(getEndpointKey(cfg))).toEqual({ active: 2, queued: 0 });

      slot1.release();
      slot2.release();
    });

    it('cancels queued request immediately when abort signal triggers', async () => {
      const cfg = { provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1' };
      const slot1 = await limiter.acquire(cfg);

      const ac = new AbortController();
      const queuedPromise = limiter.acquire({ ...cfg, signal: ac.signal });

      expect(limiter.getStatus(getEndpointKey(cfg))).toEqual({ active: 1, queued: 1 });

      ac.abort();

      await expect(queuedPromise).rejects.toThrow('Inference cancelled by user');
      expect(limiter.getStatus(getEndpointKey(cfg))).toEqual({ active: 1, queued: 0 });

      slot1.release();
      expect(limiter.getStatus(getEndpointKey(cfg))).toEqual({ active: 0, queued: 0 });
    });

    it('throws immediately if signal is already aborted prior to acquire', async () => {
      const cfg = { provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1' };
      const ac = new AbortController();
      ac.abort();

      await expect(limiter.acquire({ ...cfg, signal: ac.signal })).rejects.toThrow('Inference cancelled by user');
      expect(limiter.getStatus(getEndpointKey(cfg))).toEqual({ active: 0, queued: 0 });
    });
  });
});

//
