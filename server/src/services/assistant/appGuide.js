/**
 * What StudyFlow is made of, for the companion assistant: every page, its tabs
 * and what can be done there, plus how-tos for common requests. This is the one
 * place the assistant learns about the app, so keep it in step with the client
 * (client/src/App.jsx routes, page tabs and labels).
 */

export const PAGES = [
  {
    key: 'DASHBOARD', label: 'Dashboard', path: '/', match: /^\/?$/,
    about: 'Overview of the student’s studies: greeting and quick actions (Progress, Start review, Upload document), '
      + 'stat cards (cards due for review, review streak, quiz average, documents), a Learning journey timeline of recent '
      + 'activity with filters, a Review activity chart, a Study tasks panel to add and tick off tasks, and “Up next” suggestions.',
  },
  {
    key: 'TREE', label: 'My Tree', path: '/tree', match: /^\/tree\/?$/,
    about: 'Gamified study tree. It grows only from completed tasks; reviews, quizzes and focus sessions earn XP for the level. '
      + 'Tabs: My tree (the tree, its stage and milestones, the companion), My tasks (add, edit and complete tasks), Quests '
      + '(daily and weekly missions, boss challenges), Focus (focus timer sessions), Achievements, Statistics, Leaderboard '
      + '(opt-in, nickname only) and Collection (tree species, backgrounds and accessories bought with coins, and the Companion '
      + 'settings: name, “Show next to my tree”, “Keep in the corner of every page”).',
    tabs: { tree: 'My tree', tasks: 'My tasks', quests: 'Quests', focus: 'Focus', achievements: 'Achievements', stats: 'Statistics', leaderboard: 'Leaderboard', collection: 'Collection' },
  },
  {
    key: 'LIBRARY', label: 'Library', path: '/library', match: /^\/library\/?$/,
    about: 'All uploaded documents with their processing status, grouped by subject folders in the Subjects sidebar '
      + '(add, rename or delete subjects). Upload new files with the Upload button: PDF, DOCX, PPTX, TXT, MD, PNG, JPG or WEBP. '
      + 'Open a document to study it, or delete it.',
  },
  {
    key: 'DOCUMENT', label: 'Document', path: '/documents/:id', match: /^\/(?:library|documents)\/[^/]+\/?$/,
    about: 'One document. Tabs: Document (the file itself), Study Guide, Summaries, Flashcards, Quizzes, Model Papers and '
      + 'AI Tutor (questions answered from this document). The study tabs open once processing is Ready. '
      + 'Statuses: Queued, Processing, Ready, Needs OCR (scanned file without text), Failed (can be reprocessed).',
    tabs: { content: 'Document', guide: 'Study Guide', summary: 'Summaries', flashcards: 'Flashcards', quiz: 'Quizzes', 'model-papers': 'Model Papers', tutor: 'AI Tutor' },
  },
  {
    key: 'REVIEW', label: 'Review', path: '/review', match: /^\/review\/?$/,
    about: 'Spaced-repetition review of flashcard decks: cards that are due come up, the student rates each one '
      + '(Again, Hard, Good, Easy) and the next review date adapts. Decks are made from a document’s Flashcards tab.',
  },
  {
    key: 'PROGRESS', label: 'Progress', path: '/progress', match: /^\/progress\/?$/,
    about: 'Learning statistics: documents, decks, cards and quizzes, cards due, review streak, a 14-day Review activity chart '
      + 'and Recent quiz attempts with scores.',
  },
  {
    key: 'USAGE', label: 'Usage', path: '/usage', match: /^\/usage\/?$/,
    about: 'AI usage of the student’s own provider: requests, errors, tokens, latency and estimated cost, Daily usage chart, '
      + 'breakdowns By provider, By model and By feature, and a filterable Request history with CSV export. '
      + 'StudyFlow sets no quota of its own; limits come from the AI provider.',
  },
  {
    key: 'SETTINGS', label: 'Settings', path: '/settings', match: /^\/settings\/?$/,
    about: 'Active AI Model (provider, model and API key; keys are stored encrypted and only a hint is shown; Test connection), '
      + 'Saved model profiles, Theme (6 dark and 4 light themes, saved in this browser), Account, and Security & Background Jobs.',
  },
];

export const HOW_TO = [
  'Upload a document: Library → Upload (or Dashboard → Upload document), choose the file; it is processed automatically.',
  'Change the theme: Settings → Theme, pick one of the dark or light themes. It applies at once.',
  'Rename the companion: My Tree → Collection → Companion → Name, then Save.',
  'Hide or show the companion: My Tree → Collection → Companion → “Keep … in the corner of every page” / “Show … next to my tree”.',
  'Add or complete a task: Dashboard → Study tasks, or My Tree → My tasks. Only completed tasks grow the tree.',
  'Review flashcards: Review (or Dashboard → Start review). Make a deck first from a document’s Flashcards tab.',
  'Take a quiz: open a document → Quizzes. Results show in Progress → Recent quiz attempts.',
  'Ask questions about a document’s content: open the document → AI Tutor.',
  'Set up AI: Settings → Active AI Model, choose a provider, model and API key, then Test connection.',
  'Check AI usage and cost: Usage.',
  'Earn XP and coins: complete tasks, review cards, finish quizzes and focus sessions; spend coins in My Tree → Collection.',
];

/** The page a path belongs to, with the open tab where the page has tabs. */
export function pageOf(path = '/', search = '') {
  const clean = String(path).split(/[?#]/)[0] || '/';
  const page = PAGES.find((p) => p.match.test(clean));
  if (!page) return { key: 'OTHER', label: 'another StudyFlow page', path: clean, tab: null };
  const tabKey = new URLSearchParams(search).get('tab');
  const tab = page.tabs ? (page.tabs[tabKey] ?? Object.values(page.tabs)[0]) : null;
  const documentId = page.key === 'DOCUMENT' ? clean.split('/').filter(Boolean)[1] : null;
  return { key: page.key, label: page.label, path: clean, tab, documentId };
}

/** The guide as compact text for the model. */
export function guideText() {
  return [
    'Pages (left sidebar: Dashboard, My Tree, Library, Review, Progress, Usage, Settings):',
    ...PAGES.map((p) => `- ${p.label} (${p.path}): ${p.about}`),
    '',
    'How to:',
    ...HOW_TO.map((h) => `- ${h}`),
  ].join('\n');
}
