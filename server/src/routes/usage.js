import { Router } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { PRICING_META } from '../services/ai/pricing.js';

export const usageRouter = Router();
usageRouter.use(attachUser, requireAuth);

/**
 * Usage analytics over the AiUsageLog table. All endpoints validate filters,
 * scope to the owner, and aggregate in SQL — no full-table reads into JS.
 */

const FilterSchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  provider: z.string().trim().max(40).optional(),
  model: z.string().trim().max(120).optional(),
  feature: z.string().trim().max(40).optional(),
  status: z.enum(['success', 'error']).optional(),
});

function defaultRange() {
  const to = new Date();
  const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
  return { from, to };
}

/** Build the shared WHERE fragment (owner + filters) as Prisma.sql. */
function whereSql(userId, f) {
  const { from, to } = defaultRange();
  const fromDate = f.from ? new Date(f.from) : from;
  const toDate = f.to ? new Date(f.to) : to;
  // Explicit casts: pg sends parameters as text and createdAt is timestamp
  // (without tz) — without casts Postgres rejects text >= timestamp.
  return Prisma.sql`"userId" = ${userId}::uuid AND "createdAt" >= ${fromDate.toISOString()}::timestamp AND "createdAt" <= ${toDate.toISOString()}::timestamp${
    f.provider ? Prisma.sql` AND "provider" = ${f.provider}` : Prisma.empty
  }${f.model ? Prisma.sql` AND "model" = ${f.model}` : Prisma.empty}${
    f.feature ? Prisma.sql` AND "feature" = ${f.feature}` : Prisma.empty
  }${f.status ? Prisma.sql` AND "status" = ${f.status}` : Prisma.empty}`;
}

usageRouter.get('/usage/overview', async (req, res, next) => {
  try {
    const f = FilterSchema.parse(req.query);
    const where = whereSql(req.user.id, f);
    const [totals] = await prisma.$queryRaw`
      SELECT count(*)::int                                                                      AS requests,
             count(*) FILTER (WHERE "status" = 'success')::int                                  AS success,
             count(*) FILTER (WHERE "status" = 'error')::int                                    AS errors,
             count(*) FILTER (WHERE "errorKind" = 'cancelled')::int                             AS cancelled,
             count(*) FILTER (WHERE "status" = 'error' AND COALESCE("errorKind", '') <> 'cancelled')::int AS "failedNonCancelled",
             sum("inputTokens")::int                                                            AS "inputTokens",
             sum("outputTokens")::int                                                           AS "outputTokens",
             sum("totalTokens")::int                                                            AS "totalTokens",
             sum("cachedTokens")::int                                                           AS "cachedTokens",
             sum("reasoningTokens")::int                                                        AS "reasoningTokens",
             round(avg("latencyMs"))::int                                                       AS "avgLatencyMs",
             round(avg("ttftMs"))::int                                                          AS "avgTtftMs",
             round(avg("queueWaitMs"))::int                                                     AS "avgQueueWaitMs",
             count(*) FILTER (WHERE "costUsd" IS NULL)::int                                     AS "unpricedRequests",
             sum("costUsd")                                                                     AS "costUsd"
        FROM "AiUsageLog"
       WHERE ${where}`;
    res.json({
      overview: {
        requests: totals?.requests ?? 0,
        success: totals?.success ?? 0,
        errors: totals?.errors ?? 0,
        cancelled: totals?.cancelled ?? 0,
        failedNonCancelled: totals?.failedNonCancelled ?? 0,
        inputTokens: totals?.inputTokens ?? null,
        outputTokens: totals?.outputTokens ?? null,
        totalTokens: totals?.totalTokens ?? null,
        cachedTokens: totals?.cachedTokens ?? null,
        reasoningTokens: totals?.reasoningTokens ?? null,
        avgLatencyMs: totals?.avgLatencyMs ?? null,
        avgTtftMs: totals?.avgTtftMs ?? null,
        avgQueueWaitMs: totals?.avgQueueWaitMs ?? null,
        unpricedRequests: totals?.unpricedRequests ?? 0,
        // sum() of only-null cost columns is null → cost unavailable
        costUsd: totals?.costUsd != null ? Number(totals.costUsd) : null,
      },
      pricing: PRICING_META,
    });
  } catch (err) {
    next(err);
  }
});

usageRouter.get('/usage/daily', async (req, res, next) => {
  try {
    const f = FilterSchema.parse(req.query);
    const where = whereSql(req.user.id, f);
    const rows = await prisma.$queryRaw`
      SELECT to_char(date_trunc('day', "createdAt"), 'YYYY-MM-DD') AS day,
             count(*)::int                 AS requests,
             sum("inputTokens")::int       AS "inputTokens",
             sum("outputTokens")::int      AS "outputTokens",
             sum("totalTokens")::int       AS "totalTokens"
        FROM "AiUsageLog"
       WHERE ${where}
       GROUP BY 1
       ORDER BY 1`;
    res.json({ daily: rows });
  } catch (err) {
    next(err);
  }
});

