import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';

/**
 * Read-only Dashboard feed: a learning timeline built from records the app
 * already keeps, plus deterministic next-step recommendations. No AI calls.
 */
export const journeyRouter = Router();
journeyRouter.use(attachUser, requireAuth);

const DAY = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 30;
const MAX_EVENTS = 60;
const REVIEW_MILESTONES = [50, 100, 250, 500, 1000, 2500];
const QUIZ_MILESTONES = [1, 5, 10, 25, 50, 100];

const querySchema = z.object({
  // Minutes east of UTC from the browser, so review sessions group by the user's own day.
  tz: z.coerce.number().int().min(-840).max(840).default(0),
});

const docLink = (documentId, tab) => (documentId ? `/documents/${documentId}${tab ? `?tab=${tab}` : ''}` : null);
const localDay = (date, tz) => new Date(new Date(date).getTime() + tz * 60_000).toISOString().slice(0, 10);

async function milestoneTimes(thresholds, total, nth) {
  const reached = thresholds.filter((t) => total >= t);
  return Promise.all(reached.map(async (t) => ({ threshold: t, at: await nth(t) })));
}

export async function buildJourney(userId, { tz = 0, now = new Date() } = {}, db = prisma) {
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY);

  const [documents, jobs, reviews, attempts, answers, tasks, reviewTotal, quizTotal] = await Promise.all([
    db.document.findMany({
      where: { userId, createdAt: { gte: since } },
      select: { id: true, title: true, status: true, fileExt: true, pageCount: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: MAX_EVENTS,
    }),
    db.generationJob.findMany({
      where: {
        userId,
        status: 'COMPLETED',
        type: { in: ['SUMMARY_COMPACT', 'SUMMARY_DETAILED', 'FLASHCARDS', 'STUDY_GUIDE'] },
        completedAt: { gte: since },
      },
      select: { id: true, type: true, documentId: true, completedAt: true, document: { select: { title: true } } },
      orderBy: { completedAt: 'desc' },
      take: MAX_EVENTS,
    }),
    db.reviewLog.findMany({
      where: { userId, reviewedAt: { gte: since } },
      select: { reviewedAt: true, rating: true, deck: { select: { id: true, name: true } } },
      orderBy: { reviewedAt: 'desc' },
      take: 5000,
    }),
    db.quizAttempt.findMany({
      where: { userId, status: 'COMPLETED', finishedAt: { gte: since } },
      select: {
        id: true, score: true, correctCount: true, totalQuestions: true, finishedAt: true,
        quiz: { select: { id: true, title: true, documentId: true } },
      },
      orderBy: { finishedAt: 'desc' },
      take: MAX_EVENTS,
    }),
    db.chatMessage.findMany({
      where: { userId, role: 'ASSISTANT', createdAt: { gte: since } },
      select: { createdAt: true, session: { select: { id: true, title: true, documentId: true } } },
      orderBy: { createdAt: 'desc' },
      take: 2000,
    }),
    db.studyTask.findMany({
      where: { userId, status: 'COMPLETED', completedAt: { gte: since } },
      select: { id: true, title: true, mode: true, target: true, completedAt: true },
      orderBy: { completedAt: 'desc' },
      take: MAX_EVENTS,
    }),
    db.reviewLog.count({ where: { userId } }),
    db.quizAttempt.count({ where: { userId, status: 'COMPLETED' } }),
  ]);

  const events = [];

  for (const d of documents) {
    events.push({
      id: `doc-${d.id}`, type: 'DOCUMENT_ADDED', at: d.createdAt,
      title: d.title, detail: { status: d.status, fileExt: d.fileExt, pageCount: d.pageCount },
      href: docLink(d.id),
    });
  }

  const JOB_EVENTS = {
    SUMMARY_COMPACT: ['SUMMARY_GENERATED', 'summary', 'Compact'],
    SUMMARY_DETAILED: ['SUMMARY_GENERATED', 'summary', 'Detailed'],
    FLASHCARDS: ['FLASHCARDS_GENERATED', 'flashcards', null],
    STUDY_GUIDE: ['STUDY_GUIDE_GENERATED', 'guide', null],
  };
  for (const j of jobs) {
    const [type, tab, kind] = JOB_EVENTS[j.type];
    events.push({
      id: `job-${j.id}`, type, at: j.completedAt,
      title: j.document?.title ?? 'Document', detail: kind ? { kind } : {},
      href: docLink(j.documentId, tab),
    });
  }

  // One timeline entry per day of flashcard reviews (the user's own day).
  const reviewDays = new Map();
  for (const r of reviews) {
    const key = localDay(r.reviewedAt, tz);
    const day = reviewDays.get(key) ?? { at: r.reviewedAt, count: 0, ratings: { AGAIN: 0, HARD: 0, GOOD: 0, EASY: 0 }, decks: new Map() };
    day.count += 1;
    day.ratings[r.rating] += 1;
    if (r.deck) day.decks.set(r.deck.id, r.deck.name);
    reviewDays.set(key, day);
  }
  for (const [key, day] of reviewDays) {
    events.push({
      id: `reviews-${key}`, type: 'CARDS_REVIEWED', at: day.at,
      title: `Reviewed ${day.count} flashcard${day.count === 1 ? '' : 's'}`,
      detail: { count: day.count, ratings: day.ratings, decks: [...day.decks.values()].slice(0, 5) },
      href: '/progress',
    });
  }

  for (const a of attempts) {
    events.push({
      id: `attempt-${a.id}`, type: 'QUIZ_COMPLETED', at: a.finishedAt,
      title: a.quiz.title,
      detail: { score: a.score, correctCount: a.correctCount, totalQuestions: a.totalQuestions },
      href: a.quiz.documentId ? `/documents/${a.quiz.documentId}?tab=quiz&quiz=${a.quiz.id}&attempt=${a.id}` : null,
    });
  }

  // One entry per tutor conversation per day.
  const tutorDays = new Map();
  for (const m of answers) {
    const key = `${m.session.id}-${localDay(m.createdAt, tz)}`;
    const entry = tutorDays.get(key) ?? { at: m.createdAt, session: m.session, count: 0 };
    entry.count += 1;
    tutorDays.set(key, entry);
  }
  for (const [key, t] of tutorDays) {
    events.push({
      id: `tutor-${key}`, type: 'TUTOR_SESSION', at: t.at,
      title: t.session.title, detail: { answers: t.count },
      href: docLink(t.session.documentId, 'tutor'),
    });
  }

  for (const t of tasks) {
    events.push({
      id: `task-${t.id}`, type: 'TASK_COMPLETED', at: t.completedAt,
      title: t.title, detail: { mode: t.mode, target: t.target }, href: null,
    });
  }

  // Milestones are derived from the n-th real record, so they are exact.
  const [reviewMilestones, quizMilestones] = await Promise.all([
    milestoneTimes(REVIEW_MILESTONES, reviewTotal, async (n) =>
      (await db.reviewLog.findFirst({ where: { userId }, orderBy: { reviewedAt: 'asc' }, skip: n - 1, select: { reviewedAt: true } }))?.reviewedAt),
    milestoneTimes(QUIZ_MILESTONES, quizTotal, async (n) =>
      (await db.quizAttempt.findFirst({ where: { userId, status: 'COMPLETED' }, orderBy: { finishedAt: 'asc' }, skip: n - 1, select: { finishedAt: true } }))?.finishedAt),
  ]);
  for (const m of reviewMilestones) {
    if (m.at && m.at >= since) {
      events.push({ id: `ms-reviews-${m.threshold}`, type: 'MILESTONE', at: m.at, title: `${m.threshold} flashcards reviewed`, detail: { kind: 'reviews', threshold: m.threshold }, href: '/progress' });
    }
  }
  for (const m of quizMilestones) {
    if (m.at && m.at >= since) {
      const title = m.threshold === 1 ? 'First quiz completed' : `${m.threshold} quizzes completed`;
      events.push({ id: `ms-quizzes-${m.threshold}`, type: 'MILESTONE', at: m.at, title, detail: { kind: 'quizzes', threshold: m.threshold }, href: '/progress' });
    }
  }

  events.sort((a, b) => new Date(b.at) - new Date(a.at));
  return { events: events.slice(0, MAX_EVENTS), windowDays: WINDOW_DAYS, recommendations: await recommend(userId, now, db) };
}

