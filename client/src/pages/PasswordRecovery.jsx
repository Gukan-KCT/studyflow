import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, CheckCircle2, Eye, EyeOff, GraduationCap, KeyRound, Loader2, MailCheck, TriangleAlert } from 'lucide-react';
import { api } from '../api.js';
import { AUTH_CSS } from '../components/auth/authStyles.js';
import { DarkField, FormAlert, darkInput, primaryButton } from '../components/auth/AuthControls.jsx';

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Same frame as the sign-in page: dark aurora background, logo bar and one card. */
function RecoveryShell({ icon: Icon, title, subtitle, children }) {
  return (
    <div className="sf-auth relative flex min-h-full flex-col overflow-x-hidden bg-[#0a0b10] text-white">
      <style>{AUTH_CSS}</style>
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -left-40 -top-40 size-[560px] rounded-full bg-indigo-600/25 blur-[120px]" style={{ animation: 'sf-aurora 18s ease-in-out infinite' }} />
        <div className="absolute -right-32 top-24 size-[460px] rounded-full bg-[#b5d77a]/10 blur-[120px]" style={{ animation: 'sf-aurora 22s ease-in-out infinite reverse' }} />
        <div className="sf-grid-bg absolute inset-0" />
      </div>

      <header className="relative z-10 border-b border-white/5 bg-black/20 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
          <Link to="/login" className="flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b5d77a]/40">
            <span className="grid size-9 place-items-center rounded-xl bg-[#b5d77a] text-black shadow-[0_0_24px_rgba(181,215,122,.35)]">
              <GraduationCap aria-hidden className="size-5" />
            </span>
            <span className="text-lg font-bold tracking-tight">StudyFlow</span>
          </Link>
          <Link
            to="/login"
            className="flex items-center gap-1.5 rounded-lg border border-white/15 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-white/10"
          >
            <ArrowLeft aria-hidden className="size-4" /> Sign in
          </Link>
        </div>
      </header>

      <main className="relative z-10 flex flex-1 items-start justify-center px-5 py-10 sm:items-center sm:px-8 sm:py-16">
        <div className="sf-enter relative w-full max-w-md">
          <div aria-hidden className="absolute -inset-px rounded-3xl bg-gradient-to-b from-[#b5d77a]/40 via-white/10 to-indigo-500/30 opacity-70" />
          <div className="relative rounded-3xl bg-[#101219]/95 p-6 shadow-2xl shadow-black/60 backdrop-blur sm:p-7">
            <span className="mb-4 grid size-11 place-items-center rounded-2xl bg-[#b5d77a]/10 text-[#b5d77a]">
              <Icon aria-hidden className="size-5" />
            </span>
            <h1 className="mb-1 text-xl font-bold tracking-tight">{title}</h1>
            {subtitle && <p className="mb-5 text-sm leading-relaxed text-slate-400">{subtitle}</p>}
            {children}
          </div>
        </div>
      </main>
    </div>
  );
}

function BackToSignIn({ primary = false }) {
  if (primary) {
    return (
      <Link to="/login" className={primaryButton}>
        Back to sign in <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-1" />
      </Link>
    );
  }
  return (
    <p className="mt-5 text-center text-sm text-slate-400">
      Remembered it?{' '}
      <Link to="/login" className="font-medium text-[#b5d77a] hover:text-[#dcebc0] hover:underline">Back to sign in</Link>
    </p>
  );
}

