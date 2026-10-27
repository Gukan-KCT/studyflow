import { prisma } from '../../lib/prisma.js';
import { logger } from '../../logger.js';
import { resolveAiConfig, effectiveMapCharLimit, effectiveCombineCharLimit } from './config.js';
import { chatCompletion } from './provider.js';
import { buildBatches, batchSignature, callWithPacing, mapWithConcurrency } from './mapreduce.js';
export { batchSignature, persistPartials, PROMPTS, COMBINE_CHAR_LIMIT };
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
/**
 * Character budget for combine (reduce) groups. Documents up to DIRECT_CHAR_LIMIT
 * (14k) are safely summarized in one direct request without chunking. Similarly,
 * saved partial summaries are grouped under COMBINE_CHAR_LIMIT so they can be merged
 * in one or a small number of combine calls without exceeding verified request
 * constraints or forcing single-item groups. Configurable via AI_COMBINE_CHAR_LIMIT.
 */
const COMBINE_CHAR_LIMIT = Number(process.env.AI_COMBINE_CHAR_LIMIT) || DIRECT_CHAR_LIMIT;
const PAGE_LABEL = { pdf: 'page', pptx: 'slide' };

const PROMPTS = {
  COMPACT: {
    instruction:
      'Produce a compact study summary in Markdown:\n' +
      '- A 2-4 sentence overview paragraph\n' +
      '- A "## Key Points" section with 5-8 concise bullets capturing the essentials\n' +
      'Be brief but precise. Keep technical terms in **bold**. Total under 250 words.',
    maxTokens: 8192,
  },
  DETAILED: {
    instruction:
      'Produce a detailed study summary in Markdown:\n' +
      '- "## Overview" with a solid paragraph\n' +
      '- One "## <Topic>" section per major topic with bullet points\n' +
      '- Preserve definitions, formulas, names, numbers and examples; bold key terms\n' +
      '- Close with "## Things to Remember" (5-8 bullets)\n' +
      'Be thorough — this replaces re-reading the source.',
    maxTokens: 8192,
  },
};

function formatChunkForPrompt(chunk, unit) {
  const label =
    chunk.pageStart != null
      ? `[${unit} ${chunk.pageStart}${chunk.pageEnd > chunk.pageStart ? `-${chunk.pageEnd}` : ''}] `
      : '';
  return `${label}${chunk.content}`;
}

async function summarizeTexts(texts, { instruction, cfg, maxTokens, stage, meta, reasoningEffort }) {
  const joined = texts.join('\n\n---\n\n');
  // Flaky-gateway resilience: retry a LIMITED number of times with backoff for
  // transient failure classes — timeouts (observed non-deterministic stalls),
  // network errors, provider hiccups, empty replies (reasoning budget) and
  // ungrounded answers. Permanent errors (auth / rate-limit-after-pacing /
  // model) are NEVER retried here. Rate limits are waited out inside
  // callWithPacing before any of this applies.
  const maxRetries = 2;
  const retryableKind = (err) => ['timeout', 'network', 'provider'].includes(err?.kind);

  for (let attempt = 0; ; attempt++) {
    let text;
    try {
      ({ text } = await callWithPacing(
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
            reasoningEffort,
            timeoutMs: 180_000, // slow gateways: typical 45-65s, observed outliers past 120s
          }),
        stage
      ));
    } catch (err) {
      if (attempt < maxRetries && retryableKind(err)) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1))); // backoff
        continue;
      }
      if (!err.stage) err.stage = stage;
      throw err;
    }

    const trimmed = text.trim();
    try {
      if (trimmed.length < 20) {
        // Reasoning models can exhaust max_tokens before emitting any text
        const err = new Error('The model returned an empty response — likely spent its token budget on reasoning. Retry, or raise the model token budget');
        err.kind = 'provider';
        err.stage = stage;
        throw err;
      }
      // Never trust a model that claims it received no content
      assertGrounded(trimmed, stage ?? 'summary');
      // The reply must actually reflect the source text it was given
      if (texts.length > 0 && joined.length > 400) {
        assertGroundedVocabulary(trimmed, texts, { minHits: 1, context: stage ?? 'summary' });
      }
      return trimmed;
    } catch (err) {
      if (attempt < maxRetries && retryableKind(err)) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1))); // backoff
        continue;
      }
      throw err;
    }
  }
}

/**
 * Combine partial summaries into the final one via bounded, resumable passes.
 * Each pass's results are persisted through combineState.get/set (keyed by a
 * content signature of the exact inputs), so a stalled pass costs only itself
 * on retry — completed combine work is never repeated.
 */
