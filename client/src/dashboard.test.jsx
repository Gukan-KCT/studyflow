import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

function activity(counts) {
  const end = Date.UTC(2026, 11, 17);
  return counts.map((count, i) => ({ date: new Date(end - (counts.length - 1 - i) * 864e5).toISOString().slice(0, 10), count }));
}

const overview = {
  documents: { total: 4, ready: 3, processing: 0, needsOcr: 1, failed: 0 },
  decks: 1, cards: 10, dueCount: 4, quizzes: 2, attempts: 3, avgScore: 63.3, totalReviews: 78, streak: 5,
  activity: activity([0, 3, 5, 0, 8, 12, 6, 0, 0, 9, 14, 7, 4, 10]),
  recentAttempts: [],
};
const now = Date.now();
const journey = {
  windowDays: 30,
  events: [
    { id: 'attempt-a1', type: 'QUIZ_COMPLETED', at: new Date(now - 3600e3).toISOString(), title: 'Cell Biology quiz',
      detail: { score: 90, correctCount: 9, totalQuestions: 10 }, href: '/documents/doc1?tab=quiz&quiz=qz1&attempt=a1' },
    { id: 'doc-doc1', type: 'DOCUMENT_ADDED', at: new Date(now - 3 * 864e5).toISOString(), title: 'Cell Biology — Lecture 4',
      detail: { status: 'READY', fileExt: 'pdf', pageCount: 12 }, href: '/documents/doc1' },
  ],
  recommendations: [
    { id: 'due-cards', kind: 'REVIEW_DUE', priority: 'HIGH', title: 'Review 4 due flashcards', reason: 'Due now.', href: '/flashcards/due', action: 'Start review' },
  ],
};
const metrics = [
  { key: 'QUIZZES_COMPLETED', label: 'Complete quizzes', unit: 'quiz', category: 'QUIZ', description: 'Fully graded quiz attempts.', needsMinScore: false },
  { key: 'CARDS_REVIEWED', label: 'Review flashcards', unit: 'card', category: 'FLASHCARDS', description: 'Each card you rate.', needsMinScore: false },
];
const autoTask = {
  id: 't1', title: 'Complete 5 quizzes', description: null, category: 'QUIZ', priority: 'MEDIUM', mode: 'AUTO',
  metric: 'QUIZZES_COMPLETED', target: 5, minScore: null, trackFrom: new Date(now - 864e5).toISOString(), dueAt: null,
  status: 'PENDING', progress: 3, completedAt: null, createdAt: new Date(now - 864e5).toISOString(),
};
const manualTask = { ...autoTask, id: 't2', title: 'Rewrite notes', mode: 'MANUAL', metric: null, target: null, progress: 0, category: 'GENERAL', priority: 'HIGH' };

