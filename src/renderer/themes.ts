import { DEFAULT_THEME, getTheme, isThemeId, themeVariables, type ThemeId } from '../shared/themes';

export function applyTheme(id: ThemeId): void {
  const theme = getTheme(id);
  const root = document.documentElement;
  for (const [property, value] of Object.entries(themeVariables(theme))) root.style.setProperty(property, value);
  root.style.colorScheme = theme.mode;
  root.dataset.theme = theme.id;
}

// This non-sensitive cache avoids a flash while the saved preferences load.
export function initialTheme(): ThemeId {
  try { const cached = localStorage.getItem('c0dex.theme'); return isThemeId(cached) ? cached : DEFAULT_THEME; }
  catch { return DEFAULT_THEME; }
}

export function rememberTheme(id: ThemeId): void {
  try { localStorage.setItem('c0dex.theme', id); } catch { /* Main-process preferences remain authoritative. */ }
}
