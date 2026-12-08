import { expect, test, type Page } from '@playwright/test';
import { readFileSync, existsSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { createHash } from 'node:crypto';

async function endTerminal(page: Page) {
  const count = await page.getByRole('tab').count();
  await page.getByRole('button', { name: 'End terminal' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Terminate', exact: true }).click();
  await expect(page.getByRole('tab')).toHaveCount(count - 1);
}

const loginAttempts: number[] = [];
async function paceLogin(page: Page) {
  // The disposable backend has the same five-per-minute login limit as deployment.
  while (loginAttempts.length && Date.now() - loginAttempts[0] >= 61000) loginAttempts.shift();
  if (loginAttempts.length >= 5) {
    await page.waitForTimeout(61000 - (Date.now() - loginAttempts[0]));
    while (loginAttempts.length && Date.now() - loginAttempts[0] >= 61000) loginAttempts.shift();
  }
  loginAttempts.push(Date.now());
}

test('application titles follow real shell output, survive detached updates, and respect manual names', async ({ page }) => {
  const credentials = JSON.parse(readFileSync(process.env.SHELLDECK_BROWSER_CREDENTIALS!, 'utf8')) as { username: string; password: string };
  await page.goto('/');
  await page.getByLabel('Username').fill(credentials.username);
  await page.getByLabel('Password').fill(credentials.password);
  await paceLogin(page);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'New terminal' }).click();
  const connected = () => expect(page.getByRole('status')).toHaveText(/^Connected · screen restored/);
  await connected();
  const initialTitle = await page.title();
  async function command(text: string) {
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.insertText(text); await page.keyboard.press('Enter');
  }
  await command("stty -echo; printf '\\033]0;Build 🐚\\007'");
  await expect(page).toHaveTitle('Build 🐚 · ShellDeck');
  await expect(page.getByRole('tab', { name: /Build 🐚/ })).toBeVisible();
  await command("printf '\\033]1;Icon only\\007'; printf '\\033]2;Test title\\033\\\\'");
  await expect(page).toHaveTitle('Test title · ShellDeck');
  await command("printf 'SEARCH_RESTORED_MARKER\\n'; printf 'history line\\n%.0s' {1..80}");
  await page.getByRole('button', { name: 'Find in terminal' }).click();
  await page.getByRole('textbox', { name: 'Find text' }).fill('search_restored_marker');
  await expect(page.getByRole('search')).toContainText('1 / 1');
  await page.reload(); await connected();
  await expect(page).toHaveTitle('Test title · ShellDeck');
  await expect(page.getByRole('search')).toHaveCount(0);
  await page.getByRole('button', { name: 'Find in terminal' }).click();
  await page.getByRole('textbox', { name: 'Find text' }).fill('search_restored_marker');
  await expect(page.getByRole('search')).toContainText('1 / 1');
  await page.getByRole('textbox', { name: 'Find text' }).press('Escape');
  // Leave enough time to detach before output updates the server-owned title.
  await command("(sleep 2; printf '\\033]2;Detached title\\007'; printf '%70000s' x) & printf '\\033]2;Waiting to detach\\007'");
  await expect(page).toHaveTitle('Waiting to detach · ShellDeck');
  await page.goto('about:blank'); await page.waitForTimeout(3000);
  await page.goto('/'); await connected();
  await expect(page).toHaveTitle('Detached title · ShellDeck');
  await command("printf '\\033]2;\\007'");
  await expect(page).toHaveTitle(initialTitle);
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.getByLabel('Terminal name').fill('Pinned shell');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveTitle('Pinned shell · ShellDeck');
  await command("printf '\\033]0;Automatic again\\007'");
  await page.reload(); await connected();
  await expect(page).toHaveTitle('Pinned shell · ShellDeck');
  await expect(page.getByRole('tab', { name: /Pinned shell/ })).toBeVisible();
  await endTerminal(page);
});

test('full-screen snapshot survives refresh, detached updates, logout and viewport resize', async ({ page }) => {
  const credentials = JSON.parse(readFileSync(process.env.SHELLDECK_BROWSER_CREDENTIALS!, 'utf8')) as { username: string; password: string };
  let output = '', snapshotCount = 0;
  page.on('websocket', socket => {
    const decoder = new StringDecoder('utf8');
    socket.on('framereceived', event => {
      if (Buffer.isBuffer(event.payload)) output += decoder.write(event.payload);
      else if (JSON.parse(event.payload).restoreKind === 'snapshot') snapshotCount++;
    });
  });
  async function login() {
    await page.getByLabel('Username').fill(credentials.username);
    await page.getByLabel('Password').fill(credentials.password);
    await paceLogin(page);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  }
  async function command(text: string) {
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.insertText(text); await page.keyboard.press('Enter');
  }
  const connected = () => expect(page.getByRole('status')).toHaveText(/^Connected · screen restored/);
  await page.goto('/'); await login();
  await page.getByRole('button', { name: 'New terminal' }).click(); await connected();
  await command('stty -echo; echo SNAPSHOT_PID=$$');
  await expect.poll(() => output).toMatch(/SNAPSHOT_PID=\d+/);
  const pid = output.match(/SNAPSHOT_PID=(\d+)/)![1];
  // A controlled full-screen program, with asynchronous output while detached.
  await command("printf '\\033[?1049h\\033[?25l\\033[2J\\033[H\\033[32mSNAPSHOT_HEADER\\033[0m\\033[3;1HREADY'; read -r -n 1; (sleep 1; printf '\\033[3;1HDETACHED_UPDATE') & read -r -n 1; wait; printf '\\033[?1049l\\033[?25h'; echo SNAPSHOT_RESUMED=$$");
  await expect.poll(() => output).toContain('SNAPSHOT_HEADER');
  await page.waitForTimeout(150);
  const screen = page.locator('.xterm-screen');
  const before = createHash('sha256').update(await screen.screenshot()).digest('hex');
  const count = snapshotCount;
  output = ''; await page.reload(); await connected();
  await expect.poll(() => snapshotCount).toBeGreaterThan(count);
  await expect.poll(() => output).toContain('SNAPSHOT_HEADER');
  await expect.poll(async () => createHash('sha256').update(await screen.screenshot()).digest('hex')).toBe(before);
  await page.locator('.xterm-helper-textarea').focus(); await page.keyboard.press('x');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await page.waitForTimeout(1500);
  output = ''; await login(); await connected();
  await expect.poll(() => output).toContain('SNAPSHOT_HEADER');
  await expect.poll(() => output).toContain('DETACHED_UPDATE');
  expect(existsSync(`/proc/${pid}`)).toBe(true);
  await page.setViewportSize({ width: 1000, height: 750 });
  await page.locator('.xterm-helper-textarea').focus(); await page.keyboard.press('q');
  await expect.poll(() => output).toContain(`SNAPSHOT_RESUMED=${pid}`);
  await command('echo INPUT_STILL_WORKS');
  await expect.poll(() => output).toContain('INPUT_STILL_WORKS');
  await endTerminal(page);
  await expect.poll(() => existsSync(`/proc/${pid}`), { timeout: 8000 }).toBe(false);
});

test('authenticated PTY supports terminal semantics, persistent refresh, reconnect and cross-tab logout', async ({ page, context }) => {
  const credentials = JSON.parse(readFileSync(process.env.SHELLDECK_BROWSER_CREDENTIALS!, 'utf8')) as { username: string; password: string };
  await page.addInitScript(() => {
    const sockets: WebSocket[] = [];
    (window as unknown as { acceptanceSockets: WebSocket[] }).acceptanceSockets = sockets;
    const Original = window.WebSocket;
    window.WebSocket = class extends Original {
      constructor(url: string | URL, protocols?: string | string[]) { super(url, protocols); sockets.push(this); }
    };
  });
  let output = '', cols = 0, rows = 0;
  page.on('websocket', socket => {
    const decoder = new StringDecoder('utf8');
    socket.on('framereceived', event => { if (Buffer.isBuffer(event.payload)) output += decoder.write(event.payload); });
    socket.on('framesent', event => {
      if (typeof event.payload === 'string' && event.payload.startsWith('{')) {
        const message = JSON.parse(event.payload) as { cols?: number; rows?: number };
        if (message.cols) { cols = message.cols; rows = message.rows!; }
      }
    });
  });
  await page.goto('/');
  await page.getByLabel('Username').fill(credentials.username);
  await page.getByLabel('Password').fill(credentials.password);
  await paceLogin(page);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New terminal' })).toBeEnabled();
  await page.getByRole('button', { name: 'New terminal' }).click();
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  async function command(text: string) {
    await page.locator('[role=tabpanel]:not([hidden]) .xterm-helper-textarea').focus();
    await page.keyboard.insertText(text); await page.keyboard.press('Enter');
  }
  await command("stty -echo; printf '\\nREADY\\n'");
  await expect.poll(() => output).toContain('\r\nREADY\r\n'); output = '';
  await command("tty; test -t 0 && test -t 1 && test -t 2 && echo TTY_OK; printf '\\033[31m雪é\\033[0m\\n'; echo SHELL_PID=$$");
  await expect.poll(() => output).toContain('TTY_OK\r\n');
  await expect.poll(() => output).toContain('\x1b[31m雪é\x1b[0m');
  await expect.poll(() => output).toMatch(/SHELL_PID=\d+/);
  const firstPid = output.match(/SHELL_PID=(\d+)/)![1];
  expect(output).toContain('/dev/pts/');
  await page.setViewportSize({ width: 1000, height: 750 });
  await expect.poll(() => cols).toBeGreaterThan(0);
  await page.waitForTimeout(300); output = '';
  await command('stty size; echo SIZE_DONE');
  await expect.poll(() => output).toContain('SIZE_DONE\r\n'); expect(output).toContain(`${rows} ${cols}`);
  output = ''; await command('sleep 30'); await page.waitForTimeout(200);
  await page.keyboard.press('Control+c'); await command('echo INTERRUPTED');
  await expect.poll(() => output).toContain('INTERRUPTED\r\n');
  output = ''; await command("printf '\\351'; sleep .1; printf '\\233\\252 SPLIT_DONE\\n'");
  await expect.poll(() => output).toContain('雪 SPLIT_DONE\r\n');
  await page.screenshot({ path: 'test-results/terminal-unicode.png' });
  output = ''; await command('top');
  await expect.poll(() => output).toContain('load average');
  await page.screenshot({ path: 'test-results/terminal-top.png' });
  await page.keyboard.press('q'); await command("printf 'FINAL_MARKER\\n'; exit 7");
  await expect(page.getByRole('status')).toHaveText('Shell exited with code 7.');
  expect(output).toContain('FINAL_MARKER\r\n');
  await expect.poll(() => existsSync(`/proc/${firstPid}`)).toBe(false);
  await page.getByRole('button', { name: 'Dismiss terminal' }).click();
  output = ''; await page.getByRole('button', { name: 'New terminal' }).click();
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  await command("stty -echo; echo SHELL_PID=$$; sleep 60 &");
  await expect.poll(() => output).toMatch(/SHELL_PID=\d+/);
  const secondPid = output.match(/SHELL_PID=(\d+)/)![1]; expect(secondPid).not.toBe(firstPid);
  await command("PERSIST_MARKER=still_here; echo PERSIST_READY");
  await expect.poll(() => output).toContain('PERSIST_READY\r\n');
  output = ''; await page.reload();
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  expect(existsSync(`/proc/${secondPid}`)).toBe(true);
  await expect.poll(() => output).toContain(`SHELL_PID=${secondPid}`);
  output = ''; await command('echo RESUMED_PID=$$ VALUE=$PERSIST_MARKER');
  await expect.poll(() => output).toContain(`RESUMED_PID=${secondPid} VALUE=still_here`);
  // Simulate transport loss without navigating or ending the backend session.
  const connections = await page.evaluate(() => {
    const sockets = (window as unknown as { acceptanceSockets: WebSocket[] }).acceptanceSockets;
    sockets.at(-1)!.close(1000, 'acceptance transport loss');
    return sockets.length;
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { acceptanceSockets: WebSocket[] }).acceptanceSockets.length)).toBeGreaterThan(connections);
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/, { timeout: 45000 });
  output = ''; await command('echo NETWORK_PID=$$');
  await expect.poll(() => output).toContain(`NETWORK_PID=${secondPid}`);
  const other = await context.newPage(); await other.goto('/');
  await expect(other.getByRole('status')).toContainText('Connected in another browser');
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(other.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  expect(existsSync(`/proc/${secondPid}`)).toBe(true);
  expect((await context.cookies()).some(cookie => cookie.name === '__Host-ShellDeck')).toBe(false);
  await page.getByLabel('Username').fill(credentials.username);
  await page.getByLabel('Password').fill(credentials.password);
  await paceLogin(page);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  output = ''; await command('echo LOGIN_PID=$$ VALUE=$PERSIST_MARKER');
  await expect.poll(() => output).toContain(`LOGIN_PID=${secondPid} VALUE=still_here`);
  await endTerminal(page);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect.poll(() => existsSync(`/proc/${secondPid}`), { timeout: 8000 }).toBe(false);
});

