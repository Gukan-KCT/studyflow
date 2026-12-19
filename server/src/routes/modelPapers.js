import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { notFound, badRequest } from '../errors.js';
import { enqueueJob, publicJob } from '../services/jobQueue.js';
import { validateAndReconcileBlueprint } from '../services/ai/patternAnalyzer.js';

export const modelPapersRouter = Router();
modelPapersRouter.use(attachUser, requireAuth);

async function findOwnedDocument(req) {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc || doc.userId !== req.user.id) throw notFound('Document not found');
  return doc;
}

/**
 * List examination blueprints for a document.
 */
modelPapersRouter.get('/documents/:id/blueprints', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    const blueprints = await prisma.examBlueprint.findMany({
      where: { documentId: doc.id, userId: req.user.id },
      orderBy: { updatedAt: 'desc' },
    });
    res.json({ blueprints });
  } catch (err) {
    next(err);
  }
});

/**
 * Get blueprint by ID.
 */
modelPapersRouter.get('/blueprints/:id', async (req, res, next) => {
  try {
    const blueprint = await prisma.examBlueprint.findUnique({
      where: { id: req.params.id },
    });
    if (!blueprint || blueprint.userId !== req.user.id) throw notFound('Blueprint not found');
    res.json({ blueprint });
  } catch (err) {
    next(err);
  }
});

/**
 * Update / manually correct an examination blueprint.
 */
