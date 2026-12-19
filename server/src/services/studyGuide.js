import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { chatCompletion, scrubProviderSecrets } from './ai/provider.js';
import { callWithPacing } from './ai/mapreduce.js';
import { assertGrounded, assertGroundedVocabulary } from './documentSource.js';
import { newOperationId } from './usage.js';
import {
  effectiveSectionMaxTokens,
  effectiveBundleMaxTokens,
  effectiveOutputTokenCeiling,
  calculateItemTokenBudget,
  resolveReasoningEffort,
} from './ai/config.js';
import { publishJobEvent } from './jobStream.js';
import { createJsonItemStreamParser } from './ai/streamJsonItems.js';
import { badRequest } from '../errors.js';

const PracticeQuestionSchema = z.object({
  question: z.string().trim().min(9, 'question too short').max(1000),
  answer: z.string().trim().min(3, 'answer too short').max(2000),
});

function normalizePracticeQuestionKey(q) {
  return String(q?.question ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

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
export const PROMPT_VERSION = 'sg-v3';

export const BUNDLE_CONTEXT_CHAR_LIMIT = 12_000;

// Compatible concise/structured sections that can safely share one model call
// when their combined excerpt context fits within BUNDLE_CONTEXT_CHAR_LIMIT.
// `core-concepts` (main teaching body) and `test-yourself` (JSON questions)
// stay standalone to preserve depth, streaming UX, and split-batch recovery.
export const BUNDLE_GROUPS = [
  ['overview', 'quick-revision'],
  ['definitions', 'formulas', 'compare', 'exam-focus'],
];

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
  'Guide sections: Topic Overview (scope/objectives), Core Concepts (explanations, steps, examples), ' +
  'Key Definitions, Formulas & Syntax (if present), Comparisons, Exam Focus & Common Mistakes, ' +
  'Quick Revision, Practice Questions. Write only what is requested below.';

/** Shared author instructions for every written section (compressed for lower per-call overhead). */
export const STUDY_GUIDE_SYSTEM =
  'You are a university lecturer turning a student\'s course material into clear, exam-ready study notes.\n' +
  'Rules:\n' +
  '- Use only the provided excerpts as truth. Keep their meaning and terms. Never invent facts, definitions, formulas, code, figures, dates, citations or extra topics; omit unsupported points.\n' +
  '- Prefer the document\'s own examples. Any added example must be brief, consistent, and labeled "**Illustrative example (not from the document):**".\n' +
  '- Adapt to the subject. Never force code or formulas into subjects that do not use them.\n' +
  '- Style: beginner-friendly, precise, no filler or repetition. Clean Markdown: ### subheadings, short paragraphs, "-" bullets, numbered steps for processes, tables for comparisons, **bold** key terms. Do not repeat the section title as a heading.';

const TECHNICAL_SUBJECT_ADDENDUM =
  '\n- Technical material: show only code/SQL from the document in language-tagged fenced blocks; define every formula symbol and show worked steps.';

export function systemPromptFor({ hasTechnical = false } = {}) {
  return hasTechnical ? `${STUDY_GUIDE_SYSTEM}${TECHNICAL_SUBJECT_ADDENDUM}` : STUDY_GUIDE_SYSTEM;
}

export const SECTION_PROMPTS = {
  overview:
    'Write "Topic Overview" (120-250 words): one short paragraph naming the subject and scope; "**By the end you should be able to:**" with 3-6 objective bullets; "**How the topics connect:**" with 2-5 bullets using the outline. No detailed explanations or definitions.',
  'core-concepts':
    'Write "Core Concepts" (450-1100 words), the main teaching body. Give each major topic its own ### subheading in document order; explain what it is, how/why it works, and how it connects. Use numbered steps for processes/algorithms and include the document\'s examples (code, SQL, worked steps, described diagrams). Cover every major topic; keep definitions brief (Key Definitions covers them).',
  definitions:
    'Write "Key Definitions": the 6-12 most important terms defined or explained in the excerpts, as | Term | Definition | (1-2 precise sentences each, document order and meaning). Only terms from the document. If none, reply: NOT_APPLICABLE',
  formulas:
    'Write "Formulas & Syntax": every formula, equation, rule, query, command or syntax pattern in the excerpts. Show it (fenced block for code/SQL/commands; plain text for maths), define each part/symbol, say when to use it, and add a worked example only if grounded. Never invent formulas. If none, reply: NOT_APPLICABLE',
  compare:
    'Write "Comparisons": easily confused concepts from the excerpts as Markdown tables (| Aspect | A | B |, 3-6 rows each) with a one-line takeaway per table. Only supported comparisons. If none, reply: NOT_APPLICABLE',
  'exam-focus':
    'Write "Exam Focus & Common Mistakes" (200-400 words): "### Prioritise these" (4-7 bullets explaining what to revise and why) and "### Common mistakes" (3-5 misconceptions or confusions with the correct view). Frame study tips as tips, not document facts.',
  'quick-revision':
    'Write "Quick Revision": 10-15 terse bullets covering the whole document in order, one fact per bullet, key terms **bold**. No explanations or examples.',
};

/** Sections that may answer NOT_APPLICABLE instead of content. */
const OPTIONAL_SECTION_KEYS = new Set(REQUIRED_SECTIONS.filter((s) => s.optional).map((s) => s.key));

export const QUESTIONS_INSTRUCTION =
  'Create grounded exam-style practice questions: half conceptual (define/explain/why), half application (apply/trace/calculate/compare/predict), distinct topics, no invented facts. ' +
  'Each answer gives the answer plus a 1-2 sentence explanation from the excerpts. ' +
  'Return ONLY raw JSON {"questions":[{"question":"...","answer":"..."}]} (no fences or prose).';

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

const SECTION_TITLE_BY_KEY = new Map(REQUIRED_SECTIONS.map((s) => [s.key, s.title]));

const COMPARE_RE =
  /\b(compare|comparison|contrast|versus|vs\.?|difference|differences|differ|differs|whereas|unlike|instead of|similarity|similarities|trade-?off)s?\b/i;
const TRAPS_RE =
  /\b(mistake|mistakes|confus(?:e|ed|ing|ion)|misconception|misconceptions|exception|exceptions|careful|warning|pitfall|pitfalls|limitation|limitations|caveat|common error|do not|cannot|fails?|avoid)\b/i;
const MUST_REMEMBER_RE =
  /\b(definition|definitions|defined as|formula|formulas|theorem|theorems|equation|equations|principle|principles|key term|important|rule)s?\b/i;

function countRegexHits(text, re) {
  const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  const matches = String(text ?? '').match(global);
  return matches ? matches.length : 0;
}

function chunkDedupKey(c) {
  return c?.idx != null ? `idx:${c.idx}` : `txt:${String(c?.content ?? '').slice(0, 120)}`;
}

function chunkCharLen(c) {
  return c?.charCount || c?.content?.length || 0;
}

/**
 * Order indices in balanced coverage order (first, last, middle, then
 * interleaved) so greedy character-budget packing never drops the final
 * chapters of uneven or long documents.
 */
function balancedIndexOrder(n) {
  if (n <= 2) return Array.from({ length: n }, (_, i) => i);
  const order = [0, n - 1];
  const seen = new Set(order);
  const queue = [[0, n - 1]];
  while (queue.length > 0 && order.length < n) {
    const [lo, hi] = queue.shift();
    if (hi - lo <= 1) continue;
    const mid = Math.floor((lo + hi) / 2);
    if (!seen.has(mid)) {
      seen.add(mid);
      order.push(mid);
    }
    queue.push([lo, mid], [mid, hi]);
  }
  return order;
}

function selectBoundedChunks(preferred, allChunks, maxChars = 10_000) {
  const unique = [];
  const seen = new Set();
  for (const c of preferred ?? []) {
    if (!c) continue;
    const key = chunkDedupKey(c);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(c);
  }
  if (unique.length === 0) return allChunks?.length ? [allChunks[0]] : [];

  const total = unique.reduce((sum, c) => sum + chunkCharLen(c), 0);
  if (total <= maxChars) return unique;

  // Pack in balanced order (start, end, mid, interleaved) so huge early
  // chapters never starve later chapters, skipping chunks that exceed budget.
  const chosen = [];
  let currentSize = 0;
  for (const i of balancedIndexOrder(unique.length)) {
    const c = unique[i];
    const len = chunkCharLen(c);
    if (currentSize + len <= maxChars || chosen.length === 0) {
      chosen.push(c);
      currentSize += len;
    }
  }
  // Return in original document order
  return chosen.sort((a, b) => (a.idx ?? 0) - (b.idx ?? 0));
}

/**
 * Evenly spaced chunks across the entire document (anchoring both first and
 * last chunk) within a character budget, in document order.
 */
function spreadChunks(chunks, maxChars) {
  if (!Array.isArray(chunks) || chunks.length === 0) return [];
  const total = chunks.reduce((n, c) => n + chunkCharLen(c), 0);
  if (total <= maxChars) return chunks;

  // Compute balanced candidate indices across [0, n-1], anchored at both ends.
  const avg = total / chunks.length || 1;
  const estCount = Math.max(2, Math.min(chunks.length, Math.floor(maxChars / avg)));
  const picked = [];
  const seenIdx = new Set();
  if (estCount >= chunks.length) {
    return selectBoundedChunks(chunks, chunks, maxChars);
  }
  for (let i = 0; i < estCount; i++) {
    const pos = Math.round((i * (chunks.length - 1)) / (estCount - 1));
    if (!seenIdx.has(pos)) {
      seenIdx.add(pos);
      picked.push(chunks[pos]);
    }
  }
  return selectBoundedChunks(picked, chunks, maxChars);
}

/**
 * Stratified scoring selector: partitions the document into positional zones
 * across [0, chunks.length - 1], picks the highest-scoring chunk in each zone
 * (with balanced tie-breaking toward the zone midpoint when scores tie at 0),
 * and packs within `maxChars` without dropping later chapters.
 */
function selectStratifiedScoredChunks(chunks, scoreFn, targetCount, maxChars = Infinity) {
  if (!Array.isArray(chunks) || chunks.length === 0) return [];
  const total = chunks.reduce((n, c) => n + chunkCharLen(c), 0);
  if (chunks.length <= targetCount && total <= maxChars) return [...chunks];

  const zoneCount = Math.min(Math.max(1, targetCount), chunks.length);
  const scored = chunks.map((c, pos) => ({ c, pos, score: scoreFn(c, pos) }));
  const zoneWinners = [];

  for (let z = 0; z < zoneCount; z++) {
    const start = Math.floor((z * chunks.length) / zoneCount);
    const end = Math.max(start + 1, Math.floor(((z + 1) * chunks.length) / zoneCount));
    const slice = scored.slice(start, end);
    // Anchor first zone at start and last zone at end on pure score ties,
    // interior zones prefer midpoint on ties so coverage spreads cleanly.
    const anchor = z === 0 ? start : z === zoneCount - 1 ? end - 1 : Math.floor((start + end - 1) / 2);
    slice.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return Math.abs(a.pos - anchor) - Math.abs(b.pos - anchor);
    });
    zoneWinners.push(slice[0].c);
  }

  // If fewer zone winners fit or we have unused budget, let selectBoundedChunks
  // pack them in balanced start/end/mid order and sort back to doc order.
  return selectBoundedChunks(zoneWinners, chunks, maxChars);
}

