import { prisma } from '../../lib/prisma.js';
import { companionFor } from '../game/catalog.js';
import { growthTotals } from '../game/growth.js';
import { daysBetween, dayKeyOf, levelFor, treeFor } from '../game/rules.js';

/**
 * The student's own data the companion assistant may talk about, read only for
 * the topics a question is about and always filtered by the signed-in user's
 * id. Each topic becomes a few short, plain lines for the model, with dates
 * already turned into "today", "in 3 days" or "2 days overdue".
 */

export const TOPICS = ['tasks', 'documents', 'progress', 'usage', 'companion', 'settings'];

const WORDS = {
  tasks: /\b(task|tasks|to-?dos?|pending|deadlines?|due|overdue|complete[ds]?|finish(ed)?|work on|next|today|tomorrow|this week|schedule|plan|priorit\w*)\b/i,
  documents: /\b(docs?|documents?|files?|pdfs?|uploads?|uploaded|library|materials?|notes|process(ed|ing)?|ready|ocr|slides?|subjects?|folders?|latest|newest|recent)\b/i,
  progress: /\b(progress|stats?|statistics|analytics|scores?|quiz(zes)?|flashcards?|cards?|decks?|reviews?|revis\w*|streak|accuracy|activit(y|ies)|done|completed|achievements?|dashboard|doing)\b/i,
  usage: /\b(usage|tokens?|costs?|spent|spend|requests?|limits?|quota|api|calls?)\b/i,
  companion: /\b(sprig|companion|level|xp|experience|evolv\w*|evolution|tree|milestones?|stage|coins?|quests?|missions?|leaf sprite|grow(th|s|ing)?|rename)\b/i,
  settings: /\b(settings?|theme|dark|light|colou?rs?|appearance|preferences?|account|provider|model|key|customi[sz]\w*)\b/i,
};

/**
 * Which topics a message is about. A follow-up without topic words ("show me
 * their names", "and the second one?") keeps the topics of the previous
 * question, so the conversation can continue.
 */
