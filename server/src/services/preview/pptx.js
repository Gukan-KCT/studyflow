import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';

/**
 * Shows a PowerPoint deck as its slides really look: every shape, text box,
 * picture, table and group at its own position and size, with the deck's
 * backgrounds, theme colours and fonts, and the layout's and master's
 * placeholders, bullets and decorations. One slide is drawn at a time, as a
 * small HTML page (shown in a sandboxed frame), so a large deck is never drawn
 * or sent whole.
 *
 * Not drawn: charts, SmartArt and embedded objects (labelled boxes stand in),
 * animations, and Windows-only picture formats (EMF/WMF).
 */

const EMU_PER_PX = 9525; // 914400 EMU per inch at 96 px per inch
const MAX_PART_BYTES = 20 * 1024 * 1024; // any one unpacked part
const MAX_XML_TOTAL = 80 * 1024 * 1024; // all slide XML together (a zip bomb stops here)
const MAX_MEDIA_BYTES = 15 * 1024 * 1024;
const WEB_IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' };

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  preserveOrder: true, // keeps the drawing order of shapes
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
});

/* ── Reading the XML tree (preserveOrder form) ─────────────────────────── */

const tagOf = (n) => (n ? Object.keys(n).find((k) => k !== ':@') : undefined);
const kids = (n) => (n && Array.isArray(n[tagOf(n)]) ? n[tagOf(n)] : []);
const attr = (n, a) => n?.[':@']?.[a];
const first = (n, t) => kids(n).find((k) => tagOf(k) === t) ?? null;
const all = (n, t) => kids(n).filter((k) => tagOf(k) === t);
const dig = (n, ...ts) => ts.reduce((c, t) => (c ? first(c, t) : null), n);
const textOf = (n) => kids(n).map((k) => (k['#text'] != null ? String(k['#text']) : '')).join('');
const num = (v, d = null) => (v == null || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

function rootOf(xml, tag) {
  if (!xml) return null;
  try {
    return parser.parse(xml).find((n) => tagOf(n) === tag) ?? null;
  } catch {
    return null;
  }
}

/* ── Escaping: everything taken from the file is text, never markup ────── */

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const decode = (s) => String(s)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, '&');
const px = (emu) => +(num(emu, 0) / EMU_PER_PX).toFixed(2);
const fontFace = (face) => (face ? `'${String(face).replace(/[^\w \-.]/g, '')}', ` : '');

/* ── The package ───────────────────────────────────────────────────────── */

function relsOf(files, part) {
  const relPath = `${path.posix.dirname(part)}/_rels/${path.posix.basename(part)}.rels`;
  const root = rootOf(files[relPath], 'Relationships');
  const map = new Map();
  for (const r of all(root, 'Relationship')) {
    if (attr(r, 'TargetMode') === 'External') continue;
    const target = String(attr(r, 'Target') ?? '').replace(/\\/g, '/');
    const resolved = target.startsWith('/') ? target.slice(1) : path.posix.normalize(`${path.posix.dirname(part)}/${target}`);
    map.set(attr(r, 'Id'), { type: String(attr(r, 'Type') ?? ''), target: resolved });
  }
  return map;
}
const relOfType = (rels, suffix) => [...rels.values()].find((r) => r.type.endsWith(suffix))?.target ?? null;

/**
 * Opens a deck: its XML only (pictures are read per slide, when shown).
 * Throws if the file is not a readable PowerPoint deck.
 */
export function openDeck(buffer) {
  const bytes = new Uint8Array(buffer);
  let total = 0;
  const raw = unzipSync(bytes, {
    filter: (f) => {
      if (!/\.(xml|rels)$/i.test(f.name) || f.originalSize > MAX_PART_BYTES) return false;
      total += f.originalSize;
      if (total > MAX_XML_TOTAL) throw new Error('This presentation is too large to preview');
      return true;
    },
  });
  const files = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, strFromU8(v)]));
  const pres = rootOf(files['ppt/presentation.xml'], 'p:presentation');
  if (!pres) throw new Error('Not a PowerPoint presentation');

  const presRels = relsOf(files, 'ppt/presentation.xml');
  const slides = all(dig(pres, 'p:sldIdLst'), 'p:sldId')
    .map((s) => presRels.get(attr(s, 'r:id'))?.target)
    .filter((t) => t && files[t]);
  if (slides.length === 0) throw new Error('No slides found in this presentation');

  const size = dig(pres, 'p:sldSz');
  const theme = readTheme(rootOf(files[relOfType(presRels, '/theme')] ?? files['ppt/theme/theme1.xml'], 'a:theme'));
  return { bytes, files, slides, width: px(attr(size, 'cx') ?? 12192000), height: px(attr(size, 'cy') ?? 6858000), theme, parts: new Map() };
}