/** Step 1: ask for a reset link. The answer is the same whether or not the address has an account. */
export function ForgotPasswordPage() {
  const location = useLocation();
  const [email, setEmail] = useState(location.state?.email ?? '');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(null); // { email, message }

  const submit = async (e) => {
    e.preventDefault();
    const value = email.trim();
    setError('');
    if (!EMAIL.test(value)) {
      setError('Enter a valid email address, like you@example.com.');
      return;
    }
    setPending(true);
    try {
      const res = await api.post('/auth/forgot-password', { email: value }, { timeoutMs: 20_000 });
      setSent({ email: value, message: res?.message });
    } catch (err) {
      setError(
        err?.status === 429 ? err.message
          : err?.status === 400 ? (err.details?.[0]?.message ?? err.message)
            : err?.status ? 'Something went wrong on our side. Please try again in a moment.'
              : 'Could not reach StudyFlow. Check your connection and try again.',
      );
    } finally {
      setPending(false);
    }
  };

  if (sent) {
    return (
      <RecoveryShell icon={MailCheck} title="Check your email">
        <div role="status" className="space-y-3 text-sm leading-relaxed text-slate-300">
          <p>
            If an account exists for <span className="break-all font-semibold text-white">{sent.email}</span>, we have sent it a
            link to reset the password.
          </p>
          <p className="text-slate-400">The link works once and expires soon. If it doesn’t arrive in a few minutes, check your spam folder.</p>
        </div>
        <div className="mt-6 space-y-3">
          <BackToSignIn primary />
          <button
            type="button"
            onClick={() => { setSent(null); setError(''); }}
            className="h-11 w-full rounded-xl border border-white/15 text-sm font-medium text-white transition-colors hover:bg-white/10"
          >
            Use a different email
          </button>
        </div>
      </RecoveryShell>
    );
  }

  return (
    <RecoveryShell
      icon={KeyRound}
      title="Forgot your password?"
      subtitle="Enter the email you use for StudyFlow and we’ll send you a link to choose a new password."
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        <DarkField label="Email" required>
          <input
            className={darkInput}
            type="email"
            inputMode="email"
            autoComplete="email"
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            aria-invalid={Boolean(error) || undefined}
          />
        </DarkField>
        {error && <FormAlert>{error}</FormAlert>}
        <button type="submit" disabled={pending} className={primaryButton}>
          {pending && <Loader2 aria-hidden className="size-4 animate-spin" />}
          {pending ? 'Sending link…' : 'Send reset link'}
          {!pending && <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-1" />}
        </button>
      </form>
      <BackToSignIn />
    </RecoveryShell>
  );
}

const LINK_PROBLEM = {
  missing: 'This page needs the link from your password reset email. Open the link from the email, or ask for a new one.',
  invalid: 'This password reset link is not valid. It may have been copied incompletely, or a newer link has replaced it.',
  expired: 'This password reset link has expired. Reset links only work for a short time.',
  used: 'This password reset link has already been used. Each link works only once.',
};

function PasswordInput({ value, onChange, show, autoFocus, invalid, ...rest }) {
  return (
    <input
      {...rest}
      className={`${darkInput} pr-11`}
      type={show ? 'text' : 'password'}
      autoComplete="new-password"
      autoFocus={autoFocus}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder="••••••••"
      maxLength={PASSWORD_MAX}
      aria-invalid={invalid || undefined}
    />
  );
}

export function passwordProblem(password, confirm) {
  if (password.length < PASSWORD_MIN) return `Your new password must be at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Your new password must be at most ${PASSWORD_MAX} characters.`;
  if (password !== confirm) return 'The two passwords don’t match.';
  return '';
}

/** Steps 3 and 4: the page the emailed link opens. */
export function ResetPasswordPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // The token comes after "#", so browsers never send it to a server. Keep it in memory only.
  const tokenIn = (hash) => new URLSearchParams(hash.replace(/^#/, '')).get('token') ?? '';
  const [token, setToken] = useState(() => tokenIn(location.hash));
  const [stage, setStage] = useState(token ? 'checking' : 'problem'); // checking | form | done | problem
  const [problem, setProblem] = useState(token ? '' : 'missing');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const checked = useRef('');

  useEffect(() => {
    if (!location.hash) return;
    // A link opened in a tab already on this page arrives without a reload
    const next = tokenIn(location.hash);
    if (next && next !== token) {
      setToken(next);
      setStage('checking');
      setProblem('');
      setError('');
    }
    // Take the token out of the address bar and history right away
    navigate({ pathname: location.pathname, search: location.search }, { replace: true });
  }, [location.hash]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!token || checked.current === token) return;
    checked.current = token;
    // An answer for a link that has since been replaced is ignored
    api.post('/auth/reset-password/check', { token }, { timeoutMs: 20_000 })
      .then(() => { if (checked.current === token) setStage('form'); })
      .catch((err) => {
        if (checked.current !== token) return;
        setProblem(err?.details?.reason ?? (err?.status ? 'invalid' : 'network'));
        setStage('problem');
      });
  }, [token]);

  const submit = async (e) => {
    e.preventDefault();
    const why = passwordProblem(password, confirm);
    setError(why);
    if (why) return;
    setPending(true);
    try {
      await api.post('/auth/reset-password', { token, password }, { timeoutMs: 20_000 });
      setPassword('');
      setConfirm('');
      // The server signed this browser out: forget whoever was signed in here
      queryClient.clear();
      queryClient.setQueryData(['me'], null);
      setStage('done');
    } catch (err) {
      const reason = err?.details?.reason;
      if (reason) {
        setProblem(reason);
        setStage('problem');
      } else if (err?.status === 400) {
        setError(err.details?.[0]?.message ?? err.message);
      } else if (err?.status === 429) {
        setError(err.message);
      } else {
        setError(err?.status ? 'Something went wrong on our side. Please try again in a moment.' : 'Could not reach StudyFlow. Check your connection and try again.');
      }
    } finally {
      setPending(false);
    }
  };

  if (stage === 'checking') {
    return (
      <RecoveryShell icon={KeyRound} title="Checking your link…">
        <p role="status" className="flex items-center gap-2 text-sm text-slate-400">
          <Loader2 aria-hidden className="size-4 animate-spin" /> One moment while we check your reset link.
        </p>
      </RecoveryShell>
    );
  }

  if (stage === 'problem') {
    const network = problem === 'network';
    return (
      <RecoveryShell icon={TriangleAlert} title={network ? 'Could not check your link' : 'This link can’t be used'}>
        <FormAlert>{network ? 'Could not reach StudyFlow. Check your connection and open the link again.' : LINK_PROBLEM[problem] ?? LINK_PROBLEM.invalid}</FormAlert>
        <div className="mt-6 space-y-3">
          <Link to="/forgot-password" className={primaryButton}>
            Get a new reset link <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-1" />
          </Link>
        </div>
        <BackToSignIn />
      </RecoveryShell>
    );
  }

  if (stage === 'done') {
    return (
      <RecoveryShell icon={CheckCircle2} title="Password reset">
        <FormAlert tone="success">Your password has been changed. Sign in with your new password.</FormAlert>
        <p className="mb-6 mt-3 text-sm text-slate-400">For your security, StudyFlow signed out any sessions that used the old password.</p>
        <BackToSignIn primary />
      </RecoveryShell>
    );
  }

  const mismatch = confirm.length > 0 && confirm !== password;
  return (
    <RecoveryShell icon={KeyRound} title="Choose a new password" subtitle="Set a new password for your StudyFlow account.">
      <form onSubmit={submit} noValidate className="space-y-4">
        <DarkField
          label="New password"
          required
          hint={`At least ${PASSWORD_MIN} characters`}
          aside={(
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              aria-pressed={show}
              className="flex items-center gap-1 rounded text-xs font-medium text-slate-400 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b5d77a]/40"
            >
              {show ? <EyeOff aria-hidden className="size-3.5" /> : <Eye aria-hidden className="size-3.5" />}
              {show ? 'Hide' : 'Show'}
            </button>
          )}
        >
          <PasswordInput value={password} onChange={setPassword} show={show} autoFocus invalid={Boolean(error) && password.length < PASSWORD_MIN} />
        </DarkField>
        <DarkField label="Confirm new password" required hint={mismatch ? 'Doesn’t match yet' : undefined}>
          <PasswordInput value={confirm} onChange={setConfirm} show={show} invalid={mismatch} />
        </DarkField>
        {error && <FormAlert>{error}</FormAlert>}
        <button type="submit" disabled={pending} className={primaryButton}>
          {pending && <Loader2 aria-hidden className="size-4 animate-spin" />}
          {pending ? 'Saving…' : 'Reset password'}
          {!pending && <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-1" />}
        </button>
      </form>
      <BackToSignIn />
    </RecoveryShell>
  );
}
