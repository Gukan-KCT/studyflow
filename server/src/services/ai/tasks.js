import { prisma } from '../../lib/prisma.js';
import { resolveAiConfig } from './config.js';
import { chatCompletion } from './provider.js';
import { buildBatches, batchSignature, callWithPacing } from './mapreduce.js';
import { newOperationId } from '../usage.js';
import { loadDocumentSource, assertGrounded, assertGroundedVocabulary } from '../documentSource.js';

/**
 * AI study tasks. Long documents are never sent in one blind request: text is
 * summarized per chunk-batch (map) and the partials are reduced recursively
 * under the same char budget until a single summary fits. Detailed summaries
 * persist per-batch partials, so a rate-limited or crashed run resumes where
 * it stopped instead of repeating successful batches. Summaries are plain
 * text — the structured-JSON response mode is reserved for flashcards/quizzes.
 */
const DIRECT_CHAR_LIMIT = 14_000;
const MAP_CHAR_LIMIT = 12_000;
const PAGE_LABEL = { pdf: 'page', pptx: 'slide' };

const PROMPTS = {
  COMPACT: {
    instruction:
      'Produce a compact study summary in Markdown:\n' +
      '- A 2-4 sentence overview paragraph\n' +
      '- A "## Key Points" section with 5-8 concise bullets capturing the essentials\n' +
      'Be brief but precise. Keep technical terms in **bold**. Total under 250 words.',
    maxTokens: 800,
  },
  DETAILED: {
    instruction:
      'Produce a detailed study summary in Markdown:\n' +
      '- "## Overview" with a solid paragraph\n' +
      '- One "## <Topic>" section per major topic with bullet points\n' +
      '- Preserve definitions, formulas, names, numbers and examples; bold key terms\n' +
      '- Close with "## Things to Remember" (5-8 bullets)\n' +
      'Be thorough — this replaces re-reading the source.',
    maxTokens: 2500,
  },
};

function formatChunkForPrompt(chunk, unit) {
  const label =
    chunk.pageStart != null
      ? `[${unit} ${chunk.pageStart}${chunk.pageEnd > chunk.pageStart ? `-${chunk.pageEnd}` : ''}] `
      : '';
  return `${label}${chunk.content}`;
}

async function summarizeTexts(texts, { instruction, cfg, maxTokens, stage, meta }) {
  const joined = texts.join('\n\n---\n\n');
  // Some gateways intermittently drop large request bodies and answer with
  // "no content was provided". Retry such ungrounded answers a couple of
  // times before surfacing the error; rate limits remain paced inside.
  const maxUngroundedRetries = 2;
  for (let attempt = 0; ; attempt++) {
    const { text } = await callWithPacing(
      () =>
        chatCompletion({
          ...cfg,
          system:
            'You are an expert study assistant. You summarize academic material faithfully — ' +
            'never invent facts, and only use the provided content.',
          messages: [{ role: 'user', content: `${instruction}\n\n<document>\n${joined}\n</document>` }],
          maxTokens,
          temperature: 0.3,
          meta,
        }),
      stage
    );
    const trimmed = text.trim();
    try {
      // Never trust a model that claims it received no content
      assertGrounded(trimmed, stage ?? 'summary');
      return trimmed;
    } catch (err) {
      if (attempt < maxUngroundedRetries) continue; // gateway flake — try again
      throw err;
    }
  }
}

async function reducePartials(partials, { instruction, cfg, maxTokens, stage, meta }) {
  if (partials.length === 1) return partials[0];
  // Batch partials under the char budget; recurse until one summary remains
  const batches = [];
  let current = [];
  let size = 0;
  for (const p of partials) {
    if (current.length && size + p.length > MAP_CHAR_LIMIT) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(p);
    size += p.length;
  }
  if (current.length) batches.push(current);

  const reduceInstruction =
    'Combine the following partial summaries of one document into a single coherent summary.\n' +
    'Merge duplicates, keep every distinct key fact, and follow the same output format:\n' +
    instruction;
  const combined = [];
  let reduceRound = 1;
  for (const batch of batches) {
    combined.push(
      await summarizeTexts(batch.map((p) => `Partial summary:\n${p}`), {
        instruction: reduceInstruction,
        cfg,
        maxTokens,
        stage: `${stage} (combine pass ${reduceRound++} of ${batches.length})`,
      })
    );
  }
  if (combined.length === 1) return combined[0];
  return reducePartials(combined, { instruction, cfg, maxTokens, stage, meta });
}