let state;
function setup(overrides = {}) {
  state = { tasks: [autoTask, manualTask], ...overrides };
  api.get.mockImplementation((url) => {
    if (url === '/progress/overview') return overrides.overviewError ? Promise.reject(new Error('down')) : Promise.resolve(overview);
    if (url === '/tasks') return Promise.resolve({ tasks: state.tasks, metrics });
    if (url.startsWith('/dashboard/journey')) return Promise.resolve(overrides.journey ?? journey);
    return Promise.reject(new Error(`unexpected ${url}`));
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    user: userEvent.setup(),
    ...render(
      <QueryClientProvider client={client}>
        <MemoryRouter><Dashboard /></MemoryRouter>
      </QueryClientProvider>
    ),
  };
}

describe('Learning Journey Dashboard', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('greets the user and keeps the primary actions', async () => {
    setup();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Ada$/);
    expect(screen.getByRole('link', { name: /Upload document/ })).toHaveAttribute('href', '/library');
    expect(await screen.findByRole('link', { name: /Start review\s*4/ })).toHaveAttribute('href', '/flashcards/due');
  });

  it('shows the learning overview from /progress/overview', async () => {
    setup();
    const region = await screen.findByRole('region', { name: 'Learning overview' });
    expect(within(region).getByText('Due for review').closest('a')).toHaveAttribute('href', '/flashcards/due');
    expect(within(region).getByText('10 cards in 1 deck')).toBeInTheDocument();
    expect(within(region).getByText('78 reviews in 14 days')).toBeInTheDocument();
    expect(within(region).getByText('from 3 attempts')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('1 document needs OCR');
  });

  it('renders real timeline events that expand and link to the source', async () => {
    const { user } = setup();
    const toggle = await screen.findByRole('button', { name: /Quiz completed.*Cell Biology quiz/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('9/10 answers correct')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View result/ })).toHaveAttribute('href', '/documents/doc1?tab=quiz&quiz=qz1&attempt=a1');
  });

  it('filters the timeline by activity type', async () => {
    const { user } = setup();
    await screen.findByText('Cell Biology quiz');
    await user.click(screen.getByRole('button', { name: 'Documents' }));
    expect(screen.queryByText('Cell Biology quiz')).not.toBeInTheDocument();
    expect(screen.getByText('Cell Biology — Lecture 4')).toBeInTheDocument();
  });

  it('shows target progress, and a checkbox for every task', async () => {
    setup();
    const bar = await screen.findByRole('progressbar', { name: 'Complete 5 quizzes progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '3');
    expect(bar).toHaveAttribute('aria-valuemax', '5');
    expect(screen.getByRole('checkbox', { name: 'Mark “Complete 5 quizzes” as done' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('checkbox', { name: 'Mark “Rewrite notes” as done' })).toHaveAttribute('aria-checked', 'false');
  });

  it('completes a manual task through the API', async () => {
    const { user } = setup();
    api.patch.mockResolvedValue({ task: { ...manualTask, status: 'COMPLETED' } });
    await user.click(await screen.findByRole('checkbox', { name: 'Mark “Rewrite notes” as done' }));
    expect(api.patch).toHaveBeenCalledWith('/tasks/t2', { completed: true });
  });

  it('never ticks a task when its target is reached, only when the user does', async () => {
    const { client, user } = setup({ tasks: [autoTask] });
    const box = () => screen.getByRole('checkbox', { name: /Complete 5 quizzes/ });
    await screen.findByRole('progressbar', { name: 'Complete 5 quizzes progress' });
    state.tasks = [{ ...autoTask, progress: 5 }];
    await client.refetchQueries({ queryKey: ['dashboard-tasks'] });
    expect(await screen.findByText(/Target reached/)).toBeInTheDocument();
    expect(box()).toHaveAttribute('aria-checked', 'false');
    expect(api.patch).not.toHaveBeenCalled();

    const save = (_url, { completed }) => {
      state.tasks = [{ ...autoTask, progress: 5, status: completed ? 'COMPLETED' : 'PENDING', completedAt: completed ? new Date().toISOString() : null }];
      return Promise.resolve({ task: state.tasks[0] });
    };
    api.patch.mockImplementation(save);
    await user.click(box());
    await waitFor(() => expect(box()).toBeEnabled());
    expect(box()).toHaveAttribute('aria-checked', 'true');
    await user.click(box());
    expect(api.patch).toHaveBeenLastCalledWith('/tasks/t1', { completed: false });
    await waitFor(() => expect(box()).toHaveAttribute('aria-checked', 'false'));
  });

  it('puts the checkbox back when saving fails', async () => {
    const { user } = setup();
    api.patch.mockRejectedValue(new Error('offline'));
    await user.click(await screen.findByRole('checkbox', { name: /Rewrite notes/ }));
    await waitFor(() => expect(screen.getByText('offline')).toBeInTheDocument());
    expect(screen.getByRole('checkbox', { name: 'Mark “Rewrite notes” as done' })).toHaveAttribute('aria-checked', 'false');
  });

  it('announces a task that was ticked off in another tab', async () => {
    const { client } = setup();
    await screen.findByRole('progressbar', { name: 'Complete 5 quizzes progress' });
    state.tasks = [{ ...autoTask, status: 'COMPLETED', progress: 5, completedAt: new Date().toISOString() }, manualTask];
    await client.refetchQueries({ queryKey: ['dashboard-tasks'] });
    await waitFor(() => expect(screen.getByText('Task completed: Complete 5 quizzes')).toBeInTheDocument());
    // It stays visible in the Active list, shown as completed
    expect(screen.getByRole('progressbar', { name: 'Complete 5 quizzes progress' })).toHaveAttribute('aria-valuenow', '5');
  });

  it('creates simple tasks only', async () => {
    const { user } = setup();
    api.post.mockResolvedValue({ task: manualTask });
    await user.click(await screen.findByRole('button', { name: /New task/ }));
    const dialog = screen.getByRole('dialog', { name: 'New task' });
    expect(within(dialog).queryByText(/Track a target|What kind of task/)).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Target')).not.toBeInTheDocument();
    const create = within(dialog).getByRole('button', { name: 'Create task' });
    expect(create).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Title'), 'Read chapter 3');
    await user.click(create);
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(api.post.mock.calls[0][0]).toBe('/tasks');
    expect(api.post.mock.calls[0][1]).toMatchObject({ mode: 'MANUAL', title: 'Read chapter 3' });
    expect(api.post.mock.calls[0][1]).not.toHaveProperty('target');
  });

  it('still edits a task that was made with a target', async () => {
    const { user } = setup({ tasks: [autoTask] });
    api.patch.mockResolvedValue({ task: autoTask });
    await user.click(await screen.findByRole('button', { name: /^Complete 5 quizzes/ }));
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    const dialog = screen.getByRole('dialog', { name: 'Edit task' });
    const target = within(dialog).getByLabelText('Target');
    await user.clear(target);
    await user.type(target, '6');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/tasks/t1', expect.objectContaining({ target: 6, title: 'Complete 5 quizzes' })));
    // A new task straight afterwards is a simple one again
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /New task/ }));
    expect(screen.queryByLabelText('Target')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toHaveValue('');
  });

  it('shows recommendations and empty states', async () => {
    setup({ tasks: [], journey: { ...journey, events: [], recommendations: [] } });
    expect(await screen.findByText('Your learning journey starts here')).toBeInTheDocument();
    expect(screen.getByText('Plan your next study steps')).toBeInTheDocument();
    expect(screen.getByText(/all caught up/)).toBeInTheDocument();
  });

  it('offers a retry when stats fail to load', async () => {
    setup({ overviewError: true });
    expect(await screen.findByText('Couldn’t load your stats')).toBeInTheDocument();
  });
});
//
