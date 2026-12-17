import { PrismaClient } from '@prisma/client';

/**
 * Database Safety & Isolation Guard for StudyFlow Test Suites.
 * Strictly prevents automated tests from modifying or wiping the developer's
 * primary development database ("studyflow") or any production database.
 */

export function isTestDatabaseSafe(url) {
  if (!url || typeof url !== 'string') return false;
  // Test database URL must explicitly indicate a test target
  const lower = url.toLowerCase();
  const isDedicatedTestDb = lower.includes('/studyflow_test') || lower.includes('_test') || lower.includes('test_db');
  const isDevDb = lower.includes('/studyflow') && !lower.includes('_test');
  return isDedicatedTestDb && !isDevDb;
}

export function assertTestDatabaseSafe(url) {
  if (!isTestDatabaseSafe(url)) {
    throw new Error(
      `CRITICAL DATABASE SAFETY VIOLATION:\n` +
      `Attempted to run database integration tests against non-test database: "${url || 'undefined'}".\n` +
      `Automated tests must NEVER connect to the development database ("studyflow") or production.\n` +
      `To run live PostgreSQL integration tests, set TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/studyflow_test.`
    );
  }
}

let isolatedClient = null;

export function getIsolatedTestPrisma() {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) {
    return null;
  }
  assertTestDatabaseSafe(testUrl);

  if (!isolatedClient) {
    isolatedClient = new PrismaClient({
      datasources: {
        db: { url: testUrl },
      },
      log: ['error'],
    });
  }
  return isolatedClient;
}

export async function disconnectIsolatedTestPrisma() {
  if (isolatedClient) {
    await isolatedClient.$disconnect();
    isolatedClient = null;
  }
}

//
