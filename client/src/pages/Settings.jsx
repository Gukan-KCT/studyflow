import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { KeyRound, PlugZap, CheckCircle2, XCircle, ShieldCheck, Cpu } from 'lucide-react';
import { api, ApiError } from '../api.js';
import { useAuth } from '../auth.jsx';
import PageShell from '../components/PageShell.jsx';
import {
  Card, CardHeader, Button, Field, Input, Select, Spinner, ErrorState, Badge,
} from '../components/ui.jsx';

const PROVIDERS = [
  { value: 'openai', label: 'OpenAI', hint: 'e.g. gpt-4o-mini — key from platform.openai.com' },
  { value: 'anthropic', label: 'Anthropic', hint: 'e.g. claude-sonnet-4-5 — key from console.anthropic.com' },
  { value: 'openai-compatible', label: 'OpenAI-compatible (custom)', hint: 'Any server exposing /chat/completions — set the base URL' },
  { value: 'gemini', label: 'Google Gemini', hint: 'e.g. gemini-3.8-flash — key from aistudio.google.com' },
  { value: 'groq', label: 'Groq', hint: 'e.g. llama-3.3-70b-versatile — key from console.groq.com/keys' },
];

const DEFAULT_MODEL_BY_PROVIDER = { gemini: 'gemini-3.8-flash', groq: 'llama-3.3-70b-versatile' };

// Titles for the failure kinds reported by the backend connection test
const FAILURE_KIND_TITLE = {
  timeout: 'Timed out.',
  network: 'Network problem.',
  auth: 'Invalid API key.',
  rate_limit: 'Rate / quota limit.',
  provider: 'Provider error.',
};
// Placeholder/default models safe to swap out when switching providers; a
// custom model ID typed by the user is never clobbered.
const SWAPPABLE_PLACEHOLDER_MODELS = new Set([
  'gpt-4o-mini',
  'mock-model',
  'gemini-3.8-flash',
  'llama-3.3-70b-versatile',
]);

// Current Groq production chat models (console.groq.com/docs/models) offered
// as suggestions; any supported model ID can still be typed.
const GROQ_MODEL_SUGGESTIONS = [
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'llama-3.1-8b-instant',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'moonshotai/kimi-k2-instruct',
  'qwen/qwen3-32b',
];

const BASE_URL_HINTS = {
  'openai-compatible': 'Leave empty for api.openai.com/v1. Point at OpenRouter, Azure, Ollama, LM Studio…',
  gemini: 'Leave empty for the official Google API. Only set this to route Gemini through your own proxy.',
  groq: 'Leave empty for Groq’s official endpoint (api.groq.com/openai/v1). Only set this for a proxy.',
};

