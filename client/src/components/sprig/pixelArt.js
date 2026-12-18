/*
 * The companion as a pixel-art student, built from layers on a 32×32 grid.
 *
 * Every layer is a small hand-drawn sprite: rows of palette characters, where
 * '.' is transparent. Symmetric parts are drawn as their left half and
 * mirrored. A character is the same base body, face and hair with an outfit,
 * accessories and effects stacked on top, so every combination keeps exactly
 * the same proportions:
 *
 *   back (backpack) → legs → outfit → arms → evolution badge → neck (scarf)
 *   → head [skin, face, hair, face accessory, headwear] → sparkles
 *
 * Pure data and functions (no React), cached per look, so it can be tested and
 * stays cheap to draw. Companion.jsx turns the result into crisp SVG rects.
 */

export const GRID = 32;

/* ── Colours ─────────────────────────────────────────────────────────────── */

const BASE = {
  o: '#1b1629', // outline
  s: '#f8d4bb', S: '#e9b597', c: '#f39b9b', // skin, shade, blush
  e: '#1b1a33', b: '#3f7fe6', B: '#d6ecff', m: '#5b2333', M: '#d4596b', // eyes and mouth
  w: '#f7f8fc', W: '#cfd5e4', // white cloth
  p: '#262c42', P: '#1b2033', k: '#181b28', // trousers and shoes
  ',': 'rgba(0, 0, 0, 0.16)', z: 'rgba(255, 255, 255, 0.3)', Z: '#1b1a33', // shadow, lens, frames
  y: '#f5c63b', Y: '#c9901c', r: '#d8403f', R: '#a32b30', // gold, red
  n: '#2c3554', N: '#1f2640', l: '#56679c', // hoodie
  i: '#3c7fe0', // lab coat inner shirt
  j: '#2f6fe0', J: '#2352ad', // jacket
  u: '#20232f', U: '#151720', // uniform
  v: '#3b42ab', V: '#2c3184', q: '#7445b8', // wizard robe
  G: '#1c2448', t: '#3d2c78', g: '#a9c1ff', // night and graduation
  x: '#8b5a3b', X: '#5f3c26', // brown (backpack, explorer hat)
  L: 'var(--sg-leaf, #4fa05e)', F: 'var(--sg-leaf-2, #2f7a45)', // evolution badge, from the theme
};

/** Hair colour themes: hair, highlight, shade and the matching accent (tie, stripes, shoes). */
export const HAIR = {
  blue: { name: 'Blue', h: '#22305e', H: '#3d5296', d: '#151d3d', a: '#3b82f6', A: '#2459c4' },
  teal: { name: 'Teal', h: '#1f5554', H: '#2f8078', d: '#123735', a: '#14b8a6', A: '#0e8a7c' },
  purple: { name: 'Purple', h: '#4b2a86', H: '#7046b8', d: '#2f1a57', a: '#9b5de5', A: '#7339c2' },
  red: { name: 'Red', h: '#6b1f2e', H: '#9c3346', d: '#45121d', a: '#e04848', A: '#b02f35' },
  brown: { name: 'Brown', h: '#6b4128', H: '#94603c', d: '#45291a', a: '#c27a3e', A: '#955a28' },
  white: { name: 'White', h: '#e3e8f2', H: '#ffffff', d: '#aeb7c9', a: '#f59e0b', A: '#c27a06' },
};

/* ── Drawing helpers ─────────────────────────────────────────────────────── */

const mirror = (half) => half + [...half].reverse().join('');
/** A symmetric sprite from its left halves (16 columns each), starting at row y. */
const sym = (y, halves) => ({ x: 0, y, rows: halves.map(mirror) });
/** A sprite drawn as is, with its top-left corner at (x, y). */
const at = (x, y, rows) => ({ x, y, rows });
/** The same sprite seen in a mirror (left becomes right). */
function flip({ x, y, rows }) {
  const width = Math.max(...rows.map((r) => r.length));
  return { x: GRID - x - width, y, rows: rows.map((r) => [...r.padEnd(width, '.')].reverse().join('')) };
}

/* ── Base body ───────────────────────────────────────────────────────────── */

const HEAD = sym(12, [
  '.........sssssss',
  '.........sssssss',
  '.........sssssss',
  '.........sssssss',
  '........ssssssss',
  '........ssssssss',
  '.......oSsssssss',
  '........oSssssss',
  '.........oooooss',
]);

