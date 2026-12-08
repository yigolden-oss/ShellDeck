import { expect, test } from '@playwright/test';

for (const shaped of [false, true]) {
  test(`${shaped ? 'shaped' : 'v3'} sleeping tab immediately reconnects and restores its existing shell`, async ({ page }) => {
    const protocol = shaped ? 'shelldeck.terminal.v4.shaped' : 'shelldeck.terminal.v3';
    await page.route('**/api/auth/session', route => route.fulfill({ json: { authenticated: true, expiresAt: 4102444800 } }));
    let mutations = 0, connections = 0, acknowledged = 0;
    const input: Buffer[] = [];
    const output = Buffer.from('SLEEP_RESTORED_MARKER\r\n');
    await page.route('**/api/terminals', route => {
      if (route.request().method() !== 'GET') mutations++;
      return route.fulfill({ json: [{ id: 'resume-test', title: 'Resume test', defaultTitle: 'Resume test', isTitleCustom: false,
        state: 'running', attached: false, rows: 24, cols: 80, createdAt: new Date().toISOString(), lastConnectedAt: null }] });
    });
    function envelope(kind: number, payload: Buffer) {
      const frame = Buffer.alloc([256, 512, 1024, 2048, 4096, 8192, 16384, 32768].find(size => size >= payload.length + 5)!);
      frame[0] = kind; frame.writeUInt32BE(payload.length, 1); payload.copy(frame, 5);
      return frame;
    }
    await page.routeWebSocket('**/api/terminals/resume-test/stream', ws => {
      const replay = connections++ > 0;
      const control = (value: object) => {
        const text = JSON.stringify(value);
        ws.send(shaped ? envelope(2, Buffer.from(text)) : text);
      };
      ws.onMessage(message => {
        if (shaped) {
          if (typeof message === 'string') throw new Error('Expected a shaped envelope');
          if (message[0] === 0) return;
          const payload = message.subarray(5, 5 + message.readUInt32BE(1));
          if (message[0] === 1) { input.push(payload); return; }
          message = payload.toString();
        }
        if (typeof message !== 'string') { input.push(message); return; }
        const request = JSON.parse(message);
        if (request.type === 'ack') acknowledged += request.bytes;
        if (request.type !== 'attach') return;
        control({ type: 'ready', rows: 24, cols: 80, restoreBytes: replay ? output.length : 0,
          restoreKind: 'snapshot', historyTruncated: false, scrollbackLines: 1000 });
        if (replay) ws.send(shaped ? envelope(1, output) : output);
        control({ type: 'restore_complete' });
      });
    });
    // Install after routing so the wrapper uses Playwright's mocked constructor.
    await page.addInitScript(protocol => {
      const Original = window.WebSocket;
      window.WebSocket = class extends Original {
        constructor(url: string | URL) { super(url, [protocol]); }
      };
    }, protocol);
    await page.goto('/');
    await expect(page.getByRole('status')).toContainText('Connected · screen restored');
    await page.getByRole('button', { name: 'Find in terminal' }).click();
    await page.getByRole('textbox', { name: 'Find text' }).fill('SLEEP_RESTORED_MARKER');
    await expect(page.getByRole('search')).toContainText('No matches');
    const now = Date.now();
    await page.clock.setFixedTime(now);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.clock.setFixedTime(now + 15000);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      for (const event of ['focus', 'pageshow', 'online']) window.dispatchEvent(new Event(event));
    });
    await expect.poll(() => connections, { timeout: 1000 }).toBe(2);
    await expect(page.getByRole('status')).toContainText('Connected · screen restored');
    await expect.poll(() => acknowledged).toBe(output.length);
    // Search reads the real xterm buffer even when the renderer uses a canvas.
    await expect(page.getByRole('textbox', { name: 'Find text' })).toHaveValue('SLEEP_RESTORED_MARKER');
    await expect(page.getByRole('search')).toContainText('1 / 1');
    await page.getByRole('button', { name: 'Close search', exact: true }).click();
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.insertText('input after sleep');
    await expect.poll(() => Buffer.concat(input).toString()).toBe('input after sleep');
    expect(connections).toBe(2); expect(mutations).toBe(0);
  });
}
