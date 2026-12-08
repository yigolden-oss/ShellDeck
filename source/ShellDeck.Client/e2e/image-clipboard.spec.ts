import { expect, test } from '@playwright/test';
import { decodeEnvelope, encodeEnvelope } from '../src/lib/shapedTransport';

// Real browser clipboard, image decoding and xterm input; the server is mocked.
test('image clipboard paste and drop upload PNG and send raw Ctrl+V', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('**/api/auth/session', route => route.fulfill({ json: { authenticated: true, expiresAt: 4102444800 } }));
  await page.route('**/api/auth/csrf', route => route.fulfill({ json: { token: 'csrf-test' } }));
  await page.route('**/api/terminals', route => route.fulfill({ json: [{ id: 'image-test', title: 'Image test', defaultTitle: 'Image test', isTitleCustom: false,
    state: 'running', attached: false, rows: 24, cols: 80, createdAt: new Date().toISOString(), lastConnectedAt: null }] }));
  let uploads = 0, triggers = 0;
  await page.route('**/api/terminals/image-test/clipboard/image', async route => {
    const request = route.request();
    expect(request.headers()['content-type']).toBe('image/png');
    expect(request.headers()['x-csrf-token']).toBe('csrf-test');
    expect(request.headers()['x-terminal-attachment']).toBe('image-attachment');
    expect(request.postDataBuffer()!.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    uploads++; await route.fulfill({ status: 204 });
  });
  await page.routeWebSocket('**/api/terminals/*/stream', socket => {
    socket.onMessage(message => {
      const decoded = typeof message === 'string' ? message : decodeEnvelope(Uint8Array.from(message).buffer);
      if (decoded === null) return;
      if (typeof decoded !== 'string') {
        expect(Buffer.from(decoded)).toEqual(Buffer.from([0x16])); triggers++; return;
      }
      const send = (value: object) => socket.send(typeof message === 'string' ? JSON.stringify(value) : Buffer.from(encodeEnvelope(2, new TextEncoder().encode(JSON.stringify(value)))));
      const control = JSON.parse(decoded);
      if (control.type !== 'attach') return;
      send({ type: 'ready', rows: 24, cols: 80, restoreBytes: 0,
        restoreKind: 'snapshot', historyTruncated: false, scrollbackLines: 1000,
        nativeImageClipboard: true, attachmentId: 'image-attachment' });
      send({ type: 'restore_complete' });
    });
  });
  await page.goto('/'); await page.bringToFront();
  await expect(page.getByRole('status')).toContainText('Connected');
  const input = page.locator('.xterm-helper-textarea');
  await input.focus();
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 3; canvas.height = 3;
    const context = canvas.getContext('2d')!; context.fillStyle = 'red'; context.fillRect(0, 0, 3, 3);
    const png = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png, 'text/plain': new Blob(['unwanted text'], { type: 'text/plain' }) })]);
  });
  await input.press('Control+v');
  await expect.poll(() => uploads).toBe(1); await expect.poll(() => triggers).toBe(1);
  // Menu paste reads the same image via the async clipboard API.
  await page.locator('.xterm-screen').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Paste' }).click();
  await expect.poll(() => uploads).toBe(2); await expect.poll(() => triggers).toBe(2);
  // A file drop passes through the same decoder/upload flow.
  await input.evaluate(async element => {
    const items = await navigator.clipboard.read(); const png = await items[0].getType('image/png');
    const data = new DataTransfer(); data.items.add(new File([png], 'drop.png', { type: 'image/png' }));
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  await expect.poll(() => uploads).toBe(3); await expect.poll(() => triggers).toBe(3);
});
