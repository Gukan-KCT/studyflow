import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

const { store, prismaMock, chatMock } = vi.hoisted(() => {
  const store = {
    guide: null,
    sections: new Map(),
    questions: [],
    jobs: [],
    chunks: [],
  };
  const prismaMock = {
    documentMarkdown: {
      findUnique: vi.fn(async () => ({ status: 'READY', contentHash: 'h1', converterVersion: 'md-v4' })),
    },
    documentChunk: { findMany: vi.fn(async () => store.chunks) },
    document: { findUnique: vi.fn(async () => ({ fileExt: 'pdf' })) },
    studyGuide: {
      findUnique: vi.fn(async () => ({
        ...store.guide,
        sections: [...store.sections.values()],
        questions: [...store.questions],
      })),
      update: vi.fn(async ({ data }) => Object.assign(store.guide, data)),
      updateMany: vi.fn(async ({ where, data }) => {
        if (where.status?.in && !where.status.in.includes(store.guide.status)) return { count: 0 };
        Object.assign(store.guide, data);
        return { count: 1 };
      }),
    },
    studyGuideSection: {
      findUnique: vi.fn(async ({ where: { guideId_key } }) => store.sections.get(guideId_key.key) ?? null),
      upsert: vi.fn(async ({ where: { guideId_key }, create, update }) => {
        const cur = store.sections.get(guideId_key.key);
        const row = cur ? { ...cur, ...update } : { key: guideId_key.key, ...create };
        store.sections.set(guideId_key.key, row);
        return row;
      }),
      update: vi.fn(async ({ where: { guideId_key }, data }) => {
        const cur = store.sections.get(guideId_key.key) ?? { key: guideId_key.key };
        const row = { ...cur, ...data };
        store.sections.set(guideId_key.key, row);
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        const cur = store.sections.get(where.key);
        if (!cur || (where.status?.in && !where.status.in.includes(cur.status))) return { count: 0 };
        store.sections.set(where.key, { ...cur, ...data });
        return { count: 1 };
      }),
    },
    studyGuideQuestion: {
      deleteMany: vi.fn(async () => { store.questions = []; }),
      createMany: vi.fn(async ({ data }) => {
        store.questions = data.map((q, i) => ({ id: `q-${i}`, ...q }));
        return { count: data.length };
      }),
    },
    generationJob: {
      findFirst: vi.fn(async ({ where }) =>
        store.jobs.find((j) => {
          if (where.id && j.id !== where.id) return false;
          if (where.status && j.status !== where.status) return false;
          return true;
        }) ?? null
      ),
    },
    $transaction: vi.fn(async (fns) => Promise.all(fns)),
  };
  return { store, prismaMock, chatMock: vi.fn() };
});

vi.mock('../src/lib/prisma.js', () => ({ prisma: prismaMock, waitForDatabase: vi.fn() }));
vi.mock('../src/services/ai/provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chatCompletion: (...args) => chatMock(...args),
}));

const { PROMPT_VERSION, generateTestYourself, runStudyGuideGeneration } = await import('../src/services/studyGuide.js');
const { registerJobSubscriber, publishJobEvent, getJobSnapshot } = await import('../src/services/jobStream.js');

const CHUNKS = [
  { idx: 0, heading: 'Paging', content: 'Paging divides virtual memory into fixed-size pages mapped by a page table. Page faults trigger demand paging.', pageStart: 1, pageEnd: 1, charCount: 120 },
  { idx: 1, heading: 'Segmentation', content: 'Segmentation organizes memory into variable-size logical segments for programs.', pageStart: 2, pageEnd: 2, charCount: 85 },
];

function subscribe(jobId) {
  const events = [];
  registerJobSubscriber(jobId, {
    writeHead: vi.fn(),
    flushHeaders: vi.fn(),
    write: (chunk) => {
      const mEvent = chunk.match(/event:\s*(\S+)/);
      const mData = chunk.match(/data:\s*(.+)/);
      if (mEvent && mData) events.push({ event: mEvent[1], data: JSON.parse(mData[1]) });
    },
    end: vi.fn(),
    on: vi.fn(),
    writableEnded: false,
    destroyed: false,
  }, { headers: {}, query: {} });
  return events;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  store.guide = { id: 'g1', documentId: 'd1', userId: 'u1', sourceHash: 'h1', converterVersion: 'md-v4', promptVersion: PROMPT_VERSION, provider: 'openai', model: 'gpt-4o-mini', status: 'PENDING' };
  store.sections = new Map();
  store.questions = [];
  store.jobs = [{ id: 'j-sg-5', userId: 'u1', documentId: 'd1', type: 'STUDY_GUIDE', status: 'RUNNING' }];
  store.chunks = [...CHUNKS];
  chatMock.mockReset();
});

