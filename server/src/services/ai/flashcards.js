import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { resolveAiConfig, effectiveMapCharLimit, calculateItemTokenBudget, effectiveProviderConcurrency, resolveReasoningEffort } from './config.js';
import { chatCompletion } from './provider.js';
import { newOperationId } from '../usage.js';
import { loadDocumentSource, assertGrounded } from '../documentSource.js';
import { mapWithConcurrency } from './mapreduce.js';
import { publishJobEvent } from '../jobStream.js';
import { avoidList, topUp } from './topUp.js';
import { FLASHCARD_COUNT } from './limits.js';
import { createJsonItemStreamParser } from './streamJsonItems.js';

const PAGE_LABEL = { pdf: 'page', pptx: 'slide' };

export const MAX_CARDS_PER_CALL = 8;
export { FLASHCARD_COUNT };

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
 * Plans card tasks so that:
 * 1. The number of calls is governed by requested card count and MAX_CARDS_PER_CALL
 *    (e.g., 12 cards = 2 calls with 6 cards each), rather than multiplying by chunk count.
 * 2. Document chunks are partitioned across topic windows so calls cover the entire document.
 * 3. Context per call is sampled to respect character budgets while maintaining topic spread.
 */
export function planCardTasks(optionsOrBatches, targetCardsArg, maxCardsPerCallArg, maxCharsArg) {
  let batches, targetCards, maxCardsPerCall, maxChars;
  if (Array.isArray(optionsOrBatches)) {
    batches = optionsOrBatches;
    targetCards = typeof targetCardsArg === 'number' ? targetCardsArg : 12;
    maxCardsPerCall = typeof maxCardsPerCallArg === 'number' ? maxCardsPerCallArg : MAX_CARDS_PER_CALL;
    maxChars = typeof maxCharsArg === 'number' ? maxCharsArg : 12_000;
  } else {
    ({ batches, targetCards = 12, maxCardsPerCall = MAX_CARDS_PER_CALL, maxChars = 12_000 } = optionsOrBatches || {});
    if (typeof maxCardsPerCall !== 'number') maxCardsPerCall = MAX_CARDS_PER_CALL;
    if (typeof maxChars !== 'number') maxChars = 12_000;
  }

  // Target 6 cards per call (or 3 for small decks <=6), ensuring each call
  // produces multiple cards without exceeding maxCardsPerCall or multiplying
  // by raw chunk count.
  const targetPerCall = targetCards <= 6 ? 3 : 6;
  const minCallsForCapacity = Math.max(1, Math.ceil(targetCards / maxCardsPerCall));
  const maxCallsForTarget = Math.max(1, Math.floor(targetCards / 2));
  const plannedCalls = Math.min(
    maxCallsForTarget,
    Math.max(minCallsForCapacity, Math.min(batches?.length || 1, Math.ceil(targetCards / targetPerCall)))
  );
  const totalCalls = Math.max(minCallsForCapacity, plannedCalls);
  const baseCount = Math.floor(targetCards / totalCalls);
  const remainder = targetCards % totalCalls;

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
      cardCount: Math.max(1, plannedCount),
      batchIndices,
    });
  }
  return tasks;
}

