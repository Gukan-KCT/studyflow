import { randomUUID } from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import { logger } from '../logger.js';
import { estimateCostUsd } from './ai/pricing.js';

/**
 * AI usage telemetry. Every PROVIDER ATTEMPT is logged exactly once (stable
 * operationId per logical operation, distinct requestId per attempt/retry).
 * Token counts come strictly from provider-reported usage metadata — never
 * estimated from text length — and unavailable values stay null. No prompts,
 * responses, or credentials are stored. Logging failures are logged and
 * swallowed: telemetry must never break a generation.
 */

const toInt = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};

/** OpenAI-compatible usage (OpenAI, Groq, OpenRouter, custom gateways). */
function extractOpenAiStyle(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const input = toInt(usage.prompt_tokens);
  const output = toInt(usage.completion_tokens);
  const derivedTotal =
    input != null && output != null ? input + output : null;
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: toInt(usage.total_tokens) ?? derivedTotal,
    // OpenAI/OpenRouter report cached input under prompt_tokens_details;
    // OpenRouter also exposes cache_discount — read whichever exists.
    cachedTokens:
      toInt(usage.prompt_tokens_details?.cached_tokens) ??
      toInt(usage.prompt_tokens_details?.cache_discount) ??
      null,
    reasoningTokens: toInt(usage.completion_tokens_details?.reasoning_tokens) ?? toInt(usage.reasoning_tokens) ?? null,
  };
}

/** Gemini usageMetadata from the @google/genai SDK. */
function extractGemini(meta) {
  if (!meta || typeof meta !== 'object') return null;
  return {
    inputTokens: toInt(meta.promptTokenCount),
    outputTokens: toInt(meta.candidatesTokenCount),
    totalTokens: toInt(meta.totalTokenCount),
    cachedTokens: toInt(meta.cachedContentTokenCount),
    reasoningTokens: toInt(meta.thoughtsTokenCount),
  };
}

/** Anthropic usage block. */
function extractAnthropic(usage) {
  if (!usage || typeof usage !== 'object') return null;
  return {
    inputTokens: toInt(usage.input_tokens),
    outputTokens: toInt(usage.output_tokens),
    totalTokens: toInt(usage.input_tokens) != null && toInt(usage.output_tokens) != null
      ? toInt(usage.input_tokens) + toInt(usage.output_tokens)
      : null,
    cachedTokens: toInt(usage.cache_read_input_tokens) ?? toInt(usage.cache_creation_input_tokens),
    reasoningTokens: null,
  };
}

export function extractUsage(provider, rawUsage) {
  if (provider === 'gemini') return extractGemini(rawUsage);
  if (provider === 'anthropic') return extractAnthropic(rawUsage);
  return extractOpenAiStyle(rawUsage); // openai | groq | openai-compatible (OpenRouter etc.)
}

/**
 * Persist one attempt record. Fire-and-forget safe: any failure is logged
 * server-side and discarded so AI generation is never affected.
 */
export async function trackUsage(record) {
  const { userId, feature, operationId, provider, model, latencyMs, usage, error } = record;
  if (!userId || !feature || !operationId || !provider || !model) return; // not instrumented

  const tokens = usage ?? {
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    cachedTokens: null,
    reasoningTokens: null,
  };

  const latencyMsValue = Math.max(0, Math.round(latencyMs ?? 0));
  const requestIdValue = record.requestId ?? newRequestId();
  const statusValue = error ? 'error' : 'success';
  const errorKindValue = error?.kind ?? null;
  const attemptNoValue = record.attemptNo ?? 1;
  const queueWaitMsValue = record.queueWaitMs != null && Number.isFinite(Number(record.queueWaitMs))
    ? Math.max(0, Math.round(Number(record.queueWaitMs)))
    : null;
  const ttftMsValue = record.ttftMs != null && Number.isFinite(Number(record.ttftMs))
    ? Math.max(0, Math.round(Number(record.ttftMs)))
    : null;

  if (queueWaitMsValue != null || ttftMsValue != null || errorKindValue === 'cancelled') {
    logger.info('ai inference telemetry', {
      feature,
      operationId,
      requestId: requestIdValue,
      provider,
      model,
      status: statusValue,
      errorKind: errorKindValue,
      queueWaitMs: queueWaitMsValue,
      ttftMs: ttftMsValue,
      latencyMs: latencyMsValue,
      inputTokens: tokens.inputTokens,
      outputTokens: tokens.outputTokens,
      reasoningTokens: tokens.reasoningTokens,
      attemptNo: attemptNoValue,
    });
  }

  try {
    await prisma.aiUsageLog.create({
      data: {
        userId,
        operationId,
        requestId: requestIdValue,
        provider,
        model,
        feature,
        status: statusValue,
        errorKind: errorKindValue,
        inputTokens: tokens.inputTokens,
        outputTokens: tokens.outputTokens,
        totalTokens: tokens.totalTokens,
        cachedTokens: tokens.cachedTokens,
        reasoningTokens: tokens.reasoningTokens,
        tokensEstimated: false, // provider-reported only; we never estimate
        latencyMs: latencyMsValue,
        queueWaitMs: queueWaitMsValue,
        ttftMs: ttftMsValue,
        costUsd: estimateCostUsd(provider, model, tokens, { baseUrl: record.baseUrl }),
        attemptNo: attemptNoValue,
        batchChars: record.batchChars ?? null,
      },
    });
  } catch (err) {
    logger.warn('usage log write failed', { feature, provider, error: err?.message });
  }
}

export function newOperationId() {
  return randomUUID();
}

export function newRequestId() {
  return randomUUID();
}
//
