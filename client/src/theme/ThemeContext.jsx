import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { DEFAULT_THEME_ID, THEME_STORAGE_KEY, getTheme, themeVars } from './themes.js';

const ThemeContext = createContext({ theme: getTheme(DEFAULT_THEME_ID), setThemeId: () => {} });

function readStoredId() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) || DEFAULT_THEME_ID;
  } catch {
    return DEFAULT_THEME_ID;
  }
}

/** Holds the chosen workspace theme; the choice is remembered in this browser. */
export function ThemeProvider({ children }) {
  const [themeId, setThemeIdState] = useState(readStoredId);
  const theme = getTheme(themeId);

  const value = useMemo(() => ({
    theme,
    setThemeId: (id) => {
      setThemeIdState(id);
      try { localStorage.setItem(THEME_STORAGE_KEY, id); } catch { /* storage blocked: still applies for this visit */ }
    },
  }), [theme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}

/**
 * Applies the current theme to everything inside it (the workspace and shared
 * quiz pages). Renders no layout box of its own.
 */
export function WorkspaceTheme({ children }) {
  const { theme } = useTheme();
  const style = useMemo(() => themeVars(theme), [theme]);

  // Match the page background behind the app (overscroll, loading) to the theme.
  useEffect(() => {
    const prev = document.body.style.backgroundColor;
    document.body.style.backgroundColor = theme.bg;
    return () => { document.body.style.backgroundColor = prev; };
  }, [theme.bg]);

  return (
    <div className="sf-theme contents" data-mode={theme.mode} style={style}>
      {children}
    </div>
  );
}
//
