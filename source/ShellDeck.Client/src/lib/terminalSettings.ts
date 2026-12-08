export type CursorStyle = 'block' | 'bar' | 'underline';
export const cursorStyles: readonly CursorStyle[] = ['block', 'bar', 'underline'];

export type TerminalPrefs = {
  /** Row height as a multiple of the font height. 1 keeps block-drawn images free of gaps. */
  lineHeight: number;
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  copyOnSelect: boolean;
  confirmMultilinePaste: boolean;
};

export const defaultPrefs: TerminalPrefs = {
  lineHeight: 1, cursorStyle: 'block', cursorBlink: true, copyOnSelect: false, confirmMultilinePaste: true,
};
export const lineHeights = { min: 1, max: 1.5, step: 0.05 } as const;
const prefsKey = 'shelldeck.terminalPrefs';

export function clampLineHeight(value: number): number {
  if (!Number.isFinite(value)) return defaultPrefs.lineHeight;
  const clamped = Math.min(lineHeights.max, Math.max(lineHeights.min, value));
  return Math.round(clamped * 100) / 100;
}

export function loadPrefs(): TerminalPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(prefsKey) ?? '{}') as Partial<Record<keyof TerminalPrefs, unknown>> | null;
    if (!raw || typeof raw !== 'object') return defaultPrefs;
    return {
      lineHeight: typeof raw.lineHeight === 'number' ? clampLineHeight(raw.lineHeight) : defaultPrefs.lineHeight,
      cursorStyle: cursorStyles.includes(raw.cursorStyle as CursorStyle) ? raw.cursorStyle as CursorStyle : defaultPrefs.cursorStyle,
      cursorBlink: typeof raw.cursorBlink === 'boolean' ? raw.cursorBlink : defaultPrefs.cursorBlink,
      copyOnSelect: typeof raw.copyOnSelect === 'boolean' ? raw.copyOnSelect : defaultPrefs.copyOnSelect,
      confirmMultilinePaste: typeof raw.confirmMultilinePaste === 'boolean' ? raw.confirmMultilinePaste : defaultPrefs.confirmMultilinePaste,
    };
  } catch { return defaultPrefs; }
}

export function savePrefs(prefs: TerminalPrefs) {
  try {
    const changed = (Object.keys(defaultPrefs) as (keyof TerminalPrefs)[]).filter(key => prefs[key] !== defaultPrefs[key]);
    if (!changed.length) localStorage.removeItem(prefsKey);
    else localStorage.setItem(prefsKey, JSON.stringify(Object.fromEntries(changed.map(key => [key, prefs[key]]))));
  } catch { /* Preference persistence is optional. */ }
}
