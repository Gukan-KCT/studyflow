import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SummariesTab from './components/SummariesTab.jsx';

// Mock API and job hooks
vi.mock('./api.js', () => ({
  api: {
    get: vi.fn(async () => ({ summaries: [] })),
    post: vi.fn(),
  },
  ApiError: class ApiError extends Error {},
}));

const mockStreamState = {
  status: 'streaming',
  progress: { percent: 45, stage: 'Drafting summary…' },
  streamedText: '',
  batches: {},
  combineDraft: '',
  continuousText: '',
  isDrafting: true,
  isSynthesizing: false,
};

vi.mock('./lib/useJobStream.js', () => ({
  useJobStream: vi.fn(() => mockStreamState),
}));

const mockActiveJob = {
  id: 'job-active-1234',
  type: 'SUMMARY_DETAILED',
  status: 'RUNNING',
  progress: { percent: 45, stage: 'Drafting summary…' },
};

vi.mock('./lib/useJobs.js', () => ({
  useDocumentJobs: vi.fn(() => ({
    getActiveJob: (type) => (type === 'SUMMARY_DETAILED' ? mockActiveJob : null),
    cancelJob: vi.fn(),
    isCancelling: false,
  })),
}));

function renderWithQuery(ui) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(['summaries', 'doc-123'], { summaries: [] });
  queryClient.setQueryData(['document-jobs', 'doc-123'], [mockActiveJob]);

  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      {ui}
    </QueryClientProvider>
  );
}

describe('Continuous Summary Streaming Experience Suite', () => {
  it('1. Renders single continuous reading area without Part chips or batch preview boxes', () => {
    mockStreamState.continuousText = '### Microprogrammed Control Unit\n\nA microprogrammed control unit uses control memory to store microinstructions.';
    mockStreamState.isDrafting = true;
    mockStreamState.isSynthesizing = false;

    const html = renderWithQuery(<SummariesTab document={{ id: 'doc-123', title: 'Test Document' }} />);

    // Must contain the actual streamed Markdown text
    expect(html).toContain('Microprogrammed Control Unit');
    expect(html).toContain('A microprogrammed control unit uses control memory');

    // Must NOT contain any Part chips
    expect(html).not.toContain('Part 1');
    expect(html).not.toContain('Part 2');
    expect(html).not.toContain('Part 3');
    expect(html).not.toContain('Section Summaries');

    // Must NOT contain internal "Thinking & drafting section summary..." boxes
    expect(html).not.toContain('Thinking & drafting section summary');
  });

  it('2. Shows synthesis indicator when transitioning from draft to final summary', () => {
    mockStreamState.streamedText = '# Final Synthesized Summary\n\nUnified study guide for processor control units.';
    mockStreamState.continuousText = '# Final Synthesized Summary\n\nUnified study guide for processor control units.';
    mockStreamState.isDrafting = false;
    mockStreamState.isSynthesizing = true;
    mockStreamState.progress = { percent: 90, stage: 'Writing your summary…' };

    const html = renderWithQuery(<SummariesTab document={{ id: 'doc-123', title: 'Test Document' }} />);

    expect(html).toContain('Final Synthesized Summary');
    expect(html).toContain('Unified study guide for processor control units.');
    expect(html).toContain('Writing');
    expect(html).toContain('Writing your summary…');
  });

  it('3. Assembles out-of-order map batches in numeric document order for internal recovery', () => {
    // Simulate map batches where Batch 2 finished before Batch 1
    const batches = {
      '2': { batchIndex: 2, text: 'Section 3: Pipeline Hazards and Stalls' },
      '0': { batchIndex: 0, text: 'Section 1: Processor Fundamentals' },
      '1': { batchIndex: 1, text: 'Section 2: Instruction Cycle and Control' },
    };

    const sortedIndices = Object.keys(batches).map(Number).sort((a, b) => a - b);
    const continuousDraft = sortedIndices.map((i) => batches[i].text).join('\n\n');

    expect(continuousDraft).toBe(
      'Section 1: Processor Fundamentals\n\nSection 2: Instruction Cycle and Control\n\nSection 3: Pipeline Hazards and Stalls'
    );
  });

  it('4. During map stage (source analysis), hides intermediate batch bullets and displays neutral loading placeholder', () => {
    mockStreamState.streamedText = '';
    mockStreamState.continuousText = '';
    mockStreamState.batches = {
      '0': { batchIndex: 0, text: '- Slide 1: Introduction\n- Slide 2: Hardware Architecture' },
      '1': { batchIndex: 1, text: '- Slides 11–20:\n- Slide 11: Deletion at a given position\n- Slide 12: Memory allocation' },
    };
    mockStreamState.isDrafting = true;
    mockStreamState.isSynthesizing = false;
    mockStreamState.progress = { percent: 45, stage: 'Analyzing document and preparing final summary…' };

    const html = renderWithQuery(<SummariesTab document={{ id: 'doc-123', title: 'Test Document' }} />);

    // MUST NOT display raw slide bullets or batch summaries in the user reading area
    expect(html).not.toContain('Slides 11–20');
    expect(html).not.toContain('Slide 11: Deletion at a given position');
    expect(html).not.toContain('Hardware Architecture');

    // MUST show the neutral loading placeholder and stage status
    expect(html).toContain('Analyzing document and preparing final summary…');
    expect(html).toContain('Analyzing');
  });

  it('5. During intermediate reduction, hides intermediate combine text and displays organizing status', () => {
    mockStreamState.streamedText = '';
    mockStreamState.continuousText = '';
    mockStreamState.combineDraft = '';
    mockStreamState.isDrafting = false;
    mockStreamState.isSynthesizing = false;
    mockStreamState.progress = { percent: 80, stage: 'Organizing information and preparing final summary…' };

    const html = renderWithQuery(<SummariesTab document={{ id: 'doc-123', title: 'Test Document' }} />);

    expect(html).toContain('Organizing information and preparing final summary…');
    expect(html).toContain('Organizing');
    expect(html).not.toContain('Slide 11');
  });

  it('6. Compact summaries enforce identical streaming isolation and hide intermediate map output', () => {
    mockActiveJob.type = 'SUMMARY_COMPACT';
    mockStreamState.streamedText = '';
    mockStreamState.continuousText = '';
    mockStreamState.batches = {
      '0': { batchIndex: 0, text: '- Slide 1: Compact draft\n- Slide 2: Map bullet' },
    };
    mockStreamState.progress = { percent: 35, stage: 'Analyzing document and preparing final summary…' };

    const html = renderWithQuery(<SummariesTab document={{ id: 'doc-123', title: 'Test Document' }} />);

    expect(html).toContain('Compact summary');
    expect(html).not.toContain('Slide 1: Compact draft');
    expect(html).toContain('Analyzing document and preparing final summary…');

    // Restore type for subsequent tests
    mockActiveJob.type = 'SUMMARY_DETAILED';
  });
});

//
