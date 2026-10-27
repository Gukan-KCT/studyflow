import { Router } from 'express';
import { randomBytes, createHash } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { notFound, unprocessable, badRequest } from '../errors.js';
import { generateQuiz, gradeShortAnswer, isExactAnswerMatch } from '../services/ai/quiz.js';
import { enqueueJob } from '../services/jobQueue.js';

export const quizzesRouter = Router();

export function formatShareUrl(token) {
  const base = (config.appUrl || 'http://localhost:5173').replace(/\/+$/, '');
  return `${base}/shared/quiz/${token}`;
}

/** Answers are graded server-side; correct answers are never sent to the client
 *  before an attempt is finished. */
export function publicQuestion(q) {
  if (q.type === 'MCQ') {
    return { id: q.id, idx: q.idx, type: q.type, prompt: q.prompt, options: q.options };
  }
  return { id: q.id, idx: q.idx, type: q.type, prompt: q.prompt };
}

export function normalizeGiven(value) {
  if (value == null) return '';
  return String(value).trim().slice(0, 2000);
}

export function gradeMcq(question, given) {
  const idx = Number(given);
  if (!Number.isInteger(idx) || idx < 0 || idx >= (question.options?.length ?? 0)) {
    return { correct: false, points: 0 };
  }
  return { correct: idx === question.correctIndex, points: idx === question.correctIndex ? 1 : 0 };
}

quizzesRouter.use(attachUser, requireAuth);

async function findOwnedQuiz(req) {
  const quiz = await prisma.quiz.findUnique({ where: { id: req.params.id }, include: { questions: { orderBy: { idx: 'asc' } } } });
  if (!quiz || quiz.userId !== req.user.id) throw notFound('Quiz not found');
  return quiz;
}

quizzesRouter.get('/quizzes', async (req, res, next) => {
  try {
    const { documentId } = z.object({ documentId: z.string().uuid().optional() }).parse(req.query);
    const quizzes = await prisma.quiz.findMany({
      where: { userId: req.user.id, ...(documentId ? { documentId } : {}) },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, title: true, documentId: true,
        document: { select: { id: true, title: true } },
        createdAt: true,
        _count: { select: { questions: true, attempts: true } },
        attempts: { orderBy: { finishedAt: 'desc' }, take: 1, select: { score: true, finishedAt: true, status: true } },
      },
    });
    res.json({
      quizzes: quizzes.map((q) => ({
        ...q,
        lastScore: q.attempts[0]?.status === 'COMPLETED' ? q.attempts[0]?.score ?? null : null,
        attempts: undefined,
      })),
    });
  } catch (err) {
    next(err);
  }
});

quizzesRouter.get('/quizzes/:id', async (req, res, next) => {
  try {
    const quiz = await findOwnedQuiz(req);
    res.json({
      quiz: {
        id: quiz.id,
        title: quiz.title,
        document: quiz.document,
        createdAt: quiz.createdAt,
        questionCount: quiz.questions.length,
        questions: quiz.questions.map(publicQuestion),
      },
    });
  } catch (err) {
    next(err);
  }
});

quizzesRouter.post('/documents/:id/quizzes/generate', aiLimiter, async (req, res, next) => {
  try {
    const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
    if (!doc || doc.userId !== req.user.id) throw notFound('Document not found');
    const { questionCount, title } = z
      .object({
        questionCount: z.coerce.number().int().min(3).max(20).optional(),
        title: z.string().trim().max(140).optional(),
      })
      .parse(req.body ?? {});
    const job = await enqueueJob({
      userId: req.user.id,
      documentId: doc.id,
      type: 'QUIZ',
      params: { questionCount, title },
    });
    res.status(202).json({ job });
  } catch (err) {
    next(err);
  }
});