/** Persist resumable per-batch state under the DETAILED summary row. */
async function persistPartials(documentId, userId, state) {
  await prisma.summary.upsert({
    where: { documentId_kind: { documentId, kind: 'DETAILED' } },
    create: { documentId, userId, kind: 'DETAILED', content: null, partials: state },
    update: { content: null, partials: state },
  });
}

export async function generateSummary({ userId, documentId, kind }) {
  // Shared retrieval for BOTH compact and detailed summaries: guarantees the
  // document exists, is owned, is READY, and has persisted, non-empty chunks —
  // with distinct per-stage errors instead of an empty source payload.
  const { doc, chunks } = await loadDocumentSource({ userId, documentId });

  const cfg = await resolveAiConfig(userId);
  const { instruction, maxTokens } = PROMPTS[kind];
  const unit = PAGE_LABEL[doc.fileExt] ?? 'part';
  const meta = { userId, feature: 'summaries', operationId: newOperationId() };

  let content;
  const totalChars = chunks.reduce((n, c) => n + c.content.length, 0);
  if (totalChars <= DIRECT_CHAR_LIMIT) {
    content = await summarizeTexts(chunks.map((c) => formatChunkForPrompt(c, unit)), {
      instruction,
      cfg,
      maxTokens,
      stage: 'summarizing the document',
      meta,
    });
  } else {
    // Map: summarize chunk batches with resumable partials; Reduce: merge.
    const texts = chunks.map((c) => formatChunkForPrompt(c, unit));
    const batches = buildBatches(texts, MAP_CHAR_LIMIT);

    // Resume state: reuse partial results whose input signature still matches
    // (provider + model + exact batch contents). A provider/model switch or
    // re-processed document invalidates them automatically.
    const existingRow = await prisma.summary.findUnique({
      where: { documentId_kind: { documentId, kind: 'DETAILED' } },
      select: { partials: true },
    });
    let state =
      existingRow?.partials && existingRow.partials.provider === cfg.provider && existingRow.partials.model === cfg.model
        ? { ...existingRow.partials, batches: { ...(existingRow.partials.batches ?? {}) } }
        : { provider: cfg.provider, model: cfg.model, total: batches.length, batches: {} };

    const mapInstruction =
      `Summarize this PART of a longer study document (${unit}s may be labeled like [${unit} 3]). ` +
      'Preserve key facts, definitions, terms, numbers and examples in concise Markdown bullets. ' +
      'This partial summary will later be merged with others.';

    const partialTexts = [];
    for (let i = 0; i < batches.length; i++) {
      const batchTexts = batches[i].indices.map((idx) => texts[idx]);
      const sig = batchSignature(batchTexts, cfg.provider, cfg.model);
      let text = state.batches[i]?.sig === sig ? state.batches[i].text : null;
      if (!text) {
        text = await summarizeTexts(batchTexts, {
          instruction: mapInstruction,
          cfg,
          maxTokens: 1200,
          stage: `summarizing batch ${i + 1} of ${batches.length}`,
          meta,
        });
        state.batches[i] = { sig, text };
        // Persist after every successful batch so rate limits / crashes resume
        await persistPartials(documentId, userId, state);
      }
      partialTexts.push(text);
    }

    content = await reducePartials(partialTexts, {
      instruction,
      cfg,
      maxTokens,
      stage: 'combining batch summaries',
      meta,
    });
  }

  if (!content || content.length < 20) {
    throw new Error('The AI returned an empty summary — try again or use a different model');
  }
  // Last line of defense: the saved summary must use the document's own
  // distinctive vocabulary — never save fluent but source-free output.
  assertGroundedVocabulary(content, chunks.map((c) => c.content), { context: kind.toLowerCase() + ' summary' });

  const summary = await prisma.summary.upsert({
    where: { documentId_kind: { documentId, kind } },
    create: { userId, documentId, kind, content, provider: cfg.provider, model: cfg.model, partials: null },
    update: { content, provider: cfg.provider, model: cfg.model, partials: null },
  });
  return summary;
}
