import { describe, it, expect, afterAll } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { zipSync, strToU8 } from 'fflate';
import { convertToMarkdown, CONVERTER_VERSION } from '../src/services/markdown.js';
import { extractDocument } from '../src/services/extract/index.js';
import { terminateOcrPool } from '../src/services/ocr/index.js';

afterAll(async () => {
  await terminateOcrPool();
});

function createSyntheticImage(text, width = 360, height = 80) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#000000';
  // Default fonts differ between systems: shrink until the text fits
  for (let size = 24; size > 8; size--) {
    ctx.font = `bold ${size}px sans-serif`;
    if (ctx.measureText(text).width <= width - 40) break;
  }
  ctx.fillText(text, 20, 50);
  return canvas.toBuffer('image/png');
}

function buildSyntheticPptx({ slides = [] } = {}) {
  // slides: array of { title, bodyText, imageText, isLogo }
  const presSlideIds = slides.map((_, i) => `<p:sldId id="${i + 1}" r:id="rId${i + 1}"/>`).join('');
  const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>${presSlideIds}</p:sldIdLst>
</p:presentation>`;

  const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${slides.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join('')}
</Relationships>`;

  const files = {
    'ppt/presentation.xml': strToU8(presXml),
    'ppt/_rels/presentation.xml.rels': strToU8(presRels),
  };

  for (let i = 0; i < slides.length; i++) {
    const s = slides[i];
    const slideNum = i + 1;

    let shapesXml = '';
    const rels = [];

    // Title shape
    if (s.title) {
      shapesXml += `
<p:sp>
  <p:nvSpPr><p:cNvPr name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
  <p:txBody><a:bodyPr/><a:p><a:r><a:t>${s.title}</a:t></a:r></a:p></p:txBody>
</p:sp>`;
    }

    // Body text shape
    if (s.bodyText) {
      shapesXml += `
<p:sp>
  <p:nvSpPr><p:cNvPr name="Content"/><p:nvPr/></p:nvSpPr>
  <p:txBody><a:bodyPr/><a:p><a:r><a:t>${s.bodyText}</a:t></a:r></a:p></p:txBody>
</p:sp>`;
    }

    // Image shape
    if (s.imageText || s.rawImage) {
      const imgFilename = s.imageFilename || `diagram_${slideNum}.png`;
      const imgBuffer = s.rawImage || createSyntheticImage(s.imageText);
      const rId = `rImg${slideNum}`;
      files[`ppt/media/${imgFilename}`] = imgBuffer;

      // 5000000 x 3000000 EMU is large content image size
      const cx = s.isLogo ? 800000 : 5000000;
      const cy = s.isLogo ? 800000 : 3000000;

      shapesXml += `
<p:pic>
  <p:nvPicPr><p:cNvPr name="Image ${slideNum}"/><p:cNvPicPr/></p:nvPicPr>
  <p:blipFill><a:blip r:embed="${rId}"/></p:blipFill>
  <p:spPr><a:xfrm><a:off x="500000" y="500000"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr>
</p:pic>`;

      rels.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${imgFilename}"/>`);
    }

    const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld><p:spTree><p:grpSpPr/>${shapesXml}</p:spTree></p:cSld>
</p:sld>`;

    const slideRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${rels.join('\n')}
</Relationships>`;

    files[`ppt/slides/slide${slideNum}.xml`] = strToU8(slideXml);
    files[`ppt/slides/_rels/slide${slideNum}.xml.rels`] = strToU8(slideRelsXml);
  }

  return Buffer.from(zipSync(files));
}

