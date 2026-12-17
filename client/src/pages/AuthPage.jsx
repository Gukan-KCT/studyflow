import { useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { ArrowRight, GraduationCap, Loader2, ShieldCheck, Sparkles } from 'lucide-react';
import { useAuth } from '../auth.jsx';
import StudyOrbit from '../components/auth/StudyOrbit.jsx';
import FeatureShowcase from '../components/auth/FeatureShowcase.jsx';
import { AUTH_CSS } from '../components/auth/authStyles.js';

const darkInput =
  'h-11 w-full rounded-xl border border-white/10 bg-white/[0.04] px-3.5 text-sm text-white placeholder:text-slate-500 ' +
  'transition-colors focus:border-[#b5d77a]/70 focus:bg-white/[0.06] focus:outline-none focus:ring-2 focus:ring-[#b5d77a]/20';

function DarkField({ label, hint, required, children }) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-baseline gap-1 text-[13px] font-medium text-slate-300">
        {label}
        {required && <span className="text-[#b5d77a]">*</span>}
      </span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

const HIGHLIGHTS = [
  { value: 'PDF · DOCX · PPTX', label: 'documents you already have' },
  { value: 'Spaced repetition', label: 'flashcards that stick' },
  { value: 'Cited answers', label: 'grounded in your notes' },
];

const STEPS = [
  { title: 'Upload your material', text: 'Drop in lecture notes, slides or a textbook chapter. StudyFlow reads it and keeps the page numbers.' },
  { title: 'Generate study tools', text: 'Summaries, flashcards, quizzes, a study guide and model papers — built only from what you uploaded.' },
  { title: 'Review and track', text: 'Spaced-repetition reviews, auto-graded quizzes and an AI tutor that cites its sources. Watch your progress grow.' },
];

export default function AuthPage() {
  const { user, status, login, register } = useAuth();
  const location = useLocation();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');

  if (status === 'pending') return null;
  if (user) return <Navigate to={location.state?.from || '/'} replace />;

  const mutation = mode === 'login' ? login : register;
  const switchMode = (m) => { setMode(m); setError(''); };

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await mutation.mutateAsync({
        ...(mode === 'register' ? { name: form.name.trim() || undefined } : {}),
        email: form.email,
        password: form.password,
      });
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="sf-auth relative min-h-full overflow-x-hidden bg-[#0a0b10] text-white">
      <style>{AUTH_CSS}</style>

      {/* backdrop: animated aurora + dot grid */}
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -left-40 -top-40 size-[560px] rounded-full bg-indigo-600/25 blur-[120px]" style={{ animation: 'sf-aurora 18s ease-in-out infinite' }} />
        <div className="absolute -right-32 top-24 size-[460px] rounded-full bg-[#b5d77a]/10 blur-[120px]" style={{ animation: 'sf-aurora 22s ease-in-out infinite reverse' }} />
        <div className="sf-grid-bg absolute inset-0" />
      </div>

      {/* top bar */}
      <header className="relative z-10 border-b border-white/5 bg-black/20 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
          <div className="flex items-center gap-2.5">
            <span className="grid size-9 place-items-center rounded-xl bg-[#b5d77a] text-black shadow-[0_0_24px_rgba(181,215,122,.35)]">
              <GraduationCap aria-hidden className="size-5" />
            </span>
            <h1 className="text-lg font-bold tracking-tight">StudyFlow</h1>
          </div>
          <nav className="flex items-center gap-2">
            <a href="#sf-features-title" className="hidden rounded-lg px-3 py-2 text-sm text-slate-300 transition-colors hover:text-white sm:block">
              Features
            </a>
            <button
              type="button"
              onClick={() => switchMode('login')}
              className="rounded-lg border border-white/15 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-white/10"
            >
              Log in
            </button>
            <button
              type="button"
              onClick={() => switchMode('register')}
              className="rounded-lg bg-[#b5d77a] px-3.5 py-2 text-sm font-semibold text-black transition-transform hover:scale-[1.03]"
            >
              Get started
            </button>
          </nav>
        </div>
      </header>

      {/* hero */}
      <main className="relative z-10">
        <div className="mx-auto grid max-w-6xl items-center gap-10 px-5 pb-10 pt-10 sm:px-8 lg:grid-cols-[1.05fr_1fr] lg:pt-16">
          <div className="order-2 lg:order-1">
            <span className="sf-enter mb-5 inline-flex items-center gap-2 rounded-full border border-[#b5d77a]/30 bg-[#b5d77a]/10 px-3 py-1 text-xs font-medium text-[#dcebc0]">
              <Sparkles aria-hidden className="size-3.5" />
              Your personal AI study workspace
            </span>
            <h2 className="sf-enter text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl lg:text-6xl" style={{ animationDelay: '80ms' }}>
              Turn your notes into <span className="sf-gradient-text">a study plan that works</span>
            </h2>
            <p className="sf-enter mt-5 max-w-xl text-base leading-relaxed text-slate-400 sm:text-lg" style={{ animationDelay: '160ms' }}>
              Upload your lecture notes, slides and textbooks. StudyFlow builds summaries, flashcards,
              quizzes, study guides and an AI tutor — all grounded in your own material.
            </p>
            <dl className="sf-enter mt-8 grid max-w-xl grid-cols-3 gap-4" style={{ animationDelay: '240ms' }}>
              {HIGHLIGHTS.map((h) => (
                <div key={h.value}>
                  <dt className="text-sm font-bold text-white sm:text-base">{h.value}</dt>
                  <dd className="mt-0.5 text-xs text-slate-500">{h.label}</dd>
                </div>
              ))}
            </dl>
          </div>

          {/* auth card */}
          <div className="order-1 lg:order-2 lg:self-start lg:pt-4">
            <div className="sf-enter relative mx-auto w-full max-w-md" style={{ animationDelay: '120ms' }}>
              <div aria-hidden className="absolute -inset-px rounded-3xl bg-gradient-to-b from-[#b5d77a]/40 via-white/10 to-indigo-500/30 opacity-70" />
              <div className="relative rounded-3xl bg-[#101219]/95 p-6 shadow-2xl shadow-black/60 backdrop-blur sm:p-7">
                <div className="mb-1 text-xl font-bold tracking-tight">
                  {mode === 'login' ? 'Welcome back' : 'Start studying smarter'}
                </div>
                <p className="mb-5 text-sm text-slate-400">
                  {mode === 'login' ? 'Pick up right where you left off.' : 'Create your free account in seconds.'}
                </p>

                <div className="relative mb-5 grid grid-cols-2 rounded-xl bg-white/[0.05] p-1" role="tablist">
                  <span
                    aria-hidden
                    className="absolute bottom-1 left-1 top-1 w-[calc(50%-4px)] rounded-lg bg-[#b5d77a] shadow-[0_0_18px_rgba(181,215,122,.35)] transition-transform duration-300 ease-out"
                    style={{ transform: mode === 'register' ? 'translateX(100%)' : 'translateX(0)' }}
                  />
                  {['login', 'register'].map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="tab"
                      aria-selected={mode === m}
                      onClick={() => switchMode(m)}
                      className={`relative z-10 rounded-lg px-3 py-2 text-sm font-semibold transition-colors duration-300 ${
                        mode === m ? 'text-black' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {m === 'login' ? 'Sign in' : 'Create account'}
                    </button>
                  ))}
                </div>

                <form onSubmit={submit} className="space-y-4">
                  {mode === 'register' && (
                    <div className="sf-enter">
                      <DarkField label="Name (optional)">
                        <input
                          className={darkInput}
                          value={form.name}
                          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                          placeholder="Alex"
                          autoComplete="name"
                        />
                      </DarkField>
                    </div>
                  )}
                  <DarkField label="Email" required>
                    <input
                      className={darkInput}
                      type="email"
                      required
                      value={form.email}
                      onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                      placeholder="you@example.com"
                      autoComplete="email"
                    />
                  </DarkField>
                  <DarkField label="Password" required hint={mode === 'register' ? 'At least 8 characters' : undefined}>
                    <input
                      className={darkInput}
                      type="password"
                      required
                      minLength={mode === 'register' ? 8 : undefined}
                      value={form.password}
                      onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                      placeholder="••••••••"
                      autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                    />
                  </DarkField>

                  {error && (
                    <div role="alert" className="sf-enter rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm font-medium text-rose-300">
                      {error}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={mutation.isPending}
                    className="group flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#b5d77a] text-sm font-semibold text-black transition-all hover:shadow-[0_0_28px_rgba(181,215,122,.45)] disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    {mutation.isPending && <Loader2 aria-hidden className="size-4 animate-spin" />}
                    {mode === 'login' ? 'Sign in' : 'Create account'}
                    {!mutation.isPending && (
                      <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-1" />
                    )}
                  </button>
                </form>

                <p className="mt-5 flex items-center justify-center gap-1.5 text-center text-xs text-slate-500">
                  <ShieldCheck aria-hidden className="size-3.5 text-[#b5d77a]/80" />
                  Your documents and API keys stay on your server. Nothing is shared.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* how it works: animated orbit + three steps */}
        <section aria-labelledby="sf-how-title" className="mx-auto grid max-w-6xl items-center gap-6 px-5 py-8 sm:px-8 lg:grid-cols-2">
          <div className="hidden md:block">
            <StudyOrbit />
          </div>
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-[0.2em] text-[#b5d77a]">How it works</p>
            <h2 id="sf-how-title" className="text-2xl font-bold tracking-tight sm:text-3xl">
              One document in. A whole study kit out.
            </h2>
            <ol className="mt-6 space-y-4">
              {STEPS.map((s, i) => (
                <li key={s.title} className="flex gap-4 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#b5d77a] text-sm font-bold text-black">
                    {i + 1}
                  </span>
                  <div>
                    <h3 className="text-sm font-semibold text-white">{s.title}</h3>
                    <p className="mt-1 text-[13px] leading-relaxed text-slate-400">{s.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <FeatureShowcase />
      </main>

      <footer className="relative z-10 border-t border-white/5 py-6 text-center text-xs text-slate-600">
        StudyFlow — learn from your own material.
      </footer>
    </div>
  );
}
//
