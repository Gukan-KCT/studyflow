export class ApiError extends Error {
  constructor(status, message, details, kind, stage) {
    super(message);
    this.status = status;
    this.details = details;
    this.kind = kind; // auth | rate_limit | timeout | network | provider (AI errors)
    this.stage = stage; // e.g. "summarizing batch 3 of 11" for long generations
  }
}

async function request(path, options = {}) {
  const { timeoutMs, ...init } = options;
  const controller = new AbortController();
  const timer = timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(`/api${path}`, {
      credentials: 'same-origin',
      ...init,
      headers: {
        ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
      signal: init.signal ?? controller.signal,
    });
    let payload = null;
    const text = await res.text();
    if (text) {
      try { payload = JSON.parse(text); } catch { payload = null; }
    }
    if (!res.ok) {
      const message = payload?.error?.message || `Request failed (${res.status})`;
      throw new ApiError(
        res.status,
        message,
        payload?.error?.details ?? payload?.error?.issues,
        payload?.error?.kind,
        payload?.error?.stage
      );
    }
    return payload;
  } catch (err) {
    if (err.name === 'AbortError' && timer) {
      throw new ApiError(408, 'Request timed out — please try again');
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const api = {
  get: (path, options) => request(path, { ...options, method: 'GET' }),
  post: (path, body, options) =>
    request(path, { ...options, method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body ?? {}) }),
  put: (path, body, options) =>
    request(path, { ...options, method: 'PUT', body: JSON.stringify(body ?? {}) }),
  patch: (path, body, options) =>
    request(path, { ...options, method: 'PATCH', body: JSON.stringify(body ?? {}) }),
  delete: (path, options) => request(path, { ...options, method: 'DELETE' }),
};

/** For fetching binary files (PDFs) with credentials. */
export async function fetchFile(path) {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin' });
  if (!res.ok) {
    let message = `Failed to load file (${res.status})`;
    try {
      const data = await res.json();
      message = data?.error?.message ?? message;
    } catch { /* binary endpoint returned non-json error */ }
    throw new ApiError(res.status, message);
  }
  return res.blob();
}
//
