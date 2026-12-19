/**
 * Optional cost ESTIMATION for usage analytics. Prices are USD per 1M tokens,
 * NOT official billing totals. Models without verified pricing return null
 * ("cost unavailable") rather than an invented price.
 *
 * Known unpriced active endpoints (intentionally NOT hardcoded here because
 * both log provider = "openai-compatible", and rates vary by route/node):
 *   - router.requesty.ai / google/gemma-4-31b-it: listed free on Requesty's
 *     free tier with daily caps; paid/alternative routers differ.
 *   - api.darkbloom.dev / ternary-bonsai-2-27b: decentralized P2P inference
 *     whose node rates are published dynamically at GET /v1/pricing.
 *
 * Configure/override without code changes via PRICING_TABLE_JSON (parsed once
 * and cached until the env value changes). Supports both provider-level and
 * hostname-level overrides (preferred for openai-compatible endpoints):
 *   PRICING_TABLE_JSON='{
 *     "hosts": {
 *       "router.requesty.ai": { "google/gemma-4-31b-it": { "input": 0, "output": 0 } },
 *       "api.darkbloom.dev": { "ternary-bonsai-2-27b": { "input": 0.075, "output": 0.5 } }
 *     },
 *     "groq": { "llama-3.3-70b-versatile": { "input": 0.59, "output": 0.79 } }
 *   }'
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
  source: 'bundled estimates + optional PRICING_TABLE_JSON (provider or host overrides)',
  updatedAt: '2026-12-19',
  costBasis: 'estimate',
  disclaimer: 'Estimates only — not official billing totals',
  unpricedNotes: {
    'router.requesty.ai': 'Free-tier availability/caps vary; configure under PRICING_TABLE_JSON.hosts to track $0 explicitly.',
    'api.darkbloom.dev': 'Decentralized dynamic pricing via GET https://api.darkbloom.dev/v1/pricing; configure verified rates under PRICING_TABLE_JSON.hosts.',
  },
};

let cachedRawEnv;
let cachedTable = null;
let cachedParseError = false;

function buildTable(rawEnv) {
  const providers = {};
  for (const [provider, models] of Object.entries(FALLBACK_PRICING)) {
    providers[provider.toLowerCase()] = { ...models };
  }
  const hosts = {};
  let parseError = false;

  if (rawEnv) {
    try {
      const overrides = JSON.parse(rawEnv);
      if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
        for (const [key, value] of Object.entries(overrides)) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
          if (key === 'hosts') {
            for (const [host, models] of Object.entries(value)) {
              if (!models || typeof models !== 'object' || Array.isArray(models)) continue;
              const normalizedHost = String(host).trim().toLowerCase();
              hosts[normalizedHost] = { ...(hosts[normalizedHost] ?? {}), ...models };
            }
          } else {
            const normalizedProvider = key.toLowerCase();
            providers[normalizedProvider] = { ...(providers[normalizedProvider] ?? {}), ...value };
          }
        }
      }
    } catch {
      parseError = true;
    }
  }
  return { table: { providers, hosts }, parseError };
}

function loadPricing() {
  const rawEnv = process.env.PRICING_TABLE_JSON ?? '';
  if (cachedTable !== null && rawEnv === cachedRawEnv) {
    return cachedTable;
  }
  const { table, parseError } = buildTable(rawEnv);
  cachedRawEnv = rawEnv;
  cachedTable = table;
  cachedParseError = parseError;
  return table;
}

function extractHostname(baseUrl) {
  const raw = String(baseUrl ?? '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return raw.toLowerCase().replace(/^https?:\/\//, '').split(/[/?#]/)[0];
  }
}

function lookupPrice(provider, model, { baseUrl } = {}) {
  if (!model) return null;
  const { providers, hosts } = loadPricing();
  const host = extractHostname(baseUrl);
  if (host && hosts[host]?.[model]) return hosts[host][model];
  const p = String(provider ?? '').toLowerCase();
  return providers[p]?.[model] ?? null;
}

/** Check whether pricing is configured for a provider/model (with optional endpoint baseUrl). */
export function isPricingConfigured(provider, model, options = {}) {
  return lookupPrice(provider, model, options) != null;
}

/** Non-secret diagnostic summary of the cached pricing configuration. */
export function getPricingConfigInfo() {
  const { providers, hosts } = loadPricing();
  return {
    ...PRICING_META,
    configuredProviders: Object.keys(providers),
    configuredHosts: Object.keys(hosts),
    envOverrideActive: Boolean(cachedRawEnv),
    envOverrideInvalid: cachedParseError,
  };
}

/**
 * Estimate cost from provider-reported token counts. Returns null when the
 * model is unpriced or token counts are unavailable. When a cachedInput rate
 * exists AND cached tokens are reported, cached tokens are billed at that
 * rate instead of the full input rate (no double counting — cached tokens are
 * a subset of input tokens).
 */
export function estimateCostUsd(provider, model, tokens, options = {}) {
  if (!tokens) return null;
  const price = lookupPrice(provider, model, options);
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