export default function Settings() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [form, setForm] = useState(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [saveMsg, setSaveMsg] = useState(null); // {ok, text}
  const [testResult, setTestResult] = useState(null);

  const settingsQuery = useQuery({ queryKey: ['settings-ai'], queryFn: () => api.get('/settings/ai') });

  useEffect(() => {
    if (settingsQuery.data?.settings && form === null) {
      const s = settingsQuery.data.settings;
      setForm({
        aiProvider: s.aiProvider ?? 'openai',
        aiModel: s.aiModel ?? '',
        aiBaseUrl: s.aiBaseUrl ?? '',
      });
    }
  }, [settingsQuery.data, form]);

  const save = useMutation({
    mutationFn: (body) => api.put('/settings/ai', body),
    onSuccess: (data) => {
      queryClient.setQueryData(['settings-ai'], data);
      setApiKeyInput('');
      setSaveMsg({ ok: true, text: 'Settings saved' });
    },
    onError: (err) => setSaveMsg({ ok: false, text: err instanceof ApiError ? err.message : 'Save failed' }),
  });

  const test = useMutation({
    mutationFn: () => api.post('/settings/ai/test', {}, { timeoutMs: 45_000 }),
    onSuccess: (data) => setTestResult(data),
    onError: (err) => setTestResult({ ok: false, error: err instanceof ApiError ? err.message : 'Test request failed' }),
  });

  const s = settingsQuery.data?.settings;

  const submit = (e) => {
    e.preventDefault();
    setSaveMsg(null);
    const body = { ...form };
    if (apiKeyInput.trim()) body.aiApiKey = apiKeyInput.trim();
    save.mutate(body);
  };

  const runTest = async () => {
    setTestResult(null);
    // Ensure the draft is saved first — the test always runs on stored config
    try {
      await save.mutateAsync({
        ...form,
        ...(apiKeyInput.trim() ? { aiApiKey: apiKeyInput.trim() } : {}),
      });
      setApiKeyInput('');
      test.mutate();
    } catch {
      /* save error already surfaced by saveMsg */
    }
  };

  if (settingsQuery.status === 'pending') return <Spinner label="Loading settings…" />;
  if (settingsQuery.status === 'error') {
    return <ErrorState error={settingsQuery.error} onRetry={settingsQuery.refetch} />;
  }

  const providerHint = PROVIDERS.find((p) => p.value === form?.aiProvider)?.hint;
  const showBaseUrl = form?.aiProvider !== 'openai' && form?.aiProvider !== 'anthropic';
  // Saved key state for the provider currently selected in the form (may
  // differ from the persisted active provider until Save is clicked)
  const selectedSaved =
    form && s
      ? s.providers?.[form.aiProvider] ??
        (s.aiProvider === form.aiProvider ? { hasApiKey: s.hasApiKey, apiKeyHint: s.apiKeyHint } : {})
      : {};

  return (
    <PageShell title="Settings" description="Configure your AI provider and account">
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <Card>
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                <Cpu aria-hidden className="size-4 text-indigo-500" /> AI provider
              </span>
            }
            description="Your API key is encrypted at rest and never exposed to the browser."
          />
          {form && (
            <form onSubmit={submit} className="space-y-4 p-5">
              <Field
                label="Provider"
                required
                hint={
                  form && s?.providers?.[form.aiProvider]?.hasApiKey
                    ? `Saved for this provider: key ${s.providers[form.aiProvider].apiKeyHint ?? ''}${
                        s.providers[form.aiProvider].model ? `, model ${s.providers[form.aiProvider].model}` : ''
                      } — each provider keeps its own key.`
                    : 'Each provider keeps its own saved key; switching never deletes the other.'
                }
              >
                <Select
                  value={form.aiProvider}
                  onChange={(e) => {
                    const provider = e.target.value;
                    // Restore this provider's saved model/base URL when it has
                    // one; otherwise prefill the provider's default model.
                    const saved = s?.providers?.[provider];
                    setForm((f) => ({
                      ...f,
                      aiProvider: provider,
                      aiModel:
                        saved?.model ||
                        (DEFAULT_MODEL_BY_PROVIDER[provider] &&
                        (!f.aiModel.trim() || SWAPPABLE_PLACEHOLDER_MODELS.has(f.aiModel.trim()))
                          ? DEFAULT_MODEL_BY_PROVIDER[provider]
                          : f.aiModel),
                      aiBaseUrl: saved?.baseUrl ?? '',
                    }));
                    setApiKeyInput('');
                  }}
                >
                  {PROVIDERS.map((p) => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </Select>
              </Field>

              <Field label="Model ID" required hint={providerHint}>
                <Input
                  value={form.aiModel}
                  onChange={(e) => setForm((f) => ({ ...f, aiModel: e.target.value }))}
                  placeholder={DEFAULT_MODEL_BY_PROVIDER[form?.aiProvider] ?? 'gpt-4o-mini'}
                  list={form?.aiProvider === 'groq' ? 'groq-model-suggestions' : undefined}
                />
                {form?.aiProvider === 'groq' && (
                  <datalist id="groq-model-suggestions">
                    {GROQ_MODEL_SUGGESTIONS.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                )}
              </Field>

              {showBaseUrl && (
                <Field
                  label="Base URL (optional)"
                  hint={BASE_URL_HINTS[form?.aiProvider] ?? 'Point the adapter at a custom endpoint if needed.'}
                >
                  <Input
                    value={form.aiBaseUrl}
                    onChange={(e) => setForm((f) => ({ ...f, aiBaseUrl: e.target.value }))}
                    placeholder="https://openrouter.ai/api/v1"
                  />
                </Field>
              )}

              <Field
                label={selectedSaved?.hasApiKey ? `API key (saved ${selectedSaved.apiKeyHint ?? ''})` : 'API key'}
                hint={
                  selectedSaved?.hasApiKey
                    ? 'Leave empty to keep this provider’s saved key. Type a new one to replace it.'
                    : 'Paste your secret key for this provider — it is encrypted before storage.'
                }
              >
                <Input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder={selectedSaved?.hasApiKey ? '•••••••• (unchanged)' : 'gsk_…'}
                  autoComplete="off"
                />
              </Field>

              {(saveMsg || testResult) && (
                <div
                  role="status"
                  className={`rounded-lg px-3 py-2 text-sm font-medium ${
                    saveMsg && !saveMsg.ok ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'
                  }`}
                >
                  {saveMsg && (saveMsg.ok ? '✓ ' : '✗ ') + saveMsg.text}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button type="submit" loading={save.isPending} disabled={!form.aiModel.trim()}>
                  <KeyRound aria-hidden className="size-4" /> Save settings
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  loading={test.isPending || (save.isPending && testResult === null && false)}
                  disabled={!form.aiModel.trim()}
                  onClick={runTest}
                >
                  <PlugZap aria-hidden className="size-4" /> Test connection
                </Button>
              </div>

              {testResult && (
                <div
                  className={`flex items-start gap-2.5 rounded-lg border px-4 py-3 text-sm ${
                    testResult.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                  role="status"
                >
                  {testResult.ok ? (
                    <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0" />
                  ) : (
                    <XCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
                  )}
                  <div>
                    {testResult.ok ? (
                      <>
                        <span className="font-semibold">Connection successful.</span>{' '}
                        {testResult.provider} responded in {testResult.latencyMs}ms (model: {testResult.model}).
                      </>
                    ) : (
                      <>
                        <span className="font-semibold">
                          {FAILURE_KIND_TITLE[testResult.kind] ?? 'Connection failed.'}
                        </span>{' '}
                        {testResult.error}
                        {testResult.kind === 'timeout' && testResult.elapsedMs != null && (
                          <span className="block text-xs opacity-70">
                            Gave up after {(testResult.elapsedMs / 1000).toFixed(0)}s — the endpoint never responded.
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </form>
          )}
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Account" />
            <div className="space-y-2 p-5 text-sm">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Name</span>
                <span className="font-medium text-slate-800">{user?.name ?? '—'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Email</span>
                <span className="font-medium text-slate-800">{user?.email}</span>
              </div>
              <div className="flex items-center gap-1.5 pt-2 text-xs text-slate-400">
                <ShieldCheck aria-hidden className="size-3.5" />
                Password changes arrive in a later phase.
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader title="How your key is stored" />
            <div className="space-y-2 p-5 text-sm text-slate-600">
              <p>
                Keys are encrypted with AES-256-GCM using a master key that lives only in your server's
                environment (<code className="rounded bg-slate-100 px-1 py-0.5 text-xs">APP_ENCRYPTION_KEY</code>).
              </p>
              <p>The browser only ever sees a masked hint like <Badge>…3456</Badge> — never the key itself.</p>
              <p>AI requests run server-side; the key is never sent to your browser or used client-side.</p>
            </div>
          </Card>
        </div>
      </div>
    </PageShell>
  );
}
