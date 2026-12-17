import { useState, useEffect } from 'react';
import { useParams, Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, Trash2, RotateCcw, FileScan, AlertTriangle, FileText, PenLine,
  MessageSquareText, ListChecks, GraduationCap, Loader2,
} from 'lucide-react';
import { api } from '../api.js';
import PageShell from '../components/PageShell.jsx';
import PdfViewer from '../components/PdfViewer.jsx';
import DocumentRenderer from '../components/DocumentRenderer.jsx';
import SummariesTab from '../components/SummariesTab.jsx';
import FlashcardsTab from '../components/FlashcardsTab.jsx';
import QuizzesTab from '../components/QuizzesTab.jsx';
import StudyGuideTab from '../components/StudyGuideTab.jsx';
import TutorTab from '../components/TutorTab.jsx';
import ModelPapersTab from '../components/ModelPapersTab.jsx';
import {
  Card, Button, Spinner, ErrorState, EmptyState, Badge, Tabs, Modal, ErrorBoundary,
} from '../components/ui.jsx';
import { formatBytes, formatDate, unitLabel, isImageType } from '../lib/format.js';

const TAB_ALIASES = {
  quizzes: 'quiz',
  flashcard: 'flashcards',
  cards: 'flashcards',
  summaries: 'summary',
  documents: 'content',
  document: 'content',
  'model-paper': 'model-papers',
  modelpapers: 'model-papers',
  papers: 'model-papers',
  paper: 'model-papers',
  model_papers: 'model-papers',
};

function normalizeTab(raw) {
  if (!raw) return 'content';
  const lower = raw.toLowerCase();
  return TAB_ALIASES[lower] || lower;
}

const STATUS_BADGE = {
  PENDING: { label: 'Queued', tone: 'slate' },
  PROCESSING: { label: 'Processing', tone: 'indigo' },
  READY: { label: 'Ready', tone: 'green' },
  NEEDS_OCR: { label: 'Needs OCR', tone: 'amber' },
  FAILED: { label: 'Failed', tone: 'red' },
};


function ProcessingNotice({ document: doc, onReprocess }) {
  if (doc.status === 'PROCESSING' || doc.status === 'PENDING') {
    return (
      <Card className="p-8">
        <div className="flex flex-col items-center gap-3 text-center">
          <Loader2 aria-hidden className="size-8 animate-spin text-indigo-500" />
          <h3 className="text-sm font-semibold text-slate-900">
            {doc.status === 'PENDING' ? 'Queued for processing…' : 'Extracting text and building chunks…'}
          </h3>
          <p className="max-w-sm text-sm text-slate-500">Scanned pages are read on this computer and can take a few seconds each. The page updates automatically.</p>
          {onReprocess && (
            <Button variant="secondary" size="sm" className="mt-2 text-slate-600" onClick={onReprocess}>
              <RotateCcw aria-hidden className="size-4" /> Retry extraction
            </Button>
          )}
        </div>
      </Card>
    );
  }
  if (doc.status === 'NEEDS_OCR') {
    return (
      <Card className="border-amber-200 bg-amber-50/60 p-6">
        <div className="flex gap-3">
          <FileScan aria-hidden className="size-6 shrink-0 text-amber-500" />
          <div>
            <h3 className="text-sm font-semibold text-amber-900">No readable text found</h3>
            <p className="mt-1 text-sm text-amber-800">{doc.errorMessage}</p>
            <p className="mt-2 text-sm text-amber-700">
              You can still open the original file to read it, but AI features need extractable text.
            </p>
            <Button variant="secondary" size="sm" className="mt-3" onClick={onReprocess}>
              <RotateCcw aria-hidden className="size-4" /> Try extraction again
            </Button>
          </div>
        </div>
      </Card>
    );
  }
  if (doc.status === 'FAILED') {
    return (
      <Card className="border-rose-200 bg-rose-50/60 p-6">
        <div className="flex gap-3">
          <AlertTriangle aria-hidden className="size-6 shrink-0 text-rose-500" />
          <div>
            <h3 className="text-sm font-semibold text-rose-900">Processing failed</h3>
            <p className="mt-1 text-sm text-rose-800">{doc.errorMessage ?? 'An unexpected error occurred.'}</p>
            <Button variant="secondary" size="sm" className="mt-3" onClick={onReprocess}>
              <RotateCcw aria-hidden className="size-4" /> Retry processing
            </Button>
          </div>
        </div>
      </Card>
    );
  }
  return null;
}

