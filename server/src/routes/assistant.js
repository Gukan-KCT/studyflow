import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { conflict } from '../errors.js';
import { MAX_HISTORY, assistantReply } from '../services/assistant/assistant.js';

/** The companion's chat: a personal assistant for the app and the student's own account. */
export const assistantRouter = Router();
assistantRouter.use(attachUser, requireAuth);

const chatSchema = z.object({
  message: z.string().trim().min(1, 'Type a message first').max(1000),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) })).max(40).default([]),
  page: z.object({ path: z.string().max(300).default('/'), search: z.string().max(300).default('') }).default({}),
  tz: z.string().max(64).default('UTC'),
  theme: z.object({ name: z.string().max(40), mode: z.enum(['light', 'dark']) }).nullable().default(null),
});

// One answer at a time per student: a second click while waiting is refused, not sent twice
const answering = new Set();

assistantRouter.post('/assistant/chat', aiLimiter, async (req, res, next) => {
  const userId = req.user.id;
  try {
    const data = chatSchema.parse(req.body ?? {});
    if (answering.has(userId)) throw conflict('Still answering your last message');
    answering.add(userId);
    const profile = await prisma.gameProfile.findUnique({ where: { userId }, select: { companionName: true } });
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const result = await assistantReply({
      userId,
      message: data.message,
      history: data.history.slice(-MAX_HISTORY),
      page: data.page,
      tz: data.tz,
      theme: data.theme,
      companionName: profile?.companionName ?? 'Sprig',
      signal: ac.signal,
    });
    answering.delete(userId);
    res.json(result);
  } catch (err) {
    if (err?.message !== 'Still answering your last message') answering.delete(userId);
    next(err);
  }
});
