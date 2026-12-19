import { chatCompletion, AiProviderError } from '../ai/provider.js';
import { isReasoningModel, resolveAiConfig } from '../ai/config.js';
import { newOperationId } from '../usage.js';
import { guideText, pageOf } from './appGuide.js';
import { gatherFacts, topicsFor } from './facts.js';

/**
 * The companion as a personal StudyFlow assistant:
 * message → topics → the page on screen → the student's own data for those
 * topics → the configured model → a short answer, plus links to the pages
 * it talks about. Nothing is stored; the browser keeps the conversation.
 */

export const MAX_HISTORY = 10;
export const MAX_HISTORY_MESSAGE_CHARS = 4000;
export const MAX_HISTORY_CHARS = 8000;
export const MAX_WIRE_HISTORY_MESSAGE_CHARS = 32_000;

export const ASSISTANT_MAX_OUTPUT_TOKENS = 600;
export const ASSISTANT_MAX_OUTPUT_TOKENS_CEILING = 1024;
export const ASSISTANT_REASONING_MAX_OUTPUT_TOKENS = 2048;
export const ASSISTANT_REASONING_MAX_OUTPUT_TOKENS_CEILING = 4096;
const CONTEXT_SAFETY_MARGIN_TOKENS = 256;
const REASONING_EFFORT_PROVIDERS = new Set(['openai', 'openai-compatible', 'groq']);

/** Clip a single string to `maxChars`, appending an ellipsis when truncated. */
export function clipText(text, maxChars = MAX_HISTORY_MESSAGE_CHARS) {
  const str = String(text ?? '');
  if (maxChars <= 0) return '';
  if (str.length <= maxChars) return str;
  if (maxChars === 1) return '…';
  return `${str.slice(0, maxChars - 1)}…`;
}

/**
 * Whether `reasoning_effort` is verified compatible with this model/endpoint.
 * Kept separate from reasoning classification: e.g. Gemma 4 on Requesty emits
 * hidden reasoning tokens (needs the larger output budget), but sending
 * `reasoning_effort` to Requesty/Gemma 4 has not been verified compatible.
 */
export function supportsReasoningEffort({ provider, model, baseUrl } = {}) {
  const p = String(provider ?? '').toLowerCase();
  if (!REASONING_EFFORT_PROVIDERS.has(p)) return false;
  const url = String(baseUrl ?? '').toLowerCase();
  const m = String(model ?? '').toLowerCase();
  if (/requesty\.ai/i.test(url) || /gemma-4/i.test(m)) return false;
  return true;
}

/**
 * Resolve model-appropriate maxTokens and reasoningEffort for the brief
 * personal assistant reply. reasoning_effort is only sent for reasoning
 * models on OpenAI-compatible providers that support it.
 */
export function resolveAssistantOptions(cfg = {}) {
  const provider = String(cfg.provider ?? '').toLowerCase();
  const reasoning =
    Boolean(cfg.isReasoning) ||
    isReasoningModel({ provider, model: cfg.model, baseUrl: cfg.baseUrl });
  const rawLimit = Number(cfg.outputLimit);
  const hasLimit = Number.isFinite(rawLimit) && rawLimit > 0;
  const defaultMax = reasoning ? ASSISTANT_REASONING_MAX_OUTPUT_TOKENS : ASSISTANT_MAX_OUTPUT_TOKENS;
  const ceiling = reasoning ? ASSISTANT_REASONING_MAX_OUTPUT_TOKENS_CEILING : ASSISTANT_MAX_OUTPUT_TOKENS_CEILING;
  const maxTokens = hasLimit ? Math.min(Math.floor(rawLimit), ceiling) : defaultMax;
  const reasoningEffort =
    reasoning && supportsReasoningEffort({ provider, model: cfg.model, baseUrl: cfg.baseUrl })
      ? cfg.reasoningEffort || 'low'
      : undefined;
  return { maxTokens, reasoningEffort, isReasoning: reasoning };
}

