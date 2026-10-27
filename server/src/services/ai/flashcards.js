import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { resolveAiConfig, effectiveMapCharLimit, calculateItemTokenBudget } from './config.js';
import { chatCompletion } from './provider.js';
import { newOperationId } from '../usage.js';
import { loadDocumentSource, assertGrounded } from '../documentSource.js';
import { mapWithConcurrency } from './mapreduce.js';

const PAGE_LABEL = { pdf: 'page', pptx: 'slide' };

export const MAX_CARDS_PER_CALL = 8;

export const CardItemSchema = z.object({
  front: z.string().trim().min(3, 'front too short').max(500),
  back: z.string().trim().min(1, 'back too short').max(1200),
});

/** Strict schema: invalid AI output never reaches the database. */
export const GeneratedCardsSchema = z.object({
  cards: z.array(CardItemSchema).min(1).max(40),
});

export function parseModelJson(raw) {
  // Tolerate markdown fences around the JSON
  const cleaned = String(raw).replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Model did not return JSON');
  return JSON.parse(cleaned.slice(start, end + 1));
}

/**
 * Robust card parser with bounded recovery:
 * 1. Tries standard clean & parse.
 * 2. If the response was truncated mid-JSON (e.g. by token limits or provider length cuts),
 *    scans for and rescues all completely formed, schema-valid card objects.
 * Returns array of cards with non-enumerable `isTruncated` property.
 */
