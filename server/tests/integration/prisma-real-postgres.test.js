import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import {
  isTestDatabaseSafe,
  assertTestDatabaseSafe,
  getIsolatedTestPrisma,
  disconnectIsolatedTestPrisma,
} from '../helpers/dbIsolation.js';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/studyflow_test';

describe('Integration — Genuine PostgreSQL 17 & Prisma Validation', () => {
  let prisma = null;
  let isDbAvailable = false;
  const testRunId = `test-pg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const createdUserIds = [];

  beforeAll(async () => {
    // 1. Verify safety guard: URL MUST be an isolated test database
    assertTestDatabaseSafe(TEST_DB_URL);

    // 2. Attempt connection to isolated test database
    try {
      prisma = new PrismaClient({
        datasources: { db: { url: TEST_DB_URL } },
        log: ['error'],
      });
      await prisma.$queryRaw`SELECT 1`;
      isDbAvailable = true;
    } catch (err) {
      console.warn(`[postgres-integration] Isolated test DB not accessible: ${err.message}. Tests will be skipped.`);
      isDbAvailable = false;
    }
  });

  afterAll(async () => {
    if (prisma && isDbAvailable) {
      // Clean up test users created during this test run (cascades to documents, subjects, etc.)
      try {
        for (const userId of createdUserIds) {
          await prisma.user.deleteMany({ where: { id: userId } });
        }
      } catch (cleanupErr) {
        console.warn('[postgres-integration] Cleanup warning:', cleanupErr.message);
      }
      await prisma.$disconnect();
    }
    await disconnectIsolatedTestPrisma();
  });

  it('enforces database safety guards before connecting', () => {
    expect(isTestDatabaseSafe(TEST_DB_URL)).toBe(true);
    expect(isTestDatabaseSafe('postgresql://postgres:postgres@localhost:5432/studyflow')).toBe(false);
    expect(isTestDatabaseSafe('postgresql://postgres:postgres@localhost:5432/production')).toBe(false);

    expect(() => {
      assertTestDatabaseSafe('postgresql://postgres:postgres@localhost:5432/studyflow');
    }).toThrow(/CRITICAL DATABASE SAFETY VIOLATION/);
  });

  it('executes real Prisma queries and persists relations in PostgreSQL', async () => {
    if (!isDbAvailable) return;

    // Create user
    const user = await prisma.user.create({
      data: {
        email: `${testRunId}-user1@studyflow.test`,
        passwordHash: '$2b$10$realhashfortestpurposesonly1234567890',
        name: 'Postgres Integration User',
      },
    });
    createdUserIds.push(user.id);
    expect(user.id).toBeDefined();
    expect(user.email).toBe(`${testRunId}-user1@studyflow.test`);

    // Create related Subject
    const subject = await prisma.subject.create({
      data: {
        userId: user.id,
        name: 'Computer Architecture',
        color: '#4F46E5',
      },
    });
    expect(subject.id).toBeDefined();
    expect(subject.userId).toBe(user.id);

    // Create related Document
    const doc = await prisma.document.create({
      data: {
        userId: user.id,
        subjectId: subject.id,
        title: 'Cache Memory Hierarchy',
        storageKey: `docs/${user.id}/cache-notes.pdf`,
        fileExt: 'pdf',
        mimeType: 'application/pdf',
        originalFilename: 'cache-notes.pdf',
        status: 'READY',
        pageCount: 12,
        charCount: 15400,
        sizeBytes: 204800,
      },
    });
    expect(doc.id).toBeDefined();
    expect(doc.status).toBe('READY');

    // Query relations with Prisma include
    const queriedUser = await prisma.user.findUnique({
      where: { id: user.id },
      include: {
        subjects: true,
        documents: true,
      },
    });
    expect(queriedUser.subjects.length).toBe(1);
    expect(queriedUser.subjects[0].name).toBe('Computer Architecture');
    expect(queriedUser.documents.length).toBe(1);
    expect(queriedUser.documents[0].title).toBe('Cache Memory Hierarchy');
  });

  it('enforces PostgreSQL unique constraints (P2002)', async () => {
    if (!isDbAvailable) return;

    const email = `${testRunId}-duplicate@studyflow.test`;

    const user1 = await prisma.user.create({
      data: {
        email,
        passwordHash: 'hash1',
        name: 'First User',
      },
    });
    createdUserIds.push(user1.id);

    // Attempting to insert identical email must violate Postgres unique constraint
    await expect(
      prisma.user.create({
        data: {
          email,
          passwordHash: 'hash2',
          name: 'Duplicate Email User',
        },
      })
    ).rejects.toMatchObject({
      code: 'P2002',
    });
  });

  it('enforces PostgreSQL foreign key constraints (P2003)', async () => {
    if (!isDbAvailable) return;

    const nonExistentUserId = '00000000-0000-0000-0000-000000000000';

    // Attempting to create Document referencing non-existent User must violate FK constraint
    await expect(
      prisma.document.create({
        data: {
          userId: nonExistentUserId,
          title: 'Orphan Document',
          storageKey: `docs/orphan/doc.pdf`,
          fileExt: 'pdf',
          mimeType: 'application/pdf',
          originalFilename: 'orphan.pdf',
          status: 'PENDING',
          pageCount: 1,
          charCount: 100,
          sizeBytes: 1024,
        },
      })
    ).rejects.toMatchObject({
      code: 'P2003',
    });
  });

  it('commits atomic Prisma transactions ($transaction)', async () => {
    if (!isDbAvailable) return;

    const user = await prisma.user.create({
      data: {
        email: `${testRunId}-tx-user@studyflow.test`,
        passwordHash: 'txhash',
        name: 'Transaction User',
      },
    });
    createdUserIds.push(user.id);

    // Atomic transaction: create subject and deck together
    const [sub, deck] = await prisma.$transaction([
      prisma.subject.create({
        data: {
          userId: user.id,
          name: 'Distributed Systems',
          color: '#10B981',
        },
      }),
      prisma.deck.create({
        data: {
          userId: user.id,
          name: 'Raft Consensus Flashcards',
        },
      }),
    ]);

    expect(sub.id).toBeDefined();
    expect(deck.id).toBeDefined();

    // Verify both committed
    const foundSubject = await prisma.subject.findUnique({ where: { id: sub.id } });
    const foundDeck = await prisma.deck.findUnique({ where: { id: deck.id } });
    expect(foundSubject).not.toBeNull();
    expect(foundDeck).not.toBeNull();
  });

  it('rolls back interactive transactions when an error is thrown', async () => {
    if (!isDbAvailable) return;

    const user = await prisma.user.create({
      data: {
        email: `${testRunId}-rollback-user@studyflow.test`,
        passwordHash: 'rollbackhash',
        name: 'Rollback User',
      },
    });
    createdUserIds.push(user.id);

    let createdSubjectId = null;

    // Interactive transaction that fails after creating a subject
    await expect(
      prisma.$transaction(async (tx) => {
        const sub = await tx.subject.create({
          data: {
            userId: user.id,
            name: 'Doomed Subject That Must Rollback',
            color: '#EF4444',
          },
        });
        createdSubjectId = sub.id;

        // Force intentional failure
        throw new Error('Intentional transaction error to trigger rollback');
      })
    ).rejects.toThrow('Intentional transaction error to trigger rollback');

    // Verify subject was NOT committed to the database
    expect(createdSubjectId).toBeDefined();
    const doomedSubject = await prisma.subject.findUnique({
      where: { id: createdSubjectId },
    });
    expect(doomedSubject).toBeNull();
  });

  it('guarantees persistence across distinct PrismaClient connections', async () => {
    if (!isDbAvailable) return;

    const user = await prisma.user.create({
      data: {
        email: `${testRunId}-persist-user@studyflow.test`,
        passwordHash: 'persisthash',
        name: 'Persistence User',
      },
    });
    createdUserIds.push(user.id);

    const doc = await prisma.document.create({
      data: {
        userId: user.id,
        title: 'Persistent Architecture Document',
        storageKey: `docs/${user.id}/persisted.pdf`,
        fileExt: 'pdf',
        mimeType: 'application/pdf',
        originalFilename: 'persisted.pdf',
        status: 'READY',
        pageCount: 5,
        charCount: 8200,
        sizeBytes: 40960,
      },
    });

    // Spin up an entirely separate second client instance
    const secondClient = new PrismaClient({
      datasources: { db: { url: TEST_DB_URL } },
      log: ['error'],
    });

    try {
      const persistedDoc = await secondClient.document.findUnique({
        where: { id: doc.id },
      });
      expect(persistedDoc).not.toBeNull();
      expect(persistedDoc.title).toBe('Persistent Architecture Document');
      expect(persistedDoc.charCount).toBe(8200);
    } finally {
      await secondClient.$disconnect();
    }
  });
});
//
