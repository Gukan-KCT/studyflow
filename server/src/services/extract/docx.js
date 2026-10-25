import mammoth from 'mammoth';

/** DOCX has no reliable page boundaries — extract as a single flow of paragraphs. */
export async function extractDocx(buffer) {
  const { value } = await mammoth.extractRawText({ buffer });
  const text = String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { pages: null, pageCount: null, text };
}
