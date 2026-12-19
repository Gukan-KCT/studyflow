import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, act } from '@testing-library/react';
import { useJobStream } from './lib/useJobStream.js';

function makeSseStream(chunks) {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i < chunks.length) {
        controller.enqueue(encoder.encode(chunks[i++]));
      } else {
        controller.close();
      }
    },
  });
}

describe('useJobStream Stage 1 fixes', () => {
  const origFetch = global.fetch;
  const origRaf = global.requestAnimationFrame;
  const origCaf = global.cancelAnimationFrame;

  beforeEach(() => {
    global.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    global.cancelAnimationFrame = (id) => clearTimeout(id);
  });

  afterEach(() => {
    global.fetch = origFetch;
    global.requestAnimationFrame = origRaf;
    global.cancelAnimationFrame = origCaf;
    vi.restoreAllMocks();
  });

  it('appends final-combine tokens exactly once using text_delta as single canonical source', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: makeSseStream([
        'id: 1\nevent: combine_started\ndata: {"level":0,"groupIndex":0,"isFinalPass":true}\n\n',
        'id: 2\nevent: clear_draft\ndata: {"stage":"final combine"}\n\n',
        'id: 3\nevent: combine_delta\ndata: {"level":0,"groupIndex":0,"isFinalPass":true,"text":"Hello "}\n\n',
        'id: 4\nevent: text_delta\ndata: {"text":"Hello "}\n\n',
        'id: 5\nevent: combine_delta\ndata: {"level":0,"groupIndex":0,"isFinalPass":true,"text":"World"}\n\n',
        'id: 6\nevent: text_delta\ndata: {"text":"World"}\n\n',
      ]),
    }));

    let latest = null;
    function Harness() {
      latest = useJobStream('job-sum-1');
      return null;
    }

    render(<Harness />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(latest.streamedText).toBe('Hello World');
    expect(latest.continuousText).toBe('Hello World');
    expect(latest.combineDraft).toBe('Hello World');
  });

  it('invokes onCancel callback when server emits job_cancelled', async () => {
    const onCancel = vi.fn();
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: makeSseStream([
        'id: 1\nevent: job_cancelled\ndata: {"error":"Cancelled by user"}\n\n',
      ]),
    }));

    let latest = null;
    function Harness() {
      latest = useJobStream('job-cancel-1', { onCancel });
      return null;
    }

    render(<Harness />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(latest.status).toBe('cancelled');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith({ error: 'Cancelled by user' });
  });
});
