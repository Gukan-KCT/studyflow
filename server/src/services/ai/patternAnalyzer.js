import { z } from 'zod';
import { logger } from '../../logger.js';
import { chatCompletion } from './provider.js';
import { newOperationId } from '../usage.js';

/**
 * Strict schema for an individual section in an Examination Blueprint.
 */
export const BlueprintSectionSchema = z.object({
  sectionId: z.string().trim().min(1),
  title: z.string().trim().min(1),
  instructions: z.string().trim().default(''),
  questionCount: z.number().int().min(1),
  attemptCount: z.number().int().min(1),
  marksPerQuestion: z.number().int().min(1),
  totalMarks: z.number().int().min(1),
  choiceRule: z.enum(['ALL_COMPULSORY', 'N_OF_M', 'INTERNAL_CHOICE']).default('ALL_COMPULSORY'),
  questionTypes: z.array(z.string()).default(['SHORT_ANSWER']),
  internalChoices: z.array(z.object({
    questionNumber: z.string(),
    optionA: z.string().optional(),
    optionB: z.string().optional(),
  })).optional(),
});

export const ExamBlueprintSchema = z.object({
  title: z.string().trim().min(1),
  totalMarks: z.number().int().min(1),
  durationMinutes: z.number().int().min(10).max(360),
  instructions: z.array(z.string().trim()).default([]),
  sections: z.array(BlueprintSectionSchema).min(1),
  difficultyProfile: z.object({
    easyPercent: z.number().min(0).max(100).default(30),
    mediumPercent: z.number().min(0).max(100).default(50),
    hardPercent: z.number().min(0).max(100).default(20),
    cognitiveBreakdown: z.record(z.string(), z.number()).optional(),
  }).optional(),
  topicDistribution: z.array(z.object({
    topic: z.string(),
    weight: z.number().optional(),
  })).optional(),
});

/**
 * Deterministically validates and calculates total marks for a blueprint.
 * Handles choice rules (e.g. 5 of 8 at 10 marks = 50 marks, NOT 80 marks).
 */
export function validateAndReconcileBlueprint(blueprint) {
  const errors = [];
  const warnings = [];

  if (!blueprint || typeof blueprint !== 'object') {
    return {
      isValid: false,
      errors: ['Blueprint must be a valid object'],
      warnings: [],
      sanitized: null,
    };
  }

  const sections = Array.isArray(blueprint.sections) ? blueprint.sections : [];
  if (sections.length === 0) {
    errors.push('Examination blueprint must contain at least one section');
  }

  let calculatedMaxMarks = 0;
  const sanitizedSections = [];

  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    const sId = String(s.sectionId || `section-${i + 1}`).trim();
    const sectionName = String(s.name || s.title || `Section ${String.fromCharCode(65 + i)}`).trim();
    const instructions = String(s.instructions || '').trim();

    let totalQuestions = Math.max(1, Number(s.totalQuestions ?? s.questionCount) || 1);
    let marksPerQuestion = Math.max(1, Number(s.marksPerQuestion) || 1);
    let questionsToAttempt = Math.max(1, Number(s.questionsToAttempt ?? s.attemptCount) || totalQuestions);

    if (questionsToAttempt > totalQuestions) {
      warnings.push(`Section "${sectionName}": questionsToAttempt (${questionsToAttempt}) exceeded totalQuestions (${totalQuestions}); adjusted to match.`);
      questionsToAttempt = totalQuestions;
    }

    let choiceRule = s.choiceRule;
    if (!['ALL_COMPULSORY', 'N_OF_M', 'INTERNAL_CHOICE'].includes(choiceRule)) {
      choiceRule = questionsToAttempt < totalQuestions ? 'N_OF_M' : 'ALL_COMPULSORY';
    }

    // Mathematical formula for section attemptable marks:
    // If choiceRule is N_OF_M or ALL_COMPULSORY or INTERNAL_CHOICE:
    // Obtainable marks is questionsToAttempt * marksPerQuestion
    const sectionObtainableMarks = questionsToAttempt * marksPerQuestion;
    calculatedMaxMarks += sectionObtainableMarks;

    sanitizedSections.push({
      sectionId: sId,
      name: sectionName,
      title: sectionName,
      instructions,
      totalQuestions,
      questionCount: totalQuestions,
      questionsToAttempt,
      attemptCount: questionsToAttempt,
      marksPerQuestion,
      totalMarks: sectionObtainableMarks,
      choiceRule,
      questionType: String(s.questionType || (Array.isArray(s.questionTypes) ? s.questionTypes[0] : 'SHORT_ANSWER')),
      questionTypes: Array.isArray(s.questionTypes) && s.questionTypes.length > 0 ? s.questionTypes : ['SHORT_ANSWER'],
      internalChoices: Array.isArray(s.internalChoices) ? s.internalChoices : [],
    });
  }

  let declaredMarks = Number(blueprint.totalMarks) || calculatedMaxMarks;
  if (declaredMarks !== calculatedMaxMarks) {
    warnings.push(
      `Declared total marks (${declaredMarks}) differs from calculated attemptable marks (${calculatedMaxMarks}). Reconciled to ${calculatedMaxMarks}.`
    );
    declaredMarks = calculatedMaxMarks;
  }

  const durationMinutes = Math.max(15, Math.min(360, Number(blueprint.durationMinutes) || 180));
  const instructions = Array.isArray(blueprint.instructions)
    ? blueprint.instructions.map((x) => String(x).trim()).filter(Boolean)
    : [
        'Answer all questions according to section instructions.',
        'Write clear, concise and well-structured answers.',
      ];

  const sanitized = {
    title: String(blueprint.title || 'Model Examination Paper').trim(),
    totalMarks: declaredMarks,
    durationMinutes,
    instructions: instructions.length > 0 ? instructions : ['Answer all questions per section instructions.'],
    sections: sanitizedSections,
    difficultyProfile: blueprint.difficultyProfile || {
      easyPercent: 30,
      mediumPercent: 50,
      hardPercent: 20,
    },
    topicDistribution: Array.isArray(blueprint.topicDistribution) ? blueprint.topicDistribution : [],
  };

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
    sanitized,
    blueprint: sanitized,
    ...sanitized,
  };
}

