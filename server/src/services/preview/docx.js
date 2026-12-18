import mammoth from 'mammoth';

/**
 * A Word document as a page to read: its headings, paragraphs, lists, tables,
 * links and pictures in their order, on a page-sized sheet. Word's exact page
 * breaks, fonts and colours are not reproduced (that would need Word itself),
 * so the download stays one click away in the viewer.
 *
 * Mammoth writes only plain elements and escapes the document's text; links that
 * are not http(s), mailto or in-page anchors are dropped, and the page is shown
 * in a frame that cannot run scripts.
 */

const WEB_IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/svg+xml']);

const STYLE_MAP = [
  "p[style-name='Title'] => h1.title:fresh",
  "p[style-name='Subtitle'] => p.subtitle:fresh",
  "p[style-name='Heading 1'] => h1:fresh",
  "p[style-name='Heading 2'] => h2:fresh",
  "p[style-name='Heading 3'] => h3:fresh",
  "p[style-name='Heading 4'] => h4:fresh",
  "p[style-name='Quote'] => blockquote:fresh",
  "p[style-name='Intense Quote'] => blockquote:fresh",
  "p[style-name='Code'] => pre:separator('\\n')",
  "p[style-name='Source Code'] => pre:separator('\\n')",
  "r[style-name='Code Char'] => code",
  'u => u',
  'strike => s',
];

const PAGE_CSS = `
html{background:#e2e8f0}
body{margin:0;padding:24px 12px;font:16px/1.55 Calibri,Carlito,'Segoe UI',Arial,sans-serif;color:#111827}
.page{box-sizing:border-box;max-width:816px;min-height:1056px;margin:0 auto;padding:72px 84px;background:#fff;box-shadow:0 1px 3px rgba(15,23,42,.2),0 8px 24px rgba(15,23,42,.08);overflow-wrap:break-word}
@media (max-width:640px){.page{padding:32px 20px;min-height:0}}
h1,h2,h3,h4{font-family:'Calibri Light',Calibri,Carlito,'Segoe UI',Arial,sans-serif;color:#1f3864;line-height:1.25;margin:1.2em 0 .4em}
h1{font-size:28px}h1.title{font-size:36px;color:#111827;margin-top:0}h2{font-size:22px;color:#2f5496}h3{font-size:18px;color:#1f3864}h4{font-size:16px;font-style:italic;color:#2f5496}
p{margin:0 0 .6em}p.subtitle{font-size:18px;color:#595959;margin-top:-.4em}
ul,ol{margin:0 0 .6em;padding-left:2em}li{margin:.15em 0}
table{border-collapse:collapse;margin:.8em 0;max-width:100%}
td,th{border:1px solid #9ca3af;padding:4px 8px;vertical-align:top}th{background:#f3f4f6}
td p:last-child,th p:last-child{margin-bottom:0}
img{max-width:100%;height:auto}
blockquote{margin:.8em 0;padding:.2em 1em;border-left:3px solid #cbd5e1;color:#374151;font-style:italic}
pre,code{font-family:Consolas,'Courier New',monospace;font-size:.9em}
pre{background:#f8fafc;border:1px solid #e2e8f0;padding:8px 12px;white-space:pre-wrap}
a{color:#1d4ed8}
.empty{color:#64748b;font-style:italic}`;

/** Keeps only links a reader can follow safely. */
export function cleanLinks(html) {
  return html.replace(/<a\b([^>]*)>/gi, (tag, attrs) => {
    const href = /\bhref="([^"]*)"/i.exec(attrs)?.[1];
    const id = /\bid="([^"]*)"/i.exec(attrs)?.[1];
    const keep = href && /^(https?:|mailto:|#)/i.test(href.trim().replace(/&amp;/g, '&'));
    return `<a${id ? ` id="${id}"` : ''}${keep ? ` href="${href}"${href.startsWith('#') ? '' : ' target="_blank" rel="noopener noreferrer"'}` : ''}>`;
  });
}

/** The document as a complete HTML page. */
export async function renderDocx(buffer) {
  const { value } = await mammoth.convertToHtml({ buffer }, {
    styleMap: STYLE_MAP,
    convertImage: mammoth.images.imgElement(async (image) => {
      if (!WEB_IMAGES.has(image.contentType)) return { src: '', alt: 'Picture in a format browsers cannot show' };
      return { src: `data:${image.contentType};base64,${await image.read('base64')}` };
    }),
  });
  const body = cleanLinks(value).replace(/<img src=""[^>]*>/g, '');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${PAGE_CSS}</style></head>`
    + `<body><main class="page">${body.trim() || '<p class="empty">This document has no text or pictures to show.</p>'}</main></body></html>`;
}
