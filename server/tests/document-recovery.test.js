import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Mock storage before importing documents service
vi.mock('../src/services/storage.js', () => ({
  storage: {
    get: vi.fn(async () => Buffer.from('Mock file content for testing')),
    put: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
  },
}));

// Mock extractDocument before importing documents service
vi.mock('../src/services/extract/index.js', () => ({
  extractDocument: vi.fn(async () => ({
    kind: 'pdf',
    pages: [{ page: 1, text: 'Hello page 1 text content' }],
    pageCount: 1,
    text: 'Hello page 1 text content',
    needsOcr: false,
    charCount: 26,
  })),
  detectKind: vi.fn(() => 'pdf'),
  SUPPORTED_EXTENSIONS: ['pdf', 'docx', 'pptx', 'txt', 'md'],
  MIME_BY_EXT: { pdf: 'application/pdf' },
  EXT_BY_MIME: { 'application/pdf': 'pdf' },
}));

// Mock markdownPrep
vi.mock('../src/services/markdownPrep.js', () => ({
  queueMarkdownPreparation: vi.fn(),
}));

let docsDb = [];
let chunksDb = [];

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    document: {
      findUnique: vi.fn(async ({ where }) => docsDb.find((d) => d.id === where.id) || null),
      findMany: vi.fn(async ({ where }) => {
        return docsDb.filter((d) => {
          if (where?.status && d.status !== where.status) return false;
          return true;
        });
      }),
      update: vi.fn(async ({ where, data }) => {
        const doc = docsDb.find((d) => d.id === where.id);
        if (!doc) throw new Error('Document not found');
        Object.assign(doc, data, { updatedAt: new Date() });
        return doc;
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (const doc of docsDb) {
          if (where.id && doc.id !== where.id) continue;
          if (where.status?.in && !where.status.in.includes(doc.status)) continue;
          if (where.status && typeof where.status === 'string' && doc.status !== where.status) continue;
          Object.assign(doc, data, { updatedAt: new Date() });
          count++;
        }
        return { count };
      }),
    },
    documentChunk: {
      count: vi.fn(async ({ where }) => chunksDb.filter((c) => c.documentId === where.documentId).length),
      deleteMany: vi.fn(async ({ where }) => {
        chunksDb = chunksDb.filter((c) => !(c.documentId === where.documentId && (!where.source || c.source === where.source)));
        return { count: 1 };
      }),
      createMany: vi.fn(async ({ data }) => {
        for (const item of data) {
          chunksDb.push({ id: `chunk-${chunksDb.length + 1}`, ...item });
        }
        return { count: data.length };
      }),
    },
    generationJob: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
      update: vi.fn(async () => {}),
    },
    $transaction: vi.fn(async (cb) => {
      const tx = {
        documentChunk: {
          deleteMany: async ({ where }) => {
            chunksDb = chunksDb.filter((c) => !(c.documentId === where.documentId && (!where.source || c.source === where.source)));
            return { count: 1 };
          },
          createMany: async ({ data }) => {
            for (const item of data) {
              chunksDb.push({ id: `chunk-${chunksDb.length + 1}`, ...item });
            }
            return { count: data.length };
          },
        },
        document: {
          update: async ({ where, data }) => {
            const doc = docsDb.find((d) => d.id === where.id);
            if (!doc) throw new Error('Document not found');
            Object.assign(doc, data, { updatedAt: new Date() });
            return doc;
          },
        },
      };
      return cb(tx);
    }),
  },
}));

import {
  processDocument,
  reprocessDocument,
  reconcileDocumentsOnStartup,
} from '../src/services/documents.js';
import { reconcileOnStartup } from '../src/services/jobQueue.js';

