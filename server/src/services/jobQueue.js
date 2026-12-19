import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { generateSummary } from './ai/tasks.js';
import { generateFlashcards } from './ai/flashcards.js';
import { generateQuiz } from './ai/quiz.js';
import { runStudyGuideGeneration } from './studyGuide.js';
import { generateModelPaper } from './ai/modelPaper.js';
import { prepareDocumentMarkdown } from './markdownPrep.js';
import { notFound, forbidden } from '../errors.js';
import { publishJobEvent, sanitizeProgressForStream } from './jobStream.js';
import { isVercel, registerBackgroundTask } from '../lib/serverless.js';
import { scrubProviderSecrets } from './ai/provider.js';

const SENSITIVE_JOB_PARAM_KEY = /^(aiApiKeyEncrypted|apiKeyEncrypted|apiKey|password|passwordHash|secret|token|authorization)$/i;

function sanitizeJobValue(value, seen = new WeakSet()) {
  if (value == null || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  if (seen.has(value)) return undefined;
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeJobValue(item, seen));
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_JOB_PARAM_KEY.test(key) || /encrypted$/i.test(key)) continue;
    out[key] = sanitizeJobValue(val, seen);
  }
  return out;
}

/**
 * Centralized public serializer for client-facing GenerationJob payloads.
 * Strips encrypted credentials (e.g. `params.aiApiKeyEncrypted`) and any nested
 * sensitive fields while keeping status, progress, result, and non-secret metadata.
 */
export function publicJob(job) {
  if (!job) return job;
  const copy = { ...job };
  if ('params' in copy && copy.params != null && typeof copy.params === 'object') {
    copy.params = sanitizeJobValue(copy.params);
  }
  if ('progress' in copy && copy.progress != null && typeof copy.progress === 'object') {
    copy.progress = sanitizeProgressForStream(copy.progress);
  }
  if (typeof copy.error === 'string') {
    copy.error = scrubProviderSecrets(copy.error);
  }
  return copy;
}

const MAX_CONCURRENT_JOBS = 2;
let activeWorkers = 0;
// OCR is heavy on the CPU, so one document is read at a time. This also keeps
// a slot free for AI generation while a long scan is processed.
const DOCUMENT_JOB = 'DOCUMENT_PROCESSING';
let documentJobActive = false;
let workerScheduled = false;

// In-memory registry of active abort controllers for explicit cancellation
const activeJobControllers = new Map();

// Progress throttle state: jobId -> timestamp, jobId -> stage
const lastProgressUpdate = new Map();
const lastProgressStage = new Map();

/**
 * Throttle progress writes to the database so rapid loops don't overwhelm PostgreSQL.
 * If stage changes, write immediately so transitions are never dropped.
 */
async function updateJobProgress(jobId, progress, force = false) {
  publishJobEvent(jobId, 'job_progress', progress);

  const now = Date.now();
  const last = lastProgressUpdate.get(jobId) || 0;
  const lastStage = lastProgressStage.get(jobId);
  const stageChanged = progress?.stage && progress.stage !== lastStage;

  if (!force && !stageChanged && now - last < 400) return;

  lastProgressUpdate.set(jobId, now);
  if (progress?.stage) {
    lastProgressStage.set(jobId, progress.stage);
  }

  try {
    await prisma.generationJob.updateMany({
      where: { id: jobId, status: 'RUNNING' },
      data: { progress },
    });
  } catch (err) {
    logger.warn('Failed to update job progress in database', { jobId, error: err.message });
  }
}

/**
 * Strict checkpoint persistence for operations that must confirm durability
 * before publishing item-completion events (`card_completed`, `question_completed`).
 * Never swallows DB errors and only emits `job_progress` AFTER the DB write succeeds.
 */
