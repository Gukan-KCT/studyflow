#!/usr/bin/env node
/**
 * Dev fixture generator: builds valid PDF / DOCX / PPTX / TXT samples used to
 * verify upload + extraction end-to-end. Writes to <root>/.fixtures (gitignored
 * via .local-pg style — add to .gitignore).
 */
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, '.fixtures');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const PAGE_LINES = (n) => [
  `Page ${n} of Biology 101 lecture notes.`,
  'The mitochondria is the powerhouse of the cell and produces ATP through cellular respiration.',
  `Photosynthesis converts light energy into chemical energy stored in glucose. Page ${n} continues.`,
  'DNA carries genetic information using the four nucleotide bases: adenine, thymine, cytosine, and guanine.',
];

/* ── Minimal but valid multi-page PDF with computed xref offsets ─────────── */
function makePdf(pageCount) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const objects = [];

  const kids = [];
  for (let i = 0; i < pageCount; i++) kids.push(`${4 + i * 2} 0 R`);
  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>\nendobj\n`);
  objects.push(`3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);
  for (let i = 0; i < pageCount; i++) {
    const pageObj = 4 + i * 2;
    const contentObj = 5 + i * 2;
    objects.push(
      `${pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
        `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObj} 0 R >>\nendobj\n`
    );
    const lines = PAGE_LINES(i + 1);
    const content =
      `BT /F1 12 Tf 72 720 Td\n` +
      lines.map((l, li) => `${li > 0 ? '0 -24 Td ' : ''}(${esc(l)}) Tj`).join('\n') +
      `\nET`;
    objects.push(
      `${contentObj} 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`
    );
  }

  let body = '%PDF-1.4\n';
  const offsets = [];
  for (const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefStart = body.length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, '0')} 00000 n \n`;
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(body + xref + trailer, 'latin1');
}

/* ── Minimal DOCX ────────────────────────────────────────────────────────── */
function makeDocx() {
  const paragraphs = [
    'Chapter 1: Cell Biology',
    'Cells are the basic structural and functional units of life. Prokaryotes lack a nucleus while eukaryotes contain membrane-bound organelles.',
    'The cell membrane is a phospholipid bilayer that controls what enters and exits the cell.',
    'Chapter 2: Genetics',
    'Gregor Mendel discovered the laws of inheritance through pea plant experiments in the 1860s.',
    'Mitosis produces two identical daughter cells, while meiosis produces four genetically unique gametes.',
  ]
    .map((t) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`)
    .join('');
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:sectPr/></w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  return zipSync({
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rels),
    'word/document.xml': strToU8(documentXml),
  });
}

/* ── Minimal PPTX (slides only — enough for the extractor) ───────────────── */
function makePptx() {
  const slide = (lines) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:grpSpPr/><p:sp><p:txBody><a:bodyPr/><a:p>${lines
      .map((l) => `<a:r><a:t>${l}</a:t></a:r>`)
      .join('')}<a:endParaRPr/></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const slides = {
    'ppt/slides/slide1.xml': slide([
      'World War II: Overview',
      'The war began in 1939 when Germany invaded Poland and ended in 1945.',
    ]),
    'ppt/slides/slide2.xml': slide([
      'Key Battles',
      'Stalingrad marked the turning point on the Eastern Front in 1943.',
      'D-Day, the Normandy landings, opened the Western Front in June 1944.',
    ]),
    'ppt/slides/slide3.xml': slide([
      'Aftermath',
      'The United Nations was founded in 1945 to prevent future global conflicts.',
    ]),
  };
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`
    ),
    ...Object.fromEntries(Object.entries(slides).map(([k, v]) => [k, strToU8(v)])),
  });
}

writeFileSync(path.join(outDir, 'biology-notes.pdf'), makePdf(3));
writeFileSync(path.join(outDir, 'cell-biology.docx'), makeDocx());
writeFileSync(path.join(outDir, 'world-war-ii.pptx'), makePptx());
writeFileSync(
  path.join(outDir, 'study-tips.txt'),
  [
    'Effective Study Strategies',
    '',
    'Spaced repetition: reviewing material at increasing intervals dramatically improves long-term retention compared to cramming.',
    'Active recall: testing yourself forces retrieval practice, which strengthens memory more than re-reading notes.',
    'Interleaving: mixing different topics or problem types in a single study session improves discrimination between concepts.',
  ].join('\n')
);
console.log(`fixtures written to ${outDir}`);
//
