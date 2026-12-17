import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { badRequest, notFound } from '../errors.js';
import { CATEGORIES, DIFFICULTIES, METRICS, METRIC_KEYS, PRIORITIES, metricCatalog, refreshTaskProgress } from '../services/studyTasks.js';
import { deleteTaskKeepingReward, updateTaskWithReward } from '../services/game/activity.js';
import { growthRules } from '../services/game/growth.js';

export const studyTasksRouter = Router();
studyTasksRouter.use(attachUser, requireAuth);

const MAX_TASKS = 200;
const DAY = 24 * 60 * 60 * 1000;

const isoDate = z.string().datetime({ offset: true }).transform((s) => new Date(s));
const text = (max) => z.string().trim().max(max);

const createSchema = z.object({
  title: text(200).min(1, 'Give the task a title'),
  description: text(1000).optional().nullable(),
  category: z.enum(CATEGORIES).optional(),
  priority: z.enum(PRIORITIES).default('MEDIUM'),
  difficulty: z.enum(DIFFICULTIES).default('MEDIUM'),
  estimatedMinutes: z.number().int().min(1).max(1440).optional().nullable(),
  mode: z.enum(['MANUAL', 'AUTO']).default('MANUAL'),
  metric: z.enum(METRIC_KEYS).optional(),
  target: z.number().int().min(1).max(1000).optional(),
  minScore: z.number().int().min(1).max(100).optional(),
  trackFrom: isoDate.optional(),
  dueAt: isoDate.optional().nullable(),
});

