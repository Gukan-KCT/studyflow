import path from 'node:path';
import fs from 'node:fs';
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

export const OCR_CONFIG = {
  enabled: process.env.ENABLE_OCR !== 'false',
  defaultLanguage: 'eng',
  supportedLanguages: ['eng'],
  maxWorkers: Math.max(1, parseInt(process.env.OCR_MAX_WORKERS || '2', 10)),
  timeoutMs: parseInt(process.env.OCR_TIMEOUT_MS || '15000', 10),
  confidenceThreshold: parseInt(process.env.OCR_CONFIDENCE_THRESHOLD || '45', 10),
  maxDimension: parseInt(process.env.OCR_MAX_DIMENSION || '4096', 10),
  maxPagesPerDoc: parseInt(process.env.OCR_MAX_PAGES_PER_DOC || '50', 10),
  maxImagesPerDoc: parseInt(process.env.OCR_MAX_IMAGES_PER_DOC || '50', 10),
  engineVersion: 'tesseract.js-7.0.0',
};