export async function persistJobCheckpoint(jobId, progress) {
  const claim = await prisma.generationJob.updateMany({
    where: { id: jobId, status: 'RUNNING' },
    data: { progress },
  });
  if (!claim || claim.count === 0) {
    const current = await prisma.generationJob.findUnique({
      where: { id: jobId },
      select: { status: true },
    });
    if (!current) {
      const err = new Error('Generation job no longer exists');
      err.kind = 'stale_job';
      throw err;
    }
    if (current.status === 'CANCELLED') {
      const err = new Error('Generation cancelled by user');
      err.kind = 'cancelled';
      throw err;
    }
    const err = new Error(`Generation job is no longer running (status: ${current.status})`);
    err.kind = 'not_running';
    err.jobStatus = current.status;
    throw err;
  }
  lastProgressUpdate.set(jobId, Date.now());
  if (progress?.stage) {
    lastProgressStage.set(jobId, progress.stage);
  }
  publishJobEvent(jobId, 'job_progress', progress);
  return claim;
}

/**
 * Execute an individual job using its appropriate service.
 */
async function executeJob(job, signal) {
  const { id: jobId, userId, documentId, type, params } = job;
  const onProgress = (p) => updateJobProgress(jobId, p);
  const onCheckpoint = (p) => persistJobCheckpoint(jobId, p);

  const queueWaitMs =
    job.startedAt && job.createdAt
      ? Math.max(0, new Date(job.startedAt).getTime() - new Date(job.createdAt).getTime())
      : 0;
  const executionStart = Date.now();

  logger.info('Starting background generation job', { jobId, userId, documentId, type });

  try {
    let result = null;
    let timing = null;

    if (type === 'SUMMARY_COMPACT' || type === 'SUMMARY_DETAILED') {
      const kind = type === 'SUMMARY_COMPACT' ? 'COMPACT' : 'DETAILED';
      const summary = await generateSummary({
        userId,
        documentId,
        kind,
        onProgress,
        signal,
        jobId,
      });
      result = { summaryId: summary.id, kind: summary.kind };
      timing = {
        ...summary.timing,
        queueWaitMs,
        totalJobDurationMs: Date.now() - executionStart + queueWaitMs,
      };
    } else if (type === 'FLASHCARDS') {
      const deck = await generateFlashcards({
        userId,
        documentId,
        cardCount: params?.cardCount,
        deckName: params?.name,
        onProgress,
        onCheckpoint,
        signal,
        jobId,
      });
      result = { deckId: deck.id, cardCount: deck.cards?.length ?? 0, requested: deck.requested ?? null };
      timing = {
        ...deck.timing,
        queueWaitMs,
        totalJobDurationMs: Date.now() - executionStart + queueWaitMs,
      };
    } else if (type === 'QUIZ') {
      const quiz = await generateQuiz({
        userId,
        documentId,
        questionCount: params?.questionCount,
        title: params?.title,
        onProgress,
        onCheckpoint,
        signal,
        jobId,
      });
      result = { quizId: quiz.id, questionCount: quiz.questions?.length ?? 0, requested: quiz.requested ?? null };
      timing = {
        ...quiz.timing,
        queueWaitMs,
        totalJobDurationMs: Date.now() - executionStart + queueWaitMs,
      };
    } else if (type === 'STUDY_GUIDE') {
      // Ensure the Markdown representation exists (cached, local, no AI)
      await prepareDocumentMarkdown(documentId);
      const guide = await prisma.studyGuide.findUnique({ where: { documentId } });
      if (!guide) throw new Error('Study guide row missing — create it via the study-guide endpoint first');
      await prisma.studyGuide.update({ where: { id: guide.id }, data: { status: 'GENERATING', errorMessage: null } });
      const { resolveAiConfig } = await import('./ai/config.js');
      const resolved = await resolveAiConfig(userId, { jobId });
      const guideResult = await runStudyGuideGeneration({ guide, cfg: resolved, onProgress, signal, jobId });
      result = { guideId: guide.id };
      timing = {
        ...guideResult?.timing,
        queueWaitMs,
        totalJobDurationMs: Date.now() - executionStart + queueWaitMs,
      };
    } else if (type === 'MODEL_PAPER') {
      await prepareDocumentMarkdown(documentId);
      const paperResult = await generateModelPaper({
        userId,
        documentId,
        blueprintId: params?.blueprintId,
        paperNumber: params?.paperNumber || 1,
        options: params?.options || {},
        onProgress,
        signal,
        jobId,
      });
      result = { paperId: paperResult.id, questionCount: paperResult.questions?.length ?? 0 };
      timing = {
        ...paperResult?.timing,
        queueWaitMs,
        totalJobDurationMs: Date.now() - executionStart + queueWaitMs,
      };
    } else if (type === DOCUMENT_JOB) {
      const { runDocumentJob } = await import('./documents.js');
      result = await runDocumentJob(documentId, { onProgress, signal });
      timing = { queueWaitMs, totalJobDurationMs: Date.now() - executionStart + queueWaitMs };
    } else {
      throw new Error(`Unsupported job type: ${type}`);
    }

    if (signal?.aborted) {
      throw new Error('Generation cancelled by user');
    }

    // Fenced completion: atomically transition from RUNNING to COMPLETED.
    // If the job was cancelled or retried concurrently, this update will match
    // 0 rows, preventing a late worker from overwriting the newer/cancelled status.
    const completeClaim = await prisma.generationJob.updateMany({
      where: { id: jobId, status: 'RUNNING' },
      data: {
        status: 'COMPLETED',
        result,
        progress: { stage: 'Complete', percent: 100, timing },
        completedAt: new Date(),
      },
    });

    if (completeClaim.count > 0) {
      logger.info('Background generation job completed successfully', { jobId, type });
      publishJobEvent(jobId, 'job_completed', { result, timing });
    } else {
      logger.warn('Job was no longer in RUNNING state upon completion; stale worker fenced', { jobId, type });
    }
  } catch (err) {
    if (err?.kind === 'stale_job' || err?.kind === 'not_running') {
      logger.warn('Job checkpoint rejected because job is no longer running; stale worker fenced', {
        jobId,
        type,
        kind: err.kind,
        status: err.jobStatus ?? null,
      });
      return;
    }

    const isCancelled = signal?.aborted || err?.kind === 'cancelled' || err?.message === 'Generation cancelled by user';
    const finalStatus = isCancelled ? 'CANCELLED' : 'FAILED';
    const cleanError = isCancelled
      ? 'Generation cancelled by user'
      : scrubProviderSecrets(err.message || 'Generation failed');

    logger.warn('Background generation job ended with failure or cancellation', {
      jobId,
      type,
      status: finalStatus,
      error: cleanError,
    });

    publishJobEvent(jobId, isCancelled ? 'job_cancelled' : 'job_failed', { error: cleanError });

    // Fenced terminal update: only update if still RUNNING.
    // If user cancelled, or job was restarted, don't overwrite with a stale failure.
    await prisma.generationJob.updateMany({
      where: { id: jobId, status: 'RUNNING' },
      data: {
        status: finalStatus,
        error: cleanError,
        completedAt: new Date(),
      },
    }).catch((dbErr) => {
      logger.error('Failed to update job failure status', { jobId, error: dbErr.message });
    });
  } finally {
    lastProgressUpdate.delete(jobId);
    lastProgressStage.delete(jobId);
  }
}

