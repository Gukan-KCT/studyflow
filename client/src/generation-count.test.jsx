import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, waitFor } from './test/test-utils.jsx';
import FlashcardsTab from './components/FlashcardsTab.jsx';
import QuizzesTab from './components/QuizzesTab.jsx';
import { FLASHCARD_COUNT, QUIZ_COUNT, parseCount } from './lib/generationLimits.js';
import { api } from './api.js';

vi.mock('./api.js', () => ({
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn(), patch: vi.fn() },
  ApiError: class ApiError extends Error {},
}));

// The tab's last generation job (none running)
let recentJob = null;
vi.mock('./lib/useJobs.js', () => ({
  useDocumentJobs: () => ({ getActiveJob: () => null, getRecentJob: (type) => (recentJob?.type === type ? recentJob : null), cancelJob: vi.fn(), isCancelling: false, refetch: vi.fn() }),
  useActiveJobs: () => ({ jobs: [], cancelJob: vi.fn(), isCancelling: false }),
}));

const doc = { id: 'doc-1', title: 'DBMS notes', status: 'READY' };

describe('Choosing how many questions or cards to generate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    recentJob = null;
    api.get.mockImplementation(async (url) => (url.includes('quizzes') ? { quizzes: [] } : { decks: [] }));
    api.post.mockResolvedValue({ job: { id: 'j1' } });
  });

  it('accepts only whole numbers within the limits', () => {
    expect(parseCount('15', QUIZ_COUNT)).toBe(15);
    expect(parseCount(' 30 ', QUIZ_COUNT)).toBe(30);
    for (const bad of ['0', '31', '2.5', '-3', 'ten', '']) expect(parseCount(bad, QUIZ_COUNT)).toBeNull();
    expect(parseCount('50', FLASHCARD_COUNT)).toBe(50);
    expect(parseCount('51', FLASHCARD_COUNT)).toBeNull();
  });

  it.each([
    ['quiz', QuizzesTab, 'Number of questions', 'Generate quiz', '/documents/doc-1/quizzes/generate', 'questionCount', 30],
    ['deck', FlashcardsTab, 'Number of cards', 'Generate deck', '/documents/doc-1/decks/generate', 'cardCount', 50],
  ])('a %s: presets of 5, 10, 15 and 20, or a custom number, sent as asked', async (_, Tab, label, action, path, field, max) => {
    const { user } = renderWithProviders(<Tab document={doc} />);
    const picker = await screen.findByLabelText(label);
    expect([...picker.options].map((o) => o.textContent)).toEqual([...[5, 10, 15, 20].map((n) => expect.stringMatching(new RegExp(`^${n} `))), 'Custom…']);

    await user.selectOptions(picker, '5');
    await user.click(screen.getByRole('button', { name: action }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith(path, { [field]: 5 }));

    await user.selectOptions(picker, '10');
    await user.click(screen.getByRole('button', { name: action }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith(path, { [field]: 10 }));

    // Custom: any number up to the stated maximum
    await user.selectOptions(picker, 'custom');
    const custom = screen.getByRole('spinbutton');
    await user.clear(custom);
    await user.type(custom, '17');
    expect(screen.getByText(`Up to ${max}`)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: action }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith(path, { [field]: 17 }));

    // Out of range: explained, and nothing is sent
    await user.clear(custom);
    await user.type(custom, String(max + 1));
    expect(custom).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(new RegExp(`^1–${max} `))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: action })).toBeDisabled();
  });

  it('says plainly when fewer were made than asked for', async () => {
    recentJob = { id: 'j9', type: 'FLASHCARDS', status: 'COMPLETED', result: { deckId: 'd1', cardCount: 7, requested: 12 } };
    renderWithProviders(<FlashcardsTab document={doc} />);
    expect(await screen.findByText(/Made 7 of the 12 cards you asked for/)).toBeInTheDocument();
  });

  it('says nothing extra when the full number was made', async () => {
    recentJob = { id: 'j9', type: 'QUIZ', status: 'COMPLETED', result: { quizId: 'q1', questionCount: 10, requested: 10 } };
    renderWithProviders(<QuizzesTab document={doc} />);
    await screen.findByLabelText('Number of questions');
    expect(screen.queryByText(/Made \d+ of the/)).not.toBeInTheDocument();
  });
});
