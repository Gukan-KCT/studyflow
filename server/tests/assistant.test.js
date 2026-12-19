import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/prisma.js', () => ({ prisma: {} }));
vi.mock('../src/services/ai/config.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resolveAiConfig: vi.fn(),
}));

const { HOW_TO, PAGES, guideText, pageOf } = await import('../src/services/assistant/appGuide.js');
const { TOPICS, topicsFor } = await import('../src/services/assistant/facts.js');
const {
  ASSISTANT_MAX_OUTPUT_TOKENS,
  ASSISTANT_REASONING_MAX_OUTPUT_TOKENS,
  MAX_HISTORY_CHARS,
  MAX_HISTORY_MESSAGE_CHARS,
  clipText,
  historyCharBudgetFor,
  linksFor,
  resolveAssistantOptions,
  supportsReasoningEffort,
  systemPrompt,
  trimHistory,
  userTurn,
} = await import('../src/services/assistant/assistant.js');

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

  it('recognises the companion by its custom name when not a bare greeting', () => {
    expect(topicsFor('hey Pip, how are you', [], 'Pip')).toEqual(['companion']);
    expect(topicsFor('Hi Sprig', [], 'Sprig')).toEqual([]);
    expect(topicsFor('Thanks, Sprig!', [], 'Sprig')).toEqual([]);
    expect(topicsFor('hey Pip', [], 'Sprig')).toEqual([]);
    expect(topicsFor('what does (x) do', [], 'a.b(')).toEqual([]); // a strange name never breaks the pattern
  });

  it('avoids false-positive topic matches on generic words', () => {
    expect(topicsFor('How are you doing?')).toEqual([]);
    expect(topicsFor('How many tokens did I use today?')).toEqual(['usage']);
    expect(topicsFor('What is an API?')).toEqual([]);
    expect(topicsFor('Explain my model papers')).toEqual(['documents']);
    expect(topicsFor('Have I completed any quizzes?')).toEqual(['progress']);
    expect(topicsFor('Which tasks have I completed?')).toEqual(['tasks']);
    expect(topicsFor('What is the next level for Sprig?')).toEqual(['companion']);
    expect(topicsFor('How many pending tasks do I have?')).toEqual(['tasks']);
    expect(topicsFor('What documents have I uploaded?')).toEqual(['documents']);
    expect(topicsFor('Which task should I complete first?')).toEqual(['tasks']);
    expect(topicsFor('What AI provider and model am I using?')).toEqual(['settings']);
    expect(topicsFor('Are you ready?')).toEqual([]);
    expect(topicsFor('light reading tips')).toEqual([]);
  });

  it('keeps the topic across multi-turn follow-ups and resets on topic switch or pure thanks', () => {
    const history = [
      { role: 'user', content: 'What are my pending tasks?' },
      { role: 'assistant', content: 'You have 2 pending tasks.' },
      { role: 'user', content: 'Which one should I complete first?' },
      { role: 'assistant', content: 'Start with your lab report.' },
    ];
    expect(topicsFor('which one first?', history.slice(0, 2))).toEqual(['tasks']);
    expect(topicsFor('What is its priority?', history)).toEqual(['tasks']);
    expect(topicsFor('How hard is it?', [...history, { role: 'user', content: 'What is its priority?' }, { role: 'assistant', content: 'High.' }])).toEqual(['tasks']);
    expect(topicsFor('and the documents?', history)).toEqual(['documents']);
    const afterSwitch = [
      ...history,
      { role: 'user', content: 'and the documents?' },
      { role: 'assistant', content: 'You have 3 docs.' },
    ];
    expect(topicsFor('tell me more about the first one', afterSwitch)).toEqual(['documents']);
    expect(topicsFor('thanks!', afterSwitch)).toEqual([]);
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
    expect(text.length).toBeLessThan(2600);
    expect(HOW_TO.length).toBeGreaterThanOrEqual(8);
  });

  it('is told to use only real data, stay short, and not tutor', () => {
    const p = systemPrompt('Pip');
    expect(p).toMatch(/You are Pip/);
    expect(p).toMatch(/Never invent or guess/);
    expect(p).toMatch(/You are not a tutor/);
    expect(p).toMatch(/one to three short sentences/);
    expect(p.length).toBeLessThan(3400); // meaningful reduction from 4,841 baseline
    expect(p).toMatch(/no .*LaTeX/i);
    // All exact sidebar/tab/action labels retained
    for (const label of ['Dashboard', 'My Tree', 'Library', 'Progress', 'Usage', 'Settings', 'Study Guide', 'Summaries', 'Flashcards', 'Quizzes', 'Model Papers', 'AI Tutor', 'Active AI Model', 'Test connection', 'Saved model profiles', 'Start review', 'Study deck', 'Review activity', 'Learning journey', 'Recent quiz attempts']) {
      expect(p).toContain(label);
    }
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

describe('Companion assistant — token budgets & model options', () => {
  it('right-sizes maxTokens and omits reasoningEffort on non-reasoning models', () => {
    expect(resolveAssistantOptions({ provider: 'openai', model: 'gpt-4o-mini', isReasoning: false })).toEqual({
      maxTokens: ASSISTANT_MAX_OUTPUT_TOKENS,
      reasoningEffort: undefined,
      isReasoning: false,
    });
    expect(resolveAssistantOptions({ provider: 'openai-compatible', model: 'google/gemma-3-27b-it', baseUrl: 'https://router.requesty.ai/v1', isReasoning: false })).toEqual({
      maxTokens: ASSISTANT_MAX_OUTPUT_TOKENS,
      reasoningEffort: undefined,
      isReasoning: false,
    });
    expect(resolveAssistantOptions({ provider: 'openai-compatible', model: 'llama-3.3-70b-versatile', reasoningEffort: 'low' })).toEqual({
      maxTokens: ASSISTANT_MAX_OUTPUT_TOKENS,
      reasoningEffort: undefined,
      isReasoning: false,
    });
    expect(resolveAssistantOptions({ provider: 'openai', model: 'gpt-4o-mini', outputLimit: 400 })).toEqual({
      maxTokens: 400,
      reasoningEffort: undefined,
      isReasoning: false,
    });
    expect(resolveAssistantOptions({ provider: 'openai', model: 'gpt-4o-mini', outputLimit: 16_384 })).toEqual({
      maxTokens: 1024,
      reasoningEffort: undefined,
      isReasoning: false,
    });
  });

  it('classifies Gemma 4 as reasoning for output budget while keeping reasoningEffort off unsupported endpoints', () => {
    expect(resolveAssistantOptions({
      provider: 'openai-compatible',
      model: 'google/gemma-4-31b-it',
      baseUrl: 'https://router.requesty.ai/v1/',
      isReasoning: false,
    })).toEqual({
      maxTokens: ASSISTANT_REASONING_MAX_OUTPUT_TOKENS,
      reasoningEffort: undefined,
      isReasoning: true,
    });
    expect(resolveAssistantOptions({
      provider: 'openai-compatible',
      model: 'google/gemma-4-31b-it',
      baseUrl: 'https://router.requesty.ai/v1',
      isReasoning: true,
      reasoningEffort: 'low',
      outputLimit: 1500,
    })).toEqual({
      maxTokens: 1500,
      reasoningEffort: undefined,
      isReasoning: true,
    });
    expect(resolveAssistantOptions({
      provider: 'openai-compatible',
      model: 'google/gemma-4-31b-it',
      baseUrl: 'https://router.requesty.ai/v1',
      outputLimit: 16_384,
    })).toEqual({
      maxTokens: 4096,
      reasoningEffort: undefined,
      isReasoning: true,
    });
    expect(supportsReasoningEffort({ provider: 'openai-compatible', model: 'google/gemma-4-31b-it', baseUrl: 'https://router.requesty.ai/v1' })).toBe(false);
    expect(supportsReasoningEffort({ provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', baseUrl: 'https://api.darkbloom.dev/v1' })).toBe(true);
    expect(supportsReasoningEffort({ provider: 'groq', model: 'openai/gpt-oss-120b' })).toBe(true);
    expect(supportsReasoningEffort({ provider: 'gemini', model: 'gemini-2.5-flash' })).toBe(false);
    expect(supportsReasoningEffort({ provider: 'anthropic', model: 'claude-3-5-sonnet' })).toBe(false);
  });

  it('enables reasoningEffort only on compatible reasoning providers', () => {
    expect(resolveAssistantOptions({ provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', baseUrl: 'https://api.darkbloom.dev/v1', isReasoning: false })).toEqual({
      maxTokens: ASSISTANT_REASONING_MAX_OUTPUT_TOKENS,
      reasoningEffort: 'low',
      isReasoning: true,
    });
    expect(resolveAssistantOptions({ provider: 'groq', model: 'openai/gpt-oss-120b', isReasoning: true, reasoningEffort: 'medium' })).toEqual({
      maxTokens: ASSISTANT_REASONING_MAX_OUTPUT_TOKENS,
      reasoningEffort: 'medium',
      isReasoning: true,
    });
    expect(resolveAssistantOptions({ provider: 'gemini', model: 'gemini-2.5-flash', isReasoning: true, reasoningEffort: 'low' })).toEqual({
      maxTokens: ASSISTANT_REASONING_MAX_OUTPUT_TOKENS,
      reasoningEffort: undefined,
      isReasoning: true,
    });
    expect(resolveAssistantOptions({ provider: 'anthropic', model: 'claude-3-5-sonnet', isReasoning: true, reasoningEffort: 'low' })).toEqual({
      maxTokens: ASSISTANT_REASONING_MAX_OUTPUT_TOKENS,
      reasoningEffort: undefined,
      isReasoning: true,
    });
    expect(resolveAssistantOptions({ provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', outputLimit: 1500 })).toEqual({
      maxTokens: 1500,
      reasoningEffort: 'low',
      isReasoning: true,
    });
    expect(resolveAssistantOptions({ provider: 'openai-compatible', model: 'ternary-bonsai-2-27b', outputLimit: 16_384 })).toEqual({
      maxTokens: 4096,
      reasoningEffort: 'low',
      isReasoning: true,
    });
  });

  it('trims conversation history by total character budget, clips oversized entries, and keeps user-first turns', () => {
    expect(clipText('abcdef', 4)).toBe('abc…');
    expect(historyCharBudgetFor({})).toBe(MAX_HISTORY_CHARS);
    expect(historyCharBudgetFor({ contextLimit: 4096, systemChars: 4841, userTurnChars: 1500, maxTokens: 2048 })).toBe(827);
    expect(historyCharBudgetFor({ contextLimit: 128_000, systemChars: 4841, userTurnChars: 500, maxTokens: 600 })).toBe(MAX_HISTORY_CHARS);

    const longHistory = Array.from({ length: 10 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `${i}:` + 'a'.repeat(1998),
    }));
    const trimmed = trimHistory(longHistory);
    const totalChars = trimmed.reduce((sum, m) => sum + m.content.length, 0);
    expect(totalChars).toBeLessThanOrEqual(MAX_HISTORY_CHARS);
    expect(trimmed[0].role).toBe('user');
    expect(trimmed.at(-1)).toEqual(longHistory.at(-1)); // newest turn kept

    const withOversized = [
      { role: 'user', content: 'Explain my tasks' },
      { role: 'assistant', content: 'x'.repeat(10_000) },
    ];
    const clipped = trimHistory(withOversized);
    expect(clipped).toHaveLength(2);
    expect(clipped[1].content).toHaveLength(MAX_HISTORY_MESSAGE_CHARS);
    expect(clipped[1].content.endsWith('…')).toBe(true);

    // When the immediate last message exceeds a tiny budget, keep a clipped user turn rather than dropping everything
    expect(trimHistory([{ role: 'user', content: 'q'.repeat(500) }], { maxChars: 200 })).toEqual([
      { role: 'user', content: 'q'.repeat(199) + '…' },
    ]);
  });
});