export async function reducePartials(
  partials,
  { instruction, cfg, maxTokens, stage, meta, batchCharLimit = COMBINE_CHAR_LIMIT, reasoningEffort, combineState, depth = 0 }
) {
  if (partials.length === 1) return partials[0];

  let texts = partials;
  let level = 0;
  while (texts.length > 1) {
    // Plan this level's batches under the char budget
    const batches = [];
    let current = [];
    let size = 0;
    for (const p of texts) {
      if (current.length && size + p.length > batchCharLimit) {
        batches.push(current);
        current = [];
        size = 0;
      }
      current.push(p);
      size += p.length;
    }
    if (current.length) batches.push(current);

    // If every batch is a single item, pair them up so combine actually reduces items
    if (batches.every((b) => b.length === 1) && batches.length > 1) {
      batches.length = 0;
      for (let j = 0; j < texts.length; j += 2) {
        batches.push(texts.slice(j, j + 2));
      }
    }

    if (level >= 10) {
      throw new Error('Combine pass exceeded maximum level limit without reducing to a single summary');
    }

    const reduceInstruction =
      'Combine the following partial summaries of one document into a single coherent summary.\n' +
      'Merge duplicates, keep every distinct key fact, and follow the same output format:\n' +
      instruction;

    const combined = [];
    for (let i = 0; i < batches.length; i++) {
      const batchTexts = batches[i];
      // Checkpoint lookup: reuse a completed combine result when the exact
      // inputs (content + provider + model) are unchanged.
      let text = combineState?.get?.(level, i, batchTexts);
      if (!text) {
        if (batchTexts.length === 1 && batches.length > 1) {
          // An isolated partial summary does not need an expensive LLM call
          // to "combine" with itself; carry it forward to the next level.
          text = batchTexts[0];
        } else {
          try {
            text = await summarizeTexts(batchTexts.map((t) => `Partial summary:\n${t}`), {
              instruction: reduceInstruction,
              cfg,
              maxTokens,
              stage: `${stage} (combine pass ${level + 1}, group ${i + 1} of ${batches.length})`,
              meta,
              reasoningEffort,
            });
          } catch (err) {
            // Adaptive sub-split: a specific group can repeatedly stall or blow
            // the reasoning budget (observed content-dependent on some gateways).
            // Halve the group — at a paragraph boundary for single texts — and
            // combine the halves instead, guaranteeing forward progress.
            // Bounded depth (depth < 2) prevents endless recursive splitting.
            if (['timeout', 'provider', 'network'].includes(err.kind) && batchTexts.length > 0 && depth < 2) {
              if (batchTexts.length > 2) {
                const mid = Math.ceil(batchTexts.length / 2);
                const groupA = batchTexts.slice(0, mid);
                const groupB = batchTexts.slice(mid);
                const [subA, subB] = await Promise.all([
                  reducePartials(groupA, {
                    instruction: reduceInstruction,
                    cfg,
                    maxTokens,
                    stage: `${stage} (sub-split A)`,
                    meta,
                    batchCharLimit,
                    reasoningEffort,
                    combineState,
                    depth: depth + 1,
                  }),
                  reducePartials(groupB, {
                    instruction: reduceInstruction,
                    cfg,
                    maxTokens,
                    stage: `${stage} (sub-split B)`,
                    meta,
                    batchCharLimit,
                    reasoningEffort,
                    combineState,
                    depth: depth + 1,
                  }),
                ]);
                text = await reducePartials([subA, subB], {
                  instruction: reduceInstruction,
                  cfg,
                  maxTokens,
                  stage: `${stage} (sub-merge)`,
                  meta,
                  batchCharLimit,
                  reasoningEffort,
                  combineState,
                  depth: depth + 1,
                });
              } else if (batchTexts.length === 2) {
                // If there are exactly 2 texts, splitting into 2 single items would return
                // the exact same 2 items unchanged. Instead, attempt to split each individual text.
                const splitA = splitSingleText(batchTexts[0]);
                const splitB = splitSingleText(batchTexts[1]);
                if (splitA || splitB) {
                  const subA = splitA
                    ? await reducePartials(splitA, {
                        instruction: reduceInstruction,
                        cfg,
                        maxTokens,
                        stage: `${stage} (sub-split A)`,
                        meta,
                        batchCharLimit,
                        reasoningEffort,
                        combineState,
                        depth: depth + 1,
                      })
                    : batchTexts[0];
                  const subB = splitB
                    ? await reducePartials(splitB, {
                        instruction: reduceInstruction,
                        cfg,
                        maxTokens,
                        stage: `${stage} (sub-split B)`,
                        meta,
                        batchCharLimit,
                        reasoningEffort,
                        combineState,
                        depth: depth + 1,
                      })
                    : batchTexts[1];

                  if (subA.length < batchTexts[0].length || subB.length < batchTexts[1].length) {
                    text = await reducePartials([subA, subB], {
                      instruction: reduceInstruction,
                      cfg,
                      maxTokens,
                      stage: `${stage} (sub-merge)`,
                      meta,
                      batchCharLimit,
                      reasoningEffort,
                      combineState,
                      depth: depth + 1,
                    });
                  } else {
                    throw err;
                  }
                } else {
                  throw err;
                }
              } else {
                const half = splitSingleText(batchTexts[0]);
                if (half) {
                  text = await reducePartials(half, {
                    instruction: reduceInstruction,
                    cfg,
                    maxTokens,
                    stage: `${stage} (sub-split)`,
                    meta,
                    batchCharLimit,
                    reasoningEffort,
                    combineState,
                    depth: depth + 1,
                  });
                } else {
                  throw err;
                }
              }
            } else {
              throw err;
            }
          }
          if (text) await combineState?.set?.(level, i, batchTexts, text);
        }
      }
      combined.push(text);
    }
    texts = combined;
    level += 1;
  }
  return texts[0];
}

