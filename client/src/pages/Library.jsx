import { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import {
  Upload, FileText, Plus, Trash2, FolderPlus, FileScan, AlertTriangle,
  Loader2, FolderClosed, Layers,
} from 'lucide-react';
import { api, ApiError } from '../api.js';
import PageShell from '../components/PageShell.jsx';
import UploadModal from '../components/UploadModal.jsx';
import {
  Card, Button, EmptyState, ErrorState, Spinner, Badge, Modal, Input,
} from '../components/ui.jsx';
import { formatBytes, formatDate, DOC_TYPE_META, unitLabel } from '../lib/format.js';

const STATUS_META = {
  PENDING: { label: 'Queued', tone: 'slate', pulse: false },
  PROCESSING: { label: 'Processing', tone: 'indigo', pulse: true },
  READY: { label: 'Ready', tone: 'green', pulse: false },
  NEEDS_OCR: { label: 'Needs OCR', tone: 'amber', pulse: false },
  FAILED: { label: 'Failed', tone: 'red', pulse: false },
};

function StatusBadge({ status }) {
  const meta = STATUS_META[status] ?? STATUS_META.PENDING;
  return (
    <Badge tone={meta.tone}>
      {meta.pulse && <Loader2 aria-hidden className="size-3 animate-spin" />}
      {meta.label}
    </Badge>
  );
}

function AddSubjectForm({ onDone }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [color, setColor] = useState('#6366f1');
  const [error, setError] = useState('');

  const create = useMutation({
    mutationFn: (body) => api.post('/subjects', body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['subjects'] });
      setName('');
      setError('');
      onDone?.();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not create subject'),
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) create.mutate({ name: name.trim(), color });
      }}
      className="space-y-2"
    >
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Subject name" maxLength={80} autoFocus />
      <div className="flex items-center gap-1.5">
        {['#6366f1', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#0ea5e9'].map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`Color ${c}`}
            aria-pressed={color === c}
            onClick={() => setColor(c)}
            className={`size-5 rounded-full transition-transform ${color === c ? 'ring-2 ring-slate-900 ring-offset-2' : 'hover:scale-110'}`}
            style={{ backgroundColor: c }}
          />
        ))}
      </div>
      {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
      <Button type="submit" size="sm" className="w-full" loading={create.isPending} disabled={!name.trim()}>
        <Plus aria-hidden className="size-4" /> Create subject
      </Button>
    </form>
  );
}

function SubjectList({ subjects, activeId, onSelect }) {
  return (
    <ul className="space-y-0.5">
      <li>
        <button
          onClick={() => onSelect(null)}
          className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
            activeId == null ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <Layers aria-hidden className="size-4" />
          <span className="flex-1 text-left">All documents</span>
        </button>
      </li>
      {subjects.map((s) => (
        <li key={s.id} className="group relative">
          <button
            onClick={() => onSelect(s.id)}
            className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
              activeId === s.id ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: s.color ?? '#94a3b8' }} />
            <span className="flex-1 truncate text-left">{s.name}</span>
            <span className="text-xs text-slate-400 group-hover:opacity-0">{s._count.documents}</span>
          </button>
          <SubjectDelete subject={s} />
        </li>
      ))}
    </ul>
  );
}

