import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// Load the repo-root .env (single configuration file for the whole project).
// Existing environment variables always win; missing file is fine in prod,
// where real env vars / secret managers are used instead.
try {
  process.loadEnvFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.env'));
} catch {
  /* no .env — rely on real environment */
}

const isVercel = process.env.VERCEL === '1';
const vercelHost = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
const defaultAppUrl = vercelHost ? `https://${vercelHost}` : 'http://localhost:5173';
const defaultStoragePath = isVercel ? '/tmp/studyflow-storage' : './storage';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  APP_URL: z.string().url().default(defaultAppUrl),
  JWT_SECRET: z.string().min(16).optional(),
  APP_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'APP_ENCRYPTION_KEY must be 64 hex chars').optional(),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_PATH: z.string().default(defaultStoragePath),
  S3_ENDPOINT: z.string().optional().default(''),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().optional().default(''),
  S3_ACCESS_KEY_ID: z.string().optional().default(''),
  S3_SECRET_ACCESS_KEY: z.string().optional().default(''),
  MAX_UPLOAD_MB: z.coerce.number().int().positive().max(100).default(25),
  AI_PROVIDER: z.string().optional().default(''),
  AI_API_KEY: z.string().optional().default(''),
  AI_MODEL: z.string().optional().default(''),
  AI_BASE_URL: z.string().optional().default(''),
  // Outgoing email (password reset links). Leave SMTP_HOST empty in development to
  // write emails to <STORAGE_LOCAL_PATH>/dev-mail instead of sending them.
  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: z.enum(['true', 'false']).optional(),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  MAIL_FROM: z.string().optional().default(''),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(30),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  const details = parsed.error.issues.map((i) => `  - ${i.path.join('.') || 'env'}: ${i.message}`).join('\n');
  console.error(`Invalid environment configuration:\n${details}`);
  process.exit(1);
}

const env = parsed.data;
const isProd = env.NODE_ENV === 'production';
const isTest = env.NODE_ENV === 'test';

if (isProd) {
  const missing = [];
  if (!env.JWT_SECRET) missing.push('JWT_SECRET');
  if (!env.APP_ENCRYPTION_KEY) missing.push('APP_ENCRYPTION_KEY');
  if (missing.length > 0) {
    console.error(`Refusing to start in production without: ${missing.join(', ')}`);
    process.exit(1);
  }
}

export const config = {
  env: env.NODE_ENV,
  isProd,
  isTest,
  port: env.PORT,
  appUrl: env.APP_URL,
  databaseUrl: env.DATABASE_URL,

  // In non-production, missing secrets fall back to ephemeral values so the app
  // boots for local development (sessions/encrypted keys reset on restart).
  jwtSecret: env.JWT_SECRET ?? (isProd ? undefined : randomBytes(48).toString('hex')),
  encryptionKey:
    env.APP_ENCRYPTION_KEY ?? (isProd ? undefined : randomBytes(32).toString('hex')),
  ephemeralSecrets: !env.JWT_SECRET || !env.APP_ENCRYPTION_KEY,

  storage: {
    driver: env.STORAGE_DRIVER,
    localPath: env.STORAGE_LOCAL_PATH,
    s3: {
      endpoint: env.S3_ENDPOINT || undefined,
      region: env.S3_REGION,
      bucket: env.S3_BUCKET,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  },
  maxUploadBytes: env.MAX_UPLOAD_MB * 1024 * 1024,

  mail: {
    host: env.SMTP_HOST || undefined,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : env.SMTP_PORT === 465,
    user: env.SMTP_USER || undefined,
    pass: env.SMTP_PASS || undefined,
    from: env.MAIL_FROM || 'StudyFlow <no-reply@studyflow.local>',
  },
  passwordResetTtlMs: env.PASSWORD_RESET_TTL_MINUTES * 60_000,

  aiDefaults: {
    provider: env.AI_PROVIDER || undefined,
    apiKey: env.AI_API_KEY || undefined,
    model: env.AI_MODEL || undefined,
    baseUrl: env.AI_BASE_URL || undefined,
  },
};

if (!isProd && !isTest && config.ephemeralSecrets) {
  console.warn(
    '[config] JWT_SECRET / APP_ENCRYPTION_KEY not set — using ephemeral dev secrets. ' +
      'Sessions and stored AI keys will not survive restarts. Set them in .env for stable local use.'
  );
}
//