const HAIR_SHAPE = [
  sym(6, [
    '..........oooooo',
    '........oohhhhhh',
    '.......ohhhhhHhh',
    '......ohhhhhHhhh',
    '......ohhhhhhhhh',
    '.....ohhhhhhhhhh',
    '.....ohhhhdhhhhd',
    '.....ohhhd.dhhd.',
    '.....ohhd.......',
    '.....ohhd.......',
    '.....ohd........',
    '.....ohd........',
    '......o.........',
  ]),
  at(17, 4, ['oo']), // the little tuft on top
  at(16, 5, ['ohho']),
  at(12, 8, ['H']), // a shine that is not mirrored
];

const LEGS = sym(26, [
  '...........opppp',
  '...........oppo.',
  '...........oppo.',
  '...........okao.',
  '...........oooo.',
]);
const SHADOW = sym(31, ['............,,,,']);

// Arms use '1' and '2' for the sleeve colours of the outfit
const ARM_DOWN = at(9, 21, ['.o', 'o1', 'o1', 'o2', 'os', '.o']);
// Raised: the hand beside the head, the sleeve running down to the shoulder
const ARM_UP = at(3, 15, ['.oo', 'osso', 'osso', '.o1o', '..o1o', '...o1o', '....o1o']);

/* ── Faces ───────────────────────────────────────────────────────────────── */

const eyes = (rows) => [at(11, 14, rows), at(19, 14, rows)];
/** Shut eyes, shown for a blink. */
export const BLINK = eyes(['..', '..', 'ee']);
const SMILE = at(14, 17, ['m..m', '.mm.']);
const OPEN = at(14, 17, ['mmmm', '.MM.']);
const BLUSH = [at(10, 17, ['c']), at(21, 17, ['c'])];

/** Eyes (blinkable when open) and mouth for each mood. */
export const FACES = {
  happy: { eyes: eyes(['ee', 'Bb', 'bb']), open: true, rest: [SMILE, ...BLUSH] },
  joy: { eyes: eyes(['..', 'ee', '..']), open: false, rest: [OPEN, ...BLUSH] },
  excited: { eyes: eyes(['ee', 'Bb', 'bB']), open: true, rest: [OPEN, ...BLUSH] },
  relaxed: { eyes: eyes(['..', 'ee', 'bb']), open: false, rest: [SMILE, ...BLUSH] },
  sleepy: { eyes: eyes(['..', '..', 'ee']), open: false, rest: [at(15, 18, ['mm'])] },
};

/* ── Outfits ─────────────────────────────────────────────────────────────── */

const SHIRT = sym(21, [
  '...........owwas',
  '...........owwaw',
  '...........owwaw',
  '...........oWwaw',
  '...........oWWaW',
]);

const HOODIE = sym(21, [
  '...........onlll',
  '...........onnnl',
  '...........onnnl',
  '...........oNlll',
  '...........oNNNN',
]);

const LAB_COAT = sym(21, [
  '...........owwoi',
  '...........owwoi',
  '...........owWoi',
  '...........owwoi',
  '...........oWwoi',
  '...........oWwo.',
  '...........oWo..',
]);

const JACKET = sym(21, [
  '...........ojjww',
  '...........ojjjJ',
  '...........ojwjJ',
  '...........ojwjJ',
  '...........oJJJJ',
]);

const UNIFORM = sym(21, [
  '...........ouuwA',
  '...........ouuwA',
  '...........ouuuA',
  '...........oUuuy',
  '...........oUUUU',
]);

const ROBE = sym(21, [
  '...........ovvvq',
  '...........ovvvq',
  '...........oVvvq',
  '...........oyyyy',
  '...........oVvvq',
  '..........oVvvvq',
  '..........oVVvvq',
  '..........oooooo',
]);

const GOWN = sym(21, [
  '...........oGwas',
  '...........oGwaw',
  '...........oGwaw',
  '...........oGWaw',
  '...........oGWaW',
  '..........oGG...',
  '..........oGG...',
  '..........ooo...',
]);

const NIGHT_SUIT = sym(21, [
  '...........oGGGg',
  '...........oGtGg',
  '...........oGtGg',
  '...........oGttg',
  '...........oGGGG',
]);

const FESTIVE = sym(21, [
  '...........owwww',
  '...........owwyw',
  '...........owywy',
  '...........owwyw',
  '...........oyyyy',
]);

const BACKPACK = sym(20, [
  '........oxxo....',
  '.......oxxxx....',
  '.......oxXxx....',
  '.......oxXxx....',
  '.......oxXxx....',
  '.......oxxxx....',
  '.......oxxxx....',
  '........oooo....',
]);
const STRAPS = sym(21, ['............x...', '............x...', '............x...', '............x...', '............X...']);

