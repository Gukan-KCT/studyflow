import { createCanvas } from '@napi-rs/canvas';
import { logger } from '../../logger.js';

/**
 * Renders a PDF.js page object to an in-memory PNG image buffer.
 *
 * @param {object} page - PDF.js PageProxy
 * @param {object} [options]
 * @param {number} [options.scale=1.5] - Rendering scale (1.5 = approx 108-150 DPI)
 * @param {number} [options.maxDimension=4096] - Maximum allowed pixel dimension
 * @param {boolean} [options.asCanvas=false] - Return the canvas and skip PNG encoding
 * @returns {Promise<{ imageBuffer?: Buffer, canvas?: object, width: number, height: number }>}
 */
export async function renderPdfPage(page, options = {}) {
  const baseScale = options.scale || 1.5;
  const maxDim = options.maxDimension || 4096;

  const rawViewport = page.getViewport({ scale: baseScale, rotation: page.rotate || 0 });

  let scale = baseScale;
  if (rawViewport.width > maxDim || rawViewport.height > maxDim) {
    const largestSide = Math.max(rawViewport.width, rawViewport.height);
    scale = baseScale * (maxDim / largestSide);
  }

  const viewport = page.getViewport({ scale, rotation: page.rotate || 0 });
  const width = Math.max(1, Math.floor(viewport.width));
  const height = Math.max(1, Math.floor(viewport.height));

  const canvas = createCanvas(width, height);
  const canvasContext = canvas.getContext('2d');

  // Fill with solid white to prevent transparent/black background artifacts
  canvasContext.fillStyle = '#ffffff';
  canvasContext.fillRect(0, 0, width, height);

  try {
    await page.render({
      canvasContext,
      viewport,
    }).promise;

    if (options.asCanvas) return { canvas, width, height };

    const imageBuffer = canvas.toBuffer('image/png');
    return {
      imageBuffer,
      width,
      height,
    };
  } catch (err) {
    logger.warn('PDF page rendering failed', { error: err.message, pageNum: page.pageNumber });
    throw err;
  }
}

//
