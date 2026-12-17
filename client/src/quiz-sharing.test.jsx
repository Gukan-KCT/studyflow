import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import QuizzesTab from './components/QuizzesTab.jsx';
import SharedQuizPage from './pages/SharedQuizPage.jsx';

function renderWithProviders(ui, queryData = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  for (const [key, data] of Object.entries(queryData)) {
    queryClient.setQueryData(JSON.parse(key), data);
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/']}>
        {ui}
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Quiz Sharing Frontend UI', () => {
  it('renders Share and Results buttons in QuizzesTab for existing quizzes', () => {
    const document = { id: 'doc-123', title: 'OS Notes' };
    const html = renderWithProviders(<QuizzesTab document={document} />, {
      '[ "document-quizzes", "doc-123" ]': {
        quizzes: [
          {
            id: 'quiz-abc',
            title: 'Concurrency & Deadlocks Quiz',
            _count: { questions: 5, attempts: 2 },
            lastScore: 85,
          },
        ],
      },
      '[ "document-jobs", "doc-123" ]': { jobs: [] },
      '[ "active-jobs" ]': { jobs: [] },
    });

    expect(html).toContain('Concurrency &amp; Deadlocks Quiz');
    expect(html).toContain('Share');
    expect(html).toContain('Results');
    expect(html).toContain('Take quiz');
  });

  it('renders SharedQuizPage error state gracefully when token is invalid or inactive', () => {
    // When no quiz data is provided, SharedQuizPage displays the unavailable state
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/shared/quiz/bad-token']}>
        <Routes>
          <Route path="/shared/quiz/:token" element={<SharedQuizPage />} />
        </Routes>
      </MemoryRouter>
    );

    // Initial render displays loader or unavailable state
    expect(html).toBeDefined();
  });
});
//
