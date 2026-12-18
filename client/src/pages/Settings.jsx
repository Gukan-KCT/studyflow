import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  KeyRound,
  PlugZap,
  CheckCircle2,
  XCircle,
  AlertCircle,
  ShieldCheck,
  Cpu,
  Server,
  Cloud,
  Plus,
  Trash2,
  Edit2,
  Check,
  Loader2,
  Activity,
  Layers,
  Sparkles,
  Info,
} from 'lucide-react';
import { api, ApiError } from '../api.js';
import { useAuth } from '../auth.jsx';
import PageShell from '../components/PageShell.jsx';
import ThemePicker from '../components/ThemePicker.jsx';
import {
  Card,
  CardHeader,
  Button,
  Field,
  Input,
  Select,
  Spinner,
  ErrorState,
  Badge,
  Modal,
} from '../components/ui.jsx';

const PROVIDERS = [
  { value: 'openai', label: 'OpenAI', defaultModel: 'gpt-4o-mini', hint: 'Cloud API · key from platform.openai.com' },
  { value: 'anthropic', label: 'Anthropic', defaultModel: 'claude-sonnet-4-5', hint: 'Cloud API · key from console.anthropic.com' },
  { value: 'openai-compatible', label: 'OpenAI-compatible (custom / local)', defaultModel: 'custom-model', hint: 'Custom server exposing /chat/completions (Ollama, LM Studio, vLLM, Darkbloom…)' },
  { value: 'gemini', label: 'Google Gemini', defaultModel: 'gemini-3.8-flash', hint: 'Cloud API · key from aistudio.google.com' },
  { value: 'groq', label: 'Groq', defaultModel: 'llama-3.3-70b-versatile', hint: 'Ultra-fast inference · key from console.groq.com/keys' },
];

const GROQ_MODEL_SUGGESTIONS = [
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'llama-3.1-8b-instant',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'moonshotai/kimi-k2-instruct',
  'qwen/qwen3-32b',
];

const GEMINI_MODEL_SUGGESTIONS = [
  'gemini-3.8-flash',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
];

const OPENAI_MODEL_SUGGESTIONS = [
  'gpt-4o-mini',
  'gpt-4o',
  'o3-mini',
  'o1',
];

const STATUS_CONFIG = {
  CONNECTED: {
    label: 'Connected',
    tone: 'green',
    icon: CheckCircle2,
    badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
  },
  TESTING: {
    label: 'Testing…',
    tone: 'indigo',
    icon: Loader2,
    spin: true,
    badgeClass: 'bg-indigo-50 text-indigo-700 border border-indigo-200',
  },
  AUTH_FAILED: {
    label: 'Auth failed',
    tone: 'red',
    icon: XCircle,
    badgeClass: 'bg-rose-50 text-rose-700 border border-rose-200',
  },
  MODEL_UNAVAILABLE: {
    label: 'Model unavailable',
    tone: 'amber',
    icon: AlertCircle,
    badgeClass: 'bg-amber-50 text-amber-700 border border-amber-200',
  },
  GENERATION_READY: {
    label: 'Generation ready',
    tone: 'green',
    icon: CheckCircle2,
    badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
  },
  GENERATION_TEST_FAILED: {
    label: 'Generation test failed',
    tone: 'amber',
    icon: AlertCircle,
    badgeClass: 'bg-amber-50 text-amber-700 border border-amber-200',
  },
  DISCONNECTED: {
    label: 'Disconnected',
    tone: 'red',
    icon: XCircle,
    badgeClass: 'bg-rose-50 text-rose-700 border border-rose-200',
  },
  CONFIG_INVALID: {
    label: 'Config invalid',
    tone: 'amber',
    icon: AlertCircle,
    badgeClass: 'bg-amber-50 text-amber-700 border border-amber-200',
  },
  NOT_TESTED: {
    label: 'Not tested',
    tone: 'slate',
    icon: Activity,
    badgeClass: 'bg-slate-100 text-slate-600 border border-slate-200',
  },
};

