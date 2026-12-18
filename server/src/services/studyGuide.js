import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { chatCompletion } from './ai/provider.js';
import { callWithPacing } from './ai/mapreduce.js';
import { assertGrounded, assertGroundedVocabulary } from './documentSource.js';
import { newOperationId } from './usage.js';
import { effectiveSectionMaxTokens, calculateItemTokenBudget } from './ai/config.js';
import { publishJobEvent } from './jobStream.js';

/**
 * Progressive study-guide generation. The outline is derived deterministically
 * from the cached Markdown sections (no AI call); each guide section is then
 * generated with grounded chunk context, validated, and persisted immediately
 * so the UI can render it before later sections finish. Failed runs resume:
 * sections already COMPLETED under the same sourceHash + promptVersion +
 * provider + model are reused, and the source-hash check invalidates guides
 * whose document changed.
 *
 * Fencing: before each section write the job row is re-read; a job that is no
 * longer RUNNING (cancelled / reconciled) aborts the worker, preventing stale
 * workers from overwriting newer attempts.
 */
export const PROMPT_VERSION = 'sg-v2';

// Formulas & Syntax is only planned when the source shows formulas, code,
// queries or commands, so theory documents don't pay for an empty call.
const FORMULA_SIGNALS = [
  /```/,
  /\b(formula|equation|theorem|syntax|expression|derivation)s?\b/i,
  /\b(SELECT|INSERT INTO|UPDATE|DELETE FROM|CREATE TABLE|ALTER TABLE)\b/,
  /\b(def|function|return|class|import|public static|#include)\b.*[({:;]/,
  /[=≤≥≠±√∑∫∂π]\s*[\w(]/,
];
export function hasFormulaOrCode(chunk) {
  const text = String(chunk?.content ?? '');
  return FORMULA_SIGNALS.some((re) => re.test(text));
}

const REQUIRED_SECTIONS = [
  { key: 'overview', title: 'Topic Overview' },
  { key: 'core-concepts', title: 'Core Concepts' },
  { key: 'definitions', title: 'Key Definitions', optional: true },
  { key: 'formulas', title: 'Formulas & Syntax', optional: true, when: (chunks) => chunks.some(hasFormulaOrCode) },
  { key: 'compare', title: 'Comparisons', optional: true },
  { key: 'exam-focus', title: 'Exam Focus & Common Mistakes' },
  { key: 'quick-revision', title: 'Quick Revision' },
];

/** What every section is for, so each one stays in its lane and nothing repeats. */
const GUIDE_LAYOUT =
  'This study guide is written section by section: Topic Overview (scope and learning objectives), ' +
  'Core Concepts (detailed explanations, step-by-step processes, the document\'s examples), Key Definitions, ' +
  'Formulas & Syntax (only for subjects that have them), Comparisons, Exam Focus & Common Mistakes, ' +
  'Quick Revision (last-minute bullets) and Practice Questions. Write ONLY the section requested below and ' +
  'leave the other sections\' material to them.';

/** Shared author instructions for every written section. */
export const STUDY_GUIDE_SYSTEM =
  'You are an experienced university lecturer turning a student\'s own course material into study notes ' +
  'that help them understand, revise and prepare for exams.\n\n' +
  'Source rules:\n' +
  '- The document excerpts are the source of truth. Keep their meaning and terminology. Never invent facts, ' +
  'definitions, formulas, code, figures, dates or citations, and never add topics the document does not cover.\n' +
  '- If an example of your own would genuinely help, keep it short and consistent with the document and label it ' +
  '"**Illustrative example (not from the document):**" so students can tell it apart. Prefer the document\'s own examples.\n' +
  '- If the excerpts do not support something, leave it out rather than guess.\n\n' +
  'Adapt to the subject: first infer the subject and kind of material from the excerpts. Programming: explain ' +
  'code, syntax, algorithms and common errors, showing only code the document contains, in fenced code blocks ' +
  'with a language tag. Databases: definitions, keys, normalisation steps, SQL from the document. Mathematics and ' +
  'sciences: formulas with what each symbol means and step-by-step worked solutions. Theory subjects: precise ' +
  'definitions, conceptual explanations, comparisons and revision points. Never force code or formulas into ' +
  'subjects that do not use them.\n\n' +
  'Writing: beginner-friendly but technically precise. No filler, no generic openings, no repeating the same point. ' +
  'Use clean Markdown: ### subheadings, short paragraphs, bullet lists, numbered steps for processes, tables for ' +
  'comparisons, **bold** for key terms. Do not start with a heading that repeats the section title.';

export const SECTION_PROMPTS = {
  overview:
    'Write the "Topic Overview" section: one short paragraph naming the subject and what this material covers; ' +
    'then "**By the end you should be able to:**" with 3-6 bullet learning objectives drawn from the material; ' +
    'then "**How the topics connect:**" with 2-5 bullets showing how the main topics build on or relate to each ' +
    'other (use the outline). About 120-250 words. No detailed explanations or definitions here.',
  'core-concepts':
    'Write the "Core Concepts" section, the main teaching part of the guide. Give each major concept or topic in ' +
    'the excerpts its own ### subheading, in the document\'s order. For each one explain what it is, how it works ' +
    'or why it matters, and how it relates to the other concepts. When the document describes a process, algorithm ' +
    'or workflow, present it as numbered steps. Include the document\'s examples (code, SQL, worked calculations, ' +
    'diagrams described in words) where they make the idea clearer. Cover every major topic present in the ' +
    'excerpts; do not silently drop one. Mention definitions only briefly (Key Definitions lists them). ' +
    'Length should follow the material: roughly 450-1100 words.',
  definitions:
    'Write the "Key Definitions" section: the 6-12 most important terms the document defines or clearly explains, ' +
    'as a Markdown table | Term | Definition |, one or two precise sentences each, keeping the document\'s meaning ' +
    'and wording. Order them as they appear in the document. Only terms from the document. ' +
    'If the excerpts define no terms, reply with exactly: NOT_APPLICABLE',
  formulas:
    'Write the "Formulas & Syntax" section: every formula, equation, rule, query, command or syntax pattern in the ' +
    'excerpts. For each: show it (fenced code block for code, SQL or commands; plain text for maths), explain what ' +
    'each part or symbol means, and say when to use it. Add a short worked example only if the document gives one ' +
    'or it follows directly from the document. Never invent or "complete" formulas. ' +
    'If the excerpts contain none, reply with exactly: NOT_APPLICABLE',
  compare:
    'Write the "Comparisons" section: concepts from the document that students easily confuse, compared side by ' +
    'side in Markdown tables (| Aspect | A | B |, 3-6 rows each), each table followed by a one-line takeaway. ' +
    'Only comparisons the document actually supports. ' +
    'If the content supports no useful comparison, reply with exactly: NOT_APPLICABLE',
  'exam-focus':
    'Write the "Exam Focus & Common Mistakes" section with two parts. "### Prioritise these": 4-7 bullets naming ' +
    'the concepts most worth revising and why (what the document emphasises: definitions, processes, comparisons, ' +
    'formulas, repeated ideas). "### Common mistakes": 3-5 misconceptions or easily confused points the document ' +
    'supports, each with the correct understanding. Present study tips as tips, not as facts from the document. ' +
    'About 200-400 words.',
  'quick-revision':
    'Write the "Quick Revision" section: 10-15 terse bullets for last-minute revision, one fact per bullet, key ' +
    'terms in **bold**, covering the whole document in its order. No explanations or examples (other sections ' +
    'have them).',
};

/** Sections that may answer NOT_APPLICABLE instead of content. */
const OPTIONAL_SECTION_KEYS = new Set(REQUIRED_SECTIONS.filter((s) => s.optional).map((s) => s.key));

export const QUESTIONS_INSTRUCTION =
  'Create exam-style practice questions that a student can answer from the provided document content. ' +
  'Mix about half conceptual questions (define, explain, why) with half application questions (apply, trace, ' +
  'calculate, compare, predict the outcome), each on a different topic with no overlap. ' +
  'Each answer gives the correct answer followed by a one- or two-sentence explanation grounded in the document. ' +
  'Never ask about anything the document does not contain. ' +
  'Respond with ONLY a JSON object of shape {"questions":[{"question":"...","answer":"..."}]} — no fences, no commentary.';

export function parseOrRecoverQuestions(raw, finishReason) {
  if (!raw || typeof raw !== 'string') {
    const err = new Error('Model did not return text');
    err.kind = 'provider';
    throw err;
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
      const list = parsed.questions || parsed.items || (Array.isArray(parsed) ? parsed : []);
      if (Array.isArray(list)) {
        const valid = [];
        for (const q of list) {
          if (q && typeof q.question === 'string' && typeof q.answer === 'string') {
            const question = String(q.question).trim().slice(0, 1000);
            const answer = String(q.answer).trim().slice(0, 2000);
            if (question.length > 8 && answer.length > 2) {
              valid.push({ question, answer });
            }
          }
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
      // JSON.parse failed, likely due to truncation — proceed to object rescue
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
          if (parsed && typeof parsed.question === 'string' && typeof parsed.answer === 'string') {
            const question = String(parsed.question).trim().slice(0, 1000);
            const answer = String(parsed.answer).trim().slice(0, 2000);
            if (question.length > 8 && answer.length > 2) {
              recovered.push({ question, answer });
            }
          }
        } catch {
          // ignore unparseable chunk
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

  const err = new Error('No valid questions in model response');
  err.kind = 'provider';
  throw err;
}

export function deduplicateQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  const seen = new Set();
  const deduped = [];
  for (const q of questions) {
    if (!q || typeof q.question !== 'string' || typeof q.answer !== 'string') continue;
    const norm = q.question.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!seen.has(norm)) {
      seen.add(norm);
      deduped.push({
        question: q.question.trim(),
        answer: q.answer.trim(),
      });
    }
  }
  return deduped;
}

function parseModelJson(raw) {
  const cleaned = String(raw).replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Model did not return JSON');
  return JSON.parse(cleaned.slice(start, end + 1));
}

/** Derive a compact outline (headings + chunk sizes) from markdown chunks. */
function deriveOutline(chunks) {
  return chunks.map((c) => ({
    heading: c.heading ?? null,
    pages: c.pageStart != null ? `${c.pageStart}${c.pageEnd != null && c.pageEnd !== c.pageStart ? `-${c.pageEnd}` : ''}` : null,
    chars: c.charCount,
    preview: c.content.replace(/<!-- page:\d+ -->/g, '').replace(/[#*`>-]/g, '').trim().slice(0, 120),
  }));
}

