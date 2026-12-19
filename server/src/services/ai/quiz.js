import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { resolveAiConfig, effectiveMapCharLimit, calculateItemTokenBudget, effectiveProviderConcurrency, resolveReasoningEffort } from './config.js';
import { AiProviderError, chatCompletion } from './provider.js';
import { newOperationId } from '../usage.js';
import { loadDocumentSource, assertGrounded } from '../documentSource.js';
import { mapWithConcurrency } from './mapreduce.js';
import { publishJobEvent, sanitizeQuizQuestionForClient } from '../jobStream.js';
import { avoidList, topUp } from './topUp.js';
import { QUIZ_COUNT } from './limits.js';
import { createJsonItemStreamParser } from './streamJsonItems.js';

export const MAX_QUIZ_PER_CALL = 6;
export { QUIZ_COUNT };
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
 * Strict schema for single quiz question (MCQ or Short Answer).
 * MCQ needs >= 2 options and correctIndex pointing at an existing option.
 */
export const SingleQuestionSchema = z.union([
  z
    .object({
      type: z.literal('MCQ'),
      prompt: z.string().trim().min(5).max(600),
      options: z.array(z.string().trim().min(1).max(300)).min(2).max(6),
      correctIndex: z.number().int().min(0),
      explanation: z.string().trim().max(1200).optional(),
    })
    .refine((q) => q.correctIndex < q.options.length, {
      message: 'correctIndex out of range',
    }),
  z.object({
    type: z.literal('SHORT_ANSWER'),
    prompt: z.string().trim().min(5).max(600),
    referenceAnswer: z.string().trim().min(1).max(1500),
    explanation: z.string().trim().max(1200).optional(),
  }),
]);

/**
 * Strict schemas — invalid AI output never reaches the database.
 */
export const GeneratedQuizSchema = z.object({
  questions: z.array(SingleQuestionSchema).min(1).max(30),
});

export function parseModelJson(raw) {
  const cleaned = String(raw).replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Model did not return JSON');
  return JSON.parse(cleaned.slice(start, end + 1));
}

/**
 * Robust quiz parser with bounded recovery:
 * 1. Tries standard clean & parse.
 * 2. If the response was truncated mid-JSON (e.g. by token limits or provider length cuts),
 *    scans for and rescues all completely formed, schema-valid question objects.
 * Returns array of questions with non-enumerable `isTruncated` property.
 */
export function parseOrRecoverQuiz(raw, finishReason) {
  if (!raw || typeof raw !== 'string') {
    throw new Error('Model did not return text');
  }

  const isFinishReasonLength =
    finishReason === 'length' || finishReason === 'MAX_TOKENS' || finishReason === 'max_tokens';

  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();

  // 1. Fast path: try standard clean & parse
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      if (Array.isArray(parsed?.questions)) {
        const valid = [];
        for (const q of parsed.questions) {
          const res = SingleQuestionSchema.safeParse(q);
          if (res.success) valid.push(res.data);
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
    } catch {
      // JSON.parse failed, likely due to truncation — proceed to bounded recovery
    }
  }

  // 2. Bounded recovery: scan for complete individual question objects inside the text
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
          const res = SingleQuestionSchema.safeParse(parsed);
          if (res.success) {
            recovered.push(res.data);
          }
        } catch {
          // Ignore unparseable object chunk
        }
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

  throw new Error('The AI response could not be parsed as a quiz — try again');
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

/**
 * Builds quiz generation content batches respecting provider-aware character limits.
 */
