import { normalizeTab } from '../../documentTabs.js';

/** Which tour belongs to the page in the address bar. Pure, so it is easy to test. */

const PAGES = {
  '/': 'dashboard',
  '/tree': 'tree',
  '/library': 'library',
  '/review': 'review',
  '/progress': 'progress',
  '/usage': 'usage',
  '/settings': 'settings',
};

// The document page's own tabs, as DocumentPage names them in ?tab=
const DOCUMENT_TABS = {
  content: 'document',
  guide: 'study-guide',
  summary: 'summaries',
  flashcards: 'flashcards',
  quiz: 'quizzes',
  'model-papers': 'model-papers',
  tutor: 'ai-tutor',
};

export function tourTabFor(pathname, search = '') {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (PAGES[path]) return PAGES[path];
  if (/^\/(library|documents)\/[^/]+$/.test(path)) {
    return DOCUMENT_TABS[normalizeTab(new URLSearchParams(search).get('tab'))] ?? null;
  }
  return null;
}
