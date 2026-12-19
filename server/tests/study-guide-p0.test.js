import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';

const { user1, user2, doc1, state, prismaMock } = vi.hoisted(() => {
  const user1 = { id: '10000000-0000-0000-0000-000000000001', email: 'sg-alice@example.com' };
  const user2 = { id: '10000000-0000-0000-0000-000000000002', email: 'sg-bob@example.com' };
  const doc1 = { id: '20000000-0000-0000-0000-000000000001', userId: user1.id, title: 'OS Notes', status: 'READY' };
  const state = {
    jobs: [],
    guides: [],
    sections: [],
    questions: [],
    md: { documentId: doc1.id, status: 'READY', contentHash: 'hash-1', converterVersion: 'md-v4' },
    chunks: [
      { idx: 0, heading: 'Paging', content: 'Paging divides memory into fixed-size pages mapped by a page table. Page faults trigger demand paging.', pageStart: 1, pageEnd: 2, charCount: 100 },
      { idx: 1, heading: 'Segmentation', content: 'Segmentation uses variable-size logical segments. Virtual memory lets processes exceed physical RAM.', pageStart: 3, pageEnd: 4, charCount: 100 },
    ],
  };
  const prismaMock = {
    user: {
      findUnique: vi.fn(async ({ where }) => [user1, user2].find((u) => u.id === where.id) ?? null),
    },
    document: {
      findUnique: vi.fn(async ({ where }) => (where.id === doc1.id ? doc1 : null)),
    },
    documentMarkdown: {
      findUnique: vi.fn(async ({ where }) => (where.documentId === doc1.id ? state.md : null)),
    },
    documentChunk: {
      findMany: vi.fn(async () => state.chunks),
    },
    settings: {
      findUnique: vi.fn(async () => null),
    },
    studyGuide: {
      findUnique: vi.fn(async ({ where, include }) => {
        const g = state.guides.find((x) => (where.id ? x.id === where.id : x.documentId === where.documentId));
        if (!g) return null;
        return {
          ...g,
          ...(include?.document ? { document: { id: doc1.id, title: doc1.title, status: doc1.status } } : {}),
          ...(include?.sections ? { sections: state.sections.filter((s) => s.guideId === g.id) } : {}),
          ...(include?.questions ? { questions: state.questions.filter((q) => q.guideId === g.id) } : {}),
        };
      }),
      upsert: vi.fn(async ({ where, create, update }) => {
        let g = state.guides.find((x) => x.documentId === where.documentId);
        if (g) {
          Object.assign(g, update, { updatedAt: new Date() });
        } else {
          g = { id: `30000000-0000-0000-0000-${String(state.guides.length + 1).padStart(12, '0')}`, createdAt: new Date(), updatedAt: new Date(), ...create };
          state.guides.push(g);
        }
        return { ...g };
      }),
      update: vi.fn(async ({ where, data }) => {
        const g = state.guides.find((x) => x.id === where.id);
        if (!g) return null;
        Object.assign(g, data, { updatedAt: new Date() });
        return { ...g };
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (const g of state.guides) {
          if (where.id && g.id !== where.id) continue;
          if (where.status?.in && !where.status.in.includes(g.status)) continue;
          Object.assign(g, data, { updatedAt: new Date() });
          count += 1;
        }
        return { count };
      }),
    },
    studyGuideSection: {
      findUnique: vi.fn(async ({ where: { guideId_key } }) =>
        state.sections.find((s) => s.guideId === guideId_key.guideId && s.key === guideId_key.key) ?? null
      ),
      upsert: vi.fn(async ({ where: { guideId_key }, create, update }) => {
        let s = state.sections.find((x) => x.guideId === guideId_key.guideId && x.key === guideId_key.key);
        if (s) Object.assign(s, update);
        else {
          s = { ...create };
          state.sections.push(s);
        }
        return { ...s };
      }),
      update: vi.fn(async ({ where: { guideId_key }, data }) => {
        const s = state.sections.find((x) => x.guideId === guideId_key.guideId && x.key === guideId_key.key);
        if (s) Object.assign(s, data);
        return s ? { ...s } : null;
      }),
      deleteMany: vi.fn(async ({ where }) => {
        state.sections = state.sections.filter((s) => s.guideId !== where.guideId);
        return { count: 1 };
      }),
    },
    studyGuideQuestion: {
      deleteMany: vi.fn(async ({ where }) => {
        state.questions = state.questions.filter((q) => q.guideId !== where.guideId);
        return { count: 1 };
      }),
      createMany: vi.fn(async ({ data }) => {
        state.questions.push(...data.map((q, i) => ({ id: `q-${i}`, ...q })));
        return { count: data.length };
      }),
    },
    generationJob: {
      create: vi.fn(async ({ data, include }) => {
        const j = {
          id: `40000000-0000-0000-0000-${String(state.jobs.length + 1).padStart(12, '0')}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          startedAt: null,
          completedAt: null,
          error: null,
          result: null,
          ...data,
          ...(include?.document ? { document: { id: doc1.id, title: doc1.title } } : {}),
        };
        state.jobs.push(j);
        return { ...j };
      }),
      findUnique: vi.fn(async ({ where, include }) => {
        const j = state.jobs.find((x) => x.id === where.id);
        if (!j) return null;
        return { ...j, ...(include?.document ? { document: { id: doc1.id, title: doc1.title } } : {}) };
      }),
      findFirst: vi.fn(async ({ where, include }) => {
        const matches = state.jobs.filter((j) => {
          if (where.id && j.id !== where.id) return false;
          if (where.userId && j.userId !== where.userId) return false;
          if (where.documentId !== undefined && j.documentId !== where.documentId) return false;
          if (where.type && j.type !== where.type) return false;
          if (where.status) {
            if (typeof where.status === 'string' && j.status !== where.status) return false;
            if (where.status.in && !where.status.in.includes(j.status)) return false;
          }
          return true;
        });
        const j = matches.at(-1);
        if (!j) return null;
        return { ...j, ...(include?.document ? { document: { id: doc1.id, title: doc1.title } } : {}) };
      }),
      findMany: vi.fn(async ({ where, include }) =>
        state.jobs
          .filter((j) => {
            if (where?.userId && j.userId !== where.userId) return false;
            if (where?.documentId && j.documentId !== where.documentId) return false;
            if (where?.type && j.type !== where.type) return false;
            if (where?.status?.in && !where.status.in.includes(j.status)) return false;
            return true;
          })
          .map((j) => ({ ...j, ...(include?.document ? { document: { id: doc1.id, title: doc1.title } } : {}) }))
      ),
      update: vi.fn(async ({ where, data, include }) => {
        const j = state.jobs.find((x) => x.id === where.id);
        if (!j) return null;
        Object.assign(j, data, { updatedAt: new Date() });
        return { ...j, ...(include?.document ? { document: { id: doc1.id, title: doc1.title } } : {}) };
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (const j of state.jobs) {
          if (where.id && j.id !== where.id) continue;
          if (where.userId && j.userId !== where.userId) continue;
          if (where.status) {
            if (typeof where.status === 'string' && j.status !== where.status) continue;
            if (where.status.in && !where.status.in.includes(j.status)) continue;
          }
          Object.assign(j, data, { updatedAt: new Date() });
          count += 1;
        }
        return { count };
      }),
    },
    $transaction: vi.fn(async (arg) => (typeof arg === 'function' ? arg(prismaMock) : Promise.all(arg))),
  };
  return { user1, user2, doc1, state, prismaMock };
});

vi.mock('../src/lib/prisma.js', () => ({ prisma: prismaMock, waitForDatabase: vi.fn() }));

const resolveAiConfigMock = vi.fn();
vi.mock('../src/services/ai/config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, resolveAiConfig: (...a) => resolveAiConfigMock(...a) };
});

const chatMock = vi.fn();
vi.mock('../src/services/ai/provider.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, chatCompletion: (...a) => chatMock(...a) };
});

const { issueSessionToken, COOKIE_NAME } = await import('../src/middleware/auth.js');
const { createApp } = await import('../src/app.js');
const { publicJob, enqueueJob, getJob, listJobs, cancelJob } = await import('../src/services/jobQueue.js');
const {
  effectiveSectionMaxTokens,
  effectiveOutputTokenCeiling,
  resolveReasoningEffort,
  calculateItemTokenBudget,
} = await import('../src/services/ai/config.js');
const { runStudyGuideGeneration, generateTestYourself, PROMPT_VERSION } = await import('../src/services/studyGuide.js');
const { badRequest } = await import('../src/errors.js');

const app = createApp();
const cookieAlice = `${COOKIE_NAME}=${issueSessionToken(user1)}`;
const GROUNDED = 'Paging uses a page table and page faults trigger demand paging. Segmentation uses variable-size virtual memory segments.';

beforeEach(() => {
  state.jobs = [];
  state.guides = [];
  state.sections = [];
  state.questions = [];
  state.md = { documentId: doc1.id, status: 'READY', contentHash: 'hash-1', converterVersion: 'md-v4' };
  vi.clearAllMocks();
  resolveAiConfigMock.mockResolvedValue({
    provider: 'openai-compatible',
    model: 'ternary-bonsai-2-27b',
    baseUrl: 'https://api.darkbloom.dev/v1',
    apiKey: 'sk-plain-secret-1234',
    apiKeyEncrypted: 'ENC_V1_SUPER_SECRET_CIPHERTEXT',
    isReasoning: true,
    profileId: 'prof-1',
    profileVersion: 1,
  });
  chatMock.mockImplementation(async ({ messages }) => {
    if (messages[0].content.includes('retrieval-practice questions')) {
      return { text: JSON.stringify({ questions: [{ question: 'How does paging map pages with a page table?', answer: 'A page table maps pages; faults trigger demand paging.' }] }) };
    }
    return { text: GROUNDED };
  });
});

describe('Part A — Job credential sanitization', () => {
  it('strips aiApiKeyEncrypted and nested secrets from publicJob and all jobQueue/REST responses', async () => {
    const raw = {
      id: 'j1',
      status: 'QUEUED',
      error: 'Failed with Bearer sk-leak-99999999',
      params: {
        guideId: 'g1',
        aiApiKeyEncrypted: 'ENC_SECRET',
        nested: { otherEncrypted: 'ENC_NESTED', apiKey: 'raw-key', ok: 'keep' },
      },
    };
    const sanitized = publicJob(raw);
    expect(sanitized.params.guideId).toBe('g1');
    expect(sanitized.params.aiApiKeyEncrypted).toBeUndefined();
    expect(sanitized.params.nested).toEqual({ ok: 'keep' });
    expect(sanitized.error).not.toContain('sk-leak-99999999');

    // enqueueJob / getJob / listJobs / cancelJob
    const created = await enqueueJob({ userId: user1.id, documentId: doc1.id, type: 'STUDY_GUIDE', params: { guideId: 'g1' } });
    expect(JSON.stringify(created)).not.toContain('ENC_V1_SUPER_SECRET_CIPHERTEXT');
    expect(created.params.aiApiKeyEncrypted).toBeUndefined();
    // Internal DB still retains encrypted ciphertext for worker execution
    expect(state.jobs[0].params.aiApiKeyEncrypted).toBe('ENC_V1_SUPER_SECRET_CIPHERTEXT');

    expect(JSON.stringify(await getJob(created.id, user1.id))).not.toContain('ENC_V1_SUPER_SECRET_CIPHERTEXT');
    expect(JSON.stringify(await listJobs(user1.id))).not.toContain('ENC_V1_SUPER_SECRET_CIPHERTEXT');

    // REST endpoints
    const guideRes = await request(app).get(`/api/jobs`).set('Cookie', cookieAlice);
    expect(guideRes.status).toBe(200);
    expect(JSON.stringify(guideRes.body)).not.toContain('aiApiKeyEncrypted');
    expect(JSON.stringify(guideRes.body)).not.toContain('ENC_V1_SUPER_SECRET_CIPHERTEXT');

    const getRes = await request(app).get(`/api/jobs/${created.id}`).set('Cookie', cookieAlice);
    expect(getRes.status).toBe(200);
    expect(JSON.stringify(getRes.body)).not.toContain('aiApiKeyEncrypted');

    const cancelled = await cancelJob(created.id, user1.id);
    expect(JSON.stringify(cancelled)).not.toContain('ENC_V1_SUPER_SECRET_CIPHERTEXT');
  });
});

describe('Part B — Model capability and token budgets', () => {
  it('resolves reasoning_effort accurately for non-reasoning, Darkbloom, Gemma 4 Requesty, and custom effort', () => {
    expect(resolveReasoningEffort({ provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' })).toBeUndefined();
    expect(resolveReasoningEffort({ provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', baseUrl: 'https://api.darkbloom.dev/v1', isReasoning: true })).toBe('low');
    expect(resolveReasoningEffort({ provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', baseUrl: 'https://api.darkbloom.dev/v1', isReasoning: true, reasoningEffort: 'medium' })).toBe('medium');
    expect(resolveReasoningEffort({ provider: 'openai-compatible', model: 'google/gemma-4-31b-it', baseUrl: 'https://router.requesty.ai/v1/' })).toBeUndefined();
    expect(resolveReasoningEffort({ provider: 'gemini', model: 'gemini-2.5-flash', isReasoning: true })).toBeUndefined();
  });

  it('respects section budgets, cfg.outputLimit, and providerTokenCeiling', () => {
    const std = { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' };
    expect(effectiveSectionMaxTokens(std, { sectionKey: 'overview' })).toBe(2048);
    expect(effectiveSectionMaxTokens(std, { sectionKey: 'core-concepts' })).toBe(8192);
    expect(effectiveSectionMaxTokens({ ...std, outputLimit: 3000 }, { sectionKey: 'core-concepts' })).toBe(3000);
    expect(effectiveOutputTokenCeiling({ ...std, outputLimit: 20_000 })).toBe(8192); // provider ceiling wins

    const darkbloom = { provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', baseUrl: 'https://api.darkbloom.dev/v1' };
    expect(effectiveSectionMaxTokens(darkbloom, { sectionKey: 'overview' })).toBe(4096);
    expect(effectiveSectionMaxTokens(darkbloom, { sectionKey: 'core-concepts' })).toBe(16_384);
    expect(effectiveSectionMaxTokens({ ...darkbloom, outputLimit: 6000 }, { sectionKey: 'core-concepts' })).toBe(6000);

    expect(calculateItemTokenBudget({ feature: 'study-guide', itemCount: 8, cfg: { ...darkbloom, outputLimit: 4096 } })).toBe(4096);
  });
});

describe('Part C — Retry ownership, attempt tracking, and mid-stream safety', () => {
  it('passes maxAttempts: 1, caps escalation at outputLimit, and tracks actual providerRequestsCount', async () => {
    const g = { id: 'g-retry', documentId: doc1.id, userId: user1.id, sourceHash: 'hash-1', converterVersion: 'md-v4', promptVersion: PROMPT_VERSION, provider: 'openai-compatible', model: 'google/gemma-4-31b-it', status: 'PENDING' };
    state.guides.push(g);
    state.jobs.push({ id: 'job-r1', userId: user1.id, documentId: doc1.id, type: 'STUDY_GUIDE', status: 'RUNNING' });

    const seen = [];
    chatMock.mockImplementation(async (opts) => {
      seen.push({ maxAttempts: opts.maxAttempts, maxTokens: opts.maxTokens, reasoningEffort: opts.reasoningEffort });
      if (opts.messages[0].content.includes('retrieval-practice questions')) {
        return { text: JSON.stringify({ questions: [{ question: 'What is a page table in paging?', answer: 'It maps pages; faults trigger demand paging.' }] }) };
      }
      return { text: GROUNDED };
    });

    const result = await runStudyGuideGeneration({
      guide: g,
      cfg: { provider: 'openai-compatible', model: 'google/gemma-4-31b-it', baseUrl: 'https://router.requesty.ai/v1', outputLimit: 5000 },
      jobId: 'job-r1',
    });

    expect(seen.every((s) => s.maxAttempts === 1)).toBe(true);
    expect(seen.every((s) => s.maxTokens <= 5000)).toBe(true);
    expect(seen.every((s) => s.reasoningEffort === undefined)).toBe(true);
    expect(result.timing.providerRequestsCount).toBe(seen.length);
  });

  it('fast-fails quota_exhausted and skips split batches on timeout for test-yourself', async () => {
    const cfg = { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' };
    const counter1 = { count: 0 };
    chatMock.mockRejectedValueOnce(Object.assign(new Error('quota exceeded'), { kind: 'quota_exhausted', status: 429 }));
    await expect(generateTestYourself({ cfg, chunks: state.chunks, count: 8, attemptCounter: counter1 })).rejects.toThrow(/quota/);
    expect(counter1.count).toBe(1);

    const counter2 = { count: 0 };
    chatMock.mockRejectedValue(Object.assign(new Error('timed out'), { kind: 'timeout', status: 504 }));
    await expect(generateTestYourself({ cfg, chunks: state.chunks, count: 8, attemptCounter: counter2 })).rejects.toThrow(/timed out/);
    // Attempt 1 timeout skips 2 split calls and tries fallback once = 2 total calls (never 4 or 8)
    expect(counter2.count).toBe(2);
  });

  it('does not retry a mid-stream network drop after visible content was already emitted', async () => {
    const g = { id: 'g-mid', documentId: doc1.id, userId: user1.id, sourceHash: 'hash-1', converterVersion: 'md-v4', promptVersion: PROMPT_VERSION, provider: 'openai', model: 'gpt-4o-mini', status: 'PENDING' };
    state.guides.push(g);
    state.jobs.push({ id: 'job-mid', userId: user1.id, documentId: doc1.id, type: 'STUDY_GUIDE', status: 'RUNNING' });

    let overviewCalls = 0;
    chatMock.mockImplementation(async (opts) => {
      const prompt = opts.messages[0].content;
      if (prompt.includes('Write "Topic Overview"') && !prompt.includes('<!-- SECTION:quick-revision -->')) {
        overviewCalls += 1;
        opts.onDelta?.('Partial streamed text...');
        throw Object.assign(new Error('connection reset'), { kind: 'network', transient: true });
      }
      if (prompt.includes('<!-- SECTION:overview -->')) {
        // Return valid quick-revision, omit overview so overview runs standalone
        return { text: `<!-- SECTION:quick-revision -->\n${GROUNDED}` };
      }
      if (prompt.includes('retrieval-practice questions')) {
        return { text: JSON.stringify({ questions: [{ question: 'What is a page table in paging?', answer: 'Maps pages; faults trigger demand paging.' }, { question: 'What is segmentation?', answer: 'Variable-size logical segments.' }, { question: 'What is virtual memory?', answer: 'Exceeds physical RAM.' }] }) };
      }
      return { text: GROUNDED };
    });

    await expect(runStudyGuideGeneration({
      guide: g,
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      jobId: 'job-mid',
    })).rejects.toThrow(/connection reset/);
    expect(overviewCalls).toBe(1);
  });
});

describe('Part D — Lifecycle, fencing, force regenerate, and config errors', () => {
  it('returns 400 when AI is not configured instead of enqueueing a doomed job', async () => {
    resolveAiConfigMock.mockRejectedValueOnce(badRequest('AI is not configured yet'));
    const res = await request(app).post(`/api/documents/${doc1.id}/study-guide`).set('Cookie', cookieAlice).send({});
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/not configured/i);
    expect(state.jobs).toHaveLength(0);
  });

  it('refuses to wipe sections on invalidSource while a job is RUNNING, and honors force:true for Regenerate', async () => {
    const g = { id: '30000000-0000-0000-0000-000000000010', documentId: doc1.id, userId: user1.id, sourceHash: 'old-hash', converterVersion: 'md-v4', promptVersion: PROMPT_VERSION, provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', status: 'GENERATING' };
    state.guides.push(g);
    state.sections.push({ guideId: g.id, key: 'overview', title: 'Topic Overview', idx: 0, status: 'COMPLETED', content: 'Saved section' });
    state.jobs.push({ id: '40000000-0000-0000-0000-000000000010', userId: user1.id, documentId: doc1.id, type: 'STUDY_GUIDE', status: 'RUNNING', params: { guideId: g.id, aiApiKeyEncrypted: 'ENC_SECRET' } });

    // Invalid source while RUNNING without force → 409 and section preserved
    const conflictRes = await request(app).post(`/api/documents/${doc1.id}/study-guide`).set('Cookie', cookieAlice).send({});
    expect(conflictRes.status).toBe(409);
    expect(state.sections).toHaveLength(1);

    // Cancel old job & mark COMPLETED, then verify cancel does NOT overwrite COMPLETED
    state.jobs[0].status = 'COMPLETED';
    g.status = 'COMPLETED';
    const cancelRes = await request(app).post(`/api/study-guides/${g.id}/cancel`).set('Cookie', cookieAlice).send({});
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.guide.status).toBe('COMPLETED');

    // Without force: reused:true
    state.md.contentHash = 'old-hash';
    const reuseRes = await request(app).post(`/api/documents/${doc1.id}/study-guide`).set('Cookie', cookieAlice).send({});
    expect(reuseRes.status).toBe(200);
    expect(reuseRes.body.reused).toBe(true);

    // With force:true: actually starts a new generation job with sanitized payload
    const regenRes = await request(app).post(`/api/documents/${doc1.id}/study-guide`).set('Cookie', cookieAlice).send({ force: true });
    expect(regenRes.status).toBe(202);
    expect(regenRes.body.reused).toBe(false);
    expect(regenRes.body.job).toBeTruthy();
    expect(JSON.stringify(regenRes.body)).not.toContain('aiApiKeyEncrypted');
  });

  it('exposes outdated/requiresRegeneration flags on GET for sg-v2 guides without deleting content', async () => {
    const g = {
      id: '30000000-0000-0000-0000-000000000020',
      documentId: doc1.id,
      userId: user1.id,
      sourceHash: 'hash-1',
      converterVersion: 'md-v4',
      promptVersion: 'sg-v2',
      provider: 'openai',
      model: 'gpt-4o-mini',
      status: 'COMPLETED',
    };
    state.guides.push(g);
    state.sections.push({ guideId: g.id, key: 'overview', title: 'Topic Overview', idx: 0, status: 'COMPLETED', content: 'Old sg-v2 content' });

    const res = await request(app).get(`/api/documents/${doc1.id}/study-guide`).set('Cookie', cookieAlice);
    expect(res.status).toBe(200);
    expect(res.body.outdated).toBe(true);
    expect(res.body.requiresRegeneration).toBe(true);
    expect(res.body.currentPromptVersion).toBe(PROMPT_VERSION);
    expect(res.body.guide.sections).toHaveLength(1);
    expect(res.body.guide.sections[0].content).toBe('Old sg-v2 content');

    const byId = await request(app).get(`/api/study-guides/${g.id}`).set('Cookie', cookieAlice);
    expect(byId.status).toBe(200);
    expect(byId.body.outdated).toBe(true);
    expect(byId.body.currentPromptVersion).toBe(PROMPT_VERSION);
  });

  it('fences workers by exact jobId so a superseded worker aborts even when another job is RUNNING', async () => {
    const g = { id: 'g-fence', documentId: doc1.id, userId: user1.id, sourceHash: 'hash-1', converterVersion: 'md-v4', promptVersion: PROMPT_VERSION, provider: 'openai', model: 'gpt-4o-mini', status: 'GENERATING' };
    state.guides.push(g);
    state.jobs.push({ id: 'job-old', userId: user1.id, documentId: doc1.id, type: 'STUDY_GUIDE', status: 'CANCELLED' });
    state.jobs.push({ id: 'job-new', userId: user1.id, documentId: doc1.id, type: 'STUDY_GUIDE', status: 'RUNNING' });

    await expect(runStudyGuideGeneration({
      guide: g,
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      jobId: 'job-old',
    })).rejects.toThrow(/cancelled/i);
    expect(chatMock).not.toHaveBeenCalled();
  });
});
