/* What Sprig does and when. Pure functions, so the rules can be tested without a screen. */

/** How long each action plays, in ms. The CSS reads the same number. */
export const ACTION_MS = {
  jump: 900, spin: 950, wave: 1900, wobble: 1000, stretch: 1900, look: 2400, hop: 700, nod: 650, dance: 1800,
  point: 4200, cheer: 2000, celebrate: 2900, evolve: 3400,
};

/**
 * Reactions to real events: a short action and maybe a line, then still again.
 * A higher priority goes first when several wait.
 */
export const REACTIONS = {
  evolve: { priority: 6, action: 'evolve', mood: 'joy', burst: 'leaf' },
  achievement: { priority: 5, action: 'celebrate', mood: 'joy', burst: 'confetti' },
  level: { priority: 5, action: 'celebrate', mood: 'joy', burst: 'star' },
  milestone: { priority: 4, action: 'celebrate', mood: 'excited', burst: 'star' },
  quiz: { priority: 3, action: 'cheer', mood: 'excited', burst: 'star', lines: ['Quiz finished! That took focus.', 'You did it! On to the next one.', 'Quiz done. I was cheering for you!'] },
  task: { priority: 3, action: 'cheer', mood: 'joy', burst: 'confetti', lines: ['Done! Nice work.', 'Ticked off. Well done!', 'One less thing to do!', 'Yes! You finished it.'] },
  xp: { priority: 2, action: 'hop', mood: 'excited', burst: 'star' },
  reply: { priority: 2, action: 'hop', mood: 'happy' },
  sent: { priority: 2, action: 'nod', mood: 'excited' },
  open: { priority: 1, action: 'wave', mood: 'joy' },
  free: { priority: 1, action: 'stretch', mood: 'relaxed', lines: ['Nothing left on your list. Time to relax!', 'All done. Enjoy the break!'] },
  study: { priority: 1, action: 'wave', mood: 'happy', lines: ['Need anything? Click me.', 'Questions about StudyFlow? Click me.', 'I can find your tasks and documents.'] },
  hello: { priority: 1, action: 'wave', mood: 'happy', lines: ['Hi! Click me if you need anything.', 'Hello again!', 'Hey! Ask me about your tasks.'] },
};

const NEWS_KIND = { stage: 'evolve', level: 'level', ach: 'achievement', milestone: 'milestone', mission: 'xp', growth: 'xp', xp: 'xp' };

/** Turn the good news between two overviews into reactions, at most one of each kind. */
export function reactionsFor(news, formChangedTo) {
  const out = new Map();
  for (const n of news) {
    const kind = NEWS_KIND[n.id.slice(0, n.id.indexOf('-'))];
    if (kind && !out.has(kind)) out.set(kind, { kind, text: n.title });
  }
  if (formChangedTo) {
    out.delete('level');
    out.set('evolve', { kind: 'evolve', text: `I grew into a ${formChangedTo.toLowerCase()}!` });
  }
  return [...out.values()];
}

/** Tasks that went from open to done between two lists. Nothing on the first look. */
export function finishedTasks(before, after) {
  if (!before || !after) return [];
  const open = new Set(before.filter((t) => t.status === 'PENDING').map((t) => t.id));
  return after.filter((t) => t.status === 'COMPLETED' && open.has(t.id));
}

export const moodFor = ({ tasks }) => (tasks && tasks.length > 0 && !tasks.some((t) => t.status === 'PENDING') ? 'relaxed' : 'happy');

/** Pages where the student reads or answers. */
export const isStudyPage = (path) => path === '/review' || /^\/(library|documents)\/[^/]+/.test(path);

const pick = (list, rng) => list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
/** A random entry that differs from the last one, so nothing repeats back to back. */
export const pickOther = (list, last, rng) => pick(list.length > 1 ? list.filter((x) => x !== last) : list, rng);

/* ── Size and place ──────────────────────────────────────────────────────── */

/** Sprig's size and its distance from the window edges, by window width. */
export function dockSize(width) {
  if (width < 768) return { size: 56, gap: 14 };
  if (width < 1024) return { size: 64, gap: 18 };
  return { size: 72, gap: 22 };
}

/** A press that moves less than this is a click (opens the chat); more is a drag. */
export const DRAG_THRESHOLD = 6;
export const isDrag = (dx, dy) => Math.hypot(dx, dy) > DRAG_THRESHOLD;

/**
 * Keep a drag inside the window. Offsets are px from the corner anchor
 * (negative = left / up), so the anchor itself is { x: 0, y: 0 }.
 */
export function clampOffset({ x, y }, view, { size, gap }, margin = 6) {
  const minX = -(view.w - size - gap - margin);
  const minY = -(view.h - size - gap - margin);
  const maxX = gap - margin;
  const maxY = gap - margin;
  return { x: Math.min(maxX, Math.max(Math.min(0, minX), x)), y: Math.min(maxY, Math.max(Math.min(0, minY), y)) };
}

/* Motion (floating, dragging, the way home) lives in motion.js. */

/* ── The page on screen ──────────────────────────────────────────────────── */

const PAGE_LABELS = [
  [/^\/(library|documents)\/[^/]+/, 'DOCUMENT', 'Document'],
  [/^\/library\/?$/, 'LIBRARY', 'Library'],
  [/^\/review\/?$/, 'REVIEW', 'Review'],
  [/^\/progress\/?$/, 'PROGRESS', 'Progress'],
  [/^\/usage\/?$/, 'USAGE', 'Usage'],
  [/^\/settings\/?$/, 'SETTINGS', 'Settings'],
  [/^\/tree\/?$/, 'TREE', 'My Tree'],
  [/^\/?$/, 'DASHBOARD', 'Dashboard'],
];

/** Which page a path is, for the chat's suggestions; the server has the full guide. */
export function pageKeyOf(pathname) {
  const hit = PAGE_LABELS.find(([re]) => re.test(pathname));
  return hit ? { key: hit[1], label: hit[2] } : { key: 'OTHER', label: 'StudyFlow' };
}

/** Questions to start with, the first one about the page on screen. */
export function suggestionsFor(pathname) {
  const first = {
    DOCUMENT: 'What can I do with this document?',
    LIBRARY: 'Are all my documents processed?',
    REVIEW: 'How does Review work?',
    PROGRESS: 'How am I doing?',
    USAGE: 'How much AI have I used this month?',
    SETTINGS: 'How do I change my theme?',
    TREE: 'How do I grow my tree?',
    DASHBOARD: 'What should I work on next?',
  }[pageKeyOf(pathname).key] ?? 'What can you help me with?';
  return [first, 'What are my pending tasks?', 'What documents have I uploaded?'].filter((q, i, all) => all.indexOf(q) === i);
}
