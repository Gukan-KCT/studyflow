import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('./api.js', () => {
  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  return { ApiError, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
vi.mock('./auth.jsx', () => ({ useAuth: () => ({ user: { name: 'Ada Lovelace', email: 'ada@example.com' } }) }));

const { api } = await import('./api.js');
const { default: Dashboard } = await import('./pages/Dashboard.jsx');

// 14 UTC days ending "today", oldest first — the shape /progress/overview returns.
function activity(counts) {
  const end = Date.UTC(2026, 11, 17);
  return counts.map((count, i) => ({ date: new Date(end - (counts.length - 1 - i) * 864e5).toISOString().slice(0, 10), count }));
}

const overview = {
  documents: { total: 4, ready: 3, processing: 0, needsOcr: 1, failed: 0 },
  decks: 1, cards: 10, dueCount: 4, quizzes: 2, completedAttempts: true, attempts: 3, avgScore: 63.3,
  totalReviews: 78, streak: 5,
  activity: activity([0, 3, 5, 0, 8, 12, 6, 0, 0, 9, 14, 7, 4, 10]),
  recentAttempts: [
    { id: 'att1', score: 90, correctCount: 9, totalQuestions: 10, finishedAt: '2026-12-16T10:00:00Z', quiz: { id: 'qz1', title: 'Cell Biology quiz', documentId: 'doc1' } },
  ],
};
const documents = {
  documents: [
    { id: 'doc1', title: 'Cell Biology — Lecture 4', fileExt: 'pdf', status: 'READY', createdAt: '2026-12-16T09:00:00Z', subject: { name: 'Biology' } },
    { id: 'doc2', title: 'Scanned Worksheet', fileExt: 'pdf', status: 'NEEDS_OCR', createdAt: '2026-12-09T09:00:00Z', subject: null },
  ],
};

function setup(routes = { '/progress/overview': overview, '/documents': documents }) {
  api.get.mockImplementation((url) => {  return (url in routes ? Promise.resolve(routes[url]) : Promise.reject(new Error(`unexpected ${url}`))); });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><Dashboard /></MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Dashboard', () => {
  beforeEach(() => { api.get.mockReset(); });

  it('greets the user and keeps the primary actions', async () => {
    setup();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Ada$/);
    expect(screen.getByRole('link', { name: /Upload document/ })).toHaveAttribute('href', '/library');
    expect(await screen.findByRole('link', { name: /Start review\s*4/ })).toHaveAttribute('href', '/review');
  });

  it('shows the key figures from /progress/overview unchanged', async () => {
    setup();
    const figures = await screen.findByRole('region', { name: 'Key figures' });
    await within(figures).findByText('Due today');
    const tile = (label) => within(figures).getByText(label).closest('a');
    expect(tile('Due today')).toHaveTextContent('4');
    expect(tile('Due today')).toHaveTextContent('10 cards in 1 deck');
    expect(tile('Due today')).toHaveAttribute('href', '/review');
    expect(tile('Review streak')).toHaveTextContent('5 days');
    expect(tile('Review streak')).toHaveTextContent('78 reviews all time');
    expect(tile('Documents')).toHaveTextContent('3 ready');
    expect(tile('Quiz average')).toHaveTextContent('63.3%');
    expect(tile('Quiz average')).toHaveTextContent('from 3 attempts');
  });

  it('summarises the 14-day chart from the real activity data', async () => {
    setup();
    const table = await screen.findByRole('table', { name: /reviews per day/i });
    expect(within(table).getAllByRole('row')).toHaveLength(15); // header + 14 days
    const reviews = screen.getByText('Reviews', { selector: 'dt' }).nextElementSibling;
    expect(reviews).toHaveTextContent('78'); // sum of activity
    expect(screen.getByText('Active days', { selector: 'dt' }).nextElementSibling).toHaveTextContent('10 / 14');
    expect(screen.getByText('Best day', { selector: 'dt' }).nextElementSibling).toHaveTextContent('14');
  });

  it('lists recent documents and quiz scores with working links, plus the OCR notice', async () => {
    setup();
    expect(await screen.findByRole('link', { name: /Cell Biology — Lecture 4/ })).toHaveAttribute('href', '/library/doc1');
    expect(screen.getByText('Needs OCR')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Review quiz Cell Biology quiz, score 90%/ }))
      .toHaveAttribute('href', '/documents/doc1?tab=quiz&quiz=qz1&attempt=att1');
    expect(screen.getByRole('status')).toHaveTextContent('1 document needs OCR');
  });

  it('keeps the three original quick actions', async () => {
    setup();
    for (const [name, href] of [['Upload a document', '/library'], ['Review flashcards', '/review'], ['Track your progress', '/progress']]) {
      expect(screen.getByRole('link', { name: new RegExp(name) })).toHaveAttribute('href', href);
    }
  });

  it('shows empty states for a new user', async () => {
    setup({
      '/progress/overview': { ...overview, documents: { total: 0, ready: 0, processing: 0, needsOcr: 0, failed: 0 }, cards: 0, decks: 0, dueCount: 0, attempts: 0, avgScore: null, totalReviews: 0, streak: 0, activity: activity(Array(14).fill(0)), recentAttempts: [] },
      '/documents': { documents: [] },
    });
    expect(await screen.findByText('No documents yet')).toBeInTheDocument();
    expect(screen.getByText('No quiz attempts yet')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('offers a retry when stats fail to load', async () => {
    setup({ '/documents': documents });
    expect(await screen.findByText('Couldn’t load your stats')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument();
  });
});
