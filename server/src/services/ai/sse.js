/**
 * Shared Server-Sent Events (SSE) helper for direct streaming routes.
 * Keeps headers, framing, socket guards, and heartbeats consistent across
 * interactive AI endpoints without duplicating boilerplate.
 */

/** True when the client explicitly asks for SSE via body flag or Accept header. */
export function wantsSse(req, body) {
  return body?.stream === true || /\btext\/event-stream\b/i.test(String(req?.headers?.accept ?? ''));
}

/** Write standard non-buffered SSE response headers and flush immediately. */
export function initSse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
}

/** Safely emit one SSE event if the socket is still writable. */
export function sendSse(res, event, data) {
  if (!res || res.writableEnded || res.destroyed) return false;
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Start periodic `: heartbeat` comments so proxies do not drop idle streams
 * during long thinking pauses. Automatically clears on response close/finish.
 */
export function startSseHeartbeat(res, intervalMs = 15_000) {
  if (!res || res.writableEnded || res.destroyed) return () => {};
  const timer = setInterval(() => {
    if (!res || res.writableEnded || res.destroyed) {
      clearInterval(timer);
      return;
    }
    try {
      res.write(': heartbeat\n\n');
    } catch {
      clearInterval(timer);
    }
  }, intervalMs);
  timer.unref?.();

  const stop = () => {
    clearInterval(timer);
    res.off?.('close', stop);
    res.off?.('finish', stop);
  };
  res.on?.('close', stop);
  res.on?.('finish', stop);
  return stop;
}
