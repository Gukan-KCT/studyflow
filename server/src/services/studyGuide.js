import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { chatCompletion } from './ai/provider.js';
import { assertGrounded, assertGroundedVocabulary } from './documentSource.js';
import { newOperationId } from './usage.js';
import { effectiveSectionMaxTokens } from './ai/config.js';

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
export const PROMPT_VERSION = 'sg-v1';

const REQUIRED_SECTIONS = [
  { key: 'big-idea', title: 'The Big Idea' },
  { key: 'must-remember', title: 'Must Remember' },
  { key: 'compare', title: 'Compare & Contrast', optional: true },
  { key: 'traps', title: 'Traps', optional: true },
];

const SECTION_PROMPTS = {
  'big-idea':
    'Write "The Big Idea" section: a concise overview of the central topic of the document ' +
    'and why it matters. 2-4 short readable paragraphs. Use **bold** for the key term(s). ' +
    'Only use the provided document content.',
  'must-remember':
    'Write a "Must Remember" section: the 8-10 highest-value definitions, facts, principles, ' +
    'formulas and relationships from the document. Use a numbered list where sequence matters. ' +
    '**Bold** important terms. Keep each item to 1-2 sentences — concise over exhaustive.',
  compare:
    'Write a "Compare & Contrast" section: meaningful comparisons between concepts that the document ' +
    'actually supports. Use a Markdown table when genuine comparable concepts exist (| column | column | rows), ' +
    'otherwise use short paragraphs. Do NOT invent comparisons that are not in the content. ' +
    'If the content supports no useful comparison, reply with exactly: NOT_APPLICABLE',
  traps:
    'Write a "Traps" section: common misconceptions, easily confused concepts, exceptions and typical mistakes ' +
    'supported by the document content. For each trap, clearly distinguish a source-supported fact from a study tip. ' +
    'If the content supports no traps, reply with exactly: NOT_APPLICABLE',
};

const QUESTIONS_INSTRUCTION =
  'Create retrieval-practice questions that a student can answer from the provided document content. ' +
  'Cover the main concepts with minimal overlap between questions; mix definitions, comparisons and applications. ' +
  'Keep answers concise (1-3 sentences or a short list). ' +
  'Respond with ONLY a JSON object of shape {"questions":[{"question":"...","answer":"..."}]} — no fences, no commentary.';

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

