import { describe, it, expect, afterAll } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { createCanvas } from '@napi-rs/canvas';
import { convertToMarkdown, CONVERTER_VERSION } from '../src/services/markdown.js';
import { extractDocx } from '../src/services/extract/docx.js';
import { terminateOcrPool } from '../src/services/ocr/index.js';

afterAll(async () => {
  await terminateOcrPool();
});

function createSyntheticDiagramImage(text, width = 360, height = 80) {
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

// 1x1 transparent PNG (68 bytes) to simulate a tiny icon/bullet
const TINY_ICON_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

function buildDocxBuffer({ documentXml, relsXml = null, mediaFiles = {} }) {
  const defaultStyles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="Heading 2"/></w:style>
</w:styles>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const defaultRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const files = {
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(defaultRels),
    'word/document.xml': strToU8(documentXml),
    'word/styles.xml': strToU8(defaultStyles),
  };

  if (relsXml) {
    files['word/_rels/document.xml.rels'] = strToU8(relsXml);
  }

  for (const [path, data] of Object.entries(mediaFiles)) {
    files[path] = data instanceof Uint8Array ? data : strToU8(data);
  }

  return Buffer.from(zipSync(files));
}

describe('Phase 2B — DOCX Local OCR & Embedded Image Recovery Regression Suite', () => {
  it('1. Extracts embedded diagrams in Word documents and recovers text via local OCR', async () => {
    const diagramPng = createSyntheticDiagramImage('CLIENT SERVER ARCHITECTURE PIPELINE');

    const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/diagram.png"/>
</Relationships>`;

    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>System Overview</w:t></w:r></w:p>
    <w:p><w:r><w:t>The following diagram shows the distributed architecture:</w:t></w:r></w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <a:graphic>
              <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                <pic:pic>
                  <pic:blipFill><a:blip r:embed="rImg1"/></pic:blipFill>
                </pic:pic>
              </a:graphicData>
            </a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
  </w:body>
</w:document>`;

    const buffer = buildDocxBuffer({
      documentXml: docXml,
      relsXml: docRels,
      mediaFiles: { 'word/media/diagram.png': diagramPng },
    });

    const { markdown, diagnostics } = await convertToMarkdown(buffer, 'docx');

    expect(markdown).toContain('# System Overview');
    expect(markdown).toContain('<!-- image: docx_media_image_1.png');
    expect(markdown).toContain('**Text recovered from image:**');
    expect(markdown).toContain('CLIENT SERVER ARCHITECTURE');
    expect(diagnostics.imagesOcred).toBe(1);
    expect(diagnostics.ocrChars).toBeGreaterThan(10);
  });

  it('2. Preserves exact sequential placement: OCR text is injected right where image appears', async () => {
    const diagramPng = createSyntheticDiagramImage('STEP 2: MODEL TRAINING WORKFLOW');

    const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/workflow.png"/>
</Relationships>`;

    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    <w:p><w:r><w:t>Paragraph Before Image: Data Ingestion completed.</w:t></w:r></w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <a:graphic>
              <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                <pic:pic>
                  <pic:blipFill><a:blip r:embed="rImg1"/></pic:blipFill>
                </pic:pic>
              </a:graphicData>
            </a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
    <w:p><w:r><w:t>Paragraph After Image: Evaluation phase begins.</w:t></w:r></w:p>
  </w:body>
</w:document>`;

    const buffer = buildDocxBuffer({
      documentXml: docXml,
      relsXml: docRels,
      mediaFiles: { 'word/media/workflow.png': diagramPng },
    });

    const { markdown } = await convertToMarkdown(buffer, 'docx');

    const beforeIdx = markdown.indexOf('Paragraph Before Image');
    const imageIdx = markdown.indexOf('<!-- image: docx_media_image_1.png');
    const ocrIdx = markdown.indexOf('MODEL TRAINING');
    const afterIdx = markdown.indexOf('Paragraph After Image');

    expect(beforeIdx).toBeLessThan(imageIdx);
    expect(imageIdx).toBeLessThan(ocrIdx);
    expect(ocrIdx).toBeLessThan(afterIdx);
  });

  it('3. Rejects tiny decorative icons (<2KB) and avoids unnecessary OCR computation', async () => {
    const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIcon" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/icon.png"/>
</Relationships>`;

    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    <w:p><w:r><w:t>Icon bullet:</w:t></w:r></w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <a:graphic>
              <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                <pic:pic>
                  <pic:blipFill><a:blip r:embed="rIcon"/></pic:blipFill>
                </pic:pic>
              </a:graphicData>
            </a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
  </w:body>
</w:document>`;

    const buffer = buildDocxBuffer({
      documentXml: docXml,
      relsXml: docRels,
      mediaFiles: { 'word/media/icon.png': TINY_ICON_PNG },
    });

    const { markdown, diagnostics } = await convertToMarkdown(buffer, 'docx');

    expect(markdown).toContain('Icon bullet:');
    expect(markdown).not.toContain('**Text recovered from image:**');
    expect(diagnostics.imagesOcred).toBe(0);
  });

  it('4. Handles corrupted image streams non-blockingly without failing DOCX conversion', async () => {
    const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rBad" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/corrupted.png"/>
</Relationships>`;

    const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    <w:p><w:r><w:t>Surviving Content with Corrupt Image</w:t></w:r></w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <a:graphic>
              <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                <pic:pic>
                  <pic:blipFill><a:blip r:embed="rBad"/></pic:blipFill>
                </pic:pic>
              </a:graphicData>
            </a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
  </w:body>
</w:document>`;

    const buffer = buildDocxBuffer({
      documentXml: docXml,
      relsXml: docRels,
      mediaFiles: { 'word/media/corrupted.png': Buffer.alloc(15000) }, // 15KB corrupted zeroes
    });

    const { markdown } = await convertToMarkdown(buffer, 'docx');

    expect(markdown).toContain('Surviving Content with Corrupt Image');
    expect(markdown).not.toContain('**Text recovered from image:**');
  });

  it('5. Confirms active CONVERTER_VERSION is md-v4 to invalidate legacy caches', () => {
    expect(CONVERTER_VERSION).toBe('md-v4');
  });
});

//
