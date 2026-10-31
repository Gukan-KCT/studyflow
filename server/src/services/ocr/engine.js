import { createWorker } from 'tesseract.js';
import { createHash } from 'node:crypto';
import { OCR_CONFIG, resolveLangPath } from './config.js';
import { filterOcrText } from './filter.js';
import { logger } from '../../logger.js';

class OcrWorkerPool {
  constructor() {
    this.workers = [];
    this.busyWorkers = new Set();
    this.queue = [];
    this.isTerminating = false;
    this.initPromise = null;
  }

  async acquireWorker(lang = 'eng') {
    if (this.isTerminating) {
      throw new Error('OCR worker pool is shutting down');
    }

    // Check if an existing idle worker is available
    const idleWorker = this.workers.find((w) => !this.busyWorkers.has(w) && w.__lang === lang);
    if (idleWorker) {
      this.busyWorkers.add(idleWorker);
      return idleWorker;
    }

    // If pool has capacity, spawn a new worker
    if (this.workers.length < OCR_CONFIG.maxWorkers) {
      const worker = await this._spawnWorker(lang);
      this.workers.push(worker);
      this.busyWorkers.add(worker);
      return worker;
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

    // Check if tasks are waiting in queue
    if (this.queue.length > 0) {
      const nextIdx = this.queue.findIndex((item) => item.lang === worker.__lang);
      if (nextIdx !== -1) {
        const [nextItem] = this.queue.splice(nextIdx, 1);
        this.busyWorkers.add(worker);
        nextItem.resolve(worker);
        return;
      }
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
    try {
      await worker.terminate();
    } catch {
      // Ignore cleanup error
    }
    const idx = this.workers.indexOf(worker);
    if (idx !== -1) this.workers.splice(idx, 1);
  }

  async terminate() {
    this.isTerminating = true;
    for (const item of this.queue) {
      item.reject(new Error('OCR worker pool terminated'));
    }
    this.queue = [];

    const activeWorkers = [...this.workers];
    this.workers = [];
    this.busyWorkers.clear();

    await Promise.all(activeWorkers.map((w) => this._destroyWorker(w)));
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

/**
 * Recognizes text from an image buffer using local Tesseract.js.
 *
 * @param {Buffer | Uint8Array} imageBuffer - Raw image bytes (PNG, JPEG, etc.)
 * @param {object} options
 * @param {string} [options.language='eng'] - OCR language
 * @param {string} [options.sourceType='image'] - Diagnostic source identifier
 * @param {number} [options.timeoutMs] - Recognition timeout
 * @param {number} [options.confidenceThreshold] - Minimum confidence to accept
 * @returns {Promise<object>} - Structured OCR result
 */
export async function recognizeImage(imageBuffer, options = {}) {
  const language = options.language || OCR_CONFIG.defaultLanguage;
  const sourceType = options.sourceType || 'image';
  const timeoutMs = options.timeoutMs || OCR_CONFIG.timeoutMs;

  if (!imageBuffer || !(imageBuffer instanceof Uint8Array || Buffer.isBuffer(imageBuffer)) || imageBuffer.length === 0) {
    return {
      text: '',
      confidence: 0,
      language,
      sourceType,
      imageHash: null,
      processingTimeMs: 0,
      status: 'EMPTY_INPUT',
      accepted: false,
    };
  }

  if (!isValidImageHeader(imageBuffer)) {
    return {
      text: '',
      confidence: 0,
      language,
      sourceType,
      imageHash: null,
      processingTimeMs: 0,
      status: 'INVALID_IMAGE_FORMAT',
      accepted: false,
      rejectionReason: 'Invalid or unsupported image format',
    };
  }

  const imageHash = createHash('sha256').update(imageBuffer).digest('hex');
  const startedAt = Date.now();

  let worker = null;
  try {
    worker = await pool.acquireWorker(language);

    // Timeout-bounded recognition
    const recognitionPromise = worker.recognize(imageBuffer);
    const timeoutPromise = new Promise((_, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`OCR timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      recognitionPromise.finally(() => clearTimeout(timer));
    });

    const result = await Promise.race([recognitionPromise, timeoutPromise]);
    const processingTimeMs = Date.now() - startedAt;

    const rawText = result?.data?.text || '';
    const confidence = Math.round(result?.data?.confidence || 0);

    const filter = filterOcrText(rawText, confidence, options);

    return {
      text: filter.cleanText,
      rawText,
      confidence,
      language,
      sourceType,
      imageHash,
      processingTimeMs,
      status: filter.accepted ? 'COMPLETED' : `REJECTED_${filter.reason}`,
      accepted: filter.accepted,
      rejectionReason: filter.reason,
    };
  } catch (err) {
    const processingTimeMs = Date.now() - startedAt;
    logger.warn('OCR recognition failed for image', {
      imageHash,
      sourceType,
      error: err.message,
      elapsedMs: processingTimeMs,
    });

    // Destroy worker if recognition failed to prevent worker poisoning
    if (worker) {
      await pool._destroyWorker(worker);
      worker = null;
    }

    return {
      text: '',
      rawText: '',
      confidence: 0,
      language,
      sourceType,
      imageHash,
      processingTimeMs,
      status: 'FAILED',
      accepted: false,
      error: err.message,
    };
  } finally {
    if (worker) {
      pool.releaseWorker(worker);
    }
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
