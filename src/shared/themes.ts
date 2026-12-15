export const THEME_IDS = ['graphite', 'ocean', 'forest', 'violet', 'rose', 'daylight', 'sand', 'mint'] as const;
export type ThemeId = typeof THEME_IDS[number];
export const DEFAULT_THEME: ThemeId = 'graphite';
export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && (THEME_IDS as readonly string[]).includes(value);
}

const dark = {
  background: '#181a1e', sidebar: '#202227', surface: '#23262c', elevated: '#2b2e35',
  hover: '#32363e', selected: '#353b47', input: '#202329', code: '#131519',
  border: '#373b44', borderStrong: '#555c6a', text: '#eceef3', secondary: '#b9bfcb', muted: '#8c95a5',
  accent: '#c9d2e3', accentHover: '#e0e7f3', onAccent: '#1c2534', accentSoft: '#303b4d', accentText: '#c0d0ee',
  success: '#a7dfbb', successBg: '#193728', danger: '#f3b3b9', dangerBg: '#43272e', dangerBorder: '#9c5665',
  warning: '#efd4a3', warningBg: '#433727', warningBorder: '#8e7248', info: '#b4cdf1', infoBg: '#25354e',
  overlay: '#06080dcc', scrollbar: '#505661',
};
const light: typeof dark = {
  background: '#f6f8fc', sidebar: '#edf1f8', surface: '#ffffff', elevated: '#eef2f9',
  hover: '#e4eaf5', selected: '#dce7fc', input: '#ffffff', code: '#edf1f8',
  border: '#d3dbe8', borderStrong: '#aab8d0', text: '#1e293b', secondary: '#4d5d75', muted: '#64748b',
  accent: '#2563eb', accentHover: '#1d4ed8', onAccent: '#ffffff', accentSoft: '#dce7fc', accentText: '#2457c5',
  success: '#21633c', successBg: '#e2f3e8', danger: '#a32d42', dangerBg: '#fbe5e8', dangerBorder: '#d99ca7',
  warning: '#765112', warningBg: '#fff1d3', warningBorder: '#d1b374', info: '#28599b', infoBg: '#e0ecfc',
  overlay: '#18213688', scrollbar: '#b1bed1',
};

export interface Theme {
  id: ThemeId;
  mode: 'dark' | 'light';
  colors: typeof dark;
}

export const THEMES: readonly Theme[] = [
  { id: 'graphite', mode: 'dark', colors: dark },
  { id: 'ocean', mode: 'dark', colors: { ...dark,
    background: '#101c2c', sidebar: '#142339', surface: '#192b42', elevated: '#20344e', hover: '#283f5e', selected: '#294b70',
    input: '#14263c', code: '#0c1725', border: '#2b4260', borderStrong: '#49688f',
    accent: '#91c8fa', accentHover: '#b4ddff', onAccent: '#112c46', accentSoft: '#203e5e', accentText: '#a8d3fb',
  } },
  { id: 'forest', mode: 'dark', colors: { ...dark,
    background: '#141f1c', sidebar: '#1b2923', surface: '#22312a', elevated: '#2b3c33', hover: '#34483b', selected: '#355442',
    input: '#1b2923', code: '#0f1915', border: '#354b3e', borderStrong: '#557763',
    accent: '#a4d5a5', accentHover: '#c0e6b9', onAccent: '#193b25', accentSoft: '#2d4835', accentText: '#b2ddb5',
  } },
  { id: 'violet', mode: 'dark', colors: { ...dark,
    background: '#1c1828', sidebar: '#262034', surface: '#2e263e', elevated: '#382f4c', hover: '#443857', selected: '#514367',
    input: '#251f34', code: '#161220', border: '#493d5c', borderStrong: '#77608f',
    accent: '#c6b4f4', accentHover: '#ded1ff', onAccent: '#35234f', accentSoft: '#47365e', accentText: '#d5c4fc',
  } },
  { id: 'rose', mode: 'dark', colors: { ...dark,
    background: '#251a20', sidebar: '#30232b', surface: '#392a34', elevated: '#44333e', hover: '#513d49', selected: '#614252',
    input: '#30222b', code: '#1c1419', border: '#56404d', borderStrong: '#866174',
    accent: '#edb2c8', accentHover: '#f9cfdf', onAccent: '#492235', accentSoft: '#563447', accentText: '#f3c3d6',
  } },
  { id: 'daylight', mode: 'light', colors: light },
  { id: 'sand', mode: 'light', colors: { ...light,
    background: '#faf7f0', sidebar: '#f0eade', surface: '#fffcf5', elevated: '#f1eadc', hover: '#eae0cc', selected: '#ead9b9',
    input: '#fffcf5', code: '#f0eade', border: '#dfd4c0', borderStrong: '#b7a589', text: '#3c3326', secondary: '#665842', muted: '#7b6a50',
    accent: '#8d601c', accentHover: '#754c12', onAccent: '#ffffff', accentSoft: '#efe1c7', accentText: '#805318', scrollbar: '#c8b99f',
  } },
  { id: 'mint', mode: 'light', colors: { ...light,
    background: '#f3f9f6', sidebar: '#e5f0e9', surface: '#fcfffd', elevated: '#e8f2ec', hover: '#dbeadf', selected: '#cee5d7',
    input: '#fcfffd', code: '#e8f2ec', border: '#cbded2', borderStrong: '#9cbcab', text: '#20382d', secondary: '#486555', muted: '#607a6c',
    accent: '#26704c', accentHover: '#1c593b', onAccent: '#ffffff', accentSoft: '#d7ebdf', accentText: '#256447', scrollbar: '#a5c4b2',
  } },
];

export function getTheme(id: unknown): Theme {
  return THEMES.find(theme => theme.id === id) ?? THEMES[0];
}

export function themeVariables(theme: Theme): Record<string, string> {
  return Object.fromEntries(Object.entries(theme.colors).map(([key, value]) => [`--color-${key}`, value]));
}

export function terminalTheme(theme: Theme) {
  const c = theme.colors;
  return {
    background: c.background, foreground: c.text, cursor: c.accent, cursorAccent: c.onAccent,
    selectionBackground: c.selected, selectionForeground: c.text,
    black: c.code, brightBlack: c.muted, red: c.danger, brightRed: c.danger,
    green: c.success, brightGreen: c.success, yellow: c.warning, brightYellow: c.warning,
    blue: c.info, brightBlue: c.info, magenta: c.accentText, brightMagenta: c.accent,
    cyan: c.accentText, brightCyan: c.accent, white: c.secondary, brightWhite: c.text,
  };
}