export function topicsFor(message, history = [], companionName = 'Sprig') {
  const find = (text) => {
    const found = TOPICS.filter((t) => WORDS[t].test(text));
    if (companionName && new RegExp(`\\b${companionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) found.push('companion');
    if (/\bdashboard\b/i.test(text)) found.push('tasks', 'documents');
    if (/\b(what should i|what do i|what next|work on next|start with)\b/i.test(text)) found.push('tasks', 'progress');
    return [...new Set(found)];
  };
  const now = find(message);
  if (now.length) return now;
  const lastUser = [...history].reverse().find((m) => m.role === 'user');
  return lastUser ? find(lastUser.content) : [];
}

const MAX_ITEMS = 15;
const STATUS = { PENDING: 'queued', PROCESSING: 'processing', READY: 'ready', NEEDS_OCR: 'needs OCR (scanned, no text)', FAILED: 'failed' };

function when(date, today, tz) {
  if (!date) return 'no due date';
  const key = dayKeyOf(date, tz);
  const d = daysBetween(today, key);
  if (d === 0) return `due today (${key})`;
  if (d === 1) return `due tomorrow (${key})`;
  if (d > 1) return `due in ${d} days (${key})`;
  return `${-d} day${d === -1 ? '' : 's'} overdue (was due ${key})`;
}

async function tasks(userId, { tz, now }) {
  const today = dayKeyOf(now, tz);
  const [pending, done, doneCount] = await Promise.all([
    prisma.studyTask.findMany({
      where: { userId, status: 'PENDING' },
      orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      select: { title: true, priority: true, difficulty: true, category: true, dueAt: true },
    }),
    prisma.studyTask.findMany({
      where: { userId, status: 'COMPLETED' }, orderBy: { completedAt: 'desc' }, take: 5,
      select: { title: true, completedAt: true },
    }),
    prisma.studyTask.count({ where: { userId, status: 'COMPLETED' } }),
  ]);
  const overdue = pending.filter((t) => t.dueAt && dayKeyOf(t.dueAt, tz) < today).length;
  const dueToday = pending.filter((t) => t.dueAt && dayKeyOf(t.dueAt, tz) === today).length;
  const lines = [
    `Tasks: ${pending.length} pending (${overdue} overdue, ${dueToday} due today), ${doneCount} completed in total.`,
    ...(pending.length ? ['Pending tasks, soonest due first:'] : []),
    ...pending.slice(0, MAX_ITEMS).map((t) => `- “${t.title}”: ${when(t.dueAt, today, tz)}, ${t.priority.toLowerCase()} priority, ${t.difficulty.toLowerCase().replace('_', ' ')}`),
    ...(pending.length > MAX_ITEMS ? [`- …and ${pending.length - MAX_ITEMS} more (all are in My Tree → My tasks)`] : []),
    ...(done.length ? ['Recently completed:', ...done.map((t) => `- “${t.title}” on ${dayKeyOf(t.completedAt ?? now, tz)}`)] : []),
  ];
  return { lines, links: [{ label: 'My tasks', to: '/tree?tab=tasks' }] };
}

async function documents(userId, { tz }) {
  const [list, total] = await Promise.all([
    prisma.document.findMany({
      where: { userId }, orderBy: { createdAt: 'desc' }, take: 25,
      select: { id: true, title: true, status: true, fileExt: true, pageCount: true, createdAt: true, subject: { select: { name: true } } },
    }),
    prisma.document.count({ where: { userId } }),
  ]);
  const byStatus = {};
  for (const d of await prisma.document.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } })) byStatus[d.status] = d._count._all;
  const counts = Object.entries(byStatus).map(([s, n]) => `${n} ${STATUS[s] ?? s.toLowerCase()}`).join(', ');
  const lines = [
    `Documents in the Library: ${total}${total ? ` (${counts})` : ''}.`,
    ...(list.length ? ['Newest first:'] : []),
    ...list.slice(0, MAX_ITEMS).map((d) => `- “${d.title}” (${d.fileExt.toUpperCase()}${d.pageCount ? `, ${d.pageCount} pages` : ''}${d.subject ? `, subject ${d.subject.name}` : ''}): ${STATUS[d.status] ?? d.status}, uploaded ${dayKeyOf(d.createdAt, tz)}`),
    ...(total > MAX_ITEMS ? [`- …and ${total - MAX_ITEMS} more in the Library`] : []),
  ];
  return { lines, links: [{ label: 'Library', to: '/library' }], documents: list.map((d) => ({ id: d.id, title: d.title })) };
}

async function progress(userId, { now }) {
  const week = new Date(now.getTime() - 7 * 86_400_000);
  const [decks, cards, due, quizzes, attempts, recent, reviews7, reviewsAll] = await Promise.all([
    prisma.deck.count({ where: { userId } }),
    prisma.flashcard.count({ where: { userId } }),
    prisma.flashcard.count({ where: { userId, dueAt: { lte: now } } }),
    prisma.quiz.count({ where: { userId } }),
    prisma.quizAttempt.count({ where: { userId, status: 'COMPLETED' } }),
    prisma.quizAttempt.findMany({
      where: { userId, status: 'COMPLETED' }, orderBy: { finishedAt: 'desc' }, take: 5,
      select: { score: true, finishedAt: true, quiz: { select: { title: true } } },
    }),
    prisma.reviewLog.count({ where: { userId, reviewedAt: { gte: week } } }),
    prisma.reviewLog.count({ where: { userId } }),
  ]);
  const scored = recent.filter((a) => a.score != null);
  const avg = scored.length ? Math.round(scored.reduce((s, a) => s + a.score, 0) / scored.length) : null;
  const lines = [
    `Flashcards: ${decks} deck${decks === 1 ? '' : 's'}, ${cards} cards, ${due} due for review now; ${reviews7} reviews in the last 7 days, ${reviewsAll} in total.`,
    `Quizzes: ${quizzes} made, ${attempts} attempts completed${avg != null ? `, average of the last ${scored.length}: ${avg}%` : ''}.`,
    ...recent.map((a) => `- “${a.quiz.title}”: ${a.score != null ? `${Math.round(a.score)}%` : 'being graded'} on ${a.finishedAt?.toISOString().slice(0, 10) ?? 'unknown date'}`),
  ];
  return { lines, links: [{ label: 'Progress', to: '/progress' }, ...(due ? [{ label: 'Review due cards', to: '/flashcards/due' }] : [])] };
}

async function usage(userId, { now }) {
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const where = { userId, createdAt: { gte: since } };
  const [sum, errors, byFeature, settings] = await Promise.all([
    prisma.aiUsageLog.aggregate({ where, _count: { _all: true }, _sum: { totalTokens: true, costUsd: true } }),
    prisma.aiUsageLog.count({ where: { ...where, status: 'error' } }),
    prisma.aiUsageLog.groupBy({ by: ['feature'], where, _count: { _all: true }, orderBy: { _count: { feature: 'desc' } }, take: 3 }),
    prisma.settings.findUnique({ where: { userId }, select: { aiProvider: true, aiModel: true } }),
  ]);
  const cost = sum._sum.costUsd;
  const lines = [
    `AI provider: ${settings?.aiProvider ? `${settings.aiProvider}, model ${settings.aiModel}` : 'not set up yet'}.`,
    `AI usage in the last 30 days: ${sum._count._all} requests (${errors} errors), ${sum._sum.totalTokens ?? 0} tokens${cost != null ? `, estimated cost $${cost.toFixed(4)}` : ', cost not available'}.`,
    ...(byFeature.length ? [`Most used for: ${byFeature.map((f) => `${f.feature} (${f._count._all})`).join(', ')}.`] : []),
    'StudyFlow sets no usage quota; rate limits and billing come from the AI provider.',
  ];
  return { lines, links: [{ label: 'Usage', to: '/usage' }] };
}

async function companion(userId) {
  const [profile, totals, pendingTasks] = await Promise.all([
    prisma.gameProfile.findUnique({ where: { userId }, select: { xp: true, coins: true, companionName: true, companionEnabled: true } }),
    growthTotals(prisma, userId),
    prisma.studyTask.count({ where: { userId, status: 'PENDING' } }),
  ]);
  const p = profile ?? { xp: 0, coins: 0, companionName: 'Sprig', companionEnabled: true };
  const level = levelFor(p.xp);
  const form = companionFor(level.level);
  const tree = treeFor(totals.xp, totals);
  const lines = [
    `Companion: named ${p.companionName}, level ${level.level} (${p.xp} XP in total, ${level.into} of ${level.needed} XP into this level), form “${form.formName}”${form.next ? `, becomes “${form.next.name}” at level ${form.next.level}` : ', fully evolved'}. Shown next to the tree: ${p.companionEnabled ? 'yes' : 'no'}.`,
    `Coins: ${p.coins}.`,
    `Tree: stage “${tree.name}”, ${totals.xp} growth XP from completed tasks${tree.milestone ? `, milestone ${tree.milestone.number} needs ${Math.ceil(tree.milestone.remaining)} more growth XP` : ''}${tree.next ? `, next stage “${tree.next.name}”` : ', fully grown'}. Pending tasks that can grow it: ${pendingTasks}.`,
  ];
  return { lines, links: [{ label: 'My Tree', to: '/tree' }] };
}

async function settings(userId, { theme }) {
  const s = await prisma.settings.findUnique({ where: { userId }, select: { aiProvider: true, aiModel: true } });
  const lines = [
    `Current theme: ${theme?.name ? `${theme.name} (${theme.mode === 'light' ? 'light' : 'dark'})` : 'unknown'}.`,
    `AI provider: ${s?.aiProvider ? `${s.aiProvider}, model ${s.aiModel}` : 'not set up yet'}.`,
  ];
  return { lines, links: [{ label: 'Settings', to: '/settings' }] };
}

/** The document open on screen, if it is the student’s own. */
async function openDocument(userId, documentId) {
  if (!/^[0-9a-f-]{36}$/i.test(documentId ?? '')) return null;
  const d = await prisma.document.findFirst({
    where: { id: documentId, userId },
    select: {
      title: true, status: true, fileExt: true, pageCount: true, errorMessage: true, createdAt: true,
      subject: { select: { name: true } }, studyGuide: { select: { status: true } },
      _count: { select: { summaries: true, decks: true, quizzes: true, modelPapers: true } },
    },
  });
  if (!d) return null;
  return [
    `Open document: “${d.title}” (${d.fileExt.toUpperCase()}${d.pageCount ? `, ${d.pageCount} pages` : ''}${d.subject ? `, subject ${d.subject.name}` : ''}), status ${STATUS[d.status] ?? d.status}${d.status === 'FAILED' && d.errorMessage ? ` (${d.errorMessage.slice(0, 160)})` : ''}.`,
    `Made from it so far: study guide ${d.studyGuide ? d.studyGuide.status.toLowerCase() : 'not generated'}, ${d._count.summaries} summaries, ${d._count.decks} flashcard decks, ${d._count.quizzes} quizzes, ${d._count.modelPapers} model papers.`,
  ];
}

const LOADERS = { tasks, documents, progress, usage, companion, settings };

/**
 * Read the data for `topics` (and the open document, if any). Returns the
 * lines for the model, links to the pages they come from, and the student's
 * documents (to link any the reply names).
 */
export async function gatherFacts(userId, { topics, page, tz = 'UTC', theme = null, now = new Date() }) {
  const zone = validZone(tz);
  const results = await Promise.all(topics.map((t) => LOADERS[t](userId, { tz: zone, now, theme })));
  const open = page?.documentId ? await openDocument(userId, page.documentId) : null;
  return {
    lines: [...(open ?? []), ...results.flatMap((r) => r.lines)],
    links: results.flatMap((r) => r.links),
    documents: results.flatMap((r) => r.documents ?? []),
  };
}

function validZone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}
