import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../logger.js';
import { chatCompletion } from './provider.js';
import { callWithPacing } from './mapreduce.js';
import { assertGrounded, assertGroundedVocabulary, loadDocumentSource } from '../documentSource.js';
import { newOperationId } from '../usage.js';
import { effectiveSectionMaxTokens, calculateItemTokenBudget } from './config.js';
import { publishJobEvent } from '../jobStream.js';
import { validateAndReconcileBlueprint } from './patternAnalyzer.js';

export const MAX_QUESTIONS_PER_CALL = 5;

/** Schema for a single generated question in a model question paper */
export const SinglePaperQuestionSchema = z.object({
  questionNumber: z.string().trim().min(1).max(20),
  prompt: z.string().trim().min(5).max(1200),
  marks: z.number().int().min(1),
  type: z.string().default('SHORT_ANSWER'),
  options: z.array(z.string().trim()).optional(),
  correctIndex: z.number().int().optional(),
  isInternalChoice: z.boolean().default(false),
  choiceGroupId: z.string().optional(),
  choiceLabel: z.string().optional(),
  subQuestions: z.array(z.object({
    part: z.string(),
    prompt: z.string(),
    marks: z.number(),
  })).optional(),
  answer: z.string().trim().min(2).max(4000),
  markingScheme: z.string().trim().max(2000).optional(),
  topicTags: z.array(z.string()).default([]),
});

function normalizePaperQuestion(item, defaultNumber = 1) {
  if (!item || typeof item !== 'object') return null;
  const promptText = (item.prompt || item.text || item.question || '').toString().trim();
  if (!promptText) return null;
  const answerText = (item.answer || item.answerKey || item.modelAnswer || item.solution || '').toString().trim();

  const isOr = Boolean(item.isInternalChoice || item.choiceType === 'OR');
  const orGroup = item.choiceGroupId || item.orGroup ? String(item.choiceGroupId || item.orGroup) : undefined;

  return {
    questionNumber: String(item.questionNumber || defaultNumber),
    prompt: promptText,
    text: promptText,
    marks: Number(item.marks) || 2,
    type: String(item.type || item.questionType || 'SHORT_ANSWER'),
    bloomLevel: item.bloomLevel ? String(item.bloomLevel) : undefined,
    topic: item.topic ? String(item.topic) : undefined,
    options: Array.isArray(item.options) ? item.options : undefined,
    correctIndex: item.correctIndex != null ? Number(item.correctIndex) : undefined,
    isInternalChoice: isOr,
    choiceType: item.choiceType || (isOr ? 'OR' : 'MANDATORY'),
    choiceGroupId: orGroup,
    orGroup,
    choiceLabel: item.choiceLabel ? String(item.choiceLabel) : undefined,
    subQuestions: Array.isArray(item.subQuestions) ? item.subQuestions : undefined,
    answer: answerText || 'Refer to unit study notes.',
    answerKey: answerText || 'Refer to unit study notes.',
    markingScheme: item.markingScheme ? String(item.markingScheme).trim() : undefined,
    topicTags: Array.isArray(item.topicTags) ? item.topicTags : (item.topic ? [String(item.topic)] : []),
  };
}

/**
 * Robust JSON parser and recovery for model question paper items.
 * Handles markdown fences and rescues completely formed question objects from truncated streams.
 */
