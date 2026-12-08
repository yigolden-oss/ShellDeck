import { afterEach, describe, expect, it, vi } from 'vitest';
import { linkActivation, linkHint, openLink, safeLink } from './links';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe('terminal links', () => {
  it.each(['https://example.com/a?b=1#c', 'http://localhost:5128'])('accepts %s', uri => expect(safeLink(uri)?.href).toBeTruthy());
  it.each(['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'ftp://example.com', 'example.com', ''])('rejects %s', uri => {
    expect(safeLink(uri)).toBeNull();
  });
  it('opens in a separate browsing context without an opener', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    expect(openLink('https://example.com')).toBe(true);
    expect(open).toHaveBeenCalledWith('https://example.com/', '_blank', 'noopener,noreferrer');
    expect(openLink('javascript:void 0')).toBe(false); expect(open).toHaveBeenCalledOnce();
  });
  it('requires a modifier and names the right one', () => {
    expect(linkActivation({ ctrlKey: false, metaKey: false })).toBe(false);
    expect(linkActivation({ ctrlKey: true, metaKey: false })).toBe(true);
    expect(linkActivation({ ctrlKey: false, metaKey: true })).toBe(true);
    vi.stubGlobal('navigator', { platform: 'MacIntel' }); expect(linkHint()).toBe('⌘+click to open link');
    vi.stubGlobal('navigator', { platform: 'Linux x86_64' }); expect(linkHint()).toBe('Ctrl+click to open link');
  });
});
