import { Router } from 'express';
import { randomBytes, createHash } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { prisma } from '../lib/prisma.js';
import { resolveShareBaseUrl } from '../lib/network.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { AppError, badRequest, notFound } from '../errors.js';
import { logger } from '../logger.js';
import { AiProviderError } from '../services/ai/provider.js';
import { generateQuiz, gradeShortAnswer, isExactAnswerMatch } from '../services/ai/quiz.js';
import { enqueueJob } from '../services/jobQueue.js';
import { QUIZ_COUNT } from '../services/ai/limits.js';

export const quizzesRouter = Router();

export function formatShareUrl(token, req) {
  const base = resolveShareBaseUrl({
    req,
    configuredAppUrl: config.appUrl,
    isTest: config.isTest,
  });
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
  // Number('') and Number(null) are 0, which would count a blank as option A
  if (given == null || String(given).trim() === '') return { correct: false, points: 0 };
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
        _count: { select: { questions: true, attempts: { where: { status: 'COMPLETED' } } } },
        attempts: { where: { status: 'COMPLETED' }, orderBy: { finishedAt: 'desc' }, take: 1, select: { score: true } },
      },
    });
    res.json({
      quizzes: quizzes.map((q) => ({
        ...q,
        lastScore: q.attempts[0]?.score ?? null,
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
    const { questionCount: asked, title } = z
      .object({
        questionCount: z.unknown().optional(),
        title: z.string().trim().max(140).optional(),
      })
      .parse(req.body ?? {});
    const questionCount = asked == null || asked === '' ? undefined : Number(asked);
    if (questionCount !== undefined && !(Number.isInteger(questionCount) && questionCount >= QUIZ_COUNT.min && questionCount <= QUIZ_COUNT.max)) {
      throw badRequest(`Choose a whole number of questions from ${QUIZ_COUNT.min} to ${QUIZ_COUNT.max}.`);
    }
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


/**
 * While grading is unfinished, an attempt stores `{ submitted, graded }`; once
 * completed it stores the graded array. Clients always get the graded array.
 */
function publicAttempt({ quiz, ...attempt }) {
  const saved = attempt.answers;
  if (attempt.status === 'COMPLETED' || !saved || Array.isArray(saved)) return attempt;
  return { ...attempt, answers: saved.graded ?? [], gradingIncomplete: true };
}

/** Attempts being graded now, so a repeated submit waits instead of grading twice. */
const gradingInProgress = new Map();

async function gradeAttempt(attempt, freshAnswers) {
  // Answers already submitted win: their results may have been shown.
  const saved = attempt.answers && !Array.isArray(attempt.answers) ? attempt.answers : null;
  const submitted = saved?.submitted ?? freshAnswers;
  const earlier = new Map((saved?.graded ?? []).map((g) => [g.questionId, g]));

  // Save the answers before grading, so a provider failure cannot lose them.
  const { count } = await prisma.quizAttempt.updateMany({
    where: { id: attempt.id, status: 'IN_PROGRESS' },
    data: { answers: { submitted, graded: saved?.graded ?? [] } },
  });
  if (count === 0) {
    // Completed by another request in the meantime: never overwrite that result
    return { attempt: publicAttempt(await prisma.quizAttempt.findUnique({ where: { id: attempt.id } })) };
  }

  let failure = null;
  const graded = await Promise.all(
    attempt.quiz.questions.map(async (q) => {
      const given = normalizeGiven(submitted[q.id]);
      const item = {
        questionId: q.id,
        type: q.type,
        prompt: q.prompt,
        given,
        correct: false,
        points: 0,
        maxPoints: 1,
        ...(q.type === 'MCQ' ? { correctIndex: q.correctIndex } : { referenceAnswer: q.referenceAnswer }),
        explanation: q.explanation ?? null,
      };
      if (!given) return { ...item, feedback: 'No answer provided' };
      if (q.type === 'MCQ') {
        const { correct, points } = gradeMcq(q, given);
        return { ...item, correct, points, feedback: correct ? 'Correct.' : (q.explanation ?? 'Incorrect.') };
      }
      if (isExactAnswerMatch(given, q.referenceAnswer)) {
        return { ...item, correct: true, points: 1, feedback: 'Correct. Matches reference answer.' };
      }
      const previous = earlier.get(q.id);
      if (previous && !previous.gradePending) return previous;
      try {
        const { score, feedback } = await gradeShortAnswer({
          userId: attempt.userId,
          prompt: q.prompt,
          referenceAnswer: q.referenceAnswer,
          given,
        });
        return { ...item, correct: score >= 1, points: score, feedback };
      } catch (err) {
        failure = failure ?? err;
        logger.warn('quiz AI grading failed', {
          attemptId: attempt.id,
          questionId: q.id,
          kind: err?.kind ?? 'unknown',
          status: err?.status ?? null,
        });
        return { ...item, gradePending: true, feedback: 'Not graded yet — your answer is saved.' };
      }
    })
  );

  if (failure) {
    const updated = await prisma.quizAttempt.update({
      where: { id: attempt.id },
      data: { answers: { submitted, graded } },
    });
    // Only provider and app errors carry messages meant for users
    const reason = failure instanceof AiProviderError || failure instanceof AppError ? ` Reason: ${failure.message}` : '';
    return {
      attempt: publicAttempt(updated),
      gradingIncomplete: true,
      message: `Your answers are saved, but the AI could not grade all of them.${reason}`,
    };
  }

  const points = graded.reduce((sum, g) => sum + g.points, 0);
  const updated = await prisma.quizAttempt.update({
    where: { id: attempt.id },
    data: {
      status: 'COMPLETED',
      correctCount: graded.filter((g) => g.correct).length,
      score: graded.length > 0 ? Math.round((points / graded.length) * 1000) / 10 : 0,
      answers: graded,
      finishedAt: new Date(),
    },
  });
  return { attempt: publicAttempt(updated) };
}

/**
 * Submit answers: MCQs are graded locally, short answers via AI. If the AI
 * fails, everything else is kept and submitting again finishes the grading.
 */
quizzesRouter.post('/attempts/:id/submit', aiLimiter, async (req, res, next) => {
  try {
    const attempt = await prisma.quizAttempt.findUnique({
      where: { id: req.params.id },
      include: { quiz: { include: { questions: { orderBy: { idx: 'asc' } } } } },
    });
    if (!attempt || attempt.userId !== req.user.id) throw notFound('Attempt not found');
    // Submitting twice returns the saved result (e.g. after a browser timeout)
    if (attempt.status === 'COMPLETED') return res.json({ attempt: publicAttempt(attempt) });

    const answers = z.record(z.string()).parse(req.body?.answers ?? {});
    let grading = gradingInProgress.get(attempt.id);
    if (!grading) {
      grading = gradeAttempt(attempt, answers).finally(() => gradingInProgress.delete(attempt.id));
      gradingInProgress.set(attempt.id, grading);
    }
    res.json(await grading);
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
    res.json({ attempt: publicAttempt(attempt), questions: attempt.quiz.questions.map(publicQuestion) });
  } catch (err) {
    next(err);
  }
});

/** The owner's submitted attempts; ones that were started but never submitted are left out. */
quizzesRouter.get('/quizzes/:id/attempts', async (req, res, next) => {
  try {
    const quiz = await findOwnedQuiz(req);
    const attempts = await prisma.quizAttempt.findMany({
      where: { quizId: quiz.id },
      orderBy: { startedAt: 'desc' },
      select: {
        id: true, status: true, score: true, correctCount: true,
        totalQuestions: true, startedAt: true, finishedAt: true, answers: true,
      },
    });
    res.json({
      attempts: attempts
        .map(publicAttempt)
        .filter((a) => a.status === 'COMPLETED' || a.gradingIncomplete)
        .map(({ answers, ...a }) => a),
    });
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
      shareUrl: formatShareUrl(activeShare.token, req),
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
        shareUrl: formatShareUrl(existing.token, req),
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
      shareUrl: formatShareUrl(share.token, req),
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
      shareUrl: formatShareUrl(share.token, req),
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

//
