import { useEffect, useRef, useState, useCallback } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import { fetchFile } from '../api.js';
import { Spinner, ErrorState, Button } from './ui.jsx';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * Client-side PDF viewer: renders pages to canvas via pdfjs.
 * The file never leaves the owner's session (fetched with credentials,
 * owner-scoped server-side).
 */
export default function PdfViewer({ documentId, jumpTo }) {
  const canvasRef = useRef(null);
  const renderTaskRef = useRef(null);
  const [pdf, setPdf] = useState(null);
  const [error, setError] = useState(null);
  const [pageNum, setPageNum] = useState(1);
  const [scale, setScale] = useState(1.2);
  const [rendering, setRendering] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let loaded = null;
    setPdf(null);
    setError(null);
    setPageNum(1);
    (async () => {
      try {
        const blob = await fetchFile(`/documents/${documentId}/file`);
        const data = await blob.arrayBuffer();
        const task = pdfjsLib.getDocument({ data, isEvalSupported: false });
        loaded = await task.promise;
        if (!cancelled) setPdf(loaded);
        else loaded.destroy();
      } catch (err) {
        if (!cancelled) setError(err);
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
        setScale((s) => Math.max(s, 1)); // keep current zoom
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
          <Button variant="secondary" size="icon" aria-label="Zoom out" onClick={() => setScale((s) => Math.max(0.5, +(s - 0.2).toFixed(1)))}>
            <ZoomOut aria-hidden className="size-4" />
          </Button>
          <span className="w-12 text-center text-sm text-slate-600">{Math.round(scale * 100)}%</span>
          <Button variant="secondary" size="icon" aria-label="Zoom in" onClick={() => setScale((s) => Math.min(3, +(s + 0.2).toFixed(1)))}>
            <ZoomIn aria-hidden className="size-4" />
          </Button>
        </div>
        {rendering && <span className="ml-2 text-xs text-slate-400">rendering…</span>}
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-slate-200 p-4">
        <div className="mx-auto w-fit shadow-lg">
          <canvas ref={canvasRef} className="bg-white" />
        </div>
      </div>
    </div>
  );
}
//
