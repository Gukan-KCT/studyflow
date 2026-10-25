import { useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { GraduationCap } from 'lucide-react';
import { useAuth } from '../auth.jsx';
import { Button, Field, Input } from '../components/ui.jsx';

export default function AuthPage() {
  const { user, status, login, register } = useAuth();
  const location = useLocation();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');

  if (status === 'pending') return null;
  if (user) return <Navigate to={location.state?.from || '/'} replace />;

  const mutation = mode === 'login' ? login : register;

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
    <div className="flex min-h-full items-center justify-center bg-gradient-to-br from-slate-100 via-indigo-50 to-violet-100 p-4">
      <div className="w-full max-w-md">
        <div className="mb-8 flex flex-col items-center gap-3 text-center">
          <div className="grid size-14 place-items-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-lg">
            <GraduationCap aria-hidden className="size-7" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">StudyFlow</h1>
            <p className="mt-1 text-sm text-slate-500">
              Your personal AI study workspace — documents, summaries, flashcards, quizzes & tutor.
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-200/50">
          <div className="mb-5 grid grid-cols-2 rounded-lg bg-slate-100 p-1" role="tablist">
            {['login', 'register'].map((m) => (
              <button
                key={m}
                role="tab"
                aria-selected={mode === m}
                onClick={() => { setMode(m); setError(''); }}
                className={`rounded-md px-3 py-1.5 text-sm font-medium transition-all ${
                  mode === m ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                {m === 'login' ? 'Sign in' : 'Create account'}
              </button>
            ))}
          </div>

          <form onSubmit={submit} className="space-y-4">
            {mode === 'register' && (
              <Field label="Name (optional)">
                <Input
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="Alex"
                  autoComplete="name"
                />
              </Field>
            )}
            <Field label="Email" required>
              <Input
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                placeholder="you@example.com"
                autoComplete="email"
              />
            </Field>
            <Field label="Password" required hint={mode === 'register' ? 'At least 8 characters' : undefined}>
              <Input
                type="password"
                required
                minLength={mode === 'register' ? 8 : undefined}
                value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                placeholder="••••••••"
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              />
            </Field>

            {error && (
              <div role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">
                {error}
              </div>
            )}

            <Button type="submit" className="w-full" loading={mutation.isPending}>
              {mode === 'login' ? 'Sign in' : 'Create account'}
            </Button>
          </form>
        </div>

        <p className="mt-6 text-center text-xs text-slate-400">
          Your documents and API keys stay on your server. Nothing is shared.
        </p>
      </div>
    </div>
  );
}
