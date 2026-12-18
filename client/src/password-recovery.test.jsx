import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Link, Route, Routes, useLocation } from 'react-router-dom';
import { renderWithProviders, screen, waitFor } from './test/test-utils.jsx';
import userEvent from '@testing-library/user-event';
import AuthPage from './pages/AuthPage.jsx';
import Usage from './pages/Usage.jsx';
import { ForgotPasswordPage, ResetPasswordPage, passwordProblem } from './pages/PasswordRecovery.jsx';
import { api, ApiError } from './api.js';

vi.mock('./api.js', () => {
  class ApiError extends Error {
    constructor(status, message, details) { super(message); this.status = status; this.details = details; }
  }
  return { api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }, ApiError };
});
const login = { mutateAsync: vi.fn(), isPending: false };
vi.mock('./auth.jsx', () => ({
  useAuth: () => ({ user: null, status: 'success', login, register: { mutateAsync: vi.fn(), isPending: false } }),
}));

const TOKEN = 'A'.repeat(20) + '_-' + 'b'.repeat(21); // 43 characters, like a real one
const Where = () => { const l = useLocation(); return <span data-testid="where">{`${l.pathname}${l.search}${l.hash}`}</span>; };
const app = (path) => renderWithProviders(
  <>
    <Routes>
      <Route path="/login" element={<AuthPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/usage" element={<Usage />} />
    </Routes>
    <Where />
  </>,
  { initialEntries: [path] },
);

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({});
});

