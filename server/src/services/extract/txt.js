/** Plain text: UTF-8 (BOM tolerated). No page metadata. */
export function extractTxt(buffer) {
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { pages: null, pageCount: null, text };
}
//
