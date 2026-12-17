import { createCanvas } from '@napi-rs/canvas';

/** Builds scan-like page images and minimal PDFs for OCR tests. */

const LINES = [
  'Operating systems manage hardware resources for programs.',
  'A process is a program in execution with its own stack.',
  'Round robin scheduling gives each process a fixed quantum.',
  'Deadlock needs mutual exclusion and circular waiting.',
  'Virtual memory lets programs exceed physical memory.',
  'The page table maps logical addresses to frames.',
  'Semaphores support atomic wait and signal operations.',
  'Paging can suffer from internal fragmentation.',
  'The scheduler selects the next process to run.',
  'Interrupts transfer control to the operating system.',
  'Threads share the address space of their process.',
  'File systems organise data into named directories.',
];
export const SCAN_TEXT = LINES.join(' ');

/** A page of known text; angle in degrees, noise 0-100, shadow 0-1. */
export function scanCanvas({ angle = 0, noise = 0, shadow = 0, scale = 1, lines = LINES } = {}) {
  const width = Math.round(1240 * scale);
  const height = Math.round(1000 * scale);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate((angle * Math.PI) / 180);
  ctx.translate(-width / 2, -height / 2);
  ctx.fillStyle = '#111111';
  ctx.font = `${30 * scale}px sans-serif`;
  lines.forEach((line, i) => ctx.fillText(line, 170 * scale, (200 + i * 52) * scale));
  ctx.restore();
  if (shadow) {
    const g = ctx.createLinearGradient(0, 0, width, height);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${shadow})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);
  }
  if (noise) {
    const img = ctx.getImageData(0, 0, width, height);
    let seed = 7; // fixed, so every run sees the same noise
    for (let i = 0; i < img.data.length; i += 4) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const n = (seed / 0x7fffffff - 0.5) * 2 * noise;
      for (let k = 0; k < 3; k++) img.data[i + k] = img.data[i + k] * 0.85 + 20 + n;
    }
    ctx.putImageData(img, 0, 0);
  }
  return canvas;
}

/** Share of the expected words that were recognized. */
export function wordRecall(expected, actual) {
  const words = (s) => s.toLowerCase().match(/[a-z]{3,}/g) ?? [];
  const found = new Set(words(actual));
  const wanted = words(expected);
  return wanted.filter((w) => found.has(w)).length / wanted.length;
}

export function jpegImage(canvas) {
  return {
    width: canvas.width,
    height: canvas.height,
    dict: '/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
    bytes: canvas.toBuffer('image/jpeg', 85),
  };
}

/** One-bit stencil, the way many black-and-white scanners store pages. */
export function maskImage(canvas) {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  const stride = Math.ceil(width / 8);
  const bytes = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4] > 127) bytes[y * stride + (x >> 3)] |= 128 >> (x & 7);
    }
  }
  return { width, height, dict: '/ImageMask true /BitsPerComponent 1', bytes };
}