function selectBoundedChunks(preferred, allChunks, maxChars = 10_000) {
  const chosen = [];
  let currentSize = 0;
  for (const c of preferred) {
    const len = c.charCount || c.content?.length || 0;
    if (currentSize + len <= maxChars || chosen.length === 0) {
      chosen.push(c);
      currentSize += len;
    }
  }
  return chosen.length > 0 ? chosen : [allChunks[0]];
}

/** Evenly spaced chunks across the whole document within a character budget, in document order. */
function spreadChunks(chunks, maxChars) {
  const total = chunks.reduce((n, c) => n + (c.charCount || c.content?.length || 0), 0);
  if (total <= maxChars) return chunks;
  const avg = total / chunks.length || 1;
  const count = Math.max(1, Math.min(chunks.length, Math.floor(maxChars / avg)));
  const step = chunks.length / count;
  const picked = Array.from({ length: count }, (_, i) => chunks[Math.floor(i * step)]);
  return selectBoundedChunks(picked, chunks, maxChars);
}

function selectMustRememberChunks(chunks) {
  const scored = chunks.map((c) => {
    let score = 0;
    const txt = c.content.toLowerCase();
    if (txt.includes('definition') || txt.includes('formula') || txt.includes('theorem')) score += 3;
    if (txt.includes('**')) score += 2; // bold terms
    if (/^\s*[-*]\s+/m.test(c.content)) score += 2; // bullet points
    if (/^\s*\d+\.\s+/m.test(c.content)) score += 2; // numbered list
    return { c, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const picked = scored.slice(0, Math.min(8, chunks.length)).map((x) => x.c).sort((a, b) => (a.idx ?? 0) - (b.idx ?? 0));
  return picked.length > 0 ? picked : chunks.slice(0, 6);
}

/**
 * Builds a source-grounded topic/section content map.
 * Analyzes document structure once, mapping relevant source passages to each section
 * and providing a concise orientation outline so no section re-evaluates the whole document.
 */
export function buildDocumentContentMap(chunks, outline = []) {
  if (!Array.isArray(chunks) || chunks.length === 0) {
    return { headingsSummary: '', sectionChunks: {} };
  }

  // 1. Compact headings summary (~200-400 chars) for high-level orientation
  const headings = chunks
    .map((c) => {
      const p = c.pageStart != null ? `p.${c.pageStart}` : '';
      const h = c.heading?.trim() || '';
      return h ? `${p ? `[${p}] ` : ''}${h}` : null;
    })
    .filter(Boolean);
  const headingsSummary = headings.slice(0, 15).join('; ') || '(continuous study document)';

  // 2. Section chunks
  const sectionChunks = {};

  // 'overview': opening and closing chunks (scope, aims, summary) — the outline supplies the structure
  const introChunks = chunks.slice(0, Math.max(2, Math.ceil(chunks.length * 0.15)));
  const outroChunks = chunks.slice(Math.max(0, chunks.length - Math.max(1, Math.ceil(chunks.length * 0.1))));
  const overviewCandidates = Array.from(new Set([...introChunks, ...outroChunks])).sort((a, b) => (a.idx ?? 0) - (b.idx ?? 0));
  sectionChunks['overview'] = selectBoundedChunks(overviewCandidates, chunks, 10_000);

  // 'core-concepts': the whole document when it fits, otherwise an even spread so no topic is skipped
  sectionChunks['core-concepts'] = spreadChunks(chunks, 12_000);

  // 'definitions': densely informative chunks (definitions, bold terms, lists)
  sectionChunks['definitions'] = selectBoundedChunks(selectMustRememberChunks(chunks), chunks, 12_000);

  // 'formulas': chunks that actually show formulas, code, queries or syntax
  const formulaChunks = chunks.filter(hasFormulaOrCode);
  sectionChunks['formulas'] = selectBoundedChunks(formulaChunks.length ? formulaChunks : chunks, chunks, 10_000);

  // 'compare': chunks containing comparison indicators
  const compareCandidates = selectContextChunks(chunks, 'compare', Math.min(6, chunks.length));
  sectionChunks['compare'] = selectBoundedChunks(compareCandidates, chunks, 10_000);

  // 'exam-focus': emphasised essentials plus pitfalls, limitations and warnings
  const examCandidates = Array.from(
    new Set([...selectMustRememberChunks(chunks).slice(0, 4), ...selectContextChunks(chunks, 'traps', Math.min(4, chunks.length))])
  ).sort((a, b) => (a.idx ?? 0) - (b.idx ?? 0));
  sectionChunks['exam-focus'] = selectBoundedChunks(examCandidates, chunks, 12_000);

  // 'quick-revision' and 'test-yourself': spread across the whole document
  sectionChunks['quick-revision'] = spreadChunks(chunks, 12_000);
  sectionChunks['test-yourself'] = spreadChunks(chunks, 10_000);

  return { headingsSummary, sectionChunks };
}

/** Pick the chunks most relevant for a section: spread coverage across the document. */
export function selectContextChunks(chunks, sectionKey, maxChunks = 4) {
  if (chunks.length <= maxChunks) return chunks;
  const keywordMap = {
    compare: ['compare', 'contrast', 'versus', 'difference', 'differ', 'whereas', 'unlike', 'instead'],
    traps: ['mistake', 'confus', 'misconception', 'exception', 'careful', 'warning', 'not ', 'cannot', 'fail'],
  };
  const kws = keywordMap[sectionKey];
  if (kws) {
    const scored = chunks
      .map((c, i) => ({ c, i, score: kws.reduce((n, k) => n + (c.content.toLowerCase().includes(k) ? 1 : 0), 0) }))
      .sort((a, b) => b.score - a.score);
    const picked = scored.slice(0, maxChunks).sort((a, b) => a.i - b.i).map((x) => x.c);
    if (picked.length) return picked;
  }
  // even spread across the document for full coverage
  const step = chunks.length / maxChunks;
  return Array.from({ length: maxChunks }, (_, i) => chunks[Math.floor(i * step)]);
}

async function generateSectionContent({ cfg, sectionKey, sectionTitle, chunks, sectionChunks, headingsSummary, unit, signal, jobId }) {
  const targetChunks = sectionChunks || chunks;
  const baseBudget = effectiveSectionMaxTokens(cfg);
  const attempts = [
    { maxTokens: baseBudget, contextChunks: targetChunks, itemCap: null },
    { maxTokens: Math.min(baseBudget * 2, 32_768), contextChunks: targetChunks, itemCap: 6 },
    { maxTokens: Math.min(baseBudget * 2, 32_768), contextChunks: halveChunks(targetChunks), itemCap: 4 },
  ];

  let lastErr = null;
  for (let attempt = 0; attempt < attempts.length; attempt++) {
    const { maxTokens, contextChunks, itemCap } = attempts[attempt];
    if (signal?.aborted) throw new Error('Generation cancelled by user');
    if (attempt > 0 && jobId) {
      publishJobEvent(jobId, 'clear_draft', { key: sectionKey });
    }
    try {
      const result = await generateSectionAttempt({
        cfg, sectionKey, sectionTitle, contextChunks, headingsSummary, unit, maxTokens, itemCap, signal, jobId,
      });
      return result;
    } catch (err) {
      lastErr = err;
      // Permanent errors (auth / model / quota / cancelled) fail promptly
      if (['auth', 'rate_limit', 'cancelled'].includes(err?.kind) || /model/i.test(err?.message ?? '')) throw err;
      // Recovery only applies to reasoning exhaustion / transient provider issues
      if (!['provider', 'timeout', 'network'].includes(err?.kind)) throw err;
      logger.warn('study-guide section attempt failed, escalating recovery', {
        sectionKey, attempt: attempt + 1, of: attempts.length, kind: err.kind, maxTokens,
      });
    }
  }
  throw lastErr;
}

/** Halve the context scope for a smaller, tighter section attempt. */
function halveChunks(chunks) {
  if (chunks.length <= 1) return chunks;
  const mid = Math.ceil(chunks.length / 2);
  return [chunks.slice(0, mid), chunks.slice(mid)].sort((a, b) => b.length - a.length)[0];
}

async function generateSectionAttempt({ cfg, sectionKey, sectionTitle, contextChunks, headingsSummary, unit, maxTokens, itemCap, signal, jobId }) {
  const labeled = contextChunks
    .map((c) =>
      c.pageStart != null
        ? `[${unit} ${c.pageStart}${c.pageEnd != null && c.pageEnd > c.pageStart ? `-${c.pageEnd}` : ''}] ${c.content}`
        : c.content
    )
    .join('\n\n---\n\n');

  let prompt = SECTION_PROMPTS[sectionKey];
  if (itemCap && (sectionKey === 'definitions' || sectionKey === 'quick-revision' || sectionKey === 'core-concepts')) {
    prompt += ` Include at most ${itemCap} ${sectionKey === 'core-concepts' ? 'subsections' : 'items'} — choose the highest-value ones.`;
  }

  const orientation =
    headingsSummary ||
    contextChunks.map((c) => c.heading).filter(Boolean).join('; ') ||
    '(continuous study document)';

  const res = await callWithPacing(
    () =>
      chatCompletion({
        ...cfg,
        system: STUDY_GUIDE_SYSTEM,
        messages: [
          {
            role: 'user',
            content:
              `${GUIDE_LAYOUT}\n\n${prompt}\n\n` +
              `Document outline (for orientation only; explain only what the excerpts below contain): ${orientation}\n\n` +
              `Document excerpts (labels show the ${unit} each excerpt comes from):\n<document>\n${labeled}\n</document>`,
          },
        ],
        maxTokens,
        temperature: 0.3,
        meta: { userId: cfg.userId, feature: 'study-guide', operationId: newOperationId() },
        reasoningEffort: 'low',
        signal,
        timeoutMs: 180_000,
        onDelta: (delta) => {
          if (jobId) {
            publishJobEvent(jobId, 'text_delta', { text: delta, key: sectionKey, stage: 'section' });
          }
        },
      }),
    `Writing section: ${sectionTitle}`,
    {
      onWait: ({ waitMs, waits, maxWaits }) => {
        if (jobId) {
          publishJobEvent(jobId, 'job_progress', {
            stage: `Rate limited by AI provider — waiting ${Math.round(waitMs / 1000)}s before retry ${waits}/${maxWaits}...`,
          });
        }
      },
    }
  );

  const text = res?.text ?? '';
  const trimmed = text.trim();
  if (trimmed.toUpperCase().replace(/[.\s]+$/, '') === 'NOT_APPLICABLE' && OPTIONAL_SECTION_KEYS.has(sectionKey)) {
    return { content: null, notApplicable: true, queueWaitMs: res?.queueWaitMs || 0 };
  }
  assertGrounded(trimmed, `study-guide section "${sectionTitle}"`);
  assertGroundedVocabulary(trimmed, contextChunks.map((c) => c.content), {
    minHits: 2,
    context: `study-guide section "${sectionTitle}"`,
  });
  if (trimmed.length < 60) {
    const err = new Error('Section content too short');
    err.kind = 'provider';
    throw err;
  }
  // A generated section must not duplicate its own container heading
  const stripped = stripDuplicateHeading(trimmed, sectionTitle);
  return { content: stripped, notApplicable: false, queueWaitMs: res?.queueWaitMs || 0 };
}

/** Remove a leading H1/H2 that merely repeats the section's container title. */
export function stripDuplicateHeading(markdown, sectionTitle) {
  const title = String(sectionTitle ?? '').trim().toLowerCase();
  const lines = String(markdown ?? '').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i += 1;
  const m = i < lines.length ? lines[i].match(/^(#{1,2})\s+(.+)$/) : null;
  if (m && m[2].trim().toLowerCase() === title) {
    lines.splice(i, 1);
    return lines.join('\n').replace(/^\n+/, '').trim();
  }
  return String(markdown ?? '').trim();
}

export async function generateQuestionsSingleBatch({
  cfg,
  chunks,
  headingsSummary,
  count = 5,
  maxTokens,
  signal,
  jobId,
}) {
  const labeled = chunks.map((c) => c.content).join('\n\n---\n\n');
  const orientation =
    headingsSummary ||
    chunks.map((c) => c.heading).filter(Boolean).join('; ') ||
    '(continuous study document)';

  const res = await callWithPacing(
    () =>
      chatCompletion({
        ...cfg,
        system:
          'You are an expert study-guide author. Use ONLY the provided document content — never invent facts. ' +
          'Always reply with a single valid JSON object.',
        messages: [
          {
            role: 'user',
            content: `${QUESTIONS_INSTRUCTION}\nDocument outline (for orientation): ${orientation}\nCreate exactly ${count} retrieval-practice questions.\n\n<document>\n${labeled}\n</document>`,
          },
        ],
        maxTokens,
        temperature: 0.4,
        json: true,
        meta: { userId: cfg.userId, feature: 'study-guide', operationId: newOperationId() },
        reasoningEffort: 'low',
        signal,
        timeoutMs: 180_000,
      }),
    'Creating practice questions',
    {
      onWait: ({ waitMs, waits, maxWaits }) => {
        if (jobId) {
          publishJobEvent(jobId, 'job_progress', {
            stage: `Rate limited by AI provider — waiting ${Math.round(waitMs / 1000)}s before retry ${waits}/${maxWaits}...`,
          });
        }
      },
    }
  );

  const questions = parseOrRecoverQuestions(res?.text ?? '', res?.finishReason);
  return { questions, queueWaitMs: res?.queueWaitMs || 0 };
}

/**
 * Adaptive question generation with multi-tier recovery:
 * Attempt 1: Standard calculated token budget for target count.
 * Attempt 2: Higher token budget & split batching (2 smaller batches) to prevent output token starvation.
 * Attempt 3: Half-chunk context with minimal question count (3 questions).
 */
export async function generateTestYourself({
  cfg,
  chunks,
  headingsSummary,
  signal,
  count = 5,
  jobId,
}) {
  const targetChunks = selectContextChunks(chunks, 'questions', Math.min(6, chunks.length));
  const baseBudget = Math.max(
    effectiveSectionMaxTokens(cfg),
    calculateItemTokenBudget({ feature: 'study-guide', itemCount: count, cfg })
  );

  const attempts = [
    { type: 'single', maxTokens: baseBudget, chunks: targetChunks, count },
    {
      type: count >= 4 ? 'split' : 'single',
      maxTokens: Math.min(baseBudget * 2, 32_768),
      chunks: targetChunks,
      count: count >= 4 ? count : Math.max(3, count),
    },
    {
      type: 'single',
      maxTokens: Math.min(baseBudget * 2, 32_768),
      chunks: halveChunks(targetChunks),
      count: 3,
    },
  ];

  let lastErr = null;
  let totalQueueWaitMs = 0;
  let rescuedQuestions = [];

  for (let attempt = 0; attempt < attempts.length; attempt++) {
    const config = attempts[attempt];
    if (signal?.aborted) throw new Error('Generation cancelled by user');

    try {
      if (config.type === 'split') {
        const batch1Count = Math.ceil(config.count / 2);
        const batch2Count = Math.floor(config.count / 2);
        const half1 = config.chunks.slice(0, Math.ceil(config.chunks.length / 2));
        const half2 = config.chunks.slice(Math.ceil(config.chunks.length / 2));

        const res1 = await generateQuestionsSingleBatch({
          cfg,
          chunks: half1.length ? half1 : config.chunks,
          headingsSummary,
          count: batch1Count,
          maxTokens: config.maxTokens,
          signal,
          jobId,
        });
        totalQueueWaitMs += res1.queueWaitMs || 0;

        const res2 = await generateQuestionsSingleBatch({
          cfg,
          chunks: half2.length ? half2 : config.chunks,
          headingsSummary,
          count: batch2Count,
          maxTokens: config.maxTokens,
          signal,
          jobId,
        });
        totalQueueWaitMs += res2.queueWaitMs || 0;

        const combined = deduplicateQuestions([...res1.questions, ...res2.questions]);
        if (combined.length === 0) {
          const err = new Error('No valid questions produced in split batches');
          err.kind = 'provider';
          throw err;
        }

        assertGroundedVocabulary(
          combined.map((q) => `${q.question} ${q.answer}`).join('\n'),
          config.chunks.map((c) => c.content),
          { minHits: 2, context: 'study-guide questions' }
        );

        return { questions: combined.slice(0, count), queueWaitMs: totalQueueWaitMs };
      }

      // Single attempt
      const res = await generateQuestionsSingleBatch({
        cfg,
        chunks: config.chunks,
        headingsSummary,
        count: config.count,
        maxTokens: config.maxTokens,
        signal,
        jobId,
      });
      totalQueueWaitMs += res.queueWaitMs || 0;

      const questions = deduplicateQuestions(res.questions);
      if (questions.length > 0) {
        rescuedQuestions = questions;
      }
      if (questions.length === 0) {
        const err = new Error('No valid questions in model response');
        err.kind = 'provider';
        throw err;
      }

      if (questions.length >= config.count || (questions.length >= 3 && !res.questions.isTruncated)) {
        assertGroundedVocabulary(
          questions.map((q) => `${q.question} ${q.answer}`).join('\n'),
          config.chunks.map((c) => c.content),
          { minHits: 2, context: 'study-guide questions' }
        );
        return { questions: questions.slice(0, count), queueWaitMs: totalQueueWaitMs };
      }

      if (attempt < attempts.length - 1) {
        logger.warn('study-guide test-yourself received partial questions, attempting escalation', {
          attempt: attempt + 1,
          received: questions.length,
          wanted: config.count,
        });
        continue;
      }

      assertGroundedVocabulary(
        questions.map((q) => `${q.question} ${q.answer}`).join('\n'),
        config.chunks.map((c) => c.content),
        { minHits: 2, context: 'study-guide questions' }
      );
      return { questions: questions.slice(0, count), queueWaitMs: totalQueueWaitMs };
    } catch (err) {
      lastErr = err;
      if (['auth', 'rate_limit', 'cancelled'].includes(err?.kind) || /model/i.test(err?.message ?? '')) {
        throw err;
      }
      if (!['provider', 'timeout', 'network'].includes(err?.kind)) {
        throw err;
      }
      logger.warn('study-guide test-yourself attempt failed, escalating recovery', {
        attempt: attempt + 1,
        of: attempts.length,
        kind: err.kind,
        message: err.message,
        type: config.type,
      });
    }
  }

  // If all attempts failed with errors, but we previously rescued valid questions:
  if (rescuedQuestions.length >= 2) {
    try {
      assertGroundedVocabulary(
        rescuedQuestions.map((q) => `${q.question} ${q.answer}`).join('\n'),
        targetChunks.map((c) => c.content),
        { minHits: 2, context: 'study-guide questions' }
      );
      return { questions: rescuedQuestions.slice(0, count), queueWaitMs: totalQueueWaitMs };
    } catch {}
  }

  throw lastErr;
}

export const generateQuestions = generateTestYourself;

function sectionPlan(chunks) {
  return [
    ...REQUIRED_SECTIONS.filter((s) => !s.when || s.when(chunks)).map(({ when, ...s }) => ({ ...s, required: !s.optional })),
    { key: 'test-yourself', title: 'Practice Questions', required: true },
  ];
}

/**
 * Run the full (or resumed) guide generation for an existing guide row.
 * Throws sanitized errors; persists each validated section immediately.
 */
export async function runStudyGuideGeneration({ guide, cfg, onProgress, signal, jobId }) {
  const guideStart = Date.now();
  const prepStart = Date.now();
  const documentId = guide.documentId;
  const userId = guide.userId;

  const source = await prisma.documentMarkdown.findUnique({ where: { documentId } });
  if (!source || source.status !== 'READY') {
    throw new Error('Document Markdown is not prepared — prepare the document first');
  }
  if (source.contentHash !== guide.sourceHash || source.converterVersion !== guide.converterVersion) {
    // Source changed under us: invalidate the guide rather than mixing versions
    await prisma.studyGuide.update({
      where: { id: guide.id },
      data: { status: 'FAILED', errorMessage: 'Source document changed — regenerate the guide' },
    });
    throw new Error('Source document changed since the guide was created — the guide was invalidated');
  }

  const chunks = await prisma.documentChunk.findMany({
    where: { documentId, source: 'markdown' },
    orderBy: { idx: 'asc' },
    select: { idx: true, heading: true, content: true, pageStart: true, pageEnd: true, charCount: true },
  });
  if (chunks.length === 0) throw new Error('Document has no markdown chunks to build a study guide from');

  // Excerpt labels say "slide" for presentations so references read naturally
  let docMeta = null;
  try {
    docMeta = await prisma.document.findUnique({ where: { id: documentId }, select: { fileExt: true } });
  } catch {
    docMeta = null; // label falls back to "page"
  }
  const unit = docMeta?.fileExt === 'pptx' || docMeta?.fileExt === 'ppt' ? 'slide' : 'page';
  const cfgWithUser = { ...cfg, userId };

  // Persist outline once (deterministic, no AI)
  const outline = deriveOutline(chunks);
  await prisma.studyGuide.update({
    where: { id: guide.id },
    data: { status: 'GENERATING', outline, errorMessage: null },
  });

  const contentMap = buildDocumentContentMap(chunks, outline);
  const timing = {
    jobId: jobId ?? null,
    prepMs: Date.now() - prepStart,
    sections: [],
    queueWaitMs: 0,
    providerRequestsCount: 0,
    totalDurationMs: 0,
    totalJobDurationMs: 0,
  };

  const plan = sectionPlan(chunks);
  const totalSteps = plan.length;
  let doneSteps = 0;
  try {

  for (const section of plan) {
    if (signal?.aborted) throw new Error('Generation cancelled by user');

    // Fence: abort if the job is no longer RUNNING (cancelled/reconciled)
    const job = await prisma.generationJob.findFirst({
      where: { documentId, type: 'STUDY_GUIDE', status: 'RUNNING' },
      select: { id: true },
    });
    if (!job) throw new Error('Generation cancelled by user');

    const existing = await prisma.studyGuideSection.findUnique({
      where: { guideId_key: { guideId: guide.id, key: section.key } },
    });
    if (existing?.status === 'COMPLETED') {
      doneSteps += 1;
      timing.sections.push({ key: section.key, title: section.title, durationMs: 0, reused: true });
      onProgress?.({
        stage: `Section complete: ${section.title}`,
        completedSections: doneSteps,
        totalSections: totalSteps,
        currentSection: null,
        percent: Math.round((doneSteps / totalSteps) * 100),
      });
      continue;
    }

    const sectionStart = Date.now();
    const sectionChunks = contentMap.sectionChunks[section.key] || selectContextChunks(chunks, section.key, 4);

    onProgress?.({
      stage: `Writing section: ${section.title}`,
      completedSections: doneSteps,
      totalSections: totalSteps,
      currentSection: section.title,
      percent: Math.round((doneSteps / totalSteps) * 100),
    });
    if (jobId) {
      publishJobEvent(jobId, 'section_started', { key: section.key, title: section.title, idx: doneSteps });
    }
    await prisma.studyGuideSection.upsert({
      where: { guideId_key: { guideId: guide.id, key: section.key } },
      create: { guideId: guide.id, key: section.key, title: section.title, idx: doneSteps, required: section.required, status: 'GENERATING' },
      update: { status: 'GENERATING', errorMessage: null },
    });

    try {
      if (section.key === 'test-yourself') {
        const questionsRes = await generateTestYourself({
          cfg: cfgWithUser,
          chunks: sectionChunks,
          headingsSummary: contentMap.headingsSummary,
          signal,
          count: 8,
          jobId,
        });
        const questions = Array.isArray(questionsRes) ? questionsRes : questionsRes.questions;
        timing.queueWaitMs += (questionsRes?.queueWaitMs || 0);
        timing.providerRequestsCount += 1;
        timing.sections.push({
          key: section.key,
          title: section.title,
          durationMs: Date.now() - sectionStart,
          reused: false,
        });

        await prisma.$transaction([
          prisma.studyGuideQuestion.deleteMany({ where: { guideId: guide.id } }),
          prisma.studyGuideQuestion.createMany({
            data: questions.map((q, i) => ({ guideId: guide.id, idx: i, question: q.question, answer: q.answer })),
          }),
        ]);
        await prisma.studyGuideSection.update({
          where: { guideId_key: { guideId: guide.id, key: section.key } },
          data: { status: 'COMPLETED', errorMessage: null },
        });
        if (jobId) {
          publishJobEvent(jobId, 'section_completed', { key: section.key, title: section.title, content: null, idx: doneSteps });
        }
      } else {
        const res = await generateSectionContent({
          cfg: cfgWithUser,
          sectionKey: section.key,
          sectionTitle: section.title,
          chunks: sectionChunks,
          sectionChunks,
          headingsSummary: contentMap.headingsSummary,
          unit,
          signal,
          jobId,
        });
        const { content, notApplicable } = res;
        timing.queueWaitMs += (res?.queueWaitMs || 0);
        timing.providerRequestsCount += 1;
        timing.sections.push({
          key: section.key,
          title: section.title,
          durationMs: Date.now() - sectionStart,
          reused: false,
        });

        await prisma.studyGuideSection.update({
          where: { guideId_key: { guideId: guide.id, key: section.key } },
          data: notApplicable
            ? { status: 'COMPLETED', content: null, errorMessage: null }
            : { status: 'COMPLETED', content, errorMessage: null },
        });
        if (jobId) {
          publishJobEvent(jobId, 'section_completed', {
            key: section.key,
            title: section.title,
            content: notApplicable ? null : content,
            idx: doneSteps,
          });
        }
      }
      doneSteps += 1;
      onProgress?.({
        stage: `Section complete: ${section.title}`,
        completedSections: doneSteps,
        totalSections: totalSteps,
        currentSection: null,
        percent: Math.round((doneSteps / totalSteps) * 100),
      });
    } catch (err) {
      await prisma.studyGuideSection.update({
        where: { guideId_key: { guideId: guide.id, key: section.key } },
        data: { status: 'FAILED', errorMessage: String(err.message).slice(0, 300) },
      });
      // Optional sections are omitted cleanly instead of failing the whole
      // guide: a failed Compare/Traps section stays listed with its error,
      // and generation continues with the remaining required sections.
      if (!section.required) {
        doneSteps += 1;
        onProgress?.({
          stage: `Section skipped: ${section.title}`,
          completedSections: doneSteps,
          totalSections: totalSteps,
          currentSection: null,
          percent: Math.round((doneSteps / totalSteps) * 100),
        });
        continue;
      }
      throw err; // required section failure: job worker marks FAILED; resume retries this section only
    }
  }

  } catch (err) {
    // Terminal guide state keeps completed sections intact; the job worker
    // reports the sanitized error. Cancelled is distinct from failed.
    await prisma.studyGuide
      .update({
        where: { id: guide.id },
        data: {
          status: signal?.aborted || /cancelled/i.test(String(err.message)) ? 'CANCELLED' : 'FAILED',
          errorMessage: String(err.message).slice(0, 300),
        },
      })
      .catch(() => {});
    throw err;
  }
  timing.totalDurationMs = Date.now() - guideStart;
  timing.totalJobDurationMs = timing.totalDurationMs;
  await prisma.studyGuide.update({ where: { id: guide.id }, data: { status: 'COMPLETED', errorMessage: null } });
  onProgress?.({ stage: 'Complete', percent: 100, completedSections: totalSteps, totalSections: totalSteps });
  const completedGuide = await prisma.studyGuide.findUnique({
    where: { id: guide.id },
    include: { sections: { orderBy: { idx: 'asc' } }, questions: { orderBy: { idx: 'asc' } } },
  });
  return { ...completedGuide, timing };
}
//
