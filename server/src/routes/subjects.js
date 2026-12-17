import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { notFound, badRequest } from '../errors.js';

export const subjectsRouter = Router();
subjectsRouter.use(attachUser, requireAuth);

const ColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a hex value like #6366f1')
  .optional()
  .nullable();

const CreateSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80),
  color: ColorSchema,
  parentId: z.string().uuid().optional().nullable(),
});

const UpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  color: ColorSchema,
  parentId: z.string().uuid().nullable().optional(),
});

/** Walk to the root and reject chains that would loop or exceed a sane depth. */
async function assertNoCycle(subjectId, parentId, userId) {
  if (!parentId) return;
  if (parentId === subjectId) throw badRequest('A subject cannot be its own parent');
  let current = parentId;
  for (let depth = 0; depth < 10; depth++) {
    const node = await prisma.subject.findUnique({ where: { id: current } });
    if (!node || node.userId !== userId) throw badRequest('Parent subject not found');
    if (node.parentId === subjectId || node.id === subjectId) {
      throw badRequest('This parent would create a folder cycle');
    }
    if (!node.parentId) return;
    current = node.parentId;
  }
  throw badRequest('Folder nesting is too deep (max 10 levels)');
}

subjectsRouter.get('/subjects', async (req, res, next) => {
  try {
    const subjects = await prisma.subject.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: 'asc' },
      include: { _count: { select: { documents: true, children: true } } },
    });
    res.json({ subjects });
  } catch (err) {
    next(err);
  }
});

subjectsRouter.post('/subjects', async (req, res, next) => {
  try {
    const data = CreateSchema.parse(req.body);
    if (data.parentId) {
      const parent = await prisma.subject.findUnique({ where: { id: data.parentId } });
      if (!parent || parent.userId !== req.user.id) throw badRequest('Parent subject not found');
    }
    const subject = await prisma.subject.create({
      data: { userId: req.user.id, name: data.name, color: data.color ?? null, parentId: data.parentId ?? null },
    });
    res.status(201).json({ subject });
  } catch (err) {
    next(err);
  }
});

subjectsRouter.patch('/subjects/:id', async (req, res, next) => {
  try {
    const existing = await prisma.subject.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.userId !== req.user.id) throw notFound('Subject not found');
    const data = UpdateSchema.parse(req.body);
    if (data.parentId !== undefined) {
      await assertNoCycle(existing.id, data.parentId, req.user.id);
    }
    const subject = await prisma.subject.update({
      where: { id: existing.id },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.color !== undefined ? { color: data.color } : {}),
        ...(data.parentId !== undefined ? { parentId: data.parentId } : {}),
      },
    });
    res.json({ subject });
  } catch (err) {
    next(err);
  }
});

subjectsRouter.delete('/subjects/:id', async (req, res, next) => {
  try {
    const existing = await prisma.subject.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.userId !== req.user.id) throw notFound('Subject not found');
    await prisma.subject.delete({ where: { id: existing.id } }); // documents fall back to Unfiled (SetNull)
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
//
