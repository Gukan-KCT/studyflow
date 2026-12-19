import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../errors.js';
import { AiProviderError, scrubProviderSecrets } from '../services/ai/provider.js';
import { wantsSse, initSse, sendSse, startSseHeartbeat } from '../services/ai/sse.js';
import { tutorAnswer } from '../services/ai/tutor.js';

export const chatRouter = Router();
chatRouter.use(attachUser, requireAuth);

const MAX_TUTOR_DURATION_MS = 180_000;
const REQUEST_RETENTION_MS = 10 * 60_000;

function maxTutorRequests() {
  const n = Number(process.env.MAX_TUTOR_REQUESTS);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 500;
}

function maxActiveTutorRequestsPerUser() {
  const n = Number(process.env.MAX_ACTIVE_TUTOR_REQUESTS_PER_USER);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3;
}

/**
 * Detached in-memory registry of active and recently finished Tutor requests.
 * Option A lifecycle: switching tabs, navigating to citations, or closing the
 * SSE connection NEVER cancels upstream generation. Only an explicit
 * `POST /api/chat/cancel` (or max-duration timeout / session delete) aborts.
 *
 * Memory is bounded by `MAX_TUTOR_REQUESTS` (evicting expired or oldest
 * terminal entries only — active RUNNING entries are never evicted).
 */
const tutorRequests = new Map();

function countActiveRequestsForUser(userId) {
  let count = 0;
  for (const entry of tutorRequests.values()) {
    if (entry.userId === userId && entry.status === 'RUNNING') count += 1;
  }
  return count;
}

function deleteRegistryEntry(entry) {
  if (!entry) return;
  if (entry.cleanupTimer) {
    clearTimeout(entry.cleanupTimer);
    entry.cleanupTimer = null;
  }
  if (entry.maxTimer) {
    clearTimeout(entry.maxTimer);
    entry.maxTimer = null;
  }
  tutorRequests.delete(entry.requestId);
}

function pruneTutorRequests(now = Date.now()) {
  const cap = maxTutorRequests();
  // 1. Evict expired terminal entries first
  for (const entry of [...tutorRequests.values()]) {
    if (entry.status !== 'RUNNING') {
      const doneAt = entry.completedAt ?? entry.startedAt ?? 0;
      if (now - doneAt >= REQUEST_RETENTION_MS) {
        deleteRegistryEntry(entry);
      }
    }
  }
  if (tutorRequests.size < cap) return;

  // 2. Evict oldest terminal entries until under cap (NEVER evict RUNNING entries)
  const terminal = [...tutorRequests.values()]
    .filter((e) => e.status !== 'RUNNING')
    .sort((a, b) => (a.completedAt ?? a.startedAt ?? 0) - (b.completedAt ?? b.startedAt ?? 0));
  for (const entry of terminal) {
    if (tutorRequests.size < cap) break;
    deleteRegistryEntry(entry);
  }
}

function activeRequestForSession(userId, sessionId) {
  for (const entry of tutorRequests.values()) {
    if (entry.userId === userId && entry.sessionId === sessionId && entry.status === 'RUNNING') {
      return entry;
    }
  }
  return null;
}

function publicTutorRequest(entry) {
  return {
    requestId: entry.requestId,
    status: entry.status,
    sessionId: entry.sessionId,
    documentId: entry.documentId,
    userMessage: entry.userMessage,
    assistantMessage: entry.assistantMessage,
    text: entry.text,
    error: entry.error,
    telemetry: entry.telemetry,
    startedAt: entry.startedAt,
    completedAt: entry.completedAt,
  };
}

function broadcast(entry, event, payload) {
  for (const res of [...entry.subscribers]) {
    if (!sendSse(res, event, payload)) {
      entry.subscribers.delete(res);
    }
  }
}

function closeSubscribers(entry) {
  for (const res of entry.subscribers) {
    if (!res.writableEnded && !res.destroyed) {
      try { res.end(); } catch {}
    }
  }
  entry.subscribers.clear();
}

function scheduleCleanup(entry) {
  if (entry.maxTimer) {
    clearTimeout(entry.maxTimer);
    entry.maxTimer = null;
  }
  if (entry.cleanupTimer) clearTimeout(entry.cleanupTimer);
  entry.cleanupTimer = setTimeout(() => {
    tutorRequests.delete(entry.requestId);
  }, REQUEST_RETENTION_MS);
  entry.cleanupTimer.unref?.();
}

