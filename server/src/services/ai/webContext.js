/**
 * Minimal outside context for the AI tutor.
 *
 * The uploaded document stays the source of truth: a lookup runs only when the
 * retrieved excerpts miss most of the question's key terms, and then fetches at
 * most two short Wikipedia introductions. Every result carries the real article
 * title and URL returned by the API, so an external citation can never be
 * invented. Only the question's key terms are sent, never document content.
 * Any failure (offline, timeout, bad response) quietly yields no web context.
 *
 * Disable with TUTOR_WEB_LOOKUP=off.
 */

const ENDPOINT = 'https://en.wikipedia.org/w/api.php';
const TIMEOUT_MS = 4000;
const MAX_RESULTS = 2;
const MAX_EXTRACT_CHARS = 900;
const COVERAGE_THRESHOLD = 0.5;

const STOPWORDS = new Set(
  ('a an and are as at be been but by can could did do does explain for from give had has have how i ' +
    'if in into is it its me my of on or our please should so tell than that the their them then there ' +
    'these they this those to us was we were what when where which who why will with would you your ' +
    'about also between describe difference define meaning mean slide slides page pages document lecture ' +
    'help work works working use used using important example examples')
    .split(' ')
);

export function webLookupEnabled() {
  return !/^(off|false|0|no)$/i.test(String(process.env.TUTOR_WEB_LOOKUP ?? '').trim());
}

/** Distinct, meaningful lower-case terms from a question. */
export function questionKeywords(question) {
  const seen = new Set();
  for (const raw of String(question ?? '').toLowerCase().match(/[a-z0-9][a-z0-9+#.-]*/g) ?? []) {
    const term = raw.replace(/[.-]+$/, '');
    if (term.length < 3 || STOPWORDS.has(term) || /^\d+$/.test(term)) continue;
    seen.add(term);
  }
  return [...seen].slice(0, 8);
}

/** Share of the keywords that appear anywhere in the retrieved excerpts. */
export function keywordCoverage(keywords, chunks) {
  if (!keywords.length) return 1;
  const text = chunks.map((c) => c.content ?? '').join('\n').toLowerCase();
  const found = keywords.filter((k) => text.includes(k)).length;
  return found / keywords.length;
}

/**
 * Should the tutor look outside the document? Only when full-text search found
 * no matching excerpt at all, or the excerpts miss most of the key terms.
 */
export function needsWebContext({ keywords, chunks }) {
  if (!keywords.length) return false;
  const anyMatch = chunks.some((c) => Number(c.score) > 0);
  return !anyMatch || keywordCoverage(keywords, chunks) < COVERAGE_THRESHOLD;
}

/**
 * Up to two short Wikipedia introductions relevant to the keywords:
 * [{ title, url, extract }]. Never throws.
 */
export async function fetchWebContext(keywords, { signal, fetchImpl = globalThis.fetch } = {}) {
  if (!keywords.length || typeof fetchImpl !== 'function') return [];
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    generator: 'search',
    gsrsearch: keywords.join(' '),
    gsrlimit: String(MAX_RESULTS),
    gsrnamespace: '0',
    prop: 'extracts|info',
    exintro: '1',
    explaintext: '1',
    exlimit: String(MAX_RESULTS),
    inprop: 'url',
    redirects: '1',
  });
  try {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const res = await fetchImpl(`${ENDPOINT}?${params}`, {
      headers: { 'User-Agent': 'StudyFlow-AI-Tutor/1.0', Accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) return [];
    const data = await res.json();
    const pages = Array.isArray(data?.query?.pages) ? data.query.pages : [];
    return pages
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((p) => ({
        title: String(p.title ?? '').trim(),
        url: String(p.fullurl ?? '').trim(),
        extract: String(p.extract ?? '').replace(/\s+/g, ' ').trim(),
      }))
      .filter((p) => p.title && /^https:\/\/[a-z]+\.wikipedia\.org\//.test(p.url) && p.extract.length > 40)
      // must actually be about something the student asked
      .filter((p) => keywords.some((k) => `${p.title} ${p.extract}`.toLowerCase().includes(k)))
      .slice(0, MAX_RESULTS)
      .map((p) => ({
        ...p,
        extract: p.extract.length > MAX_EXTRACT_CHARS ? `${p.extract.slice(0, MAX_EXTRACT_CHARS).replace(/\s\S*$/, '')}…` : p.extract,
      }));
  } catch {
    return [];
  }
}
