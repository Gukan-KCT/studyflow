import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, FileQuestion, FileText, Maximize, ZoomIn, ZoomOut } from 'lucide-react';
import { api, fetchFile } from '../api.js';
import { Button, ErrorState, Spinner } from './ui.jsx';
import PdfViewer from './PdfViewer.jsx';
import DocumentRenderer, { renderMarkdownBlocks } from './DocumentRenderer.jsx';
import useElementSize from '../lib/useElementSize.js';
import clsx from 'clsx';

/**
 * The document tab: the file the student uploaded, as it looks. The text
 * extracted from it (which the tutor, search, guide, summaries, cards and
 * quizzes read) stays one click away as "Extracted text", and the original can
 * always be downloaded.
 */

const KIND_BY_EXT = { pdf: 'pdf', pptx: 'slides', docx: 'docx', txt: 'text', md: 'markdown', png: 'image', jpg: 'image', jpeg: 'image', webp: 'image' };
export const viewerKind = (fileExt) => KIND_BY_EXT[String(fileExt ?? '').toLowerCase()] ?? 'none';
// Formats whose citations name a page or slide the viewer itself can open
const PAGED = new Set(['pdf', 'slides']);
const TEXT_LIMIT = 2 * 1024 * 1024; // longer text files: the start, and the download

const fileUrl = (doc, download = false) => `/api/documents/${doc.id}/file${download ? '?download=1' : ''}`;
const fetchText = async (path) => (await fetchFile(path)).text();

const VIEW_HEIGHT = 'h-[calc(100vh-320px)] min-h-[480px]';

export default function OriginalViewer({ document: doc, jumpTo, textAvailable = true }) {
  const kind = viewerKind(doc.fileExt);
  const [mode, setMode] = useState('original');

  // A citation for a page this viewer can't open goes to the extracted text, which can
  useEffect(() => {
    if (jumpTo?.page && textAvailable) setMode(PAGED.has(kind) ? 'original' : 'text');
  }, [jumpTo, kind, textAvailable]);

  const header = (
    <ViewerHeader doc={doc} mode={mode} onMode={setMode} textAvailable={textAvailable} />
  );

  if (mode === 'text' && textAvailable) {
    return (
      <div>
        {header}
        <DocumentRenderer document={doc} jumpTo={jumpTo} />
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {header}
      <div className={VIEW_HEIGHT}>
        {kind === 'pdf' && <PdfViewer documentId={doc.id} jumpTo={jumpTo} />}
        {kind === 'slides' && <SlideViewer doc={doc} jumpTo={jumpTo} />}
        {kind === 'docx' && <PageViewer doc={doc} />}
        {(kind === 'text' || kind === 'markdown') && <TextFileViewer doc={doc} markdown={kind === 'markdown'} />}
        {kind === 'image' && <ImageViewer doc={doc} />}
        {kind === 'none' && <DownloadFallback doc={doc} />}
      </div>
    </div>
  );
}

function ViewerHeader({ doc, mode, onMode, textAvailable }) {
  const option = (value, label, Icon) => (
    <button
      type="button"
      aria-pressed={mode === value}
      onClick={() => onMode(value)}
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
        mode === value ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
      )}
    >
      <Icon aria-hidden className="size-3.5" /> {label}
    </button>
  );
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2">
      {textAvailable ? (
        <div role="group" aria-label="Show" className="inline-flex rounded-lg bg-slate-100 p-0.5">
          {option('original', 'Original', Maximize)}
          {option('text', 'Extracted text', FileText)}
        </div>
      ) : (
        <span className="text-xs font-medium text-slate-500">Original file</span>
      )}
      <a
        href={fileUrl(doc, true)}
        download={doc.originalFilename}
        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
      >
        <Download aria-hidden className="size-3.5" /> Download original
      </a>
    </div>
  );
}

function ZoomControls({ percent, onOut, onIn, onFit, fit, fitLabel = 'Fit' }) {
  return (
    <div className="flex items-center gap-1">
      <Button variant="secondary" size="icon" aria-label="Zoom out" onClick={onOut}>
        <ZoomOut aria-hidden className="size-4" />
      </Button>
      <span className="w-12 text-center text-sm text-slate-600" aria-live="polite">{percent}%</span>
      <Button variant="secondary" size="icon" aria-label="Zoom in" onClick={onIn}>
        <ZoomIn aria-hidden className="size-4" />
      </Button>
      <Button variant={fit ? 'primary' : 'secondary'} size="sm" aria-pressed={fit} onClick={onFit}>
        <Maximize aria-hidden className="size-4" /> {fitLabel}
      </Button>
    </div>
  );
}

const Toolbar = ({ children }) => (
  <div className="flex flex-wrap items-center justify-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2">{children}</div>
);
const Divider = () => <div className="mx-2 h-5 w-px bg-slate-200" aria-hidden />;
const clampZoom = (z) => Math.min(3, Math.max(0.25, +z.toFixed(2)));