export function parseOrRecoverPaperQuestions(raw, finishReason) {
  if (!raw || typeof raw !== 'string') {
    const err = new Error('Model did not return text');
    err.kind = 'provider';
    throw err;
  }

  const isFinishReasonLength =
    finishReason === 'length' || finishReason === 'MAX_TOKENS' || finishReason === 'max_tokens';

  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();

  // 1. Fast path: standard JSON parse (whole string, array slice, or object slice)
  let parsedJson = null;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch {
    const arrStart = cleaned.indexOf('[');
    const arrEnd = cleaned.lastIndexOf(']');
    if (arrStart !== -1 && arrEnd > arrStart) {
      try {
        parsedJson = JSON.parse(cleaned.slice(arrStart, arrEnd + 1));
      } catch {}
    }
    if (!parsedJson) {
      const objStart = cleaned.indexOf('{');
      const objEnd = cleaned.lastIndexOf('}');
      if (objStart !== -1 && objEnd > objStart) {
        try {
          parsedJson = JSON.parse(cleaned.slice(objStart, objEnd + 1));
        } catch {}
      }
    }
  }

  if (parsedJson) {
    const list = Array.isArray(parsedJson)
      ? parsedJson
      : parsedJson.questions || parsedJson.items || [];
    if (Array.isArray(list) && list.length > 0) {
      const valid = [];
      for (const item of list) {
        const norm = normalizePaperQuestion(item, valid.length + 1);
        if (norm) valid.push(norm);
      }
      if (valid.length > 0) {
        Object.defineProperty(valid, 'isTruncated', {
          value: isFinishReasonLength,
          enumerable: false,
          writable: true,
          configurable: true,
        });
        return valid;
      }
    }
  }

  // 2. Object rescue for truncated JSON arrays
  const recovered = [];
  const arrayStart = cleaned.indexOf('[');
  const searchStart = arrayStart !== -1 ? arrayStart : 0;

  let depth = 0;
  let objStart = -1;
  let inString = false;
  let escape = false;

  for (let i = searchStart; i < cleaned.length; i++) {
    const char = cleaned[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (char === '\\') {
        escape = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (char === '}') {
      depth--;
      if (depth === 0 && objStart !== -1) {
        const objStr = cleaned.slice(objStart, i + 1);
        try {
          const parsed = JSON.parse(objStr);
          const norm = normalizePaperQuestion(parsed, recovered.length + 1);
          if (norm) recovered.push(norm);
        } catch {}
        objStart = -1;
      }
    }
  }

  if (recovered.length > 0) {
    Object.defineProperty(recovered, 'isTruncated', {
      value: true,
      enumerable: false,
      writable: true,
      configurable: true,
    });
    return recovered;
  }

  const err = new Error('No valid questions could be parsed from AI response');
  err.kind = 'provider';
  throw err;
}

/**
 * Deduplicate questions to prevent near-duplicate items within a paper.
 */
export function deduplicatePaperQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  const seen = new Set();
  const deduped = [];
  for (const q of questions) {
    const text = q?.prompt || q?.text || '';
    if (!text) continue;
    const norm = text.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!seen.has(norm)) {
      seen.add(norm);
      deduped.push(q);
    }
  }
  return deduped;
}

/**
 * Generates questions for a single section batch.
 */
async function generateSectionBatch({
  cfg,
  section,
  batchOffset,
  batchCount,
  contextChunks,
  documentTitle,
  hasAnswerKey,
  signal,
  jobId,
}) {
  const labeled = contextChunks.map((c) => c.content).join('\n\n---\n\n');
  const headings = contextChunks.map((c) => c.heading).filter(Boolean).join('; ') || '(general concepts)';

  const startQNum = batchOffset + 1;
  const endQNum = batchOffset + batchCount;

  const prompt = `You are a university examination board author.
Create exactly ${batchCount} original, rigorous examination questions for "${section.title}" (Questions ${startQNum} to ${endQNum}).

Section Specifications:
- Marks per question: ${section.marksPerQuestion}
- Question Types: ${section.questionTypes.join(', ')}
- Choice Rule: ${section.choiceRule}
- Instructions: ${section.instructions || 'Answer questions clearly.'}

CORE EXAMINATION RULES:
1. Every question must be fully grounded in the provided study material.
2. Formulate clear, academically rigorous questions testing core principles, definitions, comparisons, problems, or derivations as appropriate for ${section.marksPerQuestion} marks.
3. ${section.marksPerQuestion >= 10 ? 'For high-mark questions (10+ marks), questions should require thorough explanation, structural decomposition, or multi-step problem solving.' : 'For short questions, focus on concise definitions, distinctions, or direct applications.'}
4. ${section.choiceRule === 'INTERNAL_CHOICE' ? 'If this section requires internal choices, create complementary alternative questions linked with isInternalChoice: true and choiceLabel: "OR".' : ''}
5. For EVERY question provide:
   - "questionNumber": "${startQNum}", etc.
   - "prompt": Complete, clear question wording.
   - "marks": ${section.marksPerQuestion}
   - "type": Question category (${section.questionTypes[0] || 'SHORT_ANSWER'})
   ${hasAnswerKey ? '- "answer": Accurate, structured solution based strictly on the study material.\n- "markingScheme": Clear points allocation (e.g. "Definition: 2 marks; Explanation of 3 components: 6 marks; Diagram/Example: 2 marks").' : '- "answer": "Answer key omitted."'}

Respond with ONLY a single valid JSON object of shape:
{"questions": [{"questionNumber": "${startQNum}", "prompt": "...", "marks": ${section.marksPerQuestion}, "type": "${section.questionTypes[0] || 'SHORT_ANSWER'}", "answer": "...", "markingScheme": "..."}]}`;

  const baseBudget = Math.max(
    effectiveSectionMaxTokens(cfg),
    calculateItemTokenBudget({ feature: 'study-guide', itemCount: batchCount, cfg })
  );

  const res = await callWithPacing(
    () =>
      chatCompletion({
        ...cfg,
        system: 'You are an authoritative examination paper generator. Use ONLY the provided study material. Never invent facts. Always return a single valid JSON object.',
        messages: [
          {
            role: 'user',
            content: `${prompt}\n\nDocument Outline: ${headings}\n\n<study_material>\n${labeled}\n</study_material>`,
          },
        ],
        maxTokens: baseBudget,
        temperature: 0.3,
        json: true,
        meta: { userId: cfg.userId, feature: 'model-paper', operationId: newOperationId() },
        reasoningEffort: 'low',
        signal,
        timeoutMs: 180_000,
      }),
    `Generating ${section.title} (Q${startQNum}–${endQNum})`,
    {
      onWait: ({ waitMs, waits, maxWaits }) => {
        if (jobId) {
          publishJobEvent(jobId, 'job_progress', {
            stage: `Rate limit pacing — waiting ${Math.round(waitMs / 1000)}s before retry ${waits}/${maxWaits}...`,
          });
        }
      },
    }
  );

  const parsed = parseOrRecoverPaperQuestions(res?.text ?? '', res?.finishReason);
  return { questions: parsed, queueWaitMs: res?.queueWaitMs || 0 };
}

