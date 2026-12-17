import { createHash } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { renderPdfPage } from './pdfRenderer.js';
import { countPageImages } from './pdf.js';
import { parsePptxStructure } from './pptx.js';
import { logger } from '../../logger.js';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
});

/**
 * Computes a SHA-256 hash of an image buffer.
 */
export function computeImageHash(buffer) {
  if (!buffer || !(buffer instanceof Uint8Array || Buffer.isBuffer(buffer))) return null;
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * Extracts clean word tokens from OCR text for visual-semantic anchoring.
 */
export function tokenizeOcrText(text) {
  if (!text || typeof text !== 'string') return [];
  return text
    .split(/[\s,.;:!?()[\]{}"'\\/|<>+=*~`@#$%^&]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t));
}

/**
 * Fast byte-level inspection to determine pixel dimensions and MIME type
 * for standard raster image formats (PNG, JPEG, GIF) without rendering or decoding pixels.
 */
export function parseImageDimensions(buffer) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 24) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A ... IHDR
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[12] === 0x49 && // 'I'
    buffer[13] === 0x48 && // 'H'
    buffer[14] === 0x44 && // 'D'
    buffer[15] === 0x52    // 'R'
  ) {
    return {
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
      mimeType: 'image/png',
    };
  }

  // GIF: GIF87a or GIF89a
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return {
      width: buffer.readUInt16LE(6),
      height: buffer.readUInt16LE(8),
      mimeType: 'image/gif',
    };
  }

  // JPEG: FF D8 FF ... SOF0 (0xC0) or SOF2 (0xC2)
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    let offset = 2;
    while (offset < buffer.length - 8) {
      if (buffer[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buffer[offset + 1];
      if (marker === 0xc0 || marker === 0xc2) {
        const height = buffer.readUInt16BE(offset + 5);
        const width = buffer.readUInt16BE(offset + 7);
        return { width, height, mimeType: 'image/jpeg' };
      }
      if (marker !== 0xd8 && marker !== 0xd9 && marker !== 0x00) {
        const len = buffer.readUInt16BE(offset + 2);
        offset += 2 + len;
      } else {
        offset += 2;
      }
    }
  }

  return null;
}

/**
 * Harvests all embedded image assets and occurrences from a PowerPoint presentation (PPTX).
 * Preserves canonical presentation order, slide numbers, bounding box positions, and titles.
 */
export async function harvestPptxImages(buffer, options = {}) {
  const assets = new Map();
  const occurrences = [];
  const diagnostics = {
    discoveredAssets: 0,
    discoveredOccurrences: 0,
    repeatedOccurrences: 0,
    unavailableBuffers: 0,
    extractionErrors: [],
  };

  try {
    const structure = parsePptxStructure(buffer);
    let totalOrderIndex = 0;

    for (const slide of structure.slides) {
      const slideNumber = slide.page;
      const heading = slide.title || null;
      const surroundingText = (slide.paragraphs || [])
        .map((p) => p.text)
        .filter(Boolean)
        .slice(0, 5)
        .join(' ')
        .slice(0, 500);

      const slideImages = slide.images || [];
      for (const img of slideImages) {
        totalOrderIndex++;
        const imgBuffer = img.buffer;

        if (!imgBuffer || imgBuffer.length === 0) {
          diagnostics.unavailableBuffers++;
          diagnostics.extractionErrors.push(`Missing image buffer on slide ${slideNumber} (${img.filename})`);
          continue;
        }

        const hash = computeImageHash(imgBuffer);
        const dimensions = parseImageDimensions(imgBuffer);

        const width = dimensions?.width ?? (img.widthPt ? Math.round(img.widthPt * (96 / 72)) : null);
        const height = dimensions?.height ?? (img.heightPt ? Math.round(img.heightPt * (96 / 72)) : null);
        const mimeType = dimensions?.mimeType || img.mimeType || 'image/png';

        if (!assets.has(hash)) {
          assets.set(hash, {
            hash,
            mimeType,
            originalFilename: img.filename,
            archivePath: img.mediaPath,
            width,
            height,
            sizeBytes: img.sizeBytes || imgBuffer.length,
            isContent: img.isContent,
            isDecorative: img.isDecorative,
            loadBuffer: async () => imgBuffer,
          });
        } else {
          diagnostics.repeatedOccurrences++;
        }

        const ocrText =
          options.existingOcr?.[img.filename] ||
          options.existingOcr?.[img.mediaPath] ||
          options.existingOcr?.[`slide_${slideNumber}`] ||
          null;

        occurrences.push({
          occurrenceId: `pptx_slide_${slideNumber}_img_${totalOrderIndex}`,
          assetHash: hash,
          format: 'pptx',
          slideNumber,
          pageNumber: slideNumber,
          orderIndex: totalOrderIndex,
          position: {
            xPt: img.xPt,
            yPt: img.yPt,
            widthPt: img.widthPt,
            heightPt: img.heightPt,
          },
          alt: img.altText || img.name || null,
          heading,
          surroundingText,
          ocrText,
          ocrTokens: ocrText ? tokenizeOcrText(ocrText) : [],
          classificationHint: img.isContent ? 'content' : img.isDecorative ? 'decorative' : 'unknown',
          provenance: 'pptx-picture-shape',
        });
      }
    }
  } catch (err) {
    diagnostics.extractionErrors.push(`PPTX image harvesting failed: ${err.message}`);
  }

  diagnostics.discoveredAssets = assets.size;
  diagnostics.discoveredOccurrences = occurrences.length;

  return {
    format: 'pptx',
    assets: Array.from(assets.values()),
    occurrences,
    diagnostics,
  };
}

