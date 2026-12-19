import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, act } from '@testing-library/react';
import { useJobStream } from './lib/useJobStream.js';

function makeManualSseStream() {
  const encoder = new TextEncoder();
  let controller;
  const body = new ReadableStream({ start(c) { controller = c; } });
  return {
    body,
    send: (chunk) => controller.enqueue(encoder.encode(chunk)),
    close: () => controller.close(),
  };
}

describe('useJobStream Stage 5 — Study Guide Practice Questions & section_failed', () => {
  const origFetch = global.fetch;

  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => { global.fetch = origFetch; });

  it('renders Practice Questions progressively, dedupes replays/snapshots, preserves idx order, and handles section_failed without overwriting COMPLETED', async () => {
    const sse = makeManualSseStream();
    const onSectionFailed = vi.fn();
    global.fetch = vi.fn(async () => ({ ok: true, status: 200, body: sse.body }));

    let latest = null;
    function Harness() {
      latest = useJobStream('job-sg-stage5', { onSectionFailed });
      return (
        <div>
          {latest.items.map((q) => (
            <span key={q.question} data-testid="pq">{q.question}</span>
          ))}
        </div>
      );
    }

    const { getAllByTestId } = render(<Harness />);

    await act(async () => {
      sse.send('id: 1\nevent: question_completed\ndata: {"question":{"idx":1,"question":"What is segmentation?","answer":"Logical segments.","sectionKey":"test-yourself"}}\n\n');
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(getAllByTestId('pq')).toHaveLength(1);

    await act(async () => {
      sse.send('id: 2\nevent: question_completed\ndata: {"question":{"idx":0,"question":"What is paging?","answer":"Fixed-size pages.","sectionKey":"test-yourself"}}\n\n');
      // Duplicate replay
      sse.send('id: 3\nevent: question_completed\ndata: {"question":{"idx":1,"question":"what is segmentation","answer":"Dup","sectionKey":"test-yourself"}}\n\n');
      // Completed section must stay COMPLETED even if late section_failed arrives
      sse.send('id: 4\nevent: section_completed\ndata: {"key":"overview","title":"Topic Overview","idx":0,"content":"Done"}\n\n');
      sse.send('id: 5\nevent: section_failed\ndata: {"key":"overview","title":"Topic Overview","idx":0,"error":"Late failure"}\n\n');
      // Legitimate failure on another section
      sse.send('id: 6\nevent: section_failed\ndata: {"key":"compare","title":"Comparisons","idx":4,"error":"Timed out"}\n\n');
      sse.close();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(getAllByTestId('pq')).toHaveLength(2);
    expect(latest.items.map((q) => q.question)).toEqual(['What is paging?', 'What is segmentation?']);
    expect(latest.sections.find((s) => s.key === 'overview')?.status).toBe('COMPLETED');
    expect(latest.sections.find((s) => s.key === 'compare')?.status).toBe('FAILED');
    expect(latest.sections.find((s) => s.key === 'compare')?.errorMessage).toBe('Timed out');
    expect(onSectionFailed).toHaveBeenCalledTimes(1);
    expect(onSectionFailed).toHaveBeenCalledWith(expect.objectContaining({ key: 'compare' }));
  });
});