function attachSubscriber(entry, res) {
  initSse(res);
  const stopHeartbeat = startSseHeartbeat(res);
  entry.subscribers.add(res);

  const onClose = () => {
    stopHeartbeat();
    entry.subscribers.delete(res);
    // Option A: closing the browser stream (tab switch / citation jump / unmount)
    // detaches this viewer ONLY and MUST NOT abort entry.controller.
  };
  res.on('close', onClose);

  // Immediately hydrate current state for late joiners or reconnecting tabs
  sendSse(res, 'status', {
    requestId: entry.requestId,
    phase: entry.status === 'RUNNING' ? (entry.text ? 'streaming' : 'thinking') : entry.status.toLowerCase(),
    sessionId: entry.sessionId,
  });
  sendSse(res, 'start', {
    requestId: entry.requestId,
    sessionId: entry.sessionId,
    userMessage: entry.userMessage,
    ttftMs: entry.telemetry?.ttftMs ?? null,
    queueWaitMs: entry.telemetry?.queueWaitMs ?? null,
  });
  if (entry.text) {
    sendSse(res, 'delta', { requestId: entry.requestId, delta: entry.text });
  }

  if (entry.status === 'COMPLETED') {
    sendSse(res, 'done', {
      requestId: entry.requestId,
      sessionId: entry.sessionId,
      userMessage: entry.userMessage,
      assistantMessage: entry.assistantMessage,
      telemetry: entry.telemetry,
    });
    stopHeartbeat();
    entry.subscribers.delete(res);
    if (!res.writableEnded) res.end();
  } else if (entry.status === 'CANCELLED') {
    sendSse(res, 'cancelled', {
      requestId: entry.requestId,
      sessionId: entry.sessionId,
      userMessage: entry.userMessage,
      assistantMessage: entry.assistantMessage,
      status: 'CANCELLED',
      error: entry.error || 'Cancelled by user',
    });
    stopHeartbeat();
    entry.subscribers.delete(res);
    if (!res.writableEnded) res.end();
  } else if (entry.status === 'FAILED') {
    sendSse(res, 'error', {
      requestId: entry.requestId,
      error: { message: entry.error?.message || 'The tutor could not answer', kind: entry.error?.kind || 'internal' },
    });
    stopHeartbeat();
    entry.subscribers.delete(res);
    if (!res.writableEnded) res.end();
  }
}

async function persistCancellationCleanup(entry) {
  if (entry.cancelPersisted || entry.sessionDeleted) return;
  entry.cancelPersisted = true;
  const partial = entry.text.trim();
  if (partial) {
    try {
      const assistantMessage = await prisma.chatMessage.create({
        data: {
          sessionId: entry.sessionId,
          userId: entry.userId,
          role: 'ASSISTANT',
          content: partial,
          citations: [],
        },
      });
      entry.assistantMessage = assistantMessage;
      await prisma.chatSession.update({ where: { id: entry.sessionId }, data: { updatedAt: new Date() } });
    } catch (err) {
      logger.warn('Failed to persist partial cancelled tutor answer', { requestId: entry.requestId, error: err?.message });
    }
  } else if (entry.userMessage?.id) {
    await prisma.chatMessage.delete({ where: { id: entry.userMessage.id } }).catch(() => {});
  }
}

async function findOwnedSession(req) {
  const session = await prisma.chatSession.findUnique({ where: { id: req.params.id } });
  if (!session || session.userId !== req.user.id) throw notFound('Chat session not found');
  return session;
}

/** Sessions for a document (or all), with message counts. */
chatRouter.get('/chat/sessions', async (req, res, next) => {
  try {
    const { documentId } = z.object({ documentId: z.string().uuid().optional() }).parse(req.query);
    const sessions = await prisma.chatSession.findMany({
      where: { userId: req.user.id, ...(documentId ? { documentId } : {}) },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true, title: true, documentId: true,
        document: { select: { id: true, title: true } },
        createdAt: true, updatedAt: true,
        _count: { select: { messages: true } },
      },
    });
    res.json({ sessions });
  } catch (err) {
    next(err);
  }
});

