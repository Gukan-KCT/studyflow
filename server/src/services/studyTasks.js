import { prisma } from '../lib/prisma.js';

/**
 * Dashboard to-do progress.
 *
 * AUTO tasks are not driven by an event log of their own. Each existing
 * activity already leaves exactly one durable, user-owned row:
 *   - a quiz attempt switches to COMPLETED once (resubmits return the saved result)
 *   - every flashcard rating writes one ReviewLog row in the same transaction
 *   - every summary run is a GenerationJob that ends COMPLETED / FAILED / CANCELLED
 *   - the tutor stores an ASSISTANT message only when an answer succeeds
 * Progress is therefore recounted from those rows inside the task's window
 * [trackFrom, dueAt]. Refreshes, retries or duplicate requests cannot inflate
 * it, failed / unfinished work is never matched, and deleted quizzes or
 * documents drop out with their cascaded rows. Once a task reaches its target
 * it is marked COMPLETED with a timestamp and stays completed.
 */

const SUMMARY_JOBS = ['SUMMARY_COMPACT', 'SUMMARY_DETAILED'];

export const METRICS = {
  QUIZZES_COMPLETED: {
    label: 'Complete quizzes',
    unit: 'quiz',
    category: 'QUIZ',
    description: 'Fully graded quiz attempts. Unfinished or failed gradings do not count.',
  },
  QUIZ_SCORE: {
    label: 'Score well on quizzes',
    unit: 'quiz',
    category: 'QUIZ',
    needsMinScore: true,
    description: 'Completed quiz attempts that reach your minimum score.',
  },
  CARDS_REVIEWED: {
    label: 'Review flashcards',
    unit: 'card',
    category: 'FLASHCARDS',
    description: 'Each flashcard you rate in a review session.',
  },
  SUMMARIES_GENERATED: {
    label: 'Summarize documents',
    unit: 'document',
    category: 'DOCUMENT',
    description: 'Different documents with a successfully generated summary.',
  },
  DOCUMENTS_ADDED: {
    label: 'Add study documents',
    unit: 'document',
    category: 'DOCUMENT',
    description: 'Uploaded documents that finished processing and are ready to study.',
  },
  TUTOR_ANSWERS: {
    label: 'Ask the AI tutor',
    unit: 'answer',
    category: 'AI',
    description: 'Questions the AI tutor answered for you.',
  },
  LEARNING_ACTIVITIES: {
    label: 'Any learning activity',
    unit: 'activity',
    category: 'GOAL',
    description: 'Flashcard reviews, completed quizzes and tutor answers combined.',
  },
};

export const METRIC_KEYS = Object.keys(METRICS);
export const CATEGORIES = ['GENERAL', 'DOCUMENT', 'FLASHCARDS', 'QUIZ', 'GOAL', 'AI'];
export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH'];

/** Public catalog for the task form: only metrics the server can verify. */
export function metricCatalog() {
  return METRIC_KEYS.map((key) => {
    const { label, unit, category, description, needsMinScore = false } = METRICS[key];
    return { key, label, unit, category, description, needsMinScore };
  });
}

function windowFor(task) {
  const range = { gte: task.trackFrom };
  if (task.dueAt) range.lte = task.dueAt;
  return range;
}

/** Number of verifiable activities matching the task's metric and window. */
export async function countActivity(userId, task, db = prisma) {
  const when = windowFor(task);
  switch (task.metric) {
    case 'QUIZZES_COMPLETED':
      return db.quizAttempt.count({ where: { userId, status: 'COMPLETED', finishedAt: when } });
    case 'QUIZ_SCORE':
      return db.quizAttempt.count({
        where: { userId, status: 'COMPLETED', finishedAt: when, score: { gte: task.minScore ?? 0 } },
      });
    case 'CARDS_REVIEWED':
      return db.reviewLog.count({ where: { userId, reviewedAt: when } });
    case 'SUMMARIES_GENERATED': {
      const docs = await db.generationJob.groupBy({
        by: ['documentId'],
        where: { userId, type: { in: SUMMARY_JOBS }, status: 'COMPLETED', completedAt: when, documentId: { not: null } },
      });
      return docs.length;
    }
    case 'DOCUMENTS_ADDED':
      return db.document.count({ where: { userId, status: 'READY', createdAt: when } });
    case 'TUTOR_ANSWERS':
      return db.chatMessage.count({ where: { userId, role: 'ASSISTANT', createdAt: when } });
    case 'LEARNING_ACTIVITIES': {
      const [reviews, quizzes, answers] = await Promise.all([
        db.reviewLog.count({ where: { userId, reviewedAt: when } }),
        db.quizAttempt.count({ where: { userId, status: 'COMPLETED', finishedAt: when } }),
        db.chatMessage.count({ where: { userId, role: 'ASSISTANT', createdAt: when } }),
      ]);
      return reviews + quizzes + answers;
    }
    default:
      return 0;
  }
}

/**
 * Recount every pending AUTO task of one user and complete those that reached
 * their target. Completion uses a conditional update, so concurrent
 * evaluations complete a task exactly once.
 */
export async function evaluateTasks(userId, db = prisma) {
  const pending = await db.studyTask.findMany({ where: { userId, mode: 'AUTO', status: 'PENDING' } });
  await Promise.all(
    pending.map(async (task) => {
      if (!METRICS[task.metric] || !task.target) return;
      const count = await countActivity(userId, task, db);
      if (count >= task.target) {
        await db.studyTask.updateMany({
          where: { id: task.id, userId, status: 'PENDING' },
          data: { status: 'COMPLETED', progress: task.target, completedAt: new Date() },
        });
      } else if (count !== task.progress) {
        await db.studyTask.updateMany({ where: { id: task.id, userId, status: 'PENDING' }, data: { progress: count } });
      }
    })
  );
}
//
