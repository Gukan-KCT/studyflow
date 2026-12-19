import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders, screen } from './test/test-utils.jsx';
import AppLayout from './components/AppLayout.jsx';
import { closeChat, resetStore } from './components/sprig/store.js';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() }, ApiError: class extends Error {} }));
vi.mock('./auth.jsx', () => ({
  useAuth: () => ({
    user: { id: 'u1', name: 'Ada', email: 'ada@example.com', onboarding: { startedAt: null, skippedAt: '2026-12-01T00:00:00.000Z', completedAt: null, tabs: {} } },
    logout: { mutateAsync: vi.fn() },
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetStore();
  api.get.mockImplementation(async (url) => (url.startsWith('/tasks') ? { tasks: [] } : { jobs: [] }));
  return () => closeChat();
});

describe('the header on every tab', () => {
  for (const path of ['/', '/documents', '/study', '/progress', '/usage', '/settings', '/tree', '/todo']) {
    it(`has no promotional tagline on ${path}, and the menu still opens`, async () => {
      const { container } = renderWithProviders(
        <Routes><Route element={<AppLayout dueCount={0} />}><Route path="*" element={<p>Page</p>} /></Route></Routes>,
        { initialEntries: [path] },
      );
      expect(await screen.findByText('Page')).toBeInTheDocument();
      const text = container.textContent;
      expect(text).not.toMatch(/learn faster/i);
      expect(text).not.toMatch(/AI-generated summaries/i);
      const header = container.querySelector('header');
      expect(header).not.toBeNull(); // the top bar itself stays
      expect(header.textContent).toBe(''); // its short phone version is gone too
      expect(screen.getByRole('button', { name: 'Open menu' })).toBeInTheDocument();
    });
  }
});
