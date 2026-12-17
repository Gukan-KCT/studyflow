import mammoth from 'mammoth';

/**
 * Standard DOCX extractor.
 * Uses mammoth with style mappings to extract text while preserving structure,
 * lists, tables, and detecting embedded media metadata.
 */
export async function extractDocx(buffer) {
  let imageCount = 0;
  const images = [];

  const options = {
    buffer,
    styleMap: [
      "p[style-name='Title'] => h1:fresh",
      "p[style-name='Heading 1'] => h1:fresh",
      "p[style-name='Heading 2'] => h2:fresh",
      "p[style-name='Heading 3'] => h3:fresh",
      "p[style-name='Heading 4'] => h4:fresh",
      "p[style-name='Subtitle'] => p.subtitle:fresh",
      "p[style-name='Code'] => pre > code:fresh",
      "p[style-name='Source Code'] => pre > code:fresh",
      "r[style-name='Code Char'] => code",
    ],
    convertImage: mammoth.images.imgElement((element) => {
      imageCount++;
      return element.read('base64').then((base64) => {
        images.push(Buffer.from(base64, 'base64'));
        // Return a lightweight structural marker instead of giant base64 data
        return {
          src: `docx_media_image_${imageCount}.${element.contentType.split('/')[1] || 'png'}`,
          alt: `Figure ${imageCount}`,
        };
      });
    }),
  };

  // Convert to HTML to preserve tables and headings
  const { value: htmlValue } = await mammoth.convertToHtml({ buffer }, options);

  // Also get clean raw text
  const { value: rawValue } = await mammoth.extractRawText({ buffer });
  const cleanRawText = String(rawValue ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const tableCount = (htmlValue.match(/<table/g) || []).length;

  return {
    pages: null,
    pageCount: null,
    text: cleanRawText,
    images,
    metadata: {
      imageCount,
      tableCount,
      hasStructure: htmlValue.includes('<h1') || htmlValue.includes('<table'),
    },
  };
}
//