/* ── Accessories ─────────────────────────────────────────────────────────── */

const GLASSES = at(10, 13, ['ZZZZ....ZZZZ', 'ZzzZZZZZZzzZ', 'ZzzZ....ZzzZ', 'ZzzZ....ZzzZ', 'ZZZZ....ZZZZ']);

const HEADPHONES = [
  at(11, 4, ['oooooooooo']),
  at(10, 5, ['oaaaaaaaaaao']),
  at(8, 6, ['oaao........oaao']),
  at(7, 7, ['oao............oao']),
  at(6, 8, ['oao..............oao']),
  at(5, 9, ['oao................oao']),
  at(4, 10, ['oao..................oao']),
  at(3, 11, [
    'oooo..................oooo',
    'oaAo..................oAao',
    'oaAo..................oAao',
    'oaAo..................oAao',
    'oooo..................oooo',
  ]),
];

// A tall, floppy cone leaning to the right, with a gold band and star
const WIZARD_HAT = [
  at(23, 0, ['oo']),
  at(21, 1, ['oovyo']),
  at(19, 2, ['oovvvVo']),
  at(17, 3, ['oovvvvVo']),
  at(15, 4, ['oovvvvvvVo']),
  at(13, 5, ['oovvvvyvvvVo']),
  at(11, 6, ['oovvvvvyyyvvVVo']),
  at(10, 7, ['ovvvvvvvvyvvvvVo']),
  at(9, 8, ['oyyyyyyyyyyyyyyyo', 'oYYYYYYYYYYYYYYYo']),
  at(3, 10, ['oovvvvvvvvvvvvvvvvvvvvvvvoo']),
  at(4, 11, ['ooooooooooooooooooooooooo']),
];

// Mortarboard: a wide flat board on a small skull cap
const GRAD_CAP = [
  at(10, 3, ['oooooooooooo']),
  at(6, 4, ['oooonnnnnnnnnnnnoooo']),
  at(3, 5, ['oonnnnnnnnnnyynnnnnnnnnnoo']),
  at(6, 6, ['oooonnnnnnnnnnnnoooo']),
  at(10, 7, ['oGGGGGGGGGGo', 'oGGGGGGGGGGo', 'oooooooooooo']),
];
const TASSEL = [at(17, 5, ['y........y']), at(26, 6, ['y', 'y', 'y']), at(25, 9, ['yyy', 'YyY', '.Y.'])];

const CROWN = at(10, 3, [
  'Y....YY....Y',
  'yY..YyyY..Yy',
  'yyYYyyyyYYyy',
  'yyyyyyyyyyyy',
  'YyryybbyyryY',
  'YYYYYYYYYYYY',
]);

const EXPLORER_HAT = [
  at(11, 4, ['oooooooooo']),
  at(10, 5, ['oxxxxxxxxxxo', 'oxxxxxxxxxxo', 'oXXXXXXXXXXo']),
  at(6, 8, ['ooxxxxxxxxxxxxxxxxoo']),
  at(7, 9, ['oooooooooooooooooo']),
];

const SCARF = [at(10, 21, ['orrrrrrrrrro', 'oRrrrrrrrrRo'])];
const SCARF_TAIL = at(18, 23, ['orro', 'orRo', '.oo.']);
const MOON_PIN = at(22, 9, ['gg', '.g']);
const WIZARD_STAR = at(13, 22, ['y']);

/** The evolution badge on the chest grows with the companion's form (bud → leaf sprite → …). */
const BADGES = {
  bud: [at(18, 22, ['L', 'F'])],
  sprite: [at(17, 22, ['.LL', 'LLF', '.F.'])],
  guardian: [at(16, 22, ['LyLL', 'LLLF', '.F..'])],
  elder: [at(16, 21, ['..y.', 'LyLL', 'LLLF', '.F..'])],
};
export const FORMS = Object.keys(BADGES);

/** Small twinkles, in grid coordinates. */
const SPARKLES = {
  wizard: [[24, 2], [27, 6]],
  limited: [[7, 3], [24, 1], [27, 7]],
  festival: [[6, 21], [26, 19]],
};

/* ── The wardrobe ────────────────────────────────────────────────────────── */

/**
 * What each outfit adds to the base character. `spots` are the places an
 * outfit fills (head, face, neck): an equipped accessory for the same place
 * steps aside, so nothing is worn twice.
 */