/** Parsed parts, kept per deck so neighbouring slides share their layout and master. */
function part(deck, name) {
  if (!deck.parts.has(name)) {
    const xml = deck.files[name];
    const root = xml ? parser.parse(xml).find((n) => tagOf(n) && tagOf(n) !== '?xml') : null;
    deck.parts.set(name, { root, rels: relsOf(deck.files, name) });
  }
  return deck.parts.get(name);
}

/* ── Theme: colours and fonts ──────────────────────────────────────────── */

function readTheme(theme) {
  const scheme = dig(theme, 'a:themeElements', 'a:clrScheme');
  const colors = {};
  for (const c of kids(scheme)) {
    const name = tagOf(c)?.replace(/^a:/, '');
    const v = first(c, 'a:srgbClr') ? attr(first(c, 'a:srgbClr'), 'val') : attr(first(c, 'a:sysClr'), 'lastClr');
    if (name && v) colors[name] = String(v);
  }
  const fonts = dig(theme, 'a:themeElements', 'a:fontScheme');
  return {
    colors,
    major: attr(dig(fonts, 'a:majorFont', 'a:latin'), 'typeface') ?? 'Calibri Light',
    minor: attr(dig(fonts, 'a:minorFont', 'a:latin'), 'typeface') ?? 'Calibri',
  };
}

const SCHEME_ALIAS = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
const PRESET = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080', grey: '808080' };