export function normalizeCardKey(card) {
  return String(card?.front ?? '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 120);
}

export function dedupe(cards) {
  const seen = new Set();
  const out = [];
  for (const card of cards) {
    const key = normalizeCardKey(card);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(card);
  }
  return out;
}

const exactly = (n) => `Create exactly ${n} card${n === 1 ? '' : 's'} — fewer only if the content cannot support that many distinct cards.`;

/** Labels each chunk with its page or slide, as every generation prompt does. */
const labelChunks = (list, unit) => list
  .map((c) => (c.pageStart != null ? `[${unit} ${c.pageStart}${c.pageEnd > c.pageStart ? `-${c.pageEnd}` : ''}] ${c.content}` : c.content))
  .join('\n\n---\n\n');

export async function generateFlashcards({ userId, documentId, deckName, cardCount = FLASHCARD_COUNT.default, onProgress, onCheckpoint, signal, jobId, explicitCfg }) {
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

  const cfg = explicitCfg || (await resolveAiConfig(userId, { jobId }));
  timing.prepMs = Date.now() - prepStart;

  const meta = { userId, feature: 'flashcards', operationId: jobId || newOperationId() };
  const unit = PAGE_LABEL[doc.fileExt] ?? 'part';
  const target = Math.max(FLASHCARD_COUNT.min, Math.min(FLASHCARD_COUNT.max, Math.round(Number(cardCount) || FLASHCARD_COUNT.default)));

  // Provider-aware batch size: Darkbloom gets 4,000 characters to prevent request drop
  const mapBatchCharLimit = effectiveMapCharLimit(cfg);
  const contentBatches = buildCardBatches(chunks, mapBatchCharLimit, target);
  const tasks = planCardTasks({ batches: contentBatches, targetCards: target, maxChars: mapBatchCharLimit });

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
  const activePartials = existingPartials.map((p) => ({
    ...p,
    cards: Array.isArray(p?.cards) ? [...p.cards] : [],
  }));
  // Cross-batch, checkpoint, and top-up deduplication set (normalized front key).
  const seenCardKeys = new Set();
  let persistedCardCount = 0;
  for (const p of activePartials) {
    for (const c of p.cards) {
      const k = normalizeCardKey(c);
      if (k && !seenCardKeys.has(k)) {
        seenCardKeys.add(k);
        persistedCardCount += 1;
      }
    }
  }

  // Serialized strict checkpoint persistence chain: validates grounding,
  // confirms durable DB write (via `onCheckpoint` when provided, or awaited
  // `onProgress`), rechecks cancellation, and ONLY THEN emits `card_completed`.
  // Never swallows persistence errors.
  let checkpointChain = Promise.resolve();
  let checkpointError = null;
  const ensurePartialBucket = (taskIdx) => {
    let bucket = activePartials.find((p) => p.taskIdx === taskIdx);
    if (!bucket) {
      bucket = { taskIdx, cards: [] };
      activePartials.push(bucket);
    }
    return bucket;
  };

  const persistCardCheckpoint = onCheckpoint || onProgress;

  const isCardGrounded = (card, rawPrefix = '') => {
    try {
      if (rawPrefix) assertGrounded(rawPrefix, 'flashcard generation');
      assertGrounded(`${card.front}\n${card.back}`, 'flashcard generation');
      return true;
    } catch {
      return false;
    }
  };

  const persistAndEmitCard = (taskIdx, card, activeSignal, rawPrefix = '') => {
    if (activeSignal?.aborted || checkpointError) return false;
    const parsed = CardItemSchema.safeParse(card);
    if (!parsed.success) return false;
    const validCard = parsed.data;
    if (!isCardGrounded(validCard, rawPrefix)) return false;
    const key = normalizeCardKey(validCard);
    if (!key || seenCardKeys.has(key) || persistedCardCount >= target) return false;

    // Reserve synchronously so concurrent tasks/chunks cannot duplicate or exceed target.
    seenCardKeys.add(key);
    persistedCardCount += 1;
    const bucket = ensurePartialBucket(taskIdx);
    bucket.cards.push(validCard);

    const committedCount = persistedCardCount;
    const snapshotPartials = activePartials.map((p) => ({ ...p, cards: [...p.cards] }));
    const pct = Math.min(88, 10 + Math.round((committedCount / target) * 78));
    const stageText = `Generating flashcards (${committedCount} of ${target} cards)`;

    checkpointChain = checkpointChain.then(async () => {
      if (activeSignal?.aborted || checkpointError) {
        // Roll back uncommitted reservation so retries remain consistent
        seenCardKeys.delete(key);
        const idx = bucket.cards.indexOf(validCard);
        if (idx !== -1) bucket.cards.splice(idx, 1);
        persistedCardCount = Math.max(0, persistedCardCount - 1);
        return;
      }
      try {
        await persistCardCheckpoint?.({
          stage: stageText,
          done: completed,
          total: tasks.length,
          cardsDone: committedCount,
          cardsTotal: target,
          percent: pct,
          partials: snapshotPartials,
        });
      } catch (err) {
        // Roll back uncommitted item and abort further emission on checkpoint failure
        seenCardKeys.delete(key);
        const idx = bucket.cards.indexOf(validCard);
        if (idx !== -1) bucket.cards.splice(idx, 1);
        persistedCardCount = Math.max(0, persistedCardCount - 1);
        checkpointError = err;
        return;
      }
      if (activeSignal?.aborted || checkpointError) return;
      if (jobId) {
        publishJobEvent(jobId, 'card_completed', { card: validCard, total: target });
      }
    });
    return true;
  };

  const runStreamingCardCall = async ({
    taskIdx,
    system,
    userContent,
    plannedCount,
    temperature,
    activeSignal,
  }) => {
    if (activeSignal?.aborted) throw new Error('Generation cancelled by user');

    const tokenBudget = calculateItemTokenBudget({
      feature: 'flashcards',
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
      arrayKey: 'cards',
      validate: (obj) => CardItemSchema.safeParse(obj),
      onItem: (validCard) => {
        if (activeSignal?.aborted || checkpointError) return;
        if (!isCardGrounded(validCard, rawStreamText)) return;
        streamedItems.push(validCard);
        persistAndEmitCard(taskIdx, validCard, activeSignal, rawStreamText);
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

    assertGrounded(completionRes.text, 'flashcard generation');

    let validCards = [];
    let isTruncated =
      completionRes.finishReason === 'length' ||
      completionRes.finishReason === 'MAX_TOKENS' ||
      completionRes.finishReason === 'max_tokens';

    if (sawDelta) {
      const flushed = parser.flush();
      if (flushed.truncated) isTruncated = true;
      validCards = streamedItems;
      // If stream ended malformed/incomplete with 0 emitted items, try bounded recovery
      if (validCards.length === 0 && completionRes.text) {
        const rescued = parseOrRecoverCards(completionRes.text, completionRes.finishReason);
        if (rescued.isTruncated) isTruncated = true;
        for (const c of rescued) persistAndEmitCard(taskIdx, c, activeSignal, completionRes.text);
        validCards = rescued.filter((c) => isCardGrounded(c, completionRes.text));
      }
    } else {
      // Non-streaming / mocked provider fallback path
      const parsed = parseOrRecoverCards(completionRes.text, completionRes.finishReason);
      if (parsed.isTruncated) isTruncated = true;
      for (const c of parsed) persistAndEmitCard(taskIdx, c, activeSignal, completionRes.text);
      validCards = parsed.filter((c) => isCardGrounded(c, completionRes.text));
    }

    await checkpointChain;
    if (checkpointError) throw checkpointError;
    return { validCards, isTruncated, finishReason: completionRes.finishReason };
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
      if (cached && Array.isArray(cached.cards) && cached.cards.length > 0) {
        completed += 1;
        timing.batches.push({
          taskIdx: task.taskIdx,
          batchIdx: task.batchIdx,
          durationMs: 0,
          chars: 0,
          count: cached.cards.length,
          reused: true,
        });
        onProgress?.({
          stage: `Generating flashcards (${completed} of ${tasks.length} sections — reused checkpoint)`,
          done: completed,
          total: tasks.length,
          cardsDone: persistedCardCount,
          cardsTotal: target,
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

        const { validCards, isTruncated } = await runStreamingCardCall({
          taskIdx: task.taskIdx,
          system:
            'You are an expert study assistant creating flashcards. Use only the provided content. ' +
            'Always reply with a single valid JSON object.',
          userContent: `${GENERATION_INSTRUCTION}\n${exactly(plannedCount)}\n\n<content>\n${labeled}\n</content>`,
          plannedCount,
          temperature: 0.4,
          activeSignal,
        });

        if (isTruncated) anyTruncated = true;

        // Adaptive recovery: if response was truncated and produced fewer items than planned,
        // sub-split ONLY the remaining items; `seenCardKeys` prevents duplicate emission.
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

        onProgress?.({
          stage: `Generating flashcards (${completed} of ${tasks.length} sections)`,
          done: completed,
          total: tasks.length,
          cardsDone: persistedCardCount,
          cardsTotal: target,
          truncated: anyTruncated,
          percent: Math.min(85, 10 + Math.round((completed / tasks.length) * 75)),
          partials: activePartials,
        });

        return resultCards;
      } catch (err) {
        if (checkpointError || err === checkpointError) throw err;
        console.warn('flashcard task failed', { taskIdx: task.taskIdx, error: err?.message });
        return [];
      }
    },
    { signal }
  );

  // The student asked for `target`: top up a shortfall (a failed call, duplicates, a short reply)
  // using the EXACT SAME incremental parser, dedupe set, checkpoint persistence, and card_completed stream.
  let topUpRound = 0;
  const topped = await topUp({
    have: dedupe(taskOutputs.flat()),
    target,
    // No bigger per call than the planned calls, so no bigger token budget either
    perCall: Math.min(MAX_CARDS_PER_CALL, Math.max(1, ...tasks.map((t) => t.plannedCount))),
    signal,
    dedupe,
    request: async (count, pool) => {
      onProgress?.({ stage: `Writing ${count} more card${count === 1 ? '' : 's'} to reach ${target}`, percent: 86 });
      const shift = Math.floor((chunks.length * (++topUpRound)) / 3) % Math.max(1, chunks.length);
      const rotated = [...chunks.slice(shift), ...chunks.slice(0, shift)];
      const { validCards, isTruncated } = await runStreamingCardCall({
        taskIdx: tasks.length + topUpRound,
        system: 'You are an expert study assistant creating flashcards. Use only the provided content. Always reply with a single valid JSON object.',
        userContent: `${GENERATION_INSTRUCTION}\n${exactly(count)} They must be NEW: do not repeat or rephrase any of these existing card fronts:\n${avoidList(pool.map((c) => c.front))}\n\n<content>\n${labelChunks(sampleContextChunks(rotated, mapBatchCharLimit), unit)}\n</content>`,
        plannedCount: count,
        temperature: 0.6,
        activeSignal: signal,
      });
      if (isTruncated) anyTruncated = true;
      return validCards;
    },
  });
  await checkpointChain;
  if (checkpointError) throw checkpointError;
  const pooled = topped.items;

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
  timing.wallClockExecutionMs = Date.now() - executionStart;
  timing.queueWaitMs = totalQueueWaitMs;
  timing.providerRequestsCount = tasks.length + topped.calls;
  timing.persistMs = Date.now() - persistStart;
  timing.totalDurationMs = Date.now() - jobStart;
  timing.totalJobDurationMs = timing.totalDurationMs;

  return { ...deck, timing, requested: target };
}
//
