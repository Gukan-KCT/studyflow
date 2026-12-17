import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { issueSessionToken, COOKIE_NAME } from '../src/middleware/auth.js';

process.env.NODE_ENV = 'test';

const user1 = { id: '00000000-0000-0000-0000-000000000001', email: 'alice@example.com' };
const docPptx = {
  id: '33333333-3333-3333-3333-333333333333',
  userId: user1.id,
  title: 'UNIT 2 PPT',
  fileExt: 'pptx',
  status: 'READY',
  pageCount: 39,
  errorMessage: null,
};

const docLegacyOnly = {
  id: '44444444-4444-4444-4444-444444444444',
  userId: user1.id,
  title: 'Old Document',
  fileExt: 'txt',
  status: 'READY',
  pageCount: 1,
  errorMessage: null,
};

let chunksDb = [];
let markdownDb = [];

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id === user1.id) return user1;
        return null;
      }),
    },
    document: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id === docPptx.id) return docPptx;
        if (where.id === docLegacyOnly.id) return docLegacyOnly;
        return null;
      }),
      findFirst: vi.fn(async ({ where }) => {
        if (where.id === docPptx.id && where.userId === user1.id) return docPptx;
        if (where.id === docLegacyOnly.id && where.userId === user1.id) return docLegacyOnly;
        return null;
      }),
    },
    documentChunk: {
      findMany: vi.fn(async ({ where, orderBy, select }) => {
        return chunksDb
          .filter((c) => {
            if (where.documentId && c.documentId !== where.documentId) return false;
            if (where.source && c.source !== where.source) return false;
            return true;
          })
          .sort((a, b) => a.idx - b.idx)
          .map((c) => {
            const res = {};
            for (const key of Object.keys(select || {})) {
              res[key] = c[key];
            }
            return res;
          });
      }),
    },
    documentMarkdown: {
      findUnique: vi.fn(async ({ where }) => {
        return markdownDb.find((m) => m.documentId === where.documentId) || null;
      }),
    },
  },
  waitForDatabase: vi.fn(),
}));

const { createApp } = await import('../src/app.js');
const app = createApp();

function authCookie() {
  const token = issueSessionToken(user1);
  return `${COOKIE_NAME}=${token}`;
}

beforeEach(() => {
  chunksDb = [];
  markdownDb = [];
});

describe('GET /documents/:id/text — chunk filtering and markdown delivery', () => {
  it('prefers markdown-sourced chunks and returns full canonical markdown when present', async () => {
    // Populate interleaved legacy chunks (10) and markdown chunks (39)
    for (let i = 0; i < 5; i++) {
      chunksDb.push({
        id: `legacy-${i}`,
        documentId: docPptx.id,
        source: 'legacy',
        idx: i,
        content: `Legacy plain text chunk ${i}`,
        pageStart: i * 2 + 1,
        pageEnd: i * 2 + 2,
      });
    }
    for (let i = 0; i < 10; i++) {
      chunksDb.push({
        id: `md-${i}`,
        documentId: docPptx.id,
        source: 'markdown',
        idx: i,
        content: `<!-- page:${i + 1} -->\n\n## Slide ${i + 1}: Title ${i + 1}\n\nContent ${i + 1}`,
        pageStart: i + 1,
        pageEnd: i + 1,
        heading: `Slide ${i + 1}: Title ${i + 1}`,
      });
    }

    markdownDb.push({
      id: 'md-record-1',
      documentId: docPptx.id,
      status: 'READY',
      markdown: '<!-- page:1 -->\n\n## Slide 1: Introduction\n\nOverview content\n\n<!-- page:2 -->\n\n## Slide 2: UNIT II\n',
      pages: Array.from({ length: 39 }, (_, i) => ({ page: i + 1, offset: i * 100 })),
    });

    const res = await request(app)
      .get(`/api/documents/${docPptx.id}/text`)
      .set('Cookie', authCookie())
      .expect(200);

    expect(res.body.status).toBe('READY');
    expect(res.body.markdown).toContain('## Slide 1: Introduction');
    expect(res.body.markdown).toContain('## Slide 2: UNIT II');
    expect(res.body.pageCount).toBe(39);

    // Verify chunks: only markdown chunks returned, NO legacy chunks interleaved
    expect(res.body.chunks).toHaveLength(10);
    expect(res.body.chunks.every((c) => c.source === 'markdown')).toBe(true);
    expect(res.body.chunks.some((c) => c.content.includes('Legacy plain text'))).toBe(false);
  });

  it('falls back to legacy chunks when markdown chunks have not been prepared', async () => {
    for (let i = 0; i < 3; i++) {
      chunksDb.push({
        id: `legacy-${i}`,
        documentId: docLegacyOnly.id,
        source: 'legacy',
        idx: i,
        content: `Legacy plain text chunk ${i}`,
        pageStart: 1,
        pageEnd: 1,
      });
    }

    const res = await request(app)
      .get(`/api/documents/${docLegacyOnly.id}/text`)
      .set('Cookie', authCookie())
      .expect(200);

    expect(res.body.status).toBe('READY');
    expect(res.body.markdown).toBeNull();
    expect(res.body.chunks).toHaveLength(3);
    expect(res.body.chunks[0].content).toContain('Legacy plain text chunk 0');
  });

  it('requires authentication to view document text', async () => {
    await request(app)
      .get(`/api/documents/${docPptx.id}/text`)
      .expect(401);
  });
});
//