describe('Phase 2B — PPTX Local OCR & Diagram Recovery Regression Suite', () => {
  it('1. Extracts screenshot diagrams embedded on slides into Markdown with OCR text', async () => {
    const pptxBuf = buildSyntheticPptx({
      slides: [
        {
          title: 'Architecture',
          imageText: 'CONVOLUTIONAL NEURAL NETWORKS',
        },
      ],
    });

    const { markdown, diagnostics } = await convertToMarkdown(pptxBuf, 'pptx');

    expect(markdown).toContain('## Slide 1: Architecture');
    expect(markdown).toContain('<!-- image: diagram_1.png');
    expect(markdown).toContain('**Text recovered from image:**');
    expect(markdown).toContain('CONVOLUTIONAL');
    expect(diagnostics.imagesOcred).toBe(1);
    expect(diagnostics.ocrChars).toBeGreaterThan(10);
  });

  it('2. Associates recovered image text with the specific slide where the image appears', async () => {
    const pptxBuf = buildSyntheticPptx({
      slides: [
        {
          title: 'First Step',
          bodyText: 'First slide text content.',
        },
        {
          title: 'Diagram Step',
          imageText: 'GRADIENT DESCENT OPTIMIZATION',
        },
      ],
    });

    const { markdown } = await convertToMarkdown(pptxBuf, 'pptx');

    const slide1Part = markdown.slice(markdown.indexOf('## Slide 1'), markdown.indexOf('## Slide 2'));
    const slide2Part = markdown.slice(markdown.indexOf('## Slide 2'));

    expect(slide1Part).not.toContain('**Text recovered from image:**');
    expect(slide2Part).toContain('<!-- image: diagram_2.png');
    expect(slide2Part).toContain('**Text recovered from image:**');
    expect(slide2Part).toContain('GRADIENT DESCENT');
  });

  it('3. Rejects small decorative logos and avoids unnecessary OCR computation', async () => {
    // 800000 EMU is tiny (~62pt), classified as decorative logo
    const pptxBuf = buildSyntheticPptx({
      slides: [
        {
          title: 'Slide With Logo Only',
          imageText: 'LOGO',
          isLogo: true,
        },
      ],
    });

    const { markdown, diagnostics } = await convertToMarkdown(pptxBuf, 'pptx');

    expect(markdown).toContain('Slide With Logo Only');
    expect(markdown).not.toContain('**Text recovered from image:**');
    expect(diagnostics.imagesOcred).toBe(0);
  });

  it('4. Suppresses redundant OCR text when slide native body text already includes it', async () => {
    const pptxBuf = buildSyntheticPptx({
      slides: [
        {
          title: 'Slide 1: Overlapping Topic',
          bodyText: 'Linear Regression Analysis and Mean Squared Error Evaluation',
          imageText: 'Linear Regression Analysis',
        },
      ],
    });

    const { markdown } = await convertToMarkdown(pptxBuf, 'pptx');

    expect(markdown).toContain('Linear Regression Analysis and Mean Squared Error Evaluation');
    // Because >80% of OCR words exist in the native text, duplicate recovery is suppressed
    expect(markdown).not.toContain('**Text recovered from image:**');
  });

  it('5. Enforces placeholder gibberish suppression: never resurrects placeholder noise via OCR', async () => {
    const pptxBuf = buildSyntheticPptx({
      slides: [
        {
          title: 'Slide 1: Real Title',
          // Pure consonant sequence: gibberish
          imageText: 'BCDFGHJKLMNPQRSTVWXYZ',
        },
      ],
    });

    const { markdown } = await convertToMarkdown(pptxBuf, 'pptx');

    expect(markdown).toContain('Slide 1: Real Title');
    expect(markdown).not.toContain('BCDFGHJKLMNPQRSTVWXYZ');
  });

  it('6. Image-only presentation with clean text recovers content and clears needsOcr flag', async () => {
    const pptxBuf = buildSyntheticPptx({
      slides: [
        {
          // No title and no native body text
          imageText: 'DISTRIBUTED SYSTEM CONSENSUS ALGORITHM',
        },
      ],
    });

    const docRes = await extractDocument(pptxBuf, 'pptx');
    expect(docRes.needsOcr).toBe(false);
    expect(docRes.text).toContain('CONSENSUS');
  });

  it('7. Handles corrupted or invalid image bytes without crashing PPTX extraction', async () => {
    const pptxBuf = buildSyntheticPptx({
      slides: [
        {
          title: 'Slide With Corrupted Image',
          rawImage: Buffer.alloc(20000), // All zeros (invalid image format)
        },
      ],
    });

    const { markdown } = await convertToMarkdown(pptxBuf, 'pptx');
    expect(markdown).toContain('Slide With Corrupted Image');
    expect(markdown).not.toContain('**Text recovered from image:**');
  });
});
//