export function buildQuizBatches(chunks, maxChars = 12_000, targetQuestions = 8) {
  const desiredBatches = Math.max(1, Math.ceil(targetQuestions / MAX_QUIZ_PER_CALL));
  const totalChars = chunks.reduce((sum, c) => sum + (c.content?.length ?? 0), 0);
  const targetCharsPerBatch = Math.min(maxChars, Math.max(2000, Math.ceil(totalChars / desiredBatches)));

  const batches = [];
  let current = [];
  let size = 0;
  for (const c of chunks) {
    if (current.length && (size + c.content.length > targetCharsPerBatch || size + c.content.length > maxChars)) {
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

export const buildBatches = buildQuizBatches;

/**
 * Evenly sample chunks across a sequence to satisfy maxChars budget while
 * preserving document structure and topic coverage from start to finish.
 */
export function sampleContextChunks(chunks, maxChars = 12_000) {
  if (!Array.isArray(chunks) || chunks.length <= 1) return chunks;
  const totalChars = chunks.reduce((sum, c) => sum + (c.content?.length ?? 0), 0);
  if (totalChars <= maxChars) return chunks;

  const targetCount = Math.max(2, Math.floor(chunks.length / (totalChars / maxChars)));
  const step = (chunks.length - 1) / Math.max(1, targetCount - 1);
  const picked = [];
  const pickedIndices = new Set();
  let currentSize = 0;

  for (let i = 0; i < targetCount; i++) {
    const idx = Math.min(chunks.length - 1, Math.round(i * step));
    if (pickedIndices.has(idx)) continue;
    const chunk = chunks[idx];
    const len = chunk.content?.length ?? 0;
    if (currentSize + len <= maxChars || picked.length === 0) {
      picked.push(chunk);
      pickedIndices.add(idx);
      currentSize += len;
    }
  }
  return picked.length > 0 ? picked : [chunks[0]];
}

/**
 * Plans quiz tasks so that:
 * 1. The number of calls is governed by requested question count and MAX_QUIZ_PER_CALL
 *    (e.g., 8 questions = 2 calls with 4 questions each), rather than multiplying by chunk count.
 * 2. Document chunks are partitioned across topic windows so calls cover the entire document.
 * 3. Context per call is sampled to respect character budgets while maintaining topic spread.
 */
export function planQuizTasks(optionsOrBatches, targetQuestionsArg, maxQuestionsPerCallArg, maxCharsArg) {
  let batches, targetQuestions, maxQuestionsPerCall, maxChars;
  if (Array.isArray(optionsOrBatches)) {
    batches = optionsOrBatches;
    targetQuestions = typeof targetQuestionsArg === 'number' ? targetQuestionsArg : 8;
    maxQuestionsPerCall = typeof maxQuestionsPerCallArg === 'number' ? maxQuestionsPerCallArg : MAX_QUIZ_PER_CALL;
    maxChars = typeof maxCharsArg === 'number' ? maxCharsArg : 12_000;
  } else {
    ({ batches, targetQuestions = 8, maxQuestionsPerCall = MAX_QUIZ_PER_CALL, maxChars = 12_000 } = optionsOrBatches || {});
    if (typeof maxQuestionsPerCall !== 'number') maxQuestionsPerCall = MAX_QUIZ_PER_CALL;
    if (typeof maxChars !== 'number') maxChars = 12_000;
  }

  // Target 4 questions per call (or 2 for small quizzes <=4), ensuring each call
  // produces multiple questions without exceeding maxQuestionsPerCall or multiplying
  // by raw chunk count.
  const targetPerCall = targetQuestions <= 4 ? 2 : 4;
  const minCallsForCapacity = Math.max(1, Math.ceil(targetQuestions / maxQuestionsPerCall));
  const maxCallsForTarget = Math.max(1, Math.floor(targetQuestions / 2));
  const plannedCalls = Math.min(
    maxCallsForTarget,
    Math.max(minCallsForCapacity, Math.min(batches?.length || 1, Math.ceil(targetQuestions / targetPerCall)))
  );
  const totalCalls = Math.max(minCallsForCapacity, plannedCalls);
  const baseCount = Math.floor(targetQuestions / totalCalls);
  const remainder = targetQuestions % totalCalls;

  const tasks = [];
  for (let i = 0; i < totalCalls; i++) {
    const plannedCount = baseCount + (i < remainder ? 1 : 0);

    let batchChunks = [];
    let batchIndices = [];
    if (!batches || batches.length === 0) {
      batchChunks = [];
      batchIndices = [];
    } else if (batches.length <= totalCalls) {
      const bIdx = i % batches.length;
      batchChunks = Array.isArray(batches[bIdx]) ? batches[bIdx] : [batches[bIdx]];
      batchIndices = [bIdx];
    } else {
      const startIdx = Math.floor((i * batches.length) / totalCalls);
      const endIdx = Math.floor(((i + 1) * batches.length) / totalCalls);
      const actualEnd = Math.max(startIdx + 1, endIdx);
      const sliced = batches.slice(startIdx, actualEnd);
      batchChunks = sliced.flat();
      batchIndices = Array.from({ length: actualEnd - startIdx }, (_, k) => startIdx + k);
    }

    const sampledBatch = sampleContextChunks(batchChunks, maxChars);

    tasks.push({
      taskIdx: i,
      batchIdx: i % Math.max(1, batches ? batches.length : 1),
      batch: sampledBatch,
      plannedCount: Math.max(1, plannedCount),
      questionCount: Math.max(1, plannedCount),
      batchIndices,
    });
  }
  return tasks;
}

export function normalizeQuestionKey(q) {
  return normalizeAnswerText(q?.prompt).slice(0, 120);
}

export function dedupeQuiz(questions) {
  const seen = new Set();
  const out = [];
  for (const q of questions) {
    const key = normalizeQuestionKey(q);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(q);
  }
  return out;
}

const exactly = (n) => `Create exactly ${n} question${n === 1 ? '' : 's'} — fewer only if the content cannot support that many distinct questions.`;

/** Labels each chunk with its page or slide, as every generation prompt does. */
const labelChunks = (list, unit) => list
  .map((c) => (c.pageStart != null ? `[${unit} ${c.pageStart}${c.pageEnd > c.pageStart ? `-${c.pageEnd}` : ''}] ${c.content}` : c.content))
  .join('\n\n---\n\n');

export async function generateQuiz({ userId, documentId, questionCount = QUIZ_COUNT.default, title, onProgress, onCheckpoint, signal, jobId, explicitCfg }) {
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

  const cfg = explicitCfg || (await resolveAiConfig(userId, { jobId }));
  timing.prepMs = Date.now() - prepStart;

  const meta = { userId, feature: 'quizzes', operationId: jobId || newOperationId() };
  const unit = PAGE_LABEL[doc.fileExt] ?? 'part';
  const target = Math.max(QUIZ_COUNT.min, Math.min(QUIZ_COUNT.max, Math.round(Number(questionCount) || QUIZ_COUNT.default)));

  const maxBatchChars = effectiveMapCharLimit(cfg);
  const contentBatches = buildQuizBatches(chunks, maxBatchChars, target);
  const tasks = planQuizTasks({ batches: contentBatches, targetQuestions: target, maxChars: maxBatchChars });

  // Check for existing checkpoints if jobId is provided (resumption)
  let existingPartials = [];
  if (jobId) {
    try {
      const existingJob = await prisma.generationJob.findUnique({ where: { id: jobId } });
      if (Array.isArray(existingJob?.progress?.partials)) {
        existingPartials = existingJob.progress.partials;
      }
    } catch {
      // Non-fatal if DB read fails
    }
  }

  let completed = 0;
  let lastTaskError = null;
  const activePartials = existingPartials.map((p) => ({
    ...p,
    questions: Array.isArray(p?.questions) ? [...p.questions] : [],
  }));
  // Cross-batch, checkpoint, and top-up deduplication + strict target cap.
  const seenQuestionKeys = new Set();
  let persistedQuestionCount = 0;
  for (const p of activePartials) {
    for (const q of p.questions) {
      const k = normalizeQuestionKey(q);
      if (k && !seenQuestionKeys.has(k)) {
        seenQuestionKeys.add(k);
        persistedQuestionCount += 1;
      }
    }
  }

  // Serialized strict checkpoint persistence chain: validates grounding,
  // confirms durable DB write (via `onCheckpoint` when provided, or awaited
  // `onProgress`), rechecks cancellation, and ONLY THEN emits sanitized
  // `question_completed`. Never swallows persistence errors.
  let checkpointChain = Promise.resolve();
  let checkpointError = null;
  const ensurePartialBucket = (taskIdx) => {
    let bucket = activePartials.find((p) => p.taskIdx === taskIdx);
    if (!bucket) {
      bucket = { taskIdx, questions: [] };
      activePartials.push(bucket);
    }
    return bucket;
  };

  const persistQuestionCheckpoint = onCheckpoint || onProgress;

  const isQuestionGrounded = (q, rawPrefix = '') => {
    try {
      if (rawPrefix) assertGrounded(rawPrefix, 'quiz generation');
      const parts = [
        q.prompt,
        ...(Array.isArray(q.options) ? q.options : []),
        q.referenceAnswer ?? '',
        q.explanation ?? '',
      ].join('\n');
      assertGrounded(parts, 'quiz generation');
      return true;
    } catch {
      return false;
    }
  };

  const persistAndEmitQuestion = (taskIdx, rawQ, activeSignal, rawPrefix = '') => {
    if (activeSignal?.aborted || checkpointError) return false;
    const parsed = SingleQuestionSchema.safeParse(rawQ);
    if (!parsed.success) return false;
    const validQ = parsed.data;
    if (!isQuestionGrounded(validQ, rawPrefix)) return false;
    const key = normalizeQuestionKey(validQ);
    if (!key || seenQuestionKeys.has(key) || persistedQuestionCount >= target) return false;

    // Reserve synchronously so concurrent batches/chunks can never exceed `target`
    // or emit duplicate questions.
    seenQuestionKeys.add(key);
    const qIdx = persistedQuestionCount;
    persistedQuestionCount += 1;
    const bucket = ensurePartialBucket(taskIdx);
    bucket.questions.push(validQ);

    const committedCount = persistedQuestionCount;
    const snapshotPartials = activePartials.map((p) => ({ ...p, questions: [...p.questions] }));
    const pct = Math.min(88, 10 + Math.round((committedCount / target) * 78));
    const stageText = `Generating quiz questions (${committedCount} of ${target} questions)`;
    const safeQuestion = sanitizeQuizQuestionForClient({ ...validQ, idx: qIdx });

    checkpointChain = checkpointChain.then(async () => {
      if (activeSignal?.aborted || checkpointError) {
        seenQuestionKeys.delete(key);
        const idx = bucket.questions.indexOf(validQ);
        if (idx !== -1) bucket.questions.splice(idx, 1);
        persistedQuestionCount = Math.max(0, persistedQuestionCount - 1);
        return;
      }
      try {
        await persistQuestionCheckpoint?.({
          stage: stageText,
          done: completed,
          total: tasks.length,
          questionsDone: committedCount,
          questionsTotal: target,
          percent: pct,
          partials: snapshotPartials,
        });
      } catch (err) {
        seenQuestionKeys.delete(key);
        const idx = bucket.questions.indexOf(validQ);
        if (idx !== -1) bucket.questions.splice(idx, 1);
        persistedQuestionCount = Math.max(0, persistedQuestionCount - 1);
        checkpointError = err;
        return;
      }
      if (activeSignal?.aborted || checkpointError) return;
      if (jobId) {
        publishJobEvent(jobId, 'question_completed', {
          question: safeQuestion,
          total: target,
        });
      }
    });
    return true;
  };

  const runStreamingQuestionCall = async ({
    taskIdx,
    system,
    userContent,
    plannedCount,
    temperature,
    activeSignal,
  }) => {
    if (activeSignal?.aborted) throw new Error('Generation cancelled by user');

    const tokenBudget = calculateItemTokenBudget({
      feature: 'quiz',
      itemCount: plannedCount,
      provider: cfg.provider,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      cfg,
    });
    const reasoningEffort = resolveReasoningEffort(cfg);
    const streamedItems = [];
    let sawDelta = false;
    let rawStreamText = '';

    const parser = createJsonItemStreamParser({
      arrayKey: 'questions',
      validate: (obj) => SingleQuestionSchema.safeParse(obj),
      onItem: (validQ) => {
        if (activeSignal?.aborted || checkpointError) return;
        if (!isQuestionGrounded(validQ, rawStreamText)) return;
        streamedItems.push(validQ);
        persistAndEmitQuestion(taskIdx, validQ, activeSignal, rawStreamText);
      },
    });

    const completionRes = await chatCompletion({
      ...cfg,
      system,
      messages: [{ role: 'user', content: userContent }],
      maxTokens: tokenBudget,
      temperature,
      json: true,
      meta,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      signal: activeSignal,
      onDelta: (delta) => {
        if (activeSignal?.aborted || checkpointError || typeof delta !== 'string' || !delta) return;
        sawDelta = true;
        rawStreamText += delta;
        parser.push(delta);
      },
    });

    if (completionRes?.queueWaitMs) {
      totalQueueWaitMs += completionRes.queueWaitMs;
    }

    assertGrounded(completionRes.text, 'quiz generation');

    let validQuestions = [];
    let isTruncated =
      completionRes.finishReason === 'length' ||
      completionRes.finishReason === 'MAX_TOKENS' ||
      completionRes.finishReason === 'max_tokens';

    if (sawDelta) {
      const flushed = parser.flush();
      if (flushed.truncated) isTruncated = true;
      validQuestions = streamedItems;
      if (validQuestions.length === 0 && completionRes.text) {
        const rescued = parseOrRecoverQuiz(completionRes.text, completionRes.finishReason);
        if (rescued.isTruncated) isTruncated = true;
        for (const q of rescued) persistAndEmitQuestion(taskIdx, q, activeSignal, completionRes.text);
        validQuestions = rescued.filter((q) => isQuestionGrounded(q, completionRes.text));
      }
    } else {
      // Buffered / non-streaming provider fallback path
      const parsed = parseOrRecoverQuiz(completionRes.text, completionRes.finishReason);
      if (parsed.isTruncated) isTruncated = true;
      for (const q of parsed) persistAndEmitQuestion(taskIdx, q, activeSignal, completionRes.text);
      validQuestions = parsed.filter((q) => isQuestionGrounded(q, completionRes.text));
    }

    await checkpointChain;
    if (checkpointError) throw checkpointError;
    return { validQuestions, isTruncated, finishReason: completionRes.finishReason };
  };

  const providerConcurrency = effectiveProviderConcurrency(cfg);
  const concurrency = Math.min(2, providerConcurrency);

  const executionStart = Date.now();
  let totalQueueWaitMs = 0;
  let anyTruncated = false;

  const taskOutputs = await mapWithConcurrency(
    tasks,
    concurrency,
    async (task, _, workerSignal) => {
      const activeSignal = workerSignal || signal;
      if (activeSignal?.aborted) throw new Error('Generation cancelled by user');

      // Resumption check: reuse completed task without re-calling provider
      const cached = existingPartials.find((p) => p.taskIdx === task.taskIdx);
      if (cached && Array.isArray(cached.questions) && cached.questions.length > 0) {
        completed += 1;
        timing.batches.push({
          taskIdx: task.taskIdx,
          batchIdx: task.batchIdx,
          durationMs: 0,
          chars: 0,
          count: cached.questions.length,
          reused: true,
        });
        onProgress?.({
          stage: `Generating quiz questions (${completed} of ${tasks.length} sections — reused checkpoint)`,
          done: completed,
          total: tasks.length,
          questionsDone: persistedQuestionCount,
          questionsTotal: target,
          percent: Math.min(85, 10 + Math.round((completed / tasks.length) * 75)),
          partials: activePartials,
        });
        return cached.questions;
      }

      const taskStart = Date.now();
      const labeled = task.batch
        .map((c) =>
          c.pageStart != null
            ? `[${unit} ${c.pageStart}${c.pageEnd > c.pageStart ? `-${c.pageEnd}` : ''}] ${c.content}`
            : c.content
        )
        .join('\n\n---\n\n');

      async function runTask(plannedCount, depth = 0) {
        if (activeSignal?.aborted) throw new Error('Generation cancelled by user');

        const { validQuestions, isTruncated } = await runStreamingQuestionCall({
          taskIdx: task.taskIdx,
          system:
            'You are an expert exam writer. Use only the provided content. ' +
            'Always reply with a single valid JSON object.',
          userContent: `${GENERATION_INSTRUCTION}\n${exactly(plannedCount)}\n\n<content>\n${labeled}\n</content>`,
          plannedCount,
          temperature: 0.5,
          activeSignal,
        });

        if (isTruncated) anyTruncated = true;

        // Adaptive recovery: if response was truncated and produced fewer items than planned,
        // sub-split ONLY the remaining items; `seenQuestionKeys` prevents duplicates.
        if (isTruncated && validQuestions.length < plannedCount && depth < 2) {
          const needed = plannedCount - validQuestions.length;
          try {
            const subQuestions = await runTask(needed, depth + 1);
            return dedupeQuiz([...validQuestions, ...subQuestions]);
          } catch {
            return validQuestions;
          }
        }

        return validQuestions;
      }

      try {
        const resultQuestions = await runTask(task.plannedCount, 0);
        completed += 1;
        timing.batches.push({
          taskIdx: task.taskIdx,
          batchIdx: task.batchIdx,
          durationMs: Date.now() - taskStart,
          chars: labeled.length,
          count: resultQuestions.length,
        });

        onProgress?.({
          stage: `Generating quiz questions (${completed} of ${tasks.length} sections)`,
          done: completed,
          total: tasks.length,
          questionsDone: persistedQuestionCount,
          questionsTotal: target,
          truncated: anyTruncated,
          percent: Math.min(85, 10 + Math.round((completed / tasks.length) * 75)),
          partials: activePartials,
        });

        return resultQuestions;
      } catch (err) {
        if (checkpointError || err === checkpointError || activeSignal?.aborted || err?.kind === 'auth' || err?.kind === 'cancelled') {
          throw err;
        }
        lastTaskError = err;
        console.warn('quiz task failed', { taskIdx: task.taskIdx, error: err?.message });
        return [];
      }
    },
    { signal }
  );

  // Top up any shortfall using the EXACT SAME incremental parser, dedupe set,
  // checkpoint persistence, and sanitized `question_completed` pathway.
  let topUpRound = 0;
  const topped = await topUp({
    have: dedupeQuiz(taskOutputs.flat()),
    target,
    perCall: Math.min(MAX_QUIZ_PER_CALL, Math.max(1, ...tasks.map((t) => t.plannedCount))),
    signal,
    dedupe: dedupeQuiz,
    request: async (count, pool) => {
      onProgress?.({ stage: `Writing ${count} more question${count === 1 ? '' : 's'} to reach ${target}`, percent: 86 });
      const shift = Math.floor((chunks.length * (++topUpRound)) / 3) % Math.max(1, chunks.length);
      const rotated = [...chunks.slice(shift), ...chunks.slice(0, shift)];
      const { validQuestions, isTruncated } = await runStreamingQuestionCall({
        taskIdx: tasks.length + topUpRound,
        system: 'You are an expert exam writer. Use only the provided content. Always reply with a single valid JSON object.',
        userContent: `${GENERATION_INSTRUCTION}\n${exactly(count)} They must be NEW: do not repeat or rephrase any of these existing questions:\n${avoidList(pool.map((q) => q.prompt))}\n\n<content>\n${labelChunks(sampleContextChunks(rotated, maxBatchChars), unit)}\n</content>`,
        plannedCount: count,
        temperature: 0.7,
        activeSignal: signal,
      });
      if (isTruncated) anyTruncated = true;
      return validQuestions;
    },
  });
  await checkpointChain;
  if (checkpointError) throw checkpointError;
  const pooled = topped.items;

  if (signal?.aborted) throw new Error('Generation cancelled by user');
  onProgress?.({ stage: 'Saving quiz', percent: 90 });

  const questions = pooled.slice(0, target);
  if (questions.length === 0) {
    throw lastTaskError || new Error('No valid quiz questions could be generated from this document — try again');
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
  timing.wallClockExecutionMs = Date.now() - executionStart;
  timing.queueWaitMs = totalQueueWaitMs;
  timing.providerRequestsCount = tasks.length + topped.calls;
  timing.persistMs = Date.now() - persistStart;
  timing.totalDurationMs = Date.now() - jobStart;
  timing.totalJobDurationMs = timing.totalDurationMs;

  return { ...quiz, timing, requested: target };
}

const GradeSchema = z.object({
  score: z.preprocess((v) => (typeof v === 'string' && v.trim() ? Number(v) : v), z.number().min(0).max(1)),
  feedback: z.string().trim().transform((v) => v.slice(0, 1000)).default(''),
});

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
    // Reasoning models think inside this allowance, so it depends on the model
    maxTokens: calculateItemTokenBudget({ feature: 'grading', itemCount: 1, cfg }),
    temperature: 0.1,
    json: true,
    meta,
    ...(resolveReasoningEffort(cfg) ? { reasoningEffort: resolveReasoningEffort(cfg) } : {}),
  });
  try {
    return GradeSchema.parse(parseModelJson(text));
  } catch {
    // Never record an unreadable reply as a zero: callers keep the answer pending
    throw new AiProviderError('The AI grader sent a reply that could not be read — try again', {
      status: 502,
      kind: 'provider',
    });
  }
}
//
