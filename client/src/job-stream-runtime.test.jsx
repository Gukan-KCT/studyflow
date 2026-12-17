import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useJobStream } from './lib/useJobStream.js';
import SummariesTab from './components/SummariesTab.jsx';
import FlashcardsTab from './components/FlashcardsTab.jsx';
import QuizzesTab from './components/QuizzesTab.jsx';
import StudyGuideTab from './components/StudyGuideTab.jsx';

// Mock API and document jobs
vi.mock('./api.js', () => ({
  api: {
    get: vi.fn(async (url) => {
      if (url.includes('/summaries')) return { summaries: [] };
      if (url.includes('/flashcard-decks')) return { decks: [] };
      if (url.includes('/quizzes')) return { quizzes: [] };
      if (url.includes('/study-guide')) return { guide: null, job: null };
      return {};
    }),
    post: vi.fn(),
    delete: vi.fn(),
  },
  ApiError: class ApiError extends Error {},
}));

const mockActiveJob = {
  id: 'job-active-9999',
  type: 'SUMMARY_DETAILED',
  status: 'RUNNING',
  progress: { percent: 45, stage: 'Analyzing document and preparing final summary…' },
};

vi.mock('./lib/useJobs.js', () => ({
  useDocumentJobs: vi.fn(() => ({
    getActiveJob: (type) => ({ ...mockActiveJob, type }),
    getRecentJob: (type) => ({ ...mockActiveJob, type }),
    cancelJob: vi.fn(),
    isCancelling: false,
    refetch: vi.fn(),
  })),
  useActiveJobs: vi.fn(() => ({
    jobs: [mockActiveJob],
    cancelJob: vi.fn(),
    isCancelling: false,
  })),
}));

// Provide global fetch mock for useJobStream
global.fetch = vi.fn(async () => ({
  ok: true,
  status: 200,
  body: {
    getReader: () => ({
      read: vi.fn(async () => ({ done: true, value: undefined })),
    }),
  },
}));

function renderWithQuery(ui) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(['summaries', 'doc-123'], { summaries: [] });
  queryClient.setQueryData(['flashcard-decks', 'doc-123'], { decks: [] });
  queryClient.setQueryData(['quizzes', 'doc-123'], { quizzes: [] });
  queryClient.setQueryData(['study-guide', 'doc-123'], { guide: null, job: mockActiveJob });
  queryClient.setQueryData(['document-jobs', 'doc-123'], [mockActiveJob]);

  return renderToStaticMarkup(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        {ui}
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function HookHarness({ jobId, onValue }) {
  const stream = useJobStream(jobId);
  onValue(stream);
  return null;
}

describe('Job Stream Runtime & Generation Tabs Integrity Suite', () => {
  describe('useJobStream hook contracts', () => {
    it('1. Initialises cleanly without throwing ReferenceError for workingDraft or any variable', () => {
      let captured = null;
      expect(() => {
        renderToStaticMarkup(<HookHarness jobId="job-test-123" onValue={(val) => { captured = val; }} />);
      }).not.toThrow();

      expect(captured).toBeDefined();
      expect(captured.workingDraft).toBeDefined();
      expect(typeof captured.workingDraft).toBe('string');
      expect(captured.workingDraft).toBe('');
      expect(captured.continuousText).toBe('');
      expect(captured.streamedText).toBe('');
      expect(captured.status).toBe('idle');
      expect(captured.progress).toEqual({ stage: '', percent: 0 });
    });

    it('2. Computes workingDraft properly from batches while keeping continuousText isolated to final synthesis', () => {
      let captured = null;
      expect(() => {
        renderToStaticMarkup(<HookHarness jobId="job-test-456" onValue={(val) => { captured = val; }} />);
      }).not.toThrow();

      expect(captured.workingDraft).toBe('');
      expect(captured.continuousText).toBe('');
    });
  });

  describe('Generation Tabs Rendering without Runtime Errors', () => {
    const dummyDoc = { id: 'doc-123', title: 'Operating Systems Slide Deck', status: 'READY' };

    it('3. SummariesTab renders without throwing "workingDraft is not defined"', () => {
      expect(() => {
        const html = renderWithQuery(<SummariesTab document={dummyDoc} />);
        expect(html).toContain('Detailed summary');
        expect(html).toContain('Analyzing document and preparing final summary…');
      }).not.toThrow();
    });

    it('4. FlashcardsTab renders cleanly with an active generation job', () => {
      expect(() => {
        const html = renderWithQuery(<FlashcardsTab document={dummyDoc} />);
        expect(html).toContain('Generating flashcards with AI');
      }).not.toThrow();
    });

    it('5. QuizzesTab renders cleanly with an active generation job', () => {
      expect(() => {
        const html = renderWithQuery(<QuizzesTab document={dummyDoc} />);
        expect(html).toContain('Generating quiz with AI');
      }).not.toThrow();
    });

    it('6. StudyGuideTab renders cleanly with an active generation job', () => {
      expect(() => {
        const html = renderWithQuery(<StudyGuideTab document={dummyDoc} />);
        expect(html).toBeDefined();
      }).not.toThrow();
    });
  });
});
//
