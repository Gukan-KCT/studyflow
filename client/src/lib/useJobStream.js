import { useState, useEffect, useRef, useCallback } from 'react';
import { api } from '../api.js';

function normalizeCardKey(card) {
  return String(card?.front ?? '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 120);
}

function normalizeQuestionKey(q) {
  return String(q?.prompt ?? '')
    .trim()
    .toLowerCase()
    .replace(/[.,/#!$%^&*;:{}=\-_`~()?"']/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 120);
}

function normalizePracticeQuestionKey(q) {
  return String(q?.question ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function mergeStreamItems(existing, incoming) {
  const out = [];
  const seenCards = new Set();
  const seenQuestions = new Set();
  const seenPracticeQuestions = new Set();
  const push = (item) => {
    if (!item || typeof item !== 'object') return;
    if ('front' in item && 'back' in item) {
      const key = normalizeCardKey(item);
      if (!key || seenCards.has(key)) return;
      seenCards.add(key);
      out.push(item);
    } else if ('question' in item && 'answer' in item) {
      const key = normalizePracticeQuestionKey(item);
      if (!key || seenPracticeQuestions.has(key)) return;
      seenPracticeQuestions.add(key);
      out.push(item);
    } else if ('prompt' in item) {
      const key = normalizeQuestionKey(item);
      if (!key || seenQuestions.has(key)) return;
      seenQuestions.add(key);
      out.push(item);
    } else {
      out.push(item);
    }
  };
  for (const item of existing ?? []) push(item);
  for (const item of incoming ?? []) push(item);
  // Preserve explicit question ordering when idx is provided
  if (out.length > 1 && out.every((x) => typeof x?.idx === 'number')) {
    out.sort((a, b) => a.idx - b.idx);
  }
  return out;
}

/**
 * Reusable frontend streaming client for background generation jobs.
 * Features:
 * - Genuine real-time token, section, card, and question streaming
 * - Decoupled lifecycle: tab switching or unmounting detaches subscriber without cancelling job
 * - Monotonic event cursor tracking with Last-Event-ID reconnection
 * - Snapshot hydration for immediate draft state on late join or page refresh
 * - RAF batching for smooth 60fps text updates without React render choking
 * - Explicit user cancellation support
 */
export function useJobStream(jobId, options = {}) {
  const callbacksRef = useRef(options);
  useEffect(() => {
    callbacksRef.current = options;
  });

  const { enabled = true } = options;

  const [status, setStatus] = useState('idle'); // idle | connecting | streaming | completed | failed | cancelled
  const [progress, setProgress] = useState({ stage: '', percent: 0 });
  const [activeSection, setActiveSection] = useState(null);
  const [textDraft, setTextDraft] = useState('');
  const [streamedText, setStreamedText] = useState('');
  const [items, setItems] = useState([]);
  const [sections, setSections] = useState([]);
  const [batches, setBatches] = useState({});
  const [activeBatchIndex, setActiveBatchIndex] = useState(null);
  const [combineDraft, setCombineDraft] = useState('');
  const [combineState, setCombineState] = useState({ activeLevel: null, activeGroup: null, completed: {} });
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [isCancelling, setIsCancelling] = useState(false);

  const lastEventIdRef = useRef(null);
  const abortControllerRef = useRef(null);
  const activeSectionRef = useRef(null);
  const completedSectionKeysRef = useRef(new Set());
  const textBufferRef = useRef('');
  const batchesBufferRef = useRef({});
  const combineBufferRef = useRef('');
  const rafRef = useRef(null);
  const rafBatchesRef = useRef(null);
  const rafCombineRef = useRef(null);
  const retryTimeoutRef = useRef(null);
  const retryCountRef = useRef(0);
  const terminalRef = useRef(false);

  // Batched state update for text deltas using requestAnimationFrame
  const scheduleTextFlush = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      if (textBufferRef.current !== undefined) {
        setTextDraft(textBufferRef.current);
        setStreamedText(textBufferRef.current);
      }
    });
  }, []);

  const scheduleBatchesFlush = useCallback(() => {
    if (rafBatchesRef.current) return;
    rafBatchesRef.current = requestAnimationFrame(() => {
      rafBatchesRef.current = null;
      setBatches({ ...batchesBufferRef.current });
    });
  }, []);

  const scheduleCombineFlush = useCallback(() => {
    if (rafCombineRef.current) return;
    rafCombineRef.current = requestAnimationFrame(() => {
      rafCombineRef.current = null;
      setCombineDraft(combineBufferRef.current);
    });
  }, []);

  const cancelJob = useCallback(async () => {
    if (!jobId || isCancelling) return;
    setIsCancelling(true);
    try {
      await api.post(`/jobs/${jobId}/cancel`);
      setStatus('cancelled');
    } catch (err) {
      setError(err?.message || 'Cancellation failed');
    } finally {
      setIsCancelling(false);
    }
  }, [jobId, isCancelling]);

  useEffect(() => {
    if (!enabled || !jobId) {
      setStatus('idle');
      return;
    }

    lastEventIdRef.current = null;
    completedSectionKeysRef.current = new Set();
    terminalRef.current = false;
    let isMounted = true;

    async function connect() {
      if (!isMounted || terminalRef.current) return;

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setStatus((prev) => (prev === 'idle' ? 'connecting' : prev));

      try {
        const headers = {
          Accept: 'text/event-stream',
        };
        if (lastEventIdRef.current != null) {
          headers['Last-Event-ID'] = String(lastEventIdRef.current);
        }

        const res = await fetch(`/api/jobs/${jobId}/stream`, {
          credentials: 'same-origin',
          headers,
          signal: controller.signal,
        });

        if (!res.ok) {
          if (res.status === 404 || res.status === 403) {
            terminalRef.current = true;
            if (isMounted) {
              setStatus('failed');
              setError(res.status === 404 ? 'Job not found' : 'Access denied');
            }
            return;
          }
          throw new Error(`Stream request failed (${res.status})`);
        }

        if (isMounted) {
          setStatus('streaming');
          retryCountRef.current = 0;
        }

        const reader = res.body?.getReader();
        if (!reader) throw new Error('ReadableStream not supported');

        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let currentEvent = 'message';
        let currentDataLines = [];

        const processEvent = (event, dataStr) => {
          if (!isMounted) return;
          let data = {};
          try {
            data = JSON.parse(dataStr);
          } catch {}

          if (event === 'job_snapshot') {
            if (data.status) setStatus(data.status.toLowerCase());
            if (data.progress) {
              setProgress(data.progress);
              callbacksRef.current.onProgress?.(data.progress);
            }
            if (data.activeSection) {
              activeSectionRef.current = data.activeSection;
              setActiveSection(data.activeSection);
            }
            if (typeof data.streamedText === 'string') {
              textBufferRef.current = data.streamedText;
              setTextDraft(data.streamedText);
              setStreamedText(data.streamedText);
              scheduleTextFlush();
            }
            if (Array.isArray(data.items)) {
              setItems((prev) => mergeStreamItems(prev, data.items));
            }
            if (Array.isArray(data.sections)) {
              for (const s of data.sections) {
                if (s?.status === 'COMPLETED' && s.key) completedSectionKeysRef.current.add(s.key);
              }
              setSections(data.sections);
            }
            if (data.batches && typeof data.batches === 'object') {
              batchesBufferRef.current = { ...data.batches };
              setBatches(data.batches);
            }
            if (data.combine) {
              if (typeof data.combine.draft === 'string') {
                combineBufferRef.current = data.combine.draft;
                setCombineDraft(data.combine.draft);
              }
              setCombineState(data.combine);
            }
            if (data.result) {
              setResult(data.result);
              callbacksRef.current.onComplete?.(data.result);
            }
            if (data.error) {
              setError(data.error);
              callbacksRef.current.onError?.(data.error);
            }
            if (data.status === 'COMPLETED' || data.status === 'FAILED' || data.status === 'CANCELLED') {
              terminalRef.current = true;
            }
          } else if (event === 'job_progress') {
            setProgress(data);
            callbacksRef.current.onProgress?.(data);
          } else if (event === 'text_delta') {
            const chunk = data.text || data.delta;
            if (chunk) {
              if (data.key) {
                activeSectionRef.current = data.key;
                setActiveSection(data.key);
              }
              textBufferRef.current += chunk;
              scheduleTextFlush();
              callbacksRef.current.onDelta?.(chunk);
            }
          } else if (event === 'clear_draft') {
            textBufferRef.current = '';
            setTextDraft('');
            setStreamedText('');
          } else if (event === 'card_completed') {
            if (data.card) {
              setItems((prev) => mergeStreamItems(prev, [data.card]));
              callbacksRef.current.onCard?.(data.card);
            }
          } else if (event === 'question_completed') {
            if (data.question) {
              setItems((prev) => mergeStreamItems(prev, [data.question]));
              callbacksRef.current.onQuestion?.(data.question);
            }
          } else if (event === 'section_started') {
            if (data.key) {
              activeSectionRef.current = data.key;
              setActiveSection(data.key);
              textBufferRef.current = '';
              setTextDraft('');
            }
            setSections((prev) => {
              const existing = prev.find((s) => s.key === data.key);
              if (!existing) {
                return [...prev, { key: data.key, title: data.title, idx: data.idx, status: 'GENERATING' }];
              }
              return prev.map((s) => (s.key === data.key ? { ...s, status: 'GENERATING' } : s));
            });
            callbacksRef.current.onSection?.(data);
          } else if (event === 'section_completed') {
            if (data.key && activeSectionRef.current === data.key) {
              activeSectionRef.current = null;
              setActiveSection(null);
              textBufferRef.current = '';
              setTextDraft('');
            }
            if (data.key) completedSectionKeysRef.current.add(data.key);
            setSections((prev) => {
              const existing = prev.find((s) => s.key === data.key);
              if (!existing) {
                return [...prev, { key: data.key, title: data.title, content: data.content, idx: data.idx, status: 'COMPLETED', errorMessage: null }];
              }
              return prev.map((s) => (s.key === data.key ? { ...s, content: data.content, status: 'COMPLETED', errorMessage: null } : s));
            });
            callbacksRef.current.onSection?.(data);
          } else if (event === 'section_failed') {
            if (data.key && completedSectionKeysRef.current.has(data.key)) return;
            if (data.key && activeSectionRef.current === data.key) {
              activeSectionRef.current = null;
              setActiveSection(null);
              textBufferRef.current = '';
              setTextDraft('');
            }
            setSections((prev) => {
              const existing = prev.find((s) => s.key === data.key);
              if (existing?.status === 'COMPLETED') return prev;
              if (!existing) {
                return [...prev, { key: data.key, title: data.title, idx: data.idx, status: 'FAILED', content: null, errorMessage: data.error }];
              }
              return prev.map((s) => (s.key === data.key ? { ...s, status: 'FAILED', errorMessage: data.error } : s));
            });
            callbacksRef.current.onSectionFailed?.(data);
            callbacksRef.current.onSection?.(data);
          } else if (event === 'batch_started') {
            if (data.batchIndex != null) {
              setActiveBatchIndex(data.batchIndex);
              const updated = {
                batchIndex: data.batchIndex,
                total: data.total,
                text: '',
                status: 'generating',
              };
              batchesBufferRef.current = {
                ...batchesBufferRef.current,
                [data.batchIndex]: updated,
              };
              setBatches((prev) => ({ ...prev, [data.batchIndex]: updated }));
              callbacksRef.current.onBatchStarted?.(data);
            }
          } else if (event === 'batch_delta') {
            const chunk = data.text || data.delta;
            if (chunk && data.batchIndex != null) {
              setActiveBatchIndex(data.batchIndex);
              const existing = batchesBufferRef.current[data.batchIndex];
              const prevText = existing?.text || '';
              batchesBufferRef.current = {
                ...batchesBufferRef.current,
                [data.batchIndex]: {
                  batchIndex: data.batchIndex,
                  total: data.total ?? existing?.total,
                  text: prevText + chunk,
                  status: 'generating',
                },
              };
              scheduleBatchesFlush();
              callbacksRef.current.onBatchDelta?.(data);
            }
          } else if (event === 'batch_completed') {
            if (data.batchIndex != null) {
              const existing = batchesBufferRef.current[data.batchIndex];
              const updated = {
                batchIndex: data.batchIndex,
                total: data.total ?? existing?.total,
                text: data.text ?? existing?.text ?? '',
                status: 'completed',
                reused: Boolean(data.reused),
              };
              batchesBufferRef.current = {
                ...batchesBufferRef.current,
                [data.batchIndex]: updated,
              };
              setBatches((prev) => ({ ...prev, [data.batchIndex]: updated }));
              callbacksRef.current.onBatchCompleted?.(data);
            }
          } else if (event === 'combine_started') {
            combineBufferRef.current = '';
            setCombineDraft('');
            setCombineState((prev) => ({
              ...prev,
              activeLevel: data.level,
              activeGroup: data.groupIndex,
              isFinalPass: Boolean(data.isFinalPass),
            }));
            callbacksRef.current.onCombineStarted?.(data);
          } else if (event === 'combine_delta') {
            const chunk = data.text || data.delta;
            if (chunk) {
              // Canonical live reading text arrives via `text_delta`; keep
              // `combineDraft` separate so final-combine tokens never double.
              if (data.isFinalPass) {
                combineBufferRef.current += chunk;
                scheduleCombineFlush();
              }
              callbacksRef.current.onCombineDelta?.(data);
            }
          } else if (event === 'combine_completed') {
            combineBufferRef.current = '';
            setCombineDraft('');
            const key = `${data.level}_${data.groupIndex}`;
            setCombineState((prev) => ({
              ...prev,
              completed: {
                ...prev.completed,
                [key]: data.text,
              },
            }));
            callbacksRef.current.onCombineCompleted?.(data);
          } else if (event === 'job_completed') {
            terminalRef.current = true;
            setStatus('completed');
            setResult(data.result);
            setProgress({ stage: 'Complete', percent: 100 });
            callbacksRef.current.onComplete?.(data.result);
          } else if (event === 'job_failed') {
            terminalRef.current = true;
            setStatus('failed');
            setError(data.error || 'Generation failed');
            callbacksRef.current.onError?.(data.error);
          } else if (event === 'job_cancelled') {
            terminalRef.current = true;
            setStatus('cancelled');
            setError(data?.error || 'Generation cancelled by user');
            callbacksRef.current.onCancel?.(data);
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          let newlineIdx;
          while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
            let line = buffer.slice(0, newlineIdx);
            buffer = buffer.slice(newlineIdx + 1);
            if (line.endsWith('\r')) line = line.slice(0, -1);

            if (line === '') {
              if (currentDataLines.length > 0) {
                processEvent(currentEvent, currentDataLines.join('\n'));
                currentDataLines = [];
              }
              currentEvent = 'message';
              continue;
            }

            if (line.startsWith(':')) continue; // Heartbeat comment

            if (line.startsWith('id:')) {
              const idVal = line.slice(3).trim();
              lastEventIdRef.current = idVal;
            } else if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              currentDataLines.push(line.slice(5).trim());
            }
          }
        }
      } catch (err) {
        if (!isMounted || controller.signal.aborted || terminalRef.current) return;

        // Auto-reconnect with exponential backoff if not in terminal state
        if (retryCountRef.current < 5) {
          const delay = Math.min(1000 * Math.pow(2, retryCountRef.current), 10000);
          retryCountRef.current += 1;
          retryTimeoutRef.current = setTimeout(() => {
            if (isMounted && !terminalRef.current) connect();
          }, delay);
        } else {
          setStatus('failed');
          setError('Lost connection to generation job — refresh to check status');
        }
      }
    }

    connect();

    return () => {
      isMounted = false;
      abortControllerRef.current?.abort();
      if (retryTimeoutRef.current) clearTimeout(retryTimeoutRef.current);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (rafBatchesRef.current) cancelAnimationFrame(rafBatchesRef.current);
      if (rafCombineRef.current) cancelAnimationFrame(rafCombineRef.current);
    };
  }, [jobId, enabled, scheduleTextFlush, scheduleBatchesFlush, scheduleCombineFlush]);

  const sortedBatchIndices = Object.keys(batches)
    .map(Number)
    .sort((a, b) => a - b);

  // Derived for diagnostics, tests, or inspection; never exposed to user summary reading area
  const workingDraft = sortedBatchIndices
    .map((idx) => batches[idx]?.text?.trim())
    .filter(Boolean)
    .join('\n\n');

  // Strictly expose ONLY the final synthesized summary (streamedText).
  // Intermediate map batches (workingDraft) and intermediate combine passes
  // remain internal to the processing pipeline and must NEVER appear in the
  // user-facing summary reading area.
  const continuousText = streamedText.trim();

  const isSynthesizing = Boolean(
    streamedText.trim() ||
    progress?.stage?.toLowerCase()?.includes('writing')
  );
  const isDrafting = !isSynthesizing && (status === 'streaming' || status === 'connecting');

  return {
    status,
    progress,
    activeSection,
    textDraft,
    streamedText,
    items,
    sections,
    batches,
    activeBatchIndex,
    combineDraft,
    combineState,
    workingDraft,
    continuousText,
    isSynthesizing,
    isDrafting,
    result,
    error,
    isCancelling,
    cancel: cancelJob,
    isStreaming: status === 'streaming' || status === 'connecting',
  };
}

//