chatRouter.get('/chat/sessions/:id', async (req, res, next) => {
  try {
    const owned = await findOwnedSession(req);
    const session = await prisma.chatSession.findUnique({
      where: { id: owned.id },
      include: {
        messages: { orderBy: { createdAt: 'asc' } },
        document: { select: { id: true, title: true } },
      },
    });
    const active = activeRequestForSession(req.user.id, owned.id);
    res.json({
      session,
      activeRequest: active
        ? {
            requestId: active.requestId,
            status: active.status,
            userMessage: active.userMessage,
            text: active.text,
            startedAt: active.startedAt,
          }
        : null,
    });
  } catch (err) {
    next(err);
  }
});

chatRouter.delete('/chat/sessions/:id', async (req, res, next) => {
  try {
    const owned = await findOwnedSession(req);
    const active = activeRequestForSession(req.user.id, owned.id);
    if (active) {
      // Flip terminal state AND suppress cancellation persistence before aborting
      // so the deleted session never triggers noisy cleanup writes or recreates messages.
      active.status = 'CANCELLED';
      active.sessionDeleted = true;
      active.cancelPersisted = true;
      active.completedAt = Date.now();
      active.error = 'Session deleted';
      if (active.maxTimer) {
        clearTimeout(active.maxTimer);
        active.maxTimer = null;
      }
      active.controller.abort();
      broadcast(active, 'cancelled', { requestId: active.requestId, status: 'CANCELLED', error: active.error });
      closeSubscribers(active);
      scheduleCleanup(active);
    }
    await prisma.chatSession.delete({ where: { id: owned.id } });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * Retrieve the status or final result of a tutor generation (for restoring UI
 * when returning from another tab or citation link). Owner-scoped.
 */
chatRouter.get('/chat/requests/:requestId', (req, res, next) => {
  try {
    const entry = tutorRequests.get(req.params.requestId);
    if (!entry) throw notFound('Tutor request not found');
    if (entry.userId !== req.user.id) throw forbidden('You do not have access to this request');
    res.json(publicTutorRequest(entry));
  } catch (err) {
    next(err);
  }
});

/**
 * Explicit Stop Generation endpoint (Option A).
 * Only the owner can cancel; idempotent; never overwrites a COMPLETED request.
 */
chatRouter.post('/chat/cancel', async (req, res, next) => {
  try {
    const { requestId } = z.object({ requestId: z.string().trim().min(1).max(120) }).parse(req.body ?? {});
    const entry = tutorRequests.get(requestId);
    if (!entry) throw notFound('Tutor request not found');
    if (entry.userId !== req.user.id) throw forbidden('You do not have access to this request');

    if (entry.status === 'COMPLETED' || entry.status === 'FAILED' || entry.status === 'CANCELLED') {
      return res.json({
        requestId: entry.requestId,
        status: entry.status,
        cancelled: entry.status === 'CANCELLED',
        assistantMessage: entry.assistantMessage,
      });
    }

    // Flip state synchronously before aborting so a late provider resolve can
    // never overwrite CANCELLED with COMPLETED.
    entry.status = 'CANCELLED';
    entry.completedAt = Date.now();
    entry.error = 'Cancelled by user';
    entry.telemetry = {
      ...(entry.telemetry ?? {}),
      latencyMs: entry.completedAt - entry.startedAt,
      cancelled: true,
    };
    if (entry.maxTimer) {
      clearTimeout(entry.maxTimer);
      entry.maxTimer = null;
    }

    entry.controller.abort();
    await persistCancellationCleanup(entry);

    logger.info('tutor request cancelled explicitly', {
      requestId: entry.requestId,
      userId: entry.userId,
      sessionId: entry.sessionId,
      partialChars: entry.text.length,
    });

    broadcast(entry, 'cancelled', {
      requestId: entry.requestId,
      sessionId: entry.sessionId,
      userMessage: entry.userMessage,
      assistantMessage: entry.assistantMessage,
      status: 'CANCELLED',
      error: 'Cancelled by user',
      telemetry: entry.telemetry,
    });
    closeSubscribers(entry);
    scheduleCleanup(entry);

    res.json({
      requestId: entry.requestId,
      status: 'CANCELLED',
      cancelled: true,
      assistantMessage: entry.assistantMessage,
      telemetry: entry.telemetry,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Send a message: creates the session on first message (or uses session from
 * body), retrieves grounded chunks, answers with citations, and persists both
 * messages independently of whether the frontend tab stays mounted (Option A).
 */
chatRouter.post('/chat/messages', aiLimiter, async (req, res, next) => {
  try {
    const data = z
      .object({
        documentId: z.string().uuid(),
        sessionId: z.string().uuid().optional(),
        question: z.string().trim().min(2, 'Ask a question first').max(2000),
        stream: z.boolean().optional(),
        requestId: z.string().trim().min(1).max(120).optional(),
      })
      .parse(req.body ?? {});

    const streaming = wantsSse(req, data);
    const requestId = data.requestId || randomUUID();

    // Idempotent duplicate-request protection
    const existingById = tutorRequests.get(requestId);
    if (existingById) {
      if (existingById.userId !== req.user.id) {
        throw forbidden('You do not have access to this request');
      }
      if (streaming) {
        attachSubscriber(existingById, res);
        return;
      }
      if (existingById.promise) await existingById.promise.catch(() => {});
      if (existingById.status === 'FAILED') {
        throw new AiProviderError(
          existingById.error?.message || 'The tutor could not answer',
          { kind: existingById.error?.kind || 'provider' }
        );
      }
      return res.json({
        requestId: existingById.requestId,
        sessionId: existingById.sessionId,
        userMessage: existingById.userMessage,
        assistantMessage: existingById.assistantMessage,
        status: existingById.status,
      });
    }

    let session;
    if (data.sessionId) {
      const owned = await prisma.chatSession.findUnique({ where: { id: data.sessionId } });
      if (!owned || owned.userId !== req.user.id || owned.documentId !== data.documentId) {
        throw notFound('Chat session not found');
      }
      session = owned;
    } else {
      const doc = await prisma.document.findUnique({ where: { id: data.documentId } });
      if (!doc || doc.userId !== req.user.id) throw notFound('Document not found');
      session = await prisma.chatSession.create({
        data: {
          userId: req.user.id,
          documentId: data.documentId,
          subjectId: doc.subjectId,
          title: data.question.slice(0, 80),
        },
      });
    }

    // Prevent two concurrent overlapping generations in the same session
    const activeInSession = activeRequestForSession(req.user.id, session.id);
    if (activeInSession) {
      throw conflict('Still answering your previous question in this conversation');
    }

    // Enforce bounded per-user active requests and global registry capacity
    if (countActiveRequestsForUser(req.user.id) >= maxActiveTutorRequestsPerUser()) {
      const err = new AppError(429, 'Too many active tutor requests — wait for one to finish or stop it.');
      err.kind = 'rate_limit';
      throw err;
    }
    pruneTutorRequests();
    if (tutorRequests.size >= maxTutorRequests()) {
      const err = new AppError(503, 'The tutor is busy right now — please try again in a moment.');
      err.kind = 'provider';
      throw err;
    }

    const priorMessages = (
      await prisma.chatMessage.findMany({
        where: { sessionId: session.id },
        orderBy: { createdAt: 'desc' },
        select: { role: true, content: true },
        take: 8,
      })
    ).reverse();

    const userMessage = await prisma.chatMessage.create({
      data: { sessionId: session.id, userId: req.user.id, role: 'USER', content: data.question },
    });

    const entry = {
      requestId,
      userId: req.user.id,
      documentId: data.documentId,
      sessionId: session.id,
      userMessage,
      assistantMessage: null,
      status: 'RUNNING',
      text: '',
      error: null,
      telemetry: null,
      controller: new AbortController(),
      maxTimer: null,
      cleanupTimer: null,
      subscribers: new Set(),
      startedAt: Date.now(),
      completedAt: null,
      cancelPersisted: false,
      promise: null,
    };

    entry.maxTimer = setTimeout(() => {
      if (entry.status === 'RUNNING') {
        entry.timedOut = true;
        entry.controller.abort(new AiProviderError('Tutor generation timed out — please try again', { status: 504, kind: 'timeout' }));
      }
    }, MAX_TUTOR_DURATION_MS);
    entry.maxTimer.unref?.();

    tutorRequests.set(requestId, entry);

    if (streaming) {
      attachSubscriber(entry, res);
    }

    // Detached background execution: completes and saves to DB even if the
    // frontend unmounts or closes the SSE stream.
    entry.promise = (async () => {
      try {
        const result = await tutorAnswer({
          userId: req.user.id,
          documentId: data.documentId,
          question: data.question,
          history: priorMessages,
          signal: entry.controller.signal,
          onStart: (meta) => {
            if (entry.status !== 'RUNNING') return;
            entry.telemetry = { ...(entry.telemetry ?? {}), ...meta };
            broadcast(entry, 'start', {
              requestId: entry.requestId,
              sessionId: entry.sessionId,
              userMessage: entry.userMessage,
              ttftMs: meta?.ttftMs ?? null,
              queueWaitMs: meta?.queueWaitMs ?? null,
            });
          },
          onDelta: (delta) => {
            if (entry.status !== 'RUNNING' || !delta) return;
            entry.text += delta;
            broadcast(entry, 'delta', { requestId: entry.requestId, delta });
          },
        });

        // Never overwrite CANCELLED if Stop raced with upstream completion
        if (entry.status !== 'RUNNING') {
          return;
        }

        const assistantMessage = await prisma.chatMessage.create({
          data: {
            sessionId: session.id,
            userId: req.user.id,
            role: 'ASSISTANT',
            content: result.answer,
            citations: result.citations,
          },
        });
        await prisma.chatSession.update({ where: { id: session.id }, data: { updatedAt: new Date() } });

        // Re-check status in case /cancel landed during the DB write window
        if (entry.status !== 'RUNNING') {
          await prisma.chatMessage.delete({ where: { id: assistantMessage.id } }).catch(() => {});
          return;
        }

        entry.assistantMessage = assistantMessage;
        entry.text = result.answer;
        entry.telemetry = result.telemetry ?? null;
        entry.status = 'COMPLETED';
        entry.completedAt = Date.now();

        broadcast(entry, 'done', {
          requestId: entry.requestId,
          sessionId: entry.sessionId,
          userMessage: entry.userMessage,
          assistantMessage,
          telemetry: entry.telemetry,
        });
        closeSubscribers(entry);
        scheduleCleanup(entry);
      } catch (err) {
        if (!entry.timedOut && (entry.status === 'CANCELLED' || err?.kind === 'cancelled')) {
          entry.status = 'CANCELLED';
          entry.completedAt = entry.completedAt ?? Date.now();
          entry.error = entry.error || 'Cancelled by user';
          entry.telemetry = {
            ...(entry.telemetry ?? {}),
            latencyMs: entry.completedAt - entry.startedAt,
            cancelled: true,
          };
          await persistCancellationCleanup(entry);
          broadcast(entry, 'cancelled', {
            requestId: entry.requestId,
            sessionId: entry.sessionId,
            userMessage: entry.userMessage,
            assistantMessage: entry.assistantMessage,
            status: 'CANCELLED',
            error: entry.error,
            telemetry: entry.telemetry,
          });
          closeSubscribers(entry);
          scheduleCleanup(entry);
          return;
        }

        // Roll back dangling question on non-cancelled failure
        if (entry.userMessage?.id) {
          await prisma.chatMessage.delete({ where: { id: entry.userMessage.id } }).catch(() => {});
        }
        const isTimeout = Boolean(entry.timedOut || err?.kind === 'timeout');
        const safeMessage = isTimeout
          ? 'Tutor generation timed out — please try again'
          : scrubProviderSecrets(err?.message || 'The tutor could not answer');
        const kind = isTimeout ? 'timeout' : (err instanceof AiProviderError ? err.kind : (err?.kind || 'internal'));
        entry.status = 'FAILED';
        entry.completedAt = Date.now();
        entry.error = { message: safeMessage, kind };
        entry.telemetry = {
          ...(entry.telemetry ?? {}),
          latencyMs: entry.completedAt - entry.startedAt,
          cancelled: false,
        };
        logger.warn('tutor generation failed', { requestId: entry.requestId, kind, message: safeMessage });
        broadcast(entry, 'error', { requestId: entry.requestId, error: entry.error });
        closeSubscribers(entry);
        scheduleCleanup(entry);

        if (!streaming) throw err;
      }
    })();

    if (!streaming) {
      try {
        await entry.promise;
      } catch (err) {
        if (err instanceof Error) {
          if (err.message.startsWith('This document') || err.message.includes('not configured yet')) {
            throw unprocessable(scrubProviderSecrets(err.message));
          }
        }
        throw err;
      }
      return res.json({
        requestId: entry.requestId,
        sessionId: entry.sessionId,
        userMessage: entry.userMessage,
        assistantMessage: entry.assistantMessage,
        telemetry: entry.telemetry,
      });
    }
  } catch (err) {
    next(err);
  }
});
//