/**
 * Worker loop: picks up queued jobs and processes them with bounded concurrency.
 */
export async function processNextJob({ waitForCompletion = false } = {}) {
  if (activeWorkers >= MAX_CONCURRENT_JOBS) {
    return;
  }

  // Find oldest queued job
  let nextJob = null;
  try {
    nextJob = await prisma.generationJob.findFirst({
      where: { status: 'QUEUED', ...(documentJobActive ? { type: { not: DOCUMENT_JOB } } : {}) },
      orderBy: { createdAt: 'asc' },
    });
  } catch (err) {
    logger.error('Error fetching next queued job', { error: err.message });
    return;
  }

  if (!nextJob) {
    return;
  }

  const isDocumentJob = nextJob.type === DOCUMENT_JOB;
  if (isDocumentJob) {
    if (documentJobActive) return; // another lookup got here first
    documentJobActive = true;
  }

  // Atomic reservation: update status to RUNNING only if still QUEUED
  let claim;
  try {
    claim = await prisma.generationJob.updateMany({
      where: { id: nextJob.id, status: 'QUEUED' },
      data: { status: 'RUNNING', startedAt: new Date() },
    });
  } catch (err) {
    if (isDocumentJob) documentJobActive = false;
    throw err;
  }

  if (claim.count === 0) {
    if (isDocumentJob) documentJobActive = false;
    // Another worker claimed it or it was cancelled concurrently
    return;
  }

  activeWorkers++;
  const controller = new AbortController();
  activeJobControllers.set(nextJob.id, controller);

  // Execute asynchronously so worker loop doesn't block
  const runPromise = (async () => {
    try {
      await executeJob(nextJob, controller.signal);
    } catch (err) {
      logger.error('Unhandled error in worker execution', { jobId: nextJob.id, error: err.message });
    } finally {
      activeJobControllers.delete(nextJob.id);
      activeWorkers--;
      if (isDocumentJob) documentJobActive = false;
      if (!isVercel()) triggerWorker();
    }
  })();

  if (waitForCompletion) {
    await runPromise;
  } else if (activeWorkers < MAX_CONCURRENT_JOBS) {
    // If there's still concurrency capacity, check for more queued jobs immediately
    triggerWorker();
  }
}

