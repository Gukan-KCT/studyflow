import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';

export const progressRouter = Router();
progressRouter.use(attachUser, requireAuth);

function dayKey(date) {
  return new Date(date).toISOString().slice(0, 10);
}

progressRouter.get('/progress/overview', async (req, res, next) => {
  try {
    const userId = req.user.id;
    const now = new Date();
    const since14 = new Date(now.getTime() - 13 * 24 * 60 * 60 * 1000);
    since14.setUTCHours(0, 0, 0, 0);

    const [docStats, deckCount, cardCount, quizCount, attemptCount, dueCount, reviewLogs, recentAttempts, totalReviews] =
      await Promise.all([
        prisma.document.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
        prisma.deck.count({ where: { userId } }),
        prisma.flashcard.count({ where: { userId } }),
        prisma.quiz.count({ where: { userId } }),
        prisma.quizAttempt.count({ where: { userId, status: 'COMPLETED' } }),
        prisma.flashcard.count({ where: { userId, dueAt: { lte: now } } }),
        prisma.reviewLog.findMany({
          where: { userId, reviewedAt: { gte: since14 } },
          select: { reviewedAt: true, rating: true },
        }),
        prisma.quizAttempt.findMany({
          where: { userId, status: 'COMPLETED' },
          orderBy: { finishedAt: 'desc' },
          take: 5,
          select: {
            id: true, score: true, correctCount: true, totalQuestions: true, finishedAt: true,
            quiz: { select: { id: true, title: true, documentId: true } },
          },
        }),
        prisma.reviewLog.count({ where: { userId } }),
      ]);

    // Daily activity for the last 14 days (UTC day buckets)
    const byDay = new Map();
    for (let i = 0; i < 14; i++) {
      const d = new Date(since14.getTime() + i * 24 * 60 * 60 * 1000);
      byDay.set(d.toISOString().slice(0, 10), 0);
    }
    for (const log of reviewLogs) {
      const key = dayKey(log.reviewedAt);
      if (byDay.has(key)) byDay.set(key, byDay.get(key) + 1);
    }
    const activity = [...byDay.entries()].map(([date, count]) => ({ date, count }));

    // Streak: consecutive days ending today (or yesterday) with >= 1 review
    const reviewDays = new Set(reviewLogs.map((l) => dayKey(l.reviewedAt)));
    let streak = 0;
    const cursor = new Date(now);
    cursor.setUTCHours(0, 0, 0, 0);
    if (!reviewDays.has(cursor.toISOString().slice(0, 10))) cursor.setUTCDate(cursor.getUTCDate() - 1);
    while (reviewDays.has(cursor.toISOString().slice(0, 10))) {
      streak += 1;
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    }

    const completedAttempts = recentAttempts.length > 0 || attemptCount > 0;
    const avgScore =
      attemptCount > 0
        ? Math.round(
            (await prisma.quizAttempt.aggregate({ where: { userId, status: 'COMPLETED' }, _avg: { score: true } }))
              ._avg.score * 10
          ) / 10
        : null;

    res.json({
      documents: {
        total: docStats.reduce((n, s) => n + s._count._all, 0),
        ready: docStats.find((s) => s.status === 'READY')?._count._all ?? 0,
        processing: (docStats.find((s) => s.status === 'PENDING')?._count._all ?? 0) + (docStats.find((s) => s.status === 'PROCESSING')?._count._all ?? 0),
        needsOcr: docStats.find((s) => s.status === 'NEEDS_OCR')?._count._all ?? 0,
        failed: docStats.find((s) => s.status === 'FAILED')?._count._all ?? 0,
      },
      decks: deckCount,
      cards: cardCount,
      dueCount,
      quizzes: quizCount,
      completedAttempts,
      attempts: attemptCount,
      avgScore,
      totalReviews,
      streak,
      activity,
      recentAttempts,
    });
  } catch (err) {
    next(err);
  }
});
//
