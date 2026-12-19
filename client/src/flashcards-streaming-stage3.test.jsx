import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, act } from '@testing-library/react';
import { useJobStream } from './lib/useJobStream.js';

function makeManualSseStream() {
  const encoder = new TextEncoder();
  let controller;
  const body = new ReadableStream({
    start(c) { controller = c; },
  });
  return {
    body,
    send: (chunk) => controller.enqueue(encoder.encode(chunk)),
    close: () => controller.close(),
  };
}

describe('useJobStream Stage 3 — Flash Cards incremental streaming & dedupe', () => {
  const origFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = origFetch;
  });

  it('renders cards progressively and deduplicates replayed events and snapshot reconciliation', async () => {
    const sse = makeManualSseStream();
    global.fetch = vi.fn(async () => ({ ok: true, status: 200, body: sse.body }));

    let latest = null;
    function Harness() {
      latest = useJobStream('job-fc-stream-1');
      return (
        <div>
          {latest.items.map((c) => (
            <span key={c.front} data-testid="card">{c.front}</span>
          ))}
        </div>
      );
    }

    const { getAllByTestId } = render(<Harness />);

    await act(async () => {
      sse.send('id: 1\nevent: card_completed\ndata: {"card":{"front":"What is TCP?","back":"Reliable transport."}}\n\n');
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(getAllByTestId('card')).toHaveLength(1);

    await act(async () => {
      // Replayed duplicate (different case/spacing) + new card + snapshot containing both
      sse.send('id: 2\nevent: card_completed\ndata: {"card":{"front":"  what is  tcp? ","back":"Dup"}}\n\n');
      sse.send('id: 3\nevent: card_completed\ndata: {"card":{"front":"What is UDP?","back":"Best-effort transport."}}\n\n');
      sse.send('id: 4\nevent: job_snapshot\ndata: {"status":"RUNNING","items":[{"front":"What is TCP?","back":"Reliable transport."},{"front":"What is UDP?","back":"Best-effort transport."}]}\n\n');
      sse.close();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(getAllByTestId('card')).toHaveLength(2);
    expect(latest.items.map((c) => c.front)).toEqual(['What is TCP?', 'What is UDP?']);
  });
});
