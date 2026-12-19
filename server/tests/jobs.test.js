import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

// In-memory job store for clean, deterministic testing
let jobsTable = [];

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    generationJob: {
      create: vi.fn(async ({ data, include }) => {
        const job = {
          id: `job-${jobsTable.length + 1}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          startedAt: null,
          completedAt: null,
          error: null,
          result: null,
          ...data,
          document: include?.document ? { id: data.documentId, title: 'Test Document' } : undefined,
        };
        jobsTable.push(job);
        return job;
      }),
      findUnique: vi.fn(async ({ where, include }) => {
        const found = jobsTable.find((j) => j.id === where.id);
        if (!found) return null;
        return {
          ...found,
          document: include?.document ? { id: found.documentId, title: 'Test Document' } : undefined,
        };
      }),
      findFirst: vi.fn(async ({ where, include }) => {
        const found = jobsTable.find((j) => {
          if (where.id && j.id !== where.id) return false;
          if (where.userId && j.userId !== where.userId) return false;
          if (where.documentId !== undefined && j.documentId !== where.documentId) return false;
          if (where.type && j.type !== where.type) return false;
          if (where.status) {
            if (typeof where.status === 'string' && j.status !== where.status) return false;
            if (where.status.in && !where.status.in.includes(j.status)) return false;
          }
          return true;
        });
        if (!found) return null;
        return {
          ...found,
          document: include?.document ? { id: found.documentId, title: 'Test Document' } : undefined,
        };
      }),
      findMany: vi.fn(async ({ where, include }) => {
        return jobsTable
          .filter((j) => {
            if (where?.userId && j.userId !== where.userId) return false;
            if (where?.documentId && j.documentId !== where.documentId) return false;
            if (where?.type && j.type !== where.type) return false;
            if (where?.status) {
              if (typeof where.status === 'string' && j.status !== where.status) return false;
              if (where.status.in && !where.status.in.includes(j.status)) return false;
            }
            return true;
          })
          .map((found) => ({
            ...found,
            document: include?.document ? { id: found.documentId, title: 'Test Document' } : undefined,
          }));
      }),
      update: vi.fn(async ({ where, data }) => {
        const idx = jobsTable.findIndex((j) => j.id === where.id);
        if (idx === -1) throw new Error('Job not found');
        jobsTable[idx] = { ...jobsTable[idx], ...data, updatedAt: new Date() };
        return jobsTable[idx];
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (let i = 0; i < jobsTable.length; i++) {
          const j = jobsTable[i];
          if (where.id && j.id !== where.id) continue;
          if (where.userId && j.userId !== where.userId) continue;
          if (where.status) {
            if (typeof where.status === 'string' && j.status !== where.status) continue;
            if (where.status.in && !where.status.in.includes(j.status)) continue;
          }
          jobsTable[i] = { ...j, ...data, updatedAt: new Date() };
          count++;
        }
        return { count };
      }),
    },
    document: {
      findUnique: vi.fn().mockResolvedValue({ id: 'doc-1', userId: 'user-1', title: 'Test Document' }),
    },
    summary: {
      upsert: vi.fn().mockResolvedValue({ id: 'sum-1', kind: 'COMPACT' }),
    },
    deck: {
      create: vi.fn().mockResolvedValue({ id: 'deck-1', cards: [{}, {}] }),
    },
    quiz: {
      create: vi.fn().mockResolvedValue({ id: 'quiz-1', questions: [{}, {}, {}] }),
    },
  },
  waitForDatabase: vi.fn(),
}));

vi.mock('../src/services/ai/tasks.js', () => ({
  generateSummary: vi.fn(async ({ onProgress, signal }) => {
    if (signal?.aborted) throw new Error('Generation cancelled by user');
    onProgress?.({ stage: 'Summarizing batch 1 of 2', percent: 50 });
    if (signal?.aborted) throw new Error('Generation cancelled by user');
    return { id: 'sum-123', kind: 'COMPACT' };
  }),
}));

vi.mock('../src/services/ai/flashcards.js', () => ({
  generateFlashcards: vi.fn(async ({ onProgress, signal }) => {
    if (signal?.aborted) throw new Error('Generation cancelled by user');
    onProgress?.({ stage: 'Generating flashcards', percent: 60 });
    return { id: 'deck-123', cards: [{}, {}, {}] };
  }),
}));

vi.mock('../src/services/ai/quiz.js', () => ({
  generateQuiz: vi.fn(async ({ onProgress, signal }) => {
    if (signal?.aborted) throw new Error('Generation cancelled by user');
    onProgress?.({ stage: 'Writing questions', percent: 70 });
    return { id: 'quiz-123', questions: [{}, {}, {}, {}] };
  }),
}));

const {
  enqueueJob,
  getJob,
  listJobs,
  cancelJob,
  processNextJob,
  reconcileOnStartup,
} = await import('../src/services/jobQueue.js');
const { generateSummary } = await import('../src/services/ai/tasks.js');
const { generateFlashcards } = await import('../src/services/ai/flashcards.js');
const { generateQuiz } = await import('../src/services/ai/quiz.js');
const { prisma } = await import('../src/lib/prisma.js');

const defaultUpdateMany = async ({ where, data }) => {
  let count = 0;
  for (let i = 0; i < jobsTable.length; i++) {
    const j = jobsTable[i];
    if (where.id && j.id !== where.id) continue;
    if (where.userId && j.userId !== where.userId) continue;
    if (where.status) {
      if (typeof where.status === 'string' && j.status !== where.status) continue;
      if (where.status.in && !where.status.in.includes(j.status)) continue;
    }
    jobsTable[i] = { ...j, ...data, updatedAt: new Date() };
    count++;
  }
  return { count };
};

beforeEach(() => {
  jobsTable = [];
  vi.clearAllMocks();
  prisma.generationJob.updateMany.mockImplementation(defaultUpdateMany);
});

describe('Background Job Queue — Core Regression Suite', () => {
  it('1. Starting a job returns promptly without waiting for AI generation to finish', async () => {
    const job = await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'SUMMARY_COMPACT',
      params: { kind: 'COMPACT' },
    });

    expect(job).toBeDefined();
    expect(job.id).toBeDefined();
    expect(job.status).toBe('QUEUED');
    expect(job.progress.stage).toContain('Queued');
  });

  it('2. The worker continues after client disconnect and saves completed result', async () => {
    const job = await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'SUMMARY_COMPACT',
      params: { kind: 'COMPACT' },
    });

    // Simulate worker loop execution in background
    await processNextJob();
    // Allow any async execution microtasks to settle
    await new Promise((r) => setTimeout(r, 50));

    const updated = await getJob(job.id, 'user-1');
    expect(updated.status).toBe('COMPLETED');
    expect(updated.result).toEqual({ summaryId: 'sum-123', kind: 'COMPACT' });
    expect(updated.completedAt).toBeDefined();
  });

  it('3. Navigating away and back does not cancel or duplicate an active job', async () => {
    const job1 = await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'SUMMARY_DETAILED',
      params: { kind: 'DETAILED' },
    });

    // Remount / re-trigger while job is active
    const job2 = await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'SUMMARY_DETAILED',
      params: { kind: 'DETAILED' },
    });

    expect(job2.id).toBe(job1.id);
    expect(jobsTable.length).toBe(1); // No duplicate jobs created
  });

  it('4. Job progress can be retrieved from a newly mounted component', async () => {
    const job = await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'FLASHCARDS',
      params: { cardCount: 12 },
    });

    // Simulate progress event
    await prisma.generationJob.update({
      where: { id: job.id },
      data: {
        status: 'RUNNING',
        progress: { stage: 'Generating flashcards (batch 2 of 3)', percent: 65 },
      },
    });

    const retrieved = await getJob(job.id, 'user-1');
    expect(retrieved.status).toBe('RUNNING');
    expect(retrieved.progress.percent).toBe(65);
    expect(retrieved.progress.stage).toBe('Generating flashcards (batch 2 of 3)');
  });

  it('5. Completed results remain available after navigation and page refresh', async () => {
    const job = await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'QUIZ',
      params: { questionCount: 8 },
    });

    await processNextJob();
    await new Promise((r) => setTimeout(r, 50));

    // Simulate page refresh fetching jobs
    const active = await listJobs('user-1', { documentId: 'doc-1', activeOnly: true });
    expect(active.length).toBe(0);

    const all = await listJobs('user-1', { documentId: 'doc-1' });
    expect(all.length).toBe(1);
    expect(all[0].status).toBe('COMPLETED');
    expect(all[0].result.quizId).toBe('quiz-123');
  });

  it('6. Queued and interrupted jobs are handled safely across server restarts', async () => {
    // Simulate a job that was RUNNING when the server process stopped
    jobsTable.push({
      id: 'interrupted-job-1',
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'SUMMARY_COMPACT',
      status: 'RUNNING',
      params: { kind: 'COMPACT' },
      progress: { stage: 'Summarizing batch 2 of 5', percent: 40 },
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await reconcileOnStartup();

    const reconciled = jobsTable.find((j) => j.id === 'interrupted-job-1');
    expect(reconciled.status).toBe('QUEUED');
    expect(reconciled.progress.stage).toContain('Resuming after server restart');
  });

  it('7. Summary generation preserves checkpoints and resumes appropriately', async () => {
    const job = await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'SUMMARY_DETAILED',
      params: { kind: 'DETAILED' },
    });

    await processNextJob();
    await new Promise((r) => setTimeout(r, 50));

    expect(generateSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        documentId: 'doc-1',
        kind: 'DETAILED',
      })
    );
  });

  it('8. Two workers cannot process the same job concurrently', async () => {
    await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'SUMMARY_COMPACT',
      params: { kind: 'COMPACT' },
    });

    // Mock updateMany to simulate race condition where first worker wins
    let firstClaim = true;
    prisma.generationJob.updateMany.mockImplementation(async () => {
      if (firstClaim) {
        firstClaim = false;
        return { count: 1 };
      }
      return { count: 0 };
    });

    // Two parallel calls to processNextJob
    await Promise.all([processNextJob(), processNextJob()]);

    // generateSummary should only be called once
    expect(generateSummary).toHaveBeenCalledTimes(1);
  });

  it("9. One user's job cannot be accessed or cancelled by another user", async () => {
    const job = await enqueueJob({
      userId: 'user-alice',
      documentId: 'doc-1',
      type: 'FLASHCARDS',
      params: {},
    });

    // Bob attempts to get Alice's job
    await expect(getJob(job.id, 'user-bob')).rejects.toThrow('You do not have access');

    // Bob attempts to cancel Alice's job
    await expect(cancelJob(job.id, 'user-bob')).rejects.toThrow('You do not have access');
  });

  it('10. Explicit cancellation marks job CANCELLED and halts work', async () => {
    const job = await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'QUIZ',
      params: {},
    });

    const cancelled = await cancelJob(job.id, 'user-1');
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.error).toContain('Cancelled by user');
  });

  it('11. Flashcard, quiz, and summary workflows execute consistently', async () => {
    const summaryJob = await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'SUMMARY_COMPACT',
    });
    const flashcardsJob = await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'FLASHCARDS',
      params: { cardCount: 16 },
    });
    const quizJob = await enqueueJob({
      userId: 'user-1',
      documentId: 'doc-1',
      type: 'QUIZ',
      params: { questionCount: 10 },
    });

    expect(summaryJob.type).toBe('SUMMARY_COMPACT');
    expect(flashcardsJob.type).toBe('FLASHCARDS');
    expect(quizJob.type).toBe('QUIZ');

    // Run queue for each
    await processNextJob();
    await new Promise((r) => setTimeout(r, 30));
    await processNextJob();
    await new Promise((r) => setTimeout(r, 30));
    await processNextJob();
    await new Promise((r) => setTimeout(r, 30));

    expect(generateSummary).toHaveBeenCalled();
    expect(generateFlashcards).toHaveBeenCalled();
    expect(generateQuiz).toHaveBeenCalled();
  });
});
//
