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
  const { timeoutMs, signal: externalSignal, ...init } = options;
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort(externalSignal.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;
  try {
    const res = await fetch(`/api${path}`, {
      credentials: 'same-origin',
      ...init,
      headers: {
        ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
      signal: controller.signal,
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
    if (err.name === 'AbortError' && timedOut) {
      throw new ApiError(408, 'Request timed out — please try again', undefined, 'timeout');
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

function createLinkedAbort(timeoutMs, externalSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort(externalSignal.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  let timer = timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;
  const resetTimer = () => {
    if (!timeoutMs) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  };
  const cleanup = () => {
    if (timer) clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  };
  return {
    signal: controller.signal,
    hasTimedOut: () => timedOut,
    resetTimer,
    cleanup,
  };
}

async function parseErrorResponse(res) {
  let payload = null;
  const text = await res.text();
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = null; }
  }
  const message = payload?.error?.message || `Request failed (${res.status})`;
  return new ApiError(
    res.status,
    message,
    payload?.error?.details ?? payload?.error?.issues,
    payload?.error?.kind,
    payload?.error?.stage
  );
}

async function streamPost(path, body, options = {}) {
  const { timeoutMs, signal: externalSignal, onEvent, headers } = options;
  const linked = createLinkedAbort(timeoutMs, externalSignal);
  try {
    const res = await fetch(`/api${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
        ...(headers ?? {}),
      },
      body: JSON.stringify(body ?? {}),
      signal: linked.signal,
    });

    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    const contentType = res.headers?.get?.('content-type') || '';
    if (!/\btext\/event-stream\b/i.test(contentType)) {
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }

    if (!res.body?.getReader) {
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let currentEvent = 'message';
    let dataLines = [];
    let finalPayload = null;

    const flushEvent = () => {
      if (dataLines.length === 0) {
        currentEvent = 'message';
        return;
      }
      const raw = dataLines.join('\n');
      const event = currentEvent;
      dataLines = [];
      currentEvent = 'message';
      let parsed = raw;
      try { parsed = JSON.parse(raw); } catch { /* keep raw text */ }
      if (event === 'error') {
        const message = parsed?.error?.message || 'Request failed';
        throw new ApiError(502, message, undefined, parsed?.error?.kind);
      }
      if (event === 'done') finalPayload = parsed;
      onEvent?.({ event, data: parsed });
    };

    const consumeLines = (chunkText) => {
      buffer += chunkText;
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        let line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line === '') {
          flushEvent();
          continue;
        }
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      linked.resetTimer();
      consumeLines(decoder.decode(value, { stream: true }));
    }
    const remainder = decoder.decode();
    if (remainder) consumeLines(remainder);
    if (buffer.trim()) consumeLines('\n');
    flushEvent();
    return finalPayload;
  } catch (err) {
    if (err.name === 'AbortError' && linked.hasTimedOut()) {
      throw new ApiError(408, 'Request timed out — please try again', undefined, 'timeout');
    }
    throw err;
  } finally {
    linked.cleanup();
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
  stream: (path, body, options) => streamPost(path, body, options),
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