modelPapersRouter.put('/blueprints/:id', async (req, res, next) => {
  try {
    const blueprint = await prisma.examBlueprint.findUnique({
      where: { id: req.params.id },
    });
    if (!blueprint || blueprint.userId !== req.user.id) throw notFound('Blueprint not found');

    const updateSchema = z.object({
      title: z.string().trim().min(1).optional(),
      durationMinutes: z.number().int().min(15).max(360).optional(),
      totalMarks: z.number().int().min(1).optional(),
      instructions: z.array(z.string()).optional(),
      sections: z.array(z.any()).min(1).optional(),
      difficultyProfile: z.any().optional(),
    });

    const validatedInput = updateSchema.parse(req.body);

    const merged = {
      ...blueprint,
      ...validatedInput,
      sections: validatedInput.sections || blueprint.sections,
    };

    const reconciliation = validateAndReconcileBlueprint(merged);

    const updated = await prisma.examBlueprint.update({
      where: { id: blueprint.id },
      data: {
        title: reconciliation.sanitized.title,
        durationMinutes: reconciliation.sanitized.durationMinutes,
        totalMarks: reconciliation.sanitized.totalMarks,
        instructions: reconciliation.sanitized.instructions,
        sections: reconciliation.sanitized.sections,
        difficultyProfile: reconciliation.sanitized.difficultyProfile,
        isCustomized: true,
        validationStatus: reconciliation.isValid ? 'VALID' : 'INVALID',
        validationErrors: reconciliation.errors,
      },
    });

    res.json({
      blueprint: updated,
      warnings: reconciliation.warnings,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Approve an examination blueprint for model paper generation.
 */
modelPapersRouter.post('/blueprints/:id/approve', async (req, res, next) => {
  try {
    const blueprint = await prisma.examBlueprint.findUnique({
      where: { id: req.params.id },
    });
    if (!blueprint || blueprint.userId !== req.user.id) throw notFound('Blueprint not found');

    const reconciliation = validateAndReconcileBlueprint(blueprint);
    if (!reconciliation.isValid) {
      throw badRequest(`Cannot approve invalid blueprint: ${reconciliation.errors.join('; ')}`);
    }

    // Un-approve sibling blueprints for this document to make this the active approved one
    await prisma.examBlueprint.updateMany({
      where: { documentId: blueprint.documentId, userId: req.user.id, isApproved: true },
      data: { isApproved: false },
    });

    const approved = await prisma.examBlueprint.update({
      where: { id: blueprint.id },
      data: { isApproved: true },
    });

    res.json({ blueprint: approved });
  } catch (err) {
    next(err);
  }
});

/**
 * Trigger model question paper generation for a document.
 */
modelPapersRouter.post('/documents/:id/model-papers', aiLimiter, async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    if (doc.status !== 'READY') {
      throw badRequest('Document is not ready for generation');
    }

    const bodySchema = z.object({
      blueprintId: z.string().uuid().optional(),
      paperNumber: z.number().int().min(1).default(1),
      title: z.string().trim().optional(),
      hasAnswerKey: z.boolean().default(true),
    });
    const parsedBody = bodySchema.parse(req.body || {});

    // Resolve blueprint
    let blueprint = null;
    if (parsedBody.blueprintId) {
      blueprint = await prisma.examBlueprint.findUnique({ where: { id: parsedBody.blueprintId } });
    }
    if (!blueprint) {
      blueprint = await prisma.examBlueprint.findFirst({
        where: { documentId: doc.id, isApproved: true },
        orderBy: { updatedAt: 'desc' },
      });
    }
    if (!blueprint) {
      blueprint = await prisma.examBlueprint.findFirst({
        where: { documentId: doc.id },
        orderBy: { updatedAt: 'desc' },
      });
    }
    if (!blueprint) {
      throw badRequest('No examination blueprint found. Please upload a sample paper and analyze its pattern first.');
    }

    // Determine paper number if not explicitly set
    let paperNumber = parsedBody.paperNumber;
    if (!req.body?.paperNumber) {
      const existingCount = await prisma.modelQuestionPaper.count({
        where: { documentId: doc.id, userId: req.user.id },
      });
      paperNumber = existingCount + 1;
    }

    const job = await enqueueJob({
      userId: req.user.id,
      documentId: doc.id,
      type: 'MODEL_PAPER',
      params: {
        blueprintId: blueprint.id,
        paperNumber,
        options: {
          title: parsedBody.title,
          hasAnswerKey: parsedBody.hasAnswerKey,
        },
      },
    });

    res.status(202).json({
      message: 'Model question paper generation queued',
      job,
      blueprintId: blueprint.id,
      paperNumber,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * List all generated model question papers for a document.
 */
modelPapersRouter.get('/documents/:id/model-papers', async (req, res, next) => {
  try {
    const doc = await findOwnedDocument(req);
    const modelPapers = await prisma.modelQuestionPaper.findMany({
      where: { documentId: doc.id, userId: req.user.id },
      orderBy: { createdAt: 'desc' },
      include: {
        blueprint: { select: { id: true, title: true, isApproved: true } },
        _count: { select: { questions: true, sections: true, attempts: true } },
      },
    });

    // Check for any currently active background job for this document
    const activeJob = await prisma.generationJob.findFirst({
      where: {
        documentId: doc.id,
        userId: req.user.id,
        type: 'MODEL_PAPER',
        status: { in: ['QUEUED', 'RUNNING'] },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ modelPapers, activeJob: activeJob ? publicJob(activeJob) : null });
  } catch (err) {
    next(err);
  }
});

/**
 * Get full model question paper by ID.
 */
modelPapersRouter.get('/model-papers/:id', async (req, res, next) => {
  try {
    const paper = await prisma.modelQuestionPaper.findUnique({
      where: { id: req.params.id },
      include: {
        blueprint: true,
        document: { select: { id: true, title: true, originalFilename: true } },
        sections: { orderBy: { idx: 'asc' } },
        questions: { orderBy: { idx: 'asc' } },
      },
    });
    if (!paper || paper.userId !== req.user.id) throw notFound('Model question paper not found');

    res.json({ modelPaper: paper });
  } catch (err) {
    next(err);
  }
});

/**
 * Delete a generated model question paper.
 */
modelPapersRouter.delete('/model-papers/:id', async (req, res, next) => {
  try {
    const paper = await prisma.modelQuestionPaper.findUnique({
      where: { id: req.params.id },
    });
    if (!paper || paper.userId !== req.user.id) throw notFound('Model question paper not found');

    await prisma.modelQuestionPaper.delete({ where: { id: paper.id } });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * Export model question paper as formatted Markdown / text.
 */
modelPapersRouter.get('/model-papers/:id/export', async (req, res, next) => {
  try {
    const paper = await prisma.modelQuestionPaper.findUnique({
      where: { id: req.params.id },
      include: {
        sections: { orderBy: { idx: 'asc' } },
        questions: { orderBy: { idx: 'asc' } },
      },
    });
    if (!paper || paper.userId !== req.user.id) throw notFound('Model question paper not found');

    const lines = [];
    lines.push(`================================================================================`);
    lines.push(`${paper.title.toUpperCase()}`);
    lines.push(`Time Allowed: ${paper.durationMinutes} Minutes                     Maximum Marks: ${paper.totalMarks}`);
    lines.push(`================================================================================\n`);

    if (Array.isArray(paper.instructions) && paper.instructions.length > 0) {
      lines.push(`GENERAL INSTRUCTIONS:`);
      paper.instructions.forEach((ins, idx) => lines.push(`${idx + 1}. ${ins}`));
      lines.push(`\n--------------------------------------------------------------------------------\n`);
    }

    for (const sec of paper.sections) {
      lines.push(`\n${sec.sectionTitle.toUpperCase()}`);
      if (sec.instructions) lines.push(`[${sec.instructions}]`);
      lines.push(`(Marks: ${sec.totalMarks})\n`);

      const secQuestions = paper.questions.filter((q) => q.sectionKey === sec.sectionKey);
      for (const q of secQuestions) {
        if (q.isInternalChoice && q.choiceLabel === 'OR') {
          lines.push(`\n              — OR —              \n`);
        }
        lines.push(`${q.questionNumber}. ${q.prompt}   [${q.marks} Marks]`);
        if (Array.isArray(q.options) && q.options.length > 0) {
          q.options.forEach((opt, oIdx) => {
            lines.push(`    ${String.fromCharCode(65 + oIdx)}) ${opt}`);
          });
        }
        lines.push('');
      }
      lines.push(`--------------------------------------------------------------------------------`);
    }

    if (req.query.includeAnswers === 'true' && paper.hasAnswerKey) {
      lines.push(`\n\n================================================================================`);
      lines.push(`ANSWER KEY & MARKING SCHEME`);
      lines.push(`================================================================================\n`);

      for (const q of paper.questions) {
        lines.push(`QUESTION ${q.questionNumber}:`);
        lines.push(`Answer: ${q.answer}`);
        if (q.markingScheme) {
          lines.push(`Marking Scheme: ${q.markingScheme}`);
        }
        lines.push(`--------------------------------------------------------------------------------\n`);
      }
    }

    const outputText = lines.join('\n');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(paper.title.replace(/[^a-zA-Z0-9_-]/g, '_'))}.txt`
    );
    res.send(outputText);
  } catch (err) {
    next(err);
  }
});

/**
 * Submit or record a practice attempt on a model question paper.
 */
modelPapersRouter.post('/model-papers/:id/attempts', async (req, res, next) => {
  try {
    const paper = await prisma.modelQuestionPaper.findUnique({
      where: { id: req.params.id },
      include: { questions: { select: { id: true, marks: true } } },
    });
    if (!paper || paper.userId !== req.user.id) throw notFound('Model question paper not found');

    const attemptSchema = z.object({
      answers: z.array(z.object({
        questionId: z.string().uuid(),
        answerText: z.string().default(''),
      })).default([]),
      finished: z.boolean().default(true),
    });
    const { answers, finished } = attemptSchema.parse(req.body);

    const attempt = await prisma.modelPaperAttempt.create({
      data: {
        paperId: paper.id,
        userId: req.user.id,
        status: finished ? 'COMPLETED' : 'IN_PROGRESS',
        answers,
        finishedAt: finished ? new Date() : null,
      },
    });

    res.status(201).json({ attempt });
  } catch (err) {
    next(err);
  }
});

//