function mustRememberScore(c) {
  const txt = String(c?.content ?? '');
  let score = 0;
  score += Math.min(4, countRegexHits(txt, MUST_REMEMBER_RE) * 2);
  if (hasFormulaOrCode(c)) score += 3;
  if (txt.includes('**')) score += 2;
  if (/^\s*[-*]\s+/m.test(txt)) score += 1;
  if (/^\s*\d+\.\s+/m.test(txt)) score += 1;
  return score;
}

function selectMustRememberChunks(chunks, maxChars = 12_000) {
  if (!Array.isArray(chunks) || chunks.length === 0) return [];
  const targetCount = Math.min(8, chunks.length);
  return selectStratifiedScoredChunks(chunks, mustRememberScore, targetCount, maxChars);
}

/** Build a compact adaptive headings summary spanning the whole document. */
function buildHeadingsSummary(chunks, maxLen = 900) {
  const headings = chunks
    .map((c) => {
      const p = c.pageStart != null ? `p.${c.pageStart}` : '';
      const h = c.heading?.trim() || '';
      return h ? `${p ? `[${p}] ` : ''}${h}` : null;
    })
    .filter(Boolean);
  if (headings.length === 0) return '(continuous study document)';

  const full = headings.join('; ');
  if (full.length <= maxLen && headings.length <= 15) return full;

  // Compact each heading label so more chapters across the whole document fit
  const trimHeading = (h, maxChars) => (h.length > maxChars ? `${h.slice(0, maxChars - 1).trim()}…` : h);
  const compactLimit = headings.length > 18 ? 38 : 48;
  const compacted = headings.map((h) => trimHeading(h, compactLimit));

  // Sample evenly from first to last heading, expanding count up to the maxLen budget
  let best = compacted.slice(0, 1);
  for (let sampleCount = Math.min(headings.length, 20); sampleCount >= 2; sampleCount--) {
    const indices = new Set();
    const picked = [];
    for (let i = 0; i < sampleCount; i++) {
      const idx = Math.round((i * (compacted.length - 1)) / (sampleCount - 1));
      if (!indices.has(idx)) {
        indices.add(idx);
        picked.push(compacted[idx]);
      }
    }
    const joined = picked.join('; ');
    if (joined.length <= maxLen) {
      best = picked;
      break;
    }
  }
  return best.join('; ');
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

  // 1. Compact adaptive headings summary covering first through last chapters
  const headingsSummary = buildHeadingsSummary(chunks, 900);

  // 2. Section chunks (all strictly bounded and balanced across document chapters)
  const sectionChunks = {};

  // 'overview': opening and closing chunks (scope, aims, summary) — the outline supplies the structure
  const introChunks = chunks.slice(0, Math.max(2, Math.ceil(chunks.length * 0.15)));
  const outroChunks = chunks.slice(Math.max(0, chunks.length - Math.max(1, Math.ceil(chunks.length * 0.1))));
  const overviewCandidates = Array.from(new Set([...introChunks, ...outroChunks])).sort((a, b) => (a.idx ?? 0) - (b.idx ?? 0));
  sectionChunks['overview'] = selectBoundedChunks(overviewCandidates, chunks, 10_000);

  // 'core-concepts': the whole document when it fits, otherwise an even endpoint-anchored spread
  sectionChunks['core-concepts'] = spreadChunks(chunks, 12_000);

  // 'definitions': stratified high-signal chunks across ALL chapters (definitions, bold terms, formulas, lists)
  sectionChunks['definitions'] = selectMustRememberChunks(chunks, 12_000);

  // 'formulas': chunks that actually show formulas, code, queries or syntax (balanced if >10k)
  const formulaChunks = chunks.filter(hasFormulaOrCode);
  sectionChunks['formulas'] = formulaChunks.length
    ? spreadChunks(formulaChunks, 10_000)
    : spreadChunks(chunks, 10_000);

  // 'compare': word-boundary matched + stratified across document zones
  sectionChunks['compare'] = selectContextChunks(chunks, 'compare', Math.min(6, chunks.length), 10_000);

  // 'exam-focus': stratified blend of must-remember essentials + traps/pitfalls across whole doc
  sectionChunks['exam-focus'] = selectStratifiedScoredChunks(
    chunks,
    (c) => mustRememberScore(c) + countRegexHits(c.content, TRAPS_RE) * 2,
    Math.min(8, chunks.length),
    12_000
  );

  // 'quick-revision' and 'test-yourself': endpoint-anchored spread across the whole document
  sectionChunks['quick-revision'] = spreadChunks(chunks, 12_000);
  sectionChunks['test-yourself'] = spreadChunks(chunks, 10_000);

  return { headingsSummary, sectionChunks };
}

