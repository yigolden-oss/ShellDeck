import { describe, expect, it } from 'vitest';
import { matchShortcut, shortcutGroups } from './shortcuts';

const keys = (code: string, init: object = {}) => ({ code, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, ...init });
describe('keyboard shortcuts', () => {
  it('toggles focus mode with Alt+Shift+F without taking the find shortcut', () => {
    expect(matchShortcut(keys('KeyF', { altKey: true, shiftKey: true }))).toEqual({ type: 'focus' });
    expect(matchShortcut(keys('KeyF', { ctrlKey: true, shiftKey: true }))).toEqual({ type: 'find' });
    expect(matchShortcut(keys('KeyF', { altKey: true }))).toBeNull();
    expect(matchShortcut(keys('KeyF', { altKey: true, shiftKey: true, ctrlKey: true }))).toBeNull();
  });
  it('documents every shortcut once', () => {
    const labels = shortcutGroups.flatMap(group => group.items.map(item => item.label));
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toEqual(expect.arrayContaining([expect.stringMatching(/focus mode/i), expect.stringMatching(/copy selection/i)]));
  });
});
