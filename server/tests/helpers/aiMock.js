import { AiProviderError } from '../../src/services/ai/provider.js';

/**
 * Deterministic AI Mock Provider for StudyFlow.
 * Simulates real AI provider behavior without making external network calls or using API keys.
 * Supports all 12 operational simulation modes required for testing.
 */
export class AiMockProvider {
  constructor() {
    this.calls = [];
    this.queuedResponses = [];
    this.defaultMode = 'SUCCESS';
    this.defaultResponse = { text: 'Default simulated AI response', model: 'mock-ai-model' };
  }

  /**
   * Queue a scripted response for sequential multi-turn calls.
   * Can be a response object, an error, or a simulation descriptor.
   */
  queueResponse(responseOrConfig) {
    this.queuedResponses.push(responseOrConfig);
  }

  queueResponses(responses) {
    for (const r of responses) {
      this.queueResponse(r);
    }
  }

  reset() {
    this.calls = [];
    this.queuedResponses = [];
    this.defaultMode = 'SUCCESS';
  }

  /**
   * The core handler matching chatCompletion(options) signature.
   */
  async handleRequest(options) {
    const startTime = Date.now();
    this.calls.push({
      options: { ...options },
      timestamp: startTime,
    });

    // Check if request was already aborted
    if (options?.signal?.aborted) {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    }

    // Determine config for this call: queued item or default
    const config = this.queuedResponses.length > 0
      ? this.queuedResponses.shift()
      : { mode: this.defaultMode, ...this.defaultResponse };

    // Support direct function mock
    if (typeof config === 'function') {
      return config(options);
    }

    const mode = config.mode || 'SUCCESS';

    switch (mode) {
      case 'SUCCESS': {
        const text = config.text ?? this.defaultResponse.text;
        const model = config.model ?? this.defaultResponse.model;

        // If streaming is requested via onDelta
        if (options?.onDelta || options?.stream) {
          if (options.onStart) options.onStart();
          const words = text.split(' ');
          for (let i = 0; i < words.length; i++) {
            if (options.signal?.aborted) {
              const err = new Error('The operation was aborted');
              err.name = 'AbortError';
              throw err;
            }
            const chunk = (i === 0 ? '' : ' ') + words[i];
            if (options.onDelta) options.onDelta(chunk);
          }
        }

        if (options?.onUsage) {
          options.onUsage({
            inputTokens: config.inputTokens ?? 100,
            outputTokens: config.outputTokens ?? 50,
            reasoningTokens: config.reasoningTokens ?? 0,
          });
        }

        return { text, model, finishReason: config.finishReason ?? 'stop' };
      }

      case 'DELAYED': {
        const delayMs = config.delayMs ?? 100;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, delayMs);
          if (options?.signal) {
            options.signal.addEventListener('abort', () => {
              clearTimeout(timer);
              const err = new Error('The operation was aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }
        });
        return {
          text: config.text ?? 'Delayed simulated AI response',
          model: config.model ?? 'mock-delayed-model',
          finishReason: 'stop',
        };
      }

      case 'EMPTY': {
        if (options?.onStart) options.onStart();
        return { text: '', model: config.model ?? 'mock-model', finishReason: 'stop' };
      }

      case 'MALFORMED_JSON': {
        const malformed = config.text ?? '{ "questions": [ { "question": "What is DNA?", "type": "SHORT_ANSWER"';
        if (options?.onDelta) options.onDelta(malformed);
        return { text: malformed, model: config.model ?? 'mock-json-model', finishReason: 'length' };
      }

      case 'PROVIDER_ERROR': {
        throw new AiProviderError(config.message ?? 'Provider 500 internal server error', {
          status: config.status ?? 500,
          kind: 'provider',
          transient: Boolean(config.transient ?? false),
        });
      }

      case 'RATE_LIMIT': {
        throw new AiProviderError(config.message ?? 'Rate limit exceeded (429) — try again later', {
          status: 429,
          kind: 'rate_limit',
          transient: true,
          retryAfterMs: config.retryAfterMs ?? 2000,
        });
      }

      case 'TIMEOUT': {
        throw new AiProviderError(config.message ?? 'The connection to the AI provider timed out (ETIMEDOUT)', {
          status: 504,
          kind: 'timeout',
          transient: true,
        });
      }

      case 'ABORTED': {
        const err = new Error(config.message ?? 'The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }

      case 'STREAM_FAILURE': {
        if (options?.onStart) options.onStart();
        if (options?.onDelta) options.onDelta('Opening thoughts on this topic... ');
        if (options?.onDelta) options.onDelta('The primary thesis of this section is ');
        throw new AiProviderError('Connection was reset mid-stream (ECONNRESET)', {
          status: 502,
          kind: 'network',
          transient: true,
        });
      }

      case 'REASONING_ONLY_EXHAUSTION': {
        throw new AiProviderError(
          'OpenAI-compatible provider spent its output-token budget on reasoning without producing visible text — raise the token budget or reduce item count',
          {
            status: 422,
            kind: 'provider',
            transient: false,
          }
        );
      }

      case 'UNEXPECTED_FORMAT': {
        return {
          text: null,
          unexpectedKey: 'non_conforming_payload',
          model: 'mock-model',
        };
      }

      default:
        throw new Error(`Unknown mock mode: "${mode}"`);
    }
  }
}

/** Global default mock singleton */
export const defaultAiMock = new AiMockProvider();

//
