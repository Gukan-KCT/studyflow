import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('./api.js', () => {
  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  return { ApiError, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
vi.mock('./lib/useJobs.js', () => ({
  useDocumentJobs: () => ({ getActiveJob: () => null, getRecentJob: () => null, cancelJob: vi.fn(), isCancelling: false }),
}));

const { api, ApiError } = await import('./api.js');
const { default: QuizzesTab } = await import('./components/QuizzesTab.jsx');

const questions = [{ id: 'q1', type: 'MCQ', prompt: 'Pick one', options: ['Alpha', 'Beta'] }];
const done = {
  id: 'a1', status: 'COMPLETED', score: 100, correctCount: 1, totalQuestions: 1, finishedAt: '2026-12-16T10:00:00Z',
  answers: [{ questionId: 'q1', type: 'MCQ', prompt: 'Pick one', given: '1', correct: true, correctIndex: 1, feedback: 'Correct.' }],
};
const partial = {
  ...done, status: 'IN_PROGRESS', score: null, correctCount: null, gradingIncomplete: true,
  answers: [{ ...done.answers[0], correct: false, gradePending: true, feedback: 'Not graded yet' }],
};
let submitted;

function open(path = '/documents/d1?tab=quiz') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })}>
      <MemoryRouter initialEntries={[path]}><QuizzesTab document={{ id: 'd1' }} /></MemoryRouter>
    </QueryClientProvider>
  );
}
async function takeQuiz(user) {
  await user.click(await screen.findByRole('button', { name: 'Take quiz' }));
  await user.click(await screen.findByRole('button', { name: 'Start quiz' }));
  await user.click(await screen.findByRole('button', { name: /Beta/ }));
  await user.click(screen.getByRole('button', { name: 'Submit quiz' }));
}

beforeEach(() => {
  submitted = 0;
  api.post.mockReset();
  api.get.mockReset().mockImplementation(async (url) => {
    if (url.startsWith('/quizzes?')) return { quizzes: [{ id: 'z1', title: 'Bio', _count: { questions: 1, attempts: submitted }, lastScore: submitted ? 100 : null }] };
    if (url === '/quizzes/z1') return { quiz: { id: 'z1', title: 'Bio', questionCount: 1, questions } };
    if (url === '/quizzes/z1/attempts') return { attempts: [done] };
    if (url === '/attempts/a1') return { attempt: done, questions };
    throw new Error(`unexpected ${url}`);
  });
});

describe('quiz results', () => {
  it('shows the result after a browser timeout and refreshes the list', async () => {
    const user = userEvent.setup();
    let tries = 0;
    api.post.mockImplementation(async (url) => {
      if (url.endsWith('/attempts')) return { attempt: { id: 'a1' } };
      if (++tries === 1) throw new ApiError(408, 'Request timed out');
      submitted = 1;
      return { attempt: done };
    });
    open();
    await takeQuiz(user);
    expect(await screen.findByText('Great work!')).toBeInTheDocument();
    expect(tries).toBe(2);
    await user.click(screen.getByRole('button', { name: /Back to quizzes/ }));
    expect(await screen.findByText(/1 attempt$/)).toBeInTheDocument();
    expect(screen.getByText(/last: 100%/)).toBeInTheDocument();
  });

  it('shows partly graded answers and finishes grading', async () => {
    const user = userEvent.setup();
    const replies = [{ attempt: partial, gradingIncomplete: true, message: 'Saved. Reason: grader is off' }, { attempt: done }];
    api.post.mockImplementation(async (url) => (url.endsWith('/attempts') ? { attempt: { id: 'a1' } } : replies.shift()));
    open();
    await takeQuiz(user);
    expect(await screen.findByText(/grader is off/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Finish grading' }));
    expect(await screen.findByText('Great work!')).toBeInTheDocument();
  });

  it('clears an old error when submitting again', async () => {
    const user = userEvent.setup();
    let tries = 0;
    api.post.mockImplementation(async (url) => {
      if (url.endsWith('/attempts')) return { attempt: { id: 'a1' } };
      if (++tries === 1) throw new ApiError(500, 'Server problem');
      return new Promise(() => {});
    });
    open();
    await takeQuiz(user);
    expect(await screen.findByText('Server problem')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Submit quiz' }));
    await waitFor(() => expect(screen.queryByText('Server problem')).not.toBeInTheDocument());
  });

  it('lists my own attempts under Results', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Results' }));
    await user.click(await screen.findByRole('button', { name: /100% \(1\/1\)/ }));
    expect(await screen.findByText('Great work!')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
  });

  it('opens an attempt from a review link and can be closed', async () => {
    const user = userEvent.setup();
    open('/documents/d1?tab=quiz&quiz=z1&attempt=a1');
    expect(await screen.findByText('Great work!')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('handles empty quiz questions safely without crashing', async () => {
    const user = userEvent.setup();
    api.get.mockImplementation(async (url) => {
      if (url.startsWith('/quizzes?')) return { quizzes: [{ id: 'z1', title: 'Empty', _count: { questions: 0, attempts: 0 }, lastScore: null }] };
      if (url === '/quizzes/z1') return { quiz: { id: 'z1', title: 'Empty', questionCount: 0, questions: [] } };
      throw new Error(`unexpected ${url}`);
    });
    api.post.mockResolvedValue({ attempt: { id: 'a1' } });
    open();
    await user.click(await screen.findByRole('button', { name: 'Take quiz' }));
    await user.click(await screen.findByRole('button', { name: 'Start quiz' }));
    expect(await screen.findByText('This quiz has no questions.')).toBeInTheDocument();
  });

  it('shows an error state instead of "No attempts yet" when shared attempts fail to load', async () => {
    const user = userEvent.setup();
    api.get.mockImplementation(async (url) => {
      if (url.startsWith('/quizzes?')) return { quizzes: [{ id: 'z1', title: 'Bio', _count: { questions: 1, attempts: 0 }, lastScore: null }] };
      if (url === '/quizzes/z1/shared-attempts') throw new ApiError(500, 'Database unreachable');
      throw new Error(`unexpected ${url}`);
    });
    open();
    await user.click(await screen.findByRole('button', { name: 'Results' }));
    await user.click(screen.getByRole('tab', { name: 'Shared link' }));
    expect(await screen.findByText('Could not load shared attempts')).toBeInTheDocument();
    expect(screen.queryByText('No attempts yet')).not.toBeInTheDocument();
  });
});
//