/**
 * Split a single failing text at a paragraph boundary near the middle.
 * Single texts split at a paragraph boundary near the middle
 * (their content is only used as combine input, so the cut is safe).
 */
function splitSingleText(single) {
  if (!single || single.length < 800) return null; // too small to benefit; surface the error
  const paras = single.split(/\n\n+/);
  if (paras.length < 2) return null;
  let acc = 0;
  let cut = 1;
  for (let i = 0; i < paras.length - 1; i++) {
    acc += paras[i].length;
    if (acc >= single.length / 2) {
      cut = i + 1;
      break;
    }
  }
  const a = paras.slice(0, cut).join('\n\n');
  const b = paras.slice(cut).join('\n\n');
  const result = [a, b].filter((t) => t.trim().length > 0);
  return result.length === 2 ? result : null;
}

function splitGroup(texts) {
  if (texts.length > 1) {
    const mid = Math.ceil(texts.length / 2);
    return [texts.slice(0, mid), texts.slice(mid)];
  }
  return splitSingleText(texts[0]);
}

/** Persist resumable per-batch state under the owning kind's summary row. */
async function persistPartials(documentId, userId, state, kind) {
  if (!kind) {
    throw new Error('persistPartials requires an explicit summary kind');
  }
  await prisma.summary.upsert({
    where: { documentId_kind: { documentId, kind } },
    create: { documentId, userId, kind, content: null, partials: state },
    update: { content: null, partials: state },
  });
}

