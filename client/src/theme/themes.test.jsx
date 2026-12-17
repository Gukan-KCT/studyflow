import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { THEMES, DEFAULT_THEME_ID, THEME_STORAGE_KEY, getTheme, themeVars } from './themes.js';
import { ThemeProvider, WorkspaceTheme } from './ThemeContext.jsx';
import ThemePicker from '../components/ThemePicker.jsx';

// WCAG relative-luminance contrast ratio.
function luminance(hex) {
  const c = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('workspace themes', () => {
  it('offers 10 themes with unique ids, including the default', () => {
    expect(THEMES).toHaveLength(10);
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(10);
    expect(getTheme(DEFAULT_THEME_ID).id).toBe(DEFAULT_THEME_ID);
    expect(getTheme('no-such-theme').id).toBe(DEFAULT_THEME_ID);
  });

  it.each(THEMES.map((t) => [t.name, t]))('%s defines every colour the pages use', (_name, theme) => {
    const vars = themeVars(theme);
    for (const family of ['slate', 'indigo', 'violet', 'purple']) {
      for (const step of [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]) {
        expect(vars[`--color-${family}-${step}`]).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
    expect(vars['--color-white']).toBe(theme.surface);
    expect(vars['--color-indigo-600']).toBe(theme.accent);
  });

  it.each(THEMES.map((t) => [t.name, t]))('%s keeps text readable (WCAG AA)', (_name, theme) => {
    const v = themeVars(theme);
    expect(contrast(v['--color-slate-900'], theme.bg)).toBeGreaterThanOrEqual(7); // headings and body
    expect(contrast(v['--color-slate-500'], theme.surface)).toBeGreaterThanOrEqual(4.5); // secondary text
    expect(contrast(theme.surface, v['--color-indigo-600'])).toBeGreaterThanOrEqual(4.5); // primary button label
    expect(contrast(v['--color-indigo-700'], theme.surface)).toBeGreaterThanOrEqual(4.5); // accent links / active tab
  });
});

describe('ThemePicker', () => {
  beforeEach(() => localStorage.clear());

  function setup() {
    return render(
      <ThemeProvider>
        <WorkspaceTheme>
          <ThemePicker />
        </WorkspaceTheme>
      </ThemeProvider>
    );
  }

  it('starts on the default theme and applies its palette', () => {
    const { container } = setup();
    expect(screen.getByRole('radio', { name: 'Sage Night' })).toHaveAttribute('aria-checked', 'true');
    const root = container.querySelector('.sf-theme');
    expect(root).toHaveAttribute('data-mode', 'dark');
    expect(root.style.getPropertyValue('--color-indigo-600')).toBe(getTheme('sage-night').accent);
  });

  it('switches theme on click, re-colours the workspace and remembers the choice', async () => {
    const user = userEvent.setup();
    const { container } = setup();
    await user.click(screen.getByRole('radio', { name: 'Blueberry' }));

    expect(screen.getByRole('radio', { name: 'Blueberry' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Sage Night' })).toHaveAttribute('aria-checked', 'false');
    const root = container.querySelector('.sf-theme');
    expect(root).toHaveAttribute('data-mode', 'light');
    expect(root.style.getPropertyValue('--color-indigo-600')).toBe(getTheme('blueberry').accent);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('blueberry');
  });

  it('restores a saved theme and ignores an unknown saved value', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'ember');
    const first = setup();
    expect(screen.getByRole('radio', { name: 'Ember' })).toHaveAttribute('aria-checked', 'true');
    first.unmount();

    localStorage.setItem(THEME_STORAGE_KEY, 'deleted-theme');
    setup();
    expect(screen.getByRole('radio', { name: 'Sage Night' })).toHaveAttribute('aria-checked', 'true');
  });
});
//
