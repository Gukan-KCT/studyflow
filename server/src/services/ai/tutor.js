import { prisma } from '../../lib/prisma.js';
import { resolveAiConfig } from './config.js';
import { chatCompletion } from './provider.js';
import { retrieveChunks } from '../retrieval.js';
import { newOperationId } from '../usage.js';

const MAX_CONTEXT_CHARS = 12_000;
const MAX_HISTORY_MESSAGES = 8;

function pageTag(chunk, unit) {
  if (chunk.pageStart == null) return '';
  return chunk.pageEnd > chunk.pageStart ? `[${unit}s ${chunk.pageStart}-${chunk.pageEnd}]` : `[${unit} ${chunk.pageStart}]`;
}

/**
 * Answer a question grounded in the document via FTS retrieval.
 * Returns { answer, citations: [{ref, chunkId, page, pageEnd, snippet}] }.
 * The model is told to cite [S1]..[Sn]; citations are mapped back to the exact
 * retrieved chunks — refs the model invents that don't map to a real chunk are
 * dropped, so a citation never points at a page that wasn't in the context.
 */
export async function tutorAnswer({ userId, documentId, question, history = [] }) {
  const doc = await prisma.document.findFirst({ where: { id: documentId, userId } });
  if (!doc) throw new Error('Document not found');
  if (doc.status === 'NEEDS_OCR') {
    throw new Error('This document has no extractable text (scanned images only), so the tutor cannot read it');
  }
  if (doc.status !== 'READY') {
    throw new Error('This document has not been processed successfully yet');
  }

  const retrieved = await retrieveChunks({ userId, documentId, question });
  if (retrieved.length === 0) throw new Error('This document has no extracted text to answer from');

  const unit = doc.fileExt === 'pptx' ? 'slide' : 'page';
  // Build context under a hard char budget (most relevant first)
  const sources = [];
  let contextSize = 0;
  retrieved.forEach((chunk, i) => {
    if (contextSize >= MAX_CONTEXT_CHARS) return;
    const tag = pageTag(chunk, unit);
    const ref = `S${i + 1}`;
    const block = `[${ref}] ${tag}\n${chunk.content}`;
    if (contextSize + block.length > MAX_CONTEXT_CHARS) return;
    contextSize += block.length;
    sources.push({
      ref,
      chunkId: chunk.chunkId,
      page: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      snippet: chunk.snippet,
    });
  });

  const context = sources
    .map((s) => retrieved.find((_, i) => `S${i + 1}` === s.ref))
    .map((chunk, i) => `[${sources[i].ref}] ${pageTag(chunk, unit)}\n${chunk.content}`)
    .join('\n\n---\n\n');

  const recentHistory = history
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-MAX_HISTORY_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));

  const cfg = await resolveAiConfig(userId);
  const { text } = await chatCompletion({
    meta: { userId, feature: 'tutor', operationId: newOperationId() },
    ...cfg,
    system:
      'You are a precise study tutor. Answer ONLY from the numbered source excerpts provided. ' +
      'Cite sources inline as [S1], [S2] etc. right after the sentence they support. ' +
      'If the sources do not contain the answer, say exactly that — never guess or use outside knowledge. ' +
      'Be concise and helpful; use Markdown formatting where it aids clarity.',
    messages: [
      ...recentHistory,
      {
        role: 'user',
        content:
          `Study material excerpts from "${doc.title}":\n\n${context}\n\n` +
          `Question: ${question}\n\n` +
          'Answer using only these excerpts and cite them like [S1]. If they do not answer the question, say so.',
      },
    ],
    maxTokens: 1200,
    temperature: 0.3,
  });

  // Keep only citations that actually map to provided sources
  const usedRefs = new Set([...String(text).matchAll(/\[S(\d+)\]/g)].map((m) => `S${m[1]}`));
  const citations = sources.filter((s) => usedRefs.has(s.ref));
  // If the model cited nothing, attach the top source so the UI can still show provenance
  const finalCitations = citations.length > 0 ? citations : sources.slice(0, 1);

  return { answer: text.trim(), citations: finalCitations };
}
