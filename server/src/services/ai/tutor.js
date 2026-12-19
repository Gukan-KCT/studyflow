import { prisma } from '../../lib/prisma.js';
import { resolveAiConfig, resolveReasoningEffort, effectiveOutputTokenCeiling } from './config.js';
import { chatCompletion } from './provider.js';
import { retrieveChunks } from '../retrieval.js';
import { newOperationId } from '../usage.js';
import { loadDocumentSource, assertGrounded } from '../documentSource.js';
import { webLookupEnabled, questionKeywords, needsWebContext, fetchWebContext } from './webContext.js';

const MAX_CONTEXT_CHARS = 6_000;
const MAX_HISTORY_MESSAGES = 8;

function pageTag(chunk, unit) {
  if (chunk.pageStart == null) return '';
  return chunk.pageEnd > chunk.pageStart ? `[${unit}s ${chunk.pageStart}-${chunk.pageEnd}]` : `[${unit} ${chunk.pageStart}]`;
}

// A presentation chunk ends with the NEXT slide's page marker, so its stored
// pageEnd overshoots by one. Its own "## Slide N" headings are the exact slides
// it covers; use them when present and keep the stored range otherwise.
function withSlideRange(chunk) {
  const slides = [...chunk.content.matchAll(/^## Slide (\d+)\b/gm)].map((m) => Number(m[1]));
  if (slides.length === 0) return chunk;
  return { ...chunk, pageStart: slides[0], pageEnd: slides[slides.length - 1] };
}

// Short human label for a source, from the excerpt itself: its heading
// ("## Slide 9: Design challenge" -> "Design challenge"), or, when that heading
// is only an all-caps section label shared by many slides ("INTRODUCTION"),
// the slide's own first line. null when the excerpt has neither.
export function sourceTitle(content) {
  const text = String(content ?? '');
  const clean = (t) => t.replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim();
  const headingLine = text.match(/^#{1,3}\s+(.+)$/m);
  const heading = headingLine ? clean(headingLine[1].replace(/^Slide\s+\d+\s*[:.\-–]?\s*/i, '')) : '';
  if (heading && heading !== heading.toUpperCase()) return heading.slice(0, 80);
  const after = headingLine ? text.slice(headingLine.index + headingLine[0].length) : text;
  const firstLine = after
    .split('\n')
    .map((l) => clean(l.replace(/<!--.*?-->/g, '')))
    .find((l) => l.length > 2);
  const label = firstLine && firstLine.length <= 90 ? firstLine : heading;
  return label ? label.slice(0, 80) : null;
}

/** Refs cited in the answer, in order of first appearance: "[S1]", "[S2, W1]", "[S1][S3]". */
export function citedRefs(text) {
  const order = [];
  for (const m of String(text ?? '').matchAll(/\[((?:[SW]\d+\s*[,;]?\s*)+)\]/g)) {
    for (const ref of m[1].match(/[SW]\d+/g) ?? []) if (!order.includes(ref)) order.push(ref);
  }
  return order;
}

/** The text without its citation tags: "Cells divide [S1, S2]." -> "Cells divide." */
function withoutCitationTags(text) {
  return String(text ?? '').replace(/\s*\[(?:[SW]\d+\s*[,;]?\s*)+\]/g, '');
}

/**
 * Answer a question grounded in the document via FTS retrieval.
 * Returns { answer, citations }. Document citations:
 *   {ref:'S1', kind:'document', chunkId, page, pageEnd, title, snippet}
 * External citations (only when the document did not cover the question):
 *   {ref:'W1', kind:'web', title, url, snippet}
 * The model is told to cite [S1]/[W1]; refs that don't map to a real retrieved
 * chunk or a real fetched article are dropped, so a citation never points at
 * something that wasn't in the context.
 */
export async function tutorAnswer({ userId, documentId, question, history = [], onDelta, onStart, signal, fetchImpl }) {
  const { doc } = await loadDocumentSource({ userId, documentId });

  const unit = doc.fileExt === 'pptx' ? 'slide' : 'page';
  const retrieved = (await retrieveChunks({ userId, documentId, question })).map((chunk) =>
    unit === 'slide' ? withSlideRange(chunk) : chunk
  );
  if (retrieved.length === 0) throw new Error('This document has no extracted text to answer from');
  // Build context under a hard char budget (most relevant first)
  const sources = [];
  const blocks = [];
  let contextSize = 0;
  retrieved.forEach((chunk, i) => {
    if (contextSize >= MAX_CONTEXT_CHARS) return;
    const ref = `S${i + 1}`;
    const block = `[${ref}] ${pageTag(chunk, unit)}\n${chunk.content}`;
    if (contextSize + block.length > MAX_CONTEXT_CHARS) return;
    contextSize += block.length;
    blocks.push(block);
    sources.push({
      ref,
      kind: 'document',
      chunkId: chunk.chunkId,
      page: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      title: sourceTitle(chunk.content),
      snippet: chunk.snippet,
    });
  });
  const context = blocks.join('\n\n---\n\n');

  // Outside context only when the document does not cover the question
  const keywords = questionKeywords(question);
  const webPages =
    webLookupEnabled() && needsWebContext({ keywords, chunks: retrieved })
      ? await fetchWebContext(keywords, { signal, fetchImpl })
      : [];
  const webSources = webPages.map((p, i) => ({ ref: `W${i + 1}`, kind: 'web', title: p.title, url: p.url, snippet: p.extract }));
  const webContext = webSources.map((w) => `[${w.ref}] ${w.title} (Wikipedia)\n${w.snippet}`).join('\n\n---\n\n');

  // Stored messages carry the MessageRole enum (USER / ASSISTANT); providers want lowercase roles.
  // Earlier answers cite [S#] excerpts from their own turn, which this prompt does not contain,
  // so those tags are removed. The conversation must open with the student.
  const recentHistory = history
    .map((m) => {
      const role = typeof m?.role === 'string' ? m.role.toLowerCase() : '';
      const content = typeof m?.content === 'string' ? m.content : '';
      return { role, content: (role === 'assistant' ? withoutCitationTags(content) : content).trim() };
    })
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content)
    .slice(-MAX_HISTORY_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  while (recentHistory[0]?.role === 'assistant') recentHistory.shift();

  const citationRules =
    'Cite with bracketed tags right after the sentence they support, e.g. [S1] or [S2, S3]; the app turns them into a source list. ' +
    'Never write slide or page numbers, or phrases like "slide 4 says", in your prose.';
  const system = webSources.length
    ? 'You are a precise study tutor. The student\'s document excerpts [S#] are the primary source of truth: answer from them first. ' +
      'The external excerpts [W#] are only for what the document does not cover. Use them sparingly, put that information in a short final ' +
      'section headed "## Beyond your document", and cite it with [W#]. If an external excerpt disagrees with the document, say what the ' +
      'document says and note that the outside source differs; never replace the document\'s content. Never use knowledge beyond these excerpts. ' +
      citationRules +
      ' Write clear, well-structured Markdown: short paragraphs, ## headings for distinct parts, lists for steps, **bold** for key terms.'
    : 'You are a precise study tutor. Answer ONLY from the numbered source excerpts provided. ' +
      'If the sources do not contain the answer, say exactly that — never guess or use outside knowledge. ' +
      citationRules +
      ' Write clear, well-structured Markdown: short paragraphs, ## headings for distinct parts, lists for steps, **bold** for key terms.';

  const cfg = await resolveAiConfig(userId);
  const reasoningEffort = resolveReasoningEffort(cfg);
  const maxTokens = Math.min(8192, effectiveOutputTokenCeiling(cfg));
  const startedAt = Date.now();
  let queueWaitMs = 0;
  let modelTtftMs = null;

  const completion = await chatCompletion({
    meta: { userId, feature: 'tutor', operationId: newOperationId() },
    ...cfg,
    priority: 'high',
    system,
    messages: [
      ...recentHistory,
      {
        role: 'user',
        content:
          `Study material excerpts from "${doc.title}":\n\n${context}\n\n` +
          (webSources.length ? `External reference excerpts (use only if the document does not cover it):\n\n${webContext}\n\n` : '') +
          `Question: ${question}\n\n` +
          (webSources.length
            ? 'Answer from the document excerpts first and cite them like [S1]; add outside information only where needed, cited like [W1].'
            : 'Answer using only these excerpts and cite them like [S1]. If they do not answer the question, say so.'),
      },
    ],
    maxTokens,
    temperature: 0.3,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    signal,
    timeoutMs: 180_000,
    onQueueReady: (info) => {
      queueWaitMs = info?.queueWaitMs ?? 0;
    },
    ...(typeof onDelta === 'function'
      ? {
          onStart: (meta) => {
            modelTtftMs = meta?.ttftMs ?? null;
            onStart?.({ ttftMs: modelTtftMs, queueWaitMs });
          },
          onDelta,
        }
      : {}),
  });

  const text = completion?.text;
  assertGrounded(text, 'tutor answer');
  // Keep only citations that map to provided sources, in the order the answer uses them
  const byRef = new Map([...sources, ...webSources].map((s) => [s.ref, s]));
  const citations = citedRefs(text).map((ref) => byRef.get(ref)).filter(Boolean);
  // The model cited nothing: attach the top document excerpt for provenance,
  // but only when full-text search actually matched it to the question.
  const finalCitations =
    citations.length > 0 ? citations : Number(retrieved[0]?.score) > 0 ? sources.slice(0, 1) : [];

  const telemetry = {
    queueWaitMs: completion?.queueWaitMs ?? queueWaitMs,
    ttftMs: completion?.ttftMs ?? modelTtftMs,
    latencyMs: completion?.latencyMs ?? Date.now() - startedAt,
    inputTokens: completion?.usage?.inputTokens ?? null,
    outputTokens: completion?.usage?.outputTokens ?? null,
    reasoningTokens: completion?.usage?.reasoningTokens ?? null,
    finishReason: completion?.finishReason ?? null,
    attemptNo: completion?.attemptNo ?? 1,
    cancelled: false,
  };

  return { answer: text.trim(), citations: finalCitations, telemetry };
}
//
