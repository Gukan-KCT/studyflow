import { useEffect, useRef, useState, useCallback } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ChevronLeft, ChevronRight, MoveHorizontal, ZoomIn, ZoomOut } from 'lucide-react';
import { ApiError } from '../api.js';
import { Spinner, ErrorState, Button } from './ui.jsx';
import useElementSize from '../lib/useElementSize.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * Client-side PDF viewer: renders pages to canvas via pdfjs.
 * The file never leaves the owner's session (fetched with credentials,
 * owner-scoped server-side). pdf.js asks for byte ranges, so a long PDF opens
 * without downloading the whole file first and pages arrive as they are read.
 */
export default function PdfViewer({ documentId, jumpTo, toolbarExtra = null }) {
  const canvasRef = useRef(null);
  const renderTaskRef = useRef(null);
  const [pdf, setPdf] = useState(null);
  const [error, setError] = useState(null);
  const [pageNum, setPageNum] = useState(1);
  const [zoom, setZoom] = useState(1.2);
  const [fit, setFit] = useState(true);
  const [pageWidth, setPageWidth] = useState(null); // the page's width at 100%
  const [rendering, setRendering] = useState(false);
  const [areaRef, { width: areaWidth }] = useElementSize();
  // Fit: as wide as the viewer (less its padding), within the zoom limits
  const scale = fit && pageWidth && areaWidth ? Math.min(3, Math.max(0.3, (areaWidth - 32) / pageWidth)) : zoom;
  const changeZoom = (next) => {
    setFit(false);
    setZoom(Math.min(3, Math.max(0.5, +next.toFixed(1))));
  };

  useEffect(() => {
    let cancelled = false;
    let loaded = null;
    setPdf(null);
    setError(null);
    setPageNum(1);
    (async () => {
      try {
        const task = pdfjsLib.getDocument({
          url: `/api/documents/${documentId}/file`,
          withCredentials: true,
          isEvalSupported: false,
          disableStream: true, // ranges only, not the whole file alongside them
          disableAutoFetch: true,
          rangeChunkSize: 256 * 1024,
        });
        loaded = await task.promise;
        if (!cancelled) setPdf(loaded);
        else loaded.destroy();
      } catch (err) {
        // pdf.js reports HTTP failures with the status; say it the app's way
        if (!cancelled) setError(err?.status ? new ApiError(err.status, err.status === 404 ? 'This file is no longer available.' : 'Could not load the PDF.') : err);
      }
    })();
    return () => {
      cancelled = true;
      loaded?.destroy();
    };
  }, [documentId]);

  const renderPage = useCallback(async () => {
    if (!pdf || !canvasRef.current) return;
    renderTaskRef.current?.cancel();
    setRendering(true);
    try {
      const page = await pdf.getPage(pageNum);
      setPageWidth(page.getViewport({ scale: 1 }).width);
      const viewport = page.getViewport({ scale });
      const canvas = canvasRef.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      const ctx = canvas.getContext('2d');
      const task = page.render({
        canvasContext: ctx,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      renderTaskRef.current = task;
      await task.promise;
    } catch (err) {
      if (err?.name !== 'RenderingCancelledException') setError(err);
    } finally {
      setRendering(false);
    }
  }, [pdf, pageNum, scale]);

  useEffect(() => {
    renderPage();
    return () => renderTaskRef.current?.cancel();
  }, [renderPage]);

  // Citation jump handed down by the document page; waits for the PDF to load
  useEffect(() => {
    const page = Number(jumpTo?.page);
    if (pdf && page >= 1 && page <= pdf.numPages) setPageNum(page);
  }, [pdf, jumpTo]);

  // Citation jumps from the AI tutor
  useEffect(() => {
    const onJump = (e) => {
      const page = Number(e.detail);
      if (pdf && page >= 1 && page <= pdf.numPages) {
        setPageNum(page);
      }
    };
    window.addEventListener('sf:jump-page', onJump);
    return () => window.removeEventListener('sf:jump-page', onJump);
  }, [pdf]);

  if (error) return <ErrorState error={error} title="Could not open PDF" />;
  if (!pdf) return <Spinner label="Opening PDF…" />;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2">
        <div className="flex items-center gap-1">
          <Button variant="secondary" size="icon" aria-label="Previous page" disabled={pageNum <= 1} onClick={() => setPageNum((p) => Math.max(1, p - 1))}>
            <ChevronLeft aria-hidden className="size-4" />
          </Button>
          <span className="min-w-24 text-center text-sm text-slate-600">
            Page <input
              className="w-10 rounded border border-slate-300 px-1 text-center"
              value={pageNum}
              onChange={(e) => {
                const n = parseInt(e.target.value, 10);
                if (n >= 1 && n <= pdf.numPages) setPageNum(n);
              }}
              aria-label="Page number"
            /> of {pdf.numPages}
          </span>
          <Button variant="secondary" size="icon" aria-label="Next page" disabled={pageNum >= pdf.numPages} onClick={() => setPageNum((p) => Math.min(pdf.numPages, p + 1))}>
            <ChevronRight aria-hidden className="size-4" />
          </Button>
        </div>
        <div className="mx-2 h-5 w-px bg-slate-200" aria-hidden />
        <div className="flex items-center gap-1">
          <Button variant="secondary" size="icon" aria-label="Zoom out" onClick={() => changeZoom(scale - 0.2)}>
            <ZoomOut aria-hidden className="size-4" />
          </Button>
          <span className="w-12 text-center text-sm text-slate-600" aria-live="polite">{Math.round(scale * 100)}%</span>
          <Button variant="secondary" size="icon" aria-label="Zoom in" onClick={() => changeZoom(scale + 0.2)}>
            <ZoomIn aria-hidden className="size-4" />
          </Button>
          <Button variant={fit ? 'primary' : 'secondary'} size="sm" aria-pressed={fit} onClick={() => setFit(true)} title="Fit the page to the width of the viewer">
            <MoveHorizontal aria-hidden className="size-4" /> Fit width
          </Button>
        </div>
        {rendering && <span className="ml-2 text-xs text-slate-400">rendering…</span>}
        {toolbarExtra}
      </div>
      <div ref={areaRef} className="min-h-0 flex-1 overflow-auto bg-slate-200 p-4">
        <div className="mx-auto w-fit shadow-lg">
          <canvas ref={canvasRef} className="bg-white" />
        </div>
      </div>
    </div>
  );
}
//
