/** The document page's tabs as ?tab= names them, with the spellings links also use. */
const TAB_ALIASES = {
  quizzes: 'quiz',
  flashcard: 'flashcards',
  cards: 'flashcards',
  summaries: 'summary',
  documents: 'content',
  document: 'content',
  'model-paper': 'model-papers',
  modelpapers: 'model-papers',
  papers: 'model-papers',
  paper: 'model-papers',
  model_papers: 'model-papers',
};

export function normalizeTab(raw) {
  if (!raw) return 'content';
  const lower = raw.toLowerCase();
  return TAB_ALIASES[lower] || lower;
}
