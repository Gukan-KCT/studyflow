import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { UploadCloud, FileUp } from 'lucide-react';
import { api, ApiError } from '../api.js';
import { Button, Modal, Field, Select } from './ui.jsx';

const ACCEPT = '.pdf,.docx,.pptx,.txt,.md,.png,.jpg,.jpeg,.webp';
const MAX_MB = 25;

export default function UploadModal({ open, onClose, subjects, defaultSubjectId }) {
  const queryClient = useQueryClient();
  const inputRef = useRef(null);
  const [file, setFile] = useState(null);
  const [subjectId, setSubjectId] = useState(defaultSubjectId || '');
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);

  const upload = useMutation({
    mutationFn: (formData) => api.post('/documents', formData, { timeoutMs: 120_000 }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['documents'] });
      close();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Upload failed'),
  });

  const close = () => {
    setFile(null);
    setTitle('');
    setError('');
    upload.reset();
    onClose();
  };

  const pickFile = (f) => {
    setError('');
    if (!f) return;
    const ext = `.${(f.name.split('.').pop() || '').toLowerCase()}`;
    if (!ACCEPT.split(',').includes(ext)) {
      setError(`Unsupported type "${ext}". Supported: PDF, DOCX, PPTX, TXT, MD, PNG, JPG, WebP`);
      return;
    }
    if (f.size > MAX_MB * 1024 * 1024) {
      setError(`File exceeds the ${MAX_MB}MB limit`);
      return;
    }
    setFile(f);
    if (!title) setTitle(f.name.replace(/\.[^.]+$/, ''));
  };

  const submit = (e) => {
    e.preventDefault();
    setError('');
    if (!file) {
      setError('Choose a file first');
      return;
    }
    const formData = new FormData();
    formData.append('file', file);
    if (title.trim()) formData.append('title', title.trim());
    if (subjectId) formData.append('subjectId', subjectId);
    upload.mutate(formData);
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="Upload a document"
      footer={
        <>
          <Button variant="secondary" onClick={close} type="button">
            Cancel
          </Button>
          <Button onClick={submit} loading={upload.isPending} disabled={!file}>
            <UploadCloud aria-hidden className="size-4" /> Upload
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        {!file ? (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              pickFile(e.dataTransfer.files?.[0]);
            }}
            className={`flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
              dragging ? 'border-indigo-400 bg-indigo-50' : 'border-slate-300 hover:border-indigo-300 hover:bg-slate-50'
            }`}
          >
            <FileUp aria-hidden className="size-8 text-slate-400" />
            <span className="text-sm font-medium text-slate-700">Click to choose or drop a file here</span>
            <span className="text-xs text-slate-400">PDF, Word, PowerPoint, TXT or image — up to {MAX_MB}MB</span>
          </button>
        ) : (
          <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-800">{file.name}</p>
              <p className="text-xs text-slate-500">{(file.size / 1024).toFixed(0)} KB</p>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => setFile(null)}>
              Change
            </Button>
          </div>
        )}
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => pickFile(e.target.files?.[0])}
        />

        <Field label="Title">
          <input
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Biology lecture notes"
          />
        </Field>

        <Field label="Subject (optional)">
          <Select value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
            <option value="">Unfiled</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>

        {error && (
          <div role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">
            {error}
          </div>
        )}
      </form>
    </Modal>
  );
}
//
