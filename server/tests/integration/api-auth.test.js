import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { createTestSessionCookie, createExpiredSessionCookie } from '../helpers/authHelper.js';

// Mock prisma for isolated integration testing without mutating developer database
vi.mock('../../src/lib/prisma.js', () => ({
  prisma: {
    $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
    user: {
      findUnique: vi.fn(),
    },
  },
}));

const { prisma } = await import('../../src/lib/prisma.js');

describe('Integration — Authentication API Endpoints', () => {
  const app = createApp();

  it('GET /api/health returns 200 ok and db status', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.service).toBe('studyflow-api');
  });

  it('GET /api/auth/me returns 401 Unauthorized when no session cookie is provided', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error).toBeDefined();
  });

  it('GET /api/auth/me returns user object when valid session cookie is provided', async () => {
    const testUser = {
      id: 'usr-12345',
      email: 'student@studyflow.edu',
      name: 'Alice Student',
      createdAt: new Date().toISOString(),
    };
    prisma.user.findUnique.mockResolvedValueOnce(testUser);

    const cookie = createTestSessionCookie(testUser);

    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', cookie);

    expect(res.status).toBe(200);
    expect(res.body.user).toBeDefined();
    expect(res.body.user.id).toBe(testUser.id);
    expect(res.body.user.email).toBe(testUser.email);
  });

  it('GET /api/auth/me rejects expired session cookie with 401', async () => {
    const cookie = createExpiredSessionCookie({ id: 'usr-expired', email: 'expired@studyflow.edu' });

    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', cookie);

    expect(res.status).toBe(401);
  });

  it('POST /api/auth/logout clears the session cookie', async () => {
    const res = await request(app).post('/api/auth/logout');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });

    const setCookie = res.headers['set-cookie'];
    expect(setCookie).toBeDefined();
    expect(setCookie[0]).toContain('sf_session=;');
  });
});
//