describe('Document Processing Recovery & Concurrency', () => {
  const userId = '00000000-0000-0000-0000-000000000001';

  beforeEach(() => {
    docsDb = [];
    chunksDb = [];
    vi.clearAllMocks();
  });

  it('reconciles interrupted PROCESSING documents on startup and recovers them', async () => {
    docsDb = [
      {
        id: 'doc-stuck-1',
        userId,
        title: 'Stuck Doc 1',
        originalFilename: 'stuck.pdf',
        storageKey: 'docs/stuck.pdf',
        fileExt: 'pdf',
        status: 'PROCESSING',
        charCount: null,
      },
      {
        id: 'doc-ready-1',
        userId,
        title: 'Ready Doc 1',
        originalFilename: 'ready.pdf',
        storageKey: 'docs/ready.pdf',
        fileExt: 'pdf',
        status: 'READY',
        charCount: 500,
      },
      {
        id: 'doc-failed-1',
        userId,
        title: 'Failed Doc 1',
        originalFilename: 'failed.pdf',
        storageKey: 'docs/failed.pdf',
        fileExt: 'pdf',
        status: 'FAILED',
        charCount: null,
      },
    ];

    await reconcileDocumentsOnStartup();
    // Allow background processDocument promise to resolve
    await new Promise((r) => setTimeout(r, 50));

    // Stuck doc was claimed, recovered, and processed to READY
    const stuckDoc = docsDb.find((d) => d.id === 'doc-stuck-1');
    expect(stuckDoc.status).toBe('READY');

    // READY and FAILED documents must be strictly preserved
    const readyDoc = docsDb.find((d) => d.id === 'doc-ready-1');
    expect(readyDoc.status).toBe('READY');

    const failedDoc = docsDb.find((d) => d.id === 'doc-failed-1');
    expect(failedDoc.status).toBe('FAILED');
  });

  it('reconciles already-extracted document directly to READY if chunks and charCount exist', async () => {
    docsDb = [
      {
        id: 'doc-extracted-1',
        userId,
        title: 'Extracted Doc',
        originalFilename: 'extracted.pdf',
        storageKey: 'docs/extracted.pdf',
        fileExt: 'pdf',
        status: 'PROCESSING',
        charCount: 200,
      },
    ];
    chunksDb = [
      { id: 'c1', documentId: 'doc-extracted-1', content: 'chunk text', source: 'legacy' },
    ];

    await reconcileDocumentsOnStartup();

    const doc = docsDb.find((d) => d.id === 'doc-extracted-1');
    expect(doc.status).toBe('READY');
  });

  it('allows safe user recovery of a stuck PROCESSING document via reprocessDocument', async () => {
    docsDb = [
      {
        id: 'doc-stuck-user',
        userId,
        title: 'User Stuck Doc',
        originalFilename: 'notes.pdf',
        storageKey: 'docs/notes.pdf',
        fileExt: 'pdf',
        status: 'PROCESSING',
      },
    ];

    const result = await reprocessDocument('doc-stuck-user', { userId });
    expect(result).toEqual({ ok: true });

    // Allow background processDocument promise to resolve
    await new Promise((r) => setTimeout(r, 50));

    const doc = docsDb.find((d) => d.id === 'doc-stuck-user');
    expect(doc.status).toBe('READY');
  });

  it('enforces ownership in reprocessDocument and rejects unauthorized users', async () => {
    docsDb = [
      {
        id: 'doc-private',
        userId: 'owner-id',
        title: 'Private Doc',
        originalFilename: 'priv.pdf',
        storageKey: 'docs/priv.pdf',
        fileExt: 'pdf',
        status: 'FAILED',
      },
    ];

    await expect(
      reprocessDocument('doc-private', { userId: 'intruder-id' })
    ).rejects.toThrow('You do not have access to this document');
  });

  it('prevents concurrent double processing of the same document', async () => {
    docsDb = [
      {
        id: 'doc-concurrent',
        userId,
        title: 'Concurrent Doc',
        originalFilename: 'conc.pdf',
        storageKey: 'docs/conc.pdf',
        fileExt: 'pdf',
        status: 'PENDING',
      },
    ];

    // Trigger two processings simultaneously
    const p1 = processDocument('doc-concurrent');
    const p2 = processDocument('doc-concurrent');

    await Promise.all([p1, p2]);

    const doc = docsDb.find((d) => d.id === 'doc-concurrent');
    expect(doc.status).toBe('READY');
    expect(doc.charCount).toBe(26);

    // Chunks should only have been created once (1 chunk from mock)
    expect(chunksDb.filter((c) => c.documentId === 'doc-concurrent')).toHaveLength(1);
  });

  it('correctly persists extraction status, charCount, and legacy chunks upon completion', async () => {
    docsDb = [
      {
        id: 'doc-run-1',
        userId,
        title: 'Run Doc',
        originalFilename: 'test.pdf',
        storageKey: 'docs/test.pdf',
        fileExt: 'pdf',
        status: 'PENDING',
      },
    ];

    await processDocument('doc-run-1');

    const doc = docsDb.find((d) => d.id === 'doc-run-1');
    expect(doc.status).toBe('READY');
    expect(doc.pageCount).toBe(1);
    expect(doc.charCount).toBe(26);

    expect(chunksDb).toHaveLength(1);
    expect(chunksDb[0].source).toBe('legacy');
    expect(chunksDb[0].content).toBe('Hello page 1 text content');
  });

  it('coexists cleanly with jobQueue reconcileOnStartup during startup sequence', async () => {
    // Both can run sequentially without throwing
    await expect(
      (async () => {
        await reconcileOnStartup();
        await reconcileDocumentsOnStartup();
      })()
    ).resolves.not.toThrow();
  });

  it('verifies development watcher configuration scopes watching to ./src', () => {
    const serverPkgPath = path.resolve(__dirname, '../package.json');
    const serverPkg = JSON.parse(fs.readFileSync(serverPkgPath, 'utf8'));

    expect(serverPkg.scripts.dev).toBe('node --watch-path=./src src/index.js');

    const rootPkgPath = path.resolve(__dirname, '../../package.json');
    const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));

    expect(rootPkg.scripts.dev).toContain('npm:dev:server');
    expect(rootPkg.scripts['dev:server']).toBe('npm run dev -w server');
  });
});
//
