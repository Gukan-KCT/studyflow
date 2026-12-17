import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { sharedQuizLimiter, sharedSubmitLimiter } from '../middleware/rateLimit.js';
import { notFound, badRequest } from '../errors.js';
import { publicQuestion, gradeMcq, normalizeGiven } from './quizzes.js';
import { logger } from '../logger.js';
import { gradeShortAnswer, isExactAnswerMatch } from '../services/ai/quiz.js';

export const sharedQuizzesRouter = Router();

// Telemetry rows carry no request ids on the error path — log a correlation
// marker server-side so failures can be matched to usage rows without
// exposing any sensitive content.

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
  // Optional: when omitted, a retry resumes grading from the answers already
  // persisted on the attempt (recovery after a transient grading failure).
  answers: z
    .array(
      z.object({
        questionId: z.string().uuid(),
        given: z.any().optional(),
      })
    )
    .optional(),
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

      const parsed = submitSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw badRequest('Invalid submission payload', parsed.error.issues);
      }

      // Recovery: a prior submission may have persisted the participant's raw
      // answers before a grading failure. Prefer freshly supplied answers,
      // fall back to the persisted ones so the participant never re-types.
      const persisted = attempt.answers;
      const persistedSubmitted =
        persisted && !Array.isArray(persisted) && Array.isArray(persisted.submitted)
          ? persisted.submitted
          : null;
      const freshAnswers = parsed.data.answers ?? [];
      if (freshAnswers.length === 0 && !persistedSubmitted) {
        throw badRequest('No answers to submit');
      }
      // Persisted submission wins on retry: a participant must not be able to
      // change answers after seeing grades from a partially graded round.
      const submittedRaw = persistedSubmitted
        ? persistedSubmitted
        : freshAnswers.map((a) => ({ questionId: a.questionId, given: a.given ?? null }));

      const submittedMap = new Map();
      for (const a of submittedRaw) {
        submittedMap.set(a.questionId, a.given);
      }

      const questions = share.quiz.questions;

      // Durability first: persist what the participant answered BEFORE any
      // grading, so a provider outage can never lose their work.
      await prisma.sharedQuizAttempt.update({
        where: { id: attempt.id },
        data: { answers: { submitted: submittedRaw }, status: 'IN_PROGRESS' },
      });

      // Previously graded results (from an interrupted grading round) are
      // reused — successful AI grades are never paid for twice.
      const previousGraded =
        persisted && !Array.isArray(persisted) && Array.isArray(persisted.graded) ? persisted.graded : [];
      const previousByQuestionId = new Map(previousGraded.map((g) => [g.questionId, g]));
      let points = 0;
      const maxPoints = questions.length;
      let graded = [];
      let pendingCount = 0;
      let permanentError = null;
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

            // Reuse a completed grade from an interrupted earlier round
            const previous = previousByQuestionId.get(q.id);
            if (previous && !previous.gradePending && typeof previous.points === 'number') {
              item.points = previous.points;
              item.correct = previous.correct;
              item.feedback = previous.feedback;
              points += previous.points;
              continue;
            }

            aiTasks.push(
              gradeShortAnswer({
                userId: share.userId,
                prompt: q.prompt,
                referenceAnswer: q.referenceAnswer,
                given,
              })
                .then(({ score, feedback }) => {
                  item.points = score;
                  item.correct = score >= 1;
                  item.feedback = feedback;
                  points += score;
                })
                .catch((err) => {
                  // Permanent errors (invalid key, cancelled) cannot heal on
                  // retry — recorded and rethrown after settlement so sibling
                  // gradings finish first.
                  if (err?.kind === 'auth' || err?.kind === 'cancelled') {
                    permanentError = permanentError ?? err;
                    return;
                  }
                  // Transient failures are isolated: mark the answer pending
                  // so the attempt stays recoverable and the participant sees
                  // an honest message.
                  pendingCount += 1;
                  item.gradePending = true;
                  item.feedback =
                    'Grading is temporarily unavailable — your answer is saved. Submit again in a moment to finish grading.';
                  logger.warn('shared-quiz AI grading failed', {
                    attemptId: attempt.id,
                    questionId: q.id,
                    kind: err?.kind ?? 'provider',
                    status: err?.status ?? null,
                  });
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
        // Let sibling gradings finish even if one fails — their results are
        // kept and reused on the next submit.
        await Promise.allSettled(aiTasks);
      }

      if (permanentError) {
        // Persist the submitted answers, then fail promptly with the
        // sanitized provider error (e.g. invalid key).
        await prisma.sharedQuizAttempt.update({
          where: { id: attempt.id },
          data: { answers: { submitted: submittedRaw, graded }, status: 'IN_PROGRESS' },
        });
        throw permanentError;
      }

      if (pendingCount > 0) {
        // Partial grading: persist everything valid; the attempt stays
        // recoverable — a resubmit finishes only the pending answers.
        const updated = await prisma.sharedQuizAttempt.update({
          where: { id: attempt.id },
          data: { answers: { submitted: submittedRaw, graded }, status: 'IN_PROGRESS' },
        });
        return res.status(200).json({
          attempt: updated,
          gradingIncomplete: true,
          message:
            'Your answers are saved, but grading could not finish (the AI grader is temporarily unavailable). ' +
            'Submit again in a moment to finish grading — already-graded answers will not be re-graded.',
        });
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
        // IN_PROGRESS after a partially failed grading round: return the
        // participant's persisted state so a refreshed page can show partial
        // results and offer "finish grading". Pre-submission attempts (no
        // graded answers yet) stay minimal.
        const graded = attempt.answers && !Array.isArray(attempt.answers) && Array.isArray(attempt.answers.graded)
          ? attempt.answers.graded
          : null;
        const payload = {
          id: attempt.id,
          participantName: attempt.participantName,
          status: attempt.status,
          totalQuestions: attempt.totalQuestions,
          startedAt: attempt.startedAt,
        };
        if (graded) {
          payload.answers = graded;
          payload.gradingIncomplete = graded.some((g) => g.gradePending);
        }
        return res.json({ attempt: payload });
      }

      res.json({ attempt });
    } catch (err) {
      next(err);
    }
  }
);
//