export function parseOrRecoverCards(raw, finishReason) {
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
      if (Array.isArray(parsed?.cards)) {
        const valid = [];
        for (const c of parsed.cards) {
          const res = CardItemSchema.safeParse(c);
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

  // 2. Bounded recovery: scan for complete individual card objects inside the text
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
          const res = CardItemSchema.safeParse(parsed);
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

  throw new Error('The AI response could not be parsed as flashcards — try again');
}

const GENERATION_INSTRUCTION =
  'Create high-quality study flashcards from the provided content.\n' +
  'Rules:\n' +
  '- Front: one specific question or term (not yes/no). Back: a concise, complete answer.\n' +
  '- Cover distinct facts — no near-duplicate cards.\n' +
  '- Use the content only; never invent facts.\n' +
  'Respond with ONLY a JSON object of shape {"cards":[{"front":"...","back":"..."}]} — no markdown fences, no commentary.';

/**
 * Builds card generation batches:
 * - Uses provider-aware character limit (e.g. 4,000 for Darkbloom, 12,000 standard).
 * - Distributes chunks so no single provider call is overloaded with an excessive card target.
 */
export function buildCardBatches(chunks, maxChars = 12_000, targetCards = 12) {
  const desiredBatches = Math.max(1, Math.ceil(targetCards / MAX_CARDS_PER_CALL));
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

/**
 * Plans batch tasks so that no individual provider call is asked to produce more
 * cards than can safely fit in one structured JSON response (MAX_CARDS_PER_CALL).
 */
export function planCardTasks({ batches, targetCards }) {
  const totalCalls = Math.max(batches.length, Math.ceil(targetCards / MAX_CARDS_PER_CALL));
  const baseCount = Math.floor(targetCards / totalCalls);
  const remainder = targetCards % totalCalls;

  const tasks = [];
  for (let i = 0; i < totalCalls; i++) {
    const plannedCount = baseCount + (i < remainder ? 1 : 0);
    const batchIdx = i % batches.length;
    const batch = batches[batchIdx];
    tasks.push({
      taskIdx: i,
      batchIdx,
      batch,
      plannedCount: Math.max(1, plannedCount),
    });
  }
  return tasks;
}

export function dedupe(cards) {
  const seen = new Set();
  const out = [];
  for (const card of cards) {
    const key = card.front.toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(card);
  }
  return out;
}

export async function generateFlashcards({ userId, documentId, deckName, cardCount = 12, onProgress, signal, jobId }) {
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
  onProgress?.({ stage: 'Reading document and preparing batches', percent: 10 });

  const cfg = await resolveAiConfig(userId);
  timing.prepMs = Date.now() - prepStart;

  const meta = { userId, feature: 'flashcards', operationId: jobId || newOperationId() };
  const unit = PAGE_LABEL[doc.fileExt] ?? 'part';
  const target = Math.max(4, Math.min(30, cardCount));

  // Provider-aware batch size: Darkbloom gets 4,000 characters to prevent request drop
  const mapBatchCharLimit = effectiveMapCharLimit(cfg);
  const contentBatches = buildCardBatches(chunks, mapBatchCharLimit, target);
  const tasks = planCardTasks({ batches: contentBatches, targetCards: target });

  // Check for existing partial checkpoints if jobId is provided (resumption)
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
  const activePartials = [...existingPartials];

  const taskOutputs = await mapWithConcurrency(
    tasks,
    2,
    async (task, _, workerSignal) => {
      const activeSignal = workerSignal || signal;
      if (activeSignal?.aborted) throw new Error('Generation cancelled by user');

      // Resumption check: reuse completed task without re-calling provider
      const cached = activePartials.find((p) => p.taskIdx === task.taskIdx);
      if (cached && Array.isArray(cached.cards) && cached.cards.length > 0) {
        completed += 1;
        onProgress?.({
          stage: `Generating flashcards (${completed} of ${tasks.length} sections — reused checkpoint)`,
          done: completed,
          total: tasks.length,
          percent: Math.min(85, 10 + Math.round((completed / tasks.length) * 75)),
          partials: activePartials,
        });
        return cached.cards;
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

        const tokenBudget = calculateItemTokenBudget({
          feature: 'flashcards',
          itemCount: plannedCount,
          provider: cfg.provider,
          baseUrl: cfg.baseUrl,
          model: cfg.model,
        });

        const completionRes = await chatCompletion({
          ...cfg,
          system:
            'You are an expert study assistant creating flashcards. Use only the provided content. ' +
            'Always reply with a single valid JSON object.',
          messages: [
            {
              role: 'user',
              content: `${GENERATION_INSTRUCTION}\nCreate at most ${plannedCount} cards.\n\n<content>\n${labeled}\n</content>`,
            },
          ],
          maxTokens: tokenBudget,
          temperature: 0.4,
          json: true,
          meta,
          reasoningEffort: 'low',
          signal: activeSignal,
        });

        assertGrounded(completionRes.text, 'flashcard generation');

        const validCards = parseOrRecoverCards(
          completionRes.text,
          completionRes.finishReason
        );
        const isTruncated =
          Boolean(validCards.isTruncated) ||
          completionRes.finishReason === 'length' ||
          completionRes.finishReason === 'MAX_TOKENS' ||
          completionRes.finishReason === 'max_tokens';

        // Adaptive recovery: if response was truncated and produced fewer items than planned,
        // do not treat as complete success. Sub-split remaining items within bounded policy.
        if (isTruncated && validCards.length < plannedCount && depth < 2) {
          const needed = plannedCount - validCards.length;
          try {
            const subCards = await runTask(needed, depth + 1);
            return dedupe([...validCards, ...subCards]);
          } catch {
            return validCards;
          }
        }

        return validCards;
      }

      try {
        const resultCards = await runTask(task.plannedCount, 0);
        completed += 1;
        timing.batches.push({
          taskIdx: task.taskIdx,
          batchIdx: task.batchIdx,
          durationMs: Date.now() - taskStart,
          chars: labeled.length,
          count: resultCards.length,
        });

        activePartials.push({ taskIdx: task.taskIdx, cards: resultCards });

        onProgress?.({
          stage: `Generating flashcards (${completed} of ${tasks.length} sections)`,
          done: completed,
          total: tasks.length,
          percent: Math.min(85, 10 + Math.round((completed / tasks.length) * 75)),
          partials: activePartials,
        });

        return resultCards;
      } catch (err) {
        console.warn('flashcard task failed', { taskIdx: task.taskIdx, error: err?.message });
        return [];
      }
    },
    { signal }
  );

  const pooled = dedupe(taskOutputs.flat());

  if (signal?.aborted) throw new Error('Generation cancelled by user');
  onProgress?.({ stage: 'Saving flashcard deck', percent: 90 });

  const finalCards = pooled.slice(0, target);
  if (finalCards.length === 0) {
    throw new Error('No valid flashcards could be generated from this document — try again');
  }

  const persistStart = Date.now();
  const deck = await prisma.deck.create({
    data: {
      userId,
      documentId,
      subjectId: doc.subjectId,
      name: deckName?.trim() || `${doc.title} — flashcards`,
      cards: { create: finalCards.map((c) => ({ userId, front: c.front, back: c.back })) },
    },
    include: { cards: true },
  });
  timing.persistMs = Date.now() - persistStart;
  timing.totalDurationMs = Date.now() - jobStart;

  return { ...deck, timing };
}
