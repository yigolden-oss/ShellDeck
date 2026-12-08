import { beforeEach, describe, expect, it } from 'vitest';
import { clampLineHeight, defaultPrefs, loadPrefs, savePrefs } from './terminalSettings';

beforeEach(() => localStorage.clear());
describe('terminal preferences', () => {
  it('defaults to gap-free rows', () => {
    expect(defaultPrefs.lineHeight).toBe(1);
    expect(loadPrefs()).toEqual(defaultPrefs);
  });
  it('stores only what differs from the defaults', () => {
    savePrefs({ ...defaultPrefs, cursorStyle: 'underline', lineHeight: 1.2 });
    expect(JSON.parse(localStorage.getItem('shelldeck.terminalPrefs')!)).toEqual({ lineHeight: 1.2, cursorStyle: 'underline' });
    expect(loadPrefs()).toEqual({ ...defaultPrefs, cursorStyle: 'underline', lineHeight: 1.2 });
    savePrefs(defaultPrefs);
    expect(localStorage.getItem('shelldeck.terminalPrefs')).toBeNull();
  });
  it.each(['not json', 'null', '[]', '7', '{"lineHeight":"2","cursorStyle":1,"cursorBlink":"no"}'])('falls back to defaults for %s', value => {
    localStorage.setItem('shelldeck.terminalPrefs', value);
    expect(loadPrefs()).toEqual(defaultPrefs);
  });
  it('ignores and removes the obsolete browser shaping preference', () => {
    localStorage.setItem('shelldeck.terminalPrefs', '{"trafficShaping":true,"cursorBlink":false}');
    expect(loadPrefs()).toEqual({ ...defaultPrefs, cursorBlink: false });
    savePrefs(loadPrefs());
    expect(JSON.parse(localStorage.getItem('shelldeck.terminalPrefs')!)).toEqual({ cursorBlink: false });
  });
  it('clamps and rounds the line height', () => {
    expect(clampLineHeight(0.5)).toBe(1);
    expect(clampLineHeight(9)).toBe(1.5);
    expect(clampLineHeight(1.2000000001)).toBe(1.2);
    expect(clampLineHeight(Number.NaN)).toBe(1);
  });
});