test('multiple named shells preserve independent state through switching, refresh and login', async ({ page }) => {
  const credentials = JSON.parse(readFileSync(process.env.SHELLDECK_BROWSER_CREDENTIALS!, 'utf8')) as { username: string; password: string };
  const outputs = new Map<string, string>();
  const connections: string[] = [];
  page.on('websocket', socket => {
    const id = new URL(socket.url()).pathname.split('/')[3];
    connections.push(id);
    const decoder = new StringDecoder('utf8');
    socket.on('framereceived', event => {
      if (Buffer.isBuffer(event.payload)) outputs.set(id, (outputs.get(id) ?? '') + decoder.write(event.payload));
    });
  });
  async function login() {
    await page.getByLabel('Username').fill(credentials.username);
    await page.getByLabel('Password').fill(credentials.password);
    await paceLogin(page);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  }
  async function command(text: string) {
    await page.locator('[role=tabpanel]:not([hidden]) .xterm-helper-textarea').focus();
    await page.keyboard.insertText(text); await page.keyboard.press('Enter');
  }
  async function rename(name: string) {
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await page.getByLabel('Terminal name').fill(name);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('tab', { name: new RegExp(name) })).toBeVisible();
  }
  await page.goto('/'); await login();
  await page.getByRole('button', { name: 'New terminal' }).click();
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  const first = connections.at(-1)!;
  await rename('Build');
  await command("stty -echo; cd /tmp; VALUE=first; echo FIRST_PID=$$; (sleep 1; printf 'BACKGROUND_FIRST\\n') &");
  await expect.poll(() => outputs.get(first)).toMatch(/FIRST_PID=\d+/);
  const firstPid = outputs.get(first)!.match(/FIRST_PID=(\d+)/)![1];

  await page.getByRole('button', { name: 'New terminal' }).click();
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  await expect.poll(() => connections.length).toBe(2);
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  const second = connections.at(-1)!; expect(second).not.toBe(first);
  await rename('Logs');
  await command('stty -echo; cd /; VALUE=second; echo SECOND_PID=$$');
  await expect.poll(() => outputs.get(second)).toMatch(/SECOND_PID=\d+/);
  const secondPid = outputs.get(second)!.match(/SECOND_PID=(\d+)/)![1];
  await expect.poll(() => outputs.get(first)).toContain('BACKGROUND_FIRST\r\n');
  expect(outputs.get(second)).not.toContain('BACKGROUND_FIRST');
  const count = connections.length;

  await page.getByRole('tab', { name: /Build/ }).click();
  await command('printf "FIRST_STATE=%s:%s\\n" "$VALUE" "$PWD"');
  await expect.poll(() => outputs.get(first)).toContain('FIRST_STATE=first:/tmp');
  await page.getByRole('tab', { name: /Logs/ }).click();
  await command('printf "SECOND_STATE=%s:%s\\n" "$VALUE" "$PWD"');
  await expect.poll(() => outputs.get(second)).toContain('SECOND_STATE=second:/');
  expect(connections).toHaveLength(count);
  await page.getByRole('tab', { name: /Logs/ }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: /Build/ })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /Logs/ })).toBeFocused();
  await page.screenshot({ path: 'test-results/multiple-terminals.png' });
  await page.reload();
  await expect(page.getByRole('tab', { name: /Logs/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  await expect.poll(() => connections.length).toBe(count + 2);
  await expect(page.getByRole('tab', { name: /Build.*running/ })).toBeVisible();
  outputs.clear();
  await page.getByRole('tab', { name: /Build/ }).click();
  await command('echo RESTORED_FIRST=$$:$VALUE:$PWD');
  await expect.poll(() => outputs.get(first)).toContain(`RESTORED_FIRST=${firstPid}:first:/tmp`);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  expect(existsSync(`/proc/${firstPid}`)).toBe(true);
  expect(existsSync(`/proc/${secondPid}`)).toBe(true);
  await login();
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  await page.getByRole('tab', { name: /Logs/ }).click();
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  outputs.clear(); await command('echo LOGIN_SECOND=$$:$VALUE:$PWD');
  await expect.poll(() => outputs.get(second)).toContain(`LOGIN_SECOND=${secondPid}:second:/`);

  await page.getByRole('tab', { name: /Build/ }).click();
  await endTerminal(page);
  await expect(page.getByRole('tab', { name: /Build/ })).toHaveCount(0);
  await expect.poll(() => existsSync(`/proc/${firstPid}`)).toBe(false);
  outputs.clear(); await command('echo SURVIVOR=$$:$VALUE');
  await expect.poll(() => outputs.get(second)).toContain(`SURVIVOR=${secondPid}:second`);
  await page.screenshot({ path: 'test-results/surviving-terminal.png' });
  await endTerminal(page);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect.poll(() => existsSync(`/proc/${secondPid}`)).toBe(false);
});

test('shell OSC 52 copies Unicode text to the browser clipboard', async ({ page, context }) => {
  const credentials = JSON.parse(readFileSync(process.env.SHELLDECK_BROWSER_CREDENTIALS!, 'utf8')) as { username: string; password: string };
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.getByLabel('Username').fill(credentials.username);
  await page.getByLabel('Password').fill(credentials.password);
  await paceLogin(page);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'New terminal' }).click();
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  const text = 'Shell clipboard 雪 Ω\nsecond line';
  await page.locator('[role=tabpanel]:not([hidden]) .xterm-helper-textarea').focus();
  await page.keyboard.insertText(`printf '\\033]52;c;${Buffer.from(text).toString('base64')}\\007'`);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Copied to clipboard', { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  await page.evaluate(() => navigator.clipboard.writeText('preserve after reconnect'));
  await page.reload();
  await expect(page.getByRole('status')).toHaveText(/^Connected(?: ·.*)?$/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('preserve after reconnect');
  await endTerminal(page);
});

