import { describe, it, expect } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { zipSync, strToU8 } from 'fflate';
import {
  harvestDocumentImages,
  harvestPptxImages,
  harvestDocxImages,
  harvestPdfImages,
  computeImageHash,
  parseImageDimensions,
  tokenizeOcrText,
} from '../src/services/extract/index.js';

// --- Test Helpers ---

function createSyntheticImage(text, width = 320, height = 120, mime = 'image/png') {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f0f4f8';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#1e293b';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText(text, 20, 60);

  if (mime === 'image/jpeg') {
    return canvas.toBuffer('image/jpeg');
  }
  return canvas.toBuffer('image/png');
}

function buildSyntheticPptx({ slides = [] } = {}) {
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

    if (s.title) {
      shapesXml += `
<p:sp>
  <p:nvSpPr><p:cNvPr name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
  <p:txBody><a:bodyPr/><a:p><a:r><a:t>${s.title}</a:t></a:r></a:p></p:txBody>
</p:sp>`;
    }

    if (s.bodyText) {
      shapesXml += `
<p:sp>
  <p:nvSpPr><p:cNvPr name="Content"/><p:nvPr/></p:nvSpPr>
  <p:txBody><a:bodyPr/><a:p><a:r><a:t>${s.bodyText}</a:t></a:r></a:p></p:txBody>
</p:sp>`;
    }

    const images = s.images || (s.imageBuffer ? [{ buffer: s.imageBuffer, name: s.imageName, alt: s.imageAlt }] : []);
    for (let imgIdx = 0; imgIdx < images.length; imgIdx++) {
      const img = images[imgIdx];
      const imgFilename = img.filename || `image_s${slideNum}_${imgIdx + 1}.png`;
      const rId = `rImg_s${slideNum}_${imgIdx + 1}`;

      if (img.buffer) {
        files[`ppt/media/${imgFilename}`] = img.buffer;
      }

      const cx = img.cx || 5000000;
      const cy = img.cy || 3000000;
      const altAttr = img.alt ? `descr="${img.alt}"` : '';

      shapesXml += `
<p:pic>
  <p:nvPicPr><p:cNvPr name="${img.name || `Image ${imgIdx + 1}`}" ${altAttr}/><p:cNvPicPr/></p:nvPicPr>
  <p:blipFill><a:blip r:embed="${rId}"/></p:blipFill>
  <p:spPr><a:xfrm><a:off x="500000" y="500000"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr>
</p:pic>`;

      if (!img.skipRel) {
        rels.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${imgFilename}"/>`);
      }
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

function buildSyntheticDocx({ documentXml, relsXml = null, mediaFiles = {} }) {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const defaultRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const files = {
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(defaultRels),
    'word/document.xml': strToU8(documentXml),
  };

  if (relsXml) {
    files['word/_rels/document.xml.rels'] = strToU8(relsXml);
  }

  for (const [p, data] of Object.entries(mediaFiles)) {
    files[p] = data instanceof Uint8Array ? data : strToU8(data);
  }

  return Buffer.from(zipSync(files));
}

function buildSyntheticPdf({ pages = [] } = {}) {
  const objs = [];
  const pageObjIds = [];
  let nextId = 3;

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const pageId = nextId++;
    pageObjIds.push(pageId);

    let contentStream = '';
    let xObjectId = null;

    if (p.nativeText) {
      contentStream += `BT /F1 14 Tf 50 250 Td (${p.nativeText}) Tj ET\n`;
    }

    if (p.imageBuffer) {
      xObjectId = nextId++;
      const w = p.imageWidth || 300;
      const h = p.imageHeight || 100;
      contentStream += `q ${w} 0 0 ${h} 50 150 cm /Im1 Do Q\n`;

      const rgb = Buffer.alloc(w * h * 3, 200); // plain grey rgb buffer
      const imgHeader = `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rgb.length} >>\nstream\n`;
      const imgFooter = '\nendstream';
      objs.push({
        id: xObjectId,
        data: Buffer.concat([Buffer.from(imgHeader), rgb, Buffer.from(imgFooter)]),
      });
    }

    const contentStreamId = nextId++;
    objs.push({
      id: contentStreamId,
      data: `<< /Length ${Buffer.byteLength(contentStream)} >>\nstream\n${contentStream}\nendstream`,
    });

    const resources = xObjectId
      ? `<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> /XObject << /Im1 ${xObjectId} 0 R >> >>`
      : `<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>`;

    objs.push({
      id: pageId,
      data: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${resources} /Contents ${contentStreamId} 0 R >>`,
    });
  }

  const rootObjs = [
    { id: 1, data: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, data: `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>` },
  ];

  const allObjs = [...rootObjs, ...objs].sort((a, b) => a.id - b.id);
  let body = Buffer.from('%PDF-1.4\n');
  const offsets = [];

  for (const o of allObjs) {
    offsets.push({ id: o.id, offset: body.length });
    const header = Buffer.from(`${o.id} 0 obj\n`);
    const content = Buffer.isBuffer(o.data) ? o.data : Buffer.from(o.data);
    const footer = Buffer.from('\nendobj\n');
    body = Buffer.concat([body, header, content, footer]);
  }

  const startXref = body.length;
  let xref = `xref\n0 ${allObjs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= allObjs.length; i++) {
    const entry = offsets.find((o) => o.id === i);
    xref += `${String(entry.offset).padStart(10, '0')} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${allObjs.length + 1} /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF`;
  return Buffer.concat([body, Buffer.from(xref), Buffer.from(trailer)]);
}

// --- Test Suites ---

describe('Phase 3 Milestone 3.1 — Document Image Inventory Harvester', () => {
  describe('1. Utilities & Pre-flight Functions', () => {
    it('computes deterministic SHA-256 hashes for image buffers', () => {
      const buf1 = Buffer.from('image payload 1');
      const buf2 = Buffer.from('image payload 1');
      const buf3 = Buffer.from('image payload 2');

      const hash1 = computeImageHash(buf1);
      const hash2 = computeImageHash(buf2);
      const hash3 = computeImageHash(buf3);

      expect(hash1).toBe(hash2);
      expect(hash1).not.toBe(hash3);
      expect(hash1).toHaveLength(64);
      expect(computeImageHash(null)).toBeNull();
      expect(computeImageHash(undefined)).toBeNull();
    });

    it('extracts image dimensions and MIME type via fast header inspection without canvas decoding', () => {
      const pngBuf = createSyntheticImage('Test PNG', 400, 250, 'image/png');
      const pngDim = parseImageDimensions(pngBuf);
      expect(pngDim).toEqual({
        width: 400,
        height: 250,
        mimeType: 'image/png',
      });

      const jpegBuf = createSyntheticImage('Test JPEG', 350, 180, 'image/jpeg');
      const jpegDim = parseImageDimensions(jpegBuf);
      expect(jpegDim).toEqual({
        width: 350,
        height: 180,
        mimeType: 'image/jpeg',
      });

      expect(parseImageDimensions(Buffer.from('not an image'))).toBeNull();
      expect(parseImageDimensions(Buffer.alloc(10))).toBeNull();
      expect(parseImageDimensions(null)).toBeNull();
    });

    it('extracts dimensions for GIF images via header bytes', () => {
      // Minimal valid GIF header (GIF89a, width=100, height=50)
      const gifHeader = Buffer.alloc(24);
      gifHeader.write('GIF89a', 0);
      gifHeader.writeUInt16LE(100, 6);
      gifHeader.writeUInt16LE(50, 8);
      const gifDim = parseImageDimensions(gifHeader);
      expect(gifDim).toEqual({
        width: 100,
        height: 50,
        mimeType: 'image/gif',
      });
    });

    it('tokenizes OCR text removing noise and short/numeric tokens', () => {
      const text = 'Input Layer: (128 units), Output -> Softmax [loss=0.042]! Step 12 34 56';
      const tokens = tokenizeOcrText(text);

      expect(tokens).toContain('Input');
      expect(tokens).toContain('Layer');
      expect(tokens).toContain('units');
      expect(tokens).toContain('Output');
      expect(tokens).toContain('Softmax');
      expect(tokens).toContain('loss');
      expect(tokens).not.toContain('12');
      expect(tokens).not.toContain('34');
      expect(tokens).not.toContain('56');
    });
  });

  describe('2. PPTX Image Harvesting', () => {
    it('extracts a single image on a slide with full position, title, and context', async () => {
      const imgBuf = createSyntheticImage('Binary Search Tree Diagram', 400, 200);
      const pptx = buildSyntheticPptx({
        slides: [
          {
            title: 'Binary Search Trees',
            bodyText: 'A binary search tree maintains sorted order with O(log n) search time.',
            images: [
              {
                buffer: imgBuf,
                name: 'BST Figure',
                alt: 'Binary Search Tree with root 15',
                filename: 'bst.png',
              },
            ],
          },
        ],
      });

      const inventory = await harvestPptxImages(pptx);

      expect(inventory.format).toBe('pptx');
      expect(inventory.assets).toHaveLength(1);
      expect(inventory.occurrences).toHaveLength(1);

      const asset = inventory.assets[0];
      expect(asset.hash).toBe(computeImageHash(imgBuf));
      expect(asset.mimeType).toBe('image/png');
      expect(asset.width).toBe(400);
      expect(asset.height).toBe(200);
      expect(asset.sizeBytes).toBe(imgBuf.length);

      const occ = inventory.occurrences[0];
      expect(occ.assetHash).toBe(asset.hash);
      expect(occ.slideNumber).toBe(1);
      expect(occ.pageNumber).toBe(1);
      expect(occ.orderIndex).toBe(1);
      expect(occ.heading).toBe('Binary Search Trees');
      expect(occ.surroundingText).toContain('A binary search tree maintains');
      expect(occ.alt).toBe('Binary Search Tree with root 15');
      expect(occ.position.widthPt).toBeGreaterThan(0);
      expect(occ.position.heightPt).toBeGreaterThan(0);
    });

    it('correctly maps repeated image assets across multiple slides without dropping occurrences', async () => {
      const logoBuf = createSyntheticImage('Shared University Logo', 200, 100);
      const pptx = buildSyntheticPptx({
        slides: [
          {
            title: 'Introduction Slide',
            bodyText: 'Welcome to Advanced Algorithms.',
            images: [
              {
                buffer: logoBuf,
                filename: 'shared_logo.png',
                name: 'University Logo',
              },
            ],
          },
          {
            title: 'Course Overview Slide',
            bodyText: 'Grading breakdown and syllabus.',
            images: [
              {
                buffer: logoBuf,
                filename: 'shared_logo.png',
                name: 'University Logo',
              },
            ],
          },
        ],
      });

      const inventory = await harvestPptxImages(pptx);

      // Exactly 1 deduplicated asset
      expect(inventory.assets).toHaveLength(1);
      expect(inventory.assets[0].hash).toBe(computeImageHash(logoBuf));

      // Exactly 2 occurrences preserved across both slides
      expect(inventory.occurrences).toHaveLength(2);
      expect(inventory.occurrences[0].slideNumber).toBe(1);
      expect(inventory.occurrences[0].heading).toBe('Introduction Slide');
      expect(inventory.occurrences[1].slideNumber).toBe(2);
      expect(inventory.occurrences[1].heading).toBe('Course Overview Slide');

      expect(inventory.diagnostics.discoveredAssets).toBe(1);
      expect(inventory.diagnostics.discoveredOccurrences).toBe(2);
      expect(inventory.diagnostics.repeatedOccurrences).toBe(1);
    });

    it('handles multiple distinct images on the same slide preserving orderIndex', async () => {
      const img1 = createSyntheticImage('Diagram Left', 300, 150);
      const img2 = createSyntheticImage('Diagram Right', 300, 150);
      const pptx = buildSyntheticPptx({
        slides: [
          {
            title: 'Comparison View',
            bodyText: 'Comparing DFS vs BFS traversal.',
            images: [
              { buffer: img1, filename: 'dfs.png', name: 'DFS Diagram' },
              { buffer: img2, filename: 'bfs.png', name: 'BFS Diagram' },
            ],
          },
        ],
      });

      const inventory = await harvestPptxImages(pptx);
      expect(inventory.assets).toHaveLength(2);
      expect(inventory.occurrences).toHaveLength(2);
      expect(inventory.occurrences[0].orderIndex).toBe(1);
      expect(inventory.occurrences[1].orderIndex).toBe(2);
      expect(inventory.occurrences[0].occurrenceId).not.toBe(inventory.occurrences[1].occurrenceId);
    });

    it('records diagnostics for missing media buffers without crashing', async () => {
      const pptx = buildSyntheticPptx({
        slides: [
          {
            title: 'Broken Slide',
            bodyText: 'Image buffer was stripped',
            images: [
              {
                buffer: null, // missing buffer
                filename: 'missing.png',
                skipRel: false,
              },
            ],
          },
        ],
      });

      const inventory = await harvestPptxImages(pptx);
      expect(inventory.assets).toHaveLength(0);
      expect(inventory.occurrences).toHaveLength(0);
      expect(inventory.diagnostics.unavailableBuffers).toBeGreaterThan(0);
      expect(inventory.diagnostics.extractionErrors.length).toBeGreaterThan(0);
    });

    it('attaches pre-existing OCR text and computes OCR tokens for anchoring', async () => {
      const imgBuf = createSyntheticImage('Database Schema', 300, 150);
      const pptx = buildSyntheticPptx({
        slides: [
          {
            title: 'Schema Design',
            bodyText: 'Entity relationship details.',
            images: [{ buffer: imgBuf, filename: 'schema.png' }],
          },
        ],
      });

      const inventory = await harvestPptxImages(pptx, {
        existingOcr: {
          'schema.png': 'User(id, email) -> Orders(id, userId, totalAmount)',
        },
      });

      expect(inventory.occurrences).toHaveLength(1);
      const occ = inventory.occurrences[0];
      expect(occ.ocrText).toBe('User(id, email) -> Orders(id, userId, totalAmount)');
      expect(occ.ocrTokens).toContain('User');
      expect(occ.ocrTokens).toContain('Orders');
      expect(occ.ocrTokens).toContain('totalAmount');
    });

    it('loads asset buffer via loadBuffer and preserves multi-slide continuous orderIndex', async () => {
      const img1 = createSyntheticImage('Slide 2 Image A', 200, 100);
      const img2 = createSyntheticImage('Slide 2 Image B', 200, 100);
      const img3 = createSyntheticImage('Slide 3 Image C', 200, 100);

      const pptx = buildSyntheticPptx({
        slides: [
          { title: 'Slide 1: No Images', bodyText: 'Just text.' },
          {
            title: 'Slide 2: Dual Diagrams',
            images: [
              { buffer: img1, filename: 's2_a.png' },
              { buffer: img2, filename: 's2_b.png' },
            ],
          },
          {
            title: 'Slide 3: Single Diagram',
            images: [{ buffer: img3, filename: 's3_c.png' }],
          },
        ],
      });

      const inventory = await harvestPptxImages(pptx);
      expect(inventory.assets).toHaveLength(3);
      expect(inventory.occurrences).toHaveLength(3);

      expect(inventory.occurrences[0].slideNumber).toBe(2);
      expect(inventory.occurrences[0].orderIndex).toBe(1);
      expect(inventory.occurrences[1].slideNumber).toBe(2);
      expect(inventory.occurrences[1].orderIndex).toBe(2);
      expect(inventory.occurrences[2].slideNumber).toBe(3);
      expect(inventory.occurrences[2].orderIndex).toBe(3);

      // Verify loadBuffer returns buffer
      const loadedBuf = await inventory.assets[0].loadBuffer();
      expect(Buffer.isBuffer(loadedBuf)).toBe(true);
      expect(loadedBuf.equals(img1)).toBe(true);
    });
  });

  describe('3. DOCX Image Harvesting', () => {
    it('extracts drawingml image with EMU dimensions, alt text, and nearest preceding heading', async () => {
      const imgBuf = createSyntheticImage('Microservices Topology', 450, 200);
      const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>System Architecture</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>The following diagram illustrates the decoupled services:</w:t></w:r>
    </w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <wp:extent cx="5715000" cy="2540000"/>
            <wp:docPr id="1" name="Figure 1" descr="Microservices Architecture Diagram"/>
            <a:graphic>
              <a:graphicData>
                <a:blip r:embed="rId2"/>
              </a:graphicData>
            </a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Each microservice interacts over gRPC.</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`;

      const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/topology.png"/>
</Relationships>`;

      const docx = buildSyntheticDocx({
        documentXml,
        relsXml,
        mediaFiles: {
          'word/media/topology.png': imgBuf,
        },
      });

      const inventory = await harvestDocxImages(docx);

      expect(inventory.format).toBe('docx');
      expect(inventory.assets).toHaveLength(1);
      expect(inventory.occurrences).toHaveLength(1);

      const asset = inventory.assets[0];
      expect(asset.hash).toBe(computeImageHash(imgBuf));
      expect(asset.originalFilename).toBe('topology.png');
      expect(asset.mimeType).toBe('image/png');

      const occ = inventory.occurrences[0];
      expect(occ.heading).toBe('System Architecture');
      expect(occ.alt).toBe('Microservices Architecture Diagram');
      expect(occ.surroundingText).toContain('The following diagram illustrates');
      // 5715000 EMU / 12700 = 450 pt
      expect(occ.position.widthPt).toBe(450);
      // 2540000 EMU / 12700 = 200 pt
      expect(occ.position.heightPt).toBe(200);
    });

    it('deduplicates identical images across multiple document sections preserving distinct headings', async () => {
      const bannerBuf = createSyntheticImage('Company Banner', 500, 100);
      const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Section 1: Data Models</w:t></w:r>
    </w:p>
    <w:p>
      <w:drawing>
        <wp:inline>
          <a:graphic><a:graphicData><a:blip r:embed="rIdBanner"/></a:graphicData></a:graphic>
        </wp:inline>
      </w:drawing>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Section 2: Security Policies</w:t></w:r>
    </w:p>
    <w:p>
      <w:drawing>
        <wp:inline>
          <a:graphic><a:graphicData><a:blip r:embed="rIdBanner"/></a:graphicData></a:graphic>
        </wp:inline>
      </w:drawing>
    </w:p>
  </w:body>
</w:document>`;

      const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdBanner" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/banner.png"/>
</Relationships>`;

      const docx = buildSyntheticDocx({
        documentXml,
        relsXml,
        mediaFiles: {
          'word/media/banner.png': bannerBuf,
        },
      });

      const inventory = await harvestDocxImages(docx);

      expect(inventory.assets).toHaveLength(1);
      expect(inventory.occurrences).toHaveLength(2);

      expect(inventory.occurrences[0].heading).toBe('Section 1: Data Models');
      expect(inventory.occurrences[1].heading).toBe('Section 2: Security Policies');
      expect(inventory.diagnostics.repeatedOccurrences).toBe(1);
    });

    it('extracts legacy VML <w:pict> images correctly', async () => {
      const vmlImgBuf = createSyntheticImage('Legacy VML Chart', 300, 150);
      const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:v="urn:schemas-microsoft-com:vml">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Legacy Flowchart</w:t></w:r>
    </w:p>
    <w:p>
      <w:pict>
        <v:shape id="vml_shape_1">
          <v:imagedata r:id="rIdVml"/>
        </v:shape>
      </w:pict>
    </w:p>
  </w:body>
</w:document>`;

      const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdVml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/legacy_chart.png"/>
</Relationships>`;

      const docx = buildSyntheticDocx({
        documentXml,
        relsXml,
        mediaFiles: {
          'word/media/legacy_chart.png': vmlImgBuf,
        },
      });

      const inventory = await harvestDocxImages(docx);

      expect(inventory.assets).toHaveLength(1);
      expect(inventory.occurrences).toHaveLength(1);
      expect(inventory.occurrences[0].provenance).toBe('docx-vml-pict');
      expect(inventory.occurrences[0].heading).toBe('Legacy Flowchart');
    });

    it('records diagnostics when drawing relationship target is missing', async () => {
      const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p>
      <w:drawing>
        <wp:inline>
          <a:graphic><a:graphicData><a:blip r:embed="rIdMissing"/></a:graphicData></a:graphic>
        </wp:inline>
      </w:drawing>
    </w:p>
  </w:body>
</w:document>`;

      const docx = buildSyntheticDocx({
        documentXml,
        relsXml: null, // missing rels
      });

      const inventory = await harvestDocxImages(docx);
      expect(inventory.assets).toHaveLength(0);
      expect(inventory.occurrences).toHaveLength(0);
      expect(inventory.diagnostics.unavailableBuffers).toBeGreaterThan(0);
      expect(inventory.diagnostics.extractionErrors.length).toBeGreaterThan(0);
    });

    it('extracts floating drawing with wp:anchor and verifies loadBuffer', async () => {
      const anchorImgBuf = createSyntheticImage('Floating Anchor Diagram', 400, 180);
      const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>Floating Architecture Diagram</w:t></w:r>
    </w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="251658240" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
            <wp:extent cx="5080000" cy="2286000"/>
            <wp:docPr id="101" name="Diagram 101" descr="Anchor layout diagram"/>
            <a:graphic>
              <a:graphicData>
                <a:blip r:embed="rIdAnchor"/>
              </a:graphicData>
            </a:graphic>
          </wp:anchor>
        </w:drawing>
      </w:r>
    </w:p>
  </w:body>
</w:document>`;

      const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdAnchor" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/floating.png"/>
</Relationships>`;

      const docx = buildSyntheticDocx({
        documentXml,
        relsXml,
        mediaFiles: {
          'word/media/floating.png': anchorImgBuf,
        },
      });

      const inventory = await harvestDocxImages(docx);
      expect(inventory.assets).toHaveLength(1);
      expect(inventory.occurrences).toHaveLength(1);

      const occ = inventory.occurrences[0];
      expect(occ.heading).toBe('Floating Architecture Diagram');
      expect(occ.alt).toBe('Anchor layout diagram');
      expect(occ.position.widthPt).toBe(400); // 5080000 / 12700 = 400
      expect(occ.position.heightPt).toBe(180); // 2286000 / 12700 = 180

      const loaded = await inventory.assets[0].loadBuffer();
      expect(loaded.equals(anchorImgBuf)).toBe(true);
    });
  });

  describe('4. PDF Image & Visual Candidate Harvesting', () => {
    it('identifies scanned pages (images with low native text) and classifies as scanned-page', async () => {
      const pdf = buildSyntheticPdf({
        pages: [
          {
            nativeText: '', // scanned page
            imageBuffer: Buffer.alloc(100),
            imageWidth: 200,
            imageHeight: 100,
          },
        ],
      });

      const inventory = await harvestPdfImages(pdf);

      expect(inventory.format).toBe('pdf');
      expect(inventory.occurrences).toHaveLength(1);
      expect(inventory.occurrences[0].classificationHint).toBe('scanned-page');
      expect(inventory.occurrences[0].pageNumber).toBe(1);
    });

    it('identifies hybrid pages (moderate text + embedded diagram) and skips pure text pages', async () => {
      const longText = 'A '.repeat(300); // 600 chars of printable text -> pure text page
      const moderateText = 'This is a moderate diagram explanation text for the candidate page.'; // ~65 chars -> hybrid
      const pdf = buildSyntheticPdf({
        pages: [
          {
            nativeText: moderateText,
            imageBuffer: Buffer.alloc(100),
            imageWidth: 200,
            imageHeight: 100,
          },
          {
            nativeText: longText,
            imageBuffer: null, // pure text, no images
          },
        ],
      });

      const inventory = await harvestPdfImages(pdf);

      // Page 1 is hybrid candidate, Page 2 is pure text and skipped
      expect(inventory.occurrences).toHaveLength(1);
      expect(inventory.occurrences[0].pageNumber).toBe(1);
      expect(inventory.occurrences[0].classificationHint).toBe('hybrid-page');
    });

    it('enforces bounded memory through lazy buffer loading', async () => {
      const pdf = buildSyntheticPdf({
        pages: [
          {
            nativeText: 'Short caption below diagram',
            imageBuffer: Buffer.alloc(100),
            imageWidth: 150,
            imageHeight: 80,
          },
        ],
      });

      const inventory = await harvestPdfImages(pdf);

      expect(inventory.assets).toHaveLength(1);
      const asset = inventory.assets[0];
      expect(typeof asset.loadBuffer).toBe('function');
      // Buffer is not materialized yet in sizeBytes during initial lazy discovery
      expect(asset.sizeBytes).toBeNull();

      // Calling loadBuffer materializes the rendered PNG buffer on-demand
      const renderedBuffer = await asset.loadBuffer();
      expect(Buffer.isBuffer(renderedBuffer)).toBe(true);
      expect(renderedBuffer.length).toBeGreaterThan(0);

      // Verify that the rendered buffer is a valid PNG
      const dims = parseImageDimensions(renderedBuffer);
      expect(dims?.mimeType).toBe('image/png');
    });

    it('supports pre-rendered buffer pass-through', async () => {
      const syntheticRendered = createSyntheticImage('Pre-rendered Page 1', 300, 150);
      const pdf = buildSyntheticPdf({
        pages: [
          {
            nativeText: 'Minimal text',
            imageBuffer: Buffer.alloc(100),
          },
        ],
      });

      const inventory = await harvestPdfImages(pdf, {
        renderedBuffers: {
          1: syntheticRendered,
        },
      });

      expect(inventory.assets).toHaveLength(1);
      const asset = inventory.assets[0];
      expect(asset.sizeBytes).toBe(syntheticRendered.length);
      expect(asset.hash).toBe(computeImageHash(syntheticRendered));

      const loaded = await asset.loadBuffer();
      expect(loaded).toBe(syntheticRendered);
    });

    it('harvests all pages when allPages option is enabled', async () => {
      const pdf = buildSyntheticPdf({
        pages: [
          { nativeText: 'Pure text page 1 with lots of words '.repeat(10) },
          { nativeText: 'Pure text page 2 with lots of words '.repeat(10) },
        ],
      });

      // Default skips pure text pages
      const invDefault = await harvestPdfImages(pdf);
      expect(invDefault.occurrences).toHaveLength(0);

      // allPages includes them
      const invAll = await harvestPdfImages(pdf, { allPages: true });
      expect(invAll.occurrences).toHaveLength(2);
      expect(invAll.occurrences[0].pageNumber).toBe(1);
      expect(invAll.occurrences[1].pageNumber).toBe(2);
    });
  });

  describe('5. Universal Document Image Harvester & Edge Cases', () => {
    it('dispatches seamlessly according to document format', async () => {
      const imgBuf = createSyntheticImage('Universal PPTX', 300, 150);
      const pptx = buildSyntheticPptx({
        slides: [
          {
            title: 'Universal Slide',
            images: [{ buffer: imgBuf }],
          },
        ],
      });

      const resPptx = await harvestDocumentImages(pptx, 'pptx');
      expect(resPptx.format).toBe('pptx');
      expect(resPptx.assets).toHaveLength(1);

      const resWithDot = await harvestDocumentImages(pptx, '.PPTX');
      expect(resWithDot.format).toBe('pptx');
      expect(resWithDot.assets).toHaveLength(1);
    });

    it('handles empty or missing buffer gracefully without throwing', async () => {
      const resNull = await harvestDocumentImages(null, 'pdf');
      expect(resNull.assets).toHaveLength(0);
      expect(resNull.occurrences).toHaveLength(0);
      expect(resNull.diagnostics.extractionErrors).toContain('Missing or empty document buffer');

      const resEmpty = await harvestDocumentImages(Buffer.alloc(0), 'docx');
      expect(resEmpty.assets).toHaveLength(0);
      expect(resEmpty.diagnostics.extractionErrors).toContain('Missing or empty document buffer');
    });

    it('handles unsupported formats cleanly', async () => {
      const resUnsupported = await harvestDocumentImages(Buffer.from('plain text'), 'txt');
      expect(resUnsupported.assets).toHaveLength(0);
      expect(resUnsupported.occurrences).toHaveLength(0);
      expect(resUnsupported.diagnostics.extractionErrors[0]).toContain('Unsupported document format');
    });

    it('handles corrupted zip archives safely', async () => {
      const corruptBuf = Buffer.from('PK\x03\x04 corrupt zip archive body that is truncated');
      const resPptx = await harvestPptxImages(corruptBuf);
      expect(resPptx.assets).toHaveLength(0);
      expect(resPptx.diagnostics.extractionErrors.length).toBeGreaterThan(0);

      const resDocx = await harvestDocxImages(corruptBuf);
      expect(resDocx.assets).toHaveLength(0);
      expect(resDocx.diagnostics.extractionErrors.length).toBeGreaterThan(0);
    });
  });
});
//
