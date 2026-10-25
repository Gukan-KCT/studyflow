import { unzipSync, strFromU8 } from 'fflate';

function decodeXmlEntities(input) {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * PPTX = zip of XML. Slides are ppt/slides/slideN.xml; text lives in <a:t> runs.
 * Page metadata = slide numbers, in deck order.
 */
export function extractPptx(buffer) {
  const files = unzipSync(new Uint8Array(buffer));
  const slideNames = Object.keys(files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  slideNames.sort((a, b) => {
    const na = Number(a.match(/slide(\d+)\.xml$/)[1]);
    const nb = Number(b.match(/slide(\d+)\.xml$/)[1]);
    return na - nb;
  });
  if (slideNames.length === 0) {
    throw new Error('No slides found in the PowerPoint file — it may be corrupt or use an unsupported format');
  }
  const pages = slideNames.map((name, i) => {
    const xml = strFromU8(files[name]);
    const runs = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => decodeXmlEntities(m[1]));
    return { page: i + 1, text: runs.join('\n').trim() };
  });
  return { pages, pageCount: pages.length };
}
