import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { sharedQuizLimiter, sharedSubmitLimiter } from '../middleware/rateLimit.js';
import { notFound, badRequest } from '../errors.js';
import { publicQuestion, gradeMcq, normalizeGiven } from './quizzes.js';
import { gradeShortAnswer, isExactAnswerMatch } from '../services/ai/quiz.js';

export const sharedQuizzesRouter = Router();

async function getActiveShare(token) {
  if (!token || typeof token !== 'string' || token.length < 8 || token.length > 120) {
    throw notFound('Shared quiz not found');
  }
  const share = await prisma.quizShare.findUnique({
    where: { token },
    include: {
      quiz: {
        include: {
          questions: { orderBy: { idx: 'asc' } },
        },
      },
    },
  });

  if (!share || !share.isActive) {
    throw notFound('This shared quiz link is inactive or has been revoked');
  }

  if (share.expiresAt && share.expiresAt <= new Date()) {
    throw notFound('This shared quiz link has expired');
  }

  return share;
}

/**
 * Public route to fetch shared quiz details & questions (answers stripped).
 */
sharedQuizzesRouter.get('/shared/quiz/:token', sharedQuizLimiter, async (req, res, next) => {
  try {
    const share = await getActiveShare(req.params.token);
    res.json({
      quiz: {
        id: share.quiz.id,
        title: share.quiz.title,
        totalQuestions: share.quiz.questions.length,
        questions: share.quiz.questions.map(publicQuestion),
      },
      share: {
        token: share.token,
        expiresAt: share.expiresAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

const startSchema = z.object({
  participantName: z.string().trim().max(100).optional().nullable(),
});

/**
 * Public route to start an attempt on a shared quiz.
 */
sharedQuizzesRouter.post('/shared/quiz/:token/start', sharedQuizLimiter, async (req, res, next) => {
  try {
    const share = await getActiveShare(req.params.token);
    const body = startSchema.safeParse(req.body);
    const participantName = body.success && body.data.participantName ? body.data.participantName : null;

    // Retry permission: when the owner disabled retries, a browser that
    // already has an attempt for this share (tracked by an anonymous cookie,
    // no personal data) is pointed back to it instead of getting a new one.
    const retryCookie = req.cookies?.[`sq_${share.id}`];
    if (!share.allowRetry && retryCookie) {
      const existing = await prisma.sharedQuizAttempt.findUnique({ where: { id: retryCookie } });
      if (existing && existing.shareId === share.id) {
        return res.status(409).json({
          error: { message: 'Retries are disabled for this quiz — your attempt is already recorded', code: 'RETRY_DISABLED' },
          attempt: {
            id: existing.id,
            status: existing.status,
            totalQuestions: existing.totalQuestions,
          },
        });
      }
    }

    const attempt = await prisma.sharedQuizAttempt.create({
      data: {
        shareId: share.id,
        quizId: share.quizId,
        participantName,
        status: 'IN_PROGRESS',
        totalQuestions: share.quiz.questions.length,
        answers: [],
      },
    });

    // Anonymous session cookie: identifies THIS attempt for retry enforcement
    // and page-refresh recovery. Random id only — no personal data.
    res.cookie(`sq_${share.id}`, attempt.id, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 90 * 24 * 60 * 60 * 1000,
    });

    res.status(201).json({
      attempt: {
        id: attempt.id,
        participantName: attempt.participantName,
        totalQuestions: attempt.totalQuestions,
        status: attempt.status,
        startedAt: attempt.startedAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

const submitSchema = z.object({
  answers: z.array(
    z.object({
      questionId: z.string().uuid(),
      given: z.any().optional(),
    })
  ),
});

/**
 * Public route to submit an attempt for server-side grading.
 */
sharedQuizzesRouter.post(
  '/shared/quiz/:token/attempts/:attemptId/submit',
  sharedSubmitLimiter,
  async (req, res, next) => {
    try {
      if (!z.string().uuid().safeParse(req.params.attemptId).success) {
        throw notFound('Attempt not found');
      }

      const share = await getActiveShare(req.params.token);
      const attempt = await prisma.sharedQuizAttempt.findUnique({
        where: { id: req.params.attemptId },
      });

      if (!attempt || attempt.shareId !== share.id || attempt.quizId !== share.quizId) {
        throw notFound('Attempt not found');
      }

      // If already completed, safely return the existing completed attempt (idempotent, prevents score corruption)
      if (attempt.status === 'COMPLETED') {
        return res.json({ attempt });
      }

      // Retry enforcement: a browser with retries disabled cannot grade a
      // second attempt (the attemptId is also verified against its cookie).
      if (!share.allowRetry) {
        const retryCookie = req.cookies?.[`sq_${share.id}`];
        if (retryCookie && retryCookie !== attempt.id) {
          return res.status(409).json({
            error: { message: 'Retries are disabled for this quiz', code: 'RETRY_DISABLED' },
          });
        }
      }

      const parsed = submitSchema.safeParse(req.body);
      if (!parsed.success) {
        throw badRequest('Invalid submission payload', parsed.error.issues);
      }

      const submittedMap = new Map();
      for (const a of parsed.data.answers) {
        submittedMap.set(a.questionId, a.given);
      }

      const questions = share.quiz.questions;
      let points = 0;
      const maxPoints = questions.length;
      const graded = [];
      const aiTasks = [];

      for (const q of questions) {
        const rawGiven = submittedMap.get(q.id);
        if (q.type === 'MCQ') {
          const { correct, points: qPoints } = gradeMcq(q, rawGiven);
          points += qPoints;
          graded.push({
            questionId: q.id,
            type: q.type,
            prompt: q.prompt,
            options: q.options,
            given: rawGiven != null && rawGiven !== '' ? Number(rawGiven) : null,
            correct,
            points: qPoints,
            maxPoints: 1,
            correctIndex: q.correctIndex,
            explanation: q.explanation ?? null,
          });
        } else {
          // SHORT_ANSWER
          const given = normalizeGiven(rawGiven);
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
          } else if (share.allowAiGrading) {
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
                userId: share.userId,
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
          } else {
            // Owner disabled AI grading for this link: deterministic handling
            // only — no owner API quota is consumed by anonymous participants.
            graded.push({
              questionId: q.id,
              type: q.type,
              prompt: q.prompt,
              given,
              correct: false,
              points: 0,
              maxPoints: 1,
              referenceAnswer: q.referenceAnswer,
              explanation: q.explanation ?? null,
              feedback: 'AI-assisted grading is disabled for this shared quiz — answer matches the reference answer only if identical.',
            });
          }
        }
      }

      if (aiTasks.length > 0) {
        await Promise.all(aiTasks);
      }

      const score = maxPoints > 0 ? Math.round((points / maxPoints) * 1000) / 10 : 0;
      const updated = await prisma.sharedQuizAttempt.update({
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
  }
);

/**
 * Public route to fetch attempt results (e.g. on page refresh after submission).
 */
sharedQuizzesRouter.get(
  '/shared/quiz/:token/attempts/:attemptId',
  sharedQuizLimiter,
  async (req, res, next) => {
    try {
      if (!z.string().uuid().safeParse(req.params.attemptId).success) {
        throw notFound('Attempt not found');
      }

      const share = await getActiveShare(req.params.token);
      const attempt = await prisma.sharedQuizAttempt.findUnique({
        where: { id: req.params.attemptId },
      });

      if (!attempt || attempt.shareId !== share.id || attempt.quizId !== share.quizId) {
        throw notFound('Attempt not found');
      }

      if (attempt.status !== 'COMPLETED') {
        return res.json({
          attempt: {
            id: attempt.id,
            participantName: attempt.participantName,
            status: attempt.status,
            totalQuestions: attempt.totalQuestions,
            startedAt: attempt.startedAt,
          },
        });
      }

      res.json({ attempt });
    } catch (err) {
      next(err);
    }
  }
);
