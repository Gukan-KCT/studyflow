/**
 * What the guide says on each page. Everything is written here in advance:
 * the guide never asks an AI model anything.
 *
 * A step points at the element marked data-tour="<target>" and its id is the
 * same name. A step marked `optional` is left out when its element is not on the
 * page, because whether it shows depends on the student's own data.
 */

export const WELCOME = {
  id: 'welcome',
  text: 'Hey! Welcome to StudyFlow. I’m your little study companion. Let me show you around!',
};

const step = (target, text, extra) => ({ id: target, target, text, ...extra });

export const TOURS = {
  dashboard: {
    label: 'Dashboard',
    steps: [
      step('dash-header', 'This is your Dashboard, your study day at a glance. These buttons start a review or upload a new document.'),
      step('dash-overview', 'Cards due, your review streak, quiz average and documents. Click any of them for the details.'),
      step('dash-tasks', 'Your study tasks. Tick one off when you finish it, and your tree grows with you.'),
      step('dash-journey', 'Your learning journey shows what you’ve studied recently.'),
      step('dash-upnext', 'Up next suggests what to study, based on your own activity.'),
    ],
  },
  tree: {
    label: 'My Tree',
    steps: [
      step('tree-header', 'My Tree grows as you study. Your level, XP, streak and coins live up here.'),
      step('tree-tabs', 'These tabs hold your tasks, quests, focus sessions, achievements, statistics, leaderboard and collection.'),
      step('tree-panel', 'The open tab shows here. Finishing real study work is what earns XP.'),
    ],
  },
  library: {
    label: 'Library',
    steps: [
      step('library-subjects', 'Subjects are folders for your documents. Add one with the + button, then click a subject to filter.'),
      step('library-upload', 'Upload a PDF, Word, PowerPoint, text or image file here. StudyFlow reads it so you can study from it.'),
      step('library-docs', 'Your documents appear here. Open one to get summaries, flashcards, quizzes and a tutor.'),
    ],
  },
  document: {
    label: 'Document',
    steps: [
      step('doc-header', 'This document’s name, status and details. You can download or delete it from here.'),
      step('doc-tabs', 'These tabs turn it into study material. They unlock once the status says Ready.'),
      step('doc-body', 'The document itself shows here. Page links in tutor answers bring you back to this view.'),
    ],
  },
  'study-guide': {
    label: 'Study Guide',
    steps: [
      step('guide-header', 'A study guide organises the whole document into sections. Generate or regenerate it here.'),
      step('guide-body', 'Your guide appears here, with a contents list to jump between sections and questions to test yourself.'),
    ],
  },
  summaries: {
    label: 'Summaries',
    steps: [
      step('summary-kinds', 'Pick a compact summary for a quick refresher, or a detailed one for section-by-section notes.'),
    ],
  },
  flashcards: {
    label: 'Flashcards',
    steps: [
      step('flash-generate', 'Choose how many cards you want, then generate a deck from this document.'),
      step('flash-decks', 'Your decks land here. Open one to study it, edit cards or add your own.'),
    ],
  },
  quizzes: {
    label: 'Quizzes',
    steps: [
      step('quiz-generate', 'Choose how many questions you want, then generate a quiz from this document.'),
      step('quiz-list', 'Your quizzes appear here. Take one, share it with a link, or look back at your results.'),
    ],
  },
  'model-papers': {
    label: 'Model Papers',
    steps: [
      step('papers-samples', 'Start by uploading past question papers. StudyFlow learns their pattern but never copies their questions.'),
      step('papers-blueprint', 'The blueprint lists the sections, choices and marks it found. You can adjust every rule.'),
      step('papers-generated', 'Then generate model papers, with answers and marking schemes, from your own study material.'),
    ],
  },
  'ai-tutor': {
    label: 'AI Tutor',
    steps: [
      step('tutor-sessions', 'Your conversations are saved. Reopen an earlier one or start a new one here.'),
      step('tutor-messages', 'Answers come from this document and list the pages or slides they used. Click one to jump there.'),
      step('tutor-ask', 'Type your question here. Enter sends it; Shift+Enter starts a new line.'),
    ],
  },
  review: {
    label: 'Review',
    steps: [
      step('review-header', 'Review uses spaced repetition: cards come back just before you’d forget them. When some are due, start them all from here.'),
      step('review-decks', 'Or pick a single deck. The cards you find easy come back less often.'),
    ],
  },
  progress: {
    label: 'Progress',
    steps: [
      step('progress-stats', 'Your review streak, documents, flashcards and quiz average at a glance.'),
      step('progress-activity', 'How many flashcards you reviewed each day over the last two weeks.'),
      step('progress-attempts', 'Your latest quiz scores.'),
    ],
  },
  usage: {
    label: 'Usage',
    steps: [
      step('usage-filters', 'Pick a date range, or filter by provider, feature or status.'),
      step('usage-stats', 'Tokens, requests, successes and failures for the range you picked.'),
      step('usage-header', 'Need the raw records? Export them as a CSV file from here.'),
    ],
  },
  settings: {
    label: 'Settings',
    steps: [
      step('settings-active', 'This is the AI model behind every feature: summaries, quizzes, flashcards, guides, the tutor and grading.'),
      step('settings-models', 'Add your own providers and models here. Keys are stored encrypted and only a short hint is ever shown.'),
      step('settings-account', 'Your account details live here.'),
    ],
  },
};

/** Every page with a tour. Onboarding is complete once all of them are. */
export const TOUR_KEYS = Object.keys(TOURS);
