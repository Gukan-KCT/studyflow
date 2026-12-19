/**
 * Incremental, dependency-free JSON array item stream parser.
 *
 * Consumes arbitrary streamed text (or Uint8Array) chunks and emits each
 * complete top-level object inside a JSON array (e.g. `{"cards":[...]}` or
 * `{"questions":[...]}`) the instant its closing brace arrives.
 *
 * - Safe across arbitrary chunk boundaries, nested objects/arrays, escaped
 *   quotes/backslashes, braces inside strings, markdown fences, and UTF-8.
 * - Never emits incomplete, malformed, or schema-invalid items.
 * - Bounds internal buffering via `maxBufferChars`.
 * - Independent of React, databases, and HTTP responses.
 */

export const DEFAULT_MAX_BUFFER_CHARS = 256 * 1024;

function isWs(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/**
 * Create a streaming parser instance.
 *
 * @param {object} [options]
 * @param {string|null} [options.arrayKey] Top-level property holding the item array (e.g. 'cards', 'questions'). If null, uses the first array encountered.
 * @param {(obj: unknown) => ({ok: true, value: any} | {ok: false, error?: unknown} | {success: true, data: any} | {success: false, error?: unknown})} [options.validate] Optional item validator (supports Zod `safeParse` return shape directly).
 * @param {(item: any, rawObj: unknown) => void} [options.onItem] Invoked synchronously whenever a complete, valid item finishes streaming.
 * @param {number} [options.maxBufferChars] Hard upper bound on active unparsed buffer size.
 */
export function createJsonItemStreamParser({
  arrayKey = null,
  validate = null,
  onItem = null,
  maxBufferChars = DEFAULT_MAX_BUFFER_CHARS,
} = {}) {
  const limit = Number.isFinite(maxBufferChars) && maxBufferChars > 0
    ? Math.floor(maxBufferChars)
    : DEFAULT_MAX_BUFFER_CHARS;
  const targetKey = arrayKey ? String(arrayKey) : null;
  const decoder = new TextDecoder('utf-8', { fatal: false });

  // Parser state machine
  // phase: 'SEEK_ARRAY' | 'IN_ARRAY' | 'CLOSED'
  let phase = 'SEEK_ARRAY';
  let buffer = '';
  let scanPos = 0;

  // Root-object tracking while seeking `arrayKey`
  let seekObjDepth = 0;
  let seekInString = false;
  let seekEscape = false;
  let seekCurrentString = '';
  let seekExpectKey = false;
  let seekMatchedKey = false;
  let seekExpectColon = false;
  let seekExpectArray = false;

  // Item-object tracking inside target array
  let inItem = false;
  let itemStart = -1;
  let itemObjDepth = 0;
  let itemArrDepth = 0;
  let itemInString = false;
  let itemEscape = false;

  const items = [];
  let malformedCount = 0;
  let invalidCount = 0;
  let overflowed = false;
  let finalized = false;

  function compactConsumed(upto) {
    if (upto <= 0) return;
    buffer = buffer.slice(upto);
    scanPos = Math.max(0, scanPos - upto);
    if (itemStart !== -1) itemStart -= upto;
  }

  function handleParsedObject(rawStr) {
    let parsed;
    try {
      parsed = JSON.parse(rawStr);
    } catch {
      malformedCount += 1;
      return;
    }
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      invalidCount += 1;
      return;
    }

    let finalValue = parsed;
    if (typeof validate === 'function') {
      const verdict = validate(parsed);
      if (verdict && typeof verdict === 'object') {
        if ('success' in verdict) {
          if (!verdict.success) {
            invalidCount += 1;
            return;
          }
          finalValue = verdict.data;
        } else if ('ok' in verdict) {
          if (!verdict.ok) {
            invalidCount += 1;
            return;
          }
          finalValue = verdict.value;
        }
      } else if (!verdict) {
        invalidCount += 1;
        return;
      }
    }

    items.push(finalValue);
    onItem?.(finalValue, parsed);
  }

  function scanSeekArray() {
    while (scanPos < buffer.length && phase === 'SEEK_ARRAY') {
      const ch = buffer[scanPos];

      if (seekInString) {
        if (seekEscape) {
          seekEscape = false;
          if (seekObjDepth === 1 && seekExpectKey) seekCurrentString += ch;
        } else if (ch === '\\') {
          seekEscape = true;
        } else if (ch === '"') {
          seekInString = false;
          if (seekObjDepth === 1 && seekExpectKey) {
            seekMatchedKey = seekCurrentString === targetKey;
            seekExpectKey = false;
            seekExpectColon = seekMatchedKey;
          }
        } else if (seekObjDepth === 1 && seekExpectKey) {
          seekCurrentString += ch;
        }
        scanPos += 1;
        continue;
      }

      if (ch === '"') {
        seekInString = true;
        seekCurrentString = '';
        scanPos += 1;
        continue;
      }

      if (seekExpectColon) {
        if (isWs(ch)) {
          scanPos += 1;
          continue;
        }
        if (ch === ':') {
          seekExpectColon = false;
          seekExpectArray = true;
          scanPos += 1;
          continue;
        }
        seekExpectColon = false;
        seekMatchedKey = false;
      }

      if (seekExpectArray) {
        if (isWs(ch)) {
          scanPos += 1;
          continue;
        }
        if (ch === '[') {
          phase = 'IN_ARRAY';
          seekExpectArray = false;
          scanPos += 1;
          compactConsumed(scanPos);
          return;
        }
        seekExpectArray = false;
        seekMatchedKey = false;
      }

      if (!targetKey && ch === '[') {
        phase = 'IN_ARRAY';
        scanPos += 1;
        compactConsumed(scanPos);
        return;
      }

      if (ch === '{') {
        seekObjDepth += 1;
        if (seekObjDepth === 1 && targetKey) {
          seekExpectKey = true;
          seekMatchedKey = false;
        }
      } else if (ch === '}') {
        seekObjDepth = Math.max(0, seekObjDepth - 1);
        if (seekObjDepth === 1 && targetKey) {
          seekExpectKey = false;
          seekMatchedKey = false;
        }
      } else if (ch === ',' && seekObjDepth === 1 && targetKey) {
        seekExpectKey = true;
        seekMatchedKey = false;
      }

      scanPos += 1;
    }

    // Keep unread buffer bounded during SEEK_ARRAY when no array started yet
    if (phase === 'SEEK_ARRAY' && !seekInString && scanPos > 0) {
      compactConsumed(scanPos);
    }
  }

  function scanInArray() {
    while (scanPos < buffer.length && phase === 'IN_ARRAY') {
      const ch = buffer[scanPos];

      if (!inItem) {
        if (ch === '{') {
          inItem = true;
          itemStart = scanPos;
          itemObjDepth = 1;
          itemArrDepth = 0;
          itemInString = false;
          itemEscape = false;
        } else if (ch === ']') {
          phase = 'CLOSED';
          scanPos += 1;
          compactConsumed(scanPos);
          return;
        }
        scanPos += 1;
        continue;
      }

      if (itemInString) {
        if (itemEscape) {
          itemEscape = false;
        } else if (ch === '\\') {
          itemEscape = true;
        } else if (ch === '"') {
          itemInString = false;
        }
        scanPos += 1;
        continue;
      }

      if (ch === '"') {
        itemInString = true;
      } else if (ch === '{') {
        itemObjDepth += 1;
      } else if (ch === '}') {
        itemObjDepth -= 1;
        if (itemObjDepth === 0 && itemArrDepth === 0) {
          const objStr = buffer.slice(itemStart, scanPos + 1);
          const nextPos = scanPos + 1;
          inItem = false;
          itemStart = -1;
          compactConsumed(nextPos);
          handleParsedObject(objStr);
          continue;
        }
      } else if (ch === '[') {
        itemArrDepth += 1;
      } else if (ch === ']') {
        if (itemArrDepth > 0) {
          itemArrDepth -= 1;
        } else {
          // Unexpected closing bracket while inside an unclosed item object:
          // item is malformed/truncated — drop it without emitting.
          malformedCount += 1;
          inItem = false;
          itemStart = -1;
          itemObjDepth = 0;
          phase = 'CLOSED';
          scanPos += 1;
          compactConsumed(scanPos);
          return;
        }
      }

      scanPos += 1;
    }

    if (phase === 'IN_ARRAY' && !inItem && scanPos > 0) {
      compactConsumed(scanPos);
    }
  }

  function process() {
    if (phase === 'SEEK_ARRAY') scanSeekArray();
    if (phase === 'IN_ARRAY') scanInArray();
  }

  function pushText(text) {
    if (!text || phase === 'CLOSED' || overflowed) return;
    if (buffer.length + text.length > limit) {
      overflowed = true;
      return;
    }
    buffer += text;
    process();
    if (buffer.length > limit) {
      overflowed = true;
      buffer = '';
      scanPos = 0;
      inItem = false;
      itemStart = -1;
    }
  }

  return {
    /**
     * Feed the next streamed chunk (string or Uint8Array/Buffer).
     * Emits any newly completed valid items via `onItem` immediately.
     */
    push(chunk) {
      if (finalized || overflowed || phase === 'CLOSED' || chunk == null) return;
      if (typeof chunk === 'string') {
        pushText(chunk);
      } else if (chunk instanceof Uint8Array) {
        pushText(decoder.decode(chunk, { stream: true }));
      }
    },

    /**
     * Finalize the parser at end-of-stream and report completeness/diagnostics.
     * Never emits incomplete or malformed items.
     */
    flush() {
      if (!finalized) {
        finalized = true;
        const tail = decoder.decode();
        if (tail) pushText(tail);
      }
      const hasPartialItem = inItem;
      const truncated = overflowed || phase !== 'CLOSED' || hasPartialItem;
      return {
        items: [...items],
        complete: !truncated && malformedCount === 0,
        truncated,
        malformedCount,
        invalidCount,
        overflowed,
      };
    },

    /** Snapshot of valid items emitted so far. */
    getItems() {
      return [...items];
    },
  };
}