function SubjectDelete({ subject }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const del = useMutation({
    mutationFn: () => api.delete(`/subjects/${subject.id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['subjects'] }),
  });
  return (
    <>
      <button
        aria-label={`Delete subject ${subject.name}`}
        onClick={(e) => {
          e.stopPropagation();
          setConfirming(true);
        }}
        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-300 opacity-0 transition-opacity hover:bg-rose-50 hover:text-rose-500 focus-visible:opacity-100 group-hover:opacity-100"
      >
        <Trash2 aria-hidden className="size-3.5" />
      </button>
      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Delete subject?"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button
              variant="danger"
              size="sm"
              loading={del.isPending}
              onClick={async () => {
                await del.mutateAsync();
                setConfirming(false);
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">
          “{subject.name}” will be removed. Documents stay in your library and become unfiled.
        </p>
      </Modal>
    </>
  );
}

function DocumentCard({ doc, onDelete }) {
  const meta = DOC_TYPE_META[doc.fileExt] ?? DOC_TYPE_META.txt;
  return (
    <div className="group relative">
      <Link
        to={`/library/${doc.id}`}
        className="block rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-all hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-md"
      >
        <div className="flex items-start gap-3">
          <div className={`grid size-10 shrink-0 place-items-center rounded-lg bg-slate-50 ${meta.color}`}>
            {doc.status === 'NEEDS_OCR' ? <FileScan aria-hidden className="size-5" /> : <FileText aria-hidden className="size-5" />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="truncate text-sm font-semibold text-slate-900">{doc.title}</h3>
              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-500">{meta.label}</span>
            </div>
            <p className="mt-0.5 truncate text-xs text-slate-400">{doc.originalFilename}</p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <StatusBadge status={doc.status} />
              {doc.subject && (
                <Badge>
                  <span className="size-1.5 rounded-full" style={{ backgroundColor: doc.subject.color ?? '#94a3b8' }} />
                  {doc.subject.name}
                </Badge>
              )}
              {doc.status === 'READY' && doc.pageCount != null && (
                <Badge tone="slate">{doc.pageCount} {unitLabel(doc.fileExt)}{doc.pageCount === 1 ? '' : 's'}</Badge>
              )}
              {doc.status === 'READY' && doc.charCount != null && (
                <Badge tone="slate">{doc.charCount.toLocaleString()} chars</Badge>
              )}
            </div>
            <p className="mt-2 text-xs text-slate-400">
              {formatBytes(doc.sizeBytes)} · {formatDate(doc.createdAt)}
            </p>
          </div>
        </div>
      </Link>
      <button
        aria-label={`Delete ${doc.title}`}
        onClick={onDelete}
        className="absolute right-3 top-3 rounded-md bg-white/80 p-1.5 text-slate-300 opacity-0 shadow-sm backdrop-blur transition-opacity hover:bg-rose-50 hover:text-rose-500 focus-visible:opacity-100 group-hover:opacity-100"
      >
        <Trash2 aria-hidden className="size-4" />
      </button>
    </div>
  );
}

export default function Library() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [subjectFilter, setSubjectFilter] = useState(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [addingSubject, setAddingSubject] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [listError, setListError] = useState('');

  const subjects = useQuery({ queryKey: ['subjects'], queryFn: () => api.get('/subjects') });

  const documents = useQuery({
    queryKey: ['documents', subjectFilter],
    queryFn: () => api.get(`/documents${subjectFilter ? `?subjectId=${subjectFilter}` : ''}`),
    // Poll while any upload is still processing so statuses update live
    refetchInterval: (query) => {
      const docs = query.state.data?.documents ?? [];
      return docs.some((d) => d.status === 'PENDING' || d.status === 'PROCESSING') ? 2000 : false;
    },
  });

  const deleteDoc = useMutation({
    mutationFn: (id) => api.delete(`/documents/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['documents'] });
      setDeleteTarget(null);
    },
    onError: (err) => {
      setListError(err instanceof ApiError ? err.message : 'Delete failed');
      setDeleteTarget(null);
    },
  });

  const activeSubject = useMemo(
    () => subjects.data?.subjects.find((s) => s.id === subjectFilter),
    [subjects.data, subjectFilter]
  );
  const docs = documents.data?.documents ?? [];

  return (
    <PageShell title="Library" description="Your study documents and subject folders">
      <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
        {/* Subjects sidebar */}
        <div className="lg:sticky lg:top-6 lg:self-start">
          <Card className="p-3" data-tour="library-subjects">
            <div className="mb-2 flex items-center justify-between px-1">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Subjects</h2>
              <button
                onClick={() => setAddingSubject((v) => !v)}
                aria-label={addingSubject ? 'Cancel new subject' : 'Add subject'}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-indigo-600"
              >
                <FolderPlus aria-hidden className="size-4" />
              </button>
            </div>
            {addingSubject && (
              <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <AddSubjectForm onDone={() => setAddingSubject(false)} />
              </div>
            )}
            {subjects.status === 'pending' && <Spinner label="" className="py-4" />}
            {subjects.status === 'success' && <SubjectList subjects={subjects.data.subjects} activeId={subjectFilter} onSelect={setSubjectFilter} />}
            {subjects.status === 'error' && <ErrorState error={subjects.error} onRetry={subjects.refetch} />}
          </Card>
        </div>

        {/* Documents */}
        <div>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-700">
              {activeSubject ? activeSubject.name : 'All documents'}
              <span className="ml-2 font-normal text-slate-400">{docs.length}</span>
            </h2>
            <Button onClick={() => setUploadOpen(true)} data-tour="library-upload">
              <Upload aria-hidden className="size-4" /> Upload document
            </Button>
          </div>

          {listError && (
            <div role="alert" className="mb-4 rounded-lg bg-rose-50 px-4 py-2 text-sm text-rose-700">{listError}</div>
          )}

          {documents.status === 'pending' && <Spinner label="Loading documents…" />}
          {documents.status === 'error' && <ErrorState error={documents.error} onRetry={documents.refetch} />}
          {documents.status === 'success' && (
            docs.length === 0 ? (
              <Card data-tour="library-docs">
                <EmptyState
                  icon={Upload}
                  title={subjectFilter ? 'Nothing in this subject yet' : 'No documents yet'}
                  description="Upload a PDF, Word, PowerPoint or text file. StudyFlow extracts the text so AI can summarize, quiz and tutor from it."
                  action={<Button onClick={() => setUploadOpen(true)}><Upload aria-hidden className="size-4" /> Upload document</Button>}
                />
              </Card>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2" data-tour="library-docs">
                {docs.map((doc) => (
                  <DocumentCard key={doc.id} doc={doc} onDelete={() => setDeleteTarget(doc)} />
                ))}
              </div>
            )
          )}
        </div>
      </div>

      <UploadModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        subjects={subjects.data?.subjects ?? []}
        defaultSubjectId={subjectFilter}
      />

      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title="Delete document?"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button variant="danger" size="sm" loading={deleteDoc.isPending} onClick={() => deleteDoc.mutate(deleteTarget.id)}>
              Delete permanently
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">
          “{deleteTarget?.title}” and all its summaries, flashcards, quizzes and chat history will be permanently removed.
        </p>
      </Modal>
    </PageShell>
  );
}
//
