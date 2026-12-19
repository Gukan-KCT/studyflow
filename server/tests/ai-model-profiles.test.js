import { describe, it, expect, vi, beforeEach } from 'vitest';
import { encryptSecret, decryptSecret, secretHint } from '../src/services/crypto.js';

process.env.NODE_ENV = 'test';
process.env.APP_ENCRYPTION_KEY = process.env.APP_ENCRYPTION_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

// In-memory tables for deterministic, isolated testing
let profilesTable = [];
let settingsTable = [];
let jobsTable = [];

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    aiModelProfile: {
      create: vi.fn(async ({ data }) => {
        const row = {
          id: `profile-${profilesTable.length + 1}`,
          version: 1,
          status: 'NOT_TESTED',
          isActive: false,
          isReasoning: false,
          connectionType: 'cloud',
          lastTestedAt: null,
          lastTestError: null,
          lastLatencyMs: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        profilesTable.push(row);
        return row;
      }),
      findUnique: vi.fn(async ({ where }) => {
        return profilesTable.find((p) => p.id === where.id) || null;
      }),
      findFirst: vi.fn(async ({ where }) => {
        return profilesTable.find((p) => {
          if (where.id && p.id !== where.id) return false;
          if (where.userId && p.userId !== where.userId) return false;
          if (where.isActive !== undefined && p.isActive !== where.isActive) return false;
          if (where.provider && p.provider !== where.provider) return false;
          if (where.apiKeyEncrypted?.not === null && !p.apiKeyEncrypted) return false;
          return true;
        }) || null;
      }),
      findMany: vi.fn(async ({ where, orderBy } = {}) => {
        let res = profilesTable.filter((p) => {
          if (where?.userId && p.userId !== where.userId) return false;
          if (where?.isActive !== undefined && p.isActive !== where.isActive) return false;
          return true;
        });
        return res;
      }),
      count: vi.fn(async ({ where } = {}) => {
        if (!where?.userId) return profilesTable.length;
        return profilesTable.filter((p) => p.userId === where.userId).length;
      }),
      update: vi.fn(async ({ where, data }) => {
        const idx = profilesTable.findIndex((p) => p.id === where.id);
        if (idx === -1) throw new Error('Profile not found');
        const updated = {
          ...profilesTable[idx],
          ...data,
          version: data.version?.increment ? profilesTable[idx].version + 1 : (data.version ?? profilesTable[idx].version),
          updatedAt: new Date(),
        };
        profilesTable[idx] = updated;
        return updated;
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        profilesTable.forEach((p, idx) => {
          if (where.userId && p.userId !== where.userId) return;
          if (where.isActive !== undefined && p.isActive !== where.isActive) return;
          profilesTable[idx] = { ...p, ...data, updatedAt: new Date() };
          count++;
        });
        return { count };
      }),
      delete: vi.fn(async ({ where }) => {
        const idx = profilesTable.findIndex((p) => p.id === where.id);
        if (idx === -1) throw new Error('Profile not found');
        const [deleted] = profilesTable.splice(idx, 1);
        return deleted;
      }),
    },
    settings: {
      findUnique: vi.fn(async ({ where }) => {
        return settingsTable.find((s) => s.userId === where.userId) || null;
      }),
      upsert: vi.fn(async ({ where, create, update }) => {
        const idx = settingsTable.findIndex((s) => s.userId === where.userId);
        if (idx >= 0) {
          settingsTable[idx] = { ...settingsTable[idx], ...update, updatedAt: new Date() };
          return settingsTable[idx];
        }
        const created = { id: `set-${settingsTable.length + 1}`, ...create, createdAt: new Date(), updatedAt: new Date() };
        settingsTable.push(created);
        return created;
      }),
      update: vi.fn(async ({ where, data }) => {
        const idx = settingsTable.findIndex((s) => s.userId === where.userId);
        if (idx === -1) throw new Error('Settings not found');
        settingsTable[idx] = { ...settingsTable[idx], ...data, updatedAt: new Date() };
        return settingsTable[idx];
      }),
    },
    generationJob: {
      findUnique: vi.fn(async ({ where }) => {
        return jobsTable.find((j) => j.id === where.id) || null;
      }),
      findFirst: vi.fn(async ({ where }) => {
        return jobsTable.find((j) => {
          if (where.userId && j.userId !== where.userId) return false;
          if (where.documentId !== undefined && j.documentId !== where.documentId) return false;
          if (where.type && j.type !== where.type) return false;
          if (where.status?.in && !where.status.in.includes(j.status)) return false;
          return true;
        }) || null;
      }),
      create: vi.fn(async ({ data }) => {
        const job = {
          id: `job-${jobsTable.length + 1}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          status: 'QUEUED',
          ...data,
        };
        jobsTable.push(job);
        return job;
      }),
    },
    $transaction: vi.fn(async (ops) => Promise.all(ops)),
  },
}));

// Stub the /models connectivity probe used by the two-stage connection test.
// Permissive by default: reachable endpoint, model listed, auth accepted.
vi.stubGlobal('fetch', vi.fn(async (url) => {
  const u = String(url);
  if (u.includes('/models')) {
    if (u.includes('unreachable-host')) {
      const err = new Error('fetch failed');
      err.cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      throw err;
    }
    if (u.includes('bad-auth-host')) {
      return { ok: false, status: 401, json: async () => ({}) };
    }
    const listedModel = u.includes('missing-model') ? [] : [{ id: 'gemini-3.8-flash' }];
    return { ok: true, status: 200, json: async () => ({ data: listedModel.map((id) => ({ id })) }) };
  }
  return { ok: true, status: 200, json: async () => ({}) };
}));

// Mock chatCompletion for lightweight connection testing
vi.mock('../src/services/ai/provider.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    chatCompletion: vi.fn(async (options) => {
      if (options?.model === 'failing-model' || options?.model === 'unreachable-model') {
        throw new actual.AiProviderError('Model unavailable or not found', { status: 404, kind: 'model' });
      }
      if (options?.apiKey === 'invalid-key') {
        throw new actual.AiProviderError('Invalid credentials', { status: 401, kind: 'auth' });
      }
      if (options?.baseUrl?.includes('unreachable-host')) {
        throw new actual.AiProviderError('Connection timed out', { status: 504, kind: 'timeout' });
      }
      return { text: 'OK', model: options?.model || 'mock-model' };
    }),
  };
});

// Import services under test
const {
  createProfile,
  updateProfile,
  deleteProfile,
  activateProfile,
  testProfile,
  listProfiles,
  publicProfile,
  migrateLegacySettingsToProfiles,
} = await import('../src/services/ai/profiles.js');

const { resolveAiConfig } = await import('../src/services/ai/config.js');
const { enqueueJob } = await import('../src/services/jobQueue.js');

describe('AI Model Profiles & Global Active Selection Suite', () => {
  const USER_1 = 'user-uuid-1111';
  const USER_2 = 'user-uuid-2222';

  beforeEach(() => {
    profilesTable = [];
    settingsTable = [];
    jobsTable = [];
    vi.clearAllMocks();
  });

  describe('1. Profile Creation, Security, and Multiple Models Per Provider', () => {
    it('saves a model profile with encrypted credentials and masks keys in public output', async () => {
      const profile = await createProfile(USER_1, {
        name: 'My Fast Groq Model',
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'gsk_super_secret_key_12345',
        connectionType: 'cloud',
      });

      expect(profile).toBeDefined();
      expect(profile.name).toBe('My Fast Groq Model');
      expect(profile.provider).toBe('groq');
      expect(profile.model).toBe('llama-3.3-70b-versatile');
      expect(profile.hasApiKey).toBe(true);
      expect(profile.apiKeyHint).toBe('…2345');
      expect(profile.isActive).toBe(true); // First profile becomes active automatically

      // Security check: Plaintext key or ciphertext must NEVER appear in public response
      expect(JSON.stringify(profile)).not.toContain('gsk_super_secret_key_12345');
      expect(profile.apiKeyEncrypted).toBeUndefined();

      // Verify stored row in database has valid AES-256-GCM ciphertext
      const stored = profilesTable.find((p) => p.id === profile.id);
      expect(stored.apiKeyEncrypted).toBeDefined();
      expect(stored.apiKeyEncrypted).toMatch(/^v1:/);
      expect(decryptSecret(stored.apiKeyEncrypted)).toBe('gsk_super_secret_key_12345');
    });

    it('allows saving multiple profiles under the same provider with different models', async () => {
      const p1 = await createProfile(USER_1, {
        name: 'Groq Llama 70B',
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'gsk_first_key_9999',
      });

      const p2 = await createProfile(USER_1, {
        name: 'Groq Llama 8B Instant',
        provider: 'groq',
        model: 'llama-3.1-8b-instant',
        apiKey: 'gsk_second_key_8888',
      });

      expect(p1.provider).toBe('groq');
      expect(p2.provider).toBe('groq');
      expect(p1.model).toBe('llama-3.3-70b-versatile');
      expect(p2.model).toBe('llama-3.1-8b-instant');
      expect(p1.isActive).toBe(true);
      expect(p2.isActive).toBe(false);

      const list = await listProfiles(USER_1);
      expect(list.length).toBe(2);
      expect(list.map((p) => p.name)).toContain('Groq Llama 70B');
      expect(list.map((p) => p.name)).toContain('Groq Llama 8B Instant');
    });

    it('supports local endpoints without requiring an API key', async () => {
      const localProfile = await createProfile(USER_1, {
        name: 'Local Ollama Llama 3',
        provider: 'openai-compatible',
        model: 'llama3:8b',
        baseUrl: 'http://localhost:11434/v1',
        connectionType: 'local',
      });

      expect(localProfile.hasApiKey).toBe(false);
      expect(localProfile.connectionType).toBe('local');
      expect(localProfile.baseUrl).toBe('http://localhost:11434/v1');

      // Resolving AI config for a local model without an API key must succeed
      const resolved = await resolveAiConfig(USER_1, { profileId: localProfile.id });
      expect(resolved.provider).toBe('openai-compatible');
      expect(resolved.model).toBe('llama3:8b');
      expect(resolved.baseUrl).toBe('http://localhost:11434/v1');
      expect(resolved.isLocal).toBe(true);
      expect(resolved.apiKey).toBeNull();
    });
  });

  describe('2. Profile Updates, Versioning, and Key Preservation', () => {
    it('updates display name, model, and capabilities while keeping existing encrypted key', async () => {
      const created = await createProfile(USER_1, {
        name: 'Initial Name',
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'gsk_permanent_key_7777',
      });

      const updated = await updateProfile(USER_1, created.id, {
        name: 'Renamed Model',
        model: 'openai/gpt-oss-120b',
        contextLimit: 65536,
        outputLimit: 8192,
        isReasoning: true,
        reasoningEffort: 'medium',
      });

      expect(updated.name).toBe('Renamed Model');
      expect(updated.model).toBe('openai/gpt-oss-120b');
      expect(updated.contextLimit).toBe(65536);
      expect(updated.outputLimit).toBe(8192);
      expect(updated.isReasoning).toBe(true);
      expect(updated.reasoningEffort).toBe('medium');
      expect(updated.hasApiKey).toBe(true);
      expect(updated.apiKeyHint).toBe('…7777');
      expect(updated.version).toBe(2);

      // Verify the decrypted key was preserved in the database
      const row = profilesTable.find((p) => p.id === created.id);
      expect(decryptSecret(row.apiKeyEncrypted)).toBe('gsk_permanent_key_7777');
    });

    it('resets connection test status to NOT_TESTED when connection endpoints change', async () => {
      const profile = await createProfile(USER_1, {
        name: 'Gemini Model',
        provider: 'gemini',
        model: 'gemini-3.8-flash',
        apiKey: 'AIzaSy_test_key_1234',
      });

      // Manually simulate a CONNECTED status
      await updateProfile(USER_1, profile.id, { status: 'CONNECTED' });
      expect((await listProfiles(USER_1))[0].status).toBe('CONNECTED');

      // Now change model ID
      const afterChange = await updateProfile(USER_1, profile.id, { model: 'gemini-2.5-pro' });
      expect(afterChange.status).toBe('NOT_TESTED');
    });
  });

  describe('3. Connection Testing & Status Classification', () => {
    it('marks status as CONNECTED on successful probe and records latency', async () => {
      const profile = await createProfile(USER_1, {
        name: 'Gemini Probe Test',
        provider: 'gemini',
        model: 'gemini-3.8-flash',
        apiKey: 'AIzaSy_valid_key',
      });

      const testRes = await testProfile(USER_1, profile.id);
      expect(testRes.ok).toBe(true);
      expect(testRes.status).toBe('GENERATION_READY');
      expect(testRes.latencyMs).toBeGreaterThanOrEqual(0);
      expect(testRes.profile.status).toBe('GENERATION_READY');
      expect(testRes.profile.lastTestError).toBeNull();
    });

    it('classifies authentication errors as AUTH_FAILED', async () => {
      const profile = await createProfile(USER_1, {
        name: 'Bad Auth Model',
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'invalid-key',
      });

      const testRes = await testProfile(USER_1, profile.id);
      expect(testRes.ok).toBe(false);
      expect(testRes.status).toBe('AUTH_FAILED');
      expect(testRes.error).toContain('Invalid credentials');
      expect(testRes.profile.status).toBe('AUTH_FAILED');
    });

    it('classifies missing models as MODEL_UNAVAILABLE', async () => {
      const profile = await createProfile(USER_1, {
        name: 'Nonexistent Model',
        provider: 'groq',
        model: 'failing-model',
        apiKey: 'gsk_valid_key_5555',
      });

      const testRes = await testProfile(USER_1, profile.id);
      expect(testRes.ok).toBe(false);
      expect(testRes.status).toBe('MODEL_UNAVAILABLE');
      expect(testRes.profile.status).toBe('MODEL_UNAVAILABLE');
    });

    it('classifies network timeouts as DISCONNECTED', async () => {
      const profile = await createProfile(USER_1, {
        name: 'Unreachable Host Model',
        provider: 'openai-compatible',
        model: 'llama3',
        baseUrl: 'http://unreachable-host:9999/v1',
        connectionType: 'local',
      });

      const testRes = await testProfile(USER_1, profile.id);
      expect(testRes.ok).toBe(false);
      expect(testRes.status).toBe('DISCONNECTED');
      expect(testRes.profile.status).toBe('DISCONNECTED');
    });
  });

  describe('4. Active Model Selection & Failure Safety', () => {
    it('activates a valid tested model and synchronizes with Settings', async () => {
      const p1 = await createProfile(USER_1, {
        name: 'Model A',
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'gsk_key_a',
      });

      const p2 = await createProfile(USER_1, {
        name: 'Model B',
        provider: 'gemini',
        model: 'gemini-3.8-flash',
        apiKey: 'AIzaSy_key_b',
      });

      expect(p1.isActive).toBe(true);
      expect(p2.isActive).toBe(false);

      // Activate Model B
      const activateRes = await activateProfile(USER_1, p2.id);
      expect(activateRes.ok).toBe(true);
      expect(activateRes.profile.id).toBe(p2.id);
      expect(activateRes.profile.isActive).toBe(true);

      const list = await listProfiles(USER_1);
      const active = list.find((p) => p.isActive);
      expect(active.id).toBe(p2.id);
      expect(active.name).toBe('Model B');

      // Verify Settings table synchronization
      const settings = settingsTable.find((s) => s.userId === USER_1);
      expect(settings.aiProvider).toBe('gemini');
      expect(settings.aiModel).toBe('gemini-3.8-flash');
      expect(settings.activeModelProfileId).toBe(p2.id);
    });

    it('rejects activation of a model that fails connection testing and preserves active model', async () => {
      const working = await createProfile(USER_1, {
        name: 'Working Model',
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'gsk_valid_key',
      });
      await activateProfile(USER_1, working.id, { force: true });

      const failing = await createProfile(USER_1, {
        name: 'Failing Model',
        provider: 'groq',
        model: 'failing-model',
        apiKey: 'gsk_valid_key',
      });

      await expect(activateProfile(USER_1, failing.id)).rejects.toThrow(/connection test failed/);

      // Verify the previously working model remains active
      const list = await listProfiles(USER_1);
      expect(list.find((p) => p.id === working.id).isActive).toBe(true);
      expect(list.find((p) => p.id === failing.id).isActive).toBe(false);
    });
  });

  describe('5. Model Resolution Across AI Features & Precedence', () => {
    it('resolves the global active model for all feature calls by default', async () => {
      await createProfile(USER_1, {
        name: 'Global Active Model',
        provider: 'gemini',
        model: 'gemini-3.8-flash',
        apiKey: 'AIzaSy_global_active_key',
      });

      const resolved = await resolveAiConfig(USER_1);
      expect(resolved.provider).toBe('gemini');
      expect(resolved.model).toBe('gemini-3.8-flash');
      expect(resolved.apiKey).toBe('AIzaSy_global_active_key');
    });

    it('gives explicit feature overrides highest precedence', async () => {
      await createProfile(USER_1, {
        name: 'Global Active Model',
        provider: 'gemini',
        model: 'gemini-3.8-flash',
        apiKey: 'AIzaSy_key',
      });

      const explicit = {
        provider: 'groq',
        model: 'llama-3.1-8b-instant',
        apiKey: 'gsk_override_key',
      };

      const resolved = await resolveAiConfig(USER_1, { explicitCfg: explicit });
      expect(resolved).toEqual(explicit);
      expect(resolved.model).toBe('llama-3.1-8b-instant');
    });
  });

  describe('6. Background Job Isolation When Switching or Deleting Models', () => {
    it('snapshots active model at job creation and preserves execution configuration across model switches', async () => {
      const modelA = await createProfile(USER_1, {
        name: 'Model A',
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'gsk_key_a_1234',
      });

      // 1. Enqueue job under Model A
      const jobA = await enqueueJob({
        userId: USER_1,
        documentId: 'doc-999',
        type: 'SUMMARY_DETAILED',
        params: { mode: 'deep' },
      });

      expect(jobA.params.aiProfileId).toBe(modelA.id);
      expect(jobA.params.aiConfigSnapshot.model).toBe('llama-3.3-70b-versatile');
      // Client-facing enqueueJob response must NEVER expose encrypted credentials
      expect(jobA.params.aiApiKeyEncrypted).toBeUndefined();
      // Stored DB row retains encrypted ciphertext internally for execution
      const storedJobA = jobsTable.find((j) => j.id === jobA.id);
      expect(storedJobA.params.aiApiKeyEncrypted).toBeDefined();

      // 2. User now adds and activates Model B in Settings
      const modelB = await createProfile(USER_1, {
        name: 'Model B',
        provider: 'gemini',
        model: 'gemini-3.8-flash',
        apiKey: 'AIzaSy_key_b_5678',
      });
      await activateProfile(USER_1, modelB.id, { force: true });

      // 3. Newly enqueued job gets Model B
      const jobB = await enqueueJob({
        userId: USER_1,
        documentId: 'doc-888',
        type: 'QUIZ',
      });
      expect(jobB.params.aiProfileId).toBe(modelB.id);
      expect(jobB.params.aiConfigSnapshot.model).toBe('gemini-3.8-flash');

      // 4. Resolving config for jobA must STILL return Model A!
      const resolvedJobA = await resolveAiConfig(USER_1, { jobId: jobA.id });
      expect(resolvedJobA.provider).toBe('groq');
      expect(resolvedJobA.model).toBe('llama-3.3-70b-versatile');
      expect(resolvedJobA.apiKey).toBe('gsk_key_a_1234');

      // 5. Resolving config for jobB must return Model B
      const resolvedJobB = await resolveAiConfig(USER_1, { jobId: jobB.id });
      expect(resolvedJobB.provider).toBe('gemini');
      expect(resolvedJobB.model).toBe('gemini-3.8-flash');
      expect(resolvedJobB.apiKey).toBe('AIzaSy_key_b_5678');
    });

    it('running jobs continue safely even if the user deletes the active model profile', async () => {
      const modelToDelete = await createProfile(USER_1, {
        name: 'Doomed Model',
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'gsk_doomed_key_4444',
      });

      const runningJob = await enqueueJob({
        userId: USER_1,
        documentId: 'doc-100',
        type: 'SUMMARY_COMPACT',
      });

      // User deletes the profile while the job is in queue or running
      await deleteProfile(USER_1, modelToDelete.id);

      // Verify the profile is deleted from the table
      expect(profilesTable.find((p) => p.id === modelToDelete.id)).toBeUndefined();

      // Resolving config for the job still decrypts the snapshotted ciphertext and finishes cleanly!
      const resolved = await resolveAiConfig(USER_1, { jobId: runningJob.id });
      expect(resolved.model).toBe('llama-3.3-70b-versatile');
      expect(resolved.apiKey).toBe('gsk_doomed_key_4444');
    });
  });

  describe('7. Security, Ownership & User Isolation', () => {
    it('prevents users from viewing, editing, testing, or activating another user\'s profile', async () => {
      const user1Profile = await createProfile(USER_1, {
        name: 'User 1 Private Model',
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        apiKey: 'gsk_private_key',
      });

      // User 2 cannot access User 1's profile
      await expect(testProfile(USER_2, user1Profile.id)).rejects.toThrow(/not found/i);
      await expect(activateProfile(USER_2, user1Profile.id)).rejects.toThrow(/not found/i);
      await expect(updateProfile(USER_2, user1Profile.id, { name: 'Hacked' })).rejects.toThrow(/not found/i);
      await expect(deleteProfile(USER_2, user1Profile.id)).rejects.toThrow(/not found/i);

      // User 2's list must not contain User 1's profile
      const user2List = await listProfiles(USER_2);
      expect(user2List).toHaveLength(0);
    });
  });

  describe('8. Backward Compatibility & Legacy Settings Auto-Migration', () => {
    it('automatically migrates legacy Settings into an initial saved model profile without re-entering keys', async () => {
      // Simulate existing legacy user with saved Settings but no AiModelProfile rows yet
      const encryptedKey = encryptSecret('gsk_legacy_stored_key');
      settingsTable.push({
        id: 'settings-legacy-1',
        userId: USER_1,
        aiProvider: 'groq',
        aiModel: 'llama-3.3-70b-versatile',
        aiBaseUrl: null,
        aiApiKeyEncrypted: encryptedKey,
        aiApiKeyHint: secretHint('gsk_legacy_stored_key'),
        aiProviderConfigs: {
          gemini: {
            model: 'gemini-3.8-flash',
            apiKeyEncrypted: encryptSecret('AIzaSy_secondary_key'),
            apiKeyHint: '…cond',
          },
        },
      });

      // Resolving config automatically performs migration
      const resolved = await resolveAiConfig(USER_1);
      expect(resolved.provider).toBe('groq');
      expect(resolved.model).toBe('llama-3.3-70b-versatile');
      expect(resolved.apiKey).toBe('gsk_legacy_stored_key');

      // Verify profiles were created in database
      const userProfiles = await listProfiles(USER_1);
      expect(userProfiles.length).toBe(2);

      const activeMigrated = userProfiles.find((p) => p.isActive);
      expect(activeMigrated.name).toContain('Groq');
      expect(activeMigrated.model).toBe('llama-3.3-70b-versatile');
      expect(activeMigrated.hasApiKey).toBe(true);

      const secondaryMigrated = userProfiles.find((p) => !p.isActive);
      expect(secondaryMigrated.name).toContain('Google Gemini');
      expect(secondaryMigrated.model).toBe('gemini-3.8-flash');
      expect(secondaryMigrated.hasApiKey).toBe(true);
    });
  });
});
//
