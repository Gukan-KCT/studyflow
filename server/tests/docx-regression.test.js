import { describe, it, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { extractDocx } from '../src/services/extract/docx.js';
import { convertToMarkdown } from '../src/services/markdown.js';

/**
 * Builds a syntactically valid in-memory DOCX buffer for deterministic unit and regression testing.
 * Independent of any developer-local filesystem paths.
 */
function buildDocxBuffer({ documentXml, numberingXml = null, stylesXml = null, relsXml = null, mediaFiles = {} }) {
  const defaultStyles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="Heading 2"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="Heading 3"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading4"><w:name w:val="Heading 4"/></w:style>
  <w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/></w:style>
  <w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/></w:style>
</w:styles>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  ${numberingXml ? '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' : ''}
</Types>`;

  const defaultRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const files = {
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(defaultRels),
    'word/document.xml': strToU8(documentXml),
    'word/styles.xml': strToU8(stylesXml || defaultStyles),
  };

  if (numberingXml) {
    files['word/numbering.xml'] = strToU8(numberingXml);
  }

  if (relsXml) {
    files['word/_rels/document.xml.rels'] = strToU8(relsXml);
  }

  for (const [path, data] of Object.entries(mediaFiles)) {
    files[path] = data instanceof Uint8Array ? data : strToU8(data);
  }

  return Buffer.from(zipSync(files));
}

// 1x1 dummy PNG bytes
const DUMMY_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d440000000049454e44ae426082',
  'hex'
);

describe('Phase 2A — DOCX Extraction Comprehensive Regression Suite', () => {
  /* ──────────────────────────────────────────────────────────────────────────
   * 1. Headings and Hierarchy Mapping
   * ────────────────────────────────────────────────────────────────────────── */
  describe('1. Headings and Hierarchy Mapping', () => {
    it('maps Title, Heading 1, 2, 3, and 4 to correct ATX markdown levels', async () => {
      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Advanced Operating Systems</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Module 1: Concurrency</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Section 1.1: Semaphores</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr><w:r><w:t>Subsection 1.1.1: Binary Semaphores</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading4"/></w:pPr><w:r><w:t>Topic: POSIX Implementation</w:t></w:r></w:p>
  </w:body>
</w:document>`;

      const buffer = buildDocxBuffer({ documentXml: docXml });
      const { markdown, diagnostics } = await convertToMarkdown(buffer, 'docx');

      expect(markdown).toContain('# Advanced Operating Systems');
      expect(markdown).toContain('# Module 1: Concurrency');
      expect(markdown).toContain('## Section 1.1: Semaphores');
      expect(markdown).toContain('### Subsection 1.1.1: Binary Semaphores');
      expect(markdown).toContain('#### Topic: POSIX Implementation');
      expect(diagnostics.headings).toBe(5);
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 2. Paragraphs and Separation
   * ────────────────────────────────────────────────────────────────────────── */
  describe('2. Paragraphs and Separation', () => {
    it('separates distinct paragraphs with double newlines and normalizes spacing', async () => {
      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>First paragraph explaining the core theoretical model.</w:t></w:r></w:p>
    <w:p><w:r><w:t>Second paragraph diving into empirical performance evaluations.</w:t></w:r></w:p>
  </w:body>
</w:document>`;

      const buffer = buildDocxBuffer({ documentXml: docXml });
      const { markdown } = await convertToMarkdown(buffer, 'docx');

      expect(markdown).toBe(
        'First paragraph explaining the core theoretical model.\n\nSecond paragraph diving into empirical performance evaluations.'
      );

      const extracted = await extractDocx(buffer);
      expect(extracted.text).toContain('First paragraph explaining the core theoretical model.');
      expect(extracted.text).toContain('Second paragraph diving into empirical performance evaluations.');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 3. Bold and Italic Styling
   * ────────────────────────────────────────────────────────────────────────── */
  describe('3. Bold and Italic Styling', () => {
    it('preserves bold, italic, and combined styling within runs', async () => {
      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>This has </w:t></w:r>
      <w:r><w:rPr><w:b/></w:rPr><w:t>strong emphasis</w:t></w:r>
      <w:r><w:t>, </w:t></w:r>
      <w:r><w:rPr><w:i/></w:rPr><w:t>slanted italics</w:t></w:r>
      <w:r><w:t>, and </w:t></w:r>
      <w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>both styles combined</w:t></w:r>
      <w:r><w:t>.</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`;

      const buffer = buildDocxBuffer({ documentXml: docXml });
      const { markdown } = await convertToMarkdown(buffer, 'docx');

      expect(markdown).toContain('**strong emphasis**');
      expect(markdown).toContain('*slanted italics*');
      expect(markdown).toMatch(/(\*\*\*both styles combined\*\*\*|\*\*_both styles combined_\*\*|\*_\*both styles combined\*_\*)/);
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 4. Bullet Lists
   * ────────────────────────────────────────────────────────────────────────── */
  describe('4. Bullet Lists', () => {
    it('converts unordered list items into standard markdown bullet items', async () => {
      const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
</w:numbering>`;

      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Key requirements:</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Mutual exclusion</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Progress guarantee</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Bounded waiting</w:t></w:r></w:p>
  </w:body>
</w:document>`;

      const buffer = buildDocxBuffer({ documentXml: docXml, numberingXml });
      const { markdown } = await convertToMarkdown(buffer, 'docx');

      expect(markdown).toContain('- Mutual exclusion');
      expect(markdown).toContain('- Progress guarantee');
      expect(markdown).toContain('- Bounded waiting');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 5. Numbered / Ordered Lists
   * ────────────────────────────────────────────────────────────────────────── */
  describe('5. Numbered / Ordered Lists', () => {
    it('converts ordered list items sequentially into clean markdown list items', async () => {
      const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Fetch instruction</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Decode opcode</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Execute operands</w:t></w:r></w:p>
  </w:body>
</w:document>`;

      const buffer = buildDocxBuffer({ documentXml: docXml, numberingXml });
      const { markdown } = await convertToMarkdown(buffer, 'docx');

      expect(markdown).toContain('- Fetch instruction');
      expect(markdown).toContain('- Decode opcode');
      expect(markdown).toContain('- Execute operands');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 6. Tables with Headers and Empty Cells
   * ────────────────────────────────────────────────────────────────────────── */
  describe('6. Tables with Headers and Empty Cells', () => {
    it('constructs valid GFM pipe tables and preserves empty cells', async () => {
      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Algorithm</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Time Complexity</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Space Complexity</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Merge Sort</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>O(n log n)</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>O(n)</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Quick Sort</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>O(n log n) avg</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><!-- Empty cell --></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;

      const buffer = buildDocxBuffer({ documentXml: docXml });
      const { markdown } = await convertToMarkdown(buffer, 'docx');

      expect(markdown).toContain('| Algorithm | Time Complexity | Space Complexity |');
      expect(markdown).toContain('| --- | --- | --- |');
      expect(markdown).toContain('| Merge Sort | O(n log n) | O(n) |');
      // Empty cell in column 3 preserved
      expect(markdown).toContain('| Quick Sort | O(n log n) avg |  |');

      const extracted = await extractDocx(buffer);
      expect(extracted.metadata.tableCount).toBe(1);
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 7. Special Characters & XML Entities
   * ────────────────────────────────────────────────────────────────────────── */
  describe('7. Special Characters & XML Entities', () => {
    it('properly decodes XML entities and preserves mathematical symbols', async () => {
      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>Equations: x &lt; y &amp;&amp; y &gt; z &quot;quoted string&quot; &apos;single&apos; and 2 ≤ 5 × 10.</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`;

      const buffer = buildDocxBuffer({ documentXml: docXml });
      const { markdown } = await convertToMarkdown(buffer, 'docx');

      expect(markdown).toContain('x < y && y > z "quoted string" \'single\'');
      expect(markdown).toContain('2 ≤ 5 × 10');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 8. Code Blocks and Inline Code
   * ────────────────────────────────────────────────────────────────────────── */
  describe('8. Code Blocks and Inline Code', () => {
    it('formats preformatted code styles as fenced code blocks and inline code with backticks', async () => {
      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>Run the command </w:t></w:r>
      <w:r><w:rPr><w:rStyle w:val="CodeChar"/></w:rPr><w:t>npm test</w:t></w:r>
      <w:r><w:t> to verify.</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Code"/></w:pPr>
      <w:r><w:t>function solve() { return 42; }</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`;

      const buffer = buildDocxBuffer({ documentXml: docXml });
      const { markdown } = await convertToMarkdown(buffer, 'docx');

      expect(markdown).toContain('`npm test`');
      expect(markdown).toContain('```\nfunction solve() { return 42; }\n```');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 9. Embedded Image Markers
   * ────────────────────────────────────────────────────────────────────────── */
  describe('9. Embedded Image Markers', () => {
    it('transforms embedded drawing images into lightweight markers and avoids huge base64 strings', async () => {
      const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
</Relationships>`;

      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    <w:p><w:r><w:t>Architecture overview diagram:</w:t></w:r></w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <a:graphic>
              <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                <pic:pic>
                  <pic:blipFill>
                    <a:blip r:embed="rId2"/>
                  </pic:blipFill>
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
        mediaFiles: { 'word/media/image1.png': DUMMY_PNG_BYTES },
      });

      const { markdown, diagnostics } = await convertToMarkdown(buffer, 'docx');

      expect(markdown).toContain('<!-- image: docx_media_image_1.png (Figure 1) -->');
      expect(markdown).not.toContain('data:image/png;base64');
      expect(diagnostics.imageCount).toBe(1);

      const extracted = await extractDocx(buffer);
      expect(extracted.metadata.imageCount).toBe(1);
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 10. Empty Paragraphs Suppression
   * ────────────────────────────────────────────────────────────────────────── */
  describe('10. Empty Paragraphs Suppression', () => {
    it('collapses multiple blank paragraphs into clean double newlines without bloat', async () => {
      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Section Start</w:t></w:r></w:p>
    <w:p/>
    <w:p/>
    <w:p><w:r><w:t></w:t></w:r></w:p>
    <w:p/>
    <w:p><w:r><w:t>Section End</w:t></w:r></w:p>
  </w:body>
</w:document>`;

      const buffer = buildDocxBuffer({ documentXml: docXml });
      const { markdown } = await convertToMarkdown(buffer, 'docx');

      expect(markdown).toBe('Section Start\n\nSection End');
      expect(markdown).not.toContain('\n\n\n');
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 11. Document Ordering and Structural Flow
   * ────────────────────────────────────────────────────────────────────────── */
  describe('11. Document Ordering and Structural Flow', () => {
    it('preserves the strict sequential order of heterogeneous elements', async () => {
      const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
</w:numbering>`;

      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>1. Pipeline Overview</w:t></w:r></w:p>
    <w:p><w:r><w:t>The pipeline consists of three stages.</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Stage</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Role</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Map</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Transform</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Step A: Ingest</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Step B: Process</w:t></w:r></w:p>
    <w:p><w:r><w:t>Pipeline summary conclusion.</w:t></w:r></w:p>
  </w:body>
</w:document>`;

      const buffer = buildDocxBuffer({ documentXml: docXml, numberingXml });
      const { markdown } = await convertToMarkdown(buffer, 'docx');

      const idxHeading = markdown.indexOf('# 1. Pipeline Overview');
      const idxPara1 = markdown.indexOf('The pipeline consists of three stages.');
      const idxTable = markdown.indexOf('| Stage | Role |');
      const idxList = markdown.indexOf('- Step A: Ingest');
      const idxPara2 = markdown.indexOf('Pipeline summary conclusion.');

      expect(idxHeading).toBeGreaterThan(-1);
      expect(idxPara1).toBeGreaterThan(idxHeading);
      expect(idxTable).toBeGreaterThan(idxPara1);
      expect(idxList).toBeGreaterThan(idxTable);
      expect(idxPara2).toBeGreaterThan(idxList);
    });
  });

  /* ──────────────────────────────────────────────────────────────────────────
   * 12. Malformed Fallback and Safety
   * ────────────────────────────────────────────────────────────────────────── */
  describe('12. Malformed Fallback and Safety', () => {
    it('safely handles empty buffer in convertToMarkdown', async () => {
      const result = await convertToMarkdown(Buffer.alloc(0), 'docx');
      expect(result.markdown).toBe('');
      expect(result.diagnostics.headings).toBe(0);
      expect(result.pages).toEqual([]);
    });

    it('rejects corrupt non-zip buffer with descriptive error in extractDocx', async () => {
      const corruptBuffer = Buffer.from('NOT A VALID ZIP ARCHIVE CONTENT');
      await expect(extractDocx(corruptBuffer)).rejects.toThrow();
    });

    it('handles DOCX with empty body without crashing', async () => {
      const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body/>
</w:document>`;

      const buffer = buildDocxBuffer({ documentXml: docXml });
      const { markdown, diagnostics } = await convertToMarkdown(buffer, 'docx');

      expect(markdown).toBe('');
      expect(diagnostics.headings).toBe(0);

      const extracted = await extractDocx(buffer);
      expect(extracted.text).toBe('');
      expect(extracted.metadata.tableCount).toBe(0);
      expect(extracted.metadata.imageCount).toBe(0);
    });
  });
});
//
