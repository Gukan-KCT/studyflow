import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { issueSessionToken, COOKIE_NAME } from '../src/middleware/auth.js';

process.env.NODE_ENV = 'test';

const USER_1 = 'user-uuid-1111';
const profileId = 'pppppppp-pppp-pppp-pppp-pppppppppppp';

const baseProfile = {
  id: profileId,
  userId: USER_1,
  name: 'Local Ternary Bonsai 9B',
  provider: 'openai-compatible',
  model: 'prism-ml/Ternary-Bonsai-2-9B-gguf:Q2_0',
  baseUrl: 'http://127.0.0.1:8888/v1',
  apiKeyEncrypted: null, // local endpoint — no key required
  connectionType: 'local',
  isReasoning: true,
  status: 'NOT_TESTED',
};

let profilesTable = [];
let settingsTable = [];

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: { findUnique: vi.fn(async ({ where }) => (where.id === USER_1 ? { id: USER_1 } : null)) },
    aiModelProfile: {
      count: vi.fn(async () => profilesTable.length),
      findUnique: vi.fn(async ({ where }) => profilesTable.find((p) => p.id === where.id) ?? null),
      findFirst: vi.fn(async ({ where }) => profilesTable.find((p) => p.id === where.id) ?? null),
      create: vi.fn(async ({ data }) => { const r = { id: profileId, status: 'NOT_TESTED', ...data }; profilesTable.push(r); return r; }),
      update: vi.fn(async ({ where, data }) => {
        const i = profilesTable.findIndex((p) => p.id === where.id);
        profilesTable[i] = { ...profilesTable[i], ...data };
        return profilesTable[i];
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let n = 0;
        for (const p of profilesTable) {
          if (where.userId && p.userId !== where.userId) continue;
          Object.assign(p, data);
          n++;
        }
        return { count: n };
      }),
      findMany: vi.fn(async ({ where }) => profilesTable.filter((p) => !where || p.userId === where.userId)),
    },
    settings: {
      findUnique: vi.fn(async () => settingsTable[0] ?? null),
      upsert: vi.fn(async ({ create }) => { settingsTable = [create]; return create; }),
      update: vi.fn(async ({ data }) => { settingsTable[0] = { ...settingsTable[0], ...data }; return settingsTable[0]; }),
    },
    generationJob: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }) => ({ id: 'j1', ...data })),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    $transaction: vi.fn(async (ops) => Promise.all(ops)),
  },
  waitForDatabase: vi.fn(),
}));

const chatMock = vi.fn();
vi.mock('../src/services/ai/provider.js', () => ({
  AiProviderError: class AiProviderError extends Error {
    constructor(message, { status, kind, transient } = {}) {
      super(message);
      this.status = status ?? 502;
      this.kind = kind ?? 'provider';
      this.transient = Boolean(transient);
    }
  },
  chatCompletion: (options) => chatMock(options),
}));

// Stage-1 /models probe stub — per-test override via setFetch
let fetchBehavior = null;
const fetchMock = vi.fn();
vi.stubGlobal('fetch', (url, init) => fetchBehavior(url, init));

function setFetch(behavior) { fetchBehavior = behavior; fetchMock.mockImplementation(behavior); }

const { createApp } = await import('../src/app.js');
const app = createApp();
const ownerToken = issueSessionToken({ id: USER_1 });

function okModels(models) {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => ({ data: models.map((id) => ({ id })) }),
  });
}

function chatThrows(AiProviderErrorCtor, message, { status = 502, kind = 'provider' } = {}) {
  return async () => { throw new AiProviderErrorCtor(message, { status, kind }); };
}

function chatReturns(text) {
  return async () => ({ text, model: 'prism-ml/Ternary-Bonsai-2-9B-gguf:Q2_0' });
}

async function seedProfile(extra = {}) {
  const { createProfile } = await import('../src/services/ai/profiles.js');
  return createProfile(USER_1, {
    name: 'Local Ternary Bonsai 9B',
    provider: 'openai-compatible',
    model: 'prism-ml/Ternary-Bonsai-2-9B-gguf:Q2_0',
    baseUrl: 'http://127.0.0.1:8888/v1',
    connectionType: 'local',
    isReasoning: true,
    ...extra,
  });
}

async function runTest() {
  const res = await request(app)
    .post(`/api/settings/ai/profiles/${profileId}/test`)
    .set('Cookie', `${COOKIE_NAME}=${ownerToken}`)
    .send({});
  return { status: res.status, body: res.body };
}

beforeEach(() => {
  profilesTable = [];
  settingsTable = [];
  chatMock.mockReset();
  setFetch(okModels(['prism-ml/Ternary-Bonsai-2-9B-gguf:Q2_0']));
});