describe('Stage 5 — Study Guide Practice Questions streaming & section_failed', () => {
  it('streams validated unique Practice Questions progressively strictly AFTER persistence', async () => {
    const jobId = 'sg-pq-live-001';
    const order = [];
    const events = [];
    registerJobSubscriber(jobId, {
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      write: (chunk) => {
        if (chunk.includes('event: question_completed')) {
          const m = chunk.match(/data:\s*(.+)/);
          if (m) {
            events.push(JSON.parse(m[1]));
            order.push(`emit:${events.length}`);
          }
        }
      },
      end: vi.fn(),
      on: vi.fn(),
      writableEnded: false,
      destroyed: false,
    }, { headers: {}, query: {} });

    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      onDelta('{"questions":[');
      // Question 1 split across chunks
      onDelta('{"question":"How does paging use a page table?","answer":');
      onDelta('"It maps virtual pages; page faults trigger demand paging."}');
      await delay(20);
      const afterQ1 = events.length;

      // Invalid (too short) and duplicate (case/punct variant) — MUST NOT emit
      onDelta(',{"question":"Short?","answer":"No"}');
      onDelta(',{"question":"how does paging use a page table","answer":"Duplicate"}');

      // Question 2
      onDelta(',{"question":"What does segmentation organize?","answer":"Memory into variable-size logical segments."}');
      await delay(20);
      const afterQ2 = events.length;

      // Question 3
      onDelta(',{"question":"What triggers demand paging?","answer":"Page faults trigger demand paging from disk."}]}');
      await delay(20);

      expect(afterQ1).toBe(1);
      expect(afterQ2).toBe(2);
      return {
        text: '{"questions":[{"question":"How does paging use a page table?","answer":"It maps virtual pages; page faults trigger demand paging."},{"question":"What does segmentation organize?","answer":"Memory into variable-size logical segments."},{"question":"What triggers demand paging?","answer":"Page faults trigger demand paging from disk."}]}',
        finishReason: 'stop',
      };
    });

    const res = await generateTestYourself({
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      chunks: CHUNKS,
      count: 3,
      jobId,
      onQuestionReady: async (_item, snapshot) => {
        order.push(`persist:${snapshot.length}`);
      },
    });

    expect(res.questions).toHaveLength(3);
    expect(order).toEqual(['persist:1', 'emit:1', 'persist:2', 'emit:2', 'persist:3', 'emit:3']);
    expect(events).toHaveLength(3);
    expect(events[0].question.sectionKey).toBe('test-yourself');
    expect(getJobSnapshot(jobId).items).toHaveLength(3);
  });

  it('preserves valid questions on truncation and deduplicates recovery retries; supports buffered fallback', async () => {
    const jobId = 'sg-pq-trunc-002';
    const events = subscribe(jobId);

    chatMock
      .mockImplementationOnce(async ({ onDelta }) => {
        onDelta('{"questions":[{"question":"How does paging map memory?","answer":"Via a page table for virtual pages."},{"question":"Cut off');
        return {
          text: '{"questions":[{"question":"How does paging map memory?","answer":"Via a page table for virtual pages."},{"question":"Cut off',
          finishReason: 'length',
        };
      })
      .mockImplementationOnce(async ({ onDelta }) => {
        onDelta('{"questions":[{"question":"how does paging map memory","answer":"Dup"},');
        onDelta('{"question":"What is segmentation?","answer":"Variable-size logical segments."},');
        onDelta('{"question":"What triggers demand paging?","answer":"Page faults trigger demand paging."}]}');
        return {
          text: '{"questions":[{"question":"how does paging map memory","answer":"Dup"},{"question":"What is segmentation?","answer":"Variable-size logical segments."},{"question":"What triggers demand paging?","answer":"Page faults trigger demand paging."}]}',
          finishReason: 'stop',
        };
      });

    await generateTestYourself({
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      chunks: CHUNKS,
      count: 3,
      jobId,
    });

    const emitted = events.filter((e) => e.event === 'question_completed');
    expect(emitted).toHaveLength(3);

    // Buffered fallback (no onDelta)
    const bufJob = 'sg-pq-buf-003';
    const bufEvents = subscribe(bufJob);
    chatMock.mockResolvedValueOnce({
      text: JSON.stringify({
        questions: [
          { question: 'How does paging map memory?', answer: 'Via a page table for virtual pages.' },
          { question: 'What is segmentation?', answer: 'Variable-size logical segments.' },
          { question: 'What triggers demand paging?', answer: 'Page faults trigger demand paging.' },
        ],
      }),
      finishReason: 'stop',
    });
    await generateTestYourself({
      cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
      chunks: CHUNKS,
      count: 3,
      jobId: bufJob,
    });
    expect(bufEvents.filter((e) => e.event === 'question_completed')).toHaveLength(3);
  });

  it('cancellation blocks late Practice Question persistence and emission', async () => {
    const jobId = 'sg-pq-cancel-004';
    const events = subscribe(jobId);
    const ac = new AbortController();

    chatMock.mockImplementationOnce(async ({ onDelta }) => {
      onDelta('{"questions":[{"question":"Before cancel paging question?","answer":"Allowed answer."}');
      await delay(20);
      ac.abort();
      onDelta(',{"question":"After cancel forbidden question?","answer":"Forbidden answer."}]}');
      await delay(20);
      throw Object.assign(new Error('Generation cancelled by user'), { kind: 'cancelled' });
    });

    await expect(
      generateTestYourself({
        cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
        chunks: CHUNKS,
        count: 2,
        jobId,
        signal: ac.signal,
      })
    ).rejects.toThrow(/cancelled/i);

    expect(JSON.stringify(events)).not.toContain('After cancel forbidden question?');
  });

  it('emits sanitized section_failed on bundled permanent failure, preserves COMPLETED sections, and never overwrites COMPLETED in jobStream', async () => {
    const jobId = 'j-sg-5';
    store.sections.set('core-concepts', { key: 'core-concepts', title: 'Core Concepts', idx: 1, status: 'COMPLETED', content: 'Saved core content' });
    const events = subscribe(jobId);

    chatMock.mockImplementationOnce(async () => {
      throw Object.assign(new Error('Auth failed sk-secretleak123456789012'), { kind: 'auth', status: 401 });
    });

    await expect(
      runStudyGuideGeneration({
        guide: store.guide,
        cfg: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
        jobId,
      })
    ).rejects.toThrow(/Auth failed/);

    const failedEvents = events.filter((e) => e.event === 'section_failed');
    expect(failedEvents.map((e) => e.data.key)).toEqual(['overview', 'quick-revision']);
    // Secrets scrubbed!
    expect(JSON.stringify(failedEvents)).not.toContain('sk-secretleak123456789012');
    // Previously COMPLETED section untouched!
    expect(store.sections.get('core-concepts')?.status).toBe('COMPLETED');
    expect(failedEvents.some((e) => e.data.key === 'core-concepts')).toBe(false);

    // Snapshot preserves FAILED status on reconnect
    const snap = getJobSnapshot(jobId);
    expect(snap.sections.find((s) => s.key === 'overview')?.status).toBe('FAILED');
    expect(snap.sections.find((s) => s.key === 'quick-revision')?.status).toBe('FAILED');

    // Attempt to emit section_failed for an already-COMPLETED section is ignored!
    publishJobEvent(jobId, 'section_completed', { key: 'definitions', title: 'Key Definitions', idx: 2, content: 'Done' });
    publishJobEvent(jobId, 'section_failed', { key: 'definitions', title: 'Key Definitions', idx: 2, error: 'Late error' });
    expect(getJobSnapshot(jobId).sections.find((s) => s.key === 'definitions')?.status).toBe('COMPLETED');
  });

  it('keeps Quiz question_completed sanitization airtight even if caller sneaks sectionKey', () => {
    const jobId = 'sg-sec-guard-005';
    const events = subscribe(jobId);
    publishJobEvent(jobId, 'question_completed', {
      question: {
        sectionKey: 'test-yourself',
        type: 'MCQ',
        prompt: 'Sneaky quiz question?',
        options: ['A', 'B'],
        correctIndex: 1,
        referenceAnswer: 'SECRET_REF',
        explanation: 'SECRET_EXP',
      },
    });
    const out = JSON.stringify(events);
    expect(out).not.toContain('correctIndex');
    expect(out).not.toContain('referenceAnswer');
    expect(out).not.toContain('explanation');
    expect(out).not.toContain('SECRET_REF');
    expect(out).not.toContain('SECRET_EXP');
  });
});
