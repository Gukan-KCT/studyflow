#!/usr/bin/env node
/**
 * Local development PostgreSQL runner built on embedded-postgres (real native
 * PostgreSQL binaries). Intended for machines without Docker: `npm run dev:db`
 * starts a persistent server on port 5432 with data in ./.local-pg.
 * Docker Compose or any external PostgreSQL works identically — just point
 * DATABASE_URL at it and skip this script.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.PG_DATA_DIR || path.join(root, '.local-pg', 'data');
const port = Number(process.env.PG_PORT || 5432);
const dbName = process.env.PG_DATABASE || 'studyflow';
const command = process.argv[2] || 'start';

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port,
  persistent: true,
  // UTF8 cluster regardless of the host locale (Windows defaults to WIN1252,
  // which cannot store the text-heavy content this app manages).
  initdbFlags: ['--encoding=UTF8', '--locale=C'],
});

if (command === 'stop') {
  try {
    await pg.stop();
    console.log(`[db] PostgreSQL stopped (port ${port})`);
  } catch (err) {
    console.error(`[db] Stop failed: ${err.message}`);
    process.exit(1);
  }
} else if (command === 'start') {
  mkdirSync(path.dirname(dataDir), { recursive: true });
  // initdb refuses non-empty directories; only initialise a fresh cluster.
  let hasCluster = false;
  try {
    hasCluster = readdirSync(dataDir).some((f) => f.startsWith('PG_VERSION') || f === 'global');
  } catch {
    hasCluster = false;
  }
  if (!hasCluster) await pg.initialise();
  await pg.start();
  try {
    await pg.createDatabase(dbName);
    console.log(`[db] Database "${dbName}" created`);
  } catch (err) {
    if (!/already exists/i.test(String(err?.message))) throw err;
  }
  console.log(`[db] PostgreSQL ready — postgres:postgres@localhost:${port}/${dbName}`);
  // Keep the foreground process alive so npm/concurrently owns the server lifecycle.
  setInterval(() => {}, 1 << 30);
} else {
  console.error('Usage: node scripts/db.mjs [start|stop]');
  process.exit(1);
}

//
//
