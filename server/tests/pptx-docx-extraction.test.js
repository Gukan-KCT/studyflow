import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { parsePptxStructure, isPlaceholderGibberish, extractPptx } from '../src/services/extract/pptx.js';
import { extractDocx } from '../src/services/extract/docx.js';
import { convertToMarkdown, chunkMarkdown, CONVERTER_VERSION } from '../src/services/markdown.js';
import { extractDocument } from '../src/services/extract/index.js';

describe('Phase 2 — Native PPTX and DOCX Extraction Suite', () => {
  describe('1. Placeholder Gibberish Detection', () => {
    it('detects pure consonant gibberish and placeholder strings', () => {
      expect(isPlaceholderGibberish('JHKCNSDFMVDGHJHBJHGB')).toBe(true);
      expect(isPlaceholderGibberish('Click to add title')).toBe(true);
      expect(isPlaceholderGibberish('Click to add text')).toBe(true);
      expect(isPlaceholderGibberish('Lorem ipsum dolor')).toBe(true);
      expect(isPlaceholderGibberish('BCDFGHJKLMNP')).toBe(true);
    });

    it('preserves valid educational titles and technical terms', () => {
      expect(isPlaceholderGibberish('Tree -Terminology')).toBe(false);
      expect(isPlaceholderGibberish('Binary Search Tree (BST)')).toBe(false);
      expect(isPlaceholderGibberish('Data Structures & Algorithms')).toBe(false);
      expect(isPlaceholderGibberish('Introduction to Cryptography')).toBe(false);
      expect(isPlaceholderGibberish('AVL Trees')).toBe(false);
      expect(isPlaceholderGibberish('HTML')).toBe(false);
    });
  });

  describe('2. Canonical Slide Ordering via PresentationML Relationships', () => {
    it('sorts slides according to presentation.xml.rels rather than regex filename numbers', () => {
      // Create a zip where slide filenames are reverse of presentation sequence:
      // slide1 is target of rId2 (second in presentation), slide2 is target of rId1 (first in presentation)
      const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId1"/>
    <p:sldId id="257" r:id="rId2"/>
  </p:sldIdLst>
</p:presentation>`;

      const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>`;

      const slide2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/><p:sp><p:txBody><a:p><a:r><a:t>Slide 2 is First in Presentation Order</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`;

      const slide1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/><p:sp><p:txBody><a:p><a:r><a:t>Slide 1 is Second in Presentation Order</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`;

      const zip = zipSync({
        'ppt/presentation.xml': strToU8(presXml),
        'ppt/_rels/presentation.xml.rels': strToU8(presRels),
        'ppt/slides/slide1.xml': strToU8(slide1Xml),
        'ppt/slides/slide2.xml': strToU8(slide2Xml),
      });

      const parsed = parsePptxStructure(Buffer.from(zip));
      expect(parsed.pageCount).toBe(2);
      expect(parsed.slides[0].page).toBe(1);
      expect(parsed.slides[0].slidePath).toBe('ppt/slides/slide2.xml');
      expect(parsed.slides[0].rawText).toContain('Slide 2 is First in Presentation Order');

      expect(parsed.slides[1].page).toBe(2);
      expect(parsed.slides[1].slidePath).toBe('ppt/slides/slide1.xml');
      expect(parsed.slides[1].rawText).toContain('Slide 1 is Second in Presentation Order');
    });
  });

  describe('3. Run Reconstruction & Whitespace Preservation', () => {
    it('preserves word boundaries between adjacent runs while maintaining compound words', () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp><p:txBody>
      <a:p>
        <a:r><a:t>Overview</a:t></a:r>
        <a:r><a:t>The system works cleanly.</a:t></a:r>
      </a:p>
      <a:p>
        <a:r><a:t>in</a:t></a:r>
        <a:r><a:t>ter</a:t></a:r>
        <a:r><a:t>national</a:t></a:r>
        <a:r><a:t> </a:t></a:r>
        <a:r><a:t>standard</a:t></a:r>
      </a:p>
      <a:p>
        <a:r><a:t>semi-</a:t></a:r>
        <a:r><a:t>supervised</a:t></a:r>
      </a:p>
    </p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

      const zip = zipSync({
        'ppt/slides/slide1.xml': strToU8(slideXml),
      });

      const parsed = parsePptxStructure(Buffer.from(zip));
      const paras = parsed.slides[0].paragraphs.map((p) => p.text);
      expect(paras).toContain('Overview The system works cleanly.');
      expect(paras).toContain('international standard');
      expect(paras).toContain('semi-supervised');
    });
  });

  describe('4. Slide Title Detection & Placeholder Suppression', () => {
    it('detects real titles from geometry when master placeholder has gibberish', () => {
      // Shape 1: Master placeholder with gibberish at top
      // Shape 2: User-typed textbox at y = 480631 EMUs with "Tree -Terminology"
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="457200" y="274320"/></a:xfrm></p:spPr>
      <p:txBody><a:p><a:r><a:t>JHKCNSDFMVDGHJHBJHGB</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr name="TextBox 3"/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="457200" y="480631"/></a:xfrm></p:spPr>
      <p:txBody><a:p><a:r><a:t>Tree -Terminology</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

      const zip = zipSync({
        'ppt/slides/slide1.xml': strToU8(slideXml),
      });

      const parsed = parsePptxStructure(Buffer.from(zip));
      expect(parsed.slides[0].title).toBe('Tree -Terminology');
      expect(parsed.slides[0].rawText).not.toContain('JHKCNSDFMVDGHJHBJHGB');
    });
  });

  describe('5. Native PowerPoint Table Extraction', () => {
    it('extracts <a:tbl> structure and converts into Markdown pipe table', async () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:graphicFrame>
      <a:graphic>
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl>
            <a:tr>
              <a:tc><a:txBody><a:p><a:r><a:t>Operation</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>Time Complexity</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
            <a:tr>
              <a:tc><a:txBody><a:p><a:r><a:t>Search</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>O(log n)</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
            <a:tr>
              <a:tc><a:txBody><a:p><a:r><a:t>Insert</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>O(log n)</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
          </a:tbl>
        </a:graphicData>
      </a:graphic>
    </p:graphicFrame>
  </p:spTree></p:cSld>
</p:sld>`;

      const zip = zipSync({
        'ppt/slides/slide1.xml': strToU8(slideXml),
      });

      const { markdown } = await convertToMarkdown(Buffer.from(zip), 'pptx');
      expect(markdown).toContain('| Operation | Time Complexity |');
      expect(markdown).toContain('| --- | --- |');
      expect(markdown).toContain('| Search | O(log n) |');
      expect(markdown).toContain('| Insert | O(log n) |');
    });
  });

  describe('6. SmartArt Diagram Extraction', () => {
    it('parses SmartArt data models and outputs indented hierarchical lists', async () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp><p:txBody><a:p><a:r><a:t>Compiler Errors</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

      const slideRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdDgm" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data1.xml"/>
</Relationships>`;

      const diagramDataXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <dgm:ptLst>
    <dgm:pt modelId="0"><dgm:t><a:p><a:r><a:t>Errors</a:t></a:r></a:p></dgm:t></dgm:pt>
    <dgm:pt modelId="1"><dgm:t><a:p><a:r><a:t>Syntax Error</a:t></a:r></a:p></dgm:t></dgm:pt>
    <dgm:pt modelId="2"><dgm:t><a:p><a:r><a:t>Runtime Error</a:t></a:r></a:p></dgm:t></dgm:pt>
  </dgm:ptLst>
  <dgm:cxnLst>
    <dgm:cxn modelId="3" srcId="0" destId="1"/>
    <dgm:cxn modelId="4" srcId="0" destId="2"/>
  </dgm:cxnLst>
</dgm:dataModel>`;

      const zip = zipSync({
        'ppt/slides/slide1.xml': strToU8(slideXml),
        'ppt/slides/_rels/slide1.xml.rels': strToU8(slideRelsXml),
        'ppt/diagrams/data1.xml': strToU8(diagramDataXml),
      });

      const { markdown } = await convertToMarkdown(Buffer.from(zip), 'pptx');
      expect(markdown).toContain('- Errors');
      expect(markdown).toContain('  - Syntax Error');
      expect(markdown).toContain('  - Runtime Error');
    });
  });

  describe('7. Media Inventory & Content vs Decorative Classification', () => {
    it('distinguishes recurring template logos from unique educational diagrams', () => {
      // 4 slides sharing image_logo.png (100% frequency -> decorative template)
      // Slide 1 has a 250KB unique image_diagram.png (content image)
      const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="1" r:id="rId1"/><p:sldId id="2" r:id="rId2"/>
    <p:sldId id="3" r:id="rId3"/><p:sldId id="4" r:id="rId4"/>
  </p:sldIdLst>
</p:presentation>`;

      const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Target="slides/slide2.xml"/>
  <Relationship Id="rId3" Target="slides/slide3.xml"/>
  <Relationship Id="rId4" Target="slides/slide4.xml"/>
</Relationships>`;

      const makeSlideXml = (picEmbeds) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld><p:spTree><p:grpSpPr/>
    ${picEmbeds.map((emb, idx) => `
      <p:pic>
        <p:nvPicPr><p:cNvPr name="Pic ${idx + 1}"/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="${emb}"/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6000000" cy="4000000"/></a:xfrm></p:spPr>
      </p:pic>`).join('')}
  </p:spTree></p:cSld>
</p:sld>`;

      const makeRels = (rels) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${rels.map((r) => `<Relationship Id="${r.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${r.target}"/>`).join('')}
</Relationships>`;

      const logoBuf = Buffer.alloc(15000); // 15KB
      const diagramBuf = Buffer.alloc(250000); // 250KB

      const zip = zipSync({
        'ppt/presentation.xml': strToU8(presXml),
        'ppt/_rels/presentation.xml.rels': strToU8(presRels),
        'ppt/media/logo.png': logoBuf,
        'ppt/media/diagram.png': diagramBuf,
        'ppt/slides/slide1.xml': strToU8(makeSlideXml(['rLogo', 'rDiagram'])),
        'ppt/slides/_rels/slide1.xml.rels': strToU8(makeRels([{ id: 'rLogo', target: '../media/logo.png' }, { id: 'rDiagram', target: '../media/diagram.png' }])),
        'ppt/slides/slide2.xml': strToU8(makeSlideXml(['rLogo'])),
        'ppt/slides/_rels/slide2.xml.rels': strToU8(makeRels([{ id: 'rLogo', target: '../media/logo.png' }])),
        'ppt/slides/slide3.xml': strToU8(makeSlideXml(['rLogo'])),
        'ppt/slides/_rels/slide3.xml.rels': strToU8(makeRels([{ id: 'rLogo', target: '../media/logo.png' }])),
        'ppt/slides/slide4.xml': strToU8(makeSlideXml(['rLogo'])),
        'ppt/slides/_rels/slide4.xml.rels': strToU8(makeRels([{ id: 'rLogo', target: '../media/logo.png' }])),
      });

      const parsed = parsePptxStructure(Buffer.from(zip));
      expect(parsed.mediaInventory.contentImages).toBe(1);
      expect(parsed.mediaInventory.decorativeImages).toBe(4);

      const slide1 = parsed.slides[0];
      const logoImg = slide1.images.find((i) => i.filename === 'logo.png');
      const diagramImg = slide1.images.find((i) => i.filename === 'diagram.png');

      expect(logoImg.isDecorative).toBe(true);
      expect(logoImg.isContent).toBe(false);

      expect(diagramImg.isDecorative).toBe(false);
      expect(diagramImg.isContent).toBe(true);
    });
  });

  describe('8. Markdown Preparation, Chunking & Versioning Safeguards', () => {
    it('exports active CONVERTER_VERSION (md-v4) and retains short slides with images/headings', () => {
      expect(CONVERTER_VERSION).toBe('md-v4');

      const md = `<!-- page:1 -->
## Slide 1: Short
<!-- image: diagram.png (width: 472pt, height: 315pt) -->

<!-- page:2 -->
## Slide 2: Trees
Content on tree traversal algorithms.`;

      const pages = [
        { page: 1, offset: 0 },
        { page: 2, offset: 90 },
      ];

      const chunks = chunkMarkdown(md, pages);
      expect(chunks.length).toBe(2);
      expect(chunks[0].content).toContain('<!-- image: diagram.png');
      expect(chunks[1].content).toContain('tree traversal');
    });

    it('flags image-heavy presentations with negligible text as needsOcr: true in extractDocument', async () => {
      // Mock PPTX with only an image and no text
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:pic>
      <p:nvPicPr><p:cNvPr name="Diagram"/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="r1"/></p:blipFill>
      <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6000000" cy="4000000"/></a:xfrm></p:spPr>
    </p:pic>
  </p:spTree></p:cSld>
</p:sld>`;

      const slideRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
</Relationships>`;

      const zip = zipSync({
        'ppt/slides/slide1.xml': strToU8(slideXml),
        'ppt/slides/_rels/slide1.xml.rels': strToU8(slideRels),
        'ppt/media/image1.png': Buffer.alloc(200000), // 200KB content image
      });

      const docRes = await extractDocument(Buffer.from(zip), 'pptx');
      expect(docRes.needsOcr).toBe(true);
      expect(docRes.kind).toBe('pptx');
    });
  });

  describe('9. Live Verification on Problematic Presentation (24CSI024_UNIT 3.pptx)', () => {
    const findDoc = (filename) => {
      const candidates = [
        path.resolve(process.cwd(), 'storage/docs/e060bb71-9b9d-4145-a9bd-240e6d851742', filename),
        path.resolve(process.cwd(), 'server/storage/docs/e060bb71-9b9d-4145-a9bd-240e6d851742', filename),
        path.resolve(process.cwd(), '../storage/docs/e060bb71-9b9d-4145-a9bd-240e6d851742', filename),
      ];
      return candidates.find((p) => existsSync(p));
    };

    const unit3Path = findDoc('fbb928ce-4649-486d-b350-f751575f2145.pptx');

    it('extracts real presentation, resolves Slides 14-16 correctly, and catalogs images', async () => {
      if (!unit3Path) {
        // Document not present in storage environment (e.g. CI or fresh checkout)
        return;
      }
      const buf = readFileSync(unit3Path);
      const parsed = parsePptxStructure(buf);

      expect(parsed.pageCount).toBe(94);
      expect(parsed.mediaInventory.totalImages).toBeGreaterThan(50);
      expect(parsed.mediaInventory.contentImages).toBeGreaterThan(20);

      // Slides 14, 15, 16 verification
      for (const sNum of [14, 15, 16]) {
        const slide = parsed.slides[sNum - 1];
        expect(slide.page).toBe(sNum);
        expect(slide.title).toBe('Tree -Terminology');
        expect(slide.rawText).not.toContain('JHKCNSDFMVDGHJHBJHGB');

        // Verify content image is detected
        const contentImg = slide.images.find((i) => i.isContent);
        expect(contentImg).toBeDefined();
        expect(contentImg.filename).toMatch(/^image1[234]\.png$/);
        expect(contentImg.sizeBytes).toBeGreaterThan(150000); // ~200KB+ diagrams

        // Verify template logo is categorized as decorative
        const logoImg = slide.images.find((i) => i.filename === 'image4.png');
        expect(logoImg).toBeDefined();
        expect(logoImg.isDecorative).toBe(true);
      }

      // Convert to Markdown and verify Markdown comments
      const { markdown } = await convertToMarkdown(buf, 'pptx');
      expect(markdown).toContain('## Slide 14: Tree -Terminology');
      expect(markdown).toContain('<!-- image: image12.png');
      expect(markdown).toContain('## Slide 15: Tree -Terminology');
      expect(markdown).toContain('<!-- image: image13.png');
      expect(markdown).toContain('## Slide 16: Tree -Terminology');
      expect(markdown).toContain('<!-- image: image14.png');
      expect(markdown).not.toContain('JHKCNSDFMVDGHJHBJHGB');
    }, 20000);
  });

  describe('10. Live Verification on Presentation with Tables & SmartArt (UNIT 3 PPT 1.pptx)', () => {
    const findDoc = (filename) => {
      const candidates = [
        path.resolve(process.cwd(), 'storage/docs/e060bb71-9b9d-4145-a9bd-240e6d851742', filename),
        path.resolve(process.cwd(), 'server/storage/docs/e060bb71-9b9d-4145-a9bd-240e6d851742', filename),
        path.resolve(process.cwd(), '../storage/docs/e060bb71-9b9d-4145-a9bd-240e6d851742', filename),
      ];
      return candidates.find((p) => existsSync(p));
    };

    const tableDgmPath = findDoc('47d9cb26-9e99-4579-84a9-fe471c7e63a1.pptx');

    it('extracts real presentation tables and SmartArt into Markdown', async () => {
      if (!tableDgmPath) {
        // Document not present in storage environment (e.g. CI or fresh checkout)
        return;
      }
      const buf = readFileSync(tableDgmPath);
      const { markdown } = await convertToMarkdown(buf, 'pptx');

      // Verify table on Slide 7 is extracted as a Markdown pipe table
      expect(markdown).toContain('| Error type | Example | What happens |');
      expect(markdown).toContain('| --- | --- | --- |');
      expect(markdown).toContain('| Missing semicolon | int a = 10 | \';\' expected |');

      // Verify SmartArt diagram on Slide 5 is extracted as a hierarchical list
      expect(markdown).toContain('- Problems');
      expect(markdown).toContain('  - Compile time error');
      expect(markdown).toContain('    - Before Execution');
      expect(markdown).toContain('  - Run time error');
      expect(markdown).toContain('    - After Execution');
    }, 20000);
  });
});
//
