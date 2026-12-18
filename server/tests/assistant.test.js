import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/prisma.js', () => ({ prisma: {} }));
vi.mock('../src/services/ai/config.js', () => ({ resolveAiConfig: vi.fn() }));

const { HOW_TO, PAGES, guideText, pageOf } = await import('../src/services/assistant/appGuide.js');
const { TOPICS, topicsFor } = await import('../src/services/assistant/facts.js');
const { linksFor, systemPrompt, userTurn } = await import('../src/services/assistant/assistant.js');

describe('Companion assistant — understanding the question', () => {
  it.each([
    ['What are my pending tasks?', ['tasks']],
    ['anything overdue?', ['tasks']],
    ['which deadline is closest', ['tasks']],
    ['How many documents have I uploaded?', ['documents']],
    ['is my pdf still processing', ['documents']],
    ['How am I doing on quizzes?', ['progress']],
    ['how many tokens did I spend', ['usage']],
    ['what level is my companion', ['companion']],
    ['how do I change the theme to dark', ['settings']],
    ['What should I work on next?', ['tasks', 'progress']],
    ['summarise my dashboard', ['progress', 'tasks', 'documents']],
  ])('“%s” is about %j', (q, topics) => {
    expect(topicsFor(q).sort()).toEqual([...topics].sort());
  });

  it('recognises the companion by its custom name', () => {
    expect(topicsFor('hey Pip, how are you', [], 'Pip')).toEqual(['companion']);
    expect(topicsFor('hey Pip', [], 'Sprig')).toEqual([]);
    expect(topicsFor('what does (x) do', [], 'a.b(')).toEqual([]); // a strange name never breaks the pattern
  });

  it('keeps the topic for a follow-up without topic words, and needs nothing for small talk', () => {
    const history = [{ role: 'user', content: 'What are my pending tasks?' }, { role: 'assistant', content: 'You have 2.' }];
    expect(topicsFor('which one first?', history)).toEqual(['tasks']);
    expect(topicsFor('and the documents?', history)).toEqual(['documents']);
    expect(topicsFor('hello!')).toEqual([]);
    expect(TOPICS).toHaveLength(6);
  });
});

describe('Companion assistant — the app guide', () => {
  it('knows every page and tab, from the route on screen', () => {
    expect(pageOf('/', '')).toMatchObject({ key: 'DASHBOARD' });
    expect(pageOf('/tree', '?tab=tasks')).toMatchObject({ key: 'TREE', tab: 'My tasks' });
    expect(pageOf('/documents/abc', '?tab=flashcards')).toMatchObject({ key: 'DOCUMENT', documentId: 'abc', tab: 'Flashcards' });
    expect(pageOf('/library/abc', '')).toMatchObject({ key: 'DOCUMENT', documentId: 'abc' });
    for (const p of ['/library', '/progress', '/usage', '/settings']) expect(pageOf(p, '').key).not.toBe('OTHER');
    expect(pageOf('/somewhere', '').key).toBe('OTHER');
    expect(PAGES.map((p) => p.key)).toEqual(expect.arrayContaining(['DASHBOARD', 'TREE', 'LIBRARY', 'DOCUMENT', 'PROGRESS', 'USAGE', 'SETTINGS']));
    // There is no separate Review page any more: flashcards are studied in a document's Flashcards tab
    expect(PAGES.map((p) => p.key)).not.toContain('REVIEW');
    expect(guideText()).not.toMatch(/sidebar: [^)]*Review/);
  });

  it('explains how to do things with the real labels, compactly', () => {
    const text = guideText();
    expect(text).toMatch(/Upload document/);
    expect(text).toMatch(/theme/i);
    expect(text).toMatch(/My Tree/);
    expect(text).toMatch(/Usage/);
    expect(text.length).toBeLessThan(6000);
    expect(HOW_TO.length).toBeGreaterThanOrEqual(8);
  });

  it('is told to use only real data, stay short, and not tutor', () => {
    const p = systemPrompt('Pip');
    expect(p).toMatch(/You are Pip/);
    expect(p).toMatch(/Never invent or guess/);
    expect(p).toMatch(/You are not a tutor/);
    expect(p).toMatch(/one to three short sentences/);
    const turn = userTurn({ message: 'hi', page: pageOf('/tree', '?tab=quests'), facts: { lines: [] }, today: '2026-12-18', tz: 'Asia/Kolkata' });
    expect(turn).toMatch(/Today is 2026-12-18 \(Asia\/Kolkata\)/);
    expect(turn).toMatch(/My Tree, tab “Quests”/);
    expect(turn).toMatch(/\(none needed for this message\)/);
  });

  it('links the pages the answer used and the documents it names, never the page already open', () => {
    const facts = {
      links: [{ label: 'Library', to: '/library' }, { label: 'My tasks', to: '/tree?tab=tasks' }],
      documents: [{ id: 'd1', title: 'Operating Systems' }, { id: 'd2', title: 'Networks' }],
    };
    const links = linksFor('Your newest is Operating Systems.', facts, { path: '/library' });
    expect(links).toEqual([{ label: 'Operating Systems', to: '/documents/d1' }, { label: 'My tasks', to: '/tree?tab=tasks' }]);
  });
});