export const OUTFITS = {
  student: { torso: SHIRT, sleeve: 'wW' },
  scholar: { torso: SHIRT, sleeve: 'wW', face: [GLASSES] },
  hoodie: { torso: HOODIE, sleeve: 'nN' },
  labcoat: { torso: LAB_COAT, sleeve: 'wW' },
  jacket: { torso: JACKET, sleeve: 'jJ' },
  uniform: { torso: UNIFORM, sleeve: 'uU' },
  wizard: { torso: ROBE, sleeve: 'vV', head: WIZARD_HAT, extra: [WIZARD_STAR], fx: 'wizard' },
  headphones: { torso: SHIRT, sleeve: 'wW', head: HEADPHONES, fx: 'headphones' },
  backpack: { torso: SHIRT, sleeve: 'wW', back: BACKPACK, extra: [STRAPS], fx: 'backpack' },
  graduation: { torso: GOWN, sleeve: 'Gn', head: [...GRAD_CAP], tassel: TASSEL, fx: 'graduation' },
  night: {
    torso: NIGHT_SUIT, sleeve: 'Gt', hairExtra: [MOON_PIN], fx: 'night',
    palette: { p: '#1a1f3d', a: BASE.g, A: '#6f8de0', b: '#8fb4ff', B: '#ffffff' },
  },
  festival: { torso: FESTIVE, sleeve: 'wW', neck: SCARF, tail: SCARF_TAIL, fx: 'festival' },
  limited: { torso: SHIRT, sleeve: 'wW', head: [CROWN], fx: 'limited', palette: { a: BASE.y, A: BASE.Y } },
};
export const OUTFIT_IDS = Object.keys(OUTFITS);

/** The accessories sold in the shop, drawn for the pixel student. */
const ACCESSORIES = {
  glasses: { spot: 'face', layers: [GLASSES] },
  scarf: { spot: 'neck', layers: SCARF },
  hat: { spot: 'head', layers: EXPLORER_HAT },
  crown: { spot: 'head', layers: [CROWN] },
};

/** Which arms an action shows. */
export function poseFor(action) {
  // 'hang': both hands up on the parachute's strings (the corner companion only)
  if (['cheer', 'celebrate', 'jump', 'stretch', 'evolve', 'dance', 'hang'].includes(action)) return 'up';
  if (action === 'wave' || action === 'point') return 'wave';
  return 'down';
}

/* ── Putting it together ─────────────────────────────────────────────────── */

/** Every pixel of a sprite list: [x, y, char], transparent ones left out. */
function pixels(sprites) {
  const out = [];
  for (const { x, y, rows } of sprites) {
    rows.forEach((row, dy) => {
      [...row].forEach((ch, dx) => { if (ch !== '.' && ch !== ' ') out.push([x + dx, y + dy, ch]); });
    });
  }
  return out;
}

/**
 * Merge a layer's pixels into rects: neighbouring pixels of the same colour on
 * a row become one rect, so a character is ~150 rects instead of ~500.
 */
function toRects(sprites, colour) {
  const grid = new Map(); // later sprites in a layer paint over earlier ones
  for (const [x, y, ch] of pixels(sprites)) {
    if (x >= 0 && x < GRID && y >= 0 && y < GRID) grid.set(y * GRID + x, ch);
  }
  const rows = new Map();
  for (const [i, ch] of grid) {
    const y = Math.floor(i / GRID);
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y).push([i % GRID, ch]);
  }
  const rects = [];
  for (const [y, cells] of rows) {
    cells.sort((a, b) => a[0] - b[0]);
    let run = null;
    for (const [x, ch] of cells) {
      if (run && run.ch === ch && run.x + run.w === x) run.w += 1;
      else {
        if (run) rects.push(run);
        run = { x, y, w: 1, ch };
      }
    }
    if (run) rects.push(run);
  }
  return rects.map(({ x, y, w, ch }) => ({ x, y, w, fill: colour(ch) }));
}

const cache = new Map();

/**
 * The layers for one look, ready to draw. Unknown ids fall back to the
 * defaults (student, blue, no accessory, bud).
 */