/** CCITT Group 4 (fax) image: "Virtual memory uses paging to extend physical memory". */
export const ccittImage = {
  width: 900,
  height: 160,
  dict: '/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 900 /Rows 160 /BlackIs1 true >>',
  bytes: Buffer.from(
    'JqByf///////IZ7IbLNZA8GLIGYMl9rkDA/71hf/1/tR8d6//+1/eiDfMhqzyGVxF4gvxDRxF4gvxAjCB/xBjiDHEGniDEyGPINPEMf2pKyUIQZdkJYIPIEWEwgwgyEsJhBhBkJCKAQ2GDYQ2IDCDCBkNFhBgg0z2SslYQaZ73r19P00wg9NMIPTX0wg09NMIfphD/4ma+v2t9qnEzWvW17VeNe15+/zhPiXMTBtHCxLmJg3PPP2/0cNo4VHDcTDzhOefnzc8+9cIQYL0n6adJumnQQbhC6/TpN08INpOgg/ToIP//9P009PTT0/1+wqfYW9PT9PT9r1+H/rp+vum/8afGsP/1/vX/j9et16T+vw1uHTY6T/pP2v/hf+P/+69g42D8L//71/5Dkf//+/8HwfkKR////+C////r7D2H4L//9r/4X///268MPDD8L//71/6JH/5sNn//8PNhl/RI/////88L///+18gv+Qaf+eF///a/+gv///3rw+H9Bf//vX/1/9kK/9pd/kbvZCuRXe0q21/bXtf9df90H+/vWoXdBhf9f//ev7XX/tL+147W1tK1tdbX+1//tYYX/Ya/sMJfasNJhqw0oYShhWGF/YYXj+DYl1Y/+K/j2mJdY4qOKY2P9j2v/kNf9r9r/aaam0pDX//9trav/DX4YW7W0Gmtpq2T/9k//3DCwwn/wwvwwugwsMIMIMLYQYThr/DXiIiIiIiIiIiI4iIjiIjiIj65BVfINj/XDShpa9ra6W2ra5BbBspxUV1tNbW011hhBhYiI/////////+QyQ3shtWQZ7IEl5DLHIHhmj/+FC/+q///j//////+QTiDR2QTiGjiC+ZAx2XxDU4hl+QxPIZXEXiC/ENHEXiC/ECMwQMIMIMi4QtggYQZCWEGEHkGLCDwmSsglhAyLYQYIPIEWEwgwgyEsJhBhBkJCKAQ2BmDZwgwg21wg9MJ+nptqnhNP00wg9NMIPTX07bS7jQ+4vpdNftb7VOJmtfPOjhdLRws+bnniYefPejhvnnnCfEuYmDaOFiXMTBueeft+DBIINpNt0DBJN06CDwg3TbrT6CDaT9NOk3TToINwhdfp6dtenp6fevrYXXT9NPT009P9f3Tul09f17t+PsIP/XT9fdN/pOtxWt+k9N16w9IR+vW69J/X/ja4///umD8L/x//3X/v///vwfkDBH///v//X///qw/Bf///1/////26DD8L///7df82GU+bDZ///D+iR/+bDZ////X///tSDH/PC////tf/T///3oP5Dugv///3r7SshXm99kK/traX3kR37h1/9kK/9pd/vug1fdB//+9Bfddf90H+/vX2tpJX2l9ra/Ha9pa/9pf2vH7DCTDVJvYa+wwsMJfsNLYawwv+w1/YYS/g44qm4OK9jivaj4pj/4r+Pa9ppfa+SFm0v2tqQ1/2v2v2wwg0k22GvDXte7WGmr/w1+GFvuGEGEk24YXhhewvoMLDCDCf/DC/DC6xERERERHERxEREREREREf1X6r1X0kvIKlCGSBXT6r2mvqsRH////////gAgAg=',
    'base64'
  ),
};

/** pages: [{ image, box: [x, y, w, h] in points, text: [lines] }] on 595x842 pages. */
export function scanPdf(pages) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`,
  ];
  pages.forEach(({ image, box, text = [] }, i) => {
    const id = 3 + i * 3;
    const [x, y, w, h] = box ?? [0, 842 - (595 * image.height) / image.width, 595, (595 * image.height) / image.width];
    const native = text.length ? `\nBT /F1 10 Tf 40 820 Td (${text.join(') Tj 0 -13 Td (')}) Tj ET` : '';
    const content = `q ${w} 0 0 ${h} ${x} ${y} cm /Im Do Q${native}`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${id + 1} 0 R /Resources << /XObject << /Im ${id + 2} 0 R >> /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      Buffer.concat([
        Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ${image.dict} /Length ${image.bytes.length} >>\nstream\n`),
        image.bytes,
        Buffer.from('\nendstream'),
      ])
    );
  });
  const parts = [Buffer.from('%PDF-1.5\n')];
  let length = parts[0].length;
  const offsets = objects.map((body, i) => {
    const part = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(body), Buffer.from('\nendobj\n')]);
    const offset = length;
    parts.push(part);
    length += part.length;
    return offset;
  });
  parts.push(Buffer.from(
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`
  ));
  return Buffer.concat(parts);
}
//
