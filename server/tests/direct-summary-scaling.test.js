import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  effectiveDirectCharLimit,
  DEFAULT_DIRECT_CHAR_LIMIT,
  LOCAL_DIRECT_CHAR_LIMIT,
} from '../src/services/ai/config.js';
import { isLocalEndpoint } from '../src/services/ai/limiter.js';

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    summary: {
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async () => ({ id: 's1' })),
    },
    settings: {
      findUnique: vi.fn(async () => null),
    },
    document: {
      findUnique: vi.fn(async () => ({ fileExt: 'pdf' })),
    },
  },
  waitForDatabase: vi.fn(),
}));

vi.mock('../src/services/documentSource.js', () => ({
  loadDocumentSource: vi.fn(),
  assertGrounded: vi.fn(),
  assertGroundedVocabulary: vi.fn(),
}));

const mockChat = vi.fn();
vi.mock('../src/services/ai/provider.js', () => ({
  chatCompletion: (...a) => mockChat(...a),
  AiProviderError: class extends Error {},
}));

const { generateSummary } = await import('../src/services/ai/tasks.js');
const { loadDocumentSource } = await import('../src/services/documentSource.js');

describe('Direct Summary Scaling & Local Endpoint Rules', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.AI_DIRECT_CHAR_LIMIT;
  });

  describe('Character Limit Resolution', () => {
    it('sets 14,000 limit for Darkbloom and standard cloud endpoints', () => {
      const darkbloomCfg = { baseUrl: 'https://api.darkbloom.dev/v1', model: 'ternary-bonsai-2-27b' };
      expect(effectiveDirectCharLimit(darkbloomCfg)).toBe(DEFAULT_DIRECT_CHAR_LIMIT);
      expect(effectiveDirectCharLimit(darkbloomCfg)).toBe(14_000);

      const openaiCfg = { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' };
      expect(effectiveDirectCharLimit(openaiCfg)).toBe(DEFAULT_DIRECT_CHAR_LIMIT);
    });

    it('sets 50,000 limit for local AI endpoints (localhost, 127.0.0.1, LAN IP, isLocal)', () => {
      const localCfg1 = { baseUrl: 'http://localhost:4010/v1', model: 'llama-3.3-70b-versatile' };
      expect(isLocalEndpoint(localCfg1)).toBe(true);
      expect(effectiveDirectCharLimit(localCfg1)).toBe(LOCAL_DIRECT_CHAR_LIMIT);
      expect(effectiveDirectCharLimit(localCfg1)).toBe(50_000);

      const localCfg2 = { baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3' };
      expect(effectiveDirectCharLimit(localCfg2)).toBe(50_000);

      const lanCfg = { baseUrl: 'http://192.168.1.50:8000/v1' };
      expect(effectiveDirectCharLimit(lanCfg)).toBe(50_000);

      const explicitLocal = { isLocal: true, baseUrl: 'https://custom-proxy.internal/v1' };
      expect(effectiveDirectCharLimit(explicitLocal)).toBe(50_000);
    });

    it('respects explicit environment variable AI_DIRECT_CHAR_LIMIT', () => {
      process.env.AI_DIRECT_CHAR_LIMIT = '25000';
      const cfg = { baseUrl: 'http://localhost:4010/v1' };
      expect(effectiveDirectCharLimit(cfg)).toBe(25_000);
    });
  });

  describe('Direct vs Map-Reduce Execution', () => {
    it('executes a single direct summary request for a 35k-char document on local endpoint', async () => {
      // 35,000 character document (exceeds 14k Darkbloom limit, but fits within 50k local limit)
      const mediumChunks = [
        { idx: 0, content: 'A'.repeat(15_000), pageStart: 1, pageEnd: 5 },
        { idx: 1, content: 'B'.repeat(20_000), pageStart: 6, pageEnd: 10 },
      ];
      loadDocumentSource.mockResolvedValue({
        chunks: mediumChunks,
        unit: 'slide',
        doc: { fileExt: 'pptx' },
        source: 'markdown',
      });

      mockChat.mockResolvedValue({
        text: '## Overview\nComplete unified summary of the 35k char document.\n\n## Key Points\n- Point 1\n- Point 2',
        model: 'llama-3.3-70b-versatile',
      });

      const localCfg = {
        baseUrl: 'http://localhost:4010/v1',
        model: 'llama-3.3-70b-versatile',
        provider: 'openai-compatible',
      };

      const result = await generateSummary({
        documentId: 'doc-medium',
        userId: 'user-1',
        kind: 'COMPACT',
        cfg: localCfg,
      });

      expect(result).toBeTruthy();
      // Should invoke chatCompletion exactly ONCE in direct mode!
      expect(mockChat).toHaveBeenCalledTimes(1);
    });

    it('falls back to map-reduce for oversized documents (>50k chars) even on local endpoint', async () => {
      // 60,000 character document (exceeds 50k local direct limit)
      const largeChunks = Array.from({ length: 6 }, (_, i) => ({
        idx: i,
        content: `Chunk ${i}: ${'x'.repeat(10_000)}`,
        pageStart: i + 1,
        pageEnd: i + 1,
      }));

      loadDocumentSource.mockResolvedValue({
        chunks: largeChunks,
        unit: 'page',
        doc: { fileExt: 'pdf' },
        source: 'markdown',
      });

      mockChat.mockResolvedValue({
        text: 'Section summary content with **definitions** and **theorems**.',
        model: 'llama-3.3-70b-versatile',
      });

      const localCfg = {
        baseUrl: 'http://localhost:4010/v1',
        model: 'llama-3.3-70b-versatile',
        provider: 'openai-compatible',
      };

      await generateSummary({
        documentId: 'doc-large',
        userId: 'user-1',
        kind: 'COMPACT',
        cfg: localCfg,
      });

      // Oversized document MUST run map-reduce, resulting in multiple calls
      expect(mockChat.mock.calls.length).toBeGreaterThan(1);
    });
  });
});
//
