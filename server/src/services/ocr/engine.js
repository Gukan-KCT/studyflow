import { createWorker } from 'tesseract.js';
import { createHash } from 'node:crypto';
import { OCR_CONFIG, resolveLangPath } from './config.js';
import { filterOcrText } from './filter.js';
import { prepareImage } from './preprocess.js';
import { logger } from '../../logger.js';

// Tesseract page segmentation. SINGLE_BLOCK is the more reliable one but reads
// straight across columns; AUTO reads columns in order but sometimes splits
// first letters off ordinary lines, so it is used only where there are columns.
const PSM_AUTO = '3';
const PSM_SINGLE_BLOCK = '6';
const RETRY_BELOW_CONFIDENCE = 65;

class OcrWorkerPool {
  constructor() {
    this.workers = [];
    this.busyWorkers = new Set();
    this.queue = [];
    this.spawning = 0; // workers being created; they count toward the limit
    this.idleTimers = new Map();
    this.isTerminating = false;
  }

  async acquireWorker(lang = 'eng') {
    if (this.isTerminating) {
      throw new Error('OCR worker pool is shutting down');
    }

    const idleWorker = this.workers.find((w) => !this.busyWorkers.has(w) && w.__lang === lang);
    if (idleWorker) {
      this._markBusy(idleWorker);
      return idleWorker;
    }

    if (this.workers.length + this.spawning < OCR_CONFIG.maxWorkers) {
      return this._spawnBusyWorker(lang);
    }

    // Wait in queue for next available worker
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject, lang });
    });
  }

  releaseWorker(worker) {
    this.busyWorkers.delete(worker);
    if (this.isTerminating) {
      this._destroyWorker(worker);
      return;
    }

    const nextIdx = this.queue.findIndex((item) => item.lang === worker.__lang);
    if (nextIdx !== -1) {
      const [nextItem] = this.queue.splice(nextIdx, 1);
      this._markBusy(worker);
      nextItem.resolve(worker);
      return;
    }

    const timer = setTimeout(() => {
      if (!this.busyWorkers.has(worker)) this._destroyWorker(worker);
    }, OCR_CONFIG.workerIdleMs);
    timer.unref?.();
    this.idleTimers.set(worker, timer);
  }

  _markBusy(worker) {
    clearTimeout(this.idleTimers.get(worker));
    this.idleTimers.delete(worker);
    this.busyWorkers.add(worker);
  }

  async _spawnBusyWorker(lang) {
    this.spawning++;
    try {
      const worker = await this._spawnWorker(lang);
      if (this.isTerminating) {
        await worker.terminate().catch(() => {});
        throw new Error('OCR worker pool is shutting down');
      }
      this.workers.push(worker);
      this.busyWorkers.add(worker);
      return worker;
    } finally {
      this.spawning--;
    }
  }

  async _spawnWorker(lang) {
    const langPath = resolveLangPath(lang);
    if (!langPath) {
      throw new Error(
        `OCR language data for "${lang}" not found. Ensure @tesseract.js-data/${lang} is installed or OCR_LANG_PATH is configured.`
      );
    }

    const worker = await createWorker(lang, 1, {
      langPath,
      cacheMethod: 'readOnly',
      gzip: true,
      errorHandler: (err) => {
        logger.warn('Tesseract worker internal error', { error: err?.message || String(err) });
      },
    });

    worker.__lang = lang;
    return worker;
  }

  async _destroyWorker(worker) {
    clearTimeout(this.idleTimers.get(worker));
    this.idleTimers.delete(worker);
    this.busyWorkers.delete(worker);
    const idx = this.workers.indexOf(worker);
    if (idx !== -1) this.workers.splice(idx, 1);
    try {
      await worker.terminate();
    } catch {
      // Ignore cleanup error
    }
    this._serveQueue();
  }

  /** Replace lost workers so queued pages are never left waiting forever. */
  _serveQueue() {
    while (
      !this.isTerminating &&
      this.queue.length > 0 &&
      this.workers.length + this.spawning < OCR_CONFIG.maxWorkers
    ) {
      const item = this.queue.shift();
      this._spawnBusyWorker(item.lang).then(item.resolve, (err) => {
        item.reject(err);
        this._serveQueue();
      });
    }
  }

  async terminate() {
    this.isTerminating = true;
    for (const item of this.queue) {
      item.reject(new Error('OCR worker pool terminated'));
    }
    this.queue = [];
    await Promise.all([...this.workers].map((w) => this._destroyWorker(w)));
    this.isTerminating = false;
  }
}

// Global singleton worker pool
const pool = new OcrWorkerPool();

// Clean up on process exit
if (typeof process !== 'undefined') {
  process.on('SIGTERM', () => pool.terminate());
  process.on('SIGINT', () => pool.terminate());
}

/**
 * Validates whether an image buffer contains recognized image magic bytes.
 */
export function isValidImageHeader(buf) {
  if (!buf || buf.length < 4) return false;
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // BMP: 42 4D
  if (buf[0] === 0x42 && buf[1] === 0x4d) return true;
  // TIFF: 49 49 2A 00 or 4D 4D 00 2A
  if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
      (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)) return true;
  // WebP: 'RIFF' .... 'WEBP'
  if (buf.length >= 12 &&
      buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return true;
  return false;
}