export default function Settings() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [modalOpen, setModalOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState(null); // null = creating new
  const [deleteConfirmId, setDeleteConfirmId] = useState(null);

  // Form state
  const [name, setName] = useState('');
  const [provider, setProvider] = useState('openai');
  const [model, setModel] = useState('gpt-4o-mini');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [connectionType, setConnectionType] = useState('cloud');
  const [contextLimit, setContextLimit] = useState('');
  const [outputLimit, setOutputLimit] = useState('');
  const [isReasoning, setIsReasoning] = useState(false);
  const [reasoningEffort, setReasoningEffort] = useState('low');
  const [activateImmediately, setActivateImmediately] = useState(false);

  const [formError, setFormError] = useState(null);
  const [activeActionError, setActiveActionError] = useState(null);

  const settingsQuery = useQuery({
    queryKey: ['settings-ai'],
    queryFn: () => api.get('/settings/ai'),
  });

  const profiles = settingsQuery.data?.profiles ?? [];
  const activeProfile = profiles.find((p) => p.isActive) || settingsQuery.data?.activeProfile || null;

  // Reset form when modal opens
  const openCreateModal = () => {
    setEditingProfile(null);
    setName('');
    setProvider('openai');
    setModel('gpt-4o-mini');
    setBaseUrl('');
    setApiKey('');
    setConnectionType('cloud');
    setContextLimit('');
    setOutputLimit('');
    setIsReasoning(false);
    setReasoningEffort('low');
    setActivateImmediately(profiles.length === 0);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (p) => {
    setEditingProfile(p);
    setName(p.name);
    setProvider(p.provider);
    setModel(p.model);
    setBaseUrl(p.baseUrl || '');
    setApiKey(''); // never prefill sensitive key, blank keeps stored
    setConnectionType(p.connectionType || 'cloud');
    setContextLimit(p.contextLimit != null ? String(p.contextLimit) : '');
    setOutputLimit(p.outputLimit != null ? String(p.outputLimit) : '');
    setIsReasoning(Boolean(p.isReasoning));
    setReasoningEffort(p.reasoningEffort || 'low');
    setActivateImmediately(false);
    setFormError(null);
    setModalOpen(true);
  };

  // Mutations
  const createMutation = useMutation({
    mutationFn: (body) => api.post('/settings/ai/profiles', body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings-ai'] });
      setModalOpen(false);
    },
    onError: (err) => setFormError(err instanceof ApiError ? err.message : 'Failed to save profile'),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, body }) => api.put(`/settings/ai/profiles/${id}`, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings-ai'] });
      setModalOpen(false);
    },
    onError: (err) => setFormError(err instanceof ApiError ? err.message : 'Failed to update profile'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => api.delete(`/settings/ai/profiles/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings-ai'] });
      setDeleteConfirmId(null);
    },
    onError: (err) => setActiveActionError(err instanceof ApiError ? err.message : 'Failed to delete profile'),
  });

  const testMutation = useMutation({
    mutationFn: (id) => api.post(`/settings/ai/profiles/${id}/test`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings-ai'] });
    },
    onError: (err) => setActiveActionError(err instanceof ApiError ? err.message : 'Connection test request failed'),
  });

  const activateMutation = useMutation({
    mutationFn: (id) => api.post(`/settings/ai/profiles/${id}/activate`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings-ai'] });
      setActiveActionError(null);
    },
    onError: (err) => setActiveActionError(err instanceof ApiError ? err.message : 'Activation failed'),
  });

  const handleSaveProfile = (e) => {
    e.preventDefault();
    setFormError(null);

    const payload = {
      name: name.trim(),
      provider,
      model: model.trim(),
      baseUrl: baseUrl.trim() || undefined,
      connectionType,
      contextLimit: contextLimit ? Number(contextLimit) : null,
      outputLimit: outputLimit ? Number(outputLimit) : null,
      reasoningEffort: isReasoning ? reasoningEffort : null,
      isReasoning,
    };

    if (apiKey.trim()) {
      payload.apiKey = apiKey.trim();
    }

    if (editingProfile) {
      updateMutation.mutate({ id: editingProfile.id, body: payload });
    } else {
      payload.activateImmediately = activateImmediately;
      createMutation.mutate(payload);
    }
  };

  if (settingsQuery.status === 'pending') return <Spinner label="Loading AI settings & models…" />;
  if (settingsQuery.status === 'error') {
    return <ErrorState error={settingsQuery.error} onRetry={settingsQuery.refetch} />;
  }

  const isLocal = connectionType === 'local';
  const showBaseUrl = provider !== 'openai' && provider !== 'anthropic' || isLocal;

  return (
    <PageShell title="Settings" description="Configure your AI models, providers, and secure credentials">
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="space-y-6">

          {/* ── Active AI Model Banner ─────────────────────────────────── */}
          <Card className="border-indigo-100 bg-gradient-to-br from-indigo-50/50 via-white to-slate-50/50 shadow-xs" data-tour="settings-active">
            <CardHeader
              title={
                <span className="flex items-center gap-2">
                  <Cpu aria-hidden className="size-5 text-indigo-600" />
                  Active AI Model
                </span>
              }
              description="All summaries, quizzes, flashcards, study guides, AI tutor, and grading route through this model."
              actions={
                profiles.length > 1 && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-slate-500">Switch:</span>
                    <Select
                      className="h-8 py-1 text-xs"
                      value={activeProfile?.id ?? ''}
                      disabled={activateMutation.isPending}
                      onChange={(e) => {
                        if (e.target.value && e.target.value !== activeProfile?.id) {
                          activateMutation.mutate(e.target.value);
                        }
                      }}
                    >
                      {profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.model})
                        </option>
                      ))}
                    </Select>
                  </div>
                )
              }
            />

            <div className="p-5">
              {activeProfile ? (
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-bold text-slate-900">{activeProfile.name}</h3>
                      <Badge tone="indigo">Active</Badge>
                      {activeProfile.connectionType === 'local' ? (
                        <Badge tone="slate" className="flex items-center gap-1">
                          <Server className="size-3" /> Local Endpoint
                        </Badge>
                      ) : (
                        <Badge tone="slate" className="flex items-center gap-1">
                          <Cloud className="size-3" /> Cloud API
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                      <span>Provider: <strong className="font-medium text-slate-800">{activeProfile.provider}</strong></span>
                      <span>·</span>
                      <span>Model: <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-800">{activeProfile.model}</code></span>
                      {activeProfile.baseUrl && (
                        <>
                          <span>·</span>
                          <span className="truncate max-w-[220px]" title={activeProfile.baseUrl}>URL: {activeProfile.baseUrl}</span>
                        </>
                      )}
                      <span>·</span>
                      <span>Credential: {activeProfile.hasApiKey ? `Saved (${activeProfile.apiKeyHint})` : 'No key required'}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    {/* Status Badge */}
                    {(() => {
                      const st = STATUS_CONFIG[activeProfile.status] || STATUS_CONFIG.NOT_TESTED;
                      const Icon = st.icon;
                      return (
                        <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${st.badgeClass}`}>
                          <Icon className={`size-3.5 ${st.spin ? 'animate-spin' : ''}`} />
                          {st.label}
                        </span>
                      );
                    })()}

                    <Button
                      size="sm"
                      variant="secondary"
                      loading={testMutation.isPending && testMutation.variables === activeProfile.id}
                      onClick={() => testMutation.mutate(activeProfile.id)}
                    >
                      <PlugZap className="size-3.5" /> Test Connection
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-6 text-center">
                  <AlertCircle className="size-8 text-amber-500 mb-2" />
                  <p className="text-sm font-semibold text-slate-800">No active model configured</p>
                  <p className="text-xs text-slate-500 mt-0.5">Save a model connection below to activate AI features.</p>
                </div>
              )}

              {activeActionError && (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800" role="alert">
                  <XCircle className="size-4 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">Action failed:</span> {activeActionError}
                  </div>
                </div>
              )}

              {activeProfile?.lastTestError && !['CONNECTED', 'GENERATION_READY'].includes(activeProfile.status) && (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                  <AlertCircle className="size-4 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">Connection issue:</span> {activeProfile.lastTestError}
                  </div>
                </div>
              )}
            </div>
          </Card>

          {/* ── Saved AI Models & Connections ─────────────────────────── */}
          <Card data-tour="settings-models">
            <CardHeader
              title={
                <div className="flex items-center gap-2">
                  <Layers aria-hidden className="size-5 text-indigo-500" />
                  <span>AI Models & Connections</span>
                  <Badge tone="slate">{profiles.length}</Badge>
                </div>
              }
              description="Save multiple models from any provider or local endpoint and switch anytime without re-entering keys."
              actions={
                <Button size="sm" onClick={openCreateModal}>
                  <Plus className="size-4" /> Add Model Profile
                </Button>
              }
            />

            <div className="divide-y divide-slate-100">
              {profiles.length === 0 ? (
                <div className="p-8 text-center text-slate-500 text-sm">
                  No saved model profiles yet. Click <strong>Add Model Profile</strong> to configure your first connection.
                </div>
              ) : (
                profiles.map((p) => {
                  const isCurActive = p.id === activeProfile?.id;
                  const st = STATUS_CONFIG[p.status] || STATUS_CONFIG.NOT_TESTED;
                  const StatusIcon = st.icon;
                  const isTestingThis = testMutation.isPending && testMutation.variables === p.id;
                  const isActivatingThis = activateMutation.isPending && activateMutation.variables === p.id;

                  return (
                    <div key={p.id} className={`p-5 transition-colors ${isCurActive ? 'bg-indigo-50/20' : 'hover:bg-slate-50/50'}`}>
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="space-y-1.5 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h4 className="text-sm font-bold text-slate-900">{p.name}</h4>
                            {isCurActive && <Badge tone="indigo">Active</Badge>}
                            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${st.badgeClass}`}>
                              <StatusIcon className={`size-3 ${st.spin || isTestingThis ? 'animate-spin' : ''}`} />
                              {isTestingThis ? 'Testing…' : st.label}
                            </span>
                            {p.connectionType === 'local' ? (
                              <Badge tone="slate" className="text-[10px]">Local</Badge>
                            ) : (
                              <Badge tone="slate" className="text-[10px]">Cloud</Badge>
                            )}
                            {p.isReasoning && (
                              <Badge tone="violet" className="text-[10px] flex items-center gap-1">
                                <Sparkles className="size-2.5" /> Reasoning
                              </Badge>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                            <span>Provider: <strong className="text-slate-700">{p.provider}</strong></span>
                            <span>·</span>
                            <span>Model ID: <code className="rounded bg-slate-100 px-1 py-0.5 text-slate-800">{p.model}</code></span>
                            {p.baseUrl && (
                              <>
                                <span>·</span>
                                <span className="truncate max-w-[200px]" title={p.baseUrl}>Endpoint: {p.baseUrl}</span>
                              </>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[11px] text-slate-400">
                            <span>Key: {p.hasApiKey ? `Saved (${p.apiKeyHint})` : 'None required'}</span>
                            {p.lastTestedAt && (
                              <>
                                <span>·</span>
                                <span>
                                  Last tested: {new Date(p.lastTestedAt).toLocaleTimeString()}
                                  {p.lastLatencyMs != null && ` (${p.lastLatencyMs}ms)`}
                                </span>
                              </>
                            )}
                          </div>

                          {p.lastTestError && !['CONNECTED', 'GENERATION_READY'].includes(p.status) && (
                            <p className="mt-1 text-xs text-rose-600 bg-rose-50/60 rounded px-2 py-1 border border-rose-100">
                              {p.lastTestError}
                            </p>
                          )}
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-2 shrink-0">
                          {!isCurActive && (
                            <Button
                              size="sm"
                              variant="secondary"
                              className="text-indigo-600 hover:bg-indigo-50 hover:border-indigo-200"
                              loading={isActivatingThis}
                              disabled={isActivatingThis || isTestingThis}
                              onClick={() => activateMutation.mutate(p.id)}
                            >
                              <Check className="size-3.5" /> Activate
                            </Button>
                          )}

                          <Button
                            size="sm"
                            variant="ghost"
                            loading={isTestingThis}
                            disabled={isTestingThis || isActivatingThis}
                            onClick={() => testMutation.mutate(p.id)}
                            title="Test connection"
                          >
                            <PlugZap className="size-4 text-slate-600" />
                          </Button>

                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openEditModal(p)}
                            title="Edit model profile"
                          >
                            <Edit2 className="size-4 text-slate-600" />
                          </Button>

                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-rose-600 hover:bg-rose-50"
                            onClick={() => setDeleteConfirmId(p.id)}
                            title="Delete model profile"
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </Card>

          <ThemePicker />
        </div>

        {/* ── Sidebar: Security & Account ──────────────────────────────── */}
        <div className="space-y-6">
          <Card data-tour="settings-account">
            <CardHeader title="Account" />
            <div className="space-y-2.5 p-5 text-sm">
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
                Isolated profile store per user
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader title="Security & Background Jobs" />
            <div className="space-y-2.5 p-5 text-xs text-slate-600 leading-relaxed">
              <p>
                <strong>Zero credential exposure:</strong> API keys are encrypted at rest with AES-256-GCM. Decryption happens strictly in-memory inside the server process.
              </p>
              <p>
                <strong>Job isolation:</strong> When a generation job starts, it snapshots the active model configuration. Switching models or deleting profiles will never break or corrupt an already-running background job.
              </p>
              <p>
                <strong>Local AI models:</strong> Local endpoints (localhost, 127.0.0.1, LAN servers) do not require cloud API keys and feature concurrency protection to prevent GPU exhaustion.
              </p>
            </div>
          </Card>
        </div>
      </div>

      {/* ── Add / Edit Profile Modal ───────────────────────────────────── */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingProfile ? `Edit ${editingProfile.name}` : 'Add AI Model Profile'}
        wide
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={() => setModalOpen(false)} type="button">
              Cancel
            </Button>
            <Button
              type="submit"
              form="profile-form"
              loading={createMutation.isPending || updateMutation.isPending}
            >
              {editingProfile ? 'Save Changes' : 'Save Profile'}
            </Button>
          </div>
        }
      >
        <form id="profile-form" onSubmit={handleSaveProfile} className="space-y-4">
          {formError && (
            <div className="rounded-lg bg-rose-50 border border-rose-200 p-3 text-xs text-rose-800" role="alert">
              {formError}
            </div>
          )}

          <Field label="Display Name" required hint="A friendly title, e.g. 'Local LiquidAI 7B' or 'Darkbloom Bonsai'">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. My Fast Local Model"
              required
            />
          </Field>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Field label="Provider" required>
              <Select
                value={provider}
                onChange={(e) => {
                  const prov = e.target.value;
                  setProvider(prov);
                  const matched = PROVIDERS.find((p) => p.value === prov);
                  if (matched && (!model || model === 'gpt-4o-mini' || model === 'llama-3.3-70b-versatile')) {
                    setModel(matched.defaultModel);
                  }
                  if (prov === 'openai-compatible' && connectionType !== 'local') {
                    setBaseUrl('https://api.openai.com/v1');
                  }
                }}
              >
                {PROVIDERS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Connection Type" required>
              <Select
                value={connectionType}
                onChange={(e) => {
                  const type = e.target.value;
                  setConnectionType(type);
                  if (type === 'local' && !baseUrl) {
                    setBaseUrl('http://localhost:11434/v1');
                  }
                }}
              >
                <option value="cloud">Cloud API (API Key required)</option>
                <option value="local">Local Endpoint (Ollama, LM Studio, vLLM…)</option>
              </Select>
            </Field>
          </div>

          <Field
            label="Model Identifier"
            required
            hint="Exact model string sent in the chat payload (e.g. llama-3.3-70b-versatile, gemini-3.8-flash)"
          >
            <Input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="e.g. llama-3.3-70b-versatile"
              list="model-datalist"
              required
            />
            <datalist id="model-datalist">
              {provider === 'groq' && GROQ_MODEL_SUGGESTIONS.map((m) => <option key={m} value={m} />)}
              {provider === 'gemini' && GEMINI_MODEL_SUGGESTIONS.map((m) => <option key={m} value={m} />)}
              {provider === 'openai' && OPENAI_MODEL_SUGGESTIONS.map((m) => <option key={m} value={m} />)}
            </datalist>
          </Field>

          {showBaseUrl && (
            <Field
              label="Endpoint Base URL"
              required={isLocal || provider === 'openai-compatible'}
              hint={
                isLocal
                  ? 'Local server URL, e.g. http://localhost:11434/v1 for Ollama, http://127.0.0.1:1234/v1 for LM Studio'
                  : 'Point at custom gateway (OpenRouter, Azure, custom proxy…)'
              }
            >
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={isLocal ? 'http://localhost:11434/v1' : 'https://api.openai.com/v1'}
              />
            </Field>
          )}

          <Field
            label={editingProfile?.hasApiKey ? `API Key (Saved: ${editingProfile.apiKeyHint})` : 'API Key'}
            hint={
              isLocal
                ? 'Optional for local models — leave blank if your local model server requires no authentication.'
                : editingProfile?.hasApiKey
                ? 'Leave blank to keep your current encrypted key. Type a new key to update.'
                : 'Secret API key — encrypted at rest with AES-256-GCM and never exposed to the client.'
            }
          >
            <Input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={editingProfile?.hasApiKey ? '•••••••• (unchanged)' : isLocal ? 'Optional local token…' : 'sk_… or gsk_…'}
              autoComplete="off"
            />
          </Field>

          {/* ── Advanced Capabilities ─────────────────────────────────── */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800">Model Capabilities & Token Budgeting</span>
              <span className="text-[11px] text-slate-400">Optional configurations</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label="Context Limit (Chars/Tokens)" hint="Leave blank to use provider defaults (14k–50k)">
                <Input
                  type="number"
                  min="2000"
                  max="500000"
                  value={contextLimit}
                  onChange={(e) => setContextLimit(e.target.value)}
                  placeholder="e.g. 32768"
                />
              </Field>

              <Field label="Output Token Ceiling" hint="Max output tokens (4096 or 8192)">
                <Input
                  type="number"
                  min="512"
                  max="32768"
                  value={outputLimit}
                  onChange={(e) => setOutputLimit(e.target.value)}
                  placeholder="e.g. 8192"
                />
              </Field>
            </div>

            <div className="flex items-center gap-3 pt-1">
              <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={isReasoning}
                  onChange={(e) => setIsReasoning(e.target.checked)}
                  className="rounded text-indigo-600 focus:ring-indigo-500"
                />
                Reasoning / Thinking Model (e.g. DeepSeek-R1, Bonsai, o1/o3)
              </label>

              {isReasoning && (
                <Select
                  className="h-8 py-0.5 text-xs w-32"
                  value={reasoningEffort}
                  onChange={(e) => setReasoningEffort(e.target.value)}
                >
                  <option value="low">Effort: Low</option>
                  <option value="medium">Effort: Medium</option>
                  <option value="high">Effort: High</option>
                </Select>
              )}
            </div>
          </div>

          {!editingProfile && (
            <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-slate-700 pt-1">
              <input
                type="checkbox"
                checked={activateImmediately}
                onChange={(e) => setActivateImmediately(e.target.checked)}
                className="rounded text-indigo-600 focus:ring-indigo-500"
              />
              Activate as global model immediately upon saving
            </label>
          )}
        </form>
      </Modal>

      {/* ── Delete Confirmation Modal ─────────────────────────────────── */}
      <Modal
        open={Boolean(deleteConfirmId)}
        onClose={() => setDeleteConfirmId(null)}
        title="Remove Saved Model Profile?"
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleteConfirmId(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deleteMutation.isPending}
              onClick={() => deleteConfirmId && deleteMutation.mutate(deleteConfirmId)}
            >
              Delete Profile
            </Button>
          </div>
        }
      >
        <div className="space-y-2 text-sm text-slate-600">
          <p>Are you sure you want to remove this model profile?</p>
          <p className="text-xs text-slate-500">
            <strong>Running jobs are protected:</strong> Any in-flight background generation job referencing this profile has snapshotted its configuration and will complete safely without interruption.
          </p>
        </div>
      </Modal>
    </PageShell>
  );
}
//
