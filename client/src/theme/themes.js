// Workspace colour themes.
//
// Each theme is a handful of base colours. `themeVars()` expands them into the
// Tailwind colour variables the pages already use (slate / white / indigo /
// violet / purple), so every page re-colours consistently without per-page
// changes. Status colours (rose / emerald / amber / sky / orange) keep Tailwind
// defaults in light themes and get dark-friendly tints in theme.css for dark ones.

export const THEMES = [
  // ── dark ──
  { id: 'sage-night', name: 'Sage Night', mode: 'dark', bg: '#0a0b10', base: '#0f1118', surface: '#13151d', text: '#fafbfc', accent: '#b5d77a', glow: '#4f46e5' },
  { id: 'midnight-ocean', name: 'Midnight Ocean', mode: 'dark', bg: '#060d14', base: '#0a141d', surface: '#0e1a25', text: '#f3f9fc', accent: '#5fd0c2', glow: '#1d4ed8' },
  { id: 'ember', name: 'Ember', mode: 'dark', bg: '#110c0a', base: '#17110e', surface: '#1c1512', text: '#fdf8f4', accent: '#efa45f', glow: '#b91c1c' },
  { id: 'lavender-dusk', name: 'Lavender Dusk', mode: 'dark', bg: '#0d0b14', base: '#13101c', surface: '#181424', text: '#faf8ff', accent: '#b9a3f5', glow: '#7c3aed' },
  { id: 'rose-noir', name: 'Rose Noir', mode: 'dark', bg: '#120a0e', base: '#190f14', surface: '#1f1319', text: '#fff7fa', accent: '#f294b4', glow: '#be185d' },
  { id: 'graphite', name: 'Graphite', mode: 'dark', bg: '#0b0b0c', base: '#111113', surface: '#161618', text: '#fafafa', accent: '#d4d4d8', glow: '#52525b' },
  // ── light ──
  { id: 'paper', name: 'Paper', mode: 'light', bg: '#f6f5f1', base: '#f6f5f1', surface: '#ffffff', text: '#16171d', accent: '#4f5bd5', glow: '#a5b4fc' },
  { id: 'mint-breeze', name: 'Mint Breeze', mode: 'light', bg: '#f0f7f3', base: '#f0f7f3', surface: '#ffffff', text: '#122019', accent: '#1f8463', glow: '#6ee7b7' },
  { id: 'peach-cream', name: 'Peach Cream', mode: 'light', bg: '#fdf5ee', base: '#fdf5ee', surface: '#fffdfb', text: '#24170f', accent: '#b85126', glow: '#fdba74' },
  { id: 'blueberry', name: 'Blueberry', mode: 'light', bg: '#eff4fb', base: '#eff4fb', surface: '#ffffff', text: '#0f1a2e', accent: '#3b6fe0', glow: '#93c5fd' },
];

export const DEFAULT_THEME_ID = 'sage-night';
export const THEME_STORAGE_KEY = 'studyflow.theme';

export function getTheme(id) {
  return THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME_ID);
}

/* ── colour helpers ──────────────────────────────────────────────────────── */
function toRgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function toHex(rgb) {
  return `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
}
/** Mix two hex colours: t = 0 → a, t = 1 → b. */
export function mix(a, b, t) {
  const A = toRgb(a);
  const B = toRgb(b);
  return toHex(A.map((v, i) => v + (B[i] - v) * t));
}
function alpha(hex, a) {
  const [r, g, b] = toRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
// How far each neutral step sits between the background tone and the text tone.
const NEUTRAL_POS = {
  dark: [0, 0.045, 0.1, 0.18, 0.39, 0.55, 0.67, 0.77, 0.87, 0.95, 1],
  light: [0, 0.03, 0.09, 0.18, 0.4, 0.61, 0.7, 0.79, 0.88, 0.95, 1],
};

function neutralScale(theme) {
  return Object.fromEntries(STEPS.map((s, i) => [s, mix(theme.base, theme.text, NEUTRAL_POS[theme.mode][i])]));
}

function accentScale(theme) {
  const a = theme.accent;
  if (theme.mode === 'dark') {
    // Low steps are dark tints (backgrounds of active items); high steps are
    // bright (accent text on dark). 600 is the button colour.
    return {
      50: mix(theme.base, a, 0.07), 100: mix(theme.base, a, 0.12), 200: mix(theme.base, a, 0.2),
      300: mix(theme.base, a, 0.38), 400: mix(a, '#000000', 0.08), 500: mix(a, '#ffffff', 0.18),
      600: a, 700: mix(a, '#000000', 0.06), 800: mix(a, '#ffffff', 0.3), 900: mix(a, '#ffffff', 0.5),
      950: mix(a, '#ffffff', 0.75),
    };
  }
  return {
    50: mix('#ffffff', a, 0.07), 100: mix('#ffffff', a, 0.14), 200: mix('#ffffff', a, 0.26),
    300: mix('#ffffff', a, 0.45), 400: mix('#ffffff', a, 0.72), 500: mix(a, '#ffffff', 0.12),
    600: a, 700: mix(a, '#000000', 0.15), 800: mix(a, '#000000', 0.3), 900: mix(a, '#000000', 0.45),
    950: mix(a, '#000000', 0.62),
  };
}

/** CSS custom properties for a theme, to set on the workspace wrapper. */
export function themeVars(theme) {
  const vars = {
    '--sf-bg': theme.bg,
    '--sf-accent': theme.accent,
    '--sf-glow-1': alpha(theme.glow, theme.mode === 'dark' ? 0.16 : 0.22),
    '--sf-glow-2': alpha(theme.accent, theme.mode === 'dark' ? 0.07 : 0.1),
    '--color-white': theme.surface,
  };
  const neutral = neutralScale(theme);
  const accent = accentScale(theme);
  for (const s of STEPS) {
    vars[`--color-slate-${s}`] = neutral[s];
    vars[`--color-indigo-${s}`] = accent[s];
    vars[`--color-violet-${s}`] = accent[s];
    vars[`--color-purple-${s}`] = accent[s];
  }
  return vars;
}
//
