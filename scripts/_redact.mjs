/** Redact anything that looks like a key or credential from diagnostic output. */
const PATTERNS = [
  /AIza[0-9A-Za-z_-]{10,}/g, // Google API keys
  /sk-[0-9A-Za-z_-]{8,}/g, // OpenAI-style keys
  /(x-goog-api-key[=:]\s*)\S+/gi,
  /(authorization[=:]\s*Bearer\s+)\S+/gi,
  /(api[_-]?key[=:]\s*)\S+/gi,
];

export function redact(value) {
  const json = JSON.stringify(value, null, 2);
  return PATTERNS.reduce((s, re) => s.replace(re, (m, p1) => (p1 ? `${p1}***REDACTED***` : '***REDACTED***')), json);
}
//
