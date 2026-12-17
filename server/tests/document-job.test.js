import { describe, it, expect, vi, beforeEach } from 'vitest';

let doc;
let jobs;
const extractDocument = vi.fn();
const prepareDocumentMarkdown = vi.fn(async () => ({}));
const READ = { pages: null, text: 'Recovered text of the page', charCount: 26, pageCount: 1, needsOcr: false };

vi.mock('../src/services/storage.js', () => ({ storage: { get: vi.fn(async () => Buffer.from('file')) } }));
vi.mock('../src/services/extract/index.js', () => ({ extractDocument: (...args) => extractDocument(...args) }));
vi.mock('../src/services/markdownPrep.js', () => ({
  prepareDocumentMarkdown: (...args) => prepareDocumentMarkdown(...args),
  queueMarkdownPreparation: vi.fn(),
}));

const matches = (row, where = {}) =>
  Object.entries(where).every(([key, want]) => {
    if (want?.in) return want.in.includes(row[key]);
    if (want?.not) return row[key] !== want.not;
    return row[key] === want;
  });

vi.mock('../src/lib/prisma.js', () => {
  const prisma = {
    document: {
      findUnique: vi.fn(async () => doc && { ...doc }),
      update: vi.fn(async ({ data }) => Object.assign(doc, data)),
      updateMany: vi.fn(async ({ where, data }) => {
        if (!matches(doc, where)) return { count: 0 };
        Object.assign(doc, data);
        return { count: 1 };
      }),
    },
    documentChunk: { deleteMany: vi.fn(), createMany: vi.fn() },
    generationJob: {
      findFirst: vi.fn(async ({ where }) => jobs.find((j) => matches(j, where)) ?? null),
      findUnique: vi.fn(async ({ where }) => jobs.find((j) => j.id === where.id) ?? null),
      create: vi.fn(async ({ data }) => {
        const job = { id: `job-${jobs.length + 1}`, createdAt: new Date(), ...data };
        jobs.push(job);
        return job;
      }),
      update: vi.fn(async ({ where, data }) => Object.assign(jobs.find((j) => j.id === where.id), data)),
      updateMany: vi.fn(async ({ where, data }) => {
        const hit = jobs.filter((j) => matches(j, where));
        hit.forEach((j) => Object.assign(j, data));
        return { count: hit.length };
      }),
    },
    $transaction: async (fn) => fn(prisma),
  };
  return { prisma };
});

const { queueDocumentProcessing, reprocessDocument, runDocumentJob } = await import('../src/services/documents.js');
const { cancelJob, enqueueJob } = await import('../src/services/jobQueue.js');

const settled = (status) => vi.waitFor(() => expect(jobs.at(-1)?.status).toBe(status));

beforeEach(() => {
  doc = { id: 'doc-1', userId: 'user-1', fileExt: 'pdf', storageKey: 'k', status: 'PENDING' };
  jobs = [];
  extractDocument.mockReset().mockResolvedValue(READ);
  prepareDocumentMarkdown.mockClear();
});

describe('document processing through the job queue', () => {
  it('reads the document, prepares Markdown and completes the job', async () => {
    queueDocumentProcessing('doc-1');
    await settled('COMPLETED');
    expect(jobs[0].type).toBe('DOCUMENT_PROCESSING');
    expect(jobs[0].params).toEqual({}); // no AI settings or keys are copied
    expect(jobs[0].result).toEqual({ documentStatus: 'READY' });
    expect(doc.status).toBe('READY');
    expect(prepareDocumentMarkdown).toHaveBeenCalledTimes(1);
  });

  it('handles plain text directly, without a job', async () => {
    doc.fileExt = 'txt';
    queueDocumentProcessing('doc-1');
    await vi.waitFor(() => expect(doc.status).toBe('READY'));
    expect(jobs).toEqual([]);
  });

  it('marks the job failed when the document fails', async () => {
    extractDocument.mockRejectedValue(new Error('broken'));
    queueDocumentProcessing('doc-1');
    await settled('FAILED');
    expect(doc.status).toBe('FAILED');
  });

  it('reads one document at a time', async () => {
    let finish;
    extractDocument.mockImplementation(() => new Promise((resolve) => { finish = () => resolve(READ); }));
    queueDocumentProcessing('doc-1');
    await settled('RUNNING');
    const second = await enqueueJob({ userId: 'user-1', documentId: 'doc-2', type: 'DOCUMENT_PROCESSING' });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    await new Promise((r) => setTimeout(r, 30));
    expect(second.status).toBe('QUEUED');
    finish();
    await vi.waitFor(() => expect(jobs[0].status).toBe('COMPLETED'));
    await vi.waitFor(() => expect(second.status).not.toBe('QUEUED'));
  });

  it('cancels a running document', async () => {
    extractDocument.mockImplementation((_, __, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    }));
    queueDocumentProcessing('doc-1');
    await vi.waitFor(() => expect(extractDocument).toHaveBeenCalled());
    await cancelJob('job-1', 'user-1');
    await vi.waitFor(() => expect(doc).toMatchObject({ status: 'FAILED', errorMessage: 'Processing was cancelled' }));
    expect(jobs[0].status).toBe('CANCELLED');
  });

  it('resumes a document that a restart left in PROCESSING', async () => {
    doc.status = 'PROCESSING';
    expect(await runDocumentJob('doc-1')).toEqual({ documentStatus: 'READY' });
  });

  it('can retry documents that had no readable text', async () => {
    doc.status = 'NEEDS_OCR';
    await reprocessDocument('doc-1', { userId: 'user-1' });
    await settled('COMPLETED');
    expect(doc.status).toBe('READY');
  });
});
//
