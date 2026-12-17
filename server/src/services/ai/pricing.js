/**
 * Optional cost ESTIMATION for usage analytics. Prices are USD per 1M tokens,
 * community-maintained approximations — NOT official billing. Models without
 * an entry return null ("cost unavailable") rather than an invented price.
 *
 * Configure/override without code changes via PRICING_TABLE_JSON:
 *   PRICING_TABLE_JSON='{"groq":{"llama-3.3-70b-versatile":{"input":0.59,"output":0.79}}}'
 */
const FALLBACK_PRICING = {
  openai: {
    'gpt-4o-mini': { input: 0.15, output: 0.6, cachedInput: 0.075 },
  },
  groq: {
    'llama-3.3-70b-versatile': { input: 0.59, output: 0.79 },
    'llama-3.1-8b-instant': { input: 0.05, output: 0.08 },
    'openai/gpt-oss-120b': { input: 0.15, output: 0.6 },
    'openai/gpt-oss-20b': { input: 0.075, output: 0.3 },
  },
};

export const PRICING_META = {
  source: 'bundled estimates (editable via PRICING_TABLE_JSON env or server/src/services/ai/pricing.js)',
  updatedAt: '2026-10-25',
  disclaimer: 'Estimates only — not official billing totals',
};

function loadPricing() {
  try {
    const overrides = JSON.parse(process.env.PRICING_TABLE_JSON ?? '{}');
    const merged = { ...FALLBACK_PRICING };
    for (const [provider, models] of Object.entries(overrides)) {
      merged[provider] = { ...(merged[provider] ?? {}), ...models };
    }
    return merged;
  } catch {
    return FALLBACK_PRICING;
  }
}

/**
 * Estimate cost from provider-reported token counts. Returns null when the
 * model is unpriced or token counts are unavailable. When a cachedInput rate
 * exists AND cached tokens are reported, cached tokens are billed at that
 * rate instead of the full input rate (no double counting — cached tokens are
 * a subset of input tokens).
 */
export function estimateCostUsd(provider, model, tokens) {
  if (!tokens) return null;
  const table = loadPricing();
  const price = table[provider]?.[model];
  if (!price) return null;
  const input = tokens.inputTokens ?? 0;
  const output = tokens.outputTokens ?? 0;
  if (input === 0 && output === 0) return null; // no provider-reported counts

  let cost = (input / 1e6) * (price.input ?? 0) + (output / 1e6) * (price.output ?? 0);
  if (price.cachedInput != null && tokens.cachedTokens != null && tokens.cachedTokens > 0) {
    const cached = Math.min(tokens.cachedTokens, input);
    cost -= (cached / 1e6) * (price.input ?? 0); // remove from full-rate input
    cost += (cached / 1e6) * price.cachedInput; // bill at cached rate instead
  }
  return Math.round(cost * 1e6) / 1e6; // µUSD precision
}
//
