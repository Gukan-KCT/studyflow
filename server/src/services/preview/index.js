import { openDeck, renderSlide } from './pptx.js';
import { renderDocx } from './docx.js';

/**
 * Previews of the original uploaded files: what the document viewer shows.
 * They are made from the stored file on request and never touch the extracted
 * text, chunks or anything the study features read.
 *
 * A few recently opened files stay ready in memory (a small, time-limited
 * cache), so turning slides does not re-read the whole deck each time.
 */

const PREVIEW_KINDS = {
  pdf: 'pdf',
  pptx: 'slides',
  docx: 'docx',
  txt: 'text',
  md: 'markdown',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
};

export function previewKind(fileExt) {
  return PREVIEW_KINDS[String(fileExt ?? '').toLowerCase()] ?? 'none';
}

class SmallCache {
  constructor(max, ttlMs) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.map = new Map();
  }

  get(key) {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, hit); // most recently used last
    return hit.value;
  }

  set(key, value) {
    this.map.delete(key);
    this.map.set(key, { value, at: Date.now() });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }

  clear() {
    this.map.clear();
  }
}

const decks = new SmallCache(4, 10 * 60 * 1000);
const pages = new SmallCache(3, 10 * 60 * 1000);

// Keyed by the stored file, so a document's preview is never served for another
const keyOf = (doc) => `${doc.id}:${doc.storageKey}`;

async function deckFor(doc, load) {
  const key = keyOf(doc);
  let deck = decks.get(key);
  if (!deck) {
    deck = openDeck(await load());
    decks.set(key, deck);
  }
  return deck;
}

/** What the viewer needs to lay out a deck: its slide count and slide size. */
export async function slidesInfo(doc, load) {
  const deck = await deckFor(doc, load);
  return { slideCount: deck.slides.length, width: deck.width, height: deck.height };
}

/** Slide `n` as an HTML page. */
export async function slidePage(doc, n, load) {
  return renderSlide(await deckFor(doc, load), n);
}

/** A Word document as an HTML page. */
export async function docxPage(doc, load) {
  const key = keyOf(doc);
  let html = pages.get(key);
  if (!html) {
    html = await renderDocx(await load());
    pages.set(key, html);
  }
  return html;
}

/** For tests. */
export function clearPreviewCache() {
  decks.clear();
  pages.clear();
}
