import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getPrimaryLanIp,
  isPrivateNetworkOrigin,
  resolveShareBaseUrl,
} from '../src/lib/network.js';

describe('LAN network origin and share URL helpers', () => {
  const sampleInterfaces = {
    Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    'Ethernet 2': [{ address: '192.168.56.1', family: 'IPv4', internal: false }],
    'Wi-Fi': [{ address: '192.168.29.182', family: 'IPv4', internal: false }],
  };

  it('prefers non-virtual Wi-Fi/LAN IP over host-only .1 adapters', () => {
    expect(getPrimaryLanIp(sampleInterfaces)).toBe('192.168.29.182');
  });

  it('accepts localhost and private LAN origins, rejects public origins', () => {
    expect(isPrivateNetworkOrigin('http://localhost:5173', sampleInterfaces)).toBe(true);
    expect(isPrivateNetworkOrigin('http://192.168.29.182:5173', sampleInterfaces)).toBe(true);
    expect(isPrivateNetworkOrigin('http://10.0.0.5:5173', sampleInterfaces)).toBe(true);
    expect(isPrivateNetworkOrigin('https://evil.example.com', sampleInterfaces)).toBe(false);
  });

  it('uses forwarded browser origin when APP_URL is localhost', () => {
    const req = {
      headers: {
        'x-forwarded-host': '192.168.29.182:5173',
        'x-forwarded-proto': 'http',
      },
    };
    expect(
      resolveShareBaseUrl({ req, configuredAppUrl: 'http://localhost:5173', isTest: false, interfaces: sampleInterfaces })
    ).toBe('http://192.168.29.182:5173');
  });

  it('substitutes primary LAN IP in dev when request came from localhost', () => {
    const req = { headers: { origin: 'http://localhost:5173' } };
    expect(
      resolveShareBaseUrl({ req, configuredAppUrl: 'http://localhost:5173', isTest: false, interfaces: sampleInterfaces })
    ).toBe('http://192.168.29.182:5173');
  });

  it('always preserves explicit non-loopback APP_URL', () => {
    const req = { headers: { 'x-forwarded-host': '192.168.29.182:5173' } };
    expect(
      resolveShareBaseUrl({ req, configuredAppUrl: 'https://studyflow.example.com', isTest: false, interfaces: sampleInterfaces })
    ).toBe('https://studyflow.example.com');
  });
});

describe('generateQuiz error propagation', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('propagates the underlying provider error instead of a generic empty-quiz message', async () => {
    vi.doMock('../src/services/documentSource.js', () => ({
      loadDocumentSource: vi.fn(async () => ({
        doc: { id: 'doc-1', title: 'Notes', fileExt: 'pdf', subjectId: null },
        chunks: [{ content: 'Sample study material about operating systems and concurrency.', pageStart: 1, pageEnd: 1 }],
      })),
      assertGrounded: vi.fn(),
    }));
    vi.doMock('../src/services/ai/config.js', async (importOriginal) => ({
      ...(await importOriginal()),
      resolveAiConfig: vi.fn(async () => ({
        provider: 'openai-compatible',
        model: 'test-model',
        baseUrl: 'http://localhost:11434/v1',
        apiKey: 'k',
      })),
    }));
    const { AiProviderError } = await import('../src/services/ai/provider.js');
    vi.doMock('../src/services/ai/provider.js', async (importOriginal) => ({
      ...(await importOriginal()),
      chatCompletion: vi.fn(async () => {
        throw new AiProviderError('Invalid API key — check Settings', { status: 401, kind: 'auth', transient: false });
      }),
    }));

    const { generateQuiz } = await import('../src/services/ai/quiz.js');
    await expect(
      generateQuiz({ userId: 'u1', documentId: 'doc-1', questionCount: 5 })
    ).rejects.toThrow('Invalid API key — check Settings');
  });
});
//
