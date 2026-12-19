/**
 * What StudyFlow is made of, for the companion assistant: every page, its tabs
 * and what can be done there, plus how-tos for common requests. This is the one
 * place the assistant learns about the app, so keep it in step with the client
 * (client/src/App.jsx routes, page tabs and labels).
 */

export const PAGES = [
  {
    key: 'DASHBOARD', label: 'Dashboard', path: '/', match: /^\/?$/,
    about: 'Overview: quick actions (Progress, Start review, Upload document), stats (cards due, review streak, quiz average, documents), Learning journey timeline (filtered), Review activity chart, Study tasks panel, “Up next”.',
  },
  {
    key: 'TREE', label: 'My Tree', path: '/tree', match: /^\/tree\/?$/,
    about: 'Gamified tree (grows only from completed tasks; reviews, quizzes & focus earn XP/coins). Tabs: My tree (stage, milestones, companion), My tasks (add/edit/complete), Quests (daily/weekly missions, boss), Focus (timer), Achievements, Statistics, Leaderboard (opt-in, nickname only), Collection (species/backgrounds/accessories with coins; Companion: Name, Save, “Show next to my tree”, “Keep … in the corner of every page”).',
    tabs: { tree: 'My tree', tasks: 'My tasks', quests: 'Quests', focus: 'Focus', achievements: 'Achievements', stats: 'Statistics', leaderboard: 'Leaderboard', collection: 'Collection' },
  },
  {
    key: 'LIBRARY', label: 'Library', path: '/library', match: /^\/library\/?$/,
    about: 'All uploads with status, grouped by Subjects sidebar (add/rename/delete). Upload button: PDF, DOCX, PPTX, TXT, MD, PNG, JPG, WEBP. Open or delete docs.',
  },
  {
    key: 'DOCUMENT', label: 'Document', path: '/documents/:id', match: /^\/(?:library|documents)\/[^/]+\/?$/,
    about: 'One doc. Tabs (unlock when Ready): Document, Study Guide, Summaries, Flashcards (Study deck; ratings Again/Hard/Known/Easy), Quizzes, Model Papers, AI Tutor (doc content Q&A). Statuses: Queued, Processing, Ready, Needs OCR, Failed (reprocess).',
    tabs: { content: 'Document', guide: 'Study Guide', summary: 'Summaries', flashcards: 'Flashcards', quiz: 'Quizzes', 'model-papers': 'Model Papers', tutor: 'AI Tutor' },
  },
  {
    key: 'PROGRESS', label: 'Progress', path: '/progress', match: /^\/progress\/?$/,
    about: 'Stats (documents, decks, cards, quizzes, cards due, review streak), 14-day Review activity chart, Recent quiz attempts.',
  },
  {
    key: 'USAGE', label: 'Usage', path: '/usage', match: /^\/usage\/?$/,
    about: 'AI usage: requests, errors, tokens, latency, estimated cost, Daily usage chart, By provider/model/feature, Request history (CSV export). No StudyFlow quota; limits come from provider.',
  },
  {
    key: 'SETTINGS', label: 'Settings', path: '/settings', match: /^\/settings\/?$/,
    about: 'Active AI Model (provider, model, encrypted key hint, Test connection), Saved model profiles, Theme (6 dark, 4 light, saved in browser), Account, Security & Background Jobs.',
  },
];

export const HOW_TO = [
  'Upload: Library → Upload (or Dashboard → Upload document); processes automatically.',
  'Theme: Settings → Theme (applies immediately).',
  'Companion: My Tree → Collection → Companion → Name → Save / visibility switches.',
  'Tasks: Dashboard → Study tasks or My Tree → My tasks.',
  'Flashcards: doc → Flashcards → Study deck (Dashboard → Start review opens most due).',
  'Quizzes: doc → Quizzes; scores in Progress → Recent quiz attempts.',
  'Doc content Q&A: doc → AI Tutor.',
  'AI setup & spend: Settings → Active AI Model → Test connection; check Usage.',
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
    'Pages (left sidebar: Dashboard, My Tree, Library, Progress, Usage, Settings):',
    ...PAGES.map((p) => `- ${p.label} (${p.path}): ${p.about}`),
    '',
    'How to:',
    ...HOW_TO.map((h) => `- ${h}`),
  ].join('\n');
}
