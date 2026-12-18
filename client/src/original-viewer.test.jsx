import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, waitFor } from './test/test-utils.jsx';

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument: vi.fn(() => ({ promise: new Promise(() => {}) })) }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '' }));
vi.mock('./api.js', () => {
  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  return { ApiError, fetchFile: vi.fn(), api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

const { api, fetchFile, ApiError } = await import('./api.js');
const pdfjs = await import('pdfjs-dist');
const { default: OriginalViewer, viewerKind } = await import('./components/OriginalViewer.jsx');

const doc = (fileExt, extra = {}) => ({ id: `doc-${fileExt}`, title: `Notes ${fileExt}`, originalFilename: `notes.${fileExt}`, fileExt, status: 'READY', pageCount: 3, ...extra });
const files = {};

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(files)) delete files[k];
  fetchFile.mockImplementation(async (path) => {
    if (!(path in files)) throw new ApiError(422, "This file can't be previewed here. Download it to open it in its own app.");
    return { text: async () => files[path] };
  });
  api.get.mockImplementation(async (url) => {
    if (url === '/documents/doc-pptx/preview') return { kind: 'slides', slideCount: 3, width: 960, height: 540 };
    if (url === '/documents/doc-broken/preview') return { kind: 'none', reason: "This PPTX file can't be previewed here. Download it to open it in its own app." };
    if (url.endsWith('/text')) return { markdown: '# Extracted heading\n\nExtracted body text', chunks: [] };
    return {};
  });
});

describe('Document viewer: the original file', () => {
  it('knows how each accepted format is shown', () => {
    expect(['pdf', 'pptx', 'docx', 'txt', 'md', 'png', 'jpg', 'jpeg', 'webp', 'xlsx'].map(viewerKind))
      .toEqual(['pdf', 'slides', 'docx', 'text', 'markdown', 'image', 'image', 'image', 'image', 'none']);
  });

  it('PDF: the file itself, read in ranges', () => {
    renderWithProviders(<OriginalViewer document={doc('pdf')} />);
    expect(pdfjs.getDocument).toHaveBeenCalledWith(expect.objectContaining({ url: '/api/documents/doc-pdf/file' }));
  });

  it('PowerPoint: one real slide at a time, with slide navigation and the next slide fetched ahead', async () => {
    for (const n of [1, 2, 3]) files[`/documents/doc-pptx/preview/slides/${n}`] = `<div>slide ${n}</div>`;
    const { user } = renderWithProviders(<OriginalViewer document={doc('pptx')} />);

    const first = await screen.findByTitle('Slide 1 of 3');
    expect(first).toHaveAttribute('srcdoc', '<div>slide 1</div>');
    expect(first).toHaveAttribute('sandbox', ''); // nothing in the slide can run
    await waitFor(() => expect(fetchFile).toHaveBeenCalledWith('/documents/doc-pptx/preview/slides/2'));
    expect(screen.getByRole('button', { name: 'Previous slide' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Next slide' }));
    expect(await screen.findByTitle('Slide 2 of 3')).toHaveAttribute('srcdoc', '<div>slide 2</div>');
    expect(screen.getByLabelText('Slide number')).toHaveValue('2');

    // the slide area turns slides from the keyboard too
    screen.getByLabelText(/Slide view/).focus();
    await user.keyboard('{ArrowRight}');
    expect(await screen.findByTitle('Slide 3 of 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next slide' })).toBeDisabled();

    // zoom leaves "fit" and fit comes back
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByRole('button', { name: /Fit slide/ })).toHaveAttribute('aria-pressed', 'false');
    await user.click(screen.getByRole('button', { name: /Fit slide/ }));
    expect(screen.getByRole('button', { name: /Fit slide/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('PowerPoint: a tutor citation opens its slide', async () => {
    for (const n of [1, 2, 3]) files[`/documents/doc-pptx/preview/slides/${n}`] = `<div>slide ${n}</div>`;
    renderWithProviders(<OriginalViewer document={doc('pptx')} jumpTo={{ page: 3, at: 1 }} />);
    expect(await screen.findByTitle('Slide 3 of 3')).toBeInTheDocument();
  });

  it('Word: the document as a page that cannot run scripts, with zoom', async () => {
    files['/documents/doc-docx/preview/docx'] = '<main class="page"><h1>Normalisation</h1></main>';
    const { user } = renderWithProviders(<OriginalViewer document={doc('docx')} />);
    const frame = await screen.findByTitle('Notes docx: original document');
    expect(frame.getAttribute('srcdoc')).toContain('<h1>Normalisation</h1>');
    expect(frame.getAttribute('sandbox')).not.toMatch(/allow-scripts|allow-same-origin/);
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByText('110%')).toBeInTheDocument();
  });

  it('Text and Markdown: the file as uploaded', async () => {
    files['/documents/doc-txt/file'] = 'line one\n  indented line two';
    renderWithProviders(<OriginalViewer document={doc('txt')} />);
    const pre = await screen.findByText(/line one/);
    expect(pre.tagName).toBe('PRE');
    expect(pre.textContent).toBe('line one\n  indented line two');
  });

  it('Markdown is shown formatted', async () => {
    files['/documents/doc-md/file'] = '# Revision plan\n\n- Week one';
    renderWithProviders(<OriginalViewer document={doc('md')} />);
    expect(await screen.findByRole('heading', { name: 'Revision plan' })).toBeInTheDocument();
    expect(screen.queryByText('# Revision plan')).not.toBeInTheDocument();
  });

  it('Images: the picture, with zoom', () => {
    renderWithProviders(<OriginalViewer document={doc('png')} />);
    expect(screen.getByRole('img', { name: 'Notes png' })).toHaveAttribute('src', '/api/documents/doc-png/file');
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument();
  });

  it('a file that cannot be previewed offers its download, never the OCR text in its place', async () => {
    renderWithProviders(<OriginalViewer document={doc('broken', { fileExt: 'pptx', id: 'doc-broken' })} />);
    expect(await screen.findByText(/can't be previewed here/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Download notes\.broken/ })).toHaveAttribute('href', '/api/documents/doc-broken/file?download=1');
    expect(screen.queryByText('Extracted body text')).not.toBeInTheDocument();
  });

  it('the extracted text stays one click away, and the original can always be downloaded', async () => {
    files['/documents/doc-txt/file'] = 'original words';
    const { user } = renderWithProviders(<OriginalViewer document={doc('txt')} />);
    expect(screen.getByRole('link', { name: /Download original/ })).toHaveAttribute('href', '/api/documents/doc-txt/file?download=1');
    expect(await screen.findByText('original words')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Extracted text' }));
    expect(await screen.findByText('Extracted body text')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Original' }));
    expect(await screen.findByText('original words')).toBeInTheDocument();
  });

  it('a page citation in a format without pages opens the extracted text where it lands', async () => {
    files['/documents/doc-docx/preview/docx'] = '<main>page</main>';
    renderWithProviders(<OriginalViewer document={doc('docx')} jumpTo={{ page: 2, at: 1 }} />);
    expect(await screen.findByText('Extracted body text')).toBeInTheDocument();
  });

  it('a file still waiting for OCR shows the original only', () => {
    renderWithProviders(<OriginalViewer document={doc('png', { status: 'NEEDS_OCR' })} textAvailable={false} />);
    expect(screen.getByRole('img', { name: 'Notes png' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Extracted text' })).not.toBeInTheDocument();
  });
});