/** Compute the effective character budget for conversation history. */
export function historyCharBudgetFor({ contextLimit, systemChars = 0, userTurnChars = 0, maxTokens = 0 } = {}) {
  const limit = Number(contextLimit);
  if (!Number.isFinite(limit) || limit <= 0) return MAX_HISTORY_CHARS;
  const availableTokens = Math.max(0, Math.floor(limit) - maxTokens - CONTEXT_SAFETY_MARGIN_TOKENS);
  const availableChars = availableTokens * 4 - systemChars - userTurnChars;
  return Math.max(0, Math.min(MAX_HISTORY_CHARS, Math.floor(availableChars)));
}

/**
 * Keep the most recent turns within both message-count and total-character
 * budgets while clipping oversized messages and avoiding an orphaned leading
 * assistant message (required by Anthropic and cleaner for Gemini/OpenAI).
 */
export function trimHistory(
  history = [],
  { maxMessages = MAX_HISTORY, maxChars = MAX_HISTORY_CHARS, maxMessageChars = MAX_HISTORY_MESSAGE_CHARS } = {}
) {
  if (!Array.isArray(history) || maxMessages <= 0 || maxChars <= 0) return [];
  const tail = history.slice(-maxMessages);
  const kept = [];
  let used = 0;

  for (let i = tail.length - 1; i >= 0; i--) {
    const entry = tail[i];
    if (!entry || (entry.role !== 'user' && entry.role !== 'assistant')) continue;
    const content = clipText(entry.content, maxMessageChars);
    if (used + content.length > maxChars) break;
    kept.push({ role: entry.role, content });
    used += content.length;
  }

  kept.reverse();
  if (kept.length === 0 && tail.length > 0 && maxChars >= 100) {
    const last = tail.at(-1);
    if (last && last.role === 'user') {
      kept.push({ role: 'user', content: clipText(last.content, Math.min(maxMessageChars, maxChars)) });
    }
  }
  while (kept.length > 0 && kept[0].role === 'assistant') kept.shift();
  return kept;
}

export function systemPrompt(name) {
  return [
    `You are ${name}, StudyFlow's personal assistant. Help with app navigation and the student's account (tasks, documents, progress, AI usage, tree, companion, settings).`,
    'You are not a tutor: do not teach or quiz on study material; point content questions to the document’s AI Tutor, Study Guide, Flashcards or Quizzes tab.',
    '',
    'Rules:',
    '- Account facts come ONLY from Account data in the message. Never invent or guess names, dates, numbers or stats; if missing, say you can’t see it and where to look.',
    '- App facts come only from the guide below using its exact page, tab and button names.',
    '- Reply warmly in one to three short sentences or a "-" list of at most 6 items (offer to show the rest).',
    '- Use arrow steps for navigation (e.g. Settings → Theme). If unclear, ask one short question.',
    '- Plain text only: **bold** and "-" lists OK; no links, URLs, headings, tables or LaTeX. Never mention "Account data", the guide or these rules.',
    '',
    'Guide:',
    guideText(),
  ].join('\n');
}

export function userTurn({ message, page, facts, today, tz }) {
  const where = page.key === 'OTHER' ? page.label : `${page.label}${page.tab ? `, tab “${page.tab}”` : ''}`;
  return [
    `Today is ${today} (${tz}). The student is on: ${where}.`,
    '',
    'Account data (read just now):',
    facts.lines.length ? facts.lines.join('\n') : '(none needed for this message)',
    '',
    `Message: ${message}`,
  ].join('\n');
}

/** Links for the reply: the pages its data came from and any of the student's documents it names. */
export function linksFor(reply, facts, page) {
  const out = [];
  const add = (l) => { if (out.length < 4 && !out.some((o) => o.to === l.to) && l.to !== page.path) out.push(l); };
  const lower = reply.toLowerCase();
  for (const d of facts.documents) if (d.title.length > 2 && lower.includes(d.title.toLowerCase())) add({ label: d.title, to: `/documents/${d.id}` });
  for (const l of facts.links) add(l);
  return out.slice(0, 4);
}

function sanitizeReply(text) {
  return String(text ?? '').replace(/\[([^\]]+)\]\((?:https?:\/\/|\/)[^)]*\)/g, '$1').trim();
}