/**
 * Prompt to analyze uploaded sample paper text and extract structured blueprint.
 */
const PATTERN_ANALYSIS_PROMPT = `You are an expert academic examination architect.
Analyze the following sample question paper(s) and extract their exact examination pattern into a valid JSON object.

Extract:
1. "title": Examination name or title (e.g., "End Semester Examination", "Model Question Paper"). Do NOT invent university names.
2. "totalMarks": Total maximum marks achievable by a student.
3. "durationMinutes": Examination duration in minutes (e.g. 180 for 3 hours, 90 for 1.5 hours).
4. "instructions": Array of general instructions listed on the paper.
5. "sections": Array of sections in sequential order. For each section:
   - "sectionId": Unique identifier (e.g. "part-a", "part-b", "section-1")
   - "title": Section title (e.g. "Part A: Short Answer Questions", "Section II")
   - "instructions": Section-specific instructions (e.g. "Answer any 5 out of 8 questions", "Answer all questions")
   - "questionCount": Total questions listed in this section
   - "attemptCount": Number of questions the student must attempt (e.g. 5 if "Answer any 5 out of 8"; equal to questionCount if all compulsory)
   - "marksPerQuestion": Marks allocated per question
   - "totalMarks": Maximum marks for this section (attemptCount * marksPerQuestion)
   - "choiceRule": "ALL_COMPULSORY" | "N_OF_M" | "INTERNAL_CHOICE"
   - "questionTypes": Array of types detected (e.g. ["MCQ"], ["SHORT_ANSWER", "DEFINITION"], ["ESSAY", "NUMERICAL", "COMPARISON"])
6. "difficultyProfile": {"easyPercent": 30, "mediumPercent": 50, "hardPercent": 20}
7. "topicDistribution": Array of topics/concepts observed in the sample paper.

CRITICAL MATHEMATICAL RULE:
Do NOT sum every optional question into the total marks! If a section has 8 questions of 10 marks each, but the student is asked to "Answer any 5", the section total is 50 marks, NOT 80 marks.

Respond with ONLY a single valid JSON object. No markdown fences, no conversational preamble.`;

/**
 * Extracts and synthesizes an examination blueprint from one or more sample paper texts.
 */
export async function analyzeSamplePaperPattern({ samplePapers, documentTitle, cfg, userId, signal }) {
  if (!Array.isArray(samplePapers) || samplePapers.length === 0) {
    throw new Error('No sample question papers provided for pattern analysis');
  }

  if (!cfg && userId) {
    const { resolveAiConfig } = await import('./config.js');
    cfg = await resolveAiConfig(userId, 'structured');
  }
  const resolvedCfg = cfg || {};
  const effectiveUserId = resolvedCfg.userId || userId;

  // Combine sample texts with clean separation
  const combinedSamples = samplePapers
    .map((sp, idx) => `=== SAMPLE QUESTION PAPER ${idx + 1}: ${sp.title || sp.originalFilename} ===\n\n${sp.extractedText || '(No text extracted)'}`)
    .join('\n\n=========================================\n\n');

  // Truncate payload to safe limit (~25,000 chars) to prevent token overflow
  const boundedText = combinedSamples.slice(0, 30_000);

  const res = await chatCompletion({
    ...resolvedCfg,
    system: 'You are an examination pattern extraction engine. You extract structural exam blueprints from sample papers with mathematical precision. Always return a single valid JSON object.',
    messages: [
      {
        role: 'user',
        content: `${PATTERN_ANALYSIS_PROMPT}\n\nSubject / Module Context: ${documentTitle || 'Study Module'}\n\n<sample_papers>\n${boundedText}\n</sample_papers>`,
      },
    ],
    maxTokens: 8192,
    temperature: 0.2,
    json: true,
    meta: { userId: effectiveUserId, feature: 'model-paper-analysis', operationId: newOperationId() },
    reasoningEffort: 'low',
    signal,
    timeoutMs: 120_000,
  });

  const raw = res?.text ?? '';
  let parsed = null;
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    } else {
      parsed = JSON.parse(cleaned);
    }
  } catch (err) {
    logger.warn('Failed to parse AI pattern analysis JSON', { error: err.message, rawSnippet: raw.slice(0, 200) });
    throw new Error('AI pattern analyzer did not return valid JSON');
  }

  // Deterministically validate and reconcile mathematics
  const validation = validateAndReconcileBlueprint(parsed);
  if (!validation.isValid) {
    throw new Error(`Invalid blueprint structure: ${validation.errors.join('; ')}`);
  }

  return {
    blueprint: validation.sanitized,
    warnings: validation.warnings,
    rawAnalysis: parsed,
    ...validation.sanitized,
  };
}
//
