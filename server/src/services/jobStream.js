import { logger } from '../logger.js';

/**
 * Unified Server-Sent Events (SSE) Hub for background generation jobs.
 * Supports:
 * - Real-time token and item streaming across background jobs
 * - Decoupled subscriber lifetime: browser disconnects do not cancel background execution
 * - Multiple simultaneous subscribers (e.g. multi-tab / window sync)
 * - Durable replay with monotonically increasing event IDs
 * - Fast snapshot hydration for late-joining and reconnecting subscribers
 * - Safe boundary flushes without overwhelming PostgreSQL
 */

const jobStreams = new Map();

function getOrCreateStream(jobId) {
  let stream = jobStreams.get(jobId);
  if (!stream) {
    stream = {
      seq: 1,
      events: [],
      subscribers: new Set(),
      snapshot: {
        jobId,
        status: 'QUEUED',
        progress: { stage: 'Queued for processing', percent: 0 },
        activeSection: null,
        streamedText: '',
        items: [],
        sections: [],
        batches: {},
        combine: {
          activeLevel: null,
          activeGroup: null,
          draft: '',
          completed: {},
        },
        result: null,
        error: null,
      },
      cleanupTimer: null,
    };
    jobStreams.set(jobId, stream);
  }
  if (stream.cleanupTimer) {
    clearTimeout(stream.cleanupTimer);
    stream.cleanupTimer = null;
  }
  return stream;
}

/**
 * Hydrate in-memory stream snapshot from existing database row (for server restart or late subscribe).
 */
export function hydrateJobSnapshot(job) {
  if (!job?.id) return;
  const stream = getOrCreateStream(job.id);
  stream.snapshot.status = job.status ?? stream.snapshot.status;
  if (job.progress) {
    stream.snapshot.progress = job.progress;
    if (Array.isArray(job.progress.partials)) {
      stream.snapshot.items = job.progress.partials.flatMap((p) => p.questions ?? p.cards ?? []);
    }
    if (job.progress.batches && typeof job.progress.batches === 'object') {
      stream.snapshot.batches = { ...stream.snapshot.batches, ...job.progress.batches };
    }
  }
  if (job.result) {
    stream.snapshot.result = job.result;
  }
  if (job.error) {
    stream.snapshot.error = job.error;
  }
}

/**
 * Hydrate summary batches directly from checkpoint state into stream snapshot.
 */
export function hydrateSummaryBatches(jobId, batchesMap = {}, totalBatches = null) {
  if (!jobId || !batchesMap) return;
  const stream = getOrCreateStream(jobId);
  if (!stream.snapshot.batches) stream.snapshot.batches = {};
  for (const [idxStr, entry] of Object.entries(batchesMap)) {
    const idx = parseInt(idxStr, 10);
    if (!isNaN(idx) && entry?.text) {
      stream.snapshot.batches[idx] = {
        batchIndex: idx,
        total: totalBatches ?? Object.keys(batchesMap).length,
        text: entry.text,
        status: 'completed',
        reused: true,
      };
    }
  }
}

/**
 * Publish a normalized streaming event to a job's subscribers and event log.
 */
