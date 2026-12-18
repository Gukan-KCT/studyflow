import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { notFound, unprocessable } from '../errors.js';
import { tutorAnswer } from '../services/ai/tutor.js';

export const chatRouter = Router();
chatRouter.use(attachUser, requireAuth);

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
    res.json({ session });
  } catch (err) {
    next(err);
  }
});

chatRouter.delete('/chat/sessions/:id', async (req, res, next) => {
  try {
    const owned = await findOwnedSession(req);
    await prisma.chatSession.delete({ where: { id: owned.id } });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * Send a message: creates the session on first message (or uses session from
 * body), retrieves grounded chunks, answers with citations, persists both
 * messages. Response: { session, userMessage, assistantMessage }.
 */
chatRouter.post('/chat/messages', aiLimiter, async (req, res, next) => {
  const wantsStream = req.body?.stream === true || req.headers.accept === 'text/event-stream';
  let userMessage = null;
  let headersSent = false;

  try {
    const data = z
      .object({
        documentId: z.string().uuid(),
        sessionId: z.string().uuid().optional(),
        question: z.string().trim().min(2, 'Ask a question first').max(2000),
        stream: z.boolean().optional(),
      })
      .parse(req.body);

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

    // The latest turns of the conversation, oldest first
    const priorMessages = (
      await prisma.chatMessage.findMany({
        where: { sessionId: session.id },
        orderBy: { createdAt: 'desc' },
        select: { role: true, content: true },
        take: 8,
      })
    ).reverse();

    userMessage = await prisma.chatMessage.create({
      data: { sessionId: session.id, userId: req.user.id, role: 'USER', content: data.question },
    });

    if (wantsStream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      headersSent = true;
      res.write(`event: session_info\ndata: ${JSON.stringify({ sessionId: session.id, userMessage })}\n\n`);
    }

    let result;
    try {
      result = await tutorAnswer({
        userId: req.user.id,
        documentId: data.documentId,
        question: data.question,
        history: priorMessages,
        onDelta: wantsStream
          ? (delta) => {
              try {
                res.write(`event: text_delta\ndata: ${JSON.stringify({ delta })}\n\n`);
              } catch {}
            }
          : undefined,
      });
    } catch (err) {
      // Roll the user message back out rather than leaving a dangling question
      if (userMessage) {
        await prisma.chatMessage.delete({ where: { id: userMessage.id } }).catch(() => {});
      }
      if (err instanceof Error) {
        if (err.message.startsWith('This document')) throw unprocessable(err.message);
        if (err.message.includes('not configured yet')) throw unprocessable(err.message);
      }
      throw err;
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

    if (wantsStream) {
      res.write(
        `event: message_completed\ndata: ${JSON.stringify({ sessionId: session.id, userMessage, assistantMessage })}\n\n`
      );
      res.end();
    } else {
      res.json({ sessionId: session.id, userMessage, assistantMessage });
    }
  } catch (err) {
    if (headersSent) {
      res.write(`event: error\ndata: ${JSON.stringify({ message: err.message || 'The tutor could not answer' })}\n\n`);
      res.end();
    } else {
      next(err);
    }
  }
});
//
