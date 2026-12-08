import { expect, test } from '@playwright/test';
import { decodeEnvelope, encodeEnvelope } from '../src/lib/shapedTransport';

// Runs against the client alone; real xterm, browser permissions and system clipboard.
test('terminal OSC 52 writes the clipboard and never repeats during replay', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('**/api/auth/session', route => route.fulfill({ json: { authenticated: true, expiresAt: 4102444800 } }));
  await page.route('**/api/terminals', route => route.fulfill({ json: [{ id: 'clipboard-test', title: 'Clipboard test',
    state: 'running', attached: false, rows: 24, cols: 80, createdAt: new Date().toISOString(), lastConnectedAt: null }] }));
  const text = 'Copied from terminal: 雪 Ω\nsecond line';
  const output = Buffer.from(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
  let sendOutput: (bytes: Buffer) => void;
  let connections = 0;
  await page.routeWebSocket('**/api/terminals/*/stream', ws => {
    const replay = connections++ > 0;
    ws.onMessage(message => {
      const decoded = typeof message === 'string' ? message : decodeEnvelope(Uint8Array.from(message).buffer);
      if (typeof decoded !== 'string' || JSON.parse(decoded).type !== 'attach') return;
      const shaped = typeof message !== 'string';
      const send = (value: object) => ws.send(shaped ? Buffer.from(encodeEnvelope(2, new TextEncoder().encode(JSON.stringify(value)))) : JSON.stringify(value));
      sendOutput = bytes => ws.send(shaped ? Buffer.from(encodeEnvelope(1, bytes)) : bytes);
      send({ type: 'ready', rows: 24, cols: 80, restoreBytes: replay ? output.length : 0,
        restoreKind: 'recent_output', historyTruncated: false, scrollbackLines: 1000 });
      if (replay) sendOutput(output);
      send({ type: 'restore_complete' });
    });
  });
  await page.goto('/'); await page.bringToFront();
  await expect(page.getByRole('status')).toContainText('Connected');
  await page.locator('.xterm-helper-textarea').focus();
  sendOutput!(output.subarray(0, 9)); sendOutput!(output.subarray(9));
  await expect(page.getByText('Copied to clipboard', { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  await page.evaluate(() => navigator.clipboard.writeText('keep this clipboard'));
  await page.reload();
  await expect(page.getByRole('status')).toContainText('Connected');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('keep this clipboard');
  await expect(page.getByText('Copied to clipboard', { exact: true })).toHaveCount(0);
});
