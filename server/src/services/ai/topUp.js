export const MAX_TOP_UP_CALLS = 10;

/**
 * Requested quantities: after the planned calls, ask only for what is still
 * missing, a few items per call and a bounded number of times. It stops at once
 * when a round adds nothing new (the document has no more distinct material),
 * so it never loops on a provider, never pads with duplicates and never asks
 * again for items that already exist.
 *
 * @param have     items so far (already de-duplicated)
 * @param target   how many the student asked for
 * @param perCall  most items one call may ask for (the per-call token limits)
 * @param request  async (count, pool) => new items
 * @param dedupe   pool => pool without near-duplicates
 * @returns { items, calls }
 */
export async function topUp({ have, target, perCall, request, dedupe, signal, maxCalls }) {
  let items = have;
  // Room for a model that writes fewer than asked, within a hard limit on extra calls
  const limit = maxCalls ?? Math.min(MAX_TOP_UP_CALLS, 2 * Math.ceil(Math.max(0, target - have.length) / perCall) + 2);
  let calls = 0;
  while (items.length < target && calls < limit) {
    if (signal?.aborted) break;
    const need = Math.min(perCall, target - items.length);
    calls += 1;
    let extra;
    try {
      extra = await request(need, items);
    } catch (err) {
      // Stop on cancellation or a permanent error; keep what there is on anything else
      if (signal?.aborted || err?.kind === 'auth' || err?.kind === 'cancelled') throw err;
      break;
    }
    const before = items.length;
    items = dedupe([...items, ...(extra ?? [])]);
    if (items.length === before) break;
  }
  return { items: items.slice(0, target), calls };
}

/** The prompts already written, for the model to avoid: a short list, never the whole pool. */
export function avoidList(texts, { max = 40, chars = 110 } = {}) {
  return texts.slice(-max).map((t) => `- ${String(t).replace(/\s+/g, ' ').slice(0, chars)}`).join('\n');
}