/** Pick the chunks most relevant for a section with balanced whole-document coverage. */
export function selectContextChunks(chunks, sectionKey, maxChunks = 4, maxChars = Infinity) {
  if (!Array.isArray(chunks) || chunks.length === 0) return [];
  const total = chunks.reduce((n, c) => n + chunkCharLen(c), 0);
  if (chunks.length <= maxChunks && total <= maxChars) return chunks;

  const pattern = sectionKey === 'compare' ? COMPARE_RE : sectionKey === 'traps' ? TRAPS_RE : null;
  if (pattern) {
    return selectStratifiedScoredChunks(
      chunks,
      (c) => countRegexHits(c?.content ?? '', pattern),
      maxChunks,
      maxChars
    );
  }
  // Endpoint-anchored even spread across the document for full coverage
  const count = Math.min(Math.max(1, maxChunks), chunks.length);
  if (count === 1) return [chunks[0]];
  const picked = [];
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    const pos = Math.round((i * (chunks.length - 1)) / (count - 1));
    if (!seen.has(pos)) {
      seen.add(pos);
      picked.push(chunks[pos]);
    }
  }
  return selectBoundedChunks(picked, chunks, maxChars);
}

const PERMANENT_ERROR_KINDS = new Set(['auth', 'quota_exhausted', 'rate_limit', 'cancelled', 'invalid_request']);
const PERMANENT_HTTP_STATUSES = new Set([400, 401, 403, 404, 422]);

function isExhaustedReasoningError(err) {
  return /output-token budget on reasoning|spent its whole output-token budget/i.test(String(err?.message ?? ''));
}

function isPermanentStudyGuideError(err) {
  if (!err) return true;
  if (PERMANENT_ERROR_KINDS.has(err.kind)) return true;
  if (PERMANENT_HTTP_STATUSES.has(err.status)) return true;
  const msg = String(err.message ?? '');
  if (/model.*not found|unsupported|invalid.*param|quota[_ ]exceeded|insufficient[_ ]quota/i.test(msg)) return true;
  // Deterministic non-transient provider errors (except reasoning exhaustion,
  // which is recoverable via higher headroom or tighter scope).
  if (err.kind === 'provider' && err.transient === false && !isExhaustedReasoningError(err)) return true;
  return !['provider', 'timeout', 'network'].includes(err.kind);
}

/**
 * Build a bounded 3-step recovery ladder whose token limits NEVER exceed
 * `effectiveOutputTokenCeiling(cfg)`. When the base budget is already at the
 * ceiling, escalation tightens scope instead of resending the identical call.
 */
function buildSectionAttempts(cfg, sectionKey, targetChunks) {
  const ceiling = effectiveOutputTokenCeiling(cfg);
  const baseBudget = Math.min(effectiveSectionMaxTokens(cfg, { sectionKey }), ceiling);
  const escalatedBudget = Math.min(baseBudget * 2, ceiling);
  const halved = halveChunks(targetChunks);
  return [
    { maxTokens: baseBudget, contextChunks: targetChunks, itemCap: null },
    { maxTokens: escalatedBudget, contextChunks: targetChunks, itemCap: 6 },
    { maxTokens: escalatedBudget, contextChunks: halved, itemCap: 4 },
  ];
}

/**
 * Format chunks for LLM prompts:
 * - Drops duplicate chunk content (after stripping page/image comments & normalizing whitespace).
 * - Strips redundant `<!-- page:N -->` comments (since `[page N-M]` / `[slide N]` labels are prepended).
 * - Strips verbose non-semantic image dimension comments while leaving source DB chunks untouched.
 */
export function formatExcerptsForPrompt(chunks = [], unit = 'page') {
  const seen = new Set();
  const formatted = [];
  for (const c of chunks) {
    let cleaned = String(c?.content ?? '')
      .replace(/<!--\s*page:\d+\s*-->\s*/gi, '')
      .replace(/<!--\s*image:[^>]*-->\s*/gi, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!cleaned) continue;
    const norm = cleaned.replace(/\s+/g, ' ').toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    const label =
      c.pageStart != null
        ? `[${unit} ${c.pageStart}${c.pageEnd != null && c.pageEnd > c.pageStart ? `-${c.pageEnd}` : ''}] `
        : '';
    formatted.push(`${label}${cleaned}`);
  }
  return formatted.join('\n\n---\n\n');
}

