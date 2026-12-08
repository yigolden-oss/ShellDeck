import { afterEach, describe, expect, it, vi } from 'vitest';
import { clipboardImages, imageMaxBytes, normalizeClipboardImage, uploadClipboardImage } from './imageClipboard';
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function decoder(width = 2, height = 2, png = new Blob(['png'], { type: 'image/png' })) {
  const close = vi.fn();
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width, height, close }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(png));
  return close;
}
describe('native image clipboard', () => {
  it('extracts image files without treating text or unrelated files as images', () => {
    const image = new File(['image'], 'a.png', { type: 'image/png' });
    expect(clipboardImages({ items: [
      { kind: 'string', type: 'text/plain' },
      { kind: 'file', type: 'text/plain' },
      { kind: 'file', type: 'image/png', getAsFile: () => image },
    ] } as unknown as DataTransfer)).toEqual([image]);
    expect(clipboardImages(null)).toEqual([]);
  });
  it.each(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])('normalizes %s to PNG and releases the bitmap', async type => {
    const close = decoder();
    const result = await normalizeClipboardImage(new Blob(['input'], { type }), new AbortController().signal);
    expect(result.type).toBe('image/png'); expect(close).toHaveBeenCalledOnce();
  });
  it('rejects unsupported formats, input size, dimensions, and encoded size', async () => {
    const signal = new AbortController().signal;
    await expect(normalizeClipboardImage(new Blob(['svg'], { type: 'image/svg+xml' }), signal)).rejects.toThrow('Use a PNG');
    await expect(normalizeClipboardImage(new Blob([new Uint8Array(imageMaxBytes + 1)], { type: 'image/png' }), signal)).rejects.toThrow('10 MiB');
    const close = decoder(5000, 5000);
    await expect(normalizeClipboardImage(new Blob(['png'], { type: 'image/png' }), signal)).rejects.toThrow('pixel');
    expect(close).toHaveBeenCalledOnce();
    decoder(2, 2, new Blob([new Uint8Array(imageMaxBytes + 1)], { type: 'image/png' }));
    await expect(normalizeClipboardImage(new Blob(['png'], { type: 'image/png' }), signal)).rejects.toThrow('10 MiB');
  });
  it('stops canceled normalization and uploads', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(normalizeClipboardImage(new Blob(['png'], { type: 'image/png' }), controller.signal)).rejects.toHaveProperty('name', 'AbortError');
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ token: 'csrf' }) }); vi.stubGlobal('fetch', fetch);
    await expect(uploadClipboardImage('id', 'lease', new Blob(), controller.signal)).rejects.toHaveProperty('name', 'AbortError');
    expect(fetch).toHaveBeenCalledOnce();
  });
  it('uploads raw PNG with CSRF and attachment generation', async () => {
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'csrf' }) }).mockResolvedValueOnce({ ok: true, status: 204 });
    vi.stubGlobal('fetch', fetch);
    const png = new Blob(['png'], { type: 'image/png' }); const signal = new AbortController().signal;
    await uploadClipboardImage('terminal', 'attachment', png, signal);
    expect(fetch).toHaveBeenLastCalledWith('/api/terminals/terminal/clipboard/image', expect.objectContaining({
      body: png, signal, headers: { 'Content-Type': 'image/png', 'X-CSRF-TOKEN': 'csrf', 'X-Terminal-Attachment': 'attachment' },
    }));
  });
  it.each([401, 404, 409, 413, 503, 500])('reports upload failure %s', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ token: 'csrf' }) }).mockResolvedValueOnce({ ok: false, status }));
    await expect(uploadClipboardImage('id', 'lease', new Blob(), new AbortController().signal)).rejects.toThrow();
  });
});
