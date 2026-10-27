import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { resolveAiConfig } from './config.js';
import { chatCompletion } from './provider.js';
import { newOperationId } from '../usage.js';
import { loadDocumentSource, assertGrounded } from '../documentSource.js';
import { mapWithConcurrency } from './mapreduce.js';

const BATCH_CHAR_LIMIT = 12_000;
const PAGE_LABEL = { pdf: 'page', pptx: 'slide' };

/** Normalize student and reference answer strings for deterministic matching. */
export function normalizeAnswerText(str) {
  return String(str ?? '')
    .trim()
    .toLowerCase()
    .replace(/[.,/#!$%^&*;:{}=\-_`~()?"']/g, '')
    .replace(/\s+/g, ' ');
}

/** Check if student answer matches reference answer deterministically (ignoring case, punct, spacing). */
export function isExactAnswerMatch(given, referenceAnswer) {
  const normGiven = normalizeAnswerText(given);
  const normRef = normalizeAnswerText(referenceAnswer);
  return normGiven.length > 0 && normGiven === normRef;
}

/**
 * Strict schemas — invalid AI output never reaches the database.
 * MCQ needs >= 2 options and correctIndex pointing at an existing option.
 */
export const GeneratedQuizSchema = z.object({
  questions: z
    .array(
      z.union([
        z.object({
          type: z.literal('MCQ'),
          prompt: z.string().trim().min(5).max(600),
          options: z.array(z.string().trim().min(1).max(300)).min(2).max(6),
          correctIndex: z.number().int().min(0),
          explanation: z.string().trim().max(1200).optional(),
        }),
        z.object({
          type: z.literal('SHORT_ANSWER'),
          prompt: z.string().trim().min(5).max(600),
          referenceAnswer: z.string().trim().min(1).max(1500),
          explanation: z.string().trim().max(1200).optional(),
        }),
      ])
    )
    .min(1)
    .max(30),
})
  .refine(
    (data) => data.questions.every((q) => q.type !== 'MCQ' || q.correctIndex < q.options.length),
    { message: 'correctIndex out of range' }
  );

function parseModelJson(raw) {
  const cleaned = String(raw).replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Model did not return JSON');
  return JSON.parse(cleaned.slice(start, end + 1));
}

const GENERATION_INSTRUCTION =
  'Create a study quiz from the provided content.\n' +
  'Mix question types: about 60% multiple choice and 40% short answer.\n' +
  'Rules:\n' +
  '- MCQ: exactly one correct option; plausible distractors; correctIndex is the 0-based position.\n' +
  '- SHORT_ANSWER: include a concise model referenceAnswer a grader can compare against.\n' +
  '- Keep explanations concise (1-2 sentences).\n' +
  '- Vary difficulty and cover different parts of the content. Use the content only.\n' +
  'Respond with ONLY a JSON object of shape ' +
  '{"questions":[{"type":"MCQ","prompt":"...","options":["...","..."],"correctIndex":0,"explanation":"..."},' +
  '{"type":"SHORT_ANSWER","prompt":"...","referenceAnswer":"...","explanation":"..."}]} — no fences, no commentary.';

function buildBatches(chunks) {
  const batches = [];
  let current = [];
  let size = 0;
  for (const c of chunks) {
    if (current.length && size + c.content.length > BATCH_CHAR_LIMIT) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(c);
    size += c.content.length;
  }
  if (current.length) batches.push(current);
  return batches;
}

export async function generateQuiz({ userId, documentId, questionCount = 8, title, onProgress, signal, jobId }) {
  if (signal?.aborted) throw new Error('Generation cancelled by user');

  const jobStart = Date.now();
  const timing = {
    jobId: jobId ?? null,
    prepMs: 0,
    batches: [],
    persistMs: 0,
    totalDurationMs: 0,
  };

  const prepStart = Date.now();
  const { doc, chunks } = await loadDocumentSource({ userId, documentId });
  onProgress?.({ stage: 'Reading document and preparing questions', percent: 10 });

  const cfg = await resolveAiConfig(userId);
  timing.prepMs = Date.now() - prepStart;

  const meta = { userId, feature: 'quizzes', operationId: jobId || newOperationId() };
  const unit = PAGE_LABEL[doc.fileExt] ?? 'part';
  const target = Math.max(3, Math.min(20, questionCount));
  const batches = buildBatches(chunks);
  const perBatch = Math.ceil(target / batches.length) + 2;

  const batchItems = batches.map((batch, batchIdx) => ({ batch, batchIdx }));
  let completed = 0;
  const batchOutputs = await mapWithConcurrency(
    batchItems,
    2,
    async ({ batch, batchIdx }, _, workerSignal) => {
      const activeSignal = workerSignal || signal;
      if (activeSignal?.aborted) throw new Error('Generation cancelled by user');

      const batchStart = Date.now();
      const labeled = batch
        .map((c) =>
          c.pageStart != null
            ? `[${unit} ${c.pageStart}${c.pageEnd > c.pageStart ? `-${c.pageEnd}` : ''}] ${c.content}`
            : c.content
        )
        .join('\n\n---\n\n');
      const { text } = await chatCompletion({
        ...cfg,
        system:
          'You are an expert exam writer. Use only the provided content. ' +
          'Always reply with a single valid JSON object.',
        messages: [
          { role: 'user', content: `${GENERATION_INSTRUCTION}\nCreate at most ${perBatch} questions.\n\n<content>\n${labeled}\n</content>` },
        ],
        maxTokens: 2048,
        temperature: 0.5,
        json: true,
        meta,
        reasoningEffort: 'low',
        signal: activeSignal,
      });
      assertGrounded(text, 'quiz generation');
      completed += 1;
      timing.batches.push({
        batchIdx,
        durationMs: Date.now() - batchStart,
        chars: labeled.length,
      });
      onProgress?.({
        stage: `Generating quiz questions (${completed} of ${batches.length} sections)`,
        done: completed,
        total: batches.length,
        percent: Math.min(85, 10 + Math.round((completed / batches.length) * 75)),
      });
      try {
        const parsed = GeneratedQuizSchema.parse(parseModelJson(text));
        return parsed.questions;
      } catch (err) {
        if (batches.length === 1) {
          throw new Error('The AI response could not be parsed as a quiz — try again');
        }
        console.warn('quiz batch parse failed', { error: err?.message });
        return [];
      }
    },
    { signal }
  );

  const pooled = batchOutputs.flat();

  if (signal?.aborted) throw new Error('Generation cancelled by user');
  onProgress?.({ stage: 'Saving quiz', percent: 90 });

  const questions = pooled.slice(0, target);
  if (questions.length === 0) {
    throw new Error('No valid quiz questions could be generated from this document — try again');
  }

  const persistStart = Date.now();
  const quiz = await prisma.quiz.create({
    data: {
      userId,
      documentId,
      subjectId: doc.subjectId,
      title: title?.trim() || `${doc.title} — quiz`,
      questions: {
        create: questions.map((q, idx) => ({
          idx,
          type: q.type,
          prompt: q.prompt,
          options: q.type === 'MCQ' ? q.options : undefined,
          correctIndex: q.type === 'MCQ' ? q.correctIndex : undefined,
          referenceAnswer: q.type === 'SHORT_ANSWER' ? q.referenceAnswer : undefined,
          explanation: q.explanation || undefined,
        })),
      },
    },
    include: { questions: { orderBy: { idx: 'asc' } } },
  });
  timing.persistMs = Date.now() - persistStart;
  timing.totalDurationMs = Date.now() - jobStart;

  return { ...quiz, timing };
}

/** Grade a SHORT_ANSWER response against the reference answer. Returns {score, feedback}. */
export async function gradeShortAnswer({ userId, prompt, referenceAnswer, given }) {
  const cfg = await resolveAiConfig(userId);
  const meta = { userId, feature: 'grading', operationId: newOperationId() };
  const { text } = await chatCompletion({
    ...cfg,
    system:
      'You are a fair, strict-but-kind grader. Compare the student answer to the reference answer ' +
      'and reply with a single valid JSON object only.',
    messages: [
      {
        role: 'user',
        content:
          'Grade the student answer on semantic correctness (not wording). ' +
          'Respond with JSON: {"score": 1, "feedback": "one or two sentences explaining the verdict"} ' +
          'where score is 1 if correct/mostly correct, 0.5 if partially correct, 0 if wrong.\n\n' +
          `Question: ${prompt}\nReference answer: ${referenceAnswer}\nStudent answer: ${given || '(empty)'}`,
      },
    ],
    maxTokens: 300,
    temperature: 0.1,
    json: true,
    meta,
    reasoningEffort: 'low',
  });
  try {
    const parsed = z
      .object({
        score: z.union([z.number().min(0).max(1), z.string().regex(/^[01](\.5)?$/).transform(Number)]),
        feedback: z.string().trim().max(1000),
      })
      .parse(parseModelJson(text));
    return parsed;
  } catch {
    // Unparseable grading output: don't fail the whole attempt — mark ungraded
    return { score: 0, feedback: 'The grader could not evaluate this answer. Reference answer: ' + referenceAnswer };
  }
}
