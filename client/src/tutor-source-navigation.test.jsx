import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: vi.fn(),
}));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '' }));
vi.mock('./api.js', () => {
  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  return { ApiError, fetchFile: vi.fn(), api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

const pdfjs = await import('pdfjs-dist');
const { api, fetchFile, ApiError } = await import('./api.js');
const { default: PdfViewer } = await import('./components/PdfViewer.jsx');
const { default: TutorTab } = await import('./components/TutorTab.jsx');
const { default: DocumentPage } = await import('./pages/DocumentPage.jsx');

Element.prototype.scrollTo ??= function scrollTo() {};
const scrolledTo = [];
Element.prototype.scrollIntoView = function scrollIntoView() { scrolledTo.push(this.id); };

const DOC_ID = 'doc-pptx';
const SESSION_ID = 'session-1';
const deck = { id: DOC_ID, title: 'Agents deck', originalFilename: 'agents.pptx', fileExt: 'pptx', status: 'READY', sizeBytes: 1000, pageCount: 3, charCount: 300, createdAt: '2026-12-17T07:00:00Z' };
const session = {
  id: SESSION_ID,
  title: 'Slides question',
  messages: [
    { id: 'u1', role: 'USER', content: 'Which slides?', createdAt: '2026-12-17T07:00:00Z' },
    {
      id: 'a1', role: 'ASSISTANT', content: 'See the cited slides [S1]. Agents loop too [S2].', createdAt: '2026-12-17T07:00:05Z',
      citations: [
        { ref: 'S1', kind: 'document', chunkId: 'c3', page: 3, pageEnd: 3, title: 'Memory', snippet: 'Memory and tools' },
        { ref: 'S2', kind: 'document', chunkId: 'c2', page: 2, pageEnd: 2, title: 'Loop', snippet: 'Agents loop' },
      ],
    },
  ],
};
// Same shape the PPTX converter produces: a heading and a page marker per slide
const markdown = [
  '## Slide 1: Intro', '<!-- page:1 -->', 'Welcome',
  '## Slide 2: Loop', '<!-- page:2 -->', 'Agents loop',
  '## Slide 3: Memory', '<!-- page:3 -->', 'Memory and tools',
].join('\n\n');

function wrap(ui, { route = '/' } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/library/:documentId" element={ui} />
          <Route path="*" element={ui} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
  // The original deck's slides, drawn by the server
  fetchFile.mockReset();
  fetchFile.mockImplementation(async (path) => ({ text: async () => `<p>${path.split('/').pop()}</p>` }));
  scrolledTo.length = 0;
  api.get.mockReset();
  api.get.mockImplementation((url) => {
    if (url === `/documents/${DOC_ID}`) return Promise.resolve({ document: deck });
    if (url === `/documents/${DOC_ID}/text`) return Promise.resolve({ markdown, chunks: [] });
    if (url === `/documents/${DOC_ID}/preview`) return Promise.resolve({ kind: 'slides', slideCount: 3, width: 960, height: 540 });
    if (url.startsWith('/chat/sessions?')) return Promise.resolve({ sessions: [{ id: SESSION_ID, title: session.title, updatedAt: session.messages[1].createdAt }] });
    if (url === `/chat/sessions/${SESSION_ID}`) return Promise.resolve({ session });
    if (url.startsWith('/chat/sessions/')) return Promise.reject(new ApiError(404, 'Not found'));
    return Promise.resolve({});
  });
});

const activeTab = () => screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;

describe('AI Tutor source navigation', () => {
  it('first citation click opens the cited slide of the original deck and keeps the conversation', async () => {
    const user = userEvent.setup();
    window.sessionStorage.setItem(`studyflow.tutor.${DOC_ID}.session`, SESSION_ID);
    wrap(<DocumentPage />, { route: `/library/${DOC_ID}?tab=tutor` });

    await user.click(await screen.findByRole('button', { name: /Slide 3 · Memory/ }));
    expect(await screen.findByTitle('Slide 3 of 3')).toHaveAttribute('srcdoc', '<p>3</p>');
    expect(screen.getByLabelText('Slide number')).toHaveValue('3');
    expect(fetchFile).toHaveBeenCalledWith(`/documents/${DOC_ID}/preview/slides/3`);
    // the stale ?tab=tutor used to bounce the page straight back to the tutor
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(activeTab()).toBe('Document');

    // back in the tutor, the same conversation is still open
    await user.click(screen.getByRole('tab', { name: 'AI Tutor' }));
    expect(await screen.findByText(/See the cited slides\./)).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveValue(SESSION_ID);

    // the second citation targets its own slide
    await user.click(screen.getByRole('button', { name: /Slide 2 · Loop/ }));
    expect(await screen.findByTitle('Slide 2 of 3')).toHaveAttribute('srcdoc', '<p>2</p>');
    expect(api.post).not.toHaveBeenCalled();

    // the extracted text is one click away, and its citations still land on their slide
    await user.click(screen.getByRole('button', { name: 'Extracted text' }));
    await screen.findByText('Memory and tools');
  });

  it('switching tabs keeps the conversation; only New conversation clears it', async () => {
    const user = userEvent.setup();
    wrap(<DocumentPage />, { route: `/library/${DOC_ID}?tab=tutor` });
    await screen.findByRole('option', { name: session.title });
    await user.selectOptions(screen.getByRole('combobox'), SESSION_ID);
    await screen.findByText(/See the cited slides\./);

    for (const name of ['Summaries', 'Flashcards', 'Document', 'AI Tutor']) {
      await user.click(screen.getByRole('tab', { name }));
    }
    expect(await screen.findByText(/See the cited slides\./)).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveValue(SESSION_ID);

    await user.click(screen.getByTitle('New conversation'));
    expect(screen.queryByText(/See the cited slides\./)).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Summaries' }));
    await user.click(screen.getByRole('tab', { name: 'AI Tutor' }));
    await screen.findByRole('option', { name: session.title });
    expect(screen.getByRole('combobox')).toHaveValue('');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('forgets a remembered conversation that no longer exists', async () => {
    window.sessionStorage.setItem(`studyflow.tutor.${DOC_ID}.session`, 'deleted-session');
    wrap(<TutorTab document={deck} onJumpToPage={() => {}} />);
    await waitFor(() => expect(window.sessionStorage.getItem(`studyflow.tutor.${DOC_ID}.session`)).toBeNull());
  });

  it('PDF viewer applies a citation jump once the file has loaded', async () => {
    let finishLoad;
    const page = { getViewport: () => ({ width: 100, height: 100 }), render: () => ({ promise: Promise.resolve(), cancel() {} }) };
    pdfjs.getDocument.mockReturnValue({ promise: new Promise((r) => { finishLoad = r; }) });
    HTMLCanvasElement.prototype.getContext = () => ({});

    render(<PdfViewer documentId="doc-pdf" jumpTo={{ page: 7, at: 1 }} />);
    // the jump arrives before the PDF exists (the old fixed timeout lost it here)
    await act(async () => finishLoad({ numPages: 12, getPage: () => Promise.resolve(page), destroy() {} }));
    await waitFor(() => expect(screen.getByLabelText('Page number')).toHaveValue('7'));
  });

  it('PDF viewer reads the file in byte ranges, with the session cookie', () => {
    pdfjs.getDocument.mockReturnValue({ promise: new Promise(() => {}) });
    render(<PdfViewer documentId="doc-pdf" />);
    expect(pdfjs.getDocument).toHaveBeenLastCalledWith(expect.objectContaining({
      url: '/api/documents/doc-pdf/file', withCredentials: true, disableStream: true, disableAutoFetch: true, isEvalSupported: false,
    }));
  });

  it('PDF viewer ignores a page outside the document', async () => {
    const page = { getViewport: () => ({ width: 100, height: 100 }), render: () => ({ promise: Promise.resolve(), cancel() {} }) };
    pdfjs.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 12, getPage: () => Promise.resolve(page), destroy() {} }) });
    HTMLCanvasElement.prototype.getContext = () => ({});

    render(<PdfViewer documentId="doc-pdf" jumpTo={{ page: 40, at: 1 }} />);
    await waitFor(() => expect(screen.getByLabelText('Page number')).toHaveValue('1'));
  });
});