export async function generateSummary({ userId, documentId, kind, onProgress, signal }) {
  if (signal?.aborted) throw new Error('Generation cancelled by user');
  // Shared retrieval for BOTH compact and detailed summaries: guarantees the
  // document exists, is owned, is READY, and has persisted, non-empty chunks —
  // with distinct per-stage errors instead of an empty source payload.
  const { doc, chunks } = await loadDocumentSource({ userId, documentId });
  onProgress?.({ stage: 'Analyzing document structure', percent: 5 });

  const cfg = await resolveAiConfig(userId);
  const { instruction, maxTokens } = PROMPTS[kind];
  const unit = PAGE_LABEL[doc.fileExt] ?? 'part';
  const meta = { userId, feature: 'summaries', operationId: newOperationId() };

  let content;
  const totalChars = chunks.reduce((n, c) => n + c.content.length, 0);
  if (totalChars <= DIRECT_CHAR_LIMIT) {
    if (signal?.aborted) throw new Error('Generation cancelled by user');
    onProgress?.({ stage: 'Summarizing document', percent: 30 });
    content = await summarizeTexts(chunks.map((c) => formatChunkForPrompt(c, unit)), {
      instruction,
      cfg,
      maxTokens,
      stage: 'summarizing the document',
      meta,
      reasoningEffort: 'low',
    });
  } else {
    // Map: summarize chunk batches with resumable partials; Reduce: merge.
    const texts = chunks.map((c) => formatChunkForPrompt(c, unit));
    // Provider-aware batch size: gateways that drop large bodies (Darkbloom)
    // get much smaller batches; configurable via AI_MAP_CHAR_LIMIT /
    // DARKBLOOM_MAP_CHAR_LIMIT.
    const mapBatchCharLimit = effectiveMapCharLimit(cfg);
    const batches = buildBatches(texts, mapBatchCharLimit);

    // Resume + cross-kind reuse: section summaries saved by EITHER kind are
    // interchangeable (identical map instruction) and keyed by an exact input
    // signature (provider + model + batch content). A compact request reuses
    // detailed's saved batches — and vice versa — so only unfinished batches
    // are requested; unchanged inputs never trigger provider calls.
    const batchTextsAll = batches.map((b) => b.indices.map((idx) => texts[idx]));
    const siblingKind = kind === 'DETAILED' ? 'COMPACT' : 'DETAILED';
    const candidateRows = await prisma.summary.findMany({
      where: { documentId, kind: { in: [kind, siblingKind] } },
      select: { kind: true, partials: true },
    });
    const state = { provider: cfg.provider, model: cfg.model, total: batches.length, batches: {}, combine: null };
    for (const row of candidateRows) {
      const st = row.partials;
      if (!st || st.provider !== cfg.provider || st.model !== cfg.model) continue;
      if (row.kind === kind) {
        // own row: keep its combine checkpoints too
        if (st.combine?.sig) state.combine = st.combine;
      }
      for (const [k, v] of Object.entries(st.batches ?? {})) {
        const i = Number(k);
        if (i < batches.length && v?.sig === batchSignature(batchTextsAll[i], cfg.provider, cfg.model) && v.text) {
          state.batches[i] = { sig: v.sig, text: v.text };
        }
      }
    }
    await persistPartials(documentId, userId, state, kind);

    const mapInstruction =
      `Summarize this PART of a longer study document (${unit}s may be labeled like [${unit} 3]). ` +
      'Preserve key facts, definitions, terms, numbers and examples in concise Markdown bullets. ' +
      'This partial summary will later be merged with others.';

    // Independent map batches run with bounded concurrency (2): roughly halves
    // map wall time on slow gateways while respecting rate limits. Each batch
    // persists its checkpoint the moment it completes.
    const reused = batches.filter((_, i) => state.batches[i]?.text).length;
    if (reused > 0) {
      logger.info('map batches reused from checkpoints', { documentId, kind, reused, total: batches.length });
    }
    onProgress?.({
      stage: reused > 0 ? `Reusing ${reused} saved batches` : 'Starting batch summaries',
      done: reused,
      total: batches.length,
      percent: Math.round((reused / batches.length) * 40) + 10,
    });

    await mapWithConcurrency(
      batches.map((batch, i) => ({ batch, i })),
      2,
      async ({ batch, i }) => {
        if (signal?.aborted) throw new Error('Generation cancelled by user');
        if (state.batches[i]?.text) return; // reused from checkpoint
        const batchTexts = batch.indices.map((idx) => texts[idx]);
        const text = await summarizeTexts(batchTexts, {
          instruction: mapInstruction,
          cfg,
          maxTokens: 4096,
          stage: `summarizing batch ${i + 1} of ${batches.length}`,
          meta,
          reasoningEffort: 'low',
        });
        state.batches[i] = {
          sig: batchSignature(batchTexts, cfg.provider, cfg.model),
          text,
        };
        await persistPartials(documentId, userId, state, kind);
        const doneBatches = Object.keys(state.batches).length;
        onProgress?.({
          stage: `Summarizing batch ${i + 1} of ${batches.length}`,
          done: doneBatches,
          total: batches.length,
          percent: Math.min(80, 10 + Math.round((doneBatches / batches.length) * 70)),
        });
      }
    );
    const partialTexts = batches.map((_, i) => state.batches[i].text);

    if (signal?.aborted) throw new Error('Generation cancelled by user');
    onProgress?.({
      stage: 'Combining batch summaries',
      done: batches.length,
      total: batches.length,
      percent: 85,
    });

    // Combine passes checkpoint through the same partials row: each completed
    // group persists immediately, so stalled runs resume at the exact group.
    const combineSig = batchSignature(partialTexts, cfg.provider, cfg.model);
    const combineState = {
      get(level, idx, batchTexts) {
        const sig = batchSignature(batchTexts, cfg.provider, cfg.model);
        return state.combine?.sig === combineSig && state.combine?.levels?.[level]?.[idx]?.sig === sig
          ? state.combine.levels[level][idx].text
          : null;
      },
      async set(level, idx, batchTexts, text) {
        if (signal?.aborted) throw new Error('Generation cancelled by user');
        state.combine = state.combine?.sig === combineSig ? state.combine : { sig: combineSig, levels: {} };
        state.combine.levels[level] = state.combine.levels[level] ?? {};
        state.combine.levels[level][idx] = {
          sig: batchSignature(batchTexts, cfg.provider, cfg.model),
          text,
        };
        await persistPartials(documentId, userId, state, kind);
        onProgress?.({
          stage: 'Combining batch summaries',
          done: batches.length,
          total: batches.length,
          percent: 90,
        });
      },
    };
    content = await reducePartials(partialTexts, {
      instruction,
      cfg,
      maxTokens,
      stage: 'combining batch summaries',
      meta,
      batchCharLimit: effectiveCombineCharLimit(cfg),
      reasoningEffort: 'low',
      combineState,
    });
  }

  if (signal?.aborted) throw new Error('Generation cancelled by user');
  onProgress?.({ stage: 'Finalizing summary', percent: 95 });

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
