import { Profiler } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders, screen } from './test/test-utils.jsx';
import { api } from './api.js';
import Sprig from './components/sprig/Sprig.jsx';
import MarkdownLite from './components/MarkdownLite.jsx';
import { addMessage, openChat, publishLive, resetStore, updateMessage } from './components/sprig/store.js';

vi.mock('./auth.jsx', () => ({
  useAuth: () => ({ user: { id: 'perf-u1', email: 'perf@studyflow.test' } }),
}));

vi.mock('./api.js', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    stream: vi.fn(),
    patch: vi.fn(),
  },
}));

const overviewData = {
  profile: { companionName: 'Sprig', companionEnabled: true },
  level: { level: 3, into: 40, needed: 100 },
  companion: { form: 'sprite', formName: 'Leaf sprite' },
  equipped: { accessory: null, outfit: 'student', hair: 'blue' },
  xp: 240,
  coins: 50,
  achievements: [],
};

const RICH_MD = [
  'Here is your **StudyFlow** walkthrough:',
  '- Upload a file in **Library** (`Upload`)',
  '- Generate a **Summary** or **Flashcards**',
  '- Track stats in **Progress**',
  '- Review `AiUsageLog` in **Usage**',
].join('\n');

function seedMessages(count = 20) {
  for (let i = 0; i < count; i++) {
    addMessage(
      i % 2 === 0
        ? { role: 'user', content: `Question ${i + 1}: how do I use feature ${i + 1}?` }
        : { role: 'assistant', content: `${RICH_MD}\n(Reply #${i + 1})` },
      { persist: false }
    );
  }
}

describe('Sprig Phase 4 baseline/after performance benchmark', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    resetStore();
    api.get.mockImplementation(async (url) => {
      if (url.startsWith('/game/overview')) return structuredClone(overviewData);
      if (url.startsWith('/tasks')) return { tasks: [] };
      return {};
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('measures typing, streaming delta, resize listeners, Markdown work, and hidden-tab rAF', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    const rootRenders = [];
    const mdSpy = { count: 0 };

    const { user, unmount } = renderWithProviders(
      <Profiler
        id="sprig-root"
        onRender={(_id, _phase, actualDuration) => rootRenders.push(actualDuration)}
      >
        <Routes>
          <Route path="*" element={<Sprig />} />
        </Routes>
      </Profiler>,
      { initialEntries: ['/'] }
    );

    await screen.findByTestId('sprig');
    const resizeListeners = addSpy.mock.calls.filter(([ev]) => ev === 'resize').length;
    const pointerListeners = addSpy.mock.calls.filter(([ev]) => ev === 'pointermove').length;

    act(() => {
      seedMessages(40); // 20 user + 20 rich markdown assistant messages
      openChat();
    });
    await screen.findByTestId('sprig-chat');

    // Instrument String.prototype.split as a proxy for MarkdownLite line/inline parsing work
    const origSplit = String.prototype.split;
    let mdSplitCalls = 0;
    String.prototype.split = function patchedSplit(...args) {
      if (args[0] === '\n' || (args[0] instanceof RegExp && args[0].source.includes('\\*\\*'))) {
        mdSplitCalls += 1;
      }
      return origSplit.apply(this, args);
    };

    try {
      // 1. Typing 20 characters in chat composer
      const input = screen.getByPlaceholderText(/Ask Sprig/);
      api.post.mockClear();
      api.stream.mockClear();
      rootRenders.length = 0;
      mdSplitCalls = 0;
      const typeT0 = performance.now();
      await user.type(input, 'Hello Sprig testing!');
      const typeMs = performance.now() - typeT0;
      const typeRootRenders = rootRenders.length;
      const typeMdSplits = mdSplitCalls;
      const typeApiCalls = api.post.mock.calls.length + api.stream.mock.calls.length;

      // 2. Streaming 25 delta updates to a new assistant bubble
      let draftId;
      act(() => {
        draftId = addMessage({ role: 'assistant', content: '' }, { persist: false });
      });
      rootRenders.length = 0;
      mdSplitCalls = 0;
      let text = '';
      const streamT0 = performance.now();
      for (let i = 0; i < 25; i++) {
        text += `token${i} `;
        act(() => {
          updateMessage(draftId, { content: text }, { persist: false });
        });
      }
      const streamMs = performance.now() - streamT0;
      const streamRootRenders = rootRenders.length;
      const streamMdSplits = mdSplitCalls;

      // 3. Companion mood change (should NOT re-parse chat markdown)
      mdSplitCalls = 0;
      rootRenders.length = 0;
      act(() => {
        publishLive({ mood: 'excited', action: 'hop', actionId: Date.now() });
      });
      const liveMdSplits = mdSplitCalls;
      const liveRootRenders = rootRenders.length;

      // 4. Hidden tab rAF pause check
      const origHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')
        || Object.getOwnPropertyDescriptor(document, 'hidden');
      let hiddenRafScheduled = 0;
      try {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
        rafSpy.mockClear();
        await new Promise((r) => setTimeout(r, 80));
        hiddenRafScheduled = rafSpy.mock.calls.length;
      } finally {
        if (origHidden) Object.defineProperty(document, 'hidden', origHidden);
        document.dispatchEvent(new Event('visibilitychange'));
      }

      // 5. Direct MarkdownLite re-render check (unchanged content)
      mdSplitCalls = 0;
      const { rerender } = renderWithProviders(<MarkdownLite content={RICH_MD} className="a" />);
      const firstMd = mdSplitCalls;
      mdSplitCalls = 0;
      rerender(<MarkdownLite content={RICH_MD} className="b" />);
      const secondMd = mdSplitCalls;
      mdSpy.count = secondMd;

      console.log('PERF_METRICS=' + JSON.stringify({
        resizeListeners,
        pointerListeners,
        typing: { chars: 20, ms: Number(typeMs.toFixed(2)), rootRenders: typeRootRenders, mdSplits: typeMdSplits, apiCalls: typeApiCalls },
        streaming: { deltas: 25, ms: Number(streamMs.toFixed(2)), rootRenders: streamRootRenders, mdSplits: streamMdSplits },
        liveMood: { rootRenders: liveRootRenders, mdSplits: liveMdSplits },
        hiddenRafScheduledIn80ms: hiddenRafScheduled,
        markdownLiteRerenderSplits: { initial: firstMd, sameContentNewClass: secondMd },
      }));

      expect(resizeListeners).toBe(1);
      expect(typeMdSplits).toBe(0);
      expect(typeApiCalls).toBe(0);
      expect(streamMdSplits).toBeLessThanOrEqual(25 * 4);
      expect(hiddenRafScheduled).toBe(0);
      expect(secondMd).toBe(0);
      expect(screen.getByTestId('sprig-chat')).toBeInTheDocument();
    } finally {
      String.prototype.split = origSplit;
      unmount();
    }
  });
});
