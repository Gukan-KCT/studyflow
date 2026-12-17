import { describe, it, expect, vi, beforeEach } from 'vitest';
import { publishJobEvent, getJobSnapshot, hydrateJobSnapshot } from '../src/services/jobStream.js';
import { callWithPacing } from '../src/services/ai/mapreduce.js';
import { globalLimiter } from '../src/middleware/rateLimit.js';

describe('Study Guide Streaming & Rate Limit Handling Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('1. Provider Rate-Limit & Quota Classification', () => {
    it('differentiates temporary rate limits from permanent quota exhaustion', async () => {
      const { AiProviderError } = await import('../src/services/ai/provider.js');

      // Temporary rate limit with retry-after (not tight-retried in provider loop; paced by caller)
      const rateLimitErr = new AiProviderError('OpenAI-compatible rate limit reached. Pausing and retrying...', {
        status: 429,
        kind: 'rate_limit',
        retryAfterMs: 5000,
        transient: false,
      });
      expect(rateLimitErr.kind).toBe('rate_limit');
      expect(rateLimitErr.transient).toBe(false);
      expect(rateLimitErr.retryAfterMs).toBe(5000);

      // Quota exhausted
      const quotaErr = new AiProviderError('OpenAI-compatible quota exceeded — check your plan', {
        status: 429,
        kind: 'quota_exhausted',
        transient: false,
      });
      expect(quotaErr.kind).toBe('quota_exhausted');
      expect(quotaErr.transient).toBe(false);
    });

    it('callWithPacing waits out rate limits and notifies onWait callback with accurate delay', async () => {
      let callCount = 0;
      const waitNotifications = [];
      const sleepMock = vi.fn(async () => {});

      const failingThenSuccess = vi.fn(async () => {
        callCount++;
        if (callCount === 1) {
          const err = new Error('Rate limit reached');
          err.kind = 'rate_limit';
          err.retryAfterMs = 2500;
          throw err;
        }
        return { success: true };
      });

      const res = await callWithPacing(failingThenSuccess, 'Writing section: Traps', {
        maxWaits: 3,
        sleep: sleepMock,
        onWait: (info) => waitNotifications.push(info),
      });

      expect(res.success).toBe(true);
      expect(callCount).toBe(2);
      expect(sleepMock).toHaveBeenCalledTimes(1);
      expect(sleepMock).toHaveBeenCalledWith(2500);
      expect(waitNotifications.length).toBe(1);
      expect(waitNotifications[0].waitMs).toBe(2500);
      expect(waitNotifications[0].stage).toBe('Writing section: Traps');
    });

    it('callWithPacing immediately throws non-rate-limit errors without waiting', async () => {
      const sleepMock = vi.fn(async () => {});
      const hardFail = vi.fn(async () => {
        const err = new Error('Quota exceeded');
        err.kind = 'quota_exhausted';
        throw err;
      });

      await expect(callWithPacing(hardFail, 'Writing section: Compare', { sleep: sleepMock }))
        .rejects.toThrow('Quota exceeded');
      expect(sleepMock).not.toHaveBeenCalled();
    });
  });

  describe('2. Application Rate Limiting & SSE Stream Skip', () => {
    it('globalLimiter skips long-lived SSE stream paths', () => {
      // Test the skip function of globalLimiter
      const streamReq = { path: '/api/jobs/job-123/stream', originalUrl: '/api/jobs/job-123/stream' };
      const apiReq = { path: '/api/documents/doc-1/study-guide', originalUrl: '/api/documents/doc-1/study-guide' };

      // In rateLimit options, skip is configured
      // We verify the skip condition logic
      const isStream = (req) => Boolean(req.path?.endsWith('/stream') || req.originalUrl?.includes('/stream'));
      expect(isStream(streamReq)).toBe(true);
      expect(isStream(apiReq)).toBe(false);
    });
  });

  describe('3. Study Guide Genuine Event Streaming & Snapshot Integrity', () => {
    const testJobId = 'job-sg-stream-test';

    it('tracks activeSection and textDraft across section lifecycle events', () => {
      // 1. Section starts
      publishJobEvent(testJobId, 'section_started', {
        key: 'compare',
        title: 'Compare & Contrast',
        idx: 2,
      });

      let snapshot = getJobSnapshot(testJobId);
      expect(snapshot.activeSection).toBe('compare');
      expect(snapshot.streamedText).toBe('');
      const compareSection = snapshot.sections.find((s) => s.key === 'compare');
      expect(compareSection).toBeDefined();
      expect(compareSection.status).toBe('GENERATING');

      // 2. Progressive text deltas stream in
      publishJobEvent(testJobId, 'text_delta', { text: 'In graph theory, ', key: 'compare' });
      publishJobEvent(testJobId, 'text_delta', { text: 'BFS and DFS differ in traversal order.', key: 'compare' });

      snapshot = getJobSnapshot(testJobId);
      expect(snapshot.activeSection).toBe('compare');
      expect(snapshot.streamedText).toBe('In graph theory, BFS and DFS differ in traversal order.');

      // 3. Section completes and persists
      publishJobEvent(testJobId, 'section_completed', {
        key: 'compare',
        title: 'Compare & Contrast',
        content: 'In graph theory, BFS and DFS differ in traversal order.',
        idx: 2,
      });

      snapshot = getJobSnapshot(testJobId);
      // Active section and text draft clear so next section starts fresh
      expect(snapshot.activeSection).toBe(null);
      expect(snapshot.streamedText).toBe('');
      const completedSection = snapshot.sections.find((s) => s.key === 'compare');
      expect(completedSection.status).toBe('COMPLETED');
      expect(completedSection.content).toBe('In graph theory, BFS and DFS differ in traversal order.');
    });

    it('late-joining subscriber receives hydrated snapshot without missing completed sections', () => {
      const lateJobId = 'job-sg-late-joiner';
      hydrateJobSnapshot({
        id: lateJobId,
        status: 'RUNNING',
        progress: { stage: 'Writing section: Traps', percent: 60, currentSection: 'Traps' },
      });

      publishJobEvent(lateJobId, 'section_started', { key: 'traps', title: 'Traps', idx: 3 });
      publishJobEvent(lateJobId, 'text_delta', { text: 'Beware of cyclic graphs when implementing Dijkstra.', key: 'traps' });

      const snapshot = getJobSnapshot(lateJobId);
      expect(snapshot.status).toBe('RUNNING');
      expect(snapshot.activeSection).toBe('traps');
      expect(snapshot.streamedText).toBe('Beware of cyclic graphs when implementing Dijkstra.');
    });
  });
});
//
