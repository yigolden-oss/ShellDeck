import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';

// Exercise the production UI and real xterm/search addon with deterministic terminal bytes.
async function terminalFixture(page: Page) {
  await page.route('**/api/auth/session', route => route.fulfill({ json: { authenticated: true, expiresAt: 4102444800 } }));
  await page.route('**/api/terminals', route => route.fulfill({ json: [{ id: 'search-test', title: 'Search test',
    state: 'running', attached: false, rows: 24, cols: 80, createdAt: new Date().toISOString(), lastConnectedAt: null }] }));
  let socket: WebSocketRoute, acknowledged = 0, restoration = Buffer.alloc(0), connections = 0;
  const input: Buffer[] = [];
  await page.routeWebSocket('**/api/terminals/*/stream', ws => {
    socket = ws; connections++;
    ws.onMessage(message => {
      if (typeof message !== 'string') { input.push(message); return; }
      const control = JSON.parse(message);
      if (control.type === 'ack') acknowledged += control.bytes;
      if (control.type !== 'attach') return;
      ws.send(JSON.stringify({ type: 'ready', rows: 24, cols: 80, restoreBytes: restoration.length,
        restoreKind: 'snapshot', historyTruncated: false, scrollbackLines: 1000 }));
      if (restoration.length) ws.send(restoration);
      ws.send(JSON.stringify({ type: 'restore_complete' }));
    });
  });
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Connected');
  return {
    async output(text: string) {
      const bytes = Buffer.from(text); const expected = acknowledged + bytes.length;
      for (let i = 0; i < bytes.length; i += 16384) socket!.send(bytes.subarray(i, i + 16384));
      await expect.poll(() => acknowledged).toBe(expected);
    },
    restore(text: string) { restoration = Buffer.from(text); },
    input, connections: () => connections,
  };
}

test('literal search navigates wrapped Unicode matches without sending input or changing connections', async ({ page }) => {
  const fixture = await terminalFixture(page);
  await fixture.output('Needle\r\nNEEDLE\r\na.*b\r\n' + 'x'.repeat(77) + '雪Ωwrapped\r\n');
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('Control+Shift+f');
  const field = page.getByRole('textbox', { name: 'Find text' }), bar = page.getByRole('search');
  await expect(field).toBeFocused(); await field.fill('needle');
  await expect(bar).toContainText('1 / 2');
  await field.press('Enter'); await expect(bar).toContainText('2 / 2');
  await field.press('Enter'); await expect(bar).toContainText('1 / 2');
  await field.press('Shift+Enter'); await expect(bar).toContainText('2 / 2');
  await page.getByRole('button', { name: 'Next match' }).click(); await expect(bar).toContainText('1 / 2');
  await expect(field).toBeFocused();
  await field.fill('a.*b'); await expect(bar).toContainText('1 / 1');
  await field.fill('雪Ωwrapped'); await expect(bar).toContainText('1 / 1');
  await page.setViewportSize({ width: 900, height: 700 });
  await expect(bar).toContainText('1 / 1'); await expect(field).toBeFocused();
  await field.fill('absent'); await expect(bar).toContainText('No matches');
  await field.fill(''); await expect(page.getByRole('button', { name: 'Next match' })).toBeDisabled();
  await field.fill('needle'); await expect(bar).toContainText('1 / 2');
  await field.press('Escape'); await expect(bar).toHaveCount(0);
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
  await page.getByRole('button', { name: 'Find in terminal' }).click(); await expect(field).toHaveValue('needle');
  await page.getByRole('button', { name: 'Close search', exact: true }).focus();
  await page.keyboard.press('Enter'); await expect(bar).toHaveCount(0);
  expect(fixture.input).toHaveLength(0); expect(fixture.connections()).toBe(1);
});

test('search follows live output, buffer changes and eviction and bounds highlights', async ({ page }) => {
  const fixture = await terminalFixture(page);
  await fixture.output('needle\r\nneedle\r\n');
  await page.getByRole('button', { name: 'Find in terminal' }).click();
  const field = page.getByRole('textbox', { name: 'Find text' }), bar = page.getByRole('search');
  await field.fill('needle'); await expect(bar).toContainText('1 / 2');
  await fixture.output('needle\r\n'); await expect(bar).toContainText('1 / 3'); await expect(field).toBeFocused();
  await fixture.output('\x1b[?1049h\x1b[2J\x1b[Halternate');
  await expect(bar).toContainText('No matches');
  await field.fill('alternate'); await expect(bar).toContainText('1 / 1');
  await fixture.output('\x1b[?1049l'); await expect(bar).toContainText('No matches');
  await field.fill('needle'); await expect(bar).toContainText('1 / 3');
  await fixture.output('filler\r\n'.repeat(1100)); await expect(bar).toContainText('No matches');
  await field.fill('filler'); await expect(bar).toContainText('Many matches—refine search');
  await expect(page.getByRole('button', { name: 'Next match' })).toBeEnabled();
  await field.press('Enter'); await expect(field).toBeFocused();
});

test('search includes restored history and resets the query on page reload', async ({ page }) => {
  const fixture = await terminalFixture(page);
  const output = 'RESTORED_NEEDLE\r\n' + 'history\r\n'.repeat(80);
  await fixture.output(output); fixture.restore(output);
  await page.getByRole('button', { name: 'Find in terminal' }).click();
  await page.getByRole('textbox', { name: 'Find text' }).fill('restored_needle');
  await expect(page.getByRole('search')).toContainText('1 / 1');
  await page.reload(); await expect(page.getByRole('status')).toContainText('Connected');
  await expect(page.getByRole('search')).toHaveCount(0);
  await page.getByRole('button', { name: 'Find in terminal' }).click();
  const field = page.getByRole('textbox', { name: 'Find text' });
  await expect(field).toHaveValue(''); await field.fill('restored_needle');
  await expect(page.getByRole('search')).toContainText('1 / 1');
});
