import { prisma } from '../../lib/prisma.js';
import { resolveAiConfig } from './config.js';
import { chatCompletion } from './provider.js';

/**
 * AI study tasks. Long documents are never sent in one blind request: text is
 * summarized per chunk-batch (map) and the partials are reduced recursively
 * under the same char budget until a single summary fits.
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

async function summarizeTexts(texts, { instruction, cfg, maxTokens }) {
  const joined = texts.join('\n\n---\n\n');
  const { text } = await chatCompletion({
    ...cfg,
    system:
      'You are an expert study assistant. You summarize academic material faithfully — ' +
      'never invent facts, and only use the provided content.',
    messages: [{ role: 'user', content: `${instruction}\n\n<document>\n${joined}\n</document>` }],
    maxTokens,
    temperature: 0.3,
  });
  return text.trim();
}

async function reducePartials(partials, { instruction, cfg, maxTokens }) {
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
  for (const batch of batches) {
    combined.push(
      await summarizeTexts(batch.map((p) => `Partial summary:\n${p}`), { instruction: reduceInstruction, cfg, maxTokens })
    );
  }
  if (combined.length === 1) return combined[0];
  return reducePartials(combined, { instruction, cfg, maxTokens });
}

export async function generateSummary({ userId, documentId, kind }) {
  const doc = await prisma.document.findFirst({ where: { id: documentId, userId } });
  if (!doc) throw new Error('Document not found');
  if (doc.status === 'NEEDS_OCR') {
    throw new Error('This document has no extractable text (scanned images only), so it cannot be summarized');
  }
  if (doc.status !== 'READY') {
    throw new Error('This document has not been processed successfully yet');
  }

  const chunks = await prisma.documentChunk.findMany({
    where: { documentId },
    orderBy: { idx: 'asc' },
    select: { content: true, pageStart: true, pageEnd: true },
  });
  if (chunks.length === 0) throw new Error('Document has no extracted text to summarize');

  const cfg = await resolveAiConfig(userId);
  const { instruction, maxTokens } = PROMPTS[kind];
  const unit = PAGE_LABEL[doc.fileExt] ?? 'part';

  let content;
  const totalChars = chunks.reduce((n, c) => n + c.content.length, 0);
  if (totalChars <= DIRECT_CHAR_LIMIT) {
    content = await summarizeTexts(chunks.map((c) => formatChunkForPrompt(c, unit)), {
      instruction,
      cfg,
      maxTokens,
    });
  } else {
    // Map: summarize chunk batches; Reduce: merge partials recursively
    const batches = [];
    let current = [];
    let size = 0;
    for (const c of chunks) {
      if (current.length && size + c.content.length > MAP_CHAR_LIMIT) {
        batches.push(current);
        current = [];
        size = 0;
      }
      current.push(c);
      size += c.content.length;
    }
    if (current.length) batches.push(current);

    const mapInstruction =
      `Summarize this PART of a longer study document (${unit}s may be labeled like [${unit} 3]). ` +
      'Preserve key facts, definitions, terms, numbers and examples in concise Markdown bullets. ' +
      'This partial summary will later be merged with others.';
    const partials = [];
    for (const batch of batches) {
      partials.push(
        await summarizeTexts(batch.map((c) => formatChunkForPrompt(c, unit)), {
          instruction: mapInstruction,
          cfg,
          maxTokens: 1200,
        })
      );
    }
    content = await reducePartials(partials, { instruction, cfg, maxTokens });
  }

  if (!content || content.length < 20) {
    throw new Error('The AI returned an empty summary — try again or use a different model');
  }

  const summary = await prisma.summary.upsert({
    where: { documentId_kind: { documentId, kind } },
    create: { userId, documentId, kind, content, provider: cfg.provider, model: cfg.model },
    update: { content, provider: cfg.provider, model: cfg.model },
  });
  return summary;
}
