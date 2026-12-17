import { createRequire } from 'node:module';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { OCR_CONFIG } from './config.js';
import { logger } from '../../logger.js';

/**
 * Conditional image clean-up before OCR, using OpenCV (WebAssembly, local).
 *
 * Each step runs only when the image needs it. That matters for accuracy, not
 * just speed: median filtering slightly harms clean pages, and adaptive
 * thresholding turns scan noise into thousands of false characters.
 */

const require = createRequire(import.meta.url);

const NOISE_LEVEL = 5; // median difference from a 3x3 median filter (0-255)
const UNEVEN_LIGHT = 60; // brightness range of the paper background (0-255)
const MIN_SKEW_DEG = 0.4;
const MAX_SKEW_DEG = 15;
const SMALL_TEXT_PX = 9; // median character height that needs enlarging 2x
const TINY_TEXT_PX = 5; // … and 3x
const SMALL_IMAGE_PX = 1400; // only smaller images can need enlarging

let cvPromise = null;

/** Loaded on first use: it costs memory that text-only documents never need. */
function loadOpenCv() {
  cvPromise ??= (async () => {
    try {
      return await require('@techstark/opencv-js');
    } catch (err) {
      logger.warn('OpenCV unavailable, OCR continues without image clean-up', { error: err.message });
      return null;
    }
  })();
  return cvPromise;
}

/** Decode to RGBA on white. EXIF orientation is applied by the decoder. */
async function decode(buffer) {
  const img = await loadImage(Buffer.from(buffer));
  if (img.width * img.height > OCR_CONFIG.maxImagePixels) {
    throw new Error(`Image is too large for OCR (${img.width}x${img.height})`);
  }
  const ratio = Math.min(1, OCR_CONFIG.maxDimension / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * ratio));
  const height = Math.max(1, Math.round(img.height * ratio));
  const ctx = createCanvas(width, height).getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  return { ...pixelsOf(ctx, 0, 0, width, height), sourceScale: ratio };
}

export function pixelsOf(ctx, x, y, width, height) {
  return { data: ctx.getImageData(x, y, width, height).data, width, height };
}

/** Binary PGM: Tesseract reads it directly, which skips PNG compression. */
function toPgm(gray, width, height) {
  return Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), gray]);
}

