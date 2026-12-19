import { prisma } from '../../lib/prisma.js';
import { companionFor } from '../game/catalog.js';
import { growthTotals } from '../game/growth.js';
import { addDays, daysBetween, dayKeyOf, levelFor, treeFor } from '../game/rules.js';

/**
 * The student's own data the companion assistant may talk about, read only for
 * the topics a question is about and always filtered by the signed-in user's
 * id. Each topic becomes a few short, plain lines for the model, with dates
 * already turned into "today", "in 3 days" or "2 days overdue".
 */

export const TOPICS = ['tasks', 'documents', 'progress', 'usage', 'companion', 'settings'];

const WORDS = {
  tasks: /\b(tasks?|to-?dos?|pending|deadlines?|due|overdue|schedule|priorit\w*|assignments?|work\s+on|unfinished)\b/i,
  documents: /\b(docs?|documents?|files?|pdfs?|docx|pptx?|uploads?|uploaded|library|materials?|notes|process(ed|ing)?|ocr|slides?|subjects?|folders?|model\s+papers?|study\s+guides?)\b/i,
  progress: /\b(progress|stats?|statistics|analytics|scores?|quiz(zes)?|flashcards?|cards?|decks?|reviews?|revis\w*|streak|accuracy|learning\s+activit(y|ies)|achievements?)\b/i,
  usage: /\b(usage|tokens?|costs?|spent|spend|spending|billing|quota|rate\s+limits?|api\s+(?:usage|calls?|requests?|limits?|spend|cost|billing)|ai\s+(?:usage|calls?|requests?|limits?|spend|cost))\b/i,
  companion: /\b(companion|level|xp|experience|evolv\w*|evolution|tree|milestones?|stage|coins?|quests?|missions?|leaf\s+sprite|grow(th|s|ing)?|rename|wardrobe|accessor(y|ies)|avatar)\b/i,
  settings: /\b(settings?|themes?|dark\s+mode|light\s+mode|colou?rs?|appearance|preferences?|my\s+account|account\s+settings?|ai\s+provider|ai\s+model|model\s+(?:id|profile|config|settings?)|api\s+key|saved\s+model|profile\s+settings?|customi[sz]\w*)\b/i,
};