describe('StudyFlow — Local reasoning-model connection classification', () => {
  it('connection succeeds and generation returns visible text → GENERATION_READY', async () => {
    await seedProfile();
    chatMock.mockImplementation(chatReturns('OK'));
    const { status, body } = await runTest();
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.status).toBe('GENERATION_READY');
    expect(body.details.modelListed).toBe(true);
    expect(body.error).toBeNull();
  });

  it('reachable endpoint returning an empty reasoning response → GENERATION_TEST_FAILED, NOT disconnected', async () => {
    await seedProfile();
    chatMock.mockImplementation(chatThrows(
      (await import('../src/services/ai/provider.js')).AiProviderError,
      'OpenAI-compatible provider spent its output-token budget on reasoning without producing visible text — raise the token budget or reduce item count',
      { status: 502, kind: 'provider', transient: true }
    ));
    const { status, body } = await runTest();
    expect(status).toBe(200);
    expect(body.ok).toBe(false);
    expect(body.status).toBe('GENERATION_TEST_FAILED');
    expect(body.status).not.toBe('DISCONNECTED');
    expect(body.error).toMatch(/output-token budget on reasoning/);
    expect(body.details.stage).toBe('generation');
  });

  it('unsupported reasoning parameter → retried without it, then GENERATION_READY with reasoningEffortSupported=false', async () => {
    await seedProfile();
    const seen = [];
    chatMock.mockImplementation(async (options) => {
      seen.push({ effort: options.reasoningEffort ?? null });
      if (options.reasoningEffort != null && options.reasoningEffort !== undefined) {
        // First (and any) attempt carrying reasoning_effort is rejected by this runtime
        if (seen.filter((s) => s.effort != null).length === 1) {
          const { AiProviderError } = await import('../src/services/ai/provider.js');
          throw new AiProviderError('Unknown field: reasoning_effort', { status: 400, kind: 'config' });
        }
      }
      return { text: 'OK' };
    });
    // The 400 retry happens inside testModelConnection only for the reasoning_effort rejection
    const { status, body } = await runTest();
    expect(body.status).toBe('GENERATION_READY');
    expect(body.details.reasoningEffortSupported).toBe(false);
    void status;
  });

  it('invalid model → MODEL_UNAVAILABLE', async () => {
    await seedProfile({ model: 'does-not-exist-9b' });
    chatMock.mockImplementation(chatThrows(
      (await import('../src/services/ai/provider.js')).AiProviderError,
      'model "does-not-exist-9b" not found, try pulling it first',
      { status: 404, kind: 'model' }
    ));
    const { status, body } = await runTest();
    expect(body.status).toBe('MODEL_UNAVAILABLE');
    expect(body.error).toMatch(/not available on this endpoint/);
  });

  it('invalid credentials → AUTH_FAILED (local runtimes can also require keys)', async () => {
    await seedProfile({ apiKey: 'wrong-key', connectionType: 'cloud' });
    chatMock.mockImplementation(chatThrows(
      (await import('../src/services/ai/provider.js')).AiProviderError,
      'Invalid API key',
      { status: 401, kind: 'auth' }
    ));
    const { status, body } = await runTest();
    expect(body.status).toBe('AUTH_FAILED');
  });

  it('unreachable endpoint → DISCONNECTED with sanitized network cause', async () => {
    await seedProfile({ baseUrl: 'http://127.0.0.1:9999/v1' });
    setFetch(async () => {
      const err = new Error('fetch failed');
      err.cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9999'), { code: 'ECONNREFUSED' });
      throw err;
    });
    const { status, body } = await runTest();
    expect(body.status).toBe('DISCONNECTED');
    expect(body.error).toMatch(/Could not reach the endpoint/);
    expect(chatMock.mock.calls.length).toBe(0); // generation never attempted
  });

  it('malformed provider response → GENERATION_TEST_FAILED (not connected)', async () => {
    await seedProfile();
    chatMock.mockImplementation(async () => ({ /* no text field */ }));
    const { status, body } = await runTest();
    expect(body.status).toBe('GENERATION_TEST_FAILED');
    expect(body.error).toBeTruthy();
  });

  it('connection success followed by generation failure → CONNECTED stage recorded, final status GENERATION_TEST_FAILED', async () => {
    await seedProfile();
    // stage 1 /models OK; stage 2 chat throws reasoning exhaustion
    chatMock.mockImplementation(chatThrows(
      (await import('../src/services/ai/provider.js')).AiProviderError,
      'OpenAI-compatible provider spent its output-token budget on reasoning without producing visible text — raise the token budget or reduce item count',
      { status: 502, kind: 'provider', transient: true }
    ));
    const { status, body } = await runTest();
    expect(body.details.stage).toBe('generation');
    expect(body.status).toBe('GENERATION_TEST_FAILED');
    expect(body.error).toMatch(/output-token budget on reasoning/);
  });

  it('profile row persists the status and sanitized diagnostic error', async () => {
    await seedProfile();
    chatMock.mockImplementation(chatThrows(
      (await import('../src/services/ai/provider.js')).AiProviderError,
      'OpenAI-compatible provider spent its output-token budget on reasoning without producing visible text — raise the token budget or reduce item count',
      { status: 502, kind: 'provider', transient: true }
    ));
    await runTest();
    const row = profilesTable.find((p) => p.id === profileId);
    expect(row.status).toBe('GENERATION_TEST_FAILED');
    expect(row.lastTestError).toMatch(/output-token budget on reasoning/);
    expect(row.lastTestError).not.toMatch(/sk-|Bearer|api_key=/i);
    expect(row.lastLatencyMs).toBeGreaterThanOrEqual(0);
  });
});
//