/**
 * Harvests all embedded image assets and occurrences from a Word document (DOCX).
 * Preserves exact document reading order, surrounding headings, and paragraphs.
 */
export async function harvestDocxImages(buffer, options = {}) {
  const assets = new Map();
  const occurrences = [];
  const diagnostics = {
    discoveredAssets: 0,
    discoveredOccurrences: 0,
    repeatedOccurrences: 0,
    unavailableBuffers: 0,
    extractionErrors: [],
  };

  try {
    const files = unzipSync(new Uint8Array(buffer));
    const docXmlBytes = files['word/document.xml'];
    if (!docXmlBytes) {
      throw new Error('word/document.xml missing from DOCX archive');
    }

    // Parse relationships to resolve rId -> word/media/...
    const relsMap = new Map();
    const relsBytes = files['word/_rels/document.xml.rels'];
    if (relsBytes) {
      try {
        const relsData = xmlParser.parse(strFromU8(relsBytes));
        const relList = Array.isArray(relsData?.Relationships?.Relationship)
          ? relsData.Relationships.Relationship
          : relsData?.Relationships?.Relationship
            ? [relsData.Relationships.Relationship]
            : [];

        for (const r of relList) {
          const rId = r?.['@_Id'];
          const target = r?.['@_Target'] || '';
          if (rId && target) {
            let clean = target.replace(/^\.\.\//, 'word/').replace(/^\/?media\//, 'word/media/');
            if (!clean.startsWith('word/')) clean = 'word/' + clean;
            relsMap.set(rId, clean);
          }
        }
      } catch (relsErr) {
        diagnostics.extractionErrors.push(`Failed to parse DOCX relationships: ${relsErr.message}`);
      }
    }

    const docXmlStr = strFromU8(docXmlBytes);
    const parsedDoc = xmlParser.parse(docXmlStr);
    const body = parsedDoc?.['w:document']?.['w:body'];

    let currentHeading = null;
    let recentParagraphs = [];
    let totalOrderIndex = 0;

    // Helper to recursively inspect elements for drawings / images
    function processNode(node, parentKey = null) {
      if (!node || typeof node !== 'object') return;

      // Check if node is a paragraph <w:p>
      if (parentKey === 'w:p' || node['w:pPr']) {
        const pPr = node['w:pPr'];
        const pStyle =
          pPr?.['w:pStyle']?.['@_w:val'] ||
          pPr?.['w:pStyle']?.['@_val'] ||
          pPr?.['@_w:val'] ||
          pPr?.['@_val'] ||
          '';

        // Extract paragraph text from <w:t>
        const textRuns = [];
        findText(node, textRuns);
        const pText = textRuns.join('').replace(/\s+/g, ' ').trim();

        if (pStyle && /heading|title/i.test(pStyle) && pText) {
          currentHeading = pText;
        } else if (pText) {
          recentParagraphs.push(pText);
          if (recentParagraphs.length > 3) recentParagraphs.shift();
        }
      }

      // Check for <w:drawing>
      if (node['w:drawing']) {
        extractDrawings(node['w:drawing']);
      }

      // Check for legacy <w:pict>
      if (node['w:pict']) {
        extractPict(node['w:pict']);
      }

      // Recurse into children
      for (const [key, val] of Object.entries(node)) {
        if (key === 'w:drawing' || key === 'w:pict') continue;
        if (Array.isArray(val)) {
          for (const item of val) processNode(item, key);
        } else if (val && typeof val === 'object') {
          processNode(val, key);
        }
      }
    }

    function findText(node, out) {
      if (!node || typeof node !== 'object') return;
      if (node['w:t']) {
        const t = node['w:t'];
        out.push(typeof t === 'string' ? t : t?.['#text'] || '');
      }
      for (const val of Object.values(node)) {
        if (Array.isArray(val)) {
          for (const item of val) findText(item, out);
        } else if (val && typeof val === 'object') {
          findText(val, out);
        }
      }
    }

    function extractDrawings(drawingNode) {
      const drawings = Array.isArray(drawingNode) ? drawingNode : [drawingNode];
      for (const d of drawings) {
        const inlineOrAnchor = d['wp:inline'] || d['wp:anchor'];
        if (!inlineOrAnchor) continue;

        const containers = Array.isArray(inlineOrAnchor) ? inlineOrAnchor : [inlineOrAnchor];
        for (const c of containers) {
          const extent = c['wp:extent'];
          const docPr = c['wp:docPr'];
          const cx = extent?.['@_cx'] ? Number(extent['@_cx']) : null;
          const cy = extent?.['@_cy'] ? Number(extent['@_cy']) : null;
          const widthPt = cx != null ? Math.round(cx / 12700) : null;
          const heightPt = cy != null ? Math.round(cy / 12700) : null;
          const alt = docPr?.['@_descr'] || docPr?.['@_title'] || docPr?.['@_name'] || null;

          // Locate blip
          const blips = [];
          findBlips(c, blips);

          for (const blip of blips) {
            const embedId = blip?.['@_r:embed'] || blip?.['@_embed'];
            if (!embedId) continue;

            const mediaPath = relsMap.get(embedId);
            if (!mediaPath || !files[mediaPath]) {
              diagnostics.unavailableBuffers++;
              diagnostics.extractionErrors.push(`Unresolved DOCX image embedId: ${embedId}`);
              continue;
            }

            const imgBytes = files[mediaPath];
            const imgBuffer = Buffer.from(imgBytes);
            const filename = mediaPath.split('/').pop();
            const hash = computeImageHash(imgBuffer);
            const dimensions = parseImageDimensions(imgBuffer);

            const width = dimensions?.width ?? (widthPt ? Math.round(widthPt * (96 / 72)) : null);
            const height = dimensions?.height ?? (heightPt ? Math.round(heightPt * (96 / 72)) : null);
            const mimeType = dimensions?.mimeType || `image/${filename.split('.').pop()?.toLowerCase() || 'png'}`;

            if (!assets.has(hash)) {
              assets.set(hash, {
                hash,
                mimeType,
                originalFilename: filename,
                archivePath: mediaPath,
                width,
                height,
                sizeBytes: imgBuffer.length,
                isContent: imgBuffer.length >= 2000,
                isDecorative: imgBuffer.length < 2000,
                loadBuffer: async () => imgBuffer,
              });
            } else {
              diagnostics.repeatedOccurrences++;
            }

            totalOrderIndex++;
            const ocrText = options.existingOcr?.[filename] || options.existingOcr?.[mediaPath] || null;

            occurrences.push({
              occurrenceId: `docx_img_${totalOrderIndex}`,
              assetHash: hash,
              format: 'docx',
              slideNumber: null,
              pageNumber: null,
              orderIndex: totalOrderIndex,
              position: { widthPt, heightPt },
              alt,
              heading: currentHeading,
              surroundingText: recentParagraphs.join(' ').slice(0, 500),
              ocrText,
              ocrTokens: ocrText ? tokenizeOcrText(ocrText) : [],
              classificationHint: imgBuffer.length >= 2000 ? 'content' : 'decorative',
              provenance: 'docx-drawing',
            });
          }
        }
      }
    }

    function findBlips(node, out) {
      if (!node || typeof node !== 'object') return;
      if (node['a:blip']) {
        const b = node['a:blip'];
        if (Array.isArray(b)) out.push(...b);
        else out.push(b);
      }
      for (const val of Object.values(node)) {
        if (Array.isArray(val)) {
          for (const item of val) findBlips(item, out);
        } else if (val && typeof val === 'object') {
          findBlips(val, out);
        }
      }
    }

    function extractPict(pictNode) {
      const picts = Array.isArray(pictNode) ? pictNode : [pictNode];
      for (const p of picts) {
        const imagedataList = [];
        findImagedata(p, imagedataList);
        for (const id of imagedataList) {
          const rId = id?.['@_r:id'] || id?.['@_id'];
          if (!rId) continue;
          const mediaPath = relsMap.get(rId);
          if (!mediaPath || !files[mediaPath]) continue;

          const imgBuffer = Buffer.from(files[mediaPath]);
          const filename = mediaPath.split('/').pop();
          const hash = computeImageHash(imgBuffer);
          const dimensions = parseImageDimensions(imgBuffer);

          if (!assets.has(hash)) {
            assets.set(hash, {
              hash,
              mimeType: dimensions?.mimeType || `image/${filename.split('.').pop() || 'png'}`,
              originalFilename: filename,
              archivePath: mediaPath,
              width: dimensions?.width || null,
              height: dimensions?.height || null,
              sizeBytes: imgBuffer.length,
              isContent: imgBuffer.length >= 2000,
              isDecorative: imgBuffer.length < 2000,
              loadBuffer: async () => imgBuffer,
            });
          } else {
            diagnostics.repeatedOccurrences++;
          }

          totalOrderIndex++;
          const ocrText = options.existingOcr?.[filename] || options.existingOcr?.[mediaPath] || null;

          occurrences.push({
            occurrenceId: `docx_img_${totalOrderIndex}`,
            assetHash: hash,
            format: 'docx',
            slideNumber: null,
            pageNumber: null,
            orderIndex: totalOrderIndex,
            position: null,
            alt: null,
            heading: currentHeading,
            surroundingText: recentParagraphs.join(' ').slice(0, 500),
            ocrText,
            ocrTokens: ocrText ? tokenizeOcrText(ocrText) : [],
            classificationHint: imgBuffer.length >= 2000 ? 'content' : 'decorative',
            provenance: 'docx-vml-pict',
          });
        }
      }
    }

    function findImagedata(node, out) {
      if (!node || typeof node !== 'object') return;
      if (node['v:imagedata']) {
        const d = node['v:imagedata'];
        if (Array.isArray(d)) out.push(...d);
        else out.push(d);
      }
      for (const val of Object.values(node)) {
        if (Array.isArray(val)) {
          for (const item of val) findImagedata(item, out);
        } else if (val && typeof val === 'object') {
          findImagedata(val, out);
        }
      }
    }

    if (body) {
      processNode(body);
    }
  } catch (err) {
    diagnostics.extractionErrors.push(`DOCX image harvesting failed: ${err.message}`);
  }

  diagnostics.discoveredAssets = assets.size;
  diagnostics.discoveredOccurrences = occurrences.length;

  return {
    format: 'docx',
    assets: Array.from(assets.values()),
    occurrences,
    diagnostics,
  };
}

/**
 * Harvests all visual candidate pages and images from a PDF document.
 * Adheres to bounded memory: does not eagerly render all pages into full-scale bitmaps.
 * Provides lazy buffer loaders so pages are rendered on demand.
 */
export async function harvestPdfImages(buffer, options = {}) {
  const assets = new Map();
  const occurrences = [];
  const diagnostics = {
    discoveredAssets: 0,
    discoveredOccurrences: 0,
    repeatedOccurrences: 0,
    unavailableBuffers: 0,
    extractionErrors: [],
  };

  let doc = null;
  try {
    doc = await getDocument({
      data: new Uint8Array(buffer),
      isEvalSupported: false,
      useSystemFonts: false,
      verbosity: 0,
    }).promise;

    const pageCount = doc.numPages;

    for (let p = 1; p <= pageCount; p++) {
      let page = null;
      try {
        page = await doc.getPage(p);

        // 1. Inspect native text content
        const textContent = await page.getTextContent();
        let pageText = '';
        for (const item of textContent.items) {
          if (typeof item.str === 'string') pageText += item.str + (item.hasEOL ? '\n' : ' ');
        }
        const cleanedText = pageText.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
        const printableLength = cleanedText.replace(/\s/g, '').length;

        // 2. Inspect operator list for image operators
        let hasImageOps = false;
        try {
          const ops = await page.getOperatorList();
          hasImageOps = countPageImages(ops) > 0;
        } catch {
          hasImageOps = printableLength < 20;
        }

        // 3. Determine if page is an eligible visual candidate
        const isScanned = printableLength < 20 && hasImageOps;
        const isHybrid = printableLength >= 20 && printableLength < 500 && hasImageOps;
        const isCandidate = isScanned || isHybrid || (options.includeAllWithImages && hasImageOps) || options.allPages;

        if (!isCandidate) {
          page.cleanup();
          continue;
        }

        const viewport = page.getViewport({ scale: 1.0, rotation: page.rotate || 0 });
        const width = Math.round(viewport.width);
        const height = Math.round(viewport.height);

        // Check if pre-rendered buffer was passed in options
        const preRendered = options.renderedBuffers?.[p];
        let hash = null;
        if (preRendered && Buffer.isBuffer(preRendered)) {
          hash = computeImageHash(preRendered);
        } else {
          // Stable synthetic hash incorporating buffer content and page number
          hash = createHash('sha256').update(buffer).update(`:pdf_page_${p}`).digest('hex');
        }

        const ocrText = options.existingOcr?.[p] || options.existingOcr?.[`page_${p}`] || null;

        if (!assets.has(hash)) {
          assets.set(hash, {
            hash,
            mimeType: 'image/png',
            originalFilename: `pdf_page_${p}.png`,
            archivePath: `page_${p}`,
            width,
            height,
            sizeBytes: preRendered ? preRendered.length : null,
            isContent: true,
            isDecorative: false,
            loadBuffer: async () => {
              if (options.renderedBuffers?.[p]) {
                return options.renderedBuffers[p];
              }
              let tempDoc = null;
              try {
                tempDoc = await getDocument({
                  data: new Uint8Array(buffer),
                  isEvalSupported: false,
                  useSystemFonts: false,
                  verbosity: 0,
                }).promise;
                const targetPage = await tempDoc.getPage(p);
                const { imageBuffer } = await renderPdfPage(targetPage);
                targetPage.cleanup();
                return imageBuffer;
              } finally {
                if (tempDoc) {
                  await tempDoc.destroy().catch(() => {});
                }
              }
            },
          });
        } else {
          diagnostics.repeatedOccurrences++;
        }

        occurrences.push({
          occurrenceId: `pdf_page_${p}`,
          assetHash: hash,
          format: 'pdf',
          slideNumber: null,
          pageNumber: p,
          orderIndex: p,
          position: { width, height, rotation: page.rotate || 0 },
          alt: `PDF Page ${p}`,
          heading: null,
          surroundingText: cleanedText.slice(0, 500),
          ocrText,
          ocrTokens: ocrText ? tokenizeOcrText(ocrText) : [],
          classificationHint: isScanned ? 'scanned-page' : isHybrid ? 'hybrid-page' : 'pdf-page',
          provenance: 'pdf-rendered-page',
        });
      } catch (pageErr) {
        diagnostics.extractionErrors.push(`Failed to harvest PDF page ${p}: ${pageErr.message}`);
      } finally {
        if (page) page.cleanup();
      }
    }
  } catch (err) {
    diagnostics.extractionErrors.push(`PDF image harvesting failed: ${err.message}`);
  } finally {
    if (doc) {
      await doc.destroy().catch(() => {});
    }
  }

  diagnostics.discoveredAssets = assets.size;
  diagnostics.discoveredOccurrences = occurrences.length;

  return {
    format: 'pdf',
    assets: Array.from(assets.values()),
    occurrences,
    diagnostics,
  };
}

/**
 * Universal Document Image Harvester.
 * Dispatches to the appropriate format harvester based on file format.
 */
export async function harvestDocumentImages(buffer, format, options = {}) {
  if (!buffer || !(buffer instanceof Uint8Array || Buffer.isBuffer(buffer)) || buffer.length === 0) {
    return {
      format: format || 'unknown',
      assets: [],
      occurrences: [],
      diagnostics: {
        discoveredAssets: 0,
        discoveredOccurrences: 0,
        repeatedOccurrences: 0,
        unavailableBuffers: 0,
        extractionErrors: ['Missing or empty document buffer'],
      },
    };
  }

  const normFormat = String(format || '').toLowerCase().replace(/^\./, '');
  if (normFormat === 'pptx') {
    return harvestPptxImages(buffer, options);
  }
  if (normFormat === 'docx') {
    return harvestDocxImages(buffer, options);
  }
  if (normFormat === 'pdf') {
    return harvestPdfImages(buffer, options);
  }

  return {
    format: normFormat,
    assets: [],
    occurrences: [],
    diagnostics: {
      discoveredAssets: 0,
      discoveredOccurrences: 0,
      repeatedOccurrences: 0,
      unavailableBuffers: 0,
      extractionErrors: [`Unsupported document format for image harvesting: "${format}"`],
    },
  };
}
//