/** Deterministic suggestions from real data — at most one of each kind. */
async function recommend(userId, now, db) {
  const [dueCount, recentAttempts, docs] = await Promise.all([
    db.flashcard.count({ where: { userId, dueAt: { lte: now } } }),
    db.quizAttempt.findMany({
      where: { userId, status: 'COMPLETED' },
      select: { id: true, score: true, finishedAt: true, quiz: { select: { id: true, title: true, documentId: true } } },
      orderBy: { finishedAt: 'desc' },
      take: 30,
    }),
    db.document.findMany({
      where: { userId, status: 'READY' },
      select: {
        id: true, title: true,
        summaries: { where: { content: { not: null } }, select: { id: true }, take: 1 },
        _count: { select: { decks: true, quizzes: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 25,
    }),
  ]);

  const out = [];
  if (dueCount > 0) {
    out.push({
      id: 'due-cards', kind: 'REVIEW_DUE', priority: 'HIGH',
      title: `Review ${dueCount} due flashcard${dueCount === 1 ? '' : 's'}`,
      reason: 'Spaced repetition works best when due cards are reviewed on time.',
      href: '/flashcards/due', action: 'Start review',
    });
  }

  // Latest attempt per quiz; suggest the weakest one under 70%.
  const latest = new Map();
  for (const a of recentAttempts) if (!latest.has(a.quiz.id)) latest.set(a.quiz.id, a);
  const weakest = [...latest.values()].filter((a) => a.score != null && a.score < 70).sort((a, b) => a.score - b.score)[0];
  if (weakest) {
    out.push({
      id: `weak-${weakest.quiz.id}`, kind: 'RETRY_QUIZ', priority: 'MEDIUM',
      title: `Revisit “${weakest.quiz.title}”`,
      reason: `Your latest score was ${Math.round(weakest.score)}%. Review the answers, then try again.`,
      href: weakest.quiz.documentId ? `/documents/${weakest.quiz.documentId}?tab=quiz&quiz=${weakest.quiz.id}&attempt=${weakest.id}` : '/progress',
      action: 'See results',
    });
  }

  const unsummarized = docs.find((d) => d.summaries.length === 0);
  if (unsummarized) {
    out.push({
      id: `summarize-${unsummarized.id}`, kind: 'SUMMARIZE', priority: 'MEDIUM',
      title: `Summarize “${unsummarized.title}”`,
      reason: 'A summary is the quickest way to get the big picture before going deeper.',
      href: docLink(unsummarized.id, 'summary'), action: 'Open summary',
    });
  }

  const untested = docs.find((d) => d.summaries.length > 0 && d._count.quizzes === 0);
  if (untested) {
    out.push({
      id: `quiz-${untested.id}`, kind: 'TAKE_QUIZ', priority: 'LOW',
      title: `Test yourself on “${untested.title}”`,
      reason: 'You have summarized it — a quick quiz shows what stuck.',
      href: docLink(untested.id, 'quiz'), action: 'Open quizzes',
    });
  }

  const noCards = docs.find((d) => d._count.decks === 0 && d.id !== unsummarized?.id);
  if (noCards) {
    out.push({
      id: `cards-${noCards.id}`, kind: 'MAKE_FLASHCARDS', priority: 'LOW',
      title: `Create flashcards for “${noCards.title}”`,
      reason: 'Flashcards turn what you read into long-term memory.',
      href: docLink(noCards.id, 'flashcards'), action: 'Open flashcards',
    });
  }

  if (docs.length === 0) {
    out.push({
      id: 'first-upload', kind: 'UPLOAD', priority: 'MEDIUM',
      title: 'Add your first study document',
      reason: 'Upload notes, slides or a chapter to unlock summaries, flashcards and quizzes.',
      href: '/library', action: 'Go to Library',
    });
  }
  return out.slice(0, 4);
}

journeyRouter.get('/dashboard/journey', async (req, res, next) => {
  try {
    const { tz } = querySchema.parse(req.query);
    res.json(await buildJourney(req.user.id, { tz }));
  } catch (err) {
    next(err);
  }
});
//
