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

    it('prioritizes high-priority requests over queued background jobs without preempting active work', async () => {
      const cfg = { provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1' };
      const order = [];
      const active = await limiter.acquire({ ...cfg, priority: 'normal' });
      const bg1 = limiter.acquire({ ...cfg, priority: 'normal' }).then((s) => { order.push('bg1'); return s; });
      const chat1 = limiter.acquire({ ...cfg, priority: 'high' }).then((s) => { order.push('chat1'); return s; });
      const chat2 = limiter.acquire({ ...cfg, priority: 'high' }).then((s) => { order.push('chat2'); return s; });

      expect(limiter.getQueueBreakdown(getEndpointKey(cfg))).toMatchObject({ active: 1, queued: 3, highQueued: 2, normalQueued: 1 });
      active.release();
      const s1 = await chat1;
      s1.release();
      const s2 = await chat2;
      s2.release();
      const s3 = await bg1;
      s3.release();

      expect(order).toEqual(['chat1', 'chat2', 'bg1']);
      expect(limiter.getQueueBreakdown(getEndpointKey(cfg))).toMatchObject({ active: 0, queued: 0, highQueued: 0, normalQueued: 0 });
    });

    it('prevents starvation of normal background jobs after consecutive high-priority dispatches', async () => {
      process.env.AI_HIGH_PRIORITY_BURST = '2';
      const cfg = { provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1' };
      const order = [];
      const active = await limiter.acquire({ ...cfg, priority: 'normal' });
      const bg1 = limiter.acquire({ ...cfg, priority: 'normal' }).then((s) => { order.push('bg1'); return s; });
      const h1 = limiter.acquire({ ...cfg, priority: 'high' }).then((s) => { order.push('h1'); return s; });
      const h2 = limiter.acquire({ ...cfg, priority: 'high' }).then((s) => { order.push('h2'); return s; });
      const h3 = limiter.acquire({ ...cfg, priority: 'high' }).then((s) => { order.push('h3'); return s; });

      active.release();
      (await h1).release();
      (await h2).release();
      (await bg1).release();
      (await h3).release();

      expect(order).toEqual(['h1', 'h2', 'bg1', 'h3']);
      delete process.env.AI_HIGH_PRIORITY_BURST;
    });

    it('respects explicit isLocal=true for non-loopback endpoints', async () => {
      const cfg = { provider: 'openai-compatible', baseUrl: 'https://custom-local.example.test/v1', isLocal: true };
      expect(effectiveProviderConcurrency(cfg)).toBe(1);
      const s1 = await limiter.acquire(cfg);
      let s2Ready = false;
      const s2Promise = limiter.acquire(cfg).then((s) => { s2Ready = true; return s; });
      await new Promise((r) => setTimeout(r, 15));
      expect(s2Ready).toBe(false);
      s1.release();
      (await s2Promise).release();
    });
  });
});

//