describe('cleaner screens', () => {
  it('the sign-in page has no Features link, tagline badge or Bring-your-own-AI banner', () => {
    const { container } = app('/login');
    const text = container.textContent;
    expect(screen.queryByRole('link', { name: /^features$/i })).toBeNull();
    expect(text).not.toMatch(/Your personal AI study workspace/i);
    expect(text).not.toMatch(/Bring your own AI/i);
    expect(text).not.toMatch(/encrypted on the server/i);
    for (const p of ['OpenRouter', 'Groq', 'Local models']) expect(text).not.toContain(p);
    // what stays: the headline, the sign-in card, how it works and the feature cards
    expect(screen.getByRole('heading', { name: /turn your notes into/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /one document in/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /from one upload to exam-ready/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^log in$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^get started$/i })).toBeInTheDocument();
  });

  it('the Usage page has no Export CSV button and still shows its header', async () => {
    app('/usage');
    expect(await screen.findByRole('heading', { name: 'Usage' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /export csv/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/export csv/i);
    expect(api.get.mock.calls.map(([u]) => u).some((u) => u.includes('export'))).toBe(false);
  });
});

describe('sign in page', () => {
  it('has no "Forgot password?" link, signing in or creating an account', async () => {
    const user = userEvent.setup();
    app('/login');
    expect(screen.queryByRole('link', { name: /forgot password/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/forgot password/i);
    await user.click(screen.getByRole('tab', { name: 'Create account' }));
    expect(screen.queryByRole('link', { name: /forgot password/i })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Sign in' }));
    expect(screen.getByLabelText(/^password/i)).toHaveAttribute('type', 'password');
  });

  it('signing in still sends the email and password', async () => {
    const user = userEvent.setup();
    app('/login');
    await user.type(screen.getByLabelText(/^email/i), 'ada@example.com');
    await user.type(screen.getByLabelText(/^password/i), 'secret-pass-1');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));
    expect(login.mutateAsync).toHaveBeenCalledWith({ email: 'ada@example.com', password: 'secret-pass-1' });
  });
});

describe('asking for a reset link', () => {
  it('checks the email format before sending anything', async () => {
    const user = userEvent.setup();
    app('/forgot-password');
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/valid email/i);
    await user.type(screen.getByLabelText(/^email/i), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/valid email/i);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('sends it, shows it is sending, then the same message whether or not the account exists', async () => {
    const user = userEvent.setup();
    let answer;
    api.post.mockImplementation(() => new Promise((r) => { answer = r; }));
    app('/forgot-password');
    await user.type(screen.getByLabelText(/^email/i), ' ada@example.com ');
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(api.post).toHaveBeenCalledWith('/auth/forgot-password', { email: 'ada@example.com' }, expect.anything());
    expect(screen.getByRole('button', { name: /sending link/i })).toBeDisabled();
    answer({ ok: true, message: 'whatever the server says' });
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('If an account exists for ada@example.com');
    expect(screen.getByRole('link', { name: /back to sign in/i })).toHaveAttribute('href', '/login');
    await user.click(screen.getByRole('button', { name: 'Use a different email' }));
    expect(screen.getByLabelText(/^email/i)).toHaveValue('ada@example.com');
  });

  it('explains when there were too many requests, or the server could not be reached', async () => {
    const user = userEvent.setup();
    api.post.mockRejectedValueOnce(new ApiError(429, 'Too many password reset requests. Please wait a few minutes and try again.'));
    api.post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    app('/forgot-password');
    await user.type(screen.getByLabelText(/^email/i), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/too many password reset requests/i);
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/could not reach studyflow/i));
  });
});

describe('the reset page the email opens', () => {
  it('without a token, says the link is needed and offers a new one', () => {
    app('/reset-password');
    expect(screen.getByRole('heading', { name: /can’t be used/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /get a new reset link/i })).toHaveAttribute('href', '/forgot-password');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('checks the link, takes the token out of the address bar, and rejects an expired or used one', async () => {
    api.post.mockRejectedValueOnce(new ApiError(400, 'expired', { reason: 'expired' }));
    const first = app(`/reset-password#token=${TOKEN}`);
    expect(await screen.findByText(/has expired/i)).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith('/auth/reset-password/check', { token: TOKEN }, expect.anything());
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/reset-password$/);
    first.unmount();

    api.post.mockRejectedValueOnce(new ApiError(400, 'used', { reason: 'used' }));
    app(`/reset-password#token=${TOKEN}`);
    expect(await screen.findByText(/already been used/i)).toBeInTheDocument();
  });

  it('asks for the new password twice, checks it, and confirms the reset with a way back to sign in', async () => {
    const user = userEvent.setup();
    api.post.mockResolvedValueOnce({ ok: true });
    app(`/reset-password#token=${TOKEN}`);
    expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument();
    const pw = screen.getByLabelText(/^new password/i);
    const again = screen.getByLabelText(/^confirm new password/i);
    expect(pw).toHaveAttribute('autocomplete', 'new-password');

    await user.type(pw, 'short');
    await user.type(again, 'short');
    await user.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/at least 8 characters/i);

    await user.clear(pw);
    await user.type(pw, 'a-new-password-1');
    await user.clear(again);
    await user.type(again, 'a-new-password-2');
    expect(screen.getByText(/doesn’t match yet/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/don’t match/i);
    expect(api.post).toHaveBeenCalledTimes(1); // only the check so far

    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(pw).toHaveAttribute('type', 'text');
    await user.clear(again);
    await user.type(again, 'a-new-password-1');
    api.post.mockResolvedValueOnce({ ok: true });
    await user.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(api.post).toHaveBeenLastCalledWith('/auth/reset-password', { token: TOKEN, password: 'a-new-password-1' }, expect.anything());
    expect(await screen.findByRole('heading', { name: 'Password reset' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to sign in/i })).toHaveAttribute('href', '/login');
  });

  it('picks up a new link opened in a tab already on the page, without a reload', async () => {
    const user = userEvent.setup();
    api.post.mockRejectedValueOnce(new ApiError(400, 'invalid', { reason: 'invalid' }));
    api.post.mockResolvedValueOnce({ ok: true });
    renderWithProviders(
      <Routes>
        <Route path="/reset-password" element={<><ResetPasswordPage /><Link to={`/reset-password#token=${'C'.repeat(43)}`}>second link</Link></>} />
      </Routes>,
      { initialEntries: [`/reset-password#token=${TOKEN}`] },
    );
    expect(await screen.findByText(/not valid/i)).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'second link' }));
    expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument();
    expect(api.post).toHaveBeenLastCalledWith('/auth/reset-password/check', { token: 'C'.repeat(43) }, expect.anything());
  });

  it('if the link was used meanwhile, says so instead of pretending it worked', async () => {
    const user = userEvent.setup();
    api.post.mockResolvedValueOnce({ ok: true });
    api.post.mockRejectedValueOnce(new ApiError(400, 'used', { reason: 'used' }));
    app(`/reset-password#token=${TOKEN}`);
    await screen.findByRole('heading', { name: 'Choose a new password' });
    await user.type(screen.getByLabelText(/^new password/i), 'a-new-password-1');
    await user.type(screen.getByLabelText(/^confirm new password/i), 'a-new-password-1');
    await user.click(screen.getByRole('button', { name: 'Reset password' }));
    expect(await screen.findByText(/already been used/i)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Password reset' })).toBeNull();
  });

  it('password rules', () => {
    expect(passwordProblem('1234567', '1234567')).toMatch(/at least 8/);
    expect(passwordProblem('x'.repeat(201), 'x'.repeat(201))).toMatch(/at most 200/);
    expect(passwordProblem('12345678', '12345679')).toMatch(/match/);
    expect(passwordProblem('12345678', '12345678')).toBe('');
  });
});
