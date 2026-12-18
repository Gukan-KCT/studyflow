import { useState, useRef, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  UploadCloud, FileText, Sparkles, Plus, Trash2, Eye, Edit3,
  CheckCircle2, AlertTriangle, Printer, BookOpen, Clock, Settings,
  Loader2, RefreshCw, Check, X, FileCheck, Layers, HelpCircle
} from 'lucide-react';
import { api, ApiError } from '../api.js';
import { useDocumentJobs } from '../lib/useJobs.js';
import {
  Button, Card, Badge, Modal, Input, Textarea, Select,
  Spinner, EmptyState, ErrorState, ProgressBar
} from './ui.jsx';
import ModelPaperViewer from './ModelPaperViewer.jsx';
import { formatBytes, formatDate } from '../lib/format.js';
import clsx from 'clsx';

export default function ModelPapersTab({ document: doc }) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef(null);

  // Active view states
  const [selectedPaperId, setSelectedPaperId] = useState(null);
  const [selectedSampleIds, setSelectedSampleIds] = useState([]);
  const [previewSample, setPreviewSample] = useState(null);
  const [editingBlueprint, setEditingBlueprint] = useState(null);
  const [isGenerateModalOpen, setIsGenerateModalOpen] = useState(false);
  const [paperTitleInput, setPaperTitleInput] = useState('');
  const [selectedBlueprintId, setSelectedBlueprintId] = useState('');
  const [actionError, setActionError] = useState(null);
  const [actionSuccess, setActionSuccess] = useState(null);

  // 1. Queries
  const { data: sampleData, isLoading: loadingSamples, refetch: refetchSamples } = useQuery({
    queryKey: ['sample-papers', doc.id],
    queryFn: () => api.get(`/documents/${doc.id}/sample-papers`),
  });

  const { data: blueprintData, isLoading: loadingBlueprints, refetch: refetchBlueprints } = useQuery({
    queryKey: ['blueprints', doc.id],
    queryFn: () => api.get(`/documents/${doc.id}/blueprints`),
  });

  const { data: papersData, isLoading: loadingPapers, refetch: refetchPapers } = useQuery({
    queryKey: ['model-papers', doc.id],
    queryFn: () => api.get(`/documents/${doc.id}/model-papers`),
  });

  // Selected paper full details query
  const { data: activePaperData, isLoading: loadingActivePaper } = useQuery({
    queryKey: ['model-paper-detail', selectedPaperId],
    queryFn: () => api.get(`/model-papers/${selectedPaperId}`),
    enabled: Boolean(selectedPaperId),
  });

  // Background jobs for model paper generation
  const { jobs: docJobs } = useDocumentJobs(doc.id);
  const activeGenJob = useMemo(() => {
    return docJobs.find((j) => j.type === 'MODEL_PAPER' && (j.status === 'QUEUED' || j.status === 'RUNNING'));
  }, [docJobs]);

  const samplePapers = sampleData?.samplePapers || [];
  const blueprints = blueprintData?.blueprints || [];
  const modelPapers = papersData?.modelPapers || [];
  const approvedBlueprint = blueprints.find((b) => b.isApproved) || blueprints[0];

  // 2. Mutations
  const uploadMutation = useMutation({
    mutationFn: async (file) => {
      const formData = new FormData();
      formData.append('file', file);
      return api.post(`/documents/${doc.id}/sample-papers`, formData);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sample-papers', doc.id] });
      setActionSuccess('Sample question paper uploaded and processed successfully.');
      setTimeout(() => setActionSuccess(null), 4000);
    },
    onError: (err) => {
      setActionError(err.message || 'Failed to upload sample paper');
    },
  });

  const deleteSampleMutation = useMutation({
    mutationFn: (sampleId) => api.delete(`/sample-papers/${sampleId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sample-papers', doc.id] });
      queryClient.invalidateQueries({ queryKey: ['blueprints', doc.id] });
    },
    onError: (err) => setActionError(err.message),
  });

  const analyzeMutation = useMutation({
    mutationFn: (samplePaperIds) =>
      api.post(`/documents/${doc.id}/sample-papers/analyze`, { samplePaperIds }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['blueprints', doc.id] });
      setActionSuccess('Examination pattern analyzed and blueprint generated!');
      setTimeout(() => setActionSuccess(null), 5000);
    },
    onError: (err) => setActionError(err.message || 'Pattern analysis failed'),
  });

  const saveBlueprintMutation = useMutation({
    mutationFn: ({ id, data }) => api.put(`/blueprints/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['blueprints', doc.id] });
      setEditingBlueprint(null);
      setActionSuccess('Blueprint updated successfully.');
      setTimeout(() => setActionSuccess(null), 3000);
    },
    onError: (err) => setActionError(err.message || 'Failed to save blueprint'),
  });

  const approveBlueprintMutation = useMutation({
    mutationFn: (blueprintId) => api.post(`/blueprints/${blueprintId}/approve`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['blueprints', doc.id] });
      setActionSuccess('Blueprint approved for question paper generation.');
      setTimeout(() => setActionSuccess(null), 3000);
    },
    onError: (err) => setActionError(err.message),
  });

  const generatePaperMutation = useMutation({
    mutationFn: ({ blueprintId, title }) =>
      api.post(`/documents/${doc.id}/model-papers`, { blueprintId, title }),
    onSuccess: () => {
      setIsGenerateModalOpen(false);
      queryClient.invalidateQueries({ queryKey: ['document-jobs', doc.id] });
      queryClient.invalidateQueries({ queryKey: ['model-papers', doc.id] });
      setActionSuccess('Model question paper generation started in the background.');
      setTimeout(() => setActionSuccess(null), 4000);
    },
    onError: (err) => setActionError(err.message || 'Failed to start generation'),
  });

  const deletePaperMutation = useMutation({
    mutationFn: (paperId) => api.delete(`/model-papers/${paperId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['model-papers', doc.id] });
      if (selectedPaperId) setSelectedPaperId(null);
    },
    onError: (err) => setActionError(err.message),
  });

  // Handler for file upload
  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      uploadMutation.mutate(file);
    }
    e.target.value = '';
  };

  // If a paper is being viewed, render the Paper Viewer
  if (selectedPaperId) {
    if (loadingActivePaper) return <Spinner label="Loading model question paper..." />;
    if (!activePaperData?.paper) {
      return (
        <ErrorState
          title="Paper not found"
          onRetry={() => setSelectedPaperId(null)}
        />
      );
    }
    return (
      <ModelPaperViewer
        paper={activePaperData.paper}
        onBack={() => {
          setSelectedPaperId(null);
          refetchPapers();
        }}
        subjectName={doc.subject?.name}
      />
    );
  }

  return (
    <div className="space-y-8">
      {/* Notifications */}
      {actionError && (
        <div role="alert" className="flex items-center justify-between rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <div className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0 text-rose-600" />
            <span>{actionError}</span>
          </div>
          <button onClick={() => setActionError(null)} className="text-rose-500 hover:text-rose-700">
            <X className="size-4" />
          </button>
        </div>
      )}

      {actionSuccess && (
        <div role="status" className="flex items-center justify-between rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
            <span>{actionSuccess}</span>
          </div>
          <button onClick={() => setActionSuccess(null)} className="text-emerald-500 hover:text-emerald-700">
            <X className="size-4" />
          </button>
        </div>
      )}

      {/* Active Generation Banner */}
      {activeGenJob && (
        <Card className="border-indigo-200 bg-indigo-50/60 p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Loader2 className="size-6 animate-spin text-indigo-600 shrink-0" />
              <div>
                <h4 className="text-sm font-semibold text-slate-900">
                  Generating Model Question Paper: {activeGenJob.title || 'In progress'}
                </h4>
                <p className="text-xs text-slate-600">
                  {activeGenJob.progress?.stage || 'Synthesizing original grounded examination questions section by section…'}
                </p>
              </div>
            </div>
            <div className="w-full md:w-48">
              <ProgressBar value={activeGenJob.progress?.percent || 15} />
            </div>
          </div>
        </Card>
      )}

      {/* ── PART 1: SAMPLE QUESTION PAPERS LIBRARY (SOURCE B) ───────────────── */}
      <Card className="p-6" data-tour="papers-samples">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-4 border-b border-slate-100 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="size-5 text-indigo-600" />
              <h3 className="text-base font-semibold text-slate-900">
                1. Reference Sample Question Papers (Pattern Source)
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-500 max-w-2xl">
              Upload past question papers or format templates. StudyFlow extracts sections, marks, internal choices, and question styles to construct an academic blueprint. Reference questions are never copied into the generated papers.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              accept=".pdf,.docx,.pptx"
              className="hidden"
            />
            <Button
              variant="secondary"
              size="sm"
              loading={uploadMutation.isPending}
              onClick={() => fileInputRef.current?.click()}
            >
              <UploadCloud aria-hidden className="size-4" /> Upload Sample Paper
            </Button>
            {samplePapers.length > 0 && (
              <Button
                variant="primary"
                size="sm"
                loading={analyzeMutation.isPending}
                disabled={samplePapers.length === 0}
                onClick={() => {
                  const idsToAnalyze = selectedSampleIds.length > 0
                    ? selectedSampleIds
                    : samplePapers.map((s) => s.id);
                  analyzeMutation.mutate(idsToAnalyze);
                }}
              >
                <Sparkles aria-hidden className="size-4" />
                {selectedSampleIds.length > 0
                  ? `Analyze Pattern (${selectedSampleIds.length})`
                  : 'Analyze Pattern'}
              </Button>
            )}
          </div>
        </div>

        {loadingSamples ? (
          <Spinner label="Loading reference papers…" />
        ) : samplePapers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center bg-slate-50/50">
            <UploadCloud className="mx-auto size-8 text-slate-400" />
            <h4 className="mt-2 text-sm font-semibold text-slate-900">No sample question papers uploaded</h4>
            <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto">
              Upload past university examination papers or syllabus test formats (PDF, DOCX) to analyze their structure.
            </p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-4"
              onClick={() => fileInputRef.current?.click()}
            >
              Upload Sample Paper
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="text-xs text-slate-400 px-1 pb-1">
              Select one or more papers to guide the blueprint analyzer:
            </div>
            {samplePapers.map((sp) => {
              const isSelected = selectedSampleIds.includes(sp.id);
              return (
                <div
                  key={sp.id}
                  className={clsx(
                    'flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 transition-colors text-sm',
                    isSelected ? 'border-indigo-300 bg-indigo-50/40' : 'border-slate-200 hover:bg-slate-50'
                  )}
                >
                  <div className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedSampleIds([...selectedSampleIds, sp.id]);
                        } else {
                          setSelectedSampleIds(selectedSampleIds.filter((id) => id !== sp.id));
                        }
                      }}
                      className="size-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <FileText className="size-5 text-slate-400" />
                    <div>
                      <div className="font-medium text-slate-900">{sp.originalFilename}</div>
                      <div className="text-xs text-slate-500">
                        {formatBytes(sp.sizeBytes)} · {sp.pageCount ? `${sp.pageCount} pages · ` : ''}
                        {sp.charCount ? `${sp.charCount.toLocaleString()} chars · ` : ''}
                        Uploaded {formatDate(sp.createdAt)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Badge tone={sp.status === 'READY' ? 'green' : sp.status === 'PROCESSING' ? 'indigo' : 'amber'}>
                      {sp.status}
                    </Badge>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setPreviewSample(sp)}
                      title="Preview extracted content"
                    >
                      <Eye className="size-4 text-slate-500" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => deleteSampleMutation.mutate(sp.id)}
                      title="Delete sample paper"
                    >
                      <Trash2 className="size-4 text-rose-500" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* ── PART 2: EXAMINATION BLUEPRINT & PATTERN ─────────────────────────── */}
      <Card className="p-6" data-tour="papers-blueprint">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-4 border-b border-slate-100 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <BookOpen className="size-5 text-indigo-600" />
              <h3 className="text-base font-semibold text-slate-900">
                2. Examination Blueprint & Mathematical Marks Distribution
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-500 max-w-2xl">
              Defines the sections, choice rules (compulsory, internal choice OR, or N out of M), and total marks. You can inspect and fine-tune every rule before generating model papers.
            </p>
          </div>

          {approvedBlueprint && (
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setEditingBlueprint(JSON.parse(JSON.stringify(approvedBlueprint)))}
              >
                <Edit3 aria-hidden className="size-4" /> Edit Blueprint
              </Button>
              {!approvedBlueprint.isApproved && (
                <Button
                  variant="primary"
                  size="sm"
                  loading={approveBlueprintMutation.isPending}
                  onClick={() => approveBlueprintMutation.mutate(approvedBlueprint.id)}
                >
                  <Check aria-hidden className="size-4" /> Approve Blueprint
                </Button>
              )}
            </div>
          )}
        </div>

        {loadingBlueprints ? (
          <Spinner label="Loading blueprint..." />
        ) : !approvedBlueprint ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center bg-slate-50/50">
            <BookOpen className="mx-auto size-8 text-slate-400" />
            <h4 className="mt-2 text-sm font-semibold text-slate-900">No blueprint generated yet</h4>
            <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto">
              Upload a sample paper and click "Analyze Pattern" above to automatically extract the examination blueprint.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Header info */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
              <div>
                <span className="text-xs text-slate-500 font-medium">Exam Title:</span>
                <p className="text-sm font-bold text-slate-900">{approvedBlueprint.title}</p>
              </div>
              <div>
                <span className="text-xs text-slate-500 font-medium">Duration:</span>
                <p className="text-sm font-bold text-slate-900">{approvedBlueprint.durationMinutes} Minutes</p>
              </div>
              <div>
                <span className="text-xs text-slate-500 font-medium">Maximum Marks:</span>
                <p className="text-sm font-bold text-slate-900">{approvedBlueprint.totalMarks} Marks</p>
              </div>
              <div>
                <span className="text-xs text-slate-500 font-medium">Status:</span>
                <div>
                  <Badge tone={approvedBlueprint.isApproved ? 'green' : 'amber'}>
                    {approvedBlueprint.isApproved ? 'Approved Pattern' : 'Draft / Unapproved'}
                  </Badge>
                </div>
              </div>
            </div>

            {/* General instructions preview */}
            {approvedBlueprint.instructions?.length > 0 && (
              <div className="text-xs text-slate-700 bg-white p-3 rounded-lg border border-slate-200">
                <span className="font-semibold text-slate-900">Instructions:</span>
                <ul className="list-disc pl-5 mt-1 space-y-0.5 text-slate-600">
                  {approvedBlueprint.instructions.map((inst, i) => (
                    <li key={i}>{inst}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Sections table */}
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs font-sans">
                <thead className="bg-slate-100 text-slate-700 uppercase font-bold text-[11px] border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 px-3">Section</th>
                    <th className="py-2.5 px-3">Type</th>
                    <th className="py-2.5 px-3">Total Qs</th>
                    <th className="py-2.5 px-3">To Attempt</th>
                    <th className="py-2.5 px-3">Marks / Q</th>
                    <th className="py-2.5 px-3">Choice Rule</th>
                    <th className="py-2.5 px-3 text-right">Section Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {(approvedBlueprint.sections || []).map((sec, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/50">
                      <td className="py-2.5 px-3 font-semibold text-slate-900">{sec.name}</td>
                      <td className="py-2.5 px-3 text-slate-600">{sec.questionType}</td>
                      <td className="py-2.5 px-3 text-slate-600">{sec.totalQuestions}</td>
                      <td className="py-2.5 px-3 font-medium text-slate-900">{sec.questionsToAttempt}</td>
                      <td className="py-2.5 px-3 text-slate-600">{sec.marksPerQuestion}</td>
                      <td className="py-2.5 px-3">
                        <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                          {sec.choiceRule === 'INTERNAL_CHOICE'
                            ? 'Either / Or'
                            : sec.choiceRule === 'N_OF_M'
                            ? `${sec.questionsToAttempt} of ${sec.totalQuestions}`
                            : 'All Compulsory'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-bold text-slate-900">
                        {sec.totalMarks} Marks
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-slate-50 font-bold border-t border-slate-200">
                  <tr>
                    <td colSpan={6} className="py-2.5 px-3 text-right text-slate-700">
                      Calculated Total Maximum Marks:
                    </td>
                    <td className="py-2.5 px-3 text-right text-indigo-700 font-extrabold">
                      {approvedBlueprint.totalMarks} Marks
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}
      </Card>

      {/* ── PART 3: GENERATED MODEL QUESTION PAPERS (SOURCE A) ──────────────── */}
      <Card className="p-6" data-tour="papers-generated">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-4 border-b border-slate-100 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <FileCheck className="size-5 text-indigo-600" />
              <h3 className="text-base font-semibold text-slate-900">
                3. Generated Model Question Papers (Study Material Grounded)
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-500 max-w-2xl">
              Model question papers generated from the actual concepts, units, and markdown notes of this document, structured strictly according to the approved examination blueprint.
            </p>
          </div>

          <Button
            variant="primary"
            size="sm"
            disabled={!approvedBlueprint}
            onClick={() => {
              setPaperTitleInput(`Model Question Paper ${modelPapers.length + 1}`);
              setSelectedBlueprintId(approvedBlueprint.id);
              setIsGenerateModalOpen(true);
            }}
          >
            <Plus aria-hidden className="size-4" /> Generate Model Paper
          </Button>
        </div>

        {loadingPapers ? (
          <Spinner label="Loading model papers…" />
        ) : modelPapers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center bg-slate-50/50">
            <FileText className="mx-auto size-8 text-slate-400" />
            <h4 className="mt-2 text-sm font-semibold text-slate-900">No model question papers generated yet</h4>
            <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto">
              Once a blueprint is approved, click "Generate Model Paper" to create an exam-standard paper complete with answers and marking schemes.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {modelPapers.map((paper) => {
              const qCount = (paper.sections || []).reduce(
                (sum, s) => sum + (s.questions?.length || 0),
                0
              );
              return (
                <div
                  key={paper.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-sm hover:border-indigo-300 transition-all hover:shadow-md"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="font-bold text-slate-900 text-sm leading-snug line-clamp-2">
                        {paper.title}
                      </h4>
                      <Badge tone="indigo">
                        {paper.totalMarks} Marks
                      </Badge>
                    </div>

                    <div className="mt-3 space-y-1 text-xs text-slate-500 font-sans">
                      <div className="flex items-center gap-1.5">
                        <Clock className="size-3.5 text-slate-400" />
                        <span>{paper.durationMinutes} Minutes</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Layers className="size-3.5 text-slate-400" />
                        <span>{paper.sections?.length || 0} Sections · {qCount} Questions</span>
                      </div>
                      <div className="text-[11px] text-slate-400 pt-1">
                        Created {formatDate(paper.createdAt)}
                      </div>
                    </div>
                  </div>

                  <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-3">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => setSelectedPaperId(paper.id)}
                    >
                      <Eye aria-hidden className="size-3.5" /> View Paper
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => deletePaperMutation.mutate(paper.id)}
                      title="Delete paper"
                    >
                      <Trash2 className="size-4 text-rose-500" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* ── MODAL: PREVIEW SAMPLE EXTRACTED TEXT ────────────────────────────── */}
      <Modal
        open={Boolean(previewSample)}
        onClose={() => setPreviewSample(null)}
        title={previewSample ? `Sample Paper: ${previewSample.originalFilename}` : 'Preview'}
        footer={
          <Button variant="secondary" size="sm" onClick={() => setPreviewSample(null)}>
            Close
          </Button>
        }
      >
        {previewSample && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-500 border-b pb-2">
              <span>{formatBytes(previewSample.sizeBytes)} · {previewSample.charCount || 0} characters</span>
              <Badge tone={previewSample.status === 'READY' ? 'green' : 'amber'}>
                {previewSample.status}
              </Badge>
            </div>
            <div className="max-h-96 overflow-y-auto rounded-lg bg-slate-50 p-4 font-mono text-xs text-slate-800 whitespace-pre-wrap">
              {previewSample.extractedText || 'No extracted text available.'}
            </div>
          </div>
        )}
      </Modal>

      {/* ── MODAL: EDIT BLUEPRINT ───────────────────────────────────────────── */}
      {editingBlueprint && (
        <Modal
          open={Boolean(editingBlueprint)}
          onClose={() => setEditingBlueprint(null)}
          title="Edit Examination Blueprint"
          footer={
            <>
              <Button variant="secondary" size="sm" onClick={() => setEditingBlueprint(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                loading={saveBlueprintMutation.isPending}
                onClick={() => {
                  saveBlueprintMutation.mutate({
                    id: editingBlueprint.id,
                    data: {
                      title: editingBlueprint.title,
                      durationMinutes: Number(editingBlueprint.durationMinutes),
                      totalMarks: Number(editingBlueprint.totalMarks),
                      instructions: editingBlueprint.instructions,
                      sections: editingBlueprint.sections.map((s) => ({
                        ...s,
                        totalQuestions: Number(s.totalQuestions),
                        questionsToAttempt: Number(s.questionsToAttempt),
                        marksPerQuestion: Number(s.marksPerQuestion),
                        totalMarks: Number(s.totalMarks),
                      })),
                    },
                  });
                }}
              >
                Save Changes
              </Button>
            </>
          }
        >
          <div className="space-y-4 max-h-[70vh] overflow-y-auto p-1">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700">Exam Title</label>
                <Input
                  value={editingBlueprint.title}
                  onChange={(e) => setEditingBlueprint({ ...editingBlueprint, title: e.target.value })}
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700">Duration (Minutes)</label>
                <Input
                  type="number"
                  value={editingBlueprint.durationMinutes}
                  onChange={(e) => setEditingBlueprint({ ...editingBlueprint, durationMinutes: e.target.value })}
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700">Total Marks</label>
                <Input
                  type="number"
                  value={editingBlueprint.totalMarks}
                  onChange={(e) => setEditingBlueprint({ ...editingBlueprint, totalMarks: e.target.value })}
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700">Instructions (one per line)</label>
              <Textarea
                rows={3}
                value={(editingBlueprint.instructions || []).join('\n')}
                onChange={(e) =>
                  setEditingBlueprint({
                    ...editingBlueprint,
                    instructions: e.target.value.split('\n').filter(Boolean),
                  })
                }
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold text-slate-800 uppercase tracking-wide">
                  Sections & Choice Rules
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const newSection = {
                      name: `PART ${String.fromCharCode(65 + editingBlueprint.sections.length)}`,
                      questionType: 'DESCRIPTIVE',
                      totalQuestions: 5,
                      questionsToAttempt: 5,
                      marksPerQuestion: 2,
                      choiceRule: 'ALL_COMPULSORY',
                      totalMarks: 10,
                    };
                    setEditingBlueprint({
                      ...editingBlueprint,
                      sections: [...editingBlueprint.sections, newSection],
                    });
                  }}
                >
                  <Plus className="size-3" /> Add Section
                </Button>
              </div>

              <div className="space-y-3">
                {editingBlueprint.sections.map((sec, idx) => (
                  <div key={idx} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900">Section {idx + 1}</span>
                      <button
                        type="button"
                        onClick={() => {
                          const updated = editingBlueprint.sections.filter((_, i) => i !== idx);
                          setEditingBlueprint({ ...editingBlueprint, sections: updated });
                        }}
                        className="text-rose-500 hover:text-rose-700"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>

                    <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
                      <div className="col-span-2">
                        <label className="text-[10px] text-slate-500">Name</label>
                        <Input
                          value={sec.name}
                          onChange={(e) => {
                            const updated = [...editingBlueprint.sections];
                            updated[idx].name = e.target.value;
                            setEditingBlueprint({ ...editingBlueprint, sections: updated });
                          }}
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-500">Total Qs</label>
                        <Input
                          type="number"
                          value={sec.totalQuestions}
                          onChange={(e) => {
                            const updated = [...editingBlueprint.sections];
                            updated[idx].totalQuestions = Number(e.target.value);
                            setEditingBlueprint({ ...editingBlueprint, sections: updated });
                          }}
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-500">To Attempt</label>
                        <Input
                          type="number"
                          value={sec.questionsToAttempt}
                          onChange={(e) => {
                            const updated = [...editingBlueprint.sections];
                            const att = Number(e.target.value);
                            updated[idx].questionsToAttempt = att;
                            updated[idx].totalMarks = att * updated[idx].marksPerQuestion;
                            setEditingBlueprint({ ...editingBlueprint, sections: updated });
                          }}
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-500">Marks/Q</label>
                        <Input
                          type="number"
                          value={sec.marksPerQuestion}
                          onChange={(e) => {
                            const updated = [...editingBlueprint.sections];
                            const mpq = Number(e.target.value);
                            updated[idx].marksPerQuestion = mpq;
                            updated[idx].totalMarks = updated[idx].questionsToAttempt * mpq;
                            setEditingBlueprint({ ...editingBlueprint, sections: updated });
                          }}
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-500">Rule</label>
                        <Select
                          value={sec.choiceRule}
                          onChange={(e) => {
                            const updated = [...editingBlueprint.sections];
                            updated[idx].choiceRule = e.target.value;
                            setEditingBlueprint({ ...editingBlueprint, sections: updated });
                          }}
                        >
                          <option value="ALL_COMPULSORY">Compulsory</option>
                          <option value="INTERNAL_CHOICE">Either/Or</option>
                          <option value="N_OF_M">N of M</option>
                        </Select>
                      </div>
                    </div>
                    <div className="text-right font-semibold text-slate-800">
                      Section Total: {sec.totalMarks || (sec.questionsToAttempt * sec.marksPerQuestion)} Marks
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* ── MODAL: GENERATE MODEL PAPER ─────────────────────────────────────── */}
      <Modal
        open={isGenerateModalOpen}
        onClose={() => setIsGenerateModalOpen(false)}
        title="Generate Model Question Paper"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setIsGenerateModalOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={generatePaperMutation.isPending}
              onClick={() => {
                generatePaperMutation.mutate({
                  blueprintId: selectedBlueprintId,
                  title: paperTitleInput.trim() || 'Model Question Paper',
                });
              }}
            >
              Start Generation
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-500">
            StudyFlow will ground all questions in your uploaded document's markdown notes while following the exact sections, marks, and choice rules defined by the blueprint.
          </p>

          <div>
            <label className="text-xs font-semibold text-slate-700">Question Paper Title</label>
            <Input
              value={paperTitleInput}
              onChange={(e) => setPaperTitleInput(e.target.value)}
              placeholder="e.g. Model Question Paper 1 - Midterm"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700">Examination Blueprint</label>
            <Select
              value={selectedBlueprintId}
              onChange={(e) => setSelectedBlueprintId(e.target.value)}
            >
              {blueprints.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.title} ({b.totalMarks} Marks · {b.durationMinutes} min) {b.isApproved ? '★ Approved' : ''}
                </option>
              ))}
            </Select>
          </div>
        </div>
      </Modal>
    </div>
  );
}
//