quizzesRouter.delete('/quizzes/:id', async (req, res, next) => {
  try {
    const quiz = await findOwnedQuiz(req);
    await prisma.quiz.delete({ where: { id: quiz.id } });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/* ── Attempts ─────────────────────────────────────────────────────────────── */

quizzesRouter.post('/quizzes/:id/attempts', async (req, res, next) => {
  try {
    const quiz = await findOwnedQuiz(req);
    const attempt = await prisma.quizAttempt.create({
      data: { userId: req.user.id, quizId: quiz.id, totalQuestions: quiz.questions.length, answers: [] },
    });
    res.status(201).json({ attempt });
  } catch (err) {
    next(err);
  }
});


/** Submit answers, grade MCQs locally + short answers via AI, complete the attempt. */
quizzesRouter.post('/attempts/:id/submit', aiLimiter, async (req, res, next) => {
  try {
    const attempt = await prisma.quizAttempt.findUnique({
      where: { id: req.params.id },
      include: { quiz: { include: { questions: { orderBy: { idx: 'asc' } } } } },
    });
    if (!attempt || attempt.userId !== req.user.id) throw notFound('Attempt not found');
    if (attempt.status === 'COMPLETED') throw badRequest('This attempt was already submitted');

    const givenMap = z.record(z.string()).parse(req.body?.answers ?? {});

    const graded = [];
    let points = 0;
    let maxPoints = 0;
    const aiTasks = [];

    for (const q of attempt.quiz.questions) {
      const given = normalizeGiven(givenMap[q.id]);
      maxPoints += 1;
      if (q.type === 'MCQ') {
        const { correct, points: p } = gradeMcq(q, given);
        points += p;
        graded.push({
          questionId: q.id,
          type: q.type,
          prompt: q.prompt,
          given,
          correct,
          points: p,
          maxPoints: 1,
          correctIndex: q.correctIndex,
          explanation: q.explanation ?? null,
          feedback: correct ? 'Correct.' : (q.explanation ?? 'Incorrect.'),
        });
      } else {
        // SHORT_ANSWER: Deterministic fast-paths first
        if (!given) {
          graded.push({
            questionId: q.id,
            type: q.type,
            prompt: q.prompt,
            given: '',
            correct: false,
            points: 0,
            maxPoints: 1,
            referenceAnswer: q.referenceAnswer,
            explanation: q.explanation ?? null,
            feedback: 'No answer provided',
          });
        } else if (isExactAnswerMatch(given, q.referenceAnswer)) {
          points += 1;
          graded.push({
            questionId: q.id,
            type: q.type,
            prompt: q.prompt,
            given,
            correct: true,
            points: 1,
            maxPoints: 1,
            referenceAnswer: q.referenceAnswer,
            explanation: q.explanation ?? null,
            feedback: 'Correct. Matches reference answer.',
          });
        } else {
          // AI grading for semantic evaluation: executed in parallel
          const item = {
            questionId: q.id,
            type: q.type,
            prompt: q.prompt,
            given,
            correct: false,
            points: 0,
            maxPoints: 1,
            referenceAnswer: q.referenceAnswer,
            explanation: q.explanation ?? null,
            feedback: '',
          };
          graded.push(item);
          aiTasks.push(
            gradeShortAnswer({
              userId: req.user.id,
              prompt: q.prompt,
              referenceAnswer: q.referenceAnswer,
              given,
            }).then(({ score, feedback }) => {
              item.points = score;
              item.correct = score >= 1;
              item.feedback = feedback;
              points += score;
            })
          );
        }
      }
    }

    if (aiTasks.length > 0) {
      await Promise.all(aiTasks);
    }

    const score = maxPoints > 0 ? Math.round((points / maxPoints) * 1000) / 10 : 0;
    const updated = await prisma.quizAttempt.update({
      where: { id: attempt.id },
      data: {
        status: 'COMPLETED',
        correctCount: graded.filter((g) => g.correct).length,
        score,
        answers: graded,
        finishedAt: new Date(),
      },
    });
    res.json({ attempt: updated });
  } catch (err) {
    next(err);
  }
});

quizzesRouter.get('/attempts/:id', async (req, res, next) => {
  try {
    const attempt = await prisma.quizAttempt.findUnique({
      where: { id: req.params.id },
      include: { quiz: { include: { questions: { orderBy: { idx: 'asc' } } } } },
    });
    if (!attempt || attempt.userId !== req.user.id) throw notFound('Attempt not found');
    res.json({ attempt });
  } catch (err) {
    next(err);
  }
});

quizzesRouter.get('/quizzes/:id/attempts', async (req, res, next) => {
  try {
    const quiz = await findOwnedQuiz(req);
    const attempts = await prisma.quizAttempt.findMany({
      where: { quizId: quiz.id },
      orderBy: { startedAt: 'desc' },
      select: {
        id: true, status: true, score: true, correctCount: true,
        totalQuestions: true, startedAt: true, finishedAt: true,
      },
    });
    res.json({ attempts });
  } catch (err) {
    next(err);
  }
});

quizzesRouter.get('/quizzes/:id/share', async (req, res, next) => {
  try {
    const quiz = await findOwnedQuiz(req);
    const activeShare = await prisma.quizShare.findFirst({
      where: { quizId: quiz.id, isActive: true },
      orderBy: { createdAt: 'desc' },
    });
    const totalSharedAttempts = await prisma.sharedQuizAttempt.count({
      where: { quizId: quiz.id, status: 'COMPLETED' },
    });
    if (!activeShare) {
      return res.json({
        share: null,
        shareUrl: null,
        totalSharedAttempts,
      });
    }
    res.json({
      share: activeShare,
      shareUrl: formatShareUrl(activeShare.token),
      totalSharedAttempts,
    });
  } catch (err) {
    next(err);
  }
});

quizzesRouter.post('/quizzes/:id/share', async (req, res, next) => {
  try {
    const quiz = await findOwnedQuiz(req);
    const now = new Date();
    const existing = await prisma.quizShare.findFirst({
      where: {
        quizId: quiz.id,
        isActive: true,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) {
      return res.json({
        share: existing,
        shareUrl: formatShareUrl(existing.token),
        created: false,
      });
    }

    const token = randomBytes(24).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const share = await prisma.quizShare.create({
      data: {
        quizId: quiz.id,
        userId: req.user.id,
        token,
        tokenHash,
        isActive: true,
      },
    });
    res.status(201).json({
      share,
      shareUrl: formatShareUrl(share.token),
      created: true,
    });
  } catch (err) {
    next(err);
  }
});

quizzesRouter.post('/quizzes/:id/share/revoke', async (req, res, next) => {
  try {
    const quiz = await findOwnedQuiz(req);
    const result = await prisma.quizShare.updateMany({
      where: { quizId: quiz.id, isActive: true },
      data: { isActive: false, revokedAt: new Date() },
    });
    res.json({ success: true, count: result.count });
  } catch (err) {
    next(err);
  }
});

quizzesRouter.post('/quizzes/:id/share/regenerate', async (req, res, next) => {
  try {
    const quiz = await findOwnedQuiz(req);
    await prisma.quizShare.updateMany({
      where: { quizId: quiz.id, isActive: true },
      data: { isActive: false, revokedAt: new Date() },
    });
    const token = randomBytes(24).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const share = await prisma.quizShare.create({
      data: {
        quizId: quiz.id,
        userId: req.user.id,
        token,
        tokenHash,
        isActive: true,
      },
    });
    res.status(201).json({
      share,
      shareUrl: formatShareUrl(share.token),
      created: true,
    });
  } catch (err) {
    next(err);
  }
});

/** Update sharing permissions for the active share link. */
quizzesRouter.patch('/quizzes/:id/share/settings', async (req, res, next) => {
  try {
    const quiz = await findOwnedQuiz(req);
    const data = z
      .object({
        allowRetry: z.boolean().optional(),
        allowAiGrading: z.boolean().optional(),
      })
      .parse(req.body ?? {});

    const activeShare = await prisma.quizShare.findFirst({
      where: { quizId: quiz.id, isActive: true },
      orderBy: { createdAt: 'desc' },
    });
    if (!activeShare) throw notFound('This quiz has no active share link');

    const share = await prisma.quizShare.update({
      where: { id: activeShare.id },
      data,
    });
    res.json({ share });
  } catch (err) {
    next(err);
  }
});

quizzesRouter.get('/quizzes/:id/shared-attempts', async (req, res, next) => {
  try {
    const quiz = await findOwnedQuiz(req);
    const attempts = await prisma.sharedQuizAttempt.findMany({
      where: { quizId: quiz.id },
      orderBy: { startedAt: 'desc' },
      select: {
        id: true,
        shareId: true,
        participantName: true,
        status: true,
        score: true,
        correctCount: true,
        totalQuestions: true,
        startedAt: true,
        finishedAt: true,
        answers: true,
      },
    });
    res.json({ attempts });
  } catch (err) {
    next(err);
  }
});