export function publishJobEvent(jobId, eventType, data = {}) {
  const stream = getOrCreateStream(jobId);

  // Update snapshot state
  if (eventType === 'job_progress') {
    stream.snapshot.progress = { ...stream.snapshot.progress, ...data };
    if (data.status) stream.snapshot.status = data.status;
  } else if (eventType === 'text_delta') {
    if (typeof data.text === 'string') {
      stream.snapshot.streamedText += data.text;
    }
    if (data.key) {
      stream.snapshot.activeSection = data.key;
    }
  } else if (eventType === 'clear_draft') {
    stream.snapshot.streamedText = '';
  } else if (eventType === 'card_completed') {
    if (data.card) {
      const exists = stream.snapshot.items.some(
        (c) => c.front === data.card.front && c.back === data.card.back
      );
      if (!exists) stream.snapshot.items.push(data.card);
    }
  } else if (eventType === 'question_completed') {
    if (data.question) {
      const exists = stream.snapshot.items.some(
        (q) => q.prompt === data.question.prompt
      );
      if (!exists) stream.snapshot.items.push(data.question);
    }
  } else if (eventType === 'section_started') {
    if (data.key) {
      stream.snapshot.activeSection = data.key;
      stream.snapshot.streamedText = '';
      const existing = stream.snapshot.sections.find((s) => s.key === data.key);
      if (!existing) {
        stream.snapshot.sections.push({
          key: data.key,
          title: data.title,
          idx: data.idx,
          status: 'GENERATING',
          content: '',
        });
      } else {
        existing.status = 'GENERATING';
      }
    }
  } else if (eventType === 'section_completed') {
    if (data.key) {
      if (stream.snapshot.activeSection === data.key) {
        stream.snapshot.activeSection = null;
        stream.snapshot.streamedText = '';
      }
      const existing = stream.snapshot.sections.find((s) => s.key === data.key);
      if (existing) {
        existing.status = 'COMPLETED';
        existing.content = data.content;
      } else {
        stream.snapshot.sections.push({
          key: data.key,
          title: data.title,
          idx: data.idx,
          status: 'COMPLETED',
          content: data.content,
        });
      }
    }
  } else if (eventType === 'batch_started') {
    if (data.batchIndex != null) {
      if (!stream.snapshot.batches) stream.snapshot.batches = {};
      stream.snapshot.batches[data.batchIndex] = {
        batchIndex: data.batchIndex,
        total: data.total,
        text: '',
        status: 'generating',
      };
    }
  } else if (eventType === 'batch_delta') {
    if (data.batchIndex != null && typeof data.text === 'string') {
      if (!stream.snapshot.batches) stream.snapshot.batches = {};
      if (!stream.snapshot.batches[data.batchIndex]) {
        stream.snapshot.batches[data.batchIndex] = {
          batchIndex: data.batchIndex,
          total: data.total,
          text: '',
          status: 'generating',
        };
      }
      stream.snapshot.batches[data.batchIndex].text += data.text;
    }
  } else if (eventType === 'batch_completed') {
    if (data.batchIndex != null) {
      if (!stream.snapshot.batches) stream.snapshot.batches = {};
      const prevText = stream.snapshot.batches[data.batchIndex]?.text || '';
      stream.snapshot.batches[data.batchIndex] = {
        batchIndex: data.batchIndex,
        total: data.total,
        text: data.text ?? prevText,
        status: 'completed',
        reused: Boolean(data.reused),
      };
    }
  } else if (eventType === 'combine_started') {
    if (!stream.snapshot.combine) {
      stream.snapshot.combine = { activeLevel: null, activeGroup: null, draft: '', completed: {} };
    }
    stream.snapshot.combine.activeLevel = data.level;
    stream.snapshot.combine.activeGroup = data.groupIndex;
    stream.snapshot.combine.draft = '';
    stream.snapshot.combine.isFinalPass = Boolean(data.isFinalPass);
  } else if (eventType === 'combine_delta') {
    if (!stream.snapshot.combine) {
      stream.snapshot.combine = { activeLevel: null, activeGroup: null, draft: '', completed: {} };
    }
    if (data.isFinalPass && typeof data.text === 'string') {
      stream.snapshot.combine.draft += data.text;
    }
  } else if (eventType === 'combine_completed') {
    if (!stream.snapshot.combine) {
      stream.snapshot.combine = { activeLevel: null, activeGroup: null, draft: '', completed: {} };
    }
    const key = `${data.level}_${data.groupIndex}`;
    stream.snapshot.combine.completed[key] = data.text;
    stream.snapshot.combine.draft = '';
    if (data.isFinalPass && typeof data.text === 'string') {
      stream.snapshot.streamedText = data.text;
    }
  } else if (eventType === 'job_completed') {
    stream.snapshot.status = 'COMPLETED';
    stream.snapshot.result = data.result ?? null;
    stream.snapshot.progress = { stage: 'Complete', percent: 100 };
    if (data.result?.content && typeof data.result.content === 'string') {
      stream.snapshot.streamedText = data.result.content;
    }
  } else if (eventType === 'job_failed') {
    stream.snapshot.status = 'FAILED';
    stream.snapshot.error = data.error ?? 'Generation failed';
  } else if (eventType === 'job_cancelled') {
    stream.snapshot.status = 'CANCELLED';
    stream.snapshot.error = data.error ?? 'Generation cancelled by user';
  }

  const eventId = stream.seq++;
  const eventRecord = {
    id: eventId,
    event: eventType,
    data,
    timestamp: Date.now(),
  };

  // Ring buffer capped at 1000 events
  stream.events.push(eventRecord);
  if (stream.events.length > 1000) {
    stream.events.shift();
  }

  // Deliver to all active subscribers
  const payload = `id: ${eventId}\nevent: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of stream.subscribers) {
    try {
      res.write(payload);
    } catch (err) {
      logger.warn('Failed writing SSE payload to subscriber', { jobId, error: err.message });
    }
  }

  // If terminal event, end subscribers and schedule cleanup
  if (
    eventType === 'job_completed' ||
    eventType === 'job_failed' ||
    eventType === 'job_cancelled'
  ) {
    for (const res of stream.subscribers) {
      try {
        res.end();
      } catch {}
    }
    stream.subscribers.clear();
    stream.cleanupTimer = setTimeout(() => {
      jobStreams.delete(jobId);
    }, 10 * 60 * 1000);
  }
}

/**
 * Register an authenticated Express HTTP response as an SSE subscriber.
 */
export function registerJobSubscriber(jobId, res, req) {
  const stream = getOrCreateStream(jobId);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  stream.subscribers.add(res);

  // Periodic heartbeat comment to keep proxies and browsers alive
  const heartbeatTimer = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch {}
  }, 15000);

  // Check for reconnection cursor
  const rawCursor = req.headers['last-event-id'] || req.query?.cursor;
  const cursor = rawCursor != null ? parseInt(rawCursor, 10) : NaN;

  if (Number.isFinite(cursor) && stream.events.some((e) => e.id === cursor)) {
    // Replay missed events
    for (const ev of stream.events) {
      if (ev.id > cursor) {
        res.write(`id: ${ev.id}\nevent: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
      }
    }
  } else {
    // Send full snapshot
    const snapshotId = stream.seq++;
    res.write(
      `id: ${snapshotId}\nevent: job_snapshot\ndata: ${JSON.stringify(stream.snapshot)}\n\n`
    );
  }

  // If already terminal, close subscriber immediately
  if (
    stream.snapshot.status === 'COMPLETED' ||
    stream.snapshot.status === 'FAILED' ||
    stream.snapshot.status === 'CANCELLED'
  ) {
    clearInterval(heartbeatTimer);
    stream.subscribers.delete(res);
    res.end();
    return;
  }

  res.on('close', () => {
    clearInterval(heartbeatTimer);
    stream.subscribers.delete(res);
    // Background execution is never aborted on client disconnect!
  });
}

/**
 * Inspect in-memory snapshot for testing or debugging.
 */
export function getJobSnapshot(jobId) {
  return jobStreams.get(jobId)?.snapshot ?? null;
}

//