for (const shaped of [process.env.SHELLDECK_BROWSER_TRAFFIC_SHAPING === 'true']) {
  test(`${shaped ? 'shaped' : 'v3'} transport preserves a real PTY across refresh, reconnect and logout`, async ({ page }) => {
    const credentials = JSON.parse(readFileSync(process.env.SHELLDECK_BROWSER_CREDENTIALS!, 'utf8')) as { username: string; password: string };
    let output = '', serverCover = 0, clientCover = 0, sockets = 0;
    await page.addInitScript(() => {
      const tracked: WebSocket[] = [];
      (window as unknown as { shapingSockets: WebSocket[] }).shapingSockets = tracked;
      const Original = window.WebSocket;
      window.WebSocket = class extends Original {
        constructor(url: string | URL, protocols?: string | string[]) { super(url, protocols); tracked.push(this); }
      };
    });
    page.on('websocket', socket => {
      sockets++;
      const decoder = new StringDecoder('utf8');
      socket.on('framesent', event => {
        if (shaped && Buffer.isBuffer(event.payload) && event.payload[0] === 0) clientCover++;
      });
      socket.on('framereceived', event => {
        if (!Buffer.isBuffer(event.payload)) return;
        if (!shaped) { output += decoder.write(event.payload); return; }
        const frame = event.payload;
        expect([256, 512, 1024, 2048, 4096, 8192, 16384, 32768]).toContain(frame.length);
        const kind = frame[0], length = frame.readUInt32BE(1);
        expect(length + 5).toBeLessThanOrEqual(frame.length);
        if (kind === 0) { expect(length).toBe(0); serverCover++; }
        else if (kind === 1) output += decoder.write(frame.subarray(5, 5 + length));
      });
    });
    async function login() {
      await page.getByLabel('Username').fill(credentials.username);
      await page.getByLabel('Password').fill(credentials.password);
      await paceLogin(page);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    }
    async function command(text: string) {
      await page.locator('.xterm-helper-textarea').focus();
      await page.keyboard.insertText(text); await page.keyboard.press('Enter');
    }
    const connected = () => expect(page.getByRole('status')).toHaveText(/^Connected · screen restored/);
    await page.goto('/'); await login();
    await page.getByRole('button', { name: 'New terminal' }).click(); await connected();
    await expect.poll(() => page.evaluate(() => {
      const tracked = (window as unknown as { shapingSockets: WebSocket[] }).shapingSockets;
      return tracked.at(-1)?.protocol;
    })).toBe(shaped ? 'shelldeck.terminal.v4.shaped' : 'shelldeck.terminal.v3');
    await command('stty -echo; export SHAPING_TOKEN=preserved; printf "SHAPING_PID=%s\\n" "$$"');
    await expect.poll(() => output).toMatch(/SHAPING_PID=\d+/);
    const pid = output.match(/SHAPING_PID=(\d+)/)![1];
    await command("printf '\\033[31m雪 shaped marker\\033[0m\\n'");
    await expect.poll(() => output).toContain('雪 shaped marker');
    if (shaped) {
      const previousServer = serverCover, previousClient = clientCover;
      await expect.poll(() => serverCover).toBeGreaterThan(previousServer);
      await expect.poll(() => clientCover).toBeGreaterThan(previousClient);
    }
    output = ''; await page.reload(); await connected();
    await expect.poll(() => output).toContain('雪 shaped marker');
    await command('printf "REFRESH_PID=%s TOKEN=%s\\n" "$$" "$SHAPING_TOKEN"');
    await expect.poll(() => output).toContain(`REFRESH_PID=${pid} TOKEN=preserved`);
    const previousSockets = sockets;
    await page.evaluate(() => {
      const tracked = (window as unknown as { shapingSockets: WebSocket[] }).shapingSockets;
      tracked.at(-1)?.close(1000, 'acceptance reconnect');
    });
    await expect.poll(() => sockets).toBeGreaterThan(previousSockets); await connected();
    await command('printf "RECONNECT_PID=%s\\n" "$$"');
    await expect.poll(() => output).toContain(`RECONNECT_PID=${pid}`);
    const dimensions = page.locator('span[title="Terminal size (columns × rows)"]');
    const oldDimensions = await dimensions.innerText();
    await page.setViewportSize({ width: 1000, height: 750 });
    await expect(dimensions).not.toHaveText(oldDimensions);
    const [cols, rows] = (await dimensions.innerText()).split('×').map(Number);
    await command('printf "SIZE="; stty size');
    await expect.poll(() => output).toContain(`SIZE=${rows} ${cols}`);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    expect(existsSync(`/proc/${pid}`)).toBe(true);
    await login(); await connected();
    await command('printf "LOGIN_PID=%s TOKEN=%s\\n" "$$" "$SHAPING_TOKEN"');
    await expect.poll(() => output).toContain(`LOGIN_PID=${pid} TOKEN=preserved`);
    await command('exit 7');
    await expect(page.getByRole('status')).toHaveText('Shell exited with code 7.');
    await expect.poll(() => existsSync(`/proc/${pid}`)).toBe(false);
  });
}