const DIMENSIONS = {
  provider: Prisma.sql`"provider"`,
  model: Prisma.sql`"model"`,
  feature: Prisma.sql`"feature"`,
};

usageRouter.get('/usage/breakdown', async (req, res, next) => {
  try {
    const f = FilterSchema.parse(req.query);
    const dim = z.enum(['provider', 'model', 'feature']).default('provider').parse(req.query.dim);
    const where = whereSql(req.user.id, f);
    const rows = await prisma.$queryRaw`
      SELECT ${DIMENSIONS[dim]} AS key,
             count(*)::int                 AS requests,
             count(*) FILTER (WHERE "status" = 'error')::int AS errors,
             count(*) FILTER (WHERE "errorKind" = 'cancelled')::int AS cancelled,
             sum("inputTokens")::int       AS "inputTokens",
             sum("outputTokens")::int      AS "outputTokens",
             sum("totalTokens")::int       AS "totalTokens",
             sum("cachedTokens")::int      AS "cachedTokens",
             sum("reasoningTokens")::int   AS "reasoningTokens",
             round(avg("latencyMs"))::int  AS "avgLatencyMs",
             round(avg("ttftMs"))::int     AS "avgTtftMs",
             round(avg("queueWaitMs"))::int AS "avgQueueWaitMs",
             sum("costUsd")                AS "costUsd"
        FROM "AiUsageLog"
       WHERE ${where}
       GROUP BY 1
       ORDER BY "totalTokens" DESC NULLS LAST, requests DESC`;
    res.json({
      breakdown: rows.map((r) => ({ ...r, costUsd: r.costUsd != null ? Number(r.costUsd) : null })),
    });
  } catch (err) {
    next(err);
  }
});

const HistorySchema = FilterSchema.extend({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

usageRouter.get('/usage/history', async (req, res, next) => {
  try {
    const f = HistorySchema.parse(req.query);
    const where = whereSql(req.user.id, f);
    const offset = (f.page - 1) * f.pageSize;
    const [rows, [countRow]] = await Promise.all([
      prisma.$queryRaw`
        SELECT "id", "createdAt", "provider", "model", "feature", "status", "errorKind",
               "inputTokens", "outputTokens", "totalTokens", "cachedTokens", "reasoningTokens",
               "latencyMs", "queueWaitMs", "ttftMs", "attemptNo", "costUsd", "operationId", "requestId"
          FROM "AiUsageLog"
         WHERE ${where}
         ORDER BY "createdAt" DESC
         LIMIT ${f.pageSize} OFFSET ${offset}`,
      prisma.$queryRaw`SELECT count(*)::int AS total FROM "AiUsageLog" WHERE ${where}`,
    ]);
    res.json({
      records: rows.map((r) => ({ ...r, costUsd: r.costUsd != null ? Number(r.costUsd) : null })),
      total: countRow?.total ?? 0,
      page: f.page,
      pageSize: f.pageSize,
    });
  } catch (err) {
    next(err);
  }
});

function csvEscape(value) {
  if (value == null) return '';
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

usageRouter.get('/usage/export.csv', async (req, res, next) => {
  try {
    const f = HistorySchema.parse({ ...req.query, page: 1, pageSize: 1 });
    const where = whereSql(req.user.id, f);
    const rows = await prisma.$queryRaw`
      SELECT "createdAt", "provider", "model", "feature", "status", "errorKind",
             "inputTokens", "outputTokens", "totalTokens", "cachedTokens", "reasoningTokens",
             "latencyMs", "queueWaitMs", "ttftMs", "attemptNo", "costUsd", "operationId", "requestId"
        FROM "AiUsageLog"
       WHERE ${where}
       ORDER BY "createdAt" DESC
       LIMIT 10000`;
    const header = [
      'timestamp', 'provider', 'model', 'feature', 'status', 'error_kind',
      'input_tokens', 'output_tokens', 'total_tokens', 'cached_tokens', 'reasoning_tokens',
      'latency_ms', 'queue_wait_ms', 'ttft_ms', 'attempt_no', 'cost_usd_estimate', 'operation_id', 'request_id',
    ];
    const lines = [header.join(',')];
    for (const r of rows) {
      lines.push([
        r.createdAt?.toISOString(), r.provider, r.model, r.feature, r.status, r.errorKind,
        r.inputTokens, r.outputTokens, r.totalTokens, r.cachedTokens, r.reasoningTokens,
        r.latencyMs, r.queueWaitMs, r.ttftMs, r.attemptNo, r.costUsd, r.operationId, r.requestId,
      ].map(csvEscape).join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="studyflow-usage-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(lines.join('\r\n'));
  } catch (err) {
    next(err);
  }
});
//