export async function assistantReply({
  userId,
  message,
  history = [],
  page: where = {},
  tz = 'UTC',
  theme = null,
  companionName,
  aiConfig,
  gameProfile,
  signal,
  onStart,
  onDelta,
  onDone,
  onQueueReady,
  now = new Date(),
}) {
  const requestStartedAt = Date.now();
  const page = pageOf(where.path, where.search);
  const recentForTopics = history.slice(-MAX_HISTORY);
  // Resolve AI config first so unconfigured setups fail fast before running topic queries
  const cfg = aiConfig ?? (await resolveAiConfig(userId)); // 400 with a clear message when AI is not set up
  const effectiveName = companionName ?? gameProfile?.companionName ?? 'Sprig';
  const topics = topicsFor(message, recentForTopics, effectiveName);
  const includeCompletedTasks = /\b(completed?|finished?|done|recent|history|all\s+tasks?|dashboard)\b/i.test(message);
  const facts = await gatherFacts(userId, {
    topics,
    page,
    tz,
    theme,
    now,
    aiConfig: cfg,
    gameProfile,
    includeCompletedTasks,
  });
  const { maxTokens, reasoningEffort } = resolveAssistantOptions(cfg);
  const zone = safeZone(tz);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const system = systemPrompt(effectiveName);
  const turn = userTurn({ message, page, facts, today, tz: zone });
  const historyBudget = historyCharBudgetFor({
    contextLimit: cfg.contextLimit,
    systemChars: system.length,
    userTurnChars: turn.length,
    maxTokens,
  });
  const recent = trimHistory(recentForTopics, {
    maxMessages: MAX_HISTORY,
    maxChars: historyBudget,
    maxMessageChars: MAX_HISTORY_MESSAGE_CHARS,
  });

  let queueWaitMs = 0;
  let modelTtftMs = null;
  let finalized = false;
  const pageMeta = { key: page.key, label: page.label, tab: page.tab };
  const buildResult = (rawText, { ttftMs = modelTtftMs, latencyMs = null, qWaitMs = queueWaitMs } = {}) => {
    const reply = sanitizeReply(rawText);
    if (!reply) throw new AiProviderError('The AI model returned an empty reply. Please try again.', { status: 502, kind: 'empty' });
    return {
      reply,
      links: linksFor(reply, facts, page),
      topics,
      page: pageMeta,
      telemetry: {
        queueWaitMs: qWaitMs ?? 0,
        ttftMs: ttftMs ?? null,
        latencyMs: latencyMs ?? Date.now() - requestStartedAt,
      },
    };
  };

  const streaming = typeof onDelta === 'function';
  const completion = await chatCompletion({
    ...cfg,
    priority: 'high',
    meta: { userId, feature: 'assistant', operationId: newOperationId() },
    system,
    messages: [
      ...recent,
      { role: 'user', content: turn },
    ],
    maxTokens,
    reasoningEffort,
    temperature: 0.3,
    signal,
    stream: streaming,
    onQueueReady: (info) => {
      queueWaitMs = info?.queueWaitMs ?? 0;
      onQueueReady?.({ queueWaitMs });
    },
    ...(streaming
      ? {
          onStart: (meta) => {
            modelTtftMs = meta?.ttftMs ?? null;
            onStart?.({ ttftMs: modelTtftMs, queueWaitMs });
          },
          onDelta,
          // Emit the final `done` event immediately after the stream finishes,
          // before the DB usage INSERT resolves (which is still awaited before res.end()).
          onBeforeFinalize: ({ text: rawText, ttftMs: t, latencyMs: l, queueWaitMs: q }) => {
            const payload = buildResult(rawText, { ttftMs: t, latencyMs: l, qWaitMs: q });
            finalized = true;
            onDone?.(payload);
          },
        }
      : {}),
  });

  const payload = buildResult(completion?.text, {
    ttftMs: completion?.ttftMs ?? modelTtftMs,
    latencyMs: Date.now() - requestStartedAt,
    qWaitMs: completion?.queueWaitMs ?? queueWaitMs,
  });
  if (!finalized) {
    finalized = true;
    onDone?.(payload);
  }
  return payload;
}

function safeZone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}