const updateSchema = z.object({
  title: text(200).min(1).optional(),
  description: text(1000).optional().nullable(),
  category: z.enum(CATEGORIES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  difficulty: z.enum(DIFFICULTIES).optional(),
  estimatedMinutes: z.number().int().min(1).max(1440).optional().nullable(),
  dueAt: isoDate.optional().nullable(),
  target: z.number().int().min(1).max(1000).optional(),
  minScore: z.number().int().min(1).max(100).optional(),
  completed: z.boolean().optional(),
});

function publicTask(t) {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    category: t.category,
    priority: t.priority,
    difficulty: t.difficulty,
    estimatedMinutes: t.estimatedMinutes,
    mode: t.mode,
    metric: t.metric,
    target: t.target,
    minScore: t.minScore,
    trackFrom: t.trackFrom,
    dueAt: t.dueAt,
    status: t.status,
    progress: t.progress,
    completedAt: t.completedAt,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

async function listTasks(userId) {
  await refreshTaskProgress(userId);
  const tasks = await prisma.studyTask.findMany({
    where: { userId },
    orderBy: [{ status: 'desc' }, { createdAt: 'desc' }], // PENDING before COMPLETED
    take: MAX_TASKS,
  });
  return tasks.map(publicTask);
}

async function findOwnedTask(req) {
  const task = await prisma.studyTask.findUnique({ where: { id: req.params.id } });
  if (!task || task.userId !== req.user.id) throw notFound('Task not found');
  return task;
}

const uuidParam = z.object({ id: z.string().uuid() });

// Listing recounts progress, so the Dashboard sees it move by simply refetching.
studyTasksRouter.get('/tasks', async (req, res, next) => {
  try {
    res.json({ tasks: await listTasks(req.user.id), metrics: metricCatalog(), growthRules: growthRules() });
  } catch (err) {
    next(err);
  }
});

studyTasksRouter.post('/tasks', async (req, res, next) => {
  try {
    const data = createSchema.parse(req.body ?? {});
    const now = Date.now();
    const count = await prisma.studyTask.count({ where: { userId: req.user.id } });
    if (count >= MAX_TASKS) throw badRequest(`You can keep up to ${MAX_TASKS} tasks — delete some finished ones first.`);

    const base = {
      userId: req.user.id,
      title: data.title,
      description: data.description || null,
      priority: data.priority,
      difficulty: data.difficulty,
      estimatedMinutes: data.estimatedMinutes ?? null,
      dueAt: data.dueAt ?? null,
    };
    let record;
    if (data.mode === 'AUTO') {
      if (!data.metric) throw badRequest('Choose which activity completes this task');
      if (!data.target) throw badRequest('Set a target number');
      const metric = METRICS[data.metric];
      if (metric.needsMinScore && !data.minScore) throw badRequest('Set the minimum quiz score');
      // Counting starts when the task is created unless the user picks an earlier
      // start (e.g. "today" or "this week"); never in the future, at most a year back.
      const trackFrom = data.trackFrom ?? new Date(now);
      if (trackFrom.getTime() > now + 60_000) throw badRequest('Tracking cannot start in the future');
      if (trackFrom.getTime() < now - 366 * DAY) throw badRequest('Tracking can start at most a year back');
      if (base.dueAt && base.dueAt <= trackFrom) throw badRequest('The deadline must be after tracking starts');
      record = {
        ...base,
        mode: 'AUTO',
        category: data.category ?? metric.category,
        metric: data.metric,
        target: data.target,
        minScore: metric.needsMinScore ? data.minScore : null,
        trackFrom,
      };
    } else {
      record = { ...base, mode: 'MANUAL', category: data.category ?? 'GENERAL', trackFrom: new Date(now) };
    }

    const created = await prisma.studyTask.create({ data: record });
    if (created.mode === 'AUTO') await refreshTaskProgress(req.user.id);
    const task = await prisma.studyTask.findUnique({ where: { id: created.id } });
    res.status(201).json({ task: publicTask(task) });
  } catch (err) {
    next(err);
  }
});

studyTasksRouter.patch('/tasks/:id', async (req, res, next) => {
  try {
    uuidParam.parse(req.params);
    const task = await findOwnedTask(req);
    const data = updateSchema.parse(req.body ?? {});
    const patch = {};
    for (const key of ['title', 'priority', 'category', 'difficulty', 'estimatedMinutes']) if (data[key] !== undefined) patch[key] = data[key];
    if (data.description !== undefined) patch.description = data.description || null;
    if (data.dueAt !== undefined) {
      if (data.dueAt && task.mode === 'AUTO' && data.dueAt <= task.trackFrom) {
        throw badRequest('The deadline must be after tracking starts');
      }
      patch.dueAt = data.dueAt;
    }

    if (data.completed !== undefined) {
      patch.status = data.completed ? 'COMPLETED' : 'PENDING';
      patch.completedAt = data.completed ? (task.completedAt ?? new Date()) : null;
    }

    if (data.target !== undefined || data.minScore !== undefined) {
      if (task.mode !== 'AUTO') throw badRequest('Only automatic tasks have a target');
      if (task.status === 'COMPLETED') throw badRequest('This task is already complete');
      if (data.target !== undefined) patch.target = data.target;
      if (data.minScore !== undefined && METRICS[task.metric]?.needsMinScore) patch.minScore = data.minScore;
    }

    // A first completion also grows the student's tree, in the same transaction.
    if (data.completed) {
      if (task.mode === 'AUTO') await refreshTaskProgress(req.user.id); // its last count before it is closed
      const { task: saved, reward } = await updateTaskWithReward(req.user.id, task.id, patch);
      if (!saved) throw notFound('Task not found');
      return res.json({ task: publicTask(saved), reward });
    }

    // Conditional on the owner, so a concurrent ownership change cannot slip through.
    await prisma.studyTask.updateMany({ where: { id: task.id, userId: req.user.id }, data: patch });
    if (task.mode === 'AUTO') await refreshTaskProgress(req.user.id);
    const updated = await prisma.studyTask.findUnique({ where: { id: task.id } });
    res.json({ task: publicTask(updated) });
  } catch (err) {
    next(err);
  }
});

studyTasksRouter.delete('/tasks/:id', async (req, res, next) => {
  try {
    uuidParam.parse(req.params);
    const task = await findOwnedTask(req);
    // XP already earned for the task stays in the reward ledger.
    await deleteTaskKeepingReward(req.user.id, task);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
//
