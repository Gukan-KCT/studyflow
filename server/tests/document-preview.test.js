import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { zipSync, strToU8 } from 'fflate';
import { issueSessionToken, COOKIE_NAME } from '../src/middleware/auth.js';

process.env.NODE_ENV = 'test';

// A 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = (list) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;

/**
 * A small deck shaped like PowerPoint's own files: a theme, a master with a
 * logo and text styles, a layout that places the title, and two slides (the
 * first with a title placeholder that has no position of its own, a text box,
 * a picture and a table; the second hides the master's artwork).
 */
function buildDeck() {
  const theme = `<a:theme ${NS} name="T"><a:themeElements><a:clrScheme name="c"><a:dk1><a:srgbClr val="111111"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1E2761"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2><a:accent1><a:srgbClr val="F96167"/></a:accent1></a:clrScheme><a:fontScheme name="f"><a:majorFont><a:latin typeface="Cambria"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;
  const master = `<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="lt2"/></a:solidFill></p:bgPr></p:bg><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm></p:spPr></p:sp>
    <p:pic><p:nvPicPr><p:cNvPr id="3" name="Logo" descr="School logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdLogo"/></p:blipFill><p:spPr><a:xfrm><a:off x="9144000" y="6096000"/><a:ext cx="914400" cy="457200"/></a:xfrm></p:spPr></p:pic>
  </p:spTree></p:cSld><p:txStyles><p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4000" b="1"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:buChar char="•"/><a:defRPr sz="2000"/></a:lvl1pPr></p:bodyStyle><p:otherStyle/></p:txStyles></p:sldMaster>`;
  const layout = `<p:sldLayout ${NS}><p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="457200"/><a:ext cx="9144000" cy="914400"/></a:xfrm></p:spPr></p:sp>
  </p:spTree></p:cSld></p:sldLayout>`;
  const slide1 = `<p:sld ${NS}><p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>Memory &amp; tools</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="3" name="Box"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="1828800"/><a:ext cx="4572000" cy="914400"/></a:xfrm><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US" sz="1800" i="1"/><a:t>&lt;script&gt;alert(1)&lt;/script&gt;</a:t></a:r></a:p></p:txBody></p:sp>
    <p:pic><p:nvPicPr><p:cNvPr id="4" name="Diagram" descr="Agent loop diagram"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill><p:spPr><a:xfrm><a:off x="6400800" y="1828800"/><a:ext cx="2743200" cy="1828800"/></a:xfrm></p:spPr></p:pic>
    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="914400" y="4114800"/><a:ext cx="4572000" cy="740664"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="2286000"/><a:gridCol w="2286000"/></a:tblGrid><a:tr h="370332"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Term</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Meaning</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>
    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="6400800" y="4114800"/><a:ext cx="2743200" cy="1371600"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/></a:graphic></p:graphicFrame>
  </p:spTree></p:cSld></p:sld>`;
  const slide2 = `<p:sld ${NS} showMasterSp="0"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="000000"/></a:solidFill></p:bgPr></p:bg><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="9144000" cy="4572000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>First point</a:t></a:r></a:p><a:p><a:pPr><a:buNone/></a:pPr><a:r><a:t>No bullet</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld></p:sld>`;
  const pres = `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`;
  return Buffer.from(zipSync({
    'ppt/presentation.xml': strToU8(pres),
    'ppt/_rels/presentation.xml.rels': strToU8(rels([['rId1', 'theme', 'theme/theme1.xml'], ['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'slide', 'slides/slide2.xml']])),
    'ppt/theme/theme1.xml': strToU8(theme),
    'ppt/slideMasters/slideMaster1.xml': strToU8(master),
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': strToU8(rels([['rIdLogo', 'image', '../media/logo.png'], ['rIdT', 'theme', '../theme/theme1.xml']])),
    'ppt/slideLayouts/slideLayout1.xml': strToU8(layout),
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': strToU8(rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']])),
    'ppt/slides/slide1.xml': strToU8(slide1),
    'ppt/slides/_rels/slide1.xml.rels': strToU8(rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rIdImg', 'image', '../media/image1.png']])),
    'ppt/slides/slide2.xml': strToU8(slide2),
    'ppt/slides/_rels/slide2.xml.rels': strToU8(rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']])),
    'ppt/media/image1.png': PNG,
    'ppt/media/logo.png': PNG,
  }));
}

function buildDocx() {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const body = `<w:document ${W}><w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Normalisation</w:t></w:r></w:p>
    <w:p><w:r><w:t>&lt;script&gt;alert(1)&lt;/script&gt; Third normal form removes transitive dependencies.</w:t></w:r></w:p>
    <w:p><w:hyperlink r:id="rIdBad"><w:r><w:t>bad link</w:t></w:r></w:hyperlink> <w:hyperlink r:id="rIdGood"><w:r><w:t>good link</w:t></w:r></w:hyperlink></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Key</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Attribute</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
  </w:body></w:document>`;
  const styles = `<w:styles ${W}><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`;
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8(rels([['rId1', 'officeDocument', 'word/document.xml']])),
    'word/document.xml': strToU8(body),
    'word/styles.xml': strToU8(styles),
    'word/_rels/document.xml.rels': strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdS" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rIdBad" Type="${REL}/hyperlink" Target="javascript:alert(1)" TargetMode="External"/><Relationship Id="rIdGood" Type="${REL}/hyperlink" Target="https://example.com/notes" TargetMode="External"/></Relationships>`),
  }));
}

const user1 = { id: '00000000-0000-0000-0000-000000000001', email: 'alice@example.com' };
const user2 = { id: '00000000-0000-0000-0000-000000000002', email: 'bob@example.com' };
const doc = (id, ext, mimeType, extra = {}) => ({ id, userId: user1.id, title: `Doc ${ext}`, originalFilename: `notes.${ext}`, fileExt: ext, mimeType, storageKey: `k-${id}`, status: 'READY', ...extra });
const DOCS = {
  pptx: doc('11111111-1111-1111-1111-111111111111', 'pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'),
  docx: doc('22222222-2222-2222-2222-222222222222', 'docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
  pdf: doc('33333333-3333-3333-3333-333333333333', 'pdf', 'application/pdf'),
  txt: doc('44444444-4444-4444-4444-444444444444', 'txt', 'text/plain'),
  broken: doc('55555555-5555-5555-5555-555555555555', 'pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'),
};
const FILES = {
  [DOCS.pptx.storageKey]: buildDeck(),
  [DOCS.docx.storageKey]: buildDocx(),
  [DOCS.pdf.storageKey]: Buffer.from('%PDF-1.4 0123456789 the rest of the file %%EOF'),
  [DOCS.txt.storageKey]: Buffer.from('plain notes'),
  [DOCS.broken.storageKey]: Buffer.from('not a zip at all'),
};

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: { findUnique: vi.fn(async ({ where }) => [user1, user2].find((u) => u.id === where.id) ?? null) },
    document: { findUnique: vi.fn(async ({ where }) => Object.values(DOCS).find((d) => d.id === where.id) ?? null) },
  },
}));

const storageGet = vi.fn(async (key) => {
  if (!FILES[key]) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  return FILES[key];
});
vi.mock('../src/services/storage.js', () => ({
  storage: { get: (key) => storageGet(key), put: vi.fn(), delete: vi.fn() },
  generateStorageKey: vi.fn(),
}));

const { createApp } = await import('../src/app.js');
const { clearPreviewCache } = await import('../src/services/preview/index.js');
const { parseByteRange } = await import('../src/routes/documents.js');
const app = createApp();
const alice = `${COOKIE_NAME}=${issueSessionToken(user1)}`;
const bob = `${COOKIE_NAME}=${issueSessionToken(user2)}`;
const get = (path, cookie = alice) => request(app).get(`/api${path}`).set('Cookie', cookie);

beforeEach(() => {
  clearPreviewCache();
  storageGet.mockClear();
});

describe('Original document preview', () => {
  it('tells the viewer how each format is shown', async () => {
    expect((await get(`/documents/${DOCS.pptx.id}/preview`)).body).toEqual({ kind: 'slides', slideCount: 2, width: 1280, height: 720 });
    expect((await get(`/documents/${DOCS.docx.id}/preview`)).body).toEqual({ kind: 'docx' });
    expect((await get(`/documents/${DOCS.pdf.id}/preview`)).body).toEqual({ kind: 'pdf' });
    expect((await get(`/documents/${DOCS.txt.id}/preview`)).body).toEqual({ kind: 'text' });
  });

  it('a deck that cannot be read offers the download instead of failing', async () => {
    const res = await get(`/documents/${DOCS.broken.id}/preview`);
    expect(res.status).toBe(200);
    expect(res.body.kind).toBe('none');
    expect(res.body.reason).toMatch(/can't be previewed here\. Download it/);
    expect((await get(`/documents/${DOCS.broken.id}/preview/slides/1`)).status).toBe(422);
  });

  it('draws a slide as it looks: layout position, theme colours and fonts, pictures, tables and master artwork', async () => {
    const res = await get(`/documents/${DOCS.pptx.id}/preview/slides/1`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    const html = res.text;
    expect(html).toContain('width:1280px;height:720px');
    // Title placeholder without its own position sits where the layout puts it
    expect(html).toMatch(/left:96px;top:48px;width:960px;height:96px;[^"]*"><div class="t"[^>]*><p style="text-align:center;/);
    expect(html).toContain('Memory &amp; tools');
    expect(html).toMatch(/font-family:'Cambria', [^;]*;font-weight:700;[^"]*color:rgb\(30,39,97\)/); // master title style + theme
    expect(html).toContain('background:rgb(249,97,103)'); // accent1 fill
    expect(html).toContain('background:rgb(238,238,238)'); // master background (lt2)
    expect(html).toMatch(/<img alt="Agent loop diagram" src="data:image\/png;base64,/);
    expect(html).toMatch(/<img alt="School logo" src="data:image\/png;base64,/); // master artwork
    expect(html).toMatch(/<table>.*Term.*Meaning.*<\/table>/s);
    expect(html).toContain('Chart (open the original file to see it)');
  });

  it('never lets slide text become markup', async () => {
    const html = (await get(`/documents/${DOCS.pptx.id}/preview/slides/1`)).text;
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('honours a slide that hides the master artwork, its own background and bullets', async () => {
    const html = (await get(`/documents/${DOCS.pptx.id}/preview/slides/2`)).text;
    expect(html).not.toContain('School logo');
    expect(html).toContain('background:rgb(0,0,0)');
    expect(html).toMatch(/•<\/span><span[^>]*>First point/);
    expect(html).not.toMatch(/•<\/span><span[^>]*>No bullet/);
  });

  it('reads the deck once for several slides', async () => {
    await get(`/documents/${DOCS.pptx.id}/preview`);
    await get(`/documents/${DOCS.pptx.id}/preview/slides/1`);
    await get(`/documents/${DOCS.pptx.id}/preview/slides/2`);
    expect(storageGet).toHaveBeenCalledTimes(1);
  });

  it('serves preview pages so they cannot run scripts, even opened directly', async () => {
    for (const path of [`/documents/${DOCS.pptx.id}/preview/slides/1`, `/documents/${DOCS.docx.id}/preview/docx`]) {
      const res = await get(path);
      expect(res.headers['content-security-policy']).toMatch(/default-src 'none'/);
      expect(res.headers['content-security-policy']).toMatch(/\bsandbox\b/);
      expect(res.headers['content-security-policy']).not.toMatch(/allow-scripts|allow-same-origin/);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    }
  });

  it('rejects slide numbers outside the deck', async () => {
    expect((await get(`/documents/${DOCS.pptx.id}/preview/slides/3`)).status).toBe(404);
    expect((await get(`/documents/${DOCS.pptx.id}/preview/slides/0`)).status).toBe(400);
    expect((await get(`/documents/${DOCS.pptx.id}/preview/slides/abc`)).status).toBe(400);
    expect((await get(`/documents/${DOCS.docx.id}/preview/slides/1`)).status).toBe(400);
  });

  it('shows a Word document as a page, with only safe links', async () => {
    const res = await get(`/documents/${DOCS.docx.id}/preview/docx`);
    expect(res.status).toBe(200);
    const html = res.text;
    expect(html).toContain('<main class="page">');
    expect(html).toMatch(/<h1>Normalisation<\/h1>/);
    expect(html).toContain('Third normal form removes transitive dependencies.');
    expect(html).toMatch(/<table>.*Key.*Attribute.*<\/table>/s);
    expect(html).not.toContain('<script');
    expect(html).not.toMatch(/javascript:/i);
    expect(html).toContain('<a>bad link</a>');
    expect(html).toContain('href="https://example.com/notes" target="_blank" rel="noopener noreferrer"');
  });

  it('only the owner can see a preview or the file', async () => {
    for (const path of [`/documents/${DOCS.pptx.id}/preview`, `/documents/${DOCS.pptx.id}/preview/slides/1`, `/documents/${DOCS.docx.id}/preview/docx`, `/documents/${DOCS.pdf.id}/file`]) {
      expect((await get(path, bob)).status).toBe(404);
      expect((await request(app).get(`/api${path}`)).status).toBe(401);
    }
    expect(storageGet).not.toHaveBeenCalled();
  });
});

describe('Original file download', () => {
  const size = FILES[DOCS.pdf.storageKey].length;

  it('answers byte ranges so a PDF is read in pieces', async () => {
    const res = await get(`/documents/${DOCS.pdf.id}/file`).set('Range', 'bytes=0-7').buffer(true).parse((r, cb) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(res.status).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes 0-7/${size}`);
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.body.toString()).toBe('%PDF-1.4');
    expect((await get(`/documents/${DOCS.pdf.id}/file`).set('Range', `bytes=${size + 5}-`)).status).toBe(416);
  });

  it('opens inline by default and saves with ?download=1', async () => {
    const open = await get(`/documents/${DOCS.pdf.id}/file`);
    expect(open.status).toBe(200);
    expect(open.headers['content-disposition']).toMatch(/^inline; filename\*=UTF-8''notes\.pdf/);
    expect(Number(open.headers['content-length'])).toBe(size);
    expect((await get(`/documents/${DOCS.pdf.id}/file?download=1`)).headers['content-disposition']).toMatch(/^attachment;/);
  });

  it('parses the ranges PDF readers send', () => {
    expect(parseByteRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange('bytes=900-', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseByteRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseByteRange('bytes=990-2000', 1000)).toEqual({ start: 990, end: 999 });
    expect(parseByteRange('bytes=0-1,5-9', 1000)).toBeNull(); // several ranges: the whole file
    expect(parseByteRange('bytes=1000-', 1000)).toEqual({ unsatisfiable: true });
  });
});
