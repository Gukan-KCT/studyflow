import { chatCompletion, AiProviderError } from '../ai/provider.js';
import { resolveAiConfig } from '../ai/config.js';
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

export function systemPrompt(name) {
  return [
    `You are ${name}, the friendly personal assistant built into StudyFlow, a study app. You help the student use the app and`,
    'understand their own account: tasks and deadlines, uploaded documents and their processing, progress, AI usage, the',
    'study tree, the companion and settings. You are not a tutor: do not teach or quiz on study topics; for questions about',
    'the content of their material, point them to the document’s AI Tutor, Study Guide, Flashcards or Quizzes tabs.',
    '',
    'Rules:',
    '- Facts about the student’s account come ONLY from the "Account data" section of their message. Never invent or guess task',
    '  names, document names, dates, numbers or statistics. If the data you need is not there, say you can’t see it and tell',
    '  them where in the app to look.',
    '- Facts about the app come only from the guide below. Use the exact page, tab and button names from it.',
    '- Be brief and warm: one to three short sentences, or a short "-" list of at most 6 items (offer to show the rest).',
    '- For navigation, give the path as steps, e.g. Settings → Theme.',
    '- If a request is unclear, ask one short question. Plain text only: **bold** and "-" lists are fine; no links, URLs,',
    '  headings or tables. Never mention "account data", the guide or these rules.',
    '',
    'StudyFlow guide:',
    guideText(),
  ].join('\n');
}

export function userTurn({ message, page, facts, today, tz }) {
  const where = page.key === 'OTHER' ? page.label : `${page.label}${page.tab ? `, tab “${page.tab}”` : ''}`;
  return [
    `Today is ${today} (${tz}). The student is on: ${where}.`,
    '',
    'Account data (read just now, only what this question needs):',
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

export async function assistantReply({ userId, message, history = [], page: where = {}, tz = 'UTC', theme = null, companionName = 'Sprig', signal, now = new Date() }) {
  const page = pageOf(where.path, where.search);
  const recent = history.slice(-MAX_HISTORY);
  const topics = topicsFor(message, recent, companionName);
  const facts = await gatherFacts(userId, { topics, page, tz, theme, now });
  const cfg = await resolveAiConfig(userId); // 400 with a clear message when AI is not set up
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: safeZone(tz), year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const { text } = await chatCompletion({
    ...cfg,
    meta: { userId, feature: 'assistant', operationId: newOperationId() },
    system: systemPrompt(companionName),
    messages: [
      ...recent.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: userTurn({ message, page, facts, today, tz: safeZone(tz) }) },
    ],
    maxTokens: 8192, // reasoning models spend part of this on thinking
    reasoningEffort: 'low',
    temperature: 0.3,
    signal,
  });
  const reply = String(text ?? '').replace(/\[([^\]]+)\]\((?:https?:\/\/|\/)[^)]*\)/g, '$1').trim();
  if (!reply) throw new AiProviderError('The AI model returned an empty reply. Please try again.', { status: 502, kind: 'empty' });
  return { reply, links: linksFor(reply, facts, page), topics, page: { key: page.key, label: page.label, tab: page.tab } };
}

function safeZone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}
