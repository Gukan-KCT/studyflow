import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  chatCompletion,
  payloadChars,
  payloadImages,
  normalizeMultimodalMessages,
  formatGeminiMultimodalContents,
  formatAnthropicMultimodalMessages,
  formatOpenAiMultimodalMessages,
  formatOllamaPayload,
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_IMAGE_PAYLOAD_BYTES,
  AiProviderError,
} from '../src/services/ai/provider.js';

process.env.NODE_ENV = 'test';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

function mockOpenAiSuccess(content = 'Success response', model = 'mock-model') {
  return {
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      }),
  };
}

function mockAnthropicSuccess(text = 'Anthropic response', model = 'claude-3-5-sonnet') {
  return {
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        id: 'msg-test',
        type: 'message',
        model,
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
      }),
  };
}

function mockOllamaSuccess(content = 'Ollama response', model = 'llava') {
  return {
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        model,
        message: { role: 'assistant', content },
        done: true,
        done_reason: 'stop',
      }),
  };
}

describe('Phase 3 Milestone 1 — Multimodal Provider Adapter Suite', () => {
  const samplePngBuffer = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const sampleBase64 = samplePngBuffer.toString('base64');
  const sampleDataUri = `data:image/png;base64,${sampleBase64}`;

  describe('1. Message Normalization & Multi-Provider Serialization', () => {
    it('1. Text-only string messages remain completely unchanged', () => {
      const messages = [
        { role: 'user', content: 'What is photosynthesis?' },
        { role: 'assistant', content: 'Process by which plants use sunlight.' },
      ];
      const normalized = normalizeMultimodalMessages(messages);

      expect(normalized).toHaveLength(2);
      expect(normalized[0].isMultimodal).toBe(false);
      expect(normalized[0].content).toBe('What is photosynthesis?');
      expect(normalized[0].parts).toEqual([{ type: 'text', text: 'What is photosynthesis?' }]);

      // Check OpenAI serialization preserves text-only string wire format
      const openAiSerialized = formatOpenAiMultimodalMessages(normalized, 'system prompt');
      expect(openAiSerialized).toEqual([
        { role: 'system', content: 'system prompt' },
        { role: 'user', content: 'What is photosynthesis?' },
        { role: 'assistant', content: 'Process by which plants use sunlight.' },
      ]);
    });

    it('2. OpenAI-compatible text and image serialization', async () => {
      fetchMock.mockResolvedValue(mockOpenAiSuccess());

      const messages = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Analyze this chart.' },
            { type: 'image_url', image_url: { url: sampleDataUri } },
          ],
        },
      ];

      const res = await chatCompletion({
        provider: 'openai-compatible',
        apiKey: 'test-key',
        model: 'custom-vision-model',
        baseUrl: 'https://api.darkbloom.dev/v1',
        messages,
      });

      expect(res.text).toBe('Success response');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://api.darkbloom.dev/v1/chat/completions');

      const body = JSON.parse(init.body);
      expect(body.messages).toHaveLength(1);
      expect(body.messages[0].role).toBe('user');
      expect(body.messages[0].content).toEqual([
        { type: 'text', text: 'Analyze this chart.' },
        { type: 'image_url', image_url: { url: sampleDataUri } },
      ]);
    });

    it('3. Gemini inlineData serialization', () => {
      const messages = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Describe the diagram.' },
            { type: 'image', image: samplePngBuffer, mimeType: 'image/png' },
          ],
        },
      ];
      const normalized = normalizeMultimodalMessages(messages);
      const geminiContents = formatGeminiMultimodalContents(normalized);

      expect(geminiContents).toHaveLength(1);
      expect(geminiContents[0].role).toBe('user');
      expect(geminiContents[0].parts).toEqual([
        { text: 'Describe the diagram.' },
        {
          inlineData: {
            mimeType: 'image/png',
            data: sampleBase64,
          },
        },
      ]);
    });

    it('4. Anthropic base64 image blocks', async () => {
      fetchMock.mockResolvedValue(mockAnthropicSuccess());

      const messages = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'What is this mechanism?' },
            { type: 'image', data: sampleBase64, mimeType: 'image/png' },
          ],
        },
      ];

      const res = await chatCompletion({
        provider: 'anthropic',
        apiKey: 'sk-ant-test',
        model: 'claude-3-5-sonnet',
        messages,
      });

      expect(res.text).toBe('Anthropic response');
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://api.anthropic.com/v1/messages');

      const body = JSON.parse(init.body);
      expect(body.messages[0].content).toEqual([
        { type: 'text', text: 'What is this mechanism?' },
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: sampleBase64,
          },
        },
      ]);
    });

    it('5. Groq image payload serialization where supported', async () => {
      fetchMock.mockResolvedValue(mockOpenAiSuccess('Groq vision response', 'llama-3.2-11b-vision-preview'));

      const messages = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Extract table from image' },
            { type: 'image', image: samplePngBuffer, mimeType: 'image/jpeg' },
          ],
        },
      ];

      const res = await chatCompletion({
        provider: 'groq',
        apiKey: 'gsk-test',
        model: 'llama-3.2-11b-vision-preview',
        messages,
      });

      expect(res.text).toBe('Groq vision response');
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');

      const body = JSON.parse(init.body);
      expect(body.messages[0].content[1]).toEqual({
        type: 'image_url',
        image_url: {
          url: `data:image/jpeg;base64,${sampleBase64}`,
        },
      });
    });

    it('6. Ollama native image payload formatting where supported', async () => {
      fetchMock.mockResolvedValue(mockOllamaSuccess());

      const messages = [
        {
          role: 'user',
          content: 'Examine this slide',
          images: [samplePngBuffer],
        },
      ];

      const res = await chatCompletion({
        provider: 'ollama',
        model: 'llava',
        baseUrl: 'http://localhost:11434',
        messages,
      });

      expect(res.text).toBe('Ollama response');
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('http://localhost:11434/api/chat');

      const body = JSON.parse(init.body);
      expect(body.model).toBe('llava');
      expect(body.messages[0]).toEqual({
        role: 'user',
        content: 'Examine this slide',
        images: [sampleBase64],
      });
    });

    it('7. Multiple content parts (text, multiple images, following text)', () => {
      const messages = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'First diagram:' },
            { type: 'image', data: sampleBase64, mimeType: 'image/png' },
            { type: 'text', text: 'Second diagram:' },
            { type: 'image', data: sampleBase64, mimeType: 'image/webp' },
            { type: 'text', text: 'Compare them.' },
          ],
        },
      ];

      const normalized = normalizeMultimodalMessages(messages);
      expect(normalized[0].parts).toHaveLength(5);
      expect(normalized[0].parts[1].mimeType).toBe('image/png');
      expect(normalized[0].parts[3].mimeType).toBe('image/webp');
    });

    it('8. Invalid MIME types produce controlled badRequest error', () => {
      const messages = [
        {
          role: 'user',
          content: [
            { type: 'image', data: sampleBase64, mimeType: 'application/pdf' },
          ],
        },
      ];

      expect(() => normalizeMultimodalMessages(messages)).toThrow(/Invalid or unsupported image MIME type/i);
    });

    it('9. Missing or empty image buffers produce controlled badRequest error', () => {
      const emptyBufferMessage = [
        {
          role: 'user',
          content: [
            { type: 'image', image: Buffer.alloc(0), mimeType: 'image/png' },
          ],
        },
      ];
      expect(() => normalizeMultimodalMessages(emptyBufferMessage)).toThrow(/empty buffer/i);

      const emptyBase64Message = [
        {
          role: 'user',
          content: [
            { type: 'image', data: '', mimeType: 'image/png' },
          ],
        },
      ];
      expect(() => normalizeMultimodalMessages(emptyBase64Message)).toThrow(/empty base64/i);
    });

    it('10. Malformed content arrays produce controlled badRequest error', () => {
      expect(() => normalizeMultimodalMessages([{ role: 'user', content: 12345 }])).toThrow(/must be a string or array/i);
      expect(() => normalizeMultimodalMessages([{ role: 'user', content: [null] }])).toThrow(/cannot be null/i);
      expect(() => normalizeMultimodalMessages([{ role: 'user', content: [{ type: 'unknown_type' }] }])).toThrow(/unsupported type/i);
    });

    it('11. Oversized image payload rejection (>10MB)', () => {
      // 11MB buffer
      const oversizedBuffer = Buffer.alloc(11 * 1024 * 1024);
      const messages = [
        {
          role: 'user',
          content: [
            { type: 'image', image: oversizedBuffer, mimeType: 'image/png' },
          ],
        },
      ];

      expect(() => normalizeMultimodalMessages(messages)).toThrow(/exceeds maximum allowed size of 10MB/i);
    });

    it('12. Existing text completion behavior is preserved', async () => {
      fetchMock.mockResolvedValue(mockOpenAiSuccess('Standard text response'));

      const res = await chatCompletion({
        provider: 'openai-compatible',
        apiKey: 'test-key',
        model: 'text-model',
        baseUrl: 'https://api.openai.com/v1',
        messages: [{ role: 'user', content: 'Hello' }],
      });

      expect(res.text).toBe('Standard text response');
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.messages[0]).toEqual({ role: 'user', content: 'Hello' });
    });

    it('13. Correct timeout handling produces 504 AiProviderError', async () => {
      fetchMock.mockImplementation((url, init) => new Promise((resolve, reject) => {
        if (init?.signal) {
          init.signal.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }
      }));

      await expect(
        chatCompletion({
          provider: 'openai-compatible',
          apiKey: 'test-key',
          model: 'slow-model',
          baseUrl: 'https://api.openai.com/v1',
          messages: [{ role: 'user', content: 'Hello' }],
          timeoutMs: 50,
        })
      ).rejects.toThrowError(/did not respond within/i);
    });

    it('14. Streaming completion serializes multimodal messages to SSE request correctly', async () => {
      const sseStream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"choices":[{"delta":{"content":"Visual diagram "}}]}\n\n' +
              'data: {"choices":[{"delta":{"content":"analyzed."}}]}\n\n' +
              'data: [DONE]\n\n'
            )
          );
          controller.close();
        },
      });

      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        body: sseStream,
      });

      const deltas = [];
      const res = await chatCompletion({
        provider: 'openai-compatible',
        apiKey: 'test-key',
        model: 'vision-streaming-model',
        baseUrl: 'https://api.openai.com/v1',
        stream: true,
        onDelta: (chunk) => deltas.push(chunk),
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Analyze this chart:' },
              { type: 'image_url', image_url: { url: sampleDataUri } },
            ],
          },
        ],
      });

      expect(res.text).toBe('Visual diagram analyzed.');
      expect(deltas).toEqual(['Visual diagram ', 'analyzed.']);

      const [url, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(init.body);
      expect(body.stream).toBe(true);
      expect(body.messages[0].content).toEqual([
        { type: 'text', text: 'Analyze this chart:' },
        { type: 'image_url', image_url: { url: sampleDataUri } },
      ]);
    });
  });

  describe('2. Payload Accounting Suite', () => {
    it('1. Plain text character count matches string length', () => {
      const messages = [{ role: 'user', content: 'Hello World' }];
      expect(payloadChars(messages, 'system')).toBe(17); // 6 + 11
    });

    it('2. Multiple text parts sum text characters accurately', () => {
      const messages = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Part 1. ' },
            { type: 'text', text: 'Part 2.' },
          ],
        },
      ];
      expect(payloadChars(messages)).toBe(15);
    });

    it('3. Mixed text and image content excludes base64 characters from payloadChars', () => {
      const largeBase64 = 'A'.repeat(500_000); // 500k base64 chars
      const messages = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Explain this diagram:' },
            { type: 'image', data: largeBase64, mimeType: 'image/png' },
          ],
        },
      ];

      // payloadChars MUST strictly count text characters only ("Explain this diagram:" = 21 chars)
      expect(payloadChars(messages)).toBe(21);
      expect(payloadChars(messages)).not.toBeGreaterThan(100);
    });

    it('4. Image bytes are not treated as text in payloadChars', () => {
      const messages = [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: sampleDataUri } },
          ],
        },
      ];
      expect(payloadChars(messages)).toBe(0);
    });

    it('5. Correct image counts reported via payloadImages telemetry helper', () => {
      const messages = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Two diagrams' },
            { type: 'image', image: samplePngBuffer, mimeType: 'image/png' },
            { type: 'image_url', image_url: { url: sampleDataUri } },
          ],
        },
        {
          role: 'user',
          content: 'Third diagram',
          images: [samplePngBuffer],
        },
      ];

      const stats = payloadImages(messages);
      expect(stats.count).toBe(3);
      expect(stats.totalBytes).toBeGreaterThan(0);
    });

    it('6. Invalid message structures do not crash payloadChars', () => {
      expect(payloadChars(null)).toBe(0);
      expect(payloadChars([])).toBe(0);
      expect(payloadChars([null, undefined, {}])).toBe(0);
    });

    it('7. Existing text-only accounting remains identical', () => {
      const messages = [
        { role: 'system', content: 'Be a study tutor' },
        { role: 'user', content: 'What is mitochondria?' },
        { role: 'assistant', content: 'Powerhouse of the cell.' },
      ];
      // system is passed as second parameter:
      const totalChars = payloadChars(
        messages.slice(1),
        messages[0].content
      );
      expect(totalChars).toBe('Be a study tutor'.length + 'What is mitochondria?'.length + 'Powerhouse of the cell.'.length);
    });
  });
});
//