function normalizeDelimiterLabel(str) {
  return String(str ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function findBundledDelimiters(text, expectedKeys, { allowHeadingFallback = false } = {}) {
  const expected = new Set(expectedKeys.map((k) => String(k).toLowerCase()));
  const titleToKey = new Map();
  for (const key of expected) {
    titleToKey.set(normalizeDelimiterLabel(key), key);
    const title = SECTION_TITLE_BY_KEY.get(key);
    if (title) titleToKey.set(normalizeDelimiterLabel(title), key);
  }

  const commentRe = /^[ \t]*`?<!--[ \t]*SECTION[ \t]*:[ \t]*([a-z0-9-]+)[ \t]*-->`?[ \t.:-]*$/i;
  const headingRe = /^[ \t]*#{1,2}[ \t]+(.+?)[ \t.:-]*$/;
  const fenceRe = /^[ \t]*(```|~~~)/;

  const commentMatches = [];
  const headingMatches = [];
  let inFence = false;
  let offset = 0;
  const lines = text.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineLen = line.length;
    const rawLine = line.replace(/\r$/, '');
    const start = offset;
    const end = offset + lineLen;
    offset += lineLen + 1;

    if (fenceRe.test(rawLine)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const cm = rawLine.match(commentRe);
    if (cm) {
      const key = cm[1].toLowerCase();
      // Only recognized expected keys act as delimiters; unknown markers are
      // ignored so they can never truncate a preceding valid section.
      if (expected.has(key)) {
        commentMatches.push({ key, start, contentStart: end });
      }
      continue;
    }

    if (allowHeadingFallback) {
      const hm = rawLine.match(headingRe);
      if (hm) {
        const key = titleToKey.get(normalizeDelimiterLabel(hm[1]));
        if (key && expected.has(key)) {
          headingMatches.push({ key, start, contentStart: end });
        }
      }
    }
  }

  if (commentMatches.length > 0) return commentMatches;
  return allowHeadingFallback ? headingMatches : [];
}

/**
 * Parse bundled multi-section output delimited by `<!-- SECTION:<key> -->`.
 * - Only expected section keys act as delimiters (unknown markers never
 *   truncate a preceding valid section).
 * - Tolerates backtick-wrapped markers, extra whitespace, and trailing
 *   punctuation (`:`, `.`, `-`), while ignoring fenced code blocks.
 * - Falls back to canonical H1/H2 Markdown headings only when no valid HTML
 *   comment markers are present.
 * Returns a Map<key, rawText> in output order with non-enumerable `lastKey`
 * identifying the physically last matched section delimiter in the response.
 */
export function parseBundledSections(raw, expectedKeys = []) {
  const text = String(raw ?? '');
  const out = new Map();
  let lastKey = null;

  if (Array.isArray(expectedKeys) && expectedKeys.length > 0) {
    const matches = findBundledDelimiters(text, expectedKeys, { allowHeadingFallback: true });
    for (let i = 0; i < matches.length; i++) {
      const { key, contentStart } = matches[i];
      lastKey = key;
      const sliceEnd = i + 1 < matches.length ? matches[i + 1].start : text.length;
      const body = text.slice(contentStart, sliceEnd).trim();
      if (body && !out.has(key)) out.set(key, body);
    }
  }

  Object.defineProperty(out, 'lastKey', {
    value: lastKey,
    enumerable: false,
    writable: true,
    configurable: true,
  });
  return out;
}

function dedupeUnionChunks(chunkLists = []) {
  const byKey = new Map();
  for (const list of chunkLists) {
    for (const c of list ?? []) {
      const key = c?.idx != null ? `idx:${c.idx}` : `txt:${String(c?.content ?? '').slice(0, 120)}`;
      if (!byKey.has(key)) byKey.set(key, c);
    }
  }
  return [...byKey.values()].sort((a, b) => (a.idx ?? 0) - (b.idx ?? 0));
}

function totalChunkChars(chunks = []) {
  return chunks.reduce((sum, c) => sum + (c?.charCount || c?.content?.length || 0), 0);
}

/**
 * Group compatible pending sections into sequential execution units (bundles or
 * standalone calls). Only bundles when >= 2 uncompleted sections from the same
 * compatible group exist AND their deduplicated excerpt union fits within
 * BUNDLE_CONTEXT_CHAR_LIMIT.
 */
export function buildExecutionPlan(pendingSections = [], contentMap = {}, fallbackChunks = []) {
  const pendingByKey = new Map(pendingSections.map((s) => [s.key, s]));
  const assigned = new Set();
  const units = [];

  for (const section of pendingSections) {
    if (assigned.has(section.key)) continue;
    const groupKeys = BUNDLE_GROUPS.find((g) => g.includes(section.key));
    if (groupKeys) {
      const candidates = groupKeys.map((k) => pendingByKey.get(k)).filter((s) => s && !assigned.has(s.key));
      if (candidates.length >= 2) {
        const unionChunks = dedupeUnionChunks(
          candidates.map((s) => contentMap.sectionChunks?.[s.key] || fallbackChunks)
        );
        if (totalChunkChars(unionChunks) <= BUNDLE_CONTEXT_CHAR_LIMIT) {
          for (const c of candidates) assigned.add(c.key);
          units.push({ type: 'bundle', sections: candidates, chunks: unionChunks });
          continue;
        }
      }
    }
    assigned.add(section.key);
    units.push({
      type: 'single',
      section,
      chunks: contentMap.sectionChunks?.[section.key] || fallbackChunks,
    });
  }
  return units;
}

/** Validate a single section's raw model output against grounding and length checks. */
function validateSectionOutput(rawText, sectionKey, sectionTitle, contextChunks) {
  const trimmed = String(rawText ?? '').trim();
  if (trimmed.toUpperCase().replace(/[.\s]+$/, '') === 'NOT_APPLICABLE' && OPTIONAL_SECTION_KEYS.has(sectionKey)) {
    return { content: null, notApplicable: true };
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
  return { content: stripDuplicateHeading(trimmed, sectionTitle), notApplicable: false };
}

/** Build a prefix-cache-friendly user message: shared static prefix first, variable task last. */
export function buildSectionUserPrompt({ labeled, orientation, unit, taskInstruction }) {
  return (
    `${GUIDE_LAYOUT}\n\n` +
    `Document outline (orientation only): ${orientation}\n\n` +
    `Document excerpts (${unit} labels):\n<document>\n${labeled}\n</document>\n\n` +
    `Task:\n${taskInstruction}`
  );
}

async function generateSectionContent({
  cfg, sectionKey, sectionTitle, chunks, sectionChunks, headingsSummary, unit, signal, jobId, attemptCounter, hasTechnical = false,
}) {
  const targetChunks = sectionChunks || chunks;
  const attempts = buildSectionAttempts(cfg, sectionKey, targetChunks);

  let lastErr = null;
  for (let attempt = 0; attempt < attempts.length; attempt++) {
    const { maxTokens, contextChunks, itemCap } = attempts[attempt];
    if (signal?.aborted) throw new Error('Generation cancelled by user');
    if (attempt > 0 && jobId) {
      publishJobEvent(jobId, 'clear_draft', { key: sectionKey });
    }
    try {
      const result = await generateSectionAttempt({
        cfg, sectionKey, sectionTitle, contextChunks, headingsSummary, unit, maxTokens, itemCap, signal, jobId, attemptCounter, hasTechnical,
      });
      return result;
    } catch (err) {
      lastErr = err;
      // Permanent errors (auth / quota / rate_limit / cancelled / 4xx / unsupported) fail promptly
      if (isPermanentStudyGuideError(err)) throw err;
      // Do not retry a mid-stream transport/timeout failure after visible content already streamed
      if (err?.emittedContent && (err.kind === 'network' || err.kind === 'timeout')) throw err;
      logger.warn('study-guide section attempt failed, escalating recovery', {
        sectionKey, attempt: attempt + 1, of: attempts.length, kind: err.kind, maxTokens,
      });
      // On timeout (up to 180s), skip same-scope retry and jump directly to reduced-context fallback
      if (err.kind === 'timeout' && attempt < attempts.length - 1) {
        if (attempt === 0 && attempts.length > 2) {
          attempt = attempts.length - 2; // next loop iteration runs final reduced-context attempt
        } else {
          throw err;
        }
      }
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

async function generateSectionAttempt({
  cfg, sectionKey, sectionTitle, contextChunks, headingsSummary, unit, maxTokens, itemCap, signal, jobId, attemptCounter, hasTechnical = false,
}) {
  const labeled = formatExcerptsForPrompt(contextChunks, unit);

  let prompt = SECTION_PROMPTS[sectionKey];
  if (itemCap && sectionKey === 'core-concepts') {
    prompt += ` Include at most ${itemCap} subsections — choose the highest-value ones.`;
  } else if (itemCap && (sectionKey === 'definitions' || sectionKey === 'quick-revision' || sectionKey === 'formulas')) {
    prompt += ` Include at most ${itemCap} items — choose the highest-value ones.`;
  } else if (itemCap && (sectionKey === 'compare' || sectionKey === 'exam-focus')) {
    prompt += ` Keep this concise with at most ${itemCap} key points.`;
  }

  const orientation =
    headingsSummary ||
    contextChunks.map((c) => c.heading).filter(Boolean).join('; ') ||
    '(continuous study document)';

  const reasoningEffort = resolveReasoningEffort(cfg);
  let emittedDelta = false;
  let res;
  try {
    res = await callWithPacing(
      () => {
        if (attemptCounter) attemptCounter.count += 1;
        return chatCompletion({
          ...cfg,
          system: systemPromptFor({ hasTechnical }),
          messages: [
            {
              role: 'user',
              content: buildSectionUserPrompt({
                labeled,
                orientation,
                unit,
                taskInstruction: prompt,
              }),
            },
          ],
          maxTokens,
          maxAttempts: 1, // Study Guide recovery ladder owns retries
          temperature: 0.3,
          meta: { userId: cfg.userId, feature: 'study-guide', operationId: newOperationId() },
          ...(reasoningEffort ? { reasoningEffort } : {}),
          signal,
          timeoutMs: 180_000,
          onDelta: (delta) => {
            if (typeof delta === 'string' && delta.length > 0) emittedDelta = true;
            if (jobId) {
              publishJobEvent(jobId, 'text_delta', { text: delta, key: sectionKey, stage: 'section' });
            }
          },
        });
      },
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
  } catch (err) {
    if (emittedDelta && err && typeof err === 'object') {
      err.emittedContent = true;
    }
    throw err;
  }

  const validated = validateSectionOutput(res?.text ?? '', sectionKey, sectionTitle, contextChunks);
  return { ...validated, queueWaitMs: res?.queueWaitMs || 0 };
}

/**
 * Generate a compatible group of sections in a SINGLE model call using
 * unambiguous `<!-- SECTION:<key> -->` markers. Returns validated results for
 * every section that succeeded so the caller persists them immediately and only
 * falls back to standalone calls for any missing/invalid sections.
 */
async function generateBundledSectionsAttempt({
  cfg, sections, contextChunks, sectionContexts, headingsSummary, unit, signal, jobId, attemptCounter, hasTechnical = false,
}) {
  const labeled = formatExcerptsForPrompt(contextChunks, unit);
  const orientation =
    headingsSummary ||
    contextChunks.map((c) => c.heading).filter(Boolean).join('; ') ||
    '(continuous study document)';
  const keys = sections.map((s) => s.key);
  const maxTokens = effectiveBundleMaxTokens(cfg, keys);
  const reasoningEffort = resolveReasoningEffort(cfg);

  const markerSpec = keys.map((k) => `<!-- SECTION:${k} -->`).join(', ');
  const sectionInstructions = sections
    .map((s) => `<!-- SECTION:${s.key} -->\n${SECTION_PROMPTS[s.key]}`)
    .join('\n\n');
  const taskInstruction =
    `Write each requested section below, starting EVERY section with its exact marker line (${markerSpec}). No text before the first marker.\n\n${sectionInstructions}`;

  let emittedDelta = false;
  let res;
  try {
    res = await callWithPacing(
      () => {
        if (attemptCounter) attemptCounter.count += 1;
        return chatCompletion({
          ...cfg,
          system: systemPromptFor({ hasTechnical }),
          messages: [
            {
              role: 'user',
              content: buildSectionUserPrompt({ labeled, orientation, unit, taskInstruction }),
            },
          ],
          maxTokens,
          maxAttempts: 1, // Bundle caller falls back per-section
          temperature: 0.3,
          meta: { userId: cfg.userId, feature: 'study-guide', operationId: newOperationId() },
          ...(reasoningEffort ? { reasoningEffort } : {}),
          signal,
          timeoutMs: 180_000,
          onDelta: (delta) => {
            if (typeof delta === 'string' && delta.length > 0) emittedDelta = true;
            // Do not stream raw multi-section markers into a single section preview
          },
        });
      },
      `Writing sections: ${sections.map((s) => s.title).join(', ')}`,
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
  } catch (err) {
    if (emittedDelta && err && typeof err === 'object') {
      err.emittedContent = true;
    }
    throw err;
  }

  const isTruncated = /^(length|max_tokens)$/i.test(String(res?.finishReason ?? '').trim());
  const parsed = parseBundledSections(res?.text ?? '', keys);
  const truncatedKey = isTruncated
    ? (parsed.lastKey ?? (parsed.size > 0 ? [...parsed.keys()].at(-1) : null))
    : null;
  const succeeded = new Map();
  const missing = [];
  for (const s of sections) {
    if (truncatedKey && s.key === truncatedKey) {
      logger.warn('study-guide bundle truncated by token limit; falling back standalone for section', {
        sectionKey: s.key, finishReason: res?.finishReason,
      });
      missing.push(s);
      continue;
    }
    const raw = parsed.get(s.key);
    if (!raw) {
      missing.push(s);
      continue;
    }
    try {
      const validationChunks = sectionContexts?.[s.key] || contextChunks;
      succeeded.set(s.key, validateSectionOutput(raw, s.key, s.title, validationChunks));
    } catch (err) {
      logger.warn('study-guide bundle section failed validation; will fall back standalone', {
        sectionKey: s.key, error: err?.message,
      });
      missing.push(s);
    }
  }
  return { succeeded, missing, truncated: isTruncated, queueWaitMs: res?.queueWaitMs || 0 };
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
  attemptCounter,
  onQuestionItem,
}) {
  const labeled = formatExcerptsForPrompt(chunks, 'page');
  const orientation =
    headingsSummary ||
    chunks.map((c) => c.heading).filter(Boolean).join('; ') ||
    '(continuous study document)';

  const ceiling = effectiveOutputTokenCeiling(cfg);
  const cappedMaxTokens = Math.min(maxTokens ?? effectiveSectionMaxTokens(cfg), ceiling);
  const reasoningEffort = resolveReasoningEffort(cfg);
  let streamedItems = [];
  let sawDelta = false;
  let rawStreamText = '';

  const isQuestionPhrasingGrounded = (q, preamble = rawStreamText) => {
    try {
      if (preamble) assertGrounded(preamble, 'study-guide questions');
      assertGrounded(`${q.question}\n${q.answer}`, 'study-guide questions');
      return true;
    } catch {
      return false;
    }
  };

  const parser = createJsonItemStreamParser({
    arrayKey: 'questions',
    validate: (obj) => PracticeQuestionSchema.safeParse(obj),
    onItem: (validQ) => {
      if (signal?.aborted) return;
      if (!isQuestionPhrasingGrounded(validQ)) return;
      streamedItems.push(validQ);
      onQuestionItem?.(validQ);
    },
  });

  const res = await callWithPacing(
    () => {
      if (attemptCounter) attemptCounter.count += 1;
      return chatCompletion({
        ...cfg,
        system:
          'You are an expert study-guide author. Use only the provided excerpts — never invent facts. Reply with one valid JSON object.',
        messages: [
          {
            role: 'user',
            content:
              `Document outline (orientation only): ${orientation}\n\n` +
              `<document>\n${labeled}\n</document>\n\n` +
              `Task:\n${QUESTIONS_INSTRUCTION}\nCreate exactly ${count} retrieval-practice questions.`,
          },
        ],
        maxTokens: cappedMaxTokens,
        maxAttempts: 1, // generateTestYourself owns retry/split-batch recovery
        temperature: 0.4,
        json: true,
        meta: { userId: cfg.userId, feature: 'study-guide', operationId: newOperationId() },
        ...(reasoningEffort ? { reasoningEffort } : {}),
        signal,
        timeoutMs: 180_000,
        onDelta: (delta) => {
          if (signal?.aborted || typeof delta !== 'string' || !delta) return;
          sawDelta = true;
          rawStreamText += delta;
          parser.push(delta);
        },
      });
    },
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

  const isFinishReasonLength =
    res?.finishReason === 'length' ||
    res?.finishReason === 'MAX_TOKENS' ||
    res?.finishReason === 'max_tokens';

  let questions;
  if (sawDelta) {
    const flushed = parser.flush();
    if (streamedItems.length > 0) {
      questions = [...streamedItems];
      Object.defineProperty(questions, 'isTruncated', {
        value: isFinishReasonLength || flushed.truncated,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    } else {
      questions = parseOrRecoverQuestions(res?.text ?? '', res?.finishReason);
      for (const q of questions) {
        if (signal?.aborted) break;
        if (!isQuestionPhrasingGrounded(q, res?.text ?? '')) continue;
        onQuestionItem?.(q);
      }
    }
  } else {
    // Non-streaming / buffered provider fallback path
    questions = parseOrRecoverQuestions(res?.text ?? '', res?.finishReason);
    for (const q of questions) {
      if (signal?.aborted) break;
      if (!isQuestionPhrasingGrounded(q, res?.text ?? '')) continue;
      onQuestionItem?.(q);
    }
  }
  return { questions, queueWaitMs: res?.queueWaitMs || 0 };
}

/**
 * Adaptive question generation with multi-tier recovery:
 * Attempt 1: Calculated token budget capped at effectiveOutputTokenCeiling(cfg).
 * Attempt 2: Split batching (2 smaller batches) within ceiling to prevent output token starvation.
 * Attempt 3: Half-chunk context with minimal question count (3 questions) within ceiling.
 */
export async function generateTestYourself({
  cfg,
  chunks,
  headingsSummary,
  signal,
  count = 5,
  jobId,
  attemptCounter,
  onQuestionReady,
}) {
  const targetChunks = selectContextChunks(chunks, 'questions', Math.min(6, chunks.length));
  const ceiling = effectiveOutputTokenCeiling(cfg);
  const baseBudget = Math.min(
    Math.max(
      effectiveSectionMaxTokens(cfg),
      calculateItemTokenBudget({ feature: 'study-guide', itemCount: count, cfg })
    ),
    ceiling
  );
  const escalatedBudget = Math.min(baseBudget * 2, ceiling);

  // Cross-attempt deduplication + grounding gate + serialized persistence-before-emit chain.
  // Candidates stay staged privately until BOTH `assertGrounded` phrasing AND
  // batch-level `assertGroundedVocabulary(..., { minHits: 2 })` pass — so an
  // ungrounded question is NEVER written to StudyGuideQuestion or emitted.
  const seenKeys = new Set();
  const stagedQuestions = [];
  const emittedQuestions = [];
  let batchVocabularyGrounded = false;
  let checkpointChain = Promise.resolve();
  let checkpointError = null;

  const flushGroundedCandidate = (item) => {
    if (signal?.aborted || checkpointError) return;
    emittedQuestions.push(item);
    const snapshot = [...emittedQuestions];

    checkpointChain = checkpointChain.then(async () => {
      if (signal?.aborted || checkpointError) return;
      try {
        await onQuestionReady?.(item, snapshot);
      } catch (err) {
        checkpointError = err;
        return;
      }
      if (signal?.aborted || checkpointError) return;
      if (jobId) {
        publishJobEvent(jobId, 'question_completed', {
          question: {
            idx: item.idx,
            question: item.question,
            answer: item.answer,
            sectionKey: 'test-yourself',
          },
          total: count,
        });
      }
    });
  };

  const handleStreamedQuestion = (rawQ) => {
    if (signal?.aborted || checkpointError) return;
    const parsed = PracticeQuestionSchema.safeParse(rawQ);
    if (!parsed.success) return;
    const validQ = parsed.data;
    try {
      assertGrounded(`${validQ.question}\n${validQ.answer}`, 'study-guide questions');
    } catch {
      return;
    }
    const key = normalizePracticeQuestionKey(validQ);
    if (!key || seenKeys.has(key) || (emittedQuestions.length + stagedQuestions.length) >= count) return;

    seenKeys.add(key);
    const qIdx = emittedQuestions.length + stagedQuestions.length;
    const item = { idx: qIdx, question: validQ.question, answer: validQ.answer };

    if (!batchVocabularyGrounded) {
      stagedQuestions.push(item);
      const combinedText = stagedQuestions.map((q) => `${q.question} ${q.answer}`).join('\n');
      try {
        assertGroundedVocabulary(
          combinedText,
          targetChunks.map((c) => c.content),
          { minHits: 2, context: 'study-guide questions' }
        );
        batchVocabularyGrounded = true;
      } catch {
        // Keep candidates staged privately until vocabulary grounding passes
        return;
      }
      const toFlush = stagedQuestions.splice(0, stagedQuestions.length);
      for (const candidate of toFlush) {
        flushGroundedCandidate(candidate);
      }
      return;
    }

    flushGroundedCandidate(item);
  };

  const attempts = [
    { type: 'single', maxTokens: baseBudget, chunks: targetChunks, count },
    {
      type: count >= 4 ? 'split' : 'single',
      maxTokens: escalatedBudget,
      chunks: targetChunks,
      count: count >= 4 ? count : Math.max(3, count),
    },
    {
      type: 'single',
      maxTokens: escalatedBudget,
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

    // Never let ungrounded staged candidates from a failed prior attempt
    // hitchhike onto a later retry attempt's vocabulary check.
    if (!batchVocabularyGrounded && stagedQuestions.length > 0) {
      for (const stale of stagedQuestions) {
        const staleKey = normalizePracticeQuestionKey(stale);
        if (staleKey) seenKeys.delete(staleKey);
      }
      stagedQuestions.length = 0;
    }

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
          attemptCounter,
          onQuestionItem: handleStreamedQuestion,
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
          attemptCounter,
          onQuestionItem: handleStreamedQuestion,
        });
        totalQueueWaitMs += res2.queueWaitMs || 0;

        await checkpointChain;
        if (checkpointError) throw checkpointError;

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
        attemptCounter,
        onQuestionItem: handleStreamedQuestion,
      });
      totalQueueWaitMs += res.queueWaitMs || 0;
      await checkpointChain;
      if (checkpointError) throw checkpointError;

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
      if (checkpointError || err === checkpointError || isPermanentStudyGuideError(err)) {
        throw err;
      }
      logger.warn('study-guide test-yourself attempt failed, escalating recovery', {
        attempt: attempt + 1,
        of: attempts.length,
        kind: err.kind,
        message: err.message,
        type: config.type,
      });
      // On timeout (up to 180s), skip 2 more split calls and try the reduced-scope fallback once
      if (err.kind === 'timeout' && attempt < attempts.length - 1) {
        if (attempt === 0 && attempts.length > 2) {
          attempt = attempts.length - 2;
        } else {
          throw err;
        }
      }
    }
  }

  await checkpointChain;
  if (checkpointError) throw checkpointError;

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
  if (!cfg || !cfg.provider || !cfg.model) {
    throw badRequest('AI is not configured yet — set your provider, model and API key in Settings first');
  }
  const guideStart = Date.now();
  const prepStart = Date.now();
  const documentId = guide.documentId;
  const userId = guide.userId;
  const attemptCounter = { count: 0 };

  const assertJobStillRunning = async () => {
    const job = await prisma.generationJob.findFirst({
      where: {
        ...(jobId ? { id: jobId } : { documentId, type: 'STUDY_GUIDE' }),
        status: 'RUNNING',
      },
      select: { id: true },
    });
    if (!job) throw new Error('Generation cancelled by user');
  };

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
  const hasTechnical = chunks.some(hasFormulaOrCode);
  const totalSteps = plan.length;
  let doneSteps = 0;

  const persistWrittenSection = async (section, { content, notApplicable }, durationMs, idx) => {
    timing.sections.push({ key: section.key, title: section.title, durationMs, reused: false });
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
        idx,
      });
    }
    doneSteps += 1;
    onProgress?.({
      stage: `Section complete: ${section.title}`,
      completedSections: doneSteps,
      totalSections: totalSteps,
      currentSection: null,
      percent: Math.round((doneSteps / totalSteps) * 100),
    });
  };

  const failedEmittedKeys = new Set();
  const emitSectionFailed = (section, errMessage, idx) => {
    if (!jobId || !section?.key || failedEmittedKeys.has(section.key)) return;
    failedEmittedKeys.add(section.key);
    const safeError = scrubProviderSecrets(String(errMessage ?? 'Section generation failed')).slice(0, 300);
    publishJobEvent(jobId, 'section_failed', {
      key: section.key,
      title: section.title,
      idx,
      required: Boolean(section.required),
      error: safeError,
    });
  };

  const handleSectionError = async (section, err, idx) => {
    const isCancelledErr = signal?.aborted || err?.kind === 'cancelled' || /cancelled/i.test(String(err?.message ?? ''));
    const safeError = scrubProviderSecrets(String(err?.message || 'Section generation failed')).slice(0, 300);
    // Never overwrite an already-COMPLETED section with FAILED
    if (typeof prisma.studyGuideSection.updateMany === 'function') {
      const updated = await prisma.studyGuideSection.updateMany({
        where: { guideId: guide.id, key: section.key, status: { in: ['PENDING', 'GENERATING', 'FAILED'] } },
        data: { status: isCancelledErr ? 'PENDING' : 'FAILED', errorMessage: isCancelledErr ? null : safeError },
      });
      if (!isCancelledErr && updated?.count > 0) {
        emitSectionFailed(section, safeError, idx);
      }
    } else {
      const cur = await prisma.studyGuideSection
        .findUnique({ where: { guideId_key: { guideId: guide.id, key: section.key } } })
        .catch(() => null);
      if (!cur || cur.status !== 'COMPLETED') {
        await prisma.studyGuideSection.update({
          where: { guideId_key: { guideId: guide.id, key: section.key } },
          data: { status: isCancelledErr ? 'PENDING' : 'FAILED', errorMessage: isCancelledErr ? null : safeError },
        });
        if (!isCancelledErr) emitSectionFailed(section, safeError, idx);
      }
    }
    // Optional sections are omitted cleanly instead of failing the whole guide.
    if (!section.required && !isCancelledErr) {
      doneSteps += 1;
      onProgress?.({
        stage: `Section skipped: ${section.title}`,
        completedSections: doneSteps,
        totalSections: totalSteps,
        currentSection: null,
        percent: Math.round((doneSteps / totalSteps) * 100),
      });
      return;
    }
    throw err;
  };

  const runStandaloneSection = async (section, sectionChunks, idx) => {
    const sectionStart = Date.now();
    failedEmittedKeys.delete(section.key);
    onProgress?.({
      stage: `Writing section: ${section.title}`,
      completedSections: doneSteps,
      totalSections: totalSteps,
      currentSection: section.title,
      percent: Math.round((doneSteps / totalSteps) * 100),
    });
    if (jobId) {
      publishJobEvent(jobId, 'section_started', { key: section.key, title: section.title, idx });
    }
    await prisma.studyGuideSection.upsert({
      where: { guideId_key: { guideId: guide.id, key: section.key } },
      create: { guideId: guide.id, key: section.key, title: section.title, idx, required: section.required, status: 'GENERATING' },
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
          attemptCounter,
          onQuestionReady: async (_item, snapshot) => {
            // Persist each validated unique question before `question_completed` emits
            await prisma.$transaction([
              prisma.studyGuideQuestion.deleteMany({ where: { guideId: guide.id } }),
              prisma.studyGuideQuestion.createMany({
                data: snapshot.map((q, i) => ({ guideId: guide.id, idx: i, question: q.question, answer: q.answer })),
              }),
            ]);
          },
        });
        const questions = Array.isArray(questionsRes) ? questionsRes : questionsRes.questions;
        timing.queueWaitMs += (questionsRes?.queueWaitMs || 0);
        timing.providerRequestsCount = attemptCounter.count;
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
          publishJobEvent(jobId, 'section_completed', { key: section.key, title: section.title, content: null, idx });
        }
        doneSteps += 1;
        onProgress?.({
          stage: `Section complete: ${section.title}`,
          completedSections: doneSteps,
          totalSections: totalSteps,
          currentSection: null,
          percent: Math.round((doneSteps / totalSteps) * 100),
        });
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
          attemptCounter,
          hasTechnical,
        });
        timing.queueWaitMs += (res?.queueWaitMs || 0);
        timing.providerRequestsCount = attemptCounter.count;
        await persistWrittenSection(section, res, Date.now() - sectionStart, idx);
      }
    } catch (err) {
      await handleSectionError(section, err, idx);
    }
  };

  try {
    // First pass: check fencing and reuse already-COMPLETED sections on resume.
    const pendingSections = [];
    for (let i = 0; i < plan.length; i++) {
      const section = plan[i];
      if (signal?.aborted) throw new Error('Generation cancelled by user');
      await assertJobStillRunning();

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
      pendingSections.push({ ...section, idx: i });
    }

    // Build sequential execution units (bundles compatible small-context sections).
    // Strictly sequential in P1A — no parallel section execution yet.
    const units = buildExecutionPlan(pendingSections, contentMap, chunks);

    for (const unitItem of units) {
      if (signal?.aborted) throw new Error('Generation cancelled by user');
      await assertJobStillRunning();

      if (unitItem.type === 'single') {
        await runStandaloneSection(unitItem.section, unitItem.chunks, unitItem.section.idx);
        continue;
      }

      // Bundled execution with immediate progressive persistence & per-section fallback
      const bundleStart = Date.now();
      const label = unitItem.sections.map((s) => s.title).join(', ');
      const persistedKeys = new Set();
      const updateUnpersistedBundleSections = async (status, errorMessage = null) => {
        const msg = errorMessage ? scrubProviderSecrets(String(errorMessage)).slice(0, 300) : null;
        for (const s of unitItem.sections) {
          if (persistedKeys.has(s.key)) continue;
          let updatedRow = false;
          if (typeof prisma.studyGuideSection.updateMany === 'function') {
            const res = await prisma.studyGuideSection
              .updateMany({
                where: { guideId: guide.id, key: s.key, status: { in: ['PENDING', 'GENERATING'] } },
                data: { status, errorMessage: msg },
              })
              .catch(() => ({ count: 0 }));
            updatedRow = (res?.count ?? 0) > 0;
          } else {
            const cur = await prisma.studyGuideSection
              .findUnique({ where: { guideId_key: { guideId: guide.id, key: s.key } } })
              .catch(() => null);
            if (cur && (cur.status === 'PENDING' || cur.status === 'GENERATING')) {
              await prisma.studyGuideSection
                .update({
                  where: { guideId_key: { guideId: guide.id, key: s.key } },
                  data: { status, errorMessage: msg },
                })
                .catch(() => {});
              updatedRow = true;
            }
          }
          if (status === 'FAILED' && updatedRow) {
            emitSectionFailed(s, msg || 'Bundle generation failed', s.idx);
          }
        }
      };

      onProgress?.({
        stage: `Writing sections: ${label}`,
        completedSections: doneSteps,
        totalSections: totalSteps,
        currentSection: unitItem.sections[0].title,
        percent: Math.round((doneSteps / totalSteps) * 100),
      });
      for (const s of unitItem.sections) {
        if (jobId) publishJobEvent(jobId, 'section_started', { key: s.key, title: s.title, idx: s.idx });
        await prisma.studyGuideSection.upsert({
          where: { guideId_key: { guideId: guide.id, key: s.key } },
          create: { guideId: guide.id, key: s.key, title: s.title, idx: s.idx, required: s.required, status: 'GENERATING' },
          update: { status: 'GENERATING', errorMessage: null },
        });
      }

      let missing = unitItem.sections;
      try {
        const bundleRes = await generateBundledSectionsAttempt({
          cfg: cfgWithUser,
          sections: unitItem.sections,
          contextChunks: unitItem.chunks,
          sectionContexts: contentMap.sectionChunks,
          headingsSummary: contentMap.headingsSummary,
          unit,
          signal,
          jobId,
          attemptCounter,
          hasTechnical,
        });
        timing.queueWaitMs += (bundleRes?.queueWaitMs || 0);
        timing.providerRequestsCount = attemptCounter.count;
        const perSectionDuration = Math.round((Date.now() - bundleStart) / unitItem.sections.length);
        for (const s of unitItem.sections) {
          if (bundleRes.succeeded.has(s.key)) {
            await persistWrittenSection(s, bundleRes.succeeded.get(s.key), perSectionDuration, s.idx);
            persistedKeys.add(s.key);
          }
        }
        missing = bundleRes.missing;
      } catch (err) {
        timing.providerRequestsCount = attemptCounter.count;
        const isCancelledErr = signal?.aborted || err?.kind === 'cancelled' || /cancelled/i.test(String(err?.message ?? ''));
        if (isCancelledErr) {
          await updateUnpersistedBundleSections('PENDING', null);
          throw err;
        }
        if (isPermanentStudyGuideError(err) || (err?.emittedContent && (err.kind === 'network' || err.kind === 'timeout'))) {
          await updateUnpersistedBundleSections('FAILED', err?.message || 'Bundle generation failed');
          throw err;
        }
        logger.warn('study-guide bundle failed; falling back to standalone sections', {
          sections: unitItem.sections.map((s) => s.key), kind: err?.kind, error: err?.message,
        });
      }

      // Reset remaining unpersisted bundle sections out of GENERATING before
      // running standalone fallbacks so UI and DB never show stale spinners.
      if (missing.length > 0) {
        await updateUnpersistedBundleSections('PENDING', null);
      }

      // Fall back cleanly ONLY for missing/invalid sections (already-persisted ones are untouched)
      for (const s of missing) {
        if (signal?.aborted) {
          await updateUnpersistedBundleSections('PENDING', null);
          throw new Error('Generation cancelled by user');
        }
        await assertJobStillRunning().catch(async (err) => {
          await updateUnpersistedBundleSections('PENDING', null);
          throw err;
        });
        const fallbackChunks = contentMap.sectionChunks[s.key] || selectContextChunks(chunks, s.key, 4);
        await runStandaloneSection(s, fallbackChunks, s.idx);
        persistedKeys.add(s.key);
      }
    }
  } catch (err) {
    // Terminal guide state keeps completed sections intact; the job worker
    // reports the sanitized error. Cancelled is distinct from failed.
    // Never overwrite a COMPLETED guide if a stale job fails late.
    const nextStatus = signal?.aborted || /cancelled/i.test(String(err.message)) ? 'CANCELLED' : 'FAILED';
    const nextError = String(err.message).slice(0, 300);
    if (typeof prisma.studyGuide.updateMany === 'function') {
      await prisma.studyGuide
        .updateMany({
          where: { id: guide.id, status: { in: ['PENDING', 'GENERATING'] } },
          data: { status: nextStatus, errorMessage: nextError },
        })
        .catch(() => {});
    } else {
      await prisma.studyGuide
        .update({
          where: { id: guide.id },
          data: { status: nextStatus, errorMessage: nextError },
        })
        .catch(() => {});
    }
    throw err;
  }
  await assertJobStillRunning();
  timing.providerRequestsCount = attemptCounter.count;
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
