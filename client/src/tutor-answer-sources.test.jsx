import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('./api.js', () => {
  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  return { ApiError, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

const { api } = await import('./api.js');
const { default: TutorTab, cleanAnswer, groupSources } = await import('./components/TutorTab.jsx');
Element.prototype.scrollTo ??= function scrollTo() {};

const DOC = { id: 'deck', title: 'Agents', fileExt: 'pptx' };
const answer = {
  id: 'a1',
  role: 'ASSISTANT',
  createdAt: '2026-12-17T07:00:05Z',
  content:
    '## How retrieval works\n\nThe agent searches its notes before answering [S1]. It then cites them [S2, S1].\n\n' +
    '## Beyond your document\n\nRetrieval-augmented generation pairs search with a language model [W1].',
  citations: [
    { ref: 'S1', kind: 'document', chunkId: 'c13', page: 13, pageEnd: 14, title: 'RAG architecture', snippet: 'RAG' },
    { ref: 'S2', kind: 'document', chunkId: 'c1', page: 1, pageEnd: 1, title: 'Project overview', snippet: 'Overview' },
    { ref: 'W1', kind: 'web', title: 'Retrieval-augmented generation', url: 'https://en.wikipedia.org/wiki/Retrieval-augmented_generation', snippet: 'RAG is…' },
  ],
};

beforeEach(() => {
  window.sessionStorage.clear();
  window.sessionStorage.setItem('studyflow.tutor.deck.session', 's1');
  api.get.mockImplementation((url) => {
    if (url.startsWith('/chat/sessions?')) return Promise.resolve({ sessions: [{ id: 's1', title: 'RAG', updatedAt: answer.createdAt }] });
    if (url === '/chat/sessions/s1') {
      return Promise.resolve({ session: { id: 's1', messages: [{ id: 'u1', role: 'USER', content: 'How does retrieval work?', createdAt: '2026-12-17T07:00:00Z' }, answer] } });
    }
    return Promise.resolve({});
  });
});

function renderTutor(onJump = () => {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TutorTab document={DOC} onJumpToPage={onJump} />
    </QueryClientProvider>
  );
}

describe('cleanAnswer', () => {
  it('hides citation tags without touching the prose', () => {
    expect(cleanAnswer('Agents loop [S1]. They plan [S2, S3]; then act [S1][W2].')).toBe('Agents loop. They plan; then act.');
  });
  it('keeps list items separated by blank lines in one list', () => {
    expect(cleanAnswer('Steps:\n\n1. Plan [S1]\n\n2. Act\n\n\n3. Check\n\nDone.')).toBe('Steps:\n\n1. Plan\n2. Act\n3. Check\n\nDone.');
  });
  it('hides a tag that is still being streamed', () => {
    expect(cleanAnswer('Agents loop [S', { streaming: true })).toBe('Agents loop');
    expect(cleanAnswer('Agents loop [S1, ', { streaming: true })).toBe('Agents loop');
    expect(cleanAnswer('Arrays [0] start at zero')).toBe('Arrays [0] start at zero');
  });
});

describe('groupSources', () => {
  it('lists each slide range and each link once, keeping document and web apart', () => {
    const { documents, web } = groupSources([
      ...answer.citations,
      { ref: 'S4', kind: 'document', chunkId: 'other', page: 13, pageEnd: 14 },
      { ref: 'W2', kind: 'web', title: 'Same', url: answer.citations[2].url },
    ]);
    expect(documents.map((c) => c.ref)).toEqual(['S1', 'S2']);
    expect(web.map((c) => c.ref)).toEqual(['W1']);
  });
});

describe('TutorTab answer', () => {
  it('reads without inline tags and ends with clickable, separated sources', async () => {
    const user = userEvent.setup();
    const onJump = vi.fn();
    renderTutor(onJump);

    expect(await screen.findByText('The agent searches its notes before answering. It then cites them.')).toBeInTheDocument();
    expect(screen.queryByText(/\[S\d/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\[W\d/)).not.toBeInTheDocument();

    const slide13 = screen.getByRole('button', { name: /Slide 13–14 · RAG architecture/ });
    expect(screen.getByRole('button', { name: /Slide 1 · Project overview/ })).toBeInTheDocument();
    await user.click(slide13);
    expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ ref: 'S1', page: 13 }));

    const webLink = screen.getByRole('link', { name: /Retrieval-augmented generation/ });
    expect(webLink).toHaveAttribute('href', 'https://en.wikipedia.org/wiki/Retrieval-augmented_generation');
    expect(webLink).toHaveAttribute('target', '_blank');
    expect(webLink).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(screen.getByText('From the web')).toBeInTheDocument();
    // web sources are links, never document jumps
    expect(within(webLink).queryByText(/Slide/)).not.toBeInTheDocument();
  });

  it('shows no source section when an answer has no sources', async () => {
    api.get.mockImplementation((url) => {
      if (url.startsWith('/chat/sessions?')) return Promise.resolve({ sessions: [] });
      return Promise.resolve({
        session: { id: 's1', messages: [{ id: 'a2', role: 'ASSISTANT', content: 'The document does not cover this.', citations: [], createdAt: answer.createdAt }] },
      });
    });
    renderTutor();
    await screen.findByText('The document does not cover this.');
    expect(screen.queryByText('Sources')).not.toBeInTheDocument();
  });
});