export function compose({ outfit = 'student', hair = 'blue', accessory = 'none', form = 'bud', pose = 'down', mood = 'happy' } = {}) {
  const o = OUTFITS[outfit] ? outfit : 'student';
  const hc = HAIR[hair] ? hair : 'blue';
  const f = BADGES[form] ? form : 'bud';
  const face = FACES[mood] ? mood : 'happy';
  const p = ['down', 'up', 'wave'].includes(pose) ? pose : 'down';
  const key = `${o}|${hc}|${accessory}|${f}|${p}|${face}`;
  if (cache.has(key)) return cache.get(key);

  const fit = OUTFITS[o];
  const palette = { ...BASE, ...HAIR[hc], ...fit.palette };
  palette['1'] = palette[fit.sleeve[0]];
  palette['2'] = palette[fit.sleeve[1]];
  const colour = (ch) => palette[ch] ?? BASE.o;

  // The equipped accessory, unless the outfit already fills that place
  const acc = ACCESSORIES[accessory];
  const taken = { head: Boolean(fit.head), face: Boolean(fit.face), neck: Boolean(fit.neck) };
  const worn = acc && !taken[acc.spot] ? acc : null;
  const extra = (spot) => (worn?.spot === spot ? worn.layers : []);

  const armLeft = p === 'up' ? ARM_UP : ARM_DOWN;
  const armRight = p === 'down' ? flip(ARM_DOWN) : flip(ARM_UP);
  const layer = (name, sprites, className) => ({ name, className, rects: toRects(sprites, colour) });
  const facial = FACES[face];

  const raisedLeft = p === 'up';
  const raisedRight = p !== 'down';
  const body = [
    fit.back && layer('back', [fit.back], 'px-back'),
    layer('legs', [LEGS]),
    layer('outfit', [fit.torso, ...(fit.extra ?? [])]),
    !raisedLeft && layer('arm-left', [armLeft]),
    !raisedRight && layer('arm-right', [armRight]),
    layer('badge', BADGES[f]),
    (fit.neck || worn?.spot === 'neck') && layer('neck', [...(fit.neck ?? []), ...extra('neck')]),
    fit.tail && layer('scarf-tail', [fit.tail], 'px-flutter'),
  ].filter(Boolean);

  const head = [
    layer('head', [HEAD]),
    layer('eyes', facial.eyes, facial.open ? 'px-eyes' : undefined),
    facial.open && layer('blink', BLINK, 'px-shut'),
    layer('mouth', facial.rest),
    layer('hair', [...HAIR_SHAPE, ...(fit.hairExtra ?? [])]),
    (fit.face || worn?.spot === 'face') && layer('glasses', [...(fit.face ?? []), ...extra('face')]),
    (fit.head || worn?.spot === 'head') && layer('headwear', [...(fit.head ?? []), ...extra('head')]),
    fit.tassel && layer('tassel', fit.tassel, 'px-tassel'),
  ].filter(Boolean);

  // Raised arms are drawn over the head, so a hand by the face stays visible
  const front = [
    raisedLeft && layer('arm-left', [armLeft], 'sg-arm-left'),
    raisedRight && layer('arm-right', [armRight], p === 'up' ? 'sg-arm-right' : 'sg-arm-wave'),
  ].filter(Boolean);

  const result = {
    outfit: o, hair: hc, form: f, pose: p, mood: face,
    accessory: worn ? accessory : 'none',
    shadow: toRects([SHADOW], colour),
    body,
    head,
    front,
    fx: fit.fx ?? null,
    sparkles: SPARKLES[fit.fx] ?? [],
    aura: fit.fx === 'night' ? 'night' : f === 'guardian' || f === 'elder' ? 'form' : null,
  };
  cache.set(key, result);
  return result;
}

/** For tests: every sprite of the wardrobe, to check its shape. */
export const ALL_SPRITES = {
  HEAD, LEGS, SHADOW, ARM_DOWN, ARM_UP, SHIRT, HOODIE, LAB_COAT, JACKET, UNIFORM, ROBE, GOWN, NIGHT_SUIT, FESTIVE,
  BACKPACK, STRAPS, GLASSES, CROWN, SCARF_TAIL, MOON_PIN, WIZARD_STAR,
  ...Object.fromEntries(HAIR_SHAPE.map((s, i) => [`HAIR_${i}`, s])),
  ...Object.fromEntries(HEADPHONES.map((s, i) => [`HEADPHONES_${i}`, s])),
  ...Object.fromEntries(WIZARD_HAT.map((s, i) => [`WIZARD_HAT_${i}`, s])),
  ...Object.fromEntries(GRAD_CAP.map((s, i) => [`GRAD_CAP_${i}`, s])),
  ...Object.fromEntries(TASSEL.map((s, i) => [`TASSEL_${i}`, s])),
  ...Object.fromEntries(EXPLORER_HAT.map((s, i) => [`EXPLORER_HAT_${i}`, s])),
  ...Object.fromEntries(SCARF.map((s, i) => [`SCARF_${i}`, s])),
};
export const PALETTE_KEYS = new Set([...Object.keys(BASE), 'h', 'H', 'd', 'a', 'A', '1', '2', '.', ' ']);