export function triggerWorker() {
  if (workerScheduled) return;
  workerScheduled = true;
  setImmediate(async () => {
    workerScheduled = false;
    await processNextJob();
  });
}

/**
 * Enqueue a generation job, or return an existing active job (idempotent).
 */
export async function enqueueJob({ userId, documentId, type, params = {} }) {
  // Check for an existing active job for the same resource to avoid duplicate generation
  const existing = await prisma.generationJob.findFirst({
    where: {
      userId,
      documentId: documentId || null,
      type,
      status: { in: ['QUEUED', 'RUNNING'] },
    },
    include: {
      document: { select: { id: true, title: true } },
    },
    orderBy: { createdAt: 'desc' },
  });

  if (existing) {
    if (isVercel()) {
      registerBackgroundTask(processNextJob({ waitForCompletion: true }));
    } else {
      triggerWorker();
    }
    return publicJob(existing);
  }

  // Snapshot active AI configuration onto job params to isolate running jobs from configuration changes
  let aiConfigParams = {};
  if (type !== DOCUMENT_JOB) try {
    const { resolveAiConfig } = await import('./ai/config.js');
    const aiCfg = await resolveAiConfig(userId);
    if (aiCfg) {
      aiConfigParams = {
        aiProfileId: aiCfg.profileId || null,
        aiProfileVersion: aiCfg.profileVersion || 1,
        aiConfigSnapshot: {
          provider: aiCfg.provider,
          model: aiCfg.model,
          baseUrl: aiCfg.baseUrl || null,
          isLocal: Boolean(aiCfg.isLocal),
          contextLimit: aiCfg.contextLimit || null,
          outputLimit: aiCfg.outputLimit || null,
          isReasoning: Boolean(aiCfg.isReasoning),
          reasoningEffort: aiCfg.reasoningEffort || null,
        },
        aiApiKeyEncrypted: aiCfg.apiKeyEncrypted || null,
      };
    }
  } catch {
    // If not configured yet, enqueue without snapshot
  }

  const job = await prisma.generationJob.create({
    data: {
      userId,
      documentId: documentId || null,
      type,
      params: {
        ...params,
        ...aiConfigParams,
      },
      status: 'QUEUED',
      progress: { stage: 'Queued for processing', percent: 0 },
    },
    include: {
      document: { select: { id: true, title: true } },
    },
  });

  if (isVercel()) {
    registerBackgroundTask(processNextJob({ waitForCompletion: true }));
  } else {
    triggerWorker();
  }
  return publicJob(job);
}

