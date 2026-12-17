import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/**
 * Resolves the local filesystem path containing Tesseract traineddata.
 * Prioritizes:
 * 1. Process environment OCR_LANG_PATH or TESSDATA_PREFIX
 * 2. Installed @tesseract.js-data/eng package directory
 * 3. Local bundled server/src/assets/tessdata
 */
export function resolveLangPath(lang = 'eng') {
  if (process.env.OCR_LANG_PATH && fs.existsSync(process.env.OCR_LANG_PATH)) {
    return path.resolve(process.env.OCR_LANG_PATH);
  }
  if (process.env.TESSDATA_PREFIX && fs.existsSync(process.env.TESSDATA_PREFIX)) {
    return path.resolve(process.env.TESSDATA_PREFIX);
  }

  // Attempt resolution from @tesseract.js-data/eng
  try {
    const pkgJson = require.resolve('@tesseract.js-data/eng/package.json');
    const pkgDir = path.dirname(pkgJson);
    const trainedDataDir = path.join(pkgDir, '4.0.0');
    if (fs.existsSync(path.join(trainedDataDir, `${lang}.traineddata.gz`)) ||
        fs.existsSync(path.join(trainedDataDir, `${lang}.traineddata`))) {
      return trainedDataDir;
    }
  } catch {
    // Package not resolved, fallback to local assets
  }

  // Local fallback directory
  const localAssetDir = path.resolve('server/src/assets/tessdata');
  if (fs.existsSync(localAssetDir)) {
    return localAssetDir;
  }

  return null;
}

const intEnv = (name, fallback) => {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
};

const cpuCount = os.availableParallelism?.() ?? os.cpus().length;

/**
 * Low-resource profile: one worker and a lower render resolution.
 * OCR_LOW_RESOURCE=true|false forces it; otherwise it is chosen from the
 * machine's CPU count and installed memory.
 */
const lowResource = process.env.OCR_LOW_RESOURCE
  ? process.env.OCR_LOW_RESOURCE === 'true'
  : cpuCount <= 2 || os.totalmem() < 6 * 1024 ** 3;

export const OCR_CONFIG = {
  enabled: process.env.ENABLE_OCR !== 'false',
  defaultLanguage: 'eng',
  supportedLanguages: ['eng'],
  lowResource,
  maxWorkers: Math.max(1, intEnv('OCR_MAX_WORKERS', lowResource ? 1 : 2)),
  // Idle workers are released after this long so their memory is returned
  workerIdleMs: Math.max(1000, intEnv('OCR_WORKER_IDLE_MS', 60_000)),
  timeoutMs: intEnv('OCR_TIMEOUT_MS', 30_000),
  confidenceThreshold: intEnv('OCR_CONFIDENCE_THRESHOLD', 45),
  // PDF pages are rendered at this resolution. Higher is slower and is not
  // more accurate: enlarging scan noise makes recognition worse.
  renderDpi: Math.min(300, Math.max(100, intEnv('OCR_RENDER_DPI', lowResource ? 150 : 200))),
  preprocess: process.env.OCR_PREPROCESS !== 'false',
  maxDimension: intEnv('OCR_MAX_DIMENSION', 4096),
  maxImagePixels: intEnv('OCR_MAX_IMAGE_PIXELS', 80_000_000),
  maxPagesPerDoc: intEnv('OCR_MAX_PAGES_PER_DOC', 200),
  maxImagesPerDoc: intEnv('OCR_MAX_IMAGES_PER_DOC', 50),
  engineVersion: 'tesseract.js-7.0.0',
  // Bump when preprocessing or recognition changes so cached pages are redone
  pipelineVersion: 'ocr-v2',
};
//