function emptyResult(base, status, extra = {}) {
  return {
    text: '',
    rawText: '',
    confidence: 0,
    words: [],
    lines: [],
    steps: [],
    processingTimeMs: 0,
    status,
    accepted: false,
    ...base,
    ...extra,
  };
}

/** One bounded recognition. A worker that fails or times out is discarded. */
async function runTesseract(image, { language, psm, timeoutMs }) {
  const worker = await pool.acquireWorker(language);
  let timer;
  let abandoned = false;
  try {
    const work = (async () => {
      if (worker.__psm !== psm) {
        await worker.setParameters({ tessedit_pageseg_mode: psm });
        worker.__psm = psm;
        // Calling a worker that was stopped meanwhile throws outside any promise
        if (abandoned) throw new Error('OCR attempt was abandoned');
      }
      return worker.recognize(image, {}, { text: true, blocks: true });
    })();
    work.catch(() => {}); // a late failure after the timeout is already handled
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`OCR timed out after ${timeoutMs}ms`)), timeoutMs);
    });
    const { data } = await Promise.race([work, timeout]);
    pool.releaseWorker(worker);
    return data;
  } catch (err) {
    abandoned = true;
    await pool._destroyWorker(worker);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Lines and words in reading order, boxes in the source image's pixels. */
function collectLayout(data, toSourceBox) {
  const lines = [];
  const words = [];
  const entry = (n) => ({
    text: n.text.trim(),
    confidence: Math.round(n.confidence),
    bbox: toSourceBox(n.bbox),
  });
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        for (const word of line.words) words.push({ ...entry(word), line: lines.length });
        lines.push(entry(line));
      }
    }
  }
  return { lines, words };
}

/**
 * Recognizes text from an image using local Tesseract.js.
 *
 * @param {Buffer | Uint8Array | { data: Uint8ClampedArray, width: number, height: number }} input
 *   Encoded image bytes (PNG, JPEG, WebP, …) or raw RGBA pixels
 * @param {object} options
 * @param {string} [options.language='eng'] - OCR language
 * @param {string} [options.sourceType='image'] - Diagnostic source identifier
 * @param {number} [options.timeoutMs] - Limit for each recognition attempt
 * @param {number} [options.confidenceThreshold] - Minimum confidence to accept
 * @returns {Promise<object>} - Structured OCR result with word and line boxes
 */
export async function recognizeImage(input, options = {}) {
  const language = options.language || OCR_CONFIG.defaultLanguage;
  const sourceType = options.sourceType || 'image';
  const timeoutMs = options.timeoutMs || OCR_CONFIG.timeoutMs;
  const base = { language, sourceType, imageHash: null };

  const isPixels = Boolean(input?.data && input.width && input.height);
  if (!isPixels) {
    if (!(input instanceof Uint8Array) || input.length === 0) return emptyResult(base, 'EMPTY_INPUT');
    if (!isValidImageHeader(input)) {
      return emptyResult(base, 'INVALID_IMAGE_FORMAT', {
        rejectionReason: 'Invalid or unsupported image format',
      });
    }
  }

  base.imageHash = createHash('sha256').update(isPixels ? input.data : input).digest('hex');
  const startedAt = Date.now();

  try {
    const prepared = await prepareImage(input);
    const psm = prepared.columns ? PSM_AUTO : PSM_SINGLE_BLOCK;
    let data = await runTesseract(prepared.image, { language, timeoutMs, psm });
    let used = prepared;

    // Safety net: if the result is weak, retry the plain image with the other
    // layout mode and keep whichever Tesseract is more confident in.
    if (data.confidence < RETRY_BELOW_CONFIDENCE && (data.text.trim().length >= 20 || prepared.steps.length)) {
      const otherPsm = prepared.columns ? PSM_SINGLE_BLOCK : PSM_AUTO;
      const retry = await runTesseract(prepared.plain, { language, timeoutMs, psm: otherPsm }).catch(() => null);
      if (retry && retry.confidence > data.confidence) {
        data = retry;
        used = { steps: ['plain-retry'], toSourceBox: prepared.plainToSourceBox };
      }
    }

    const rawText = data.text || '';
    const confidence = Math.round(data.confidence || 0);
    const filter = filterOcrText(rawText, confidence, options);

    return {
      ...base,
      text: filter.cleanText,
      rawText,
      confidence,
      ...collectLayout(data, used.toSourceBox),
      steps: used.steps,
      processingTimeMs: Date.now() - startedAt,
      status: filter.accepted ? 'COMPLETED' : `REJECTED_${filter.reason}`,
      accepted: filter.accepted,
      rejectionReason: filter.reason,
    };
  } catch (err) {
    const processingTimeMs = Date.now() - startedAt;
    logger.warn('OCR recognition failed for image', {
      imageHash: base.imageHash,
      sourceType,
      error: err.message,
      elapsedMs: processingTimeMs,
    });
    return emptyResult(base, 'FAILED', { processingTimeMs, error: err.message });
  }
}

/**
 * Cleanly terminates the OCR worker pool. Useful in tests and on graceful server shutdown.
 */
export async function terminateOcrPool() {
  await pool.terminate();
}

/**
 * Accessor for active pool stats (for diagnostics and testing).
 */
export function getOcrPoolStats() {
  return {
    totalWorkers: pool.workers.length,
    busyWorkers: pool.busyWorkers.size,
    queuedTasks: pool.queue.length,
  };
}
//
