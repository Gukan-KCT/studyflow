import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { resolveAiConfig } from './config.js';
import { chatCompletion } from './provider.js';
import { newOperationId } from '../usage.js';
import { loadDocumentSource, assertGrounded } from '../documentSource.js';
import { mapWithConcurrency } from './mapreduce.js';

const BATCH_CHAR_LIMIT = 12_000;
const PAGE_LABEL = { pdf: 'page', pptx: 'slide' };

/** Strict schema: invalid AI output never reaches the database. */
export const GeneratedCardsSchema = z.object({
  cards: z
    .array(
      z.object({
        front: z.string().trim().min(3, 'front too short').max(500),
        back: z.string().trim().min(1, 'back too short').max(1200),
      })
    )
    .min(1)
    .max(40),
});

function parseModelJson(raw) {
  // Tolerate markdown fences around the JSON
  const cleaned = String(raw).replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Model did not return JSON');
  return JSON.parse(cleaned.slice(start, end + 1));
}

const GENERATION_INSTRUCTION =
  'Create high-quality study flashcards from the provided content.\n' +
  'Rules:\n' +
  '- Front: one specific question or term (not yes/no). Back: a concise, complete answer.\n' +
  '- Cover distinct facts — no near-duplicate cards.\n' +
  '- Use the content only; never invent facts.\n' +
  'Respond with ONLY a JSON object of shape {"cards":[{"front":"...","back":"..."}]} — no markdown fences, no commentary.';

function buildCardBatches(chunks) {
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

function dedupe(cards) {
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
  const batches = buildCardBatches(chunks);
  const perBatch = Math.ceil(target / batches.length) + 2; // buffer for dedupe/losses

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
          'You are an expert study assistant creating flashcards. Use only the provided content. ' +
          'Always reply with a single valid JSON object.',
        messages: [
          {
            role: 'user',
            content: `${GENERATION_INSTRUCTION}\nCreate at most ${perBatch} cards.\n\n<content>\n${labeled}\n</content>`,
          },
        ],
        maxTokens: 1500,
        temperature: 0.4,
        json: true,
        meta,
        reasoningEffort: 'low',
        signal: activeSignal,
      });
      assertGrounded(text, 'flashcard generation');
      completed += 1;
      timing.batches.push({
        batchIdx,
        durationMs: Date.now() - batchStart,
        chars: labeled.length,
      });
      onProgress?.({
        stage: `Generating flashcards (${completed} of ${batches.length} sections)`,
        done: completed,
        total: batches.length,
        percent: Math.min(85, 10 + Math.round((completed / batches.length) * 75)),
      });

      try {
        const parsed = GeneratedCardsSchema.parse(parseModelJson(text));
        return parsed.cards;
      } catch (err) {
        if (batches.length === 1) {
          throw new Error('The AI response could not be parsed as flashcards — try again');
        }
        console.warn('flashcard batch parse failed', { error: err?.message });
        return [];
      }
    },
    { signal }
  );

  const pooled = batchOutputs.flat();

  if (signal?.aborted) throw new Error('Generation cancelled by user');
  onProgress?.({ stage: 'Saving flashcard deck', percent: 90 });

  const finalCards = dedupe(pooled).slice(0, target);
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
