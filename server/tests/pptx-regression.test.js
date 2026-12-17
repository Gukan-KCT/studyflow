import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  parsePptxStructure,
  isPlaceholderGibberish,
  decodeXmlEntities,
  extractPptx,
} from '../src/services/extract/pptx.js';
import { convertToMarkdown } from '../src/services/markdown.js';

describe('Phase 2A — PPTX Extraction Comprehensive Regression Suite', () => {
  /* ──────────────────────────────────────────────────────────────────────────
   * A. Relationship-Based Slide Ordering
   * ────────────────────────────────────────────────────────────────────────── */
  describe('A. Relationship-Based Slide Ordering', () => {
    it('orders slides strictly by presentation.xml.rels even when XML filenames are out of order', async () => {
      // Deliberately unsorted filenames: slide12.xml, slide9.xml, slide3.xml
      const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rIdA"/>
    <p:sldId id="257" r:id="rIdB"/>
    <p:sldId id="258" r:id="rIdC"/>
  </p:sldIdLst>
</p:presentation>`;

      const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdA" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide12.xml"/>
  <Relationship Id="rIdB" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide9.xml"/>
  <Relationship Id="rIdC" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
</Relationships>`;

      const makeSlide = (title, body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:txBody><a:p><a:r><a:t>${body}</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

      const zip = zipSync({
        'ppt/presentation.xml': strToU8(presXml),
        'ppt/_rels/presentation.xml.rels': strToU8(presRels),
        'ppt/slides/slide3.xml': strToU8(makeSlide('Conclusion', 'Final thoughts and references.')),
        'ppt/slides/slide9.xml': strToU8(makeSlide('Methodology', 'Details of the algorithm.')),
        'ppt/slides/slide12.xml': strToU8(makeSlide('Introduction', 'Background and motivation.')),
      });

      const { markdown, pages } = await convertToMarkdown(Buffer.from(zip), 'pptx');

      expect(pages.length).toBe(3);
      // Verify Slide 1 is slide12 (Introduction)
      expect(markdown).toContain('## Slide 1: Introduction');
      // Verify Slide 2 is slide9 (Methodology)
      expect(markdown).toContain('## Slide 2: Methodology');
      // Verify Slide 3 is slide3 (Conclusion)
      expect(markdown).toContain('## Slide 3: Conclusion');

      // Verify sequence order in markdown
      const idxIntro = markdown.indexOf('Slide 1: Introduction');
      const idxMethod = markdown.indexOf('Slide 2: Methodology');
      const idxConcl = markdown.indexOf('Slide 3: Conclusion');
      expect(idxIntro).toBeLessThan(idxMethod);
      expect(idxMethod).toBeLessThan(idxConcl);
    });

    it('falls back safely to natural numeric slide ordering when presentation.xml is missing', async () => {
      const makeSlide = (num) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp><p:txBody><a:p><a:r><a:t>Slide ${num} Content</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

      // Natural sort check: slide2 must come before slide10
      const zip = zipSync({
        'ppt/slides/slide10.xml': strToU8(makeSlide(10)),
        'ppt/slides/slide2.xml': strToU8(makeSlide(2)),
        'ppt/slides/slide1.xml': strToU8(makeSlide(1)),
      });

      const parsed = parsePptxStructure(Buffer.from(zip));
      expect(parsed.pageCount).toBe(3);
      expect(parsed.slides[0].slidePath).toBe('ppt/slides/slide1.xml');
      expect(parsed.slides[1].slidePath).toBe('ppt/slides/slide2.xml');
      expect(parsed.slides[2].slidePath).toBe('ppt/slides/slide10.xml');
    });

    it('handles unresolved slide relationships safely without crashing', () => {
      const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId1"/>
    <p:sldId id="257" r:id="rIdMissing"/>
    <p:sldId id="258" r:id="rId2"/>
  </p:sldIdLst>
</p:presentation>`;

      const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Target="slides/slide2.xml"/>
</Relationships>`;

      const makeSlide = (title) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

      const zip = zipSync({
        'ppt/presentation.xml': strToU8(presXml),
        'ppt/_rels/presentation.xml.rels': strToU8(presRels),
        'ppt/slides/slide1.xml': strToU8(makeSlide('First Valid Slide')),
        'ppt/slides/slide2.xml': strToU8(makeSlide('Second Valid Slide')),
      });

      const parsed = parsePptxStructure(Buffer.from(zip));
      expect(parsed.pageCount).toBe(2);
      expect(parsed.slides[0].rawText).toContain('First Valid Slide');
      expect(parsed.slides[1].rawText).toContain('Second Valid Slide');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * B. Text Run Reconstruction & Whitespace Preservation
   * ────────────────────────────────────────────────────────────────────────── */
  describe('B. Text Run Reconstruction', () => {
    it('reconstructs text runs, punctuation, XML entities, and compound words accurately', async () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp><p:txBody>
      <!-- Split word: in + ter + national -> international -->
      <a:p>
        <a:r><a:t>in</a:t></a:r>
        <a:r><a:t>ter</a:t></a:r>
        <a:r><a:t>national</a:t></a:r>
      </a:p>
      <!-- Distinct words across formatting runs requiring space: Overview + The -->
      <a:p>
        <a:r><a:rPr b="1"/><a:t>Overview</a:t></a:r>
        <a:r><a:t>The system is distributed.</a:t></a:r>
      </a:p>
      <!-- Punctuation boundary: 1943. + D-Day -->
      <a:p>
        <a:r><a:t>In 1943.</a:t></a:r>
        <a:r><a:t>Allies prepared.</a:t></a:r>
      </a:p>
      <!-- Compound hyphenated word: multi- + threaded -->
      <a:p>
        <a:r><a:t>multi-</a:t></a:r>
        <a:r><a:t>threaded</a:t></a:r>
      </a:p>
      <!-- XML Entities and Numeric Character References -->
      <a:p>
        <a:r><a:t>Analysis &amp; Design &lt;CS101&gt; &#x2014; &quot;High Performance&quot; &apos;Quotes&apos; &#8212; End</a:t></a:r>
      </a:p>
      <!-- Bulleted paragraph -->
      <a:p>
        <a:pPr><a:buChar char="•"/></a:pPr>
        <a:r><a:t>First bullet point</a:t></a:r>
      </a:p>
    </p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

      const zip = zipSync({ 'ppt/slides/slide1.xml': strToU8(slideXml) });
      const { markdown } = await convertToMarkdown(Buffer.from(zip), 'pptx');

      expect(markdown).toContain('international');
      expect(markdown).toContain('Overview The system is distributed.');
      expect(markdown).toContain('In 1943. Allies prepared.');
      expect(markdown).toContain('multi-threaded');
      expect(markdown).toContain('Analysis & Design <CS101> — "High Performance" \'Quotes\' — End');
      expect(markdown).toContain('- First bullet point');
    });

    it('decodes XML numeric and hex entities correctly via decodeXmlEntities', () => {
      expect(decodeXmlEntities('&#x41;&#x42;&#x43;')).toBe('ABC');
      expect(decodeXmlEntities('&#65;&#66;&#67;')).toBe('ABC');
      expect(decodeXmlEntities('&quot;quoted&quot; &amp; &lt;tagged&gt;')).toBe('"quoted" & <tagged>');
      expect(decodeXmlEntities('&#x2014;')).toBe('—');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * C. Title and Subtitle Detection
   * ────────────────────────────────────────────────────────────────────────── */
  describe('C. Title and Subtitle Detection', () => {
    it('detects explicit title and centered title placeholders', () => {
      const slide1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Explicit Slide Title</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld></p:sld>`;

      const slide2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Centered Main Title</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld></p:sld>`;

      const zip = zipSync({
        'ppt/slides/slide1.xml': strToU8(slide1),
        'ppt/slides/slide2.xml': strToU8(slide2),
      });

      const parsed = parsePptxStructure(Buffer.from(zip));
      expect(parsed.slides[0].title).toBe('Explicit Slide Title');
      expect(parsed.slides[1].title).toBe('Centered Main Title');
    });

    it('does not promote subtitle placeholder to slide title when title is absent', () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="subTitle"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="100000" y="2500000"/></a:xfrm></p:spPr>
      <p:txBody><a:p><a:r><a:t>Spring 2026 Lecture Series</a:t></a:r></p:txBody>
    </p:sp>
  </p:spTree></p:cSld></p:sld>`;

      const zip = zipSync({ 'ppt/slides/slide1.xml': strToU8(slideXml) });
      const parsed = parsePptxStructure(Buffer.from(zip));
      // Subtitle is at y=2.5M EMUs and is phType subTitle, so detectedTitle should remain null
      expect(parsed.slides[0].title).toBeNull();
      expect(parsed.slides[0].paragraphs[0].text).toBe('Spring 2026 Lecture Series');
    });

    it('uses geometry fallback to detect title from topmost shape with y < 1.6M EMUs', () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <!-- Body textbox lower on the slide -->
    <p:sp>
      <p:spPr><a:xfrm><a:off x="500000" y="2500000"/></a:xfrm></p:spPr>
      <p:txBody><a:p><a:r><a:t>This is paragraph content in the body.</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <!-- Title textbox at top of slide without ph attribute -->
    <p:sp>
      <p:spPr><a:xfrm><a:off x="500000" y="450000"/></a:xfrm></p:spPr>
      <p:txBody><a:p><a:r><a:t>Virtual Memory Management</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld></p:sld>`;

      const zip = zipSync({ 'ppt/slides/slide1.xml': strToU8(slideXml) });
      const parsed = parsePptxStructure(Buffer.from(zip));
      expect(parsed.slides[0].title).toBe('Virtual Memory Management');
      expect(parsed.slides[0].paragraphs[0].text).toBe('This is paragraph content in the body.');
    });

    it('does not promote ordinary body paragraphs ending with period into a title', () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp>
      <p:spPr><a:xfrm><a:off x="500000" y="500000"/></a:xfrm></p:spPr>
      <p:txBody><a:p><a:r><a:t>Operating systems manage hardware resources and provide an interface for user applications.</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld></p:sld>`;

      const zip = zipSync({ 'ppt/slides/slide1.xml': strToU8(slideXml) });
      const parsed = parsePptxStructure(Buffer.from(zip));
      // Ends with period -> fallback geometry title detector rejects it
      expect(parsed.slides[0].title).toBeNull();
      expect(parsed.slides[0].paragraphs[0].text).toContain('Operating systems manage hardware resources');
    });

    it('suppresses placeholder dummy text from both titles and body paragraphs', () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Click to add title</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:txBody><a:p><a:r><a:t>Lorem ipsum dolor sit amet</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:spPr><a:xfrm><a:off x="500000" y="450000"/></a:xfrm></p:spPr>
      <p:txBody><a:p><a:r><a:t>Real User Title</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld></p:sld>`;

      const zip = zipSync({ 'ppt/slides/slide1.xml': strToU8(slideXml) });
      const parsed = parsePptxStructure(Buffer.from(zip));
      expect(parsed.slides[0].title).toBe('Real User Title');
      expect(parsed.slides[0].rawText).not.toContain('Click to add title');
      expect(parsed.slides[0].rawText).not.toContain('Lorem ipsum dolor');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * D. Grouped Shapes and Connectors
   * ────────────────────────────────────────────────────────────────────────── */
  describe('D. Grouped Shapes and Connectors', () => {
    it('recursively traverses nested shape groups without omitting or duplicating content', () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <!-- Top-level group -->
    <p:grpSp>
      <p:grpSpPr/>
      <p:sp><p:txBody><a:p><a:r><a:t>Component Alpha</a:t></a:r></a:p></p:txBody></p:sp>
      <!-- Nested sub-group -->
      <p:grpSp>
        <p:grpSpPr/>
        <p:sp><p:txBody><a:p><a:r><a:t>Subcomponent Beta</a:t></a:r></a:p></p:txBody></p:sp>
        <p:sp><p:txBody><a:p><a:r><a:t>Subcomponent Gamma</a:t></a:r></a:p></p:txBody></p:sp>
      </p:grpSp>
      <!-- Connector -->
      <p:cxnSp>
        <p:nvCxnSpPr><p:cNvPr name="Connector 1"/></p:nvCxnSpPr>
        <p:txBody><a:p><a:r><a:t>Data Pipeline Flow</a:t></a:r></a:p></p:txBody>
      </p:cxnSp>
    </p:grpSp>
  </p:spTree></p:cSld></p:sld>`;

      const zip = zipSync({ 'ppt/slides/slide1.xml': strToU8(slideXml) });
      const parsed = parsePptxStructure(Buffer.from(zip));

      const texts = parsed.slides[0].paragraphs.map((p) => p.text);
      expect(texts).toContain('Component Alpha');
      expect(texts).toContain('Subcomponent Beta');
      expect(texts).toContain('Subcomponent Gamma');
      expect(texts).toContain('Data Pipeline Flow');

      // Ensure no duplication occurred
      expect(texts.filter((t) => t === 'Subcomponent Beta').length).toBe(1);
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * E. Native Table Extraction
   * ────────────────────────────────────────────────────────────────────────── */
  describe('E. Native Table Extraction', () => {
    it('extracts multi-row native tables, preserves empty cells, and escapes pipe characters', async () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:graphicFrame>
      <a:graphic>
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl>
            <!-- Header Row -->
            <a:tr>
              <a:tc><a:txBody><a:p><a:r><a:t>Protocol</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>Port</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>Description | Notes</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
            <!-- Row 1: Pipe character in cell -->
            <a:tr>
              <a:tc><a:txBody><a:p><a:r><a:t>HTTP / HTTPS</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>80 | 443</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>Web Traffic</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
            <!-- Row 2: Empty cell in middle column -->
            <a:tr>
              <a:tc><a:txBody><a:p><a:r><a:t>ICMP</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p/></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>Ping &amp; Trace</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
            <!-- Row 3: Multi-line cell text -->
            <a:tr>
              <a:tc><a:txBody><a:p><a:r><a:t>SSH</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>22</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody>
                <a:p><a:r><a:t>Secure shell</a:t></a:r></a:p>
                <a:p><a:r><a:t>Encrypted transport</a:t></a:r></a:p>
              </a:txBody></a:tc>
            </a:tr>
          </a:tbl>
        </a:graphicData>
      </a:graphic>
    </p:graphicFrame>
  </p:spTree></p:cSld>
</p:sld>`;

      const zip = zipSync({ 'ppt/slides/slide1.xml': strToU8(slideXml) });
      const { markdown } = await convertToMarkdown(Buffer.from(zip), 'pptx');

      // Table headers with escaped pipes
      expect(markdown).toContain('| Protocol | Port | Description \\| Notes |');
      expect(markdown).toContain('| --- | --- | --- |');

      // Cell containing pipes is escaped
      expect(markdown).toContain('| HTTP / HTTPS | 80 \\| 443 | Web Traffic |');

      // Empty cell in column 2 preserved
      expect(markdown).toContain('| ICMP |  | Ping & Trace |');

      // Multi-line cell joined cleanly without breaking Markdown table syntax
      expect(markdown).toContain('| SSH | 22 | Secure shell Encrypted transport |');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * F. SmartArt Extraction
   * ────────────────────────────────────────────────────────────────────────── */
  describe('F. SmartArt Extraction', () => {
    it('extracts multi-level SmartArt hierarchies and handles multiple root nodes', async () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp><p:txBody><a:p><a:r><a:t>Data Structures Overview</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

      const slideRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdDgm" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data1.xml"/>
</Relationships>`;

      // 3-level tree: Data Structures -> Trees -> BST
      // Plus a second root node: Graphs -> Directed Graph
      const diagramDataXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <dgm:ptLst>
    <dgm:pt modelId="0"><dgm:t><a:p><a:r><a:t>Trees</a:t></a:r></a:p></dgm:t></dgm:pt>
    <dgm:pt modelId="1"><dgm:t><a:p><a:r><a:t>Binary Tree</a:t></a:r></a:p></dgm:t></dgm:pt>
    <dgm:pt modelId="2"><dgm:t><a:p><a:r><a:t>Binary Search Tree</a:t></a:r></a:p></dgm:t></dgm:pt>
    <dgm:pt modelId="3"><dgm:t><a:p><a:r><a:t>Graphs</a:t></a:r></a:p></dgm:t></dgm:pt>
    <dgm:pt modelId="4"><dgm:t><a:p><a:r><a:t>Directed Acyclic Graph</a:t></a:r></a:p></dgm:t></dgm:pt>
  </dgm:ptLst>
  <dgm:cxnLst>
    <dgm:cxn modelId="c1" srcId="0" destId="1"/>
    <dgm:cxn modelId="c2" srcId="1" destId="2"/>
    <dgm:cxn modelId="c3" srcId="3" destId="4"/>
  </dgm:cxnLst>
</dgm:dataModel>`;

      const zip = zipSync({
        'ppt/slides/slide1.xml': strToU8(slideXml),
        'ppt/slides/_rels/slide1.xml.rels': strToU8(slideRelsXml),
        'ppt/diagrams/data1.xml': strToU8(diagramDataXml),
      });

      const { markdown } = await convertToMarkdown(Buffer.from(zip), 'pptx');

      // Verify level 0 root 1
      expect(markdown).toContain('- Trees');
      // Verify level 1 child
      expect(markdown).toContain('  - Binary Tree');
      // Verify level 2 grandchild
      expect(markdown).toContain('    - Binary Search Tree');

      // Verify level 0 root 2
      expect(markdown).toContain('- Graphs');
      // Verify level 1 child of root 2
      expect(markdown).toContain('  - Directed Acyclic Graph');
    });

    it('handles malformed or empty SmartArt data without crashing', async () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp><p:txBody><a:p><a:r><a:t>Slide with Malformed Diagram</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld></p:sld>`;

      const slideRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdDgm" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data1.xml"/>
</Relationships>`;

      const zip = zipSync({
        'ppt/slides/slide1.xml': strToU8(slideXml),
        'ppt/slides/_rels/slide1.xml.rels': strToU8(slideRelsXml),
        'ppt/diagrams/data1.xml': strToU8('<not-valid-xml></not'),
      });

      // Should not throw, should extract slide text
      const parsed = parsePptxStructure(Buffer.from(zip));
      expect(parsed.slides[0].rawText).toContain('Slide with Malformed Diagram');
      expect(parsed.slides[0].diagrams.length).toBe(0);
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * G. Embedded Image Relationship Mapping
   * ────────────────────────────────────────────────────────────────────────── */
  describe('G. Embedded Image Relationship Mapping', () => {
    it('accurately catalogs multiple slide images and prevents image leakage across slides', async () => {
      const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="1" r:id="rId1"/>
    <p:sldId id="2" r:id="rId2"/>
  </p:sldIdLst>
</p:presentation>`;

      const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Target="slides/slide2.xml"/>
</Relationships>`;

      // Slide 1 has imageA (diagram) and imageB (illustration)
      const slide1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:pic>
      <p:nvPicPr><p:cNvPr name="Architecture Diagram"/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rIdImg1"/></p:blipFill>
      <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="3810000"/></a:xfrm></p:spPr>
    </p:pic>
    <p:pic>
      <p:nvPicPr><p:cNvPr name="Component Flow"/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rIdImg2"/></p:blipFill>
      <p:spPr><a:xfrm><a:off x="0" y="4000000"/><a:ext cx="5000000" cy="2000000"/></a:xfrm></p:spPr>
    </p:pic>
  </p:spTree></p:cSld></p:sld>`;

      const slide1Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
  <Relationship Id="rIdImg2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image2.png"/>
</Relationships>`;

      // Slide 2 has only text
      const slide2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:sp><p:txBody><a:p><a:r><a:t>Slide 2 Without Images</a:t></a:r></p:txBody></p:sp>
  </p:spTree></p:cSld></p:sld>`;

      const zip = zipSync({
        'ppt/presentation.xml': strToU8(presXml),
        'ppt/_rels/presentation.xml.rels': strToU8(presRels),
        'ppt/slides/slide1.xml': strToU8(slide1Xml),
        'ppt/slides/_rels/slide1.xml.rels': strToU8(slide1Rels),
        'ppt/slides/slide2.xml': strToU8(slide2Xml),
        'ppt/media/image1.png': Buffer.alloc(150000), // 150KB
        'ppt/media/image2.png': Buffer.alloc(200000), // 200KB
      });

      const parsed = parsePptxStructure(Buffer.from(zip));
      expect(parsed.slides[0].images.length).toBe(2);
      expect(parsed.slides[1].images.length).toBe(0);

      const { markdown } = await convertToMarkdown(Buffer.from(zip), 'pptx');
      // Slide 1 has markers for both images
      expect(markdown).toContain('<!-- image: image1.png (width: 500pt, height: 300pt, name: "Architecture Diagram") -->');
      expect(markdown).toContain('<!-- image: image2.png (width: 394pt, height: 157pt, name: "Component Flow") -->');

      // Slide 2 content is present but no image marker follows it
      const slide2Pos = markdown.indexOf('Slide 2 Without Images');
      const markdownAfterSlide2 = markdown.slice(slide2Pos);
      expect(markdownAfterSlide2).not.toContain('<!-- image:');
    });

    it('handles missing image relationships gracefully without failing extraction', () => {
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:grpSpPr/>
    <p:pic>
      <p:nvPicPr><p:cNvPr name="Broken Pic"/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rIdBroken"/></p:blipFill>
    </p:pic>
    <p:sp><p:txBody><a:p><a:r><a:t>Recoverable Slide Text</a:t></a:r></p:txBody></p:sp>
  </p:spTree></p:cSld></p:sld>`;

      // No .rels file at all!
      const zip = zipSync({
        'ppt/slides/slide1.xml': strToU8(slideXml),
      });

      const parsed = parsePptxStructure(Buffer.from(zip));
      expect(parsed.slides[0].rawText).toContain('Recoverable Slide Text');
      expect(parsed.slides[0].images.length).toBe(0);
    });
  });
});
//
