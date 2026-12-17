import { describe, it, expect } from 'vitest';
import { isTestDatabaseSafe, assertTestDatabaseSafe } from '../helpers/dbIsolation.js';

describe('Integration — Database Safety & Isolation Guards', () => {
  it('identifies dedicated test database URLs as safe', () => {
    expect(isTestDatabaseSafe('postgresql://postgres:postgres@localhost:5432/studyflow_test')).toBe(true);
    expect(isTestDatabaseSafe('postgresql://user:pass@127.0.0.1:5433/my_test_db')).toBe(true);
  });

  it('rejects the development database to prevent accidental data loss', () => {
    // Development database is "studyflow" on port 5432
    expect(isTestDatabaseSafe('postgresql://postgres:postgres@localhost:5432/studyflow')).toBe(false);
    expect(isTestDatabaseSafe('postgresql://postgres:postgres@localhost:5432/production')).toBe(false);
    expect(isTestDatabaseSafe(null)).toBe(false);
    expect(isTestDatabaseSafe('')).toBe(false);
  });

  it('assertTestDatabaseSafe throws critical error on unsafe connection strings', () => {
    expect(() => {
      assertTestDatabaseSafe('postgresql://postgres:postgres@localhost:5432/studyflow');
    }).toThrow(/CRITICAL DATABASE SAFETY VIOLATION/);

    expect(() => {
      assertTestDatabaseSafe('postgresql://postgres:postgres@localhost:5432/production');
    }).toThrow(/CRITICAL DATABASE SAFETY VIOLATION/);

    expect(() => {
      assertTestDatabaseSafe('postgresql://postgres:postgres@localhost:5432/studyflow_test');
    }).not.toThrow();
  });
});

//
