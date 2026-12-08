export type Shortcut = { keys: string[]; label: string };

export const shortcutGroups: { title: string; items: Shortcut[] }[] = [
  {
    title: 'Terminals',
    items: [
      { keys: ['Ctrl', 'Shift', 'C'], label: 'Copy selection (⌘C on Mac)' },
      { keys: ['Ctrl', 'V'], label: 'Paste (⌘V on Mac; Ctrl+Shift+V also works)' },
      { keys: ['Shift', 'Insert'], label: 'Paste' },
      { keys: ['Ctrl', 'Click'], label: 'Open a link in the output (⌘Click on Mac)' },
      { keys: ['Alt', 'Shift', 'N'], label: 'New terminal' },
      { keys: ['Alt', 'Shift', 'W'], label: 'End or dismiss terminal' },
      { keys: ['Alt', 'Shift', 'R'], label: 'Rename terminal' },
      { keys: ['F2'], label: 'Rename the focused tab' },
      { keys: ['Delete'], label: 'Close the focused tab' },
    ],
  },
  {
    title: 'Navigation',
    items: [
      { keys: ['Alt', 'Shift', '['], label: 'Previous terminal' },
      { keys: ['Alt', 'Shift', ']'], label: 'Next terminal' },
      { keys: ['Alt', 'Shift', '1–9'], label: 'Jump to terminal 1–9' },
      { keys: ['←', '→'], label: 'Move between focused tabs' },
      { keys: ['Shift', '←/→'], label: 'Move the focused tab left or right' },
      { keys: ['Middle click'], label: 'Close a tab' },
    ],
  },
  {
    title: 'View',
    items: [
      { keys: ['Ctrl', 'Shift', 'F'], label: 'Find in terminal (⌘⇧F on Mac)' },
      { keys: ['Ctrl', '+'], label: 'Increase terminal font size' },
      { keys: ['Ctrl', '−'], label: 'Decrease terminal font size' },
      { keys: ['Ctrl', '0'], label: 'Reset terminal font size' },
      { keys: ['Alt', 'Shift', 'F'], label: 'Toggle focus mode (hides bars, uses full screen)' },
      { keys: ['Alt', 'Shift', '?'], label: 'Show this help' },
    ],
  },
];

export type ShortcutAction =
  | { type: 'find' } | { type: 'new' } | { type: 'close' } | { type: 'rename' } | { type: 'help' } | { type: 'focus' }
  | { type: 'previous' } | { type: 'next' } | { type: 'jump'; index: number }
  | { type: 'zoom'; step: -1 | 0 | 1 };

/** Uses physical key codes so shortcuts work regardless of layout and the Shift-modified character. */
export function matchShortcut(event: Pick<KeyboardEvent, 'code' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>): ShortcutAction | null {
  const { code, altKey, shiftKey, ctrlKey, metaKey } = event;
  if (altKey && shiftKey && !ctrlKey && !metaKey) {
    if (code === 'KeyN') return { type: 'new' };
    if (code === 'KeyW') return { type: 'close' };
    if (code === 'KeyR') return { type: 'rename' };
    if (code === 'BracketLeft') return { type: 'previous' };
    if (code === 'BracketRight') return { type: 'next' };
    if (code === 'Slash') return { type: 'help' };
    if (code === 'KeyF') return { type: 'focus' };
    const digit = /^Digit([1-9])$/.exec(code);
    if (digit) return { type: 'jump', index: Number(digit[1]) - 1 };
    return null;
  }
  if ((ctrlKey || metaKey) && !altKey) {
    if (shiftKey && code === 'KeyF') return { type: 'find' };
    if (code === 'Equal' || code === 'NumpadAdd') return { type: 'zoom', step: 1 };
    if (!shiftKey && (code === 'Minus' || code === 'NumpadSubtract')) return { type: 'zoom', step: -1 };
    if (!shiftKey && (code === 'Digit0' || code === 'Numpad0')) return { type: 'zoom', step: 0 };
  }
  return null;
}