/**
 * Main generator: orchestrates section-by-section model question paper generation.
 */
export async function generateModelPaper({
  userId,
  documentId,
  blueprintId,
  blueprint: directBlueprint,
  paperNumber = 1,
  options = {},
  title: directTitle,
  onProgress,
  signal,
  jobId,
}) {
  const executionStart = Date.now();
  const prepStart = Date.now();

  // 1. Load document and canonical markdown
  const doc = await prisma.document.findUnique({ where: { id: documentId } });
  if (!doc || doc.userId !== userId) throw new Error('Document not found');
  if (doc.status !== 'READY') throw new Error('Document is not ready for generation');

  const source = await prisma.documentMarkdown.findUnique({ where: { documentId } });
  if (!source || source.status !== 'READY') {
    throw new Error('Document Markdown is not prepared — prepare the document first');
  }

  const chunks = await prisma.documentChunk.findMany({
    where: { documentId, source: 'markdown' },
    orderBy: { idx: 'asc' },
    select: { idx: true, heading: true, content: true, pageStart: true, pageEnd: true, charCount: true },
  });
  if (chunks.length === 0) throw new Error('Document has no markdown chunks to build an exam from');

  // 2. Load or resolve blueprint
  let blueprint = directBlueprint || null;
  if (!blueprint && blueprintId) {
    blueprint = await prisma.examBlueprint.findUnique({ where: { id: blueprintId } });
  }
  if (!blueprint) {
    // Look for approved blueprint for this document
    blueprint = await prisma.examBlueprint.findFirst({
      where: { documentId, isApproved: true },
      orderBy: { updatedAt: 'desc' },
    });
  }
  if (!blueprint) {
    // Fall back to most recent blueprint
    blueprint = await prisma.examBlueprint.findFirst({
      where: { documentId },
      orderBy: { updatedAt: 'desc' },
    });
  }
  if (!blueprint) {
    throw new Error('No examination blueprint found for this document. Please upload a sample paper or create a blueprint first.');
  }

  const validatedBp = validateAndReconcileBlueprint(blueprint);
  const bp = validatedBp.sanitized;

  // 3. Resolve active AI configuration
  const { resolveAiConfig } = await import('./config.js');
  const cfg = await resolveAiConfig(userId, { jobId });
  const cfgWithUser = { ...cfg, userId };

  // 4. Create or reuse ModelQuestionPaper record
  let paper = await prisma.modelQuestionPaper.findFirst({
    where: {
      documentId,
      userId,
      paperNumber,
      status: { in: ['PENDING', 'GENERATING'] },
    },
    include: { sections: true, questions: true },
  });

  const title = directTitle || options?.title || `${bp.title} — Set ${paperNumber}`;

  if (!paper) {
    paper = await prisma.modelQuestionPaper.create({
      data: {
        documentId,
        userId,
        blueprintId: blueprint.id,
        paperNumber,
        title,
        durationMinutes: bp.durationMinutes,
        totalMarks: bp.totalMarks,
        instructions: bp.instructions,
        blueprintSnapshot: bp,
        sourceHash: source.contentHash,
        status: 'GENERATING',
        generationJobId: jobId || null,
        hasAnswerKey: options?.hasAnswerKey !== false,
      },
      include: { sections: true, questions: true },
    });
  } else {
    await prisma.modelQuestionPaper.update({
      where: { id: paper.id },
      data: { status: 'GENERATING', errorMessage: null, generationJobId: jobId || null },
    });
  }

  const timing = {
    jobId: jobId || null,
    prepMs: Date.now() - prepStart,
    sections: [],
    queueWaitMs: 0,
    providerRequestsCount: 0,
    totalDurationMs: 0,
    totalJobDurationMs: 0,
  };

  const totalSections = bp.sections.length;
  let completedSectionsCount = 0;
  let runningQuestionIdx = 0;

  try {
    for (let sIdx = 0; sIdx < bp.sections.length; sIdx++) {
      if (signal?.aborted) throw new Error('Generation cancelled by user');

      const secDef = bp.sections[sIdx];
      const sectionStart = Date.now();

      // Check existing completed section (resumption support)
      const existingSec = await prisma.modelPaperSection.findUnique({
        where: { paperId_sectionKey: { paperId: paper.id, sectionKey: secDef.sectionId } },
      });

      const existingQuestions = await prisma.modelPaperQuestion.findMany({
        where: { paperId: paper.id, sectionKey: secDef.sectionId },
        orderBy: { idx: 'asc' },
      });

      const requiredQuestionCount = secDef.totalQuestions ?? secDef.questionCount ?? 1;
      if (existingSec?.status === 'COMPLETED' && existingQuestions.length >= requiredQuestionCount) {
        completedSectionsCount += 1;
        runningQuestionIdx += existingQuestions.length;
        timing.sections.push({ key: secDef.sectionId, title: secDef.title, durationMs: 0, reused: true });
        onProgress?.({
          stage: `Section complete: ${secDef.title}`,
          percent: Math.round((completedSectionsCount / totalSections) * 100),
          completedSections: completedSectionsCount,
          totalSections,
        });
        continue;
      }

      onProgress?.({
        stage: `Generating section: ${secDef.title}`,
        percent: Math.round((completedSectionsCount / totalSections) * 100),
        completedSections: completedSectionsCount,
        totalSections,
      });

      if (jobId) {
        publishJobEvent(jobId, 'section_started', {
          key: secDef.sectionId,
          title: secDef.title,
          idx: completedSectionsCount,
        });
      }

      // Upsert section record as GENERATING
      await prisma.modelPaperSection.upsert({
        where: { paperId_sectionKey: { paperId: paper.id, sectionKey: secDef.sectionId } },
        create: {
          paperId: paper.id,
          sectionKey: secDef.sectionId,
          sectionTitle: secDef.title,
          instructions: secDef.instructions,
          idx: sIdx,
          totalMarks: secDef.totalMarks,
          attemptCount: secDef.attemptCount,
          status: 'GENERATING',
        },
        update: { status: 'GENERATING' },
      });

      // Spread context chunks evenly across document for comprehensive coverage
      const targetChunkCount = Math.min(6, chunks.length);
      const step = chunks.length / targetChunkCount;
      const contextChunks = Array.from({ length: targetChunkCount }, (_, i) => chunks[Math.floor(i * step)]);

      // Divide section into batches if questionCount > MAX_QUESTIONS_PER_CALL
      const sectionQuestions = [];
      const totalSectionQuestions = secDef.questionCount;
      const batchSize = Math.min(MAX_QUESTIONS_PER_CALL, totalSectionQuestions);

      for (let offset = 0; offset < totalSectionQuestions; offset += batchSize) {
        if (signal?.aborted) throw new Error('Generation cancelled by user');

        const currentBatchCount = Math.min(batchSize, totalSectionQuestions - offset);
        const batchRes = await generateSectionBatch({
          cfg: cfgWithUser,
          section: secDef,
          batchOffset: offset,
          batchCount: currentBatchCount,
          contextChunks,
          documentTitle: doc.title,
          hasAnswerKey: paper.hasAnswerKey,
          signal,
          jobId,
        });

        timing.queueWaitMs += batchRes.queueWaitMs || 0;
        timing.providerRequestsCount += 1;

        for (const q of batchRes.questions) {
          sectionQuestions.push(q);
        }
      }

      const deduplicated = deduplicatePaperQuestions(sectionQuestions);
      if (deduplicated.length === 0) {
        throw new Error(`Failed to generate questions for section "${secDef.title}"`);
      }

      // Grounding validation on generated questions
      assertGroundedVocabulary(
        deduplicated.map((q) => `${q.prompt} ${q.answer}`).join('\n'),
        contextChunks.map((c) => c.content),
        { minHits: 2, context: `model-paper section "${secDef.title}"` }
      );

      // Persist questions transactionally for this section
      await prisma.$transaction([
        prisma.modelPaperQuestion.deleteMany({
          where: { paperId: paper.id, sectionKey: secDef.sectionId },
        }),
        prisma.modelPaperQuestion.createMany({
          data: deduplicated.map((q, i) => ({
            paperId: paper.id,
            idx: runningQuestionIdx + i,
            sectionKey: secDef.sectionId,
            questionNumber: q.questionNumber || String(runningQuestionIdx + i + 1),
            prompt: q.prompt,
            marks: q.marks || secDef.marksPerQuestion,
            type: q.type || secDef.questionTypes[0] || 'SHORT_ANSWER',
            options: q.options || undefined,
            correctIndex: q.correctIndex,
            isInternalChoice: Boolean(q.isInternalChoice),
            choiceGroupId: q.choiceGroupId || undefined,
            choiceLabel: q.choiceLabel || undefined,
            answer: q.answer,
            markingScheme: q.markingScheme || undefined,
            topicTags: q.topicTags || [],
          })),
        }),
        prisma.modelPaperSection.update({
          where: { paperId_sectionKey: { paperId: paper.id, sectionKey: secDef.sectionId } },
          data: { status: 'COMPLETED' },
        }),
      ]);

      runningQuestionIdx += deduplicated.length;
      completedSectionsCount += 1;

      timing.sections.push({
        key: secDef.sectionId,
        title: secDef.title,
        durationMs: Date.now() - sectionStart,
        reused: false,
      });

      if (jobId) {
        publishJobEvent(jobId, 'section_completed', {
          key: secDef.sectionId,
          title: secDef.title,
          idx: completedSectionsCount,
        });
      }

      onProgress?.({
        stage: `Section complete: ${secDef.title}`,
        percent: Math.round((completedSectionsCount / totalSections) * 100),
        completedSections: completedSectionsCount,
        totalSections,
      });
    }

    // Finalize paper
    timing.totalDurationMs = Date.now() - executionStart;
    timing.totalJobDurationMs = timing.totalDurationMs + timing.queueWaitMs;

    await prisma.modelQuestionPaper.update({
      where: { id: paper.id },
      data: { status: 'COMPLETED', errorMessage: null },
    });

    onProgress?.({ stage: 'Complete', percent: 100, completedSections: totalSections, totalSections });

    const finalPaper = await prisma.modelQuestionPaper.findUnique({
      where: { id: paper.id },
      include: {
        sections: { orderBy: { idx: 'asc' } },
        questions: { orderBy: { idx: 'asc' } },
      },
    });

    return { ...finalPaper, timing };
  } catch (err) {
    await prisma.modelQuestionPaper
      .update({
        where: { id: paper.id },
        data: {
          status: signal?.aborted || /cancelled/i.test(String(err.message)) ? 'CANCELLED' : 'FAILED',
          errorMessage: String(err.message).slice(0, 300),
        },
      })
      .catch(() => {});
    throw err;
  }
}
//