function hexToRgb(hex) {
  const h = /^[0-9a-f]{6}$/i.test(hex) ? hex : '000000';
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function hslToRgb([h, s, l]) {
  if (s === 0) return [l, l, l].map((v) => Math.round(v * 255));
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    t = (t + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
}

/** A colour element (a:srgbClr, a:schemeClr, …) with its tint, shade and lum changes, as CSS. */
function colorOf(holder, theme) {
  if (!holder) return null;
  const el = ['a:srgbClr', 'a:schemeClr', 'a:sysClr', 'a:prstClr', 'a:scrgbClr'].map((t) => first(holder, t)).find(Boolean);
  if (!el) return null;
  const t = tagOf(el);
  let hex;
  if (t === 'a:srgbClr') hex = attr(el, 'val');
  else if (t === 'a:sysClr') hex = attr(el, 'lastClr') ?? '000000';
  else if (t === 'a:prstClr') hex = PRESET[attr(el, 'val')] ?? '000000';
  else if (t === 'a:schemeClr') {
    const v = attr(el, 'val');
    hex = theme.colors[SCHEME_ALIAS[v] ?? v];
    if (!hex) return null; // phClr and friends: left to the default
  } else {
    hex = ['r', 'g', 'b'].map((k) => Math.round(Math.min(1, num(attr(el, k), 0) / 100000) * 255).toString(16).padStart(2, '0')).join('');
  }
  let rgb = hexToRgb(String(hex));
  let alpha = 1;
  for (const m of kids(el)) {
    const v = num(attr(m, 'val'), 100000) / 100000;
    const mt = tagOf(m);
    if (mt === 'a:alpha') alpha = v;
    else if (mt === 'a:lumMod' || mt === 'a:lumOff') {
      const hsl = rgbToHsl(rgb);
      hsl[2] = Math.min(1, Math.max(0, mt === 'a:lumMod' ? hsl[2] * v : hsl[2] + v));
      rgb = hslToRgb(hsl);
    } else if (mt === 'a:tint') rgb = rgb.map((c) => Math.round(c + (255 - c) * (1 - v)));
    else if (mt === 'a:shade') rgb = rgb.map((c) => Math.round(c * v));
  }
  return alpha < 1 ? `rgba(${rgb.join(',')},${+alpha.toFixed(3)})` : `rgb(${rgb.join(',')})`;
}

/** A shape or background fill as a CSS background, or 'none', or null when not set here. */
function fillOf(holder, ctx) {
  if (!holder) return null;
  if (first(holder, 'a:noFill')) return 'none';
  const solid = first(holder, 'a:solidFill');
  if (solid) return colorOf(solid, ctx.theme) ?? null;
  const grad = first(holder, 'a:gradFill');
  if (grad) {
    const stops = all(dig(grad, 'a:gsLst'), 'a:gs')
      .map((g) => ({ at: num(attr(g, 'pos'), 0) / 1000, c: colorOf(g, ctx.theme) }))
      .filter((s) => s.c)
      .sort((a, b) => a.at - b.at);
    if (stops.length === 0) return null;
    const angle = num(attr(dig(grad, 'a:lin'), 'ang'), 5400000) / 60000 + 90;
    return `linear-gradient(${angle}deg, ${stops.map((s) => `${s.c} ${s.at}%`).join(', ')})`;
  }
  const blip = dig(holder, 'a:blipFill', 'a:blip');
  if (blip) {
    const src = ctx.media(attr(blip, 'r:embed'));
    return src ? `url("${src}") center / cover no-repeat` : null;
  }
  return null;
}

/* ── Placeholders and inherited text styles ────────────────────────────── */

const phOf = (sp) => {
  const ph = dig(sp, 'p:nvSpPr', 'p:nvPr', 'p:ph') ?? dig(sp, 'p:nvPicPr', 'p:nvPr', 'p:ph') ?? dig(sp, 'p:nvGraphicFramePr', 'p:nvPr', 'p:ph');
  return ph ? { type: attr(ph, 'type') ?? 'body', idx: attr(ph, 'idx') ?? null } : null;
};
const TITLE = new Set(['title', 'ctrTitle']);
const sameKind = (a, b) => a === b || (TITLE.has(a) && TITLE.has(b)) || (['body', 'obj', 'subTitle'].includes(a) && ['body', 'obj'].includes(b));

function shapesIn(tree) {
  const out = [];
  for (const k of kids(tree)) {
    const t = tagOf(k);
    if (t === 'p:sp' || t === 'p:pic' || t === 'p:graphicFrame') out.push(k);
    else if (t === 'p:grpSp') out.push(...shapesIn(k));
  }
  return out;
}

/** The placeholder in a layout or master that a slide placeholder takes its place and style from. */
function findPlaceholder(root, ph) {
  if (!root || !ph) return null;
  const list = shapesIn(dig(root, 'p:cSld', 'p:spTree')).map((s) => ({ s, ph: phOf(s) })).filter((x) => x.ph);
  return (ph.idx != null && list.find((x) => x.ph.idx === ph.idx && (x.ph.type === ph.type || ph.type === 'body')))?.s
    ?? list.find((x) => x.ph.type === ph.type)?.s
    ?? list.find((x) => sameKind(ph.type, x.ph.type))?.s
    ?? (ph.idx != null ? list.find((x) => x.ph.idx === ph.idx)?.s : null)
    ?? null;
}

const xfrmOf = (sp) => dig(sp, 'p:spPr', 'a:xfrm') ?? dig(sp, 'p:xfrm') ?? dig(sp, 'p:grpSpPr', 'a:xfrm');

/* ── Drawing ───────────────────────────────────────────────────────────── */

const IDENTITY = (r) => r;

/** A shape's box on the slide, in px, after its groups' scaling. */
function boxOf(xfrm, place) {
  const off = first(xfrm, 'a:off');
  const ext = first(xfrm, 'a:ext');
  if (!off || !ext) return null;
  return place({ x: num(attr(off, 'x'), 0), y: num(attr(off, 'y'), 0), w: num(attr(ext, 'cx'), 0), h: num(attr(ext, 'cy'), 0) });
}

function boxStyle(b, xfrm) {
  const rot = num(attr(xfrm, 'rot'), 0) / 60000;
  const flips = `${attr(xfrm, 'flipH') === '1' ? ' scaleX(-1)' : ''}${attr(xfrm, 'flipV') === '1' ? ' scaleY(-1)' : ''}`;
  const transform = rot || flips ? `transform:rotate(${+rot.toFixed(2)}deg)${flips};` : '';
  return `left:${px(b.x)}px;top:${px(b.y)}px;width:${px(b.w)}px;height:${px(b.h)}px;${transform}`;
}

function lineOf(spPr, ctx) {
  const ln = first(spPr, 'a:ln');
  if (!ln || first(ln, 'a:noFill')) return '';
  const color = colorOf(first(ln, 'a:solidFill'), ctx.theme);
  if (!color) return '';
  const w = Math.max(1, px(num(attr(ln, 'w'), 9525)));
  const dash = attr(first(ln, 'a:prstDash'), 'val');
  return `border:${w}px ${dash && dash !== 'solid' ? 'dashed' : 'solid'} ${color};`;
}

function geometryOf(spPr) {
  const prst = attr(first(spPr, 'a:prstGeom'), 'prst');
  if (prst === 'ellipse') return 'border-radius:50%;';
  if (prst === 'roundRect') return 'border-radius:12%;';
  return '';
}

/** Text style lists to look a property up in, most specific first. */
function levelStyles(lists, lvl) {
  return lists.map((l) => (l ? first(l, `a:lvl${lvl + 1}pPr`) : null)).filter(Boolean);
}

function textBody(txBody, ctx, { styles, isTitle }) {
  if (!txBody) return '';
  const bodyPr = first(txBody, 'a:bodyPr');
  const scale = num(attr(dig(bodyPr, 'a:normAutofit'), 'fontScale'), 100000) / 100000;
  const anchor = attr(bodyPr, 'anchor') ?? styles.anchor ?? 't';
  const pad = (k, d) => px(num(attr(bodyPr, k), d));
  const vert = attr(bodyPr, 'vert');
  const lists = [first(txBody, 'a:lstStyle'), ...styles.lists];
  const counters = [];
  const paras = [];

  for (const p of all(txBody, 'a:p')) {
    const pPr = first(p, 'a:pPr');
    const lvl = num(attr(pPr, 'lvl'), 0);
    const chain = [pPr, ...levelStyles(lists, lvl)].filter(Boolean);
    const pick = (a) => chain.map((s) => attr(s, a)).find((v) => v != null);
    const pickChild = (t) => chain.map((s) => first(s, t)).find(Boolean) ?? null;
    const defRPrs = chain.map((s) => first(s, 'a:defRPr')).filter(Boolean);

    const runStyle = (rPr) => {
      const props = [rPr, ...defRPrs].filter(Boolean);
      const get = (a) => props.map((r) => attr(r, a)).find((v) => v != null);
      const sz = num(get('sz'), isTitle ? 4400 : 1800) / 100 * scale;
      const color = props.map((r) => colorOf(first(r, 'a:solidFill'), ctx.theme)).find(Boolean) ?? styles.color ?? null;
      let face = props.map((r) => attr(first(r, 'a:latin'), 'typeface')).find(Boolean);
      if (!face || face === '+mn-lt') face = face === '+mn-lt' || !isTitle ? ctx.theme.minor : ctx.theme.major;
      if (face === '+mj-lt') face = ctx.theme.major;
      const u = get('u');
      const base = num(get('baseline'), 0);
      return `font-size:${+(sz * 4 / 3).toFixed(2)}px;font-family:${fontFace(face)}Calibri,Arial,sans-serif;`
        + `${get('b') === '1' ? 'font-weight:700;' : ''}${get('i') === '1' ? 'font-style:italic;' : ''}`
        + `${u && u !== 'none' ? 'text-decoration:underline;' : ''}${get('strike') && get('strike') !== 'noStrike' ? 'text-decoration:line-through;' : ''}`
        + `${base ? `vertical-align:${base > 0 ? 'super' : 'sub'};font-size:${+(sz * 0.8).toFixed(2)}pt;` : ''}`
        + `${color ? `color:${color};` : ''}`;
    };

    let html = '';
    let firstSize = null;
    for (const r of kids(p)) {
      const t = tagOf(r);
      if (t === 'a:r' || t === 'a:fld') {
        const rPr = first(r, 'a:rPr');
        const style = runStyle(rPr);
        firstSize ??= style;
        html += `<span style="${style}">${esc(decode(textOf(first(r, 'a:t'))))}</span>`;
      } else if (t === 'a:br') {
        html += '<br>';
      }
    }
    const endStyle = runStyle(first(p, 'a:endParaRPr'));
    const algn = pick('algn') ?? (isTitle ? styles.titleAlign : null) ?? 'l';
    const marL = px(num(pick('marL'), 0));
    const indent = px(num(pick('indent'), 0));
    const lnPct = num(attr(dig(pickChild('a:lnSpc'), 'a:spcPct'), 'val'), null);
    const before = num(attr(dig(pickChild('a:spcBef'), 'a:spcPts'), 'val'), null);
    const after = num(attr(dig(pickChild('a:spcAft'), 'a:spcPts'), 'val'), null);

    // Bullets, only on paragraphs with text
    let bullet = '';
    const hasText = /\S/.test(html.replace(/<[^>]+>/g, ''));
    counters.length = Math.max(counters.length, lvl + 1);
    if (hasText && !isTitle && !pickChild('a:buNone')) {
      const buChar = pickChild('a:buChar');
      const auto = pickChild('a:buAutoNum');
      const color = colorOf(pickChild('a:buClr'), ctx.theme);
      if (auto) {
        counters[lvl] = (counters[lvl] ?? num(attr(auto, 'startAt'), 1) - 1) + 1;
        counters.length = lvl + 1;
        const n = counters[lvl];
        const kind = String(attr(auto, 'type') ?? 'arabicPeriod');
        const label = kind.startsWith('alphaLc') ? String.fromCharCode(96 + ((n - 1) % 26) + 1)
          : kind.startsWith('alphaUc') ? String.fromCharCode(64 + ((n - 1) % 26) + 1)
            : kind.startsWith('romanLc') ? roman(n).toLowerCase() : kind.startsWith('romanUc') ? roman(n) : String(n);
        bullet = `${label}${kind.endsWith('ParenR') ? ')' : kind.endsWith('ParenBoth') ? ')' : '.'}`;
        if (kind.endsWith('ParenBoth')) bullet = `(${bullet}`;
      } else if (buChar) {
        bullet = decode(attr(buChar, 'char') ?? '•');
      }
      if (bullet) bullet = `<span style="${firstSize ?? endStyle}${color ? `color:${color};` : ''}display:inline-block;min-width:${Math.max(0, -indent)}px">${esc(bullet)}</span>`;
    }

    const style = `text-align:${{ ctr: 'center', r: 'right', just: 'justify', dist: 'justify' }[algn] ?? 'left'};`
      + `padding-left:${Math.max(0, marL + Math.min(0, indent))}px;${indent > 0 ? `text-indent:${indent}px;` : ''}`
      + `line-height:${lnPct ? +((lnPct / 100000) * 1.2).toFixed(3) : 1.2};`
      + `${before ? `margin-top:${+(before / 100 * 4 / 3).toFixed(1)}px;` : ''}${after ? `margin-bottom:${+(after / 100 * 4 / 3).toFixed(1)}px;` : ''}`;
    // An empty paragraph keeps its height, as in PowerPoint
    paras.push(`<p style="${style}">${bullet}${html || `<span style="${endStyle}">&#8203;</span>`}</p>`);
  }

  const justify = { t: 'flex-start', ctr: 'center', b: 'flex-end' }[anchor] ?? 'flex-start';
  const writing = vert === 'vert' || vert === 'eaVert' ? 'writing-mode:vertical-rl;' : vert === 'vert270' ? 'writing-mode:vertical-rl;transform:rotate(180deg);' : '';
  return `<div class="t" style="justify-content:${justify};padding:${pad('tIns', 45720)}px ${pad('rIns', 91440)}px ${pad('bIns', 45720)}px ${pad('lIns', 91440)}px;${writing}">${paras.join('')}</div>`;
}

function roman(n) {
  const map = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let out = '';
  for (const [v, s] of map) while (n >= v) { out += s; n -= v; }
  return out;
}

/** Text defaults for a shape: its placeholder chain (layout, master) and the master's text styles. */
function textStylesFor(ph, ctx) {
  const layoutPh = findPlaceholder(ctx.layout?.root, ph);
  const masterPh = findPlaceholder(ctx.master?.root, ph);
  const tx = dig(ctx.master?.root, 'p:txStyles');
  const isTitle = Boolean(ph && TITLE.has(ph.type));
  const masterStyle = !ph ? first(tx, 'p:otherStyle') : isTitle ? first(tx, 'p:titleStyle') : ['body', 'obj', 'subTitle'].includes(ph.type) ? first(tx, 'p:bodyStyle') : first(tx, 'p:otherStyle');
  const lists = [dig(layoutPh, 'p:txBody', 'a:lstStyle'), dig(masterPh, 'p:txBody', 'a:lstStyle'), masterStyle];
  const anchor = attr(dig(layoutPh, 'p:txBody', 'a:bodyPr'), 'anchor') ?? attr(dig(masterPh, 'p:txBody', 'a:bodyPr'), 'anchor');
  return { lists, anchor, isTitle, layoutPh, masterPh };
}

function drawShape(sp, ctx, place) {
  const t = tagOf(sp);
  const ph = phOf(sp);
  const own = xfrmOf(sp);
  const styles = textStylesFor(ph, ctx);
  // A placeholder without its own position sits where its layout (or master) puts it
  const xfrm = (first(own, 'a:off') && own) || xfrmOf(styles.layoutPh) || xfrmOf(styles.masterPh);
  const b = xfrm ? boxOf(xfrm, own === xfrm ? place : IDENTITY) : null;
  if (!b || b.w <= 0 || b.h <= 0) return '';
  const pos = boxStyle(b, xfrm);

  if (t === 'p:pic') {
    const blipFill = first(sp, 'p:blipFill');
    const src = ctx.media(attr(first(blipFill, 'a:blip'), 'r:embed'));
    const name = attr(dig(sp, 'p:nvPicPr', 'p:cNvPr'), 'descr') ?? attr(dig(sp, 'p:nvPicPr', 'p:cNvPr'), 'name') ?? 'Picture';
    if (!src) return `<div class="s missing" style="${pos}">${esc(name)}</div>`;
    const crop = first(blipFill, 'a:srcRect');
    const [l, tp, r, bt] = ['l', 't', 'r', 'b'].map((k) => num(attr(crop, k), 0) / 100000);
    const w = 1 - l - r;
    const h = 1 - tp - bt;
    const img = w > 0 && h > 0 && (l || tp || r || bt)
      ? `<img alt="${esc(name)}" src="${src}" style="position:absolute;left:${+(-l / w * 100).toFixed(3)}%;top:${+(-tp / h * 100).toFixed(3)}%;width:${+(100 / w).toFixed(3)}%;height:${+(100 / h).toFixed(3)}%">`
      : `<img alt="${esc(name)}" src="${src}" style="width:100%;height:100%;display:block">`;
    return `<div class="s" style="${pos}overflow:hidden;${geometryOf(first(sp, 'p:spPr'))}${lineOf(first(sp, 'p:spPr'), ctx)}">${img}</div>`;
  }

  if (t === 'p:graphicFrame') {
    const data = dig(sp, 'a:graphic', 'a:graphicData');
    const tbl = first(data, 'a:tbl');
    if (tbl) return `<div class="s" style="${pos}">${drawTable(tbl, ctx)}</div>`;
    const uri = String(attr(data, 'uri') ?? '');
    const label = /chart/i.test(uri) ? 'Chart' : /diagram/i.test(uri) ? 'SmartArt graphic' : 'Embedded object';
    return `<div class="s missing" style="${pos}">${label} (open the original file to see it)</div>`;
  }

  // p:sp: fill, outline, text
  const spPr = first(sp, 'p:spPr');
  const styleRef = first(sp, 'p:style');
  let fill = fillOf(spPr, ctx);
  if (fill == null && styleRef && attr(first(styleRef, 'a:fillRef'), 'idx') !== '0') fill = colorOf(first(styleRef, 'a:fillRef'), ctx.theme);
  const fontColor = colorOf(first(styleRef, 'a:fontRef'), ctx.theme);
  let line = lineOf(spPr, ctx);
  if (!line && styleRef && !first(first(spPr, 'a:ln'), 'a:noFill') && attr(first(styleRef, 'a:lnRef'), 'idx') !== '0') {
    const c = colorOf(first(styleRef, 'a:lnRef'), ctx.theme);
    if (c && !ph) line = `border:1px solid ${c};`;
  }
  const textHtml = textBody(first(sp, 'p:txBody'), ctx, {
    styles: { lists: styles.lists, anchor: styles.anchor, color: fontColor },
    isTitle: styles.isTitle,
  });
  // A placeholder with no text of its own is a prompt in PowerPoint's editor, not on the slide
  const hasText = /<span style="[^"]*">(?!&#8203;)[^<]+</.test(textHtml);
  if (!hasText && !fill && !line) return '';
  return `<div class="s" style="${pos}${fill && fill !== 'none' ? `background:${fill};` : ''}${line}${geometryOf(spPr)}">${hasText ? textHtml : ''}</div>`;
}

function drawTable(tbl, ctx) {
  const cols = all(dig(tbl, 'a:tblGrid'), 'a:gridCol').map((c) => px(attr(c, 'w')));
  const rows = all(tbl, 'a:tr').map((tr) => {
    const cells = all(tr, 'a:tc').map((tc) => {
      if (attr(tc, 'hMerge') === '1' || attr(tc, 'vMerge') === '1') return '';
      const tcPr = first(tc, 'a:tcPr');
      const fill = fillOf(tcPr, ctx);
      const border = ['L', 'R', 'T', 'B'].map((side) => {
        const ln = first(tcPr, `a:ln${side}`);
        const c = ln && !first(ln, 'a:noFill') ? colorOf(first(ln, 'a:solidFill'), ctx.theme) : null;
        const prop = { L: 'left', R: 'right', T: 'top', B: 'bottom' }[side];
        return c ? `border-${prop}:${Math.max(1, px(num(attr(ln, 'w'), 12700)))}px solid ${c};` : '';
      }).join('') || 'border:1px solid rgba(0,0,0,.25);';
      const span = `${num(attr(tc, 'gridSpan'), 1) > 1 ? ` colspan="${num(attr(tc, 'gridSpan'))}"` : ''}${num(attr(tc, 'rowSpan'), 1) > 1 ? ` rowspan="${num(attr(tc, 'rowSpan'))}"` : ''}`;
      const body = textBody(first(tc, 'a:txBody'), ctx, { styles: { lists: [], color: null }, isTitle: false }).replace('class="t"', 'class="c"');
      return `<td${span} style="${fill && fill !== 'none' ? `background:${fill};` : ''}${border}">${body}</td>`;
    }).join('');
    return `<tr style="height:${px(attr(tr, 'h'))}px">${cells}</tr>`;
  }).join('');
  return `<table><colgroup>${cols.map((w) => `<col style="width:${w}px">`).join('')}</colgroup>${rows}</table>`;
}

/** Draws a shape tree in order; groups pass their scaling to their children. */
function drawTree(tree, ctx, place = IDENTITY, { skipPlaceholders = false } = {}) {
  let html = '';
  for (const k of kids(tree)) {
    const t = tagOf(k);
    if (t === 'p:grpSp') {
      const x = dig(k, 'p:grpSpPr', 'a:xfrm');
      const off = first(x, 'a:off'); const ext = first(x, 'a:ext');
      const chOff = first(x, 'a:chOff'); const chExt = first(x, 'a:chExt');
      const sx = num(attr(chExt, 'cx'), 0) ? num(attr(ext, 'cx'), 0) / num(attr(chExt, 'cx'), 1) : 1;
      const sy = num(attr(chExt, 'cy'), 0) ? num(attr(ext, 'cy'), 0) / num(attr(chExt, 'cy'), 1) : 1;
      const inner = (r) => place({
        x: num(attr(off, 'x'), 0) + (r.x - num(attr(chOff, 'x'), 0)) * sx,
        y: num(attr(off, 'y'), 0) + (r.y - num(attr(chOff, 'y'), 0)) * sy,
        w: r.w * sx,
        h: r.h * sy,
      });
      html += drawTree(k, ctx, inner, { skipPlaceholders });
    } else if (t === 'mc:AlternateContent') {
      // Newer features with a plain fallback: draw the fallback
      const fallback = first(k, 'mc:Fallback');
      if (fallback) html += drawTree(fallback, ctx, place, { skipPlaceholders });
    } else if (t === 'p:sp' || t === 'p:pic' || t === 'p:graphicFrame') {
      if (skipPlaceholders && phOf(k)) continue;
      try {
        html += drawShape(k, ctx, place);
      } catch {
        // One unreadable shape never blanks the whole slide
      }
    }
  }
  return html;
}

function backgroundOf(root, ctx) {
  const bg = dig(root, 'p:cSld', 'p:bg');
  if (!bg) return null;
  const fill = fillOf(first(bg, 'p:bgPr'), ctx);
  if (fill && fill !== 'none') return fill;
  const ref = first(bg, 'p:bgRef');
  return ref ? colorOf(ref, ctx.theme) : null;
}

/* ── One slide ─────────────────────────────────────────────────────────── */

/** Pictures used by a slide, read from the file only now. */
function mediaReader(deck, rels) {
  const wanted = new Map();
  for (const [id, r] of rels) {
    const ext = path.posix.extname(r.target).slice(1).toLowerCase();
    if (/\/image$/.test(r.type) && WEB_IMAGES[ext]) wanted.set(id, { name: r.target, mime: WEB_IMAGES[ext] });
  }
  let loaded = null;
  return (id) => {
    const want = wanted.get(id);
    if (!want) return null;
    if (!loaded) {
      const names = new Set([...wanted.values()].map((w) => w.name));
      loaded = unzipSync(deck.bytes, { filter: (f) => names.has(f.name) && f.originalSize <= MAX_MEDIA_BYTES });
    }
    const bytes = loaded[want.name];
    return bytes ? `data:${want.mime};base64,${Buffer.from(bytes).toString('base64')}` : null;
  };
}

const PAGE_CSS = (w, h) => `
html,body{margin:0;padding:0;background:transparent}
.slide{position:relative;width:${w}px;height:${h}px;overflow:hidden;background:#fff;font-family:Calibri,Arial,sans-serif;color:#000}
.s{position:absolute;box-sizing:border-box}
.t,.c{display:flex;flex-direction:column;box-sizing:border-box;overflow-wrap:break-word}
.t{position:absolute;inset:0}
p{margin:0;white-space:pre-wrap}
table{border-collapse:collapse;table-layout:fixed;width:100%;height:100%}
td{vertical-align:top;padding:0}
.missing{display:flex;align-items:center;justify-content:center;text-align:center;padding:8px;background:repeating-linear-gradient(45deg,#f1f5f9,#f1f5f9 10px,#e2e8f0 10px,#e2e8f0 20px);color:#475569;font:600 14px/1.3 system-ui,sans-serif;border:1px dashed #94a3b8}`;

/** Slide `n` (1-based) as a self-contained HTML page. */
export function renderSlide(deck, n) {
  const name = deck.slides[n - 1];
  if (!name) throw new RangeError(`This presentation has ${deck.slides.length} slides`);
  const slide = part(deck, name);
  const layoutName = relOfType(slide.rels, '/slideLayout');
  const layout = layoutName ? part(deck, layoutName) : null;
  const masterName = layout ? relOfType(layout.rels, '/slideMaster') : null;
  const master = masterName ? part(deck, masterName) : null;

  const ctxFor = (p) => ({ theme: deck.theme, layout, master, media: mediaReader(deck, p.rels) });
  const ctx = ctxFor(slide);
  const background = backgroundOf(slide.root, ctx)
    ?? (layout && backgroundOf(layout.root, ctxFor(layout)))
    ?? (master && backgroundOf(master.root, ctxFor(master)))
    ?? '#fff';

  // The master's and layout's own artwork (logos, bands) sits behind the slide, unless the slide hides it
  let html = '';
  const showMaster = attr(slide.root, 'showMasterSp') !== '0';
  if (showMaster && master && attr(layout?.root, 'showMasterSp') !== '0') html += drawTree(dig(master.root, 'p:cSld', 'p:spTree'), ctxFor(master), IDENTITY, { skipPlaceholders: true });
  if (showMaster && layout) html += drawTree(dig(layout.root, 'p:cSld', 'p:spTree'), ctxFor(layout), IDENTITY, { skipPlaceholders: true });
  html += drawTree(dig(slide.root, 'p:cSld', 'p:spTree'), ctx);

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${PAGE_CSS(deck.width, deck.height)}</style></head>`
    + `<body><div class="slide" style="background:${background}">${html}</div></body></html>`;
}
