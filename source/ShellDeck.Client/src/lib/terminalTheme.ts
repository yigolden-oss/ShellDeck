import type { ITheme } from '@xterm/xterm';

// Mirrors the design tokens in src/style.css (canvas, fg, accent).
export const terminalTheme: ITheme = {
  background: '#0b0e14',
  foreground: '#d8dee9',
  cursor: '#34d399',
  cursorAccent: '#0b0e14',
  selectionBackground: 'rgba(52, 211, 153, 0.28)',
  selectionInactiveBackground: 'rgba(143, 152, 168, 0.22)',
  black: '#1d232e',
  red: '#f7768e',
  green: '#7fd99a',
  yellow: '#e5c07b',
  blue: '#7aa2f7',
  magenta: '#c099f5',
  cyan: '#6fd3e3',
  white: '#c5cbd6',
  brightBlack: '#566072',
  brightRed: '#ff94a7',
  brightGreen: '#a6f0b9',
  brightYellow: '#f5d79e',
  brightBlue: '#a2bfff',
  brightMagenta: '#d7bcff',
  brightCyan: '#9ee8f2',
  brightWhite: '#f2f4f8',
};

export const terminalFontFamily = '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace';

export const fontSizes = { min: 10, max: 28, default: 14 } as const;
const fontSizeKey = 'shelldeck.terminalFontSize';

export function clampFontSize(value: number): number {
  return Math.min(fontSizes.max, Math.max(fontSizes.min, Math.round(value)));
}
export function loadFontSize(): number {
  try {
    const value = Number(localStorage.getItem(fontSizeKey));
    return Number.isFinite(value) && value > 0 ? clampFontSize(value) : fontSizes.default;
  } catch { return fontSizes.default; }
}
export function saveFontSize(value: number) {
  try {
    if (value === fontSizes.default) localStorage.removeItem(fontSizeKey);
    else localStorage.setItem(fontSizeKey, String(value));
  } catch { /* Font size persistence is optional. */ }
}

/** Resolves once the terminal font is usable (or after a timeout), so xterm measures the right glyphs. */
export function terminalFontReady(timeout = 3000): Promise<void> {
  const fonts = typeof document === 'undefined' ? undefined : document.fonts;
  if (!fonts?.load) return Promise.resolve();
  return Promise.race([
    fonts.load(`${fontSizes.default}px "JetBrains Mono Variable"`).then(() => undefined),
    new Promise<void>(resolve => setTimeout(resolve, timeout)),
  ]).catch(() => undefined);
}
