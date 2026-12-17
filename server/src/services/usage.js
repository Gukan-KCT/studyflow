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

  try {
    await prisma.aiUsageLog.create({
      data: {
        userId,
        operationId,
        requestId: record.requestId ?? newRequestId(),
        provider,
        model,
        feature,
        status: error ? 'error' : 'success',
        errorKind: error?.kind ?? null,
        inputTokens: tokens.inputTokens,
        outputTokens: tokens.outputTokens,
        totalTokens: tokens.totalTokens,
        cachedTokens: tokens.cachedTokens,
        reasoningTokens: tokens.reasoningTokens,
        tokensEstimated: false, // provider-reported only; we never estimate
        latencyMs: Math.max(0, Math.round(latencyMs ?? 0)),
        costUsd: estimateCostUsd(provider, model, tokens),
        attemptNo: record.attemptNo ?? 1,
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
