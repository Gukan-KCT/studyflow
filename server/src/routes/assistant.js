import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { assistantLimiter } from '../middleware/rateLimit.js';
import { conflict } from '../errors.js';
import { AiProviderError } from '../services/ai/provider.js';
import { resolveAiConfig } from '../services/ai/config.js';
import {
  MAX_HISTORY,
  MAX_HISTORY_MESSAGE_CHARS,
  MAX_WIRE_HISTORY_MESSAGE_CHARS,
  assistantReply,
  clipText,
} from '../services/assistant/assistant.js';

/** The companion's chat: a personal assistant for the app and the student's own account. */
export const assistantRouter = Router();
assistantRouter.use(attachUser, requireAuth);

const chatSchema = z.object({
  message: z.string().trim().min(1, 'Type a message first').max(1000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z
          .string()
          .max(MAX_WIRE_HISTORY_MESSAGE_CHARS)
          .transform((s) => clipText(s, MAX_HISTORY_MESSAGE_CHARS)),
      })
    )
    .max(40)
    .default([]),
  page: z.object({ path: z.string().max(300).default('/'), search: z.string().max(300).default('') }).default({}),
  tz: z.string().max(64).default('UTC'),
  theme: z.object({ name: z.string().max(40), mode: z.enum(['light', 'dark']) }).nullable().default(null),
  stream: z.boolean().optional(),
});

// One answer at a time per student: a second click while waiting is refused, not sent twice
const answering = new Set();

assistantRouter.post('/assistant/chat', ...assistantLimiter, async (req, res, next) => {
  const userId = req.user.id;
  let locked = false;
  let headersSent = false;
  try {
    const data = chatSchema.parse(req.body ?? {});
    const wantsStream = data.stream === true || /\btext\/event-stream\b/i.test(req.headers.accept ?? '');
    if (answering.has(userId)) throw conflict('Still answering your last message');
    answering.add(userId);
    locked = true;
    const [profile, aiConfig] = await Promise.all([
      prisma.gameProfile.findUnique({
        where: { userId },
        select: { xp: true, coins: true, companionName: true, companionEnabled: true },
      }),
      resolveAiConfig(userId),
    ]);
    const ac = new AbortController();
    const onClose = () => { if (!res.writableEnded) ac.abort(); };
    res.on('close', onClose);
    const sendEvent = (event, payload) => {
      if (res.writableEnded || res.destroyed || ac.signal.aborted) return;
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        // Socket closed while writing — disconnect handler aborts upstream
      }
    };

    try {
      if (wantsStream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders?.();
        headersSent = true;
        sendEvent('status', { phase: 'thinking' });

        let doneSent = false;
        const result = await assistantReply({
          userId,
          message: data.message,
          history: data.history.slice(-MAX_HISTORY),
          page: data.page,
          tz: data.tz,
          theme: data.theme,
          companionName: profile?.companionName ?? 'Sprig',
          aiConfig,
          gameProfile: profile,
          signal: ac.signal,
          onStart: (meta) => sendEvent('start', meta),
          onDelta: (delta) => sendEvent('delta', { delta }),
          onDone: (payload) => {
            if (!doneSent) {
              doneSent = true;
              sendEvent('done', payload);
            }
          },
        });
        if (!doneSent) sendEvent('done', result);
        if (!res.writableEnded) res.end();
      } else {
        const result = await assistantReply({
          userId,
          message: data.message,
          history: data.history.slice(-MAX_HISTORY),
          page: data.page,
          tz: data.tz,
          theme: data.theme,
          companionName: profile?.companionName ?? 'Sprig',
          aiConfig,
          gameProfile: profile,
          signal: ac.signal,
        });
        res.json(result);
      }
    } catch (err) {
      if (!headersSent) throw err;
      if (ac.signal.aborted || err?.kind === 'cancelled') {
        logger.warn('assistant stream cancelled by client', { path: req.path });
      } else {
        const message = err instanceof AiProviderError ? err.message : 'Something went wrong while answering.';
        const kind = err instanceof AiProviderError ? err.kind : 'internal';
        logger.warn('assistant stream failed', { path: req.path, kind, message });
        sendEvent('error', { error: { message, kind } });
      }
      if (!res.writableEnded) res.end();
    } finally {
      res.off('close', onClose);
    }
  } catch (err) {
    next(err);
  } finally {
    if (locked) answering.delete(userId);
  }
});