/** Pick the chunks most relevant for a section: spread coverage across the document. */
function selectContextChunks(chunks, sectionKey, maxChunks = 4) {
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

async function generateSectionContent({ cfg, sectionKey, sectionTitle, chunks, unit, signal }) {
  // Recovery ladder for reasoning-token exhaustion (verified on Darkbloom: the
  // model can burn the entire max_tokens allowance on reasoning, returning
  // empty text with finish_reason 'length'):
  //   attempt 1 — provider-aware base budget
  //   attempt 2 — doubled budget + explicit item cap in the prompt
  //   attempt 3 — half the context scope (smaller input, tighter focus)
  // Each attempt is a DIFFERENT request; the identical oversized request is
  // never retried. Bounded at 3 attempts, then the section fails with a
  // sanitized message while previously completed sections remain intact.
  const baseBudget = effectiveSectionMaxTokens(cfg);
  const attempts = [
    { maxTokens: baseBudget, contextChunks: chunks, itemCap: null },
    { maxTokens: Math.min(baseBudget * 2, 16_384), contextChunks: chunks, itemCap: 6 },
    { maxTokens: Math.min(baseBudget * 2, 16_384), contextChunks: halveChunks(chunks), itemCap: 4 },
  ];

  let lastErr = null;
  for (let attempt = 0; attempt < attempts.length; attempt++) {
    const { maxTokens, contextChunks, itemCap } = attempts[attempt];
    if (signal?.aborted) throw new Error('Generation cancelled by user');
    try {
      const result = await generateSectionAttempt({
        cfg, sectionKey, sectionTitle, contextChunks, unit, maxTokens, itemCap, signal,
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

async function generateSectionAttempt({ cfg, sectionKey, sectionTitle, contextChunks, unit, maxTokens, itemCap, signal }) {
  const labeled = contextChunks
    .map((c) =>
      c.pageStart != null
        ? `[${unit} ${c.pageStart}${c.pageEnd != null && c.pageEnd > c.pageStart ? `-${c.pageEnd}` : ''}] ${c.content}`
        : c.content
    )
    .join('\n\n---\n\n');

  let prompt = SECTION_PROMPTS[sectionKey];
  if (itemCap && sectionKey === 'must-remember') {
    prompt += ` Include at most ${itemCap} items — choose the highest-value ones.`;
  }

  const { text } = await chatCompletion({
    ...cfg,
    system:
      'You are an expert study-guide author. Use ONLY the provided document content — ' +
      'never invent facts, definitions or citations. Write clean Markdown.',
    messages: [
      {
        role: 'user',
        content: `${prompt}\n\nDocument section headings (for orientation): ${
          contextChunks.map((c) => c.heading).filter(Boolean).join('; ') || '(none — continuous document)'
        }\n\n<document>\n${labeled}\n</document>`,
      },
    ],
    maxTokens,
    temperature: 0.3,
    meta: { userId: cfg.userId, feature: 'study-guide', operationId: newOperationId() },
    reasoningEffort: 'low',
    signal,
    timeoutMs: 180_000,
  });

  const trimmed = text.trim();
  if (trimmed.toUpperCase() === 'NOT_APPLICABLE' && (sectionKey === 'compare' || sectionKey === 'traps')) {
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
  // A generated section must not duplicate its own container heading
  const stripped = stripDuplicateHeading(trimmed, sectionTitle);
  return { content: stripped, notApplicable: false };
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

async function generateQuestions({ cfg, chunks, signal, count = 5 }) {
  const spread = selectContextChunks(chunks, 'questions', Math.min(5, chunks.length));
  const labeled = spread.map((c) => c.content).join('\n\n---\n\n');
  const { text } = await chatCompletion({
    ...cfg,
    system:
      'You are an expert study-guide author. Use ONLY the provided document content — never invent facts. ' +
      'Always reply with a single valid JSON object.',
    messages: [
      { role: 'user', content: `${QUESTIONS_INSTRUCTION}\nCreate exactly ${count} questions.\n\n<document>\n${labeled}\n</document>` },
    ],
    maxTokens: 3000,
    temperature: 0.4,
    json: true,
    meta: { userId: cfg.userId, feature: 'study-guide', operationId: newOperationId() },
    reasoningEffort: 'low',
    signal,
    timeoutMs: 180_000,
  });

  const parsed = parseModelJson(text);
  const questions = (parsed.questions ?? [])
    .filter((q) => q && typeof q.question === 'string' && typeof q.answer === 'string')
    .map((q) => ({ question: String(q.question).trim().slice(0, 1000), answer: String(q.answer).trim().slice(0, 2000) }))
    .filter((q) => q.question.length > 8 && q.answer.length > 2)
    .slice(0, count);
  if (questions.length === 0) {
    const err = new Error('No valid questions in model response');
    err.kind = 'provider';
    throw err;
  }
  // grounding: every question must reference the document's own vocabulary
  assertGroundedVocabulary(
    questions.map((q) => `${q.question} ${q.answer}`).join('\n'),
    spread.map((c) => c.content),
    { minHits: 2, context: 'study-guide questions' }
  );
  return questions;
}

function sectionPlan(chunks) {
  return [...REQUIRED_SECTIONS.map((s) => ({ ...s, required: !s.optional })), { key: 'test-yourself', title: 'Test Yourself', required: true }];
}

/**
 * Run the full (or resumed) guide generation for an existing guide row.
 * Throws sanitized errors; persists each validated section immediately.
 */
export async function runStudyGuideGeneration({ guide, cfg, onProgress, signal }) {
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

  const unit = 'page';
  const cfgWithUser = { ...cfg, userId };

  // Persist outline once (deterministic, no AI)
  const outline = deriveOutline(chunks);
  await prisma.studyGuide.update({
    where: { id: guide.id },
    data: { status: 'GENERATING', outline, errorMessage: null },
  });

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
      onProgress?.({
        stage: `Section complete: ${section.title}`,
        completedSections: doneSteps,
        totalSections: totalSteps,
        currentSection: null,
        percent: Math.round((doneSteps / totalSteps) * 100),
      });
      continue;
    }

    onProgress?.({
      stage: `Writing section: ${section.title}`,
      completedSections: doneSteps,
      totalSections: totalSteps,
      currentSection: section.title,
      percent: Math.round((doneSteps / totalSteps) * 100),
    });
    await prisma.studyGuideSection.upsert({
      where: { guideId_key: { guideId: guide.id, key: section.key } },
      create: { guideId: guide.id, key: section.key, title: section.title, idx: doneSteps, required: section.required, status: 'GENERATING' },
      update: { status: 'GENERATING', errorMessage: null },
    });

    try {
      if (section.key === 'test-yourself') {
        const questions = await generateQuestions({ cfg: cfgWithUser, chunks, signal, count: 5 });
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
      } else {
        const { content, notApplicable } = await generateSectionContent({
          cfg: cfgWithUser, sectionKey: section.key, sectionTitle: section.title, chunks, unit, signal,
        });
        await prisma.studyGuideSection.update({
          where: { guideId_key: { guideId: guide.id, key: section.key } },
          data: notApplicable
            ? { status: 'COMPLETED', content: null, errorMessage: null }
            : { status: 'COMPLETED', content, errorMessage: null },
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
  await prisma.studyGuide.update({ where: { id: guide.id }, data: { status: 'COMPLETED', errorMessage: null } });
  onProgress?.({ stage: 'Complete', percent: 100, completedSections: totalSteps, totalSections: totalSteps });
  return prisma.studyGuide.findUnique({
    where: { id: guide.id },
    include: { sections: { orderBy: { idx: 'asc' } }, questions: { orderBy: { idx: 'asc' } } },
  });
}