/**
 * Get job by ID with ownership enforcement.
 */
export async function getJob(jobId, userId) {
  const job = await prisma.generationJob.findUnique({
    where: { id: jobId },
    include: {
      document: { select: { id: true, title: true } },
    },
  });

  if (!job) throw notFound('Job not found');
  if (job.userId !== userId) throw forbidden('You do not have access to this job');

  return publicJob(job);
}

/**
 * List jobs for a user with optional filters.
 */
export async function listJobs(userId, { documentId, type, activeOnly = false, limit = 20 } = {}) {
  const where = {
    userId,
    ...(documentId ? { documentId } : {}),
    ...(type ? { type } : {}),
    ...(activeOnly ? { status: { in: ['QUEUED', 'RUNNING'] } } : {}),
  };

  const jobs = await prisma.generationJob.findMany({
    where,
    include: {
      document: { select: { id: true, title: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });

  return jobs.map(publicJob);
}

/**
 * Explicitly cancel a job with ownership enforcement.
 */
export async function cancelJob(jobId, userId) {
  const job = await prisma.generationJob.findUnique({
    where: { id: jobId },
  });

  if (!job) throw notFound('Job not found');
  if (job.userId !== userId) throw forbidden('You do not have access to this job');

  if (job.status === 'COMPLETED' || job.status === 'FAILED' || job.status === 'CANCELLED') {
    return publicJob(job);
  }

  // Atomically claim cancellation so a concurrent worker completion (RUNNING -> COMPLETED)
  // can never be overwritten back to CANCELLED.
  const claim = await prisma.generationJob.updateMany({
    where: { id: jobId, userId, status: { in: ['QUEUED', 'RUNNING'] } },
    data: {
      status: 'CANCELLED',
      error: 'Cancelled by user',
      completedAt: new Date(),
    },
  });

  if (claim.count === 0) {
    const latest = await prisma.generationJob.findUnique({
      where: { id: jobId },
      include: { document: { select: { id: true, title: true } } },
    });
    return publicJob(latest ?? job);
  }

  // Abort running AI request only after winning the cancel transition
  const controller = activeJobControllers.get(jobId);
  if (controller) {
    controller.abort();
    activeJobControllers.delete(jobId);
  }

  // A document cancelled while still queued would otherwise wait forever
  if (job.type === DOCUMENT_JOB && job.status === 'QUEUED') {
    await prisma.document.updateMany({
      where: { id: job.documentId, status: 'PENDING' },
      data: { status: 'FAILED', errorMessage: 'Processing was cancelled' },
    });
  }

  publishJobEvent(jobId, 'job_cancelled', { error: 'Cancelled by user' });

  const updated = await prisma.generationJob.findUnique({
    where: { id: jobId },
    include: { document: { select: { id: true, title: true } } },
  });
  return publicJob(updated ?? { ...job, status: 'CANCELLED', error: 'Cancelled by user' });
}

/**
 * Server restart recovery: safely reconciles dangling RUNNING jobs on startup.
 */
export async function reconcileOnStartup() {
  try {
    const dangling = await prisma.generationJob.findMany({
      where: { status: 'RUNNING' },
    });

    if (dangling.length > 0) {
      logger.info(`Reconciling ${dangling.length} interrupted job(s) from previous process run`);
      for (const job of dangling) {
        await prisma.generationJob.update({
          where: { id: job.id },
          data: {
            status: 'QUEUED',
            progress: {
              stage: 'Resuming after server restart',
              percent: job.progress?.percent ?? 0,
            },
          },
        });
      }
    }

    triggerWorker();
  } catch (err) {
    logger.error('Failed to reconcile jobs on startup', { error: err.message });
  }
}
//
