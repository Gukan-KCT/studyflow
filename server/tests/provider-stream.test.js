import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Readable } from 'node:stream';

// Mock the official SDK before importing provider
vi.mock('@google/genai', () => {
  const generateContent = vi.fn();
  const generateContentStream = vi.fn();
  const GoogleGenAI = vi.fn().mockImplementation(() => ({
    models: { generateContent, generateContentStream },
  }));
  return { GoogleGenAI };
});

process.env.NODE_ENV = 'test';

const { GoogleGenAI } = await import('@google/genai');
const { streamCompletion, parseSseStream, AiProviderError } = await import(
  '../src/services/ai/provider.js'
);

describe('Unified Provider Streaming — parseSseStream', () => {
  it('parses multiple SSE events arriving in a single network chunk', async () => {
    const events = [];
    const chunk =
      'event: message\ndata: {"token":"hello"}\n\n' +
      'event: message\ndata: {"token":" world"}\n\n';

    await parseSseStream([chunk], {
      onEvent: (ev) => events.push(ev),
    });

    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({ event: 'message', data: '{"token":"hello"}' });
    expect(events[1]).toEqual({ event: 'message', data: '{"token":" world"}' });
  });

  it('reconstructs multi-byte UTF-8 characters split across chunk boundaries', async () => {
    const events = [];
    // "🚀" is 4 bytes: 0xF0, 0x9F, 0x99, 0x80
    const fullText = 'data: {"char":"🚀"}\n\n';
    const encoded = new TextEncoder().encode(fullText);

    // Split right in the middle of the 4-byte emoji
    const emojiStart = fullText.indexOf('🚀');
    const splitIndex = new TextEncoder().encode(fullText.slice(0, emojiStart)).length + 2;

    const chunk1 = encoded.subarray(0, splitIndex);
    const chunk2 = encoded.subarray(splitIndex);

    await parseSseStream([chunk1, chunk2], {
      onEvent: (ev) => events.push(ev),
    });

    expect(events).toHaveLength(1);
    const parsed = JSON.parse(events[0].data);
    expect(parsed.char).toBe('🚀');
  });

  it('ignores comments and heartbeat lines', async () => {
    const events = [];
    const stream = [
      ': ping\n\n',
      'data: {"status":"active"}\n\n',
      ': another comment\n',
      '\n',
    ];

    await parseSseStream(stream, {
      onEvent: (ev) => events.push(ev),
    });

    expect(events).toHaveLength(1);
    expect(events[0].data).toBe('{"status":"active"}');
  });
});

describe('Unified Provider Streaming — streamCompletion', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  it('streams tokens progressively from OpenAI-compatible SSE endpoints', async () => {
    const sseChunks = [
      'data: {"id":"1","choices":[{"delta":{"content":"Study"},"finish_reason":null}]}\n\n',
      'data: {"id":"1","choices":[{"delta":{"content":"Flow"},"finish_reason":null}]}\n\n',
      'data: {"id":"1","choices":[{"delta":{"content":" rocks"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}\n\n',
      'data: [DONE]\n\n',
    ];

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: Readable.from(sseChunks),
    });

    const deltas = [];
    let startMeta = null;

    const result = await streamCompletion({
      provider: 'openai-compatible',
      apiKey: 'test-key',
      model: 'ternary-bonsai-2-27b',
      messages: [{ role: 'user', content: 'hello' }],
      onDelta: (d) => deltas.push(d),
      onStart: (meta) => {
        startMeta = meta;
      },
    });

    expect(deltas).toEqual(['Study', 'Flow', ' rocks']);
    expect(result.text).toBe('StudyFlow rocks');
    expect(result.finishReason).toBe('stop');
    expect(result.usage?.totalTokens).toBe(13);
    expect(startMeta).not.toBeNull();
    expect(typeof startMeta.ttftMs).toBe('number');
  });

  it('streams tokens progressively from Anthropic SSE endpoints', async () => {
    const sseChunks = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-3-5-sonnet","usage":{"input_tokens":15}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Fast"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":" streaming"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":8}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ];

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: Readable.from(sseChunks),
    });

    const deltas = [];
    const result = await streamCompletion({
      provider: 'anthropic',
      apiKey: 'test-anthropic-key',
      model: 'claude-3-5-sonnet-20241022',
      messages: [{ role: 'user', content: 'test' }],
      onDelta: (d) => deltas.push(d),
    });

    expect(deltas).toEqual(['Fast', ' streaming']);
    expect(result.text).toBe('Fast streaming');
    expect(result.finishReason).toBe('end_turn');
    expect(result.usage?.inputTokens).toBe(15);
    expect(result.usage?.outputTokens).toBe(8);
  });

  it('streams tokens progressively from Gemini SDK generateContentStream', async () => {
    const sdkInstance = new GoogleGenAI();
    sdkInstance.models.generateContentStream.mockImplementationOnce(async () => {
      async function* generateStream() {
        yield { text: 'Hello', candidates: [{ finishReason: null }] };
        yield {
          text: ' Gemini',
          candidates: [{ finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 4, totalTokenCount: 9 },
        };
      }
      return generateStream();
    });

    const deltas = [];
    const result = await streamCompletion({
      provider: 'gemini',
      apiKey: 'test-gemini-key',
      model: 'gemini-3.8-flash',
      messages: [{ role: 'user', content: 'hello' }],
      onDelta: (d) => deltas.push(d),
    });

    expect(deltas).toEqual(['Hello', ' Gemini']);
    expect(result.text).toBe('Hello Gemini');
    expect(result.finishReason).toBe('STOP');
    expect(result.usage?.totalTokens).toBe(9);
  });

  it('aborts active streaming request when AbortSignal triggers', async () => {
    const controller = new AbortController();

    // Infinite hanging stream
    async function* hangingStream() {
      yield 'data: {"id":"1","choices":[{"delta":{"content":"First"}}\n\n';
      // Signal abort right after first token
      controller.abort();
      await new Promise((r) => setTimeout(r, 5000));
      yield 'data: {"id":"1","choices":[{"delta":{"content":"Never"}}\n\n';
    }

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: Readable.from(hangingStream()),
    });

    await expect(
      streamCompletion({
        provider: 'openai-compatible',
        apiKey: 'test-key',
        model: 'ternary-bonsai-2-27b',
        messages: [{ role: 'user', content: 'hang' }],
        signal: controller.signal,
      })
    ).rejects.toThrow(/cancelled by user/i);
  });

  it('throws normalized provider error on non-200 HTTP response', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: { message: 'Incorrect API key provided' } }),
      headers: new Headers(),
    });

    await expect(
      streamCompletion({
        provider: 'openai-compatible',
        apiKey: 'bad-key',
        model: 'ternary-bonsai-2-27b',
        messages: [{ role: 'user', content: 'auth fail' }],
      })
    ).rejects.toThrow(/Invalid.*API key/i);
  });
});

//
