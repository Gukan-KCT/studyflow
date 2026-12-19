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

describe('useJobStream Stage 4 — Quiz progressive streaming, ordering & dedupe', () => {
  const origFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = origFetch;
  });

  it('renders questions progressively, deduplicates replays/snapshots, and preserves idx ordering', async () => {
    const sse = makeManualSseStream();
    global.fetch = vi.fn(async () => ({ ok: true, status: 200, body: sse.body }));

    let latest = null;
    function Harness() {
      latest = useJobStream('job-quiz-stream-1');
      return (
        <div>
          {latest.items.map((q) => (
            <span key={q.prompt} data-testid="q">{q.prompt}</span>
          ))}
        </div>
      );
    }

    const { getAllByTestId } = render(<Harness />);

    await act(async () => {
      // Question with idx 1 arrives before idx 0 (out-of-order replay)
      sse.send('id: 1\nevent: question_completed\ndata: {"question":{"idx":1,"type":"SHORT_ANSWER","prompt":"Define BCNF."}}\n\n');
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(getAllByTestId('q')).toHaveLength(1);

    await act(async () => {
      sse.send('id: 2\nevent: question_completed\ndata: {"question":{"idx":0,"type":"MCQ","prompt":"What is 3NF?","options":["A","B"]}}\n\n');
      // Duplicate with different case/punctuation
      sse.send('id: 3\nevent: question_completed\ndata: {"question":{"idx":1,"type":"SHORT_ANSWER","prompt":"define bcnf"}}\n\n');
      // Snapshot containing both
      sse.send('id: 4\nevent: job_snapshot\ndata: {"status":"RUNNING","items":[{"idx":0,"type":"MCQ","prompt":"What is 3NF?","options":["A","B"]},{"idx":1,"type":"SHORT_ANSWER","prompt":"Define BCNF."}]}\n\n');
      sse.close();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(getAllByTestId('q')).toHaveLength(2);
    // Ordered by idx: 0 before 1!
    expect(latest.items.map((q) => q.prompt)).toEqual(['What is 3NF?', 'Define BCNF.']);
  });
});