function OriginalImage({ document: doc }) {
  return (
    <div className="border-b border-slate-200 bg-slate-50 p-4">
      <img src={`/api/documents/${doc.id}/file`} alt={doc.title} className="mx-auto max-h-[480px] max-w-full object-contain" />
    </div>
  );
}

export default function DocumentPage() {
  const { documentId } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const [tab, setTabState] = useState(normalizeTab(requestedTab));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionError, setActionError] = useState('');
  // Where the viewer should open after a tutor citation click: {page, at}.
  const [jumpTarget, setJumpTarget] = useState(null);

  // Follow ?tab= only when the URL itself changes (links, back/forward). It used
  // to re-run on every local tab change too: the URL updates a render later, so
  // a citation click (tutor -> content) was immediately bounced back to the
  // stale ?tab=tutor, remounting the tutor and dropping its conversation.
  useEffect(() => {
    if (requestedTab) setTabState(normalizeTab(requestedTab));
  }, [requestedTab]);

  const handleTabChange = (newTab) => {
    setTabState(newTab);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (newTab === 'content') next.delete('tab');
      else next.set('tab', newTab);
      return next;
    }, { replace: true });
  };

  const documentQuery = useQuery({
    queryKey: ['document', documentId],
    queryFn: () => api.get(`/documents/${documentId}`),
    refetchInterval: (query) => {
      const s = query.state.data?.document?.status;
      return s === 'PENDING' || s === 'PROCESSING' ? 2000 : false;
    },
  });

  const del = useMutation({
    mutationFn: () => api.delete(`/documents/${documentId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['documents'] });
      navigate('/library');
    },
    onError: (err) => {
      setActionError(err.message);
      setConfirmDelete(false);
    },
  });

  const reprocess = useMutation({
    mutationFn: () => api.post(`/documents/${documentId}/reprocess`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['document', documentId] }),
    onError: (err) => setActionError(err.message),
  });

  if (documentQuery.status === 'pending') return <Spinner label="Opening document…" />;
  if (documentQuery.status === 'error') {
    return (
      <PageShell>
        <ErrorState error={documentQuery.error} onRetry={documentQuery.refetch} title="Document unavailable" />
      </PageShell>
    );
  }

  const doc = documentQuery.data.document;
  const badge = STATUS_BADGE[doc.status];
  const isReady = doc.status === 'READY';
  const isPdf = doc.fileExt === 'pdf';
  const isImage = isImageType(doc.fileExt);
  const canViewFile = doc.status !== 'PENDING' && doc.status !== 'PROCESSING';

  return (
    <PageShell className="!max-w-7xl" title={null}>
      {/* Header */}
      <div className="mb-4">
        <Link to="/library" className="mb-2 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-indigo-600">
          <ArrowLeft aria-hidden className="size-4" /> Back to library
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-slate-900">{doc.title}</h1>
              <Badge tone={badge.tone}>{badge.label}</Badge>
              {doc.subject && (
                <Badge>
                  <span className="size-1.5 rounded-full" style={{ backgroundColor: doc.subject.color ?? '#94a3b8' }} />
                  {doc.subject.name}
                </Badge>
              )}
            </div>
            <p className="mt-1 text-sm text-slate-500">
              {doc.originalFilename} · {formatBytes(doc.sizeBytes)}
              {doc.status === 'READY' && doc.pageCount != null && ` · ${doc.pageCount} ${unitLabel(doc.fileExt)}${doc.pageCount === 1 ? '' : 's'}`}
              {doc.status === 'READY' && doc.charCount != null && ` · ${doc.charCount.toLocaleString()} characters`}
              {` · added ${formatDate(doc.createdAt)}`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a href={`/api/documents/${doc.id}/file`} download={doc.originalFilename}>
              <Button variant="secondary" size="sm">Download</Button>
            </a>
            <Button variant="ghost" size="sm" className="text-rose-600 hover:bg-rose-50" onClick={() => setConfirmDelete(true)}>
              <Trash2 aria-hidden className="size-4" /> Delete
            </Button>
          </div>
        </div>
        {actionError && (
          <div role="alert" className="mt-3 rounded-lg bg-rose-50 px-4 py-2 text-sm text-rose-700">{actionError}</div>
        )}
      </div>

      {/* Workspace tabs */}
      <Tabs
        className="mb-4"
        value={tab}
        onChange={(newTab) => {
          setJumpTarget(null);
          handleTabChange(newTab);
        }}
        tabs={[
          { value: 'content', label: 'Document' },
          { value: 'guide', label: 'Study Guide', disabled: !isReady },
          { value: 'summary', label: 'Summaries', disabled: !isReady },
          { value: 'flashcards', label: 'Flashcards', disabled: !isReady },
          { value: 'quiz', label: 'Quizzes', disabled: !isReady },
          { value: 'model-papers', label: 'Model Papers', disabled: !isReady },
          { value: 'tutor', label: 'AI Tutor', disabled: !isReady },
        ]}
      />

      <ErrorBoundary key={tab} title="Could not display tab">
        {tab === 'content' && (
          <>
            {!isReady && (
              <ProcessingNotice document={doc} onReprocess={() => reprocess.mutate()} />
            )}
            {isReady && (
              <Card className="overflow-hidden !p-0">
                {isPdf ? (
                  <div className="h-[calc(100vh-320px)] min-h-[480px]">
                    <PdfViewer documentId={doc.id} jumpTo={jumpTarget} />
                  </div>
                ) : (
                  <>
                    {isImage && <OriginalImage document={doc} />}
                    <DocumentRenderer document={doc} jumpTo={jumpTarget} />
                  </>
                )}
              </Card>
            )}
            {!isReady && canViewFile && doc.status !== 'NEEDS_OCR' && null}
            {doc.status === 'NEEDS_OCR' && isImage && (
              <Card className="mt-4 overflow-hidden !p-0">
                <OriginalImage document={doc} />
              </Card>
            )}
            {doc.status === 'NEEDS_OCR' && isPdf && (
              <Card className="mt-4 overflow-hidden !p-0">
                <div className="h-[calc(100vh-420px)] min-h-[360px]">
                  <PdfViewer documentId={doc.id} jumpTo={jumpTarget} />
                </div>
              </Card>
            )}
          </>
        )}
        {tab === 'guide' && isReady && <StudyGuideTab document={doc} />}
        {tab === 'summary' && isReady && <SummariesTab document={doc} />}
        {tab === 'flashcards' && isReady && <FlashcardsTab document={doc} />}
        {tab === 'quiz' && isReady && <QuizzesTab document={doc} />}
        {tab === 'model-papers' && isReady && <ModelPapersTab document={doc} />}
        {tab === 'tutor' && isReady && (
          <TutorTab
            document={doc}
            onJumpToPage={(citation) => {
              // The viewer applies the target once its file/content has loaded
              // (a fixed timeout fired before that on first open, so the jump
              // was lost). No page in the citation: open the document as is.
              setJumpTarget(citation.page ? { page: Number(citation.page), at: Date.now() } : null);
              handleTabChange('content');
            }}
          />
        )}
      </ErrorBoundary>

      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete document?"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" size="sm" loading={del.isPending} onClick={() => del.mutate()}>
              Delete permanently
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">
          “{doc.title}” and all its summaries, flashcards, quizzes and chat history will be permanently removed.
        </p>
      </Modal>
    </PageShell>
  );
}
//