function grayOf({ data, width, height }) {
  const gray = Buffer.allocUnsafe(width * height);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    gray[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
  }
  return gray;
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

/** Scan noise: how far a typical pixel is from its neighbourhood's median. */
function measureNoise(cv, gray, mat) {
  const median = mat();
  const diff = mat();
  cv.medianBlur(gray, median, 3);
  cv.absdiff(gray, median, diff);
  const histogram = new Uint32Array(256);
  let count = 0;
  for (let i = 0; i < diff.data.length; i += 7, count++) histogram[diff.data[i]]++;
  for (let level = 0, seen = 0; level < 256; level++) {
    seen += histogram[level];
    if (seen >= count / 2) return level;
  }
  return 0;
}

/** Shadows: brightness spread of the page once the text is removed. */
function measureBackground(cv, gray, mat) {
  const small = mat();
  const paper = mat();
  const kernel = mat(cv.Mat.ones(9, 9, cv.CV_8U));
  cv.resize(gray, small, new cv.Size(64, 90), 0, 0, cv.INTER_AREA);
  cv.dilate(small, paper, kernel);
  const levels = [...paper.data].sort((a, b) => a - b);
  return { level: percentile(levels, 0.9), range: percentile(levels, 0.95) - percentile(levels, 0.05) };
}

/** Tilt in degrees from Hough lines along the text, or 0 when unclear. */
function measureSkew(cv, gray, mat) {
  const ratio = Math.min(1, 1000 / Math.max(gray.cols, gray.rows));
  const small = mat();
  const ink = mat();
  const found = mat();
  const kernel = mat(cv.Mat.ones(1, 9, cv.CV_8U));
  const size = new cv.Size(Math.max(1, Math.round(gray.cols * ratio)), Math.max(1, Math.round(gray.rows * ratio)));
  cv.resize(gray, small, size, 0, 0, cv.INTER_AREA);
  cv.medianBlur(small, small, 3);
  cv.adaptiveThreshold(small, ink, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, 25, 15);
  cv.dilate(ink, ink, kernel); // joins letters into lines
  cv.HoughLinesP(ink, found, 1, Math.PI / 720, 120, small.cols * 0.25, 12);

  const angles = [];
  const ends = found.data32S ?? [];
  for (let i = 0; i + 3 < ends.length; i += 4) {
    const angle = (Math.atan2(ends[i + 3] - ends[i + 1], ends[i + 2] - ends[i]) * 180) / Math.PI;
    if (Math.abs(angle) <= MAX_SKEW_DEG) angles.push(angle);
  }
  if (angles.length < 5) return 0;
  angles.sort((a, b) => a - b);
  // Text lines agree with each other; lines in a diagram do not
  if (percentile(angles, 0.75) - percentile(angles, 0.25) > 1.5) return 0;
  return percentile(angles, 0.5);
}

function measureTextHeight(cv, gray, mat) {
  const ink = mat();
  const stats = mat();
  cv.threshold(gray, ink, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);
  const count = cv.connectedComponentsWithStats(ink, mat(), stats, mat());
  const heights = [];
  for (let i = 1; i < count; i++) {
    const w = stats.data32S[i * 5 + 2];
    const h = stats.data32S[i * 5 + 3];
    if (h >= 3 && h < 120 && w < h * 4) heights.push(h);
  }
  if (heights.length < 10) return null;
  return percentile(heights.sort((a, b) => a - b), 0.5);
}

/**
 * Does the page have side-by-side columns of running text?
 *
 * Looks for a vertical gap that stays empty through at least half of the page
 * while text fills the space on both sides. Table columns do not qualify:
 * their short cells leave gaps of their own, and tables read best row by row.
 */
function hasTextColumns(cv, image, mat) {
  const ratio = Math.min(1, 1000 / Math.max(image.cols, image.rows));
  const width = Math.round(image.cols * ratio);
  const height = Math.round(image.rows * ratio);
  if (width < 300 || height < 300) return false;
  const small = mat();
  const ink = mat();
  cv.resize(image, small, new cv.Size(width, height), 0, 0, cv.INTER_AREA);
  cv.adaptiveThreshold(small, ink, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, 25, 15);

  const BANDS = 8;
  const bandHeight = Math.floor(height / BANDS);
  const pixels = ink.data;
  const bands = [];
  for (let band = 0; band < BANDS; band++) {
    const filled = new Uint8Array(width);
    for (let y = band * bandHeight; y < (band + 1) * bandHeight; y++) {
      for (let x = 0; x < width; x++) if (pixels[y * width + x]) filled[x] = 1;
    }
    const left = filled.indexOf(1);
    const right = filled.lastIndexOf(1);
    if (right - left > width * 0.4) bands.push({ filled, left, right });
  }
  if (bands.length < 3) return false;

  const share = (filled, from, to) => {
    let n = 0;
    for (let x = from; x < to; x++) n += filled[x];
    return n / Math.max(1, to - from);
  };
  const minGap = Math.max(8, Math.round(width * 0.015));
  const minColumn = width * 0.18;
  const votes = new Uint8Array(width);
  for (const { filled, left, right } of bands) {
    for (let x = left; x <= right; x++) {
      if (filled[x]) continue;
      const start = x;
      while (!filled[x]) x++;
      const isGutter =
        x - start >= minGap && start - left >= minColumn && right - x >= minColumn &&
        share(filled, start - minColumn, start) > 0.75 && share(filled, x, x + minColumn) > 0.75;
      if (isGutter) for (let i = start; i < x; i++) votes[i]++;
    }
  }
  return Math.max(...votes) >= Math.max(3, bands.length / 2);
}

/** Rotate upright on an enlarged canvas so page corners are not cut off. */
function deskew(cv, src, degrees, paperLevel, mat) {
  const rad = (Math.abs(degrees) * Math.PI) / 180;
  const width = Math.ceil(src.cols * Math.cos(rad) + src.rows * Math.sin(rad));
  const height = Math.ceil(src.cols * Math.sin(rad) + src.rows * Math.cos(rad));
  const m = mat(cv.getRotationMatrix2D(new cv.Point(src.cols / 2, src.rows / 2), degrees, 1));
  m.data64F[2] += (width - src.cols) / 2;
  m.data64F[5] += (height - src.rows) / 2;
  const out = mat();
  cv.warpAffine(
    src, out, m, new cv.Size(width, height), cv.INTER_LINEAR, cv.BORDER_CONSTANT,
    new cv.Scalar(paperLevel, paperLevel, paperLevel, 255)
  );
  const [a, b, tx, c, d, ty] = m.data64F;
  const det = a * d - b * c;
  const invert = (x, y) => [(d * (x - tx) - b * (y - ty)) / det, (a * (y - ty) - c * (x - tx)) / det];
  return { out, invert };
}

function mapBox(box, mapPoint) {
  const corners = [
    mapPoint(box.x0, box.y0), mapPoint(box.x1, box.y0),
    mapPoint(box.x0, box.y1), mapPoint(box.x1, box.y1),
  ];
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  return {
    x0: Math.round(Math.min(...xs)), y0: Math.round(Math.min(...ys)),
    x1: Math.round(Math.max(...xs)), y1: Math.round(Math.max(...ys)),
  };
}

/**
 * Prepare an image for Tesseract.
 *
 * @param {Uint8Array | { data, width, height }} input - encoded bytes or RGBA pixels
 * @returns {Promise<{ image: Buffer, plain: Buffer, steps: string[], columns: boolean, toSourceBox: Function }>}
 *   `columns` tells whether text runs in side-by-side columns; `plain` is the untouched grayscale image; `toSourceBox` maps a box found
 *   in `image` back to source pixels, `plainToSourceBox` does so for `plain`.
 */
export async function prepareImage(input) {
  const isEncoded = input instanceof Uint8Array;
  // TIFF and BMP are not decodable here; Tesseract reads those itself
  if (isEncoded && (input[0] === 0x49 || input[0] === 0x4d || input[0] === 0x42)) {
    const image = Buffer.from(input);
    const same = (box) => box;
    return { image, plain: image, steps: [], columns: false, toSourceBox: same, plainToSourceBox: same };
  }

  const pixels = isEncoded ? await decode(input) : input;
  const { width, height, sourceScale = 1 } = pixels;
  const grayBytes = grayOf(pixels);
  const plain = toPgm(grayBytes, width, height);
  const unscale = (box) => (sourceScale === 1 ? box : mapBox(box, (x, y) => [x / sourceScale, y / sourceScale]));
  const untouched = { image: plain, plain, steps: ['grayscale'], columns: false, toSourceBox: unscale, plainToSourceBox: unscale };

  // Rendering and clean-up block this thread: let waiting requests run between
  await new Promise(setImmediate);
  const cv = OCR_CONFIG.preprocess && Math.min(width, height) >= 16 ? await loadOpenCv() : null;
  if (!cv) return untouched;

  // OpenCV memory is not garbage collected: every Mat is tracked and freed
  const owned = [];
  const mat = (m = new cv.Mat()) => {
    owned.push(m);
    return m;
  };

  try {
    let current = mat(new cv.Mat(height, width, cv.CV_8UC1));
    current.data.set(grayBytes);

    const steps = ['grayscale'];
    const undo = [];
    const noise = measureNoise(cv, current, mat);
    const paper = measureBackground(cv, current, mat);
    const noisy = noise >= NOISE_LEVEL;

    if (!noisy && Math.max(width, height) < SMALL_IMAGE_PX) {
      const textHeight = measureTextHeight(cv, current, mat);
      if (textHeight !== null && textHeight <= SMALL_TEXT_PX) {
        const factor = textHeight <= TINY_TEXT_PX ? 3 : 2;
        const enlarged = mat();
        cv.resize(current, enlarged, new cv.Size(width * factor, height * factor), 0, 0, cv.INTER_CUBIC);
        current = enlarged;
        undo.unshift((x, y) => [x / factor, y / factor]);
        steps.push('upscale');
      }
    }

    const skew = measureSkew(cv, current, mat);
    if (Math.abs(skew) >= MIN_SKEW_DEG) {
      const { out, invert } = deskew(cv, current, skew, paper.level, mat);
      current = out;
      undo.unshift(invert);
      steps.push('deskew');
    }

    if (noisy) {
      const clean = mat();
      cv.medianBlur(current, clean, 3);
      cv.GaussianBlur(clean, clean, new cv.Size(3, 3), 0);
      current = clean;
      steps.push('denoise');
    }

    if (paper.range >= UNEVEN_LIGHT) {
      const binary = mat();
      // A wider window and stricter offset keep leftover noise out of the result
      const [window, offset] = noisy ? [51, 20] : [31, 12];
      cv.adaptiveThreshold(current, binary, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, window, offset);
      current = binary;
      steps.push('adaptive-threshold');
    }

    const columns = hasTextColumns(cv, current, mat);
    if (steps.length === 1) return { ...untouched, columns };
    return {
      image: toPgm(Buffer.from(current.data), current.cols, current.rows),
      plain,
      steps,
      columns,
      toSourceBox: (box) => unscale(undo.reduce((b, fn) => mapBox(b, fn), box)),
      plainToSourceBox: unscale,
    };
  } catch (err) {
    logger.warn('OCR image clean-up failed, using the original image', { error: err?.message ?? String(err) });
    return untouched;
  } finally {
    for (const m of owned) m.delete();
  }
}
//
