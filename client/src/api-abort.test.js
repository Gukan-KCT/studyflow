import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from './api.js';

describe('api.js timeout and AbortSignal handling', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('rejects with 408 ApiError when timeoutMs fires even if an external signal is provided', async () => {
    vi.useFakeTimers();
    const external = new AbortController();
    let seenSignal;
    vi.stubGlobal('fetch', vi.fn((_url, init) => {
      seenSignal = init.signal;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    }));

    const promise = api.post('/assistant/chat', { message: 'hi' }, { timeoutMs: 50, signal: external.signal });
    const assertion = expect(promise).rejects.toMatchObject({ status: 408, kind: 'timeout' });
    await vi.advanceTimersByTimeAsync(60);
    await assertion;
    expect(seenSignal.aborted).toBe(true);
    expect(external.signal.aborted).toBe(false);
  });

  it('preserves AbortError (not 408 timeout) when the caller cancels via external signal', async () => {
    const external = new AbortController();
    vi.stubGlobal('fetch', vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      }, { once: true });
    })));

    const promise = api.post('/assistant/chat', { message: 'hi' }, { timeoutMs: 60_000, signal: external.signal });
    external.abort();
    const err = await promise.catch((e) => e);
    expect(err).not.toBeInstanceOf(ApiError);
    expect(err.name).toBe('AbortError');
  });

  it('fails immediately when an already-aborted external signal is passed', async () => {
    const external = new AbortController();
    external.abort();
    vi.stubGlobal('fetch', vi.fn((_url, init) => {
      expect(init.signal.aborted).toBe(true);
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      return Promise.reject(err);
    }));

    const err = await api.post('/assistant/chat', { message: 'hi' }, { timeoutMs: 60_000, signal: external.signal }).catch((e) => e);
    expect(err.name).toBe('AbortError');
  });

  it('parses SSE stream chunks including split UTF-8 and falls back on JSON responses', async () => {
    const encoder = new TextEncoder();
    const full =
      'event: status\ndata: {"phase":"thinking"}\n\n' +
      'event: delta\ndata: {"delta":"Hi 🚀"}\n\n' +
      'event: done\ndata: {"reply":"Hi 🚀","links":[],"topics":[],"page":{"key":"DASHBOARD"}}\n\n';
    const bytes = encoder.encode(full);
    const split = full.indexOf('🚀') + 2;
    const chunks = [bytes.subarray(0, split), bytes.subarray(split)];
    let idx = 0;

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: {
        getReader: () => ({
          read: async () => (idx < chunks.length ? { value: chunks[idx++], done: false } : { value: undefined, done: true }),
        }),
      },
    })));

    const events = [];
    const done = await api.stream('/assistant/chat', { message: 'hi', stream: true }, {
      timeoutMs: 5000,
      onEvent: (ev) => events.push(ev),
    });
    expect(events.map((e) => e.event)).toEqual(['status', 'delta', 'done']);
    expect(events[1].data.delta).toBe('Hi 🚀');
    expect(done.reply).toBe('Hi 🚀');

    // JSON fallback when content-type is application/json
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({ reply: 'Fallback JSON', links: [] }),
    })));
    const fallback = await api.stream('/assistant/chat', { message: 'hi', stream: true }, { timeoutMs: 5000 });
    expect(fallback.reply).toBe('Fallback JSON');
  });

  it('surfaces SSE error events as ApiError', async () => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode('event: error\ndata: {"error":{"message":"Stream failed","kind":"provider"}}\n\n');
    let sent = false;
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: {
        getReader: () => ({
          read: async () => {
            if (sent) return { value: undefined, done: true };
            sent = true;
            return { value: bytes, done: false };
          },
        }),
      },
    })));

    await expect(api.stream('/assistant/chat', { message: 'hi' }, { timeoutMs: 5000 })).rejects.toMatchObject({
      message: 'Stream failed',
      kind: 'provider',
    });
  });
});