const CONTEXTUAL = {
  tasks: [
    /\bwhat(?:'s|\s+is|\s+are)?\s+(?:due\s+)?(today|tomorrow|this\s+week|on\s+my\s+plate)\b/i,
    /\b(completed?|finished?)\s+(?:my\s+|any\s+|all\s+)?tasks?\b/i,
    /\bwhat\s+(?:do\s+i\s+have|is\s+left)\s+(?:to\s+do|today|tomorrow|this\s+week)\b/i,
  ],
  documents: [
    /\b(latest|newest|most\s+recent|recent)\s+(?:doc|document|file|pdf|upload|slide|note|material)s?\b/i,
    /\bwhich\s+(?:one|doc|document|file|pdf)\s+is\s+(?:the\s+)?(latest|newest|recent|ready|processing|failed)\b/i,
    /\bready\s+to\s+study\b/i,
  ],
  progress: [
    /\bhow\s+am\s+i\s+doing\b/i,
    /\bhow\s+(?:are|is)\s+my\s+(?:studies|studying|learning|scores?|reviews?|cards?|quizzes?)\b/i,
    /\b(completed?|finished?)\s+(?:my\s+|any\s+)?(?:quiz(zes)?|flashcards?|reviews?|decks?)\b/i,
  ],
  usage: [/\bhow\s+many\s+(?:ai\s+|api\s+)?requests?\b/i],
  settings: [
    /\b(change|switch|set|update)\b.*\b(theme|mode|provider|model|appearance|key)\b/i,
    /\b(?:theme|mode)\s+to\s+(?:dark|light)\b/i,
    /\b(?:which|what)\s+(?:ai\s+)?(?:provider|model|theme)\b/i,
  ],
};

const GREETING_ONLY = /^(hi+|hey+|hello+|yo+|greetings|good\s+(?:morning|afternoon|evening)|thanks?(?:\s+a\s+lot|\s+so\s+much)?|thank\s+you|ty|bye|goodbye|see\s+you|ok(?:ay)?|cool|great|nice|got\s+it|awesome|cheers)$/i;

function escapeRegex(value) {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPureSmallTalk(text, companionName = 'Sprig') {
  let cleaned = String(text ?? '').trim();
  if (companionName) {
    cleaned = cleaned.replace(new RegExp(`\\b${escapeRegex(companionName)}\\b`, 'gi'), '');
  }
  cleaned = cleaned.replace(/[!?.,;:'"()[\]{}…]+/g, ' ').replace(/\s+/g, ' ').trim();
  return !cleaned || GREETING_ONLY.test(cleaned);
}

/**
 * Which topics a message is about. Pure greetings/thanks load nothing.
 * Follow-ups without topic words walk backwards through recent user messages
 * so multi-turn chains keep the original topic until the student switches.
 */
export function topicsFor(message, history = [], companionName = 'Sprig') {
  if (isPureSmallTalk(message, companionName)) return [];

  const find = (text) => {
    const found = TOPICS.filter((t) => WORDS[t].test(text) || CONTEXTUAL[t]?.some((re) => re.test(text)));
    if (
      companionName &&
      !isPureSmallTalk(text, companionName) &&
      new RegExp(`\\b${escapeRegex(companionName)}\\b`, 'i').test(text)
    ) {
      found.push('companion');
    }
    if (/\bdashboard\b/i.test(text)) found.push('tasks', 'documents', 'progress');
    if (/\b(what should i|what do i|what next|work on next|start with)\b/i.test(text)) found.push('tasks', 'progress');
    return [...new Set(found)];
  };

  const current = find(message);
  if (current.length) return current;

  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m?.role !== 'user') continue;
    const prev = find(m.content);
    if (prev.length) return prev;
  }
  return [];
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

/** Exact UTC instant of local midnight for `dayKey` ("YYYY-MM-DD") in `tz` (DST-safe). */
function startOfDayUtc(dayKey, tz) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const offsetAt = (ms) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
  };
  const first = guess - offsetAt(guess);
  return new Date(guess - offsetAt(first));
}

async function tasks(userId, { tz, now, includeCompleted = true }) {
  const today = dayKeyOf(now, tz);
  const todayStart = startOfDayUtc(today, tz);
  const tomorrowStart = startOfDayUtc(addDays(today, 1), tz);
  const [pending, pendingCount, overdue, dueToday, doneCount, done] = await Promise.all([
    prisma.studyTask.findMany({
      where: { userId, status: 'PENDING' },
      orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      take: MAX_ITEMS,
      select: { title: true, priority: true, difficulty: true, category: true, dueAt: true },
    }),
    prisma.studyTask.count({ where: { userId, status: 'PENDING' } }),
    prisma.studyTask.count({ where: { userId, status: 'PENDING', dueAt: { lt: todayStart } } }),
    prisma.studyTask.count({ where: { userId, status: 'PENDING', dueAt: { gte: todayStart, lt: tomorrowStart } } }),
    prisma.studyTask.count({ where: { userId, status: 'COMPLETED' } }),
    includeCompleted
      ? prisma.studyTask.findMany({
          where: { userId, status: 'COMPLETED' }, orderBy: { completedAt: 'desc' }, take: 5,
          select: { title: true, completedAt: true },
        })
      : Promise.resolve([]),
  ]);
  const lines = [
    `Tasks: ${pendingCount} pending (${overdue} overdue, ${dueToday} due today), ${doneCount} completed in total.`,
    ...(pending.length ? ['Pending (soonest first):'] : []),
    ...pending.map((t) => `- “${t.title}”: ${when(t.dueAt, today, tz)}, ${t.priority.toLowerCase()} priority, ${t.difficulty.toLowerCase().replace('_', ' ')}`),
    ...(pendingCount > MAX_ITEMS ? [`- …and ${pendingCount - MAX_ITEMS} more (My Tree → My tasks)`] : []),
    ...(done.length ? ['Recently completed:', ...done.map((t) => `- “${t.title}” (${dayKeyOf(t.completedAt ?? now, tz)})`)] : []),
  ];
  return { lines, links: [{ label: 'My tasks', to: '/tree?tab=tasks' }] };
}

async function documents(userId, { tz }) {
  const [list, groups] = await Promise.all([
    prisma.document.findMany({
      where: { userId }, orderBy: { createdAt: 'desc' }, take: 25,
      select: { id: true, title: true, status: true, fileExt: true, pageCount: true, createdAt: true, subject: { select: { name: true } } },
    }),
    prisma.document.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
  ]);
  const byStatus = {};
  let total = 0;
  for (const d of groups) {
    byStatus[d.status] = d._count._all;
    total += d._count._all;
  }
  const counts = Object.entries(byStatus).map(([s, n]) => `${n} ${STATUS[s] ?? s.toLowerCase()}`).join(', ');
  const lines = [
    `Documents in the Library: ${total}${total ? ` (${counts})` : ''}.`,
    ...(list.length ? ['Newest first:'] : []),
    ...list.slice(0, MAX_ITEMS).map((d) => `- “${d.title}” (${d.fileExt.toUpperCase()}${d.pageCount ? `, ${d.pageCount}p` : ''}${d.subject ? `, ${d.subject.name}` : ''}): ${STATUS[d.status] ?? d.status}, ${dayKeyOf(d.createdAt, tz)}`),
    ...(total > MAX_ITEMS ? [`- …and ${total - MAX_ITEMS} more (Library)`] : []),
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
    `Flashcards: ${decks} deck${decks === 1 ? '' : 's'}, ${cards} cards, ${due} due; ${reviews7} reviews (7d), ${reviewsAll} total.`,
    `Quizzes: ${quizzes} made, ${attempts} attempts completed${avg != null ? `, last ${scored.length} avg ${avg}%` : ''}.`,
    ...recent.map((a) => `- “${a.quiz.title}”: ${a.score != null ? `${Math.round(a.score)}%` : 'being graded'} (${a.finishedAt?.toISOString().slice(0, 10) ?? 'unknown'})`),
  ];
  return { lines, links: [{ label: 'Progress', to: '/progress' }, ...(due ? [{ label: 'Review due cards', to: '/flashcards/due' }] : [])] };
}

async function resolveProviderLabel(userId, aiConfig) {
  if (aiConfig !== undefined) {
    return aiConfig?.provider ? `${aiConfig.provider}, model ${aiConfig.model}` : 'not set up yet';
  }
  const s = await prisma.settings.findUnique({ where: { userId }, select: { aiProvider: true, aiModel: true } });
  return s?.aiProvider ? `${s.aiProvider}, model ${s.aiModel}` : 'not set up yet';
}

async function usage(userId, { now, aiConfig }) {
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const where = { userId, createdAt: { gte: since } };
  const [sum, errors, byFeature, providerLabel] = await Promise.all([
    prisma.aiUsageLog.aggregate({ where, _count: { _all: true }, _sum: { totalTokens: true, costUsd: true } }),
    prisma.aiUsageLog.count({ where: { ...where, status: 'error' } }),
    prisma.aiUsageLog.groupBy({ by: ['feature'], where, _count: { _all: true }, orderBy: { _count: { feature: 'desc' } }, take: 3 }),
    resolveProviderLabel(userId, aiConfig),
  ]);
  const cost = sum._sum.costUsd;
  const lines = [
    `AI provider: ${providerLabel}.`,
    `Usage (30d): ${sum._count._all} requests (${errors} errors), ${sum._sum.totalTokens ?? 0} tokens${cost != null ? `, est. $${cost.toFixed(4)}` : ', cost n/a'}.`,
    ...(byFeature.length ? [`Top features: ${byFeature.map((f) => `${f.feature} (${f._count._all})`).join(', ')}.`] : []),
  ];
  return { lines, links: [{ label: 'Usage', to: '/usage' }] };
}

async function companion(userId, { gameProfile }) {
  const [profile, totals, pendingTasks] = await Promise.all([
    gameProfile !== undefined
      ? Promise.resolve(gameProfile)
      : prisma.gameProfile.findUnique({ where: { userId }, select: { xp: true, coins: true, companionName: true, companionEnabled: true } }),
    growthTotals(prisma, userId),
    prisma.studyTask.count({ where: { userId, status: 'PENDING' } }),
  ]);
  const p = profile ?? { xp: 0, coins: 0, companionName: 'Sprig', companionEnabled: true };
  const level = levelFor(p.xp);
  const form = companionFor(level.level);
  const tree = treeFor(totals.xp, totals);
  const lines = [
    `Companion: named ${p.companionName}, level ${level.level} (${p.xp} XP in total, ${level.into}/${level.needed} into level), form “${form.formName}”${form.next ? `, next “${form.next.name}” at L${form.next.level}` : ', max form'}. Next to tree: ${p.companionEnabled ? 'yes' : 'no'}.`,
    `Coins: ${p.coins}.`,
    `Tree: “${tree.name}”, ${totals.xp} growth XP${tree.milestone ? `, milestone ${tree.milestone.number} needs ${Math.ceil(tree.milestone.remaining)} XP` : ''}${tree.next ? `, next “${tree.next.name}”` : ', fully grown'}. Pending tasks: ${pendingTasks}.`,
  ];
  return { lines, links: [{ label: 'My Tree', to: '/tree' }] };
}

async function settings(userId, { theme, aiConfig }) {
  const providerLabel = await resolveProviderLabel(userId, aiConfig);
  const lines = [
    `Theme: ${theme?.name ? `${theme.name} (${theme.mode === 'light' ? 'light' : 'dark'})` : 'unknown'}.`,
    `AI provider: ${providerLabel}.`,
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
    `Made so far: guide ${d.studyGuide ? d.studyGuide.status.toLowerCase() : 'none'}, ${d._count.summaries} summaries, ${d._count.decks} decks, ${d._count.quizzes} quizzes, ${d._count.modelPapers} model papers.`,
  ];
}

const LOADERS = { tasks, documents, progress, usage, companion, settings };

/**
 * Read the data for `topics` (and the open document, if any) in parallel.
 * Reuses pre-fetched `aiConfig` and `gameProfile` when supplied by the route.
 */
export async function gatherFacts(
  userId,
  { topics, page, tz = 'UTC', theme = null, now = new Date(), aiConfig, gameProfile, includeCompletedTasks = true }
) {
  const zone = validZone(tz);
  const ctx = { tz: zone, now, theme, aiConfig, gameProfile, includeCompleted: includeCompletedTasks };
  const [results, open] = await Promise.all([
    Promise.all(topics.map((t) => LOADERS[t](userId, ctx))),
    page?.documentId ? openDocument(userId, page.documentId) : Promise.resolve(null),
  ]);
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
