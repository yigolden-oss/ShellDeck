import { csrf } from './auth';

export const imageMaxBytes = 10 * 1024 * 1024;
export const imageMaxPixels = 16_000_000;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export type ImagePaste = (image: Blob, signal: AbortSignal) => Promise<void>;

export function clipboardImages(data: DataTransfer | null | undefined): File[] {
  return Array.from(data?.items ?? []).filter(item => item.kind === 'file' && item.type.startsWith('image/'))
    .map(item => item.getAsFile()).filter((file): file is File => file !== null);
}

export async function normalizeClipboardImage(image: Blob, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  if (!imageTypes.has(image.type)) throw new Error('Use a PNG, JPEG, WebP, or GIF image.');
  if (image.size > imageMaxBytes) throw new Error('Image exceeds the 10 MiB limit.');
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(image); }
  catch { throw new Error('Unable to decode this image.'); }
  try {
    signal.throwIfAborted();
    if (!bitmap.width || !bitmap.height || bitmap.width > 8192 || bitmap.height > 8192 || bitmap.width * bitmap.height > imageMaxPixels)
      throw new Error('Image exceeds the 16 million pixel or 8192 pixel dimension limit.');
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Unable to prepare this image.');
    context.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    signal.throwIfAborted();
    if (!png) throw new Error('Unable to prepare this image.');
    if (png.size > imageMaxBytes) throw new Error('PNG image exceeds the 10 MiB limit.');
    return png;
  } finally { bitmap.close(); }
}

export async function uploadClipboardImage(id: string, attachmentId: string, png: Blob, signal: AbortSignal): Promise<void> {
  const token = await csrf();
  signal.throwIfAborted();
  const response = await fetch(`/api/terminals/${encodeURIComponent(id)}/clipboard/image`, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
    headers: { 'Content-Type': 'image/png', 'X-CSRF-TOKEN': token, 'X-Terminal-Attachment': attachmentId }, body: png,
  });
  if (response.status === 401) throw new Error('Your login expired. Sign in again to paste an image.');
  if (response.status === 409 || response.status === 404) throw new Error('Terminal connection changed. Paste the image again when connected.');
  if (response.status === 413) throw new Error('Image exceeds the server upload limit.');
  if (response.status === 503) throw new Error('Native image clipboard is unavailable. Check the server clipboard processes.');
  if (!response.ok) throw new Error('Image upload failed. Try pasting again.');
}