/* ── PowerPoint: one slide at a time, as it looks ──────────────────────── */

function SlideViewer({ doc, jumpTo }) {
  const queryClient = useQueryClient();
  const info = useQuery({ queryKey: ['preview', doc.id], queryFn: () => api.get(`/documents/${doc.id}/preview`), staleTime: 5 * 60_000 });
  const count = info.data?.slideCount ?? 0;
  const [n, setN] = useState(1);
  const [fit, setFit] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [areaRef, area] = useElementSize();
  const slideKey = (i) => ['preview-slide', doc.id, i];
  const slideQuery = (i) => ({ queryKey: slideKey(i), queryFn: () => fetchText(`/documents/${doc.id}/preview/slides/${i}`), staleTime: Infinity });
  const slide = useQuery({ ...slideQuery(n), enabled: count > 0, placeholderData: keepPreviousData });

  // The next slide is ready before it is asked for
  useEffect(() => {
    if (count && n < count) queryClient.prefetchQuery(slideQuery(n + 1));
  }, [count, n]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tutor citations name the slide
  useEffect(() => {
    const page = Number(jumpTo?.page);
    if (count && page >= 1 && page <= count) setN(page);
  }, [jumpTo, count]);

  if (info.isPending) return <Spinner label="Opening slides…" />;
  if (info.isError) return <ErrorState error={info.error} title="Could not open the slides" />;
  if (info.data.kind !== 'slides') return <DownloadFallback doc={doc} reason={info.data.reason} />;

  const { width, height } = info.data;
  const fitScale = area.width && area.height ? Math.min((area.width - 32) / width, (area.height - 32) / height) : 1;
  const scale = fit ? Math.max(0.1, fitScale) : zoom;
  const go = (i) => setN(Math.min(count, Math.max(1, i)));
  const changeZoom = (z) => {
    setFit(false);
    setZoom(clampZoom(z));
  };

  return (
    <div className="flex h-full flex-col">
      <Toolbar>
        <div className="flex items-center gap-1">
          <Button variant="secondary" size="icon" aria-label="Previous slide" disabled={n <= 1} onClick={() => go(n - 1)}>
            <ChevronLeft aria-hidden className="size-4" />
          </Button>
          <span className="min-w-24 text-center text-sm text-slate-600">
            Slide <input
              className="w-10 rounded border border-slate-300 px-1 text-center"
              value={n}
              inputMode="numeric"
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                if (v >= 1 && v <= count) setN(v);
              }}
              aria-label="Slide number"
            /> of {count}
          </span>
          <Button variant="secondary" size="icon" aria-label="Next slide" disabled={n >= count} onClick={() => go(n + 1)}>
            <ChevronRight aria-hidden className="size-4" />
          </Button>
        </div>
        <Divider />
        <ZoomControls percent={Math.round(scale * 100)} fit={fit} onFit={() => setFit(true)} fitLabel="Fit slide"
          onOut={() => changeZoom(scale - 0.1)} onIn={() => changeZoom(scale + 0.1)} />
        {slide.isFetching && <span className="ml-2 text-xs text-slate-400">loading…</span>}
      </Toolbar>
      <div
        ref={areaRef}
        tabIndex={0}
        aria-label="Slide view: use the arrow keys to change slide"
        onKeyDown={(e) => {
          if (['ArrowRight', 'PageDown'].includes(e.key)) { e.preventDefault(); go(n + 1); }
          if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); go(n - 1); }
        }}
        className="min-h-0 flex-1 overflow-auto bg-slate-200 p-4 focus:outline-none"
      >
        {slide.isError ? (
          <DownloadFallback doc={doc} reason={slide.error?.message} />
        ) : !slide.data ? (
          <Spinner label="Drawing slide…" />
        ) : (
          <div className="mx-auto overflow-hidden bg-white shadow-lg" style={{ width: width * scale, height: height * scale }}>
            <iframe
              title={`Slide ${n} of ${count}`}
              srcDoc={slide.data}
              sandbox=""
              className="block border-0"
              style={{ width, height, transform: `scale(${scale})`, transformOrigin: '0 0' }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Word: the document as a page ──────────────────────────────────────── */

function PageViewer({ doc }) {
  const page = useQuery({ queryKey: ['preview-docx', doc.id], queryFn: () => fetchText(`/documents/${doc.id}/preview/docx`), staleTime: Infinity });
  const [zoom, setZoom] = useState(1);

  if (page.isPending) return <Spinner label="Opening document…" />;
  if (page.isError) return <DownloadFallback doc={doc} reason={page.error?.message} />;
  return (
    <div className="flex h-full flex-col">
      <Toolbar>
        <ZoomControls percent={Math.round(zoom * 100)} fit={zoom === 1} onFit={() => setZoom(1)} fitLabel="Fit width"
          onOut={() => setZoom((z) => Math.max(0.5, clampZoom(z - 0.1)))} onIn={() => setZoom((z) => Math.min(2, clampZoom(z + 0.1)))} />
      </Toolbar>
      <div className="relative min-h-0 flex-1 overflow-hidden bg-slate-200">
        <iframe
          title={`${doc.title}: original document`}
          srcDoc={page.data}
          // Links may open in a new tab; nothing in the page can run
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          className="absolute left-0 top-0 border-0"
          style={{ width: `${100 / zoom}%`, height: `${100 / zoom}%`, transform: `scale(${zoom})`, transformOrigin: '0 0' }}
        />
      </div>
    </div>
  );
}

/* ── Text and Markdown files: the file itself ──────────────────────────── */

function TextFileViewer({ doc, markdown }) {
  const file = useQuery({ queryKey: ['original-text', doc.id], queryFn: () => fetchText(`/documents/${doc.id}/file`), staleTime: Infinity });
  const [size, setSize] = useState(15);

  if (file.isPending) return <Spinner label="Opening file…" />;
  if (file.isError) return <DownloadFallback doc={doc} reason={file.error?.message} />;
  const cut = file.data.length > TEXT_LIMIT;
  const text = cut ? file.data.slice(0, TEXT_LIMIT) : file.data;
  return (
    <div className="flex h-full flex-col">
      <Toolbar>
        <ZoomControls percent={Math.round((size / 15) * 100)} fit={size === 15} onFit={() => setSize(15)} fitLabel="Reset"
          onOut={() => setSize((s) => Math.max(11, s - 1))} onIn={() => setSize((s) => Math.min(26, s + 1))} />
      </Toolbar>
      <div className="min-h-0 flex-1 overflow-auto bg-slate-200 p-4">
        <div className="mx-auto max-w-4xl rounded bg-white px-6 py-5 shadow-lg sm:px-10" style={{ fontSize: size }}>
          {markdown ? (
            <div className="space-y-3 text-slate-800">{renderMarkdownBlocks(text, 'original')}</div>
          ) : (
            <pre className="whitespace-pre-wrap break-words font-mono leading-relaxed text-slate-800" style={{ fontSize: '0.9em' }}>{text}</pre>
          )}
          {cut && <p className="mt-4 border-t border-slate-200 pt-3 text-sm text-slate-500">This is the first 2 MB of the file. Download it to read the rest.</p>}
        </div>
      </div>
    </div>
  );
}

/* ── Images: the picture, zoomable ─────────────────────────────────────── */

function ImageViewer({ doc }) {
  const [fit, setFit] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [natural, setNatural] = useState(null);
  const [areaRef, area] = useElementSize();
  const [failed, setFailed] = useState(false);
  const fitScale = natural && area.width && area.height
    ? Math.min(1, (area.width - 32) / natural.width, (area.height - 32) / natural.height)
    : 1;
  const scale = fit ? fitScale : zoom;
  const changeZoom = (z) => {
    setFit(false);
    setZoom(clampZoom(z));
  };

  if (failed) return <DownloadFallback doc={doc} reason="This picture could not be shown." />;
  return (
    <div className="flex h-full flex-col">
      <Toolbar>
        <ZoomControls percent={Math.round(scale * 100)} fit={fit} onFit={() => setFit(true)}
          onOut={() => changeZoom(scale - 0.1)} onIn={() => changeZoom(scale + 0.1)} />
      </Toolbar>
      <div ref={areaRef} className="min-h-0 flex-1 overflow-auto bg-slate-200 p-4">
        <img
          src={fileUrl(doc)}
          alt={doc.title}
          onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
          onError={() => setFailed(true)}
          className="mx-auto block max-w-none bg-white shadow-lg"
          style={natural ? { width: natural.width * scale, height: natural.height * scale } : { maxWidth: '100%' }}
        />
      </div>
    </div>
  );
}

/* ── Anything else: the download ───────────────────────────────────────── */

export function DownloadFallback({ doc, reason }) {
  return (
    <div className="grid h-full place-items-center bg-slate-50 p-6 text-center">
      <div className="max-w-sm">
        <FileQuestion aria-hidden className="mx-auto mb-3 size-10 text-slate-400" />
        <h3 className="text-sm font-semibold text-slate-900">No preview for this file</h3>
        <p className="mt-1 text-sm text-slate-500">
          {reason || `${String(doc.fileExt ?? 'This').toUpperCase()} files can't be shown here.`} The extracted text is still used by the tutor, summaries, flashcards and quizzes.
        </p>
        <a
          href={fileUrl(doc, true)}
          download={doc.originalFilename}
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
        >
          <Download aria-hidden className="size-4" /> Download {doc.originalFilename}
        </a>
      </div>
    </div>
  );
}
