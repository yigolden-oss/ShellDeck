import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  list: vi.fn(), create: vi.fn(), end: vi.fn(), rename: vi.fn(), uploadImage: vi.fn(), fits: vi.fn(), session: vi.fn(),
  searches: [] as { findNext: ReturnType<typeof vi.fn>; findPrevious: ReturnType<typeof vi.fn>; clearDecorations: ReturnType<typeof vi.fn>; result?: (value: { resultIndex: number; resultCount: number }) => void; listenerDisposed: ReturnType<typeof vi.fn> }[],
  webgl: [] as { dispose: ReturnType<typeof vi.fn>; contextLoss?: () => void }[], webglFails: { value: false },
  links: [] as { handler?: (event: MouseEvent, uri: string) => void }[],
  terminals: [] as { ctor: Record<string, unknown>; selection: string; selectionChanged?: () => void; clearSelection: ReturnType<typeof vi.fn>; buffer: { active: { viewportY: number; baseY: number } }; scrolled?: () => void; belled?: () => void; scrollToBottom: ReturnType<typeof vi.fn>; options: { disableStdin: boolean }; keyHandler?: (event: KeyboardEvent) => boolean; data?: (s: string) => void; binary?: (s: string) => void; resized?: () => void; titleChanged?: (s: string) => void; titleDisposed?: ReturnType<typeof vi.fn>; cols: number; rows: number; write: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }[],
}));
vi.mock('./lib/sessions', async importOriginal => ({ ...await importOriginal<typeof import('./lib/sessions')>(),
  listTerminals: mocks.list, createTerminal: mocks.create, endTerminal: mocks.end, renameTerminal: mocks.rename }));
vi.mock('./lib/imageClipboard', async importOriginal => ({ ...await importOriginal<typeof import('./lib/imageClipboard')>(), uploadClipboardImage: mocks.uploadImage }));
vi.mock('./lib/auth', () => ({ session: mocks.session }));
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  options = { disableStdin: true }; cols = 80; rows = 24;
  write = vi.fn(); dispose = vi.fn(); data?: (s: string) => void; binary?: (s: string) => void; resized?: () => void; titleChanged?: (s: string) => void; titleDisposed?: ReturnType<typeof vi.fn>;
  ctor: Record<string, unknown>;
  constructor(options: Record<string, unknown> = {}) { this.ctor = options; mocks.terminals.push(this); }
  focus = vi.fn(); clearSelection = vi.fn(() => { this.selection = ''; }); selectAll = vi.fn(); scrollToBottom = vi.fn();
  buffer = { active: { viewportY: 0, baseY: 0 } }; modes = { bracketedPasteMode: false };
  private selectionText = '';
  selectionChanged?: () => void;
  get selection() { return this.selectionText; }
  set selection(text: string) { this.selectionText = text; this.selectionChanged?.(); }
  onSelectionChange(cb: () => void) { this.selectionChanged = cb; return { dispose: vi.fn() }; }
  hasSelection() { return !!this.selection; } getSelection() { return this.selection; }
  scrolled?: () => void; belled?: () => void; selected?: string;
  onScroll(cb: () => void) { this.scrolled = cb; return { dispose: vi.fn() }; }
  onBell(cb: () => void) { this.belled = cb; return { dispose: vi.fn() }; }
  keyHandler?: (event: KeyboardEvent) => boolean;
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { this.keyHandler = handler; }
  parser = { registerOscHandler: vi.fn(() => ({ dispose: vi.fn() })) };
  loadAddon() {} open() {}
  resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; }
  onData(cb: (s: string) => void) { this.data = cb; return { dispose: vi.fn() }; }
  onBinary(cb: (s: string) => void) { this.binary = cb; return { dispose: vi.fn() }; }
  onTitleChange(cb: (s: string) => void) { this.titleChanged = cb; this.titleDisposed = vi.fn(); return { dispose: this.titleDisposed }; }
  onResize(cb: () => void) { this.resized = cb; return { dispose: vi.fn() }; }
} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() { mocks.fits(); } } }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {
  dispose = vi.fn(); contextLoss?: () => void;
  constructor() { if (mocks.webglFails.value) throw new Error('WebGL2 not supported'); mocks.webgl.push(this); }
  onContextLoss(callback: () => void) { this.contextLoss = callback; return { dispose: vi.fn() }; }
} }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {
  handler?: (event: MouseEvent, uri: string) => void;
  constructor(handler?: (event: MouseEvent, uri: string) => void) { this.handler = handler; mocks.links.push(this); }
} }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {
  findNext = vi.fn(); findPrevious = vi.fn(); clearDecorations = vi.fn(); clearActiveDecoration = vi.fn();
  listenerDisposed = vi.fn(); result?: (value: { resultIndex: number; resultCount: number }) => void;
  constructor() { mocks.searches.push(this); }
  onDidChangeResults(callback: (value: { resultIndex: number; resultCount: number }) => void) {
    this.result = callback; return { dispose: this.listenerDisposed };
  }
} }));
import TerminalView from './TerminalWorkspace';
import { decodeEnvelope, encodeEnvelope, shapedProtocol } from './lib/shapedTransport';
class Socket {
  static selectedProtocol = 'shelldeck.terminal.v3';
  static OPEN = 1; static CLOSED = 3; static instances: Socket[] = [];
  readyState = 1; bufferedAmount = 0; binaryType = '';
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null; onclose: (() => void) | null = null;
  send = vi.fn(); close = vi.fn(() => { this.readyState = 3; this.onclose?.(); });
  readonly url: string;
  protocol: string;
  readonly offeredProtocols: string | string[];
  constructor(url: string, offeredProtocols: string | string[] = '') { this.url = url; this.offeredProtocols = offeredProtocols; this.protocol = Socket.selectedProtocol; Socket.instances.push(this); }
}
const info = { id: 'test-id', title: 'Terminal 1', defaultTitle: 'Terminal 1', isTitleCustom: false, state: 'running', attached: false, rows: 24, cols: 80 };
beforeEach(() => {
  vi.resetAllMocks(); Socket.selectedProtocol = 'shelldeck.terminal.v3'; Socket.instances = []; mocks.terminals = []; mocks.searches = []; mocks.webgl = []; mocks.links = []; mocks.webglFails.value = false;
  sessionStorage.clear(); localStorage.clear();
  mocks.list.mockResolvedValue([]);
  mocks.create.mockImplementation(async () => { mocks.list.mockResolvedValue([info]); return info; });
  mocks.end.mockImplementation(async () => { mocks.list.mockResolvedValue([]); }); mocks.session.mockResolvedValue({ authenticated: true });
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
// Unmount before restoring globals so late effects never run against unstubbed browser APIs.
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function start(open = true) {
  await waitFor(() => expect(screen.getByRole('button', { name: 'New terminal' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'New terminal' }));
  await waitFor(() => expect(Socket.instances).toHaveLength(1));
  const socket = Socket.instances.at(-1)!;
  if (open) act(() => socket.onopen?.());
  return { socket, terminal: mocks.terminals.at(-1)! };
}
function endTerminal() {
  fireEvent.click(screen.getByRole('button', { name: 'End terminal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Terminate' }));
}
function control(socket: Socket, data: object) {
  const text = JSON.stringify(data);
  act(() => socket.onmessage?.({ data: socket.protocol === shapedProtocol ? encodeEnvelope(2, new TextEncoder().encode(text)).buffer : text }));
}
function ready(socket: Socket, restoreBytes = 0) { control(socket, { type: 'ready', rows: 24, cols: 80, restoreBytes, restoreKind: 'snapshot', historyTruncated: false, scrollbackLines: 1000 }); }
function complete(socket: Socket) { control(socket, { type: 'restore_complete' }); }
function visibility(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  act(() => document.dispatchEvent(new Event('visibilitychange')));
}
function sleepTab(duration = 15000) {
  visibility('hidden');
  // Sleeping tabs do not reliably run timers; advance wall time without firing them.
  vi.setSystemTime(Date.now() + duration);
}
describe('sleeping tab recovery', () => {
  it.each(['shelldeck.terminal.v3', shapedProtocol])('immediately restores the existing shell over %s', async protocol => {
    Socket.selectedProtocol = protocol;
    render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    vi.useFakeTimers(); sleepTab();
    await act(async () => {
      visibility('visible');
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('online'));
    });
    expect(socket.close).toHaveBeenCalledOnce();
    expect(terminal.options.disableStdin).toBe(true);
    expect(terminal.dispose).toHaveBeenCalledOnce();
    expect(Socket.instances).toHaveLength(2);
    const next = Socket.instances[1];
    expect(String(next.url)).toBe(String(socket.url));
    act(() => next.onopen?.()); ready(next, 3);
    act(() => next.onmessage?.({ data: protocol === shapedProtocol ? encodeEnvelope(1, new Uint8Array([1, 2, 3])).buffer : new Uint8Array([1, 2, 3]).buffer }));
    complete(next);
    const restored = mocks.terminals.at(-1)!;
    expect(restored.options.disableStdin).toBe(true);
    act(() => restored.write.mock.calls[0][1]());
    expect(restored.options.disableStdin).toBe(false);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.end).not.toHaveBeenCalled();
  });
  it('preserves healthy sockets after short tab switches and ordinary lifecycle events', async () => {
    render(<TerminalView />); const { socket } = await start(); ready(socket); complete(socket);
    vi.useFakeTimers(); sleepTab(14999); visibility('visible');
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('online'));
    });
    expect(Socket.instances).toHaveLength(1); expect(socket.close).not.toHaveBeenCalled();
  });
  it.each(['visibilitychange', 'online'])('bypasses pending backoff on %s', async event => {
    render(<TerminalView />); const { socket } = await start(); ready(socket); complete(socket);
    vi.useFakeTimers(); visibility('hidden');
    await act(async () => socket.close());
    expect(Socket.instances).toHaveLength(1);
    await act(async () => {
      if (event === 'visibilitychange') visibility('visible');
      else {
        window.dispatchEvent(new Event('online'));
        expect(Socket.instances).toHaveLength(1);
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
        window.dispatchEvent(new Event('online'));
      }
    });
    expect(Socket.instances).toHaveLength(2);
    await act(async () => vi.advanceTimersByTimeAsync(20000));
    expect(Socket.instances).toHaveLength(2);
  });
  it('ignores authentication results from a superseded recovery', async () => {
    const signedOut = vi.fn(); render(<TerminalView onSignedOut={signedOut} />);
    const { socket } = await start(); ready(socket); complete(socket);
    let resolveSession!: (value: null) => void;
    mocks.session.mockImplementationOnce(() => new Promise(resolve => { resolveSession = resolve; }));
    vi.useFakeTimers(); sleepTab();
    act(() => socket.close());
    await act(async () => visibility('visible'));
    await act(async () => resolveSession(null));
    expect(Socket.instances).toHaveLength(2); expect(signedOut).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(20000));
    expect(Socket.instances).toHaveLength(2);
  });
  it('retries attachment release within the grace period and stops at its deadline', async () => {
    render(<TerminalView />); const { socket } = await start(); ready(socket); complete(socket);
    mocks.list.mockResolvedValue([{ ...info, attached: true }]);
    vi.useFakeTimers(); sleepTab(); await act(async () => visibility('visible'));
    for (const delay of [250, 500, 1000, 1000, 1000, 1000, 250]) {
      const count = Socket.instances.length;
      await act(async () => Socket.instances.at(-1)!.close());
      expect(screen.getByRole('status')).toHaveTextContent('Reconnecting');
      await act(async () => vi.advanceTimersByTimeAsync(delay - 1));
      expect(Socket.instances).toHaveLength(count);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(Socket.instances).toHaveLength(count + 1);
    }
    await act(async () => Socket.instances.at(-1)!.close());
    expect(screen.getByRole('status')).toHaveTextContent('Connected in another browser');
    const count = Socket.instances.length;
    sleepTab(); await act(async () => visibility('visible'));
    await act(async () => vi.advanceTimersByTimeAsync(20000));
    expect(Socket.instances).toHaveLength(count);
  });
  it('successfully reattaches after the old attachment is released', async () => {
    render(<TerminalView />); const { socket } = await start(); ready(socket); complete(socket);
    vi.useFakeTimers(); sleepTab(); await act(async () => visibility('visible'));
    mocks.list.mockResolvedValue([{ ...info, attached: true }]);
    await act(async () => Socket.instances.at(-1)!.close());
    mocks.list.mockResolvedValue([info]);
    await act(async () => vi.advanceTimersByTimeAsync(250));
    const next = Socket.instances.at(-1)!;
    act(() => next.onopen?.()); ready(next); complete(next);
    expect(screen.getByRole('status')).toHaveTextContent('Connected · screen restored');
    expect(mocks.create).toHaveBeenCalledTimes(1); expect(mocks.end).not.toHaveBeenCalled();
  });
  it.each(['ended', 'auth', 'manual'])('does not revive a terminal stopped by %s', async reason => {
    const signedOut = vi.fn(); render(<TerminalView onSignedOut={signedOut} />);
    const { socket } = await start(); ready(socket); complete(socket);
    if (reason === 'ended') control(socket, { type: 'exit', exitCode: 0 });
    else control(socket, { type: 'error', code: reason === 'auth' ? 'auth_expired' : 'slow_client' });
    vi.useFakeTimers(); sleepTab();
    await act(async () => {
      visibility('visible'); window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(20000);
    });
    expect(Socket.instances).toHaveLength(1); expect(mocks.end).not.toHaveBeenCalled();
    expect(signedOut).toHaveBeenCalledTimes(reason === 'auth' ? 1 : 0);
  });
  it('removes resume listeners and retry timers on unmount', async () => {
    const view = render(<TerminalView />); const { socket } = await start(); ready(socket); complete(socket);
    vi.useFakeTimers(); sleepTab(); await act(async () => socket.close()); view.unmount();
    await act(async () => {
      visibility('visible');
      for (const event of ['focus', 'pageshow', 'online']) window.dispatchEvent(new Event(event));
      await vi.advanceTimersByTimeAsync(20000);
    });
    expect(Socket.instances).toHaveLength(1); expect(mocks.end).not.toHaveBeenCalled();
  });
});
describe('persistent terminal lifecycle', () => {
  it('uses attachment title metadata, ignores replay titles, and disposes the title listener', async () => {
    const view = render(<TerminalView />); const { socket, terminal } = await start();
    control(socket, { type: 'ready', rows: 24, cols: 80, restoreBytes: 3, restoreKind: 'recent_output',
      historyTruncated: true, scrollbackLines: 1000, title: 'Latest title', defaultTitle: 'Terminal 1', isTitleCustom: false });
    act(() => socket.onmessage?.({ data: new Uint8Array([1, 2, 3]).buffer }));
    complete(socket);
    act(() => terminal.titleChanged?.('Old replay title'));
    expect(document.title).toBe('Latest title · ShellDeck');
    act(() => terminal.write.mock.calls[0][1]());
    act(() => terminal.titleChanged?.('<b>Live 🐚</b>'));
    expect(screen.getByRole('tab', { name: /<b>Live 🐚<\/b>/ })).toHaveTextContent('<b>Live 🐚</b>');
    expect(document.title).toBe('<b>Live 🐚</b> · ShellDeck');
    act(() => terminal.titleChanged?.('  '));
    expect(document.title).toBe('Terminal 1 · ShellDeck');
    expect(mocks.rename).not.toHaveBeenCalled();
    expect(Socket.instances).toHaveLength(1);
    view.unmount();
    expect(terminal.titleDisposed).toHaveBeenCalledOnce();
    expect(document.title).toBe('ShellDeck');
  });
  it('updates background labels independently and preserves manual names on live output and refresh', async () => {
    const second = { ...info, id: 'second', title: 'Pinned', defaultTitle: 'Terminal 2', isTitleCustom: true };
    mocks.list.mockResolvedValue([info, second]); render(<TerminalView />);
    await waitFor(() => expect(Socket.instances).toHaveLength(2));
    for (const socket of Socket.instances) { ready(socket); complete(socket); }
    fireEvent.click(screen.getByRole('tab', { name: /Pinned/ }));
    act(() => mocks.terminals[0].titleChanged?.('Background'));
    act(() => mocks.terminals[1].titleChanged?.('Overwrite'));
    expect(document.title).toBe('Pinned · ShellDeck');
    expect(screen.getByRole('tab', { name: /Background/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Background/ }));
    expect(document.title).toBe('Background · ShellDeck');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh terminals' }));
    await act(async () => {});
    expect(screen.getByRole('tab', { name: /Pinned/ })).toBeInTheDocument();
    expect(Socket.instances).toHaveLength(2);
  });
  it('does not let attachment metadata or subsequent output undo a manual rename', async () => {
    mocks.rename.mockImplementation(async (_id, title) => {
      const updated = { ...info, title, isTitleCustom: true }; mocks.list.mockResolvedValue([updated]); return updated;
    });
    render(<TerminalView />); const { socket, terminal } = await start();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    fireEvent.change(screen.getByLabelText('Terminal name'), { target: { value: 'Pinned' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /Pinned/ })).toBeInTheDocument());
    control(socket, { type: 'ready', rows: 24, cols: 80, restoreBytes: 0, restoreKind: 'snapshot',
      historyTruncated: false, scrollbackLines: 1000, title: 'Old automatic', defaultTitle: 'Terminal 1', isTitleCustom: false });
    complete(socket); act(() => terminal.titleChanged?.('Application'));
    expect(document.title).toBe('Pinned · ShellDeck');
    expect(Socket.instances).toHaveLength(1);
  });
  it('leaves paste shortcuts to the browser and preserves shell key handling', async () => {
    render(<TerminalView />); const { terminal } = await start();
    for (const init of [
      { key: 'v', ctrlKey: true }, { key: 'V', ctrlKey: true, shiftKey: true },
      { key: 'v', metaKey: true }, { key: 'Insert', shiftKey: true },
    ]) {
      const event = new KeyboardEvent('keydown', { ...init, cancelable: true });
      expect(terminal.keyHandler?.(event)).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    }
    for (const init of [{ key: 'c', ctrlKey: true }, { key: 'v' }, { key: 'v', ctrlKey: true, altKey: true }]) {
      expect(terminal.keyHandler?.(new KeyboardEvent('keydown', init))).toBe(true);
    }
  });
  it('reports fallback explicitly and applies the server scrollback limit', async () => {
    render(<TerminalView />); const { socket, terminal } = await start();
    control(socket, { type: 'ready', rows: 24, cols: 80, restoreBytes: 0,
      restoreKind: 'recent_output', historyTruncated: true, scrollbackLines: 250 });
    complete(socket);
    expect(terminal.options).toMatchObject({ scrollback: 250, disableStdin: false });
    expect(screen.getByRole('status')).toHaveTextContent('screen snapshot unavailable; recent output restored');
  });
  it('waits for the final restoration write callback before enabling input', async () => {
    render(<TerminalView />); const { socket, terminal } = await start();
    ready(socket, 3);
    act(() => socket.onmessage?.({ data: new Uint8Array([1, 2, 3]).buffer }));
    complete(socket); expect(terminal.options.disableStdin).toBe(true);
    act(() => terminal.write.mock.calls[0][1]());
    expect(terminal.options.disableStdin).toBe(false);
  });
  it.each(['unknown', undefined])('rejects invalid restoration kind %s', async kind => {
    render(<TerminalView />); const { socket, terminal } = await start();
    control(socket, { type: 'ready', rows: 24, cols: 80, restoreBytes: 0,
      restoreKind: kind, historyTruncated: false, scrollbackLines: 1000 });
    expect(terminal.options.disableStdin).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent('Unexpected terminal response');
  });
  it.each([['https:', 'wss:'], ['http:', 'ws:']])('uses the page scheme %s for terminal sockets', async (protocol, expected) => {
    vi.stubGlobal('location', { href: `${protocol}//terminal.example/`, protocol });
    const view = render(<TerminalView />);
    const { socket } = await start();
    expect(socket.url.toString()).toBe(`${expected}//terminal.example/api/terminals/test-id/stream`);
    view.unmount();
  });
  it('creates explicitly, gates input until replay renders and acknowledges callbacks', async () => {
    const view = render(<TerminalView />); const { socket, terminal } = await start();
    expect(mocks.create).toHaveBeenCalledWith(24, 80);
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'attach', cols: 80, rows: 24 }));
    ready(socket, 3);
    act(() => terminal.data?.('ignored')); expect(terminal.options.disableStdin).toBe(true);
    act(() => socket.onmessage?.({ data: new Uint8Array([1, 2, 3]).buffer }));
    expect(socket.send).not.toHaveBeenCalledWith(JSON.stringify({ type: 'ack', bytes: 3 }));
    act(() => terminal.write.mock.calls[0][1]());
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'ack', bytes: 3 }));
    complete(socket); expect(terminal.options.disableStdin).toBe(false);
    act(() => terminal.binary?.('\xff')); expect([...socket.send.mock.calls.at(-1)![0]]).toEqual([255]);
    view.unmount(); expect(terminal.dispose).toHaveBeenCalledOnce(); expect(mocks.end).not.toHaveBeenCalled();
  });
  it('discovers an existing shell without creating another and End uses DELETE', async () => {
    mocks.list.mockResolvedValue([info]); render(<TerminalView />);
    await waitFor(() => expect(Socket.instances).toHaveLength(1));
    const socket = Socket.instances[0]; act(() => socket.onopen?.()); ready(socket); complete(socket);
    expect(mocks.create).not.toHaveBeenCalled();
    endTerminal();
    await waitFor(() => expect(mocks.end).toHaveBeenCalledWith('test-id'));
    await waitFor(() => expect(screen.queryByRole('tab')).not.toBeInTheDocument());
  });
  it('discovers a committed creation after a lost response', async () => {
    mocks.list.mockResolvedValueOnce([]).mockResolvedValue([info]);
    mocks.create.mockRejectedValue(new TypeError('network'));
    render(<TerminalView />); await start(); expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it('reconnects transient failures with a fresh xterm', async () => {
    render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    mocks.list.mockResolvedValue([info]);
    vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0.5);
    await act(async () => socket.close());
    expect(terminal.options.disableStdin).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(Socket.instances).toHaveLength(2); expect(terminal.dispose).toHaveBeenCalled(); expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it('cancels scheduled reconnection on unmount', async () => {
    const view = render(<TerminalView />); const { socket } = await start(); ready(socket); complete(socket);
    mocks.list.mockResolvedValue([info]); vi.useFakeTimers();
    await act(async () => socket.close());
    view.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(20000));
    expect(Socket.instances).toHaveLength(1); expect(mocks.end).not.toHaveBeenCalled();
  });
  it('stops retries on competing attachment and authentication errors', async () => {
    mocks.list.mockResolvedValue([{ ...info, attached: true }]);
    const signedOut = vi.fn(); render(<TerminalView onSignedOut={signedOut} />);
    await waitFor(() => expect(Socket.instances).toHaveLength(1));
    await act(async () => Socket.instances[0].close());
    expect(screen.getByRole('status')).toHaveTextContent('Connected in another browser');
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(Socket.instances).toHaveLength(2));
    control(Socket.instances[1], { type: 'error', code: 'logged_out' }); expect(signedOut).toHaveBeenCalledOnce();
    expect(mocks.end).not.toHaveBeenCalled();
  });
  it('bounds browser input and stops without terminating the session', async () => {
    render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    socket.bufferedAmount = 64 * 1024; act(() => terminal.data?.('x'));
    expect(socket.close).toHaveBeenCalled(); expect(terminal.options.disableStdin).toBe(true); expect(mocks.end).not.toHaveBeenCalled();
  });
  it('rejects output before ready', async () => {
    render(<TerminalView />); const { socket } = await start();
    act(() => socket.onmessage?.({ data: new ArrayBuffer(1) }));
    expect(socket.close).toHaveBeenCalled();
  });
  it('restores all tabs, preserves sockets on switching, and gates hidden input and resize', async () => {
    const second = { ...info, id: 'second', title: 'Terminal 2' };
    mocks.list.mockResolvedValue([info, second]);
    const view = render(<TerminalView />);
    await waitFor(() => expect(Socket.instances).toHaveLength(2));
    for (const socket of Socket.instances) { act(() => socket.onopen?.()); ready(socket); complete(socket); }
    const firstSocket = Socket.instances[0], secondSocket = Socket.instances[1];
    expect(String(firstSocket.url)).toContain('/test-id/stream'); expect(String(secondSocket.url)).toContain('/second/stream');
    firstSocket.send.mockClear(); secondSocket.send.mockClear(); mocks.fits.mockClear();
    act(() => { mocks.terminals[1].data?.('hidden'); mocks.terminals[1].resized?.(); });
    expect(secondSocket.send).not.toHaveBeenCalled(); expect(mocks.fits).not.toHaveBeenCalled();
    act(() => secondSocket.onmessage?.({ data: new Uint8Array([65]).buffer }));
    act(() => mocks.terminals[1].write.mock.calls.at(-1)![1]());
    expect(secondSocket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'ack', bytes: 1 }));
    fireEvent.click(screen.getByRole('tab', { name: /Terminal 2/ }));
    expect(Socket.instances).toHaveLength(2); expect(mocks.terminals).toHaveLength(2);
    expect(mocks.fits).toHaveBeenCalledOnce();
    act(() => mocks.terminals[1].data?.('active'));
    expect(secondSocket.send).toHaveBeenCalledWith(new TextEncoder().encode('active'));
    mocks.terminals[0].focus.mockClear();
    fireEvent.keyDown(screen.getByRole('tab', { name: /Terminal 2/ }), { key: 'ArrowLeft' });
    expect(mocks.terminals[0].focus).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: /Terminal 1/ })).toHaveFocus();
    expect(screen.getByRole('tab', { name: /Terminal 1/ })).toHaveAttribute('aria-selected', 'true');
    view.unmount();
    expect(firstSocket.close).toHaveBeenCalled(); expect(secondSocket.close).toHaveBeenCalled();
    expect(mocks.end).not.toHaveBeenCalled();
  });
  it('renames without reconnecting and preserves an end failure for retry', async () => {
    mocks.list.mockResolvedValue([info]); mocks.rename.mockImplementation(async (_id, title) => {
      const updated = { ...info, title, isTitleCustom: true }; mocks.list.mockResolvedValue([updated]); return updated;
    });
    render(<TerminalView />); await waitFor(() => expect(Socket.instances).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    fireEvent.change(screen.getByLabelText('Terminal name'), { target: { value: 'Build' } });
    mocks.rename.mockRejectedValueOnce(new TypeError('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByText(/Unable to rename terminal/)).toBeInTheDocument());
    expect(screen.getByLabelText('Terminal name')).toHaveValue('Build');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /Build/ })).toBeInTheDocument());
    expect(mocks.rename).toHaveBeenCalledWith('test-id', 'Build'); expect(Socket.instances).toHaveLength(1);
    mocks.end.mockRejectedValueOnce(new TypeError('network'));
    endTerminal();
    await waitFor(() => expect(screen.getByText(/Unable to confirm termination/)).toBeInTheDocument());
    expect(screen.getByRole('tab', { name: /Build/ })).toBeInTheDocument();
    endTerminal();
    await waitFor(() => expect(screen.queryByRole('tab')).not.toBeInTheDocument());
  });
  it('does not repeat uncertain creation and blocks another create until discovery succeeds', async () => {
    render(<TerminalView />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'New terminal' })).toBeEnabled());
    mocks.list.mockRejectedValue(new TypeError('offline')); mocks.create.mockRejectedValue(new TypeError('lost response'));
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }));
    await waitFor(() => expect(screen.getByText(/Creation could not be confirmed/)).toBeInTheDocument());
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'New terminal' })).toBeDisabled();
    mocks.list.mockResolvedValue([info, { ...info, id: 'other', title: 'Other' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh terminals' }));
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'New terminal' })).toBeEnabled();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it('recovers only its own ID and retains an exited tab until dismissed', async () => {
    const second = { ...info, id: 'second', title: 'Terminal 2' };
    mocks.list.mockResolvedValue([info, second]); render(<TerminalView />);
    await waitFor(() => expect(Socket.instances).toHaveLength(2));
    for (const socket of Socket.instances) { act(() => socket.onopen?.()); ready(socket); complete(socket); }
    mocks.list.mockResolvedValue([second]);
    await act(async () => Socket.instances[0].close());
    expect(screen.getByRole('tab', { name: /Terminal 1.*ended/ })).toBeInTheDocument();
    expect(Socket.instances).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss terminal' }));
    expect(screen.getByRole('tab', { name: /Terminal 2/ })).toHaveAttribute('aria-selected', 'true');
    expect(mocks.end).not.toHaveBeenCalled();
  });
  it('restores selection and cancels all scheduled retries on unmount', async () => {
    const second = { ...info, id: 'second', title: 'Terminal 2' };
    sessionStorage.setItem('shelldeck.selectedTerminal', 'second');
    mocks.list.mockResolvedValue([info, second]);
    const view = render(<TerminalView />);
    await waitFor(() => expect(Socket.instances).toHaveLength(2));
    expect(screen.getByRole('tab', { name: /Terminal 2/ })).toHaveAttribute('aria-selected', 'true');
    for (const socket of Socket.instances) { act(() => socket.onopen?.()); ready(socket); complete(socket); }
    vi.useFakeTimers();
    await act(async () => { Socket.instances[0].close(); Socket.instances[1].close(); });
    view.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(Socket.instances).toHaveLength(2);
  });
  it('does not mount a late creation response after unmount', async () => {
    let resolve!: (value: typeof info) => void;
    mocks.create.mockReturnValue(new Promise<typeof info>(done => { resolve = done; }));
    const view = render(<TerminalView />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'New terminal' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }));
    view.unmount(); await act(async () => resolve(info));
    expect(Socket.instances).toHaveLength(0); expect(mocks.end).not.toHaveBeenCalled();
  });

  it('does not resurrect a dismissed exited tab from a final-drain list snapshot', async () => {
    mocks.list.mockResolvedValue([info]); render(<TerminalView />);
    await waitFor(() => expect(Socket.instances).toHaveLength(1));
    const socket = Socket.instances[0];
    act(() => socket.onopen?.()); ready(socket); complete(socket);
    control(socket, { type: 'exit', exitCode: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss terminal' }));
    mocks.list.mockResolvedValue([{ ...info, state: 'closing' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh terminals' }));
    await act(async () => {});
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(Socket.instances).toHaveLength(1);
  });

  it('confirms before ending and keeps the shell when cancelled', async () => {
    mocks.list.mockResolvedValue([info]); render(<TerminalView />);
    await waitFor(() => expect(Socket.instances).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'End terminal' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('End “Terminal 1”?');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 1' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.end).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: /Terminal 1/ })).toBeInTheDocument();
  });

  it('dismisses an ended tab from its close button without ending anything', async () => {
    mocks.list.mockResolvedValue([info]); render(<TerminalView />);
    await waitFor(() => expect(Socket.instances).toHaveLength(1));
    const socket = Socket.instances[0];
    act(() => socket.onopen?.()); ready(socket); complete(socket);
    control(socket, { type: 'exit', exitCode: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 1' }));
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.end).not.toHaveBeenCalled();
  });

  it('supports keyboard shortcuts for creating, switching, ending and zooming', async () => {
    const second = { ...info, id: 'second', title: 'Terminal 2' };
    mocks.list.mockResolvedValue([info, second]);
    const help = vi.fn(); render(<TerminalView onShowHelp={help} />);
    await waitFor(() => expect(Socket.instances).toHaveLength(2));
    const shortcut = (code: string, extra: object = { altKey: true, shiftKey: true }) => fireEvent.keyDown(window, { code, ...extra });
    shortcut('BracketRight');
    expect(screen.getByRole('tab', { name: /Terminal 2/ })).toHaveAttribute('aria-selected', 'true');
    shortcut('Digit1');
    expect(screen.getByRole('tab', { name: /Terminal 1/ })).toHaveAttribute('aria-selected', 'true');
    shortcut('BracketLeft');
    expect(screen.getByRole('tab', { name: /Terminal 2/ })).toHaveAttribute('aria-selected', 'true');
    shortcut('Slash'); expect(help).toHaveBeenCalledOnce();
    shortcut('Equal', { ctrlKey: true }); shortcut('Equal', { ctrlKey: true });
    expect(localStorage.getItem('shelldeck.terminalFontSize')).toBe('16');
    expect(mocks.terminals.every(terminal => (terminal.options as { fontSize?: number }).fontSize === 16)).toBe(true);
    shortcut('Digit0', { ctrlKey: true });
    expect(localStorage.getItem('shelldeck.terminalFontSize')).toBeNull();
    shortcut('KeyW');
    expect(screen.getByRole('dialog')).toHaveTextContent('End “Terminal 2”?');
    fireEvent.click(screen.getByRole('button', { name: 'Terminate' }));
    await waitFor(() => expect(mocks.end).toHaveBeenCalledWith('second'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'New terminal' })).toBeEnabled());
    expect(screen.queryByRole('tab', { name: /Terminal 2/ })).not.toBeInTheDocument();
    shortcut('KeyN');
    await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce());
    await waitFor(() => expect(Socket.instances).toHaveLength(3));
  });

  it('restores the saved font size and renames inline with F2', async () => {
    localStorage.setItem('shelldeck.terminalFontSize', '18');
    mocks.list.mockResolvedValue([info]); mocks.rename.mockImplementation(async (_id, title) => {
      const updated = { ...info, title, isTitleCustom: true }; mocks.list.mockResolvedValue([updated]); return updated;
    });
    render(<TerminalView />);
    await waitFor(() => expect(Socket.instances).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Font size 18px, reset' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('tab', { name: /Terminal 1/ }), { key: 'F2' });
    fireEvent.change(screen.getByLabelText('Terminal name'), { target: { value: 'Deploy' } });
    fireEvent.keyDown(screen.getByLabelText('Terminal name'), { key: 'Escape' });
    expect(screen.queryByLabelText('Terminal name')).not.toBeInTheDocument();
    expect(mocks.rename).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByRole('tab', { name: /Terminal 1/ }));
    fireEvent.change(screen.getByLabelText('Terminal name'), { target: { value: 'Deploy' } });
    fireEvent.submit(screen.getByLabelText('Terminal name'));
    await waitFor(() => expect(screen.getByRole('tab', { name: /Deploy/ })).toBeInTheDocument());
  });

});


const second = { ...info, id: 'second', title: 'Terminal 2' };
async function startTwo() {
  mocks.list.mockResolvedValue([info, second]);
  const view = render(<TerminalView />);
  await waitFor(() => expect(Socket.instances).toHaveLength(2));
  for (const socket of Socket.instances) { act(() => socket.onopen?.()); ready(socket); complete(socket); }
  return view;
}
const output = (index: number) => act(() => Socket.instances[index].onmessage?.({ data: new Uint8Array([65]).buffer }));
const written = (terminal: (typeof mocks.terminals)[number]) => act(() => terminal.write.mock.calls.at(-1)![1]());
const tabNames = () => screen.getAllByRole('tab').map(tab => tab.textContent?.replace(/,.*$/, ''));

describe('rendering', () => {
  it('uses gap-free rows and gives only the visible terminal a WebGL renderer', async () => {
    await startTwo();
    expect(mocks.terminals.every(terminal => terminal.ctor.lineHeight === 1)).toBe(true);
    await waitFor(() => expect(mocks.webgl).toHaveLength(1));
    fireEvent.click(screen.getByRole('tab', { name: /Terminal 2/ }));
    expect(mocks.webgl[0].dispose).toHaveBeenCalledOnce(); await waitFor(() => expect(mocks.webgl).toHaveLength(2));
    fireEvent.click(screen.getByRole('tab', { name: /Terminal 1/ }));
    expect(mocks.webgl[1].dispose).toHaveBeenCalledOnce(); await waitFor(() => expect(mocks.webgl).toHaveLength(3));
    // Switching away before the renderer exists must not leave an orphaned context behind.
    fireEvent.click(screen.getByRole('tab', { name: /Terminal 2/ })); fireEvent.click(screen.getByRole('tab', { name: /Terminal 1/ }));
    await act(async () => {});
    expect(mocks.webgl.filter(renderer => renderer.dispose.mock.calls.length === 0)).toHaveLength(1);
  });
  it('keeps working with the DOM renderer when WebGL is unavailable', async () => {
    mocks.webglFails.value = true;
    render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    await act(async () => {});
    expect(mocks.webgl).toHaveLength(0); expect(terminal.options.disableStdin).toBe(false);
  });
  it('drops WebGL when its context is lost and tries again when the tab is next shown', async () => {
    await startTwo();
    await waitFor(() => expect(mocks.webgl).toHaveLength(1));
    act(() => mocks.webgl[0].contextLoss?.());
    expect(mocks.webgl[0].dispose).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('tab', { name: /Terminal 2/ }));
    await waitFor(() => expect(mocks.webgl).toHaveLength(2));
    fireEvent.click(screen.getByRole('tab', { name: /Terminal 1/ }));
    await waitFor(() => expect(mocks.webgl).toHaveLength(3)); expect(mocks.webgl[0].dispose).toHaveBeenCalledOnce();
  });
  it('shows a jump-to-latest button only while scrolled up and flags unseen output', async () => {
    render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    expect(screen.queryByRole('button', { name: /Scroll to/ })).not.toBeInTheDocument();
    terminal.buffer.active.baseY = 50; terminal.buffer.active.viewportY = 10;
    act(() => terminal.scrolled?.());
    expect(screen.getByRole('button', { name: 'Scroll to latest output' })).toBeInTheDocument();
    act(() => socket.onmessage?.({ data: new Uint8Array([65]).buffer })); written(terminal);
    fireEvent.click(screen.getByRole('button', { name: 'Scroll to new output' }));
    expect(terminal.scrollToBottom).toHaveBeenCalledOnce();
    terminal.buffer.active.viewportY = 50; act(() => terminal.scrolled?.());
    expect(screen.queryByRole('button', { name: /Scroll to/ })).not.toBeInTheDocument();
  });
  it('flashes the active terminal on bell but only after the screen is restored', async () => {
    render(<TerminalView />); const { socket, terminal } = await start();
    act(() => terminal.belled?.());
    expect(document.querySelector('[class*="bell-flash"]')).toBeNull();
    ready(socket); complete(socket); act(() => terminal.belled?.());
    expect(document.querySelector('[class*="bell-flash"]')).not.toBeNull();
  });
  it('opens links only with a modifier and only for web addresses', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    render(<TerminalView />); const { terminal } = await start();
    const activate = mocks.links[0].handler!;
    activate(new MouseEvent('click'), 'https://example.com/a'); expect(open).not.toHaveBeenCalled();
    activate(new MouseEvent('click', { ctrlKey: true }), 'https://example.com/a');
    expect(open).toHaveBeenCalledExactlyOnceWith('https://example.com/a', '_blank', 'noopener,noreferrer');
    activate(new MouseEvent('click', { metaKey: true }), 'javascript:alert(1)'); activate(new MouseEvent('click', { ctrlKey: true }), 'file:///etc/passwd');
    expect(open).toHaveBeenCalledOnce();
    const handler = terminal.ctor.linkHandler as { activate: (event: MouseEvent, uri: string) => void; allowNonHttpProtocols: boolean };
    handler.activate(new MouseEvent('click', { metaKey: true }), 'http://example.org/'); expect(open).toHaveBeenCalledTimes(2);
    handler.activate(new MouseEvent('click'), 'http://example.org/'); expect(open).toHaveBeenCalledTimes(2);
    expect(handler.allowNonHttpProtocols).toBe(false);
    open.mockRestore();
  });
});

describe('copying from the terminal', () => {
  it('copies Ctrl+C selection once and clears only after success, preserving shell interrupts', async () => {
    let resolve!: () => void;
    const writeText = vi.fn().mockReturnValue(new Promise<void>(done => { resolve = done; }));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    const init = { code: 'KeyC', key: 'c', ctrlKey: true, cancelable: true };
    expect(terminal.keyHandler?.(new KeyboardEvent('keydown', init))).toBe(true);
    terminal.selection = '雪\nsecond line';
    const down = new KeyboardEvent('keydown', init);
    expect(terminal.keyHandler?.(down)).toBe(false); expect(down.defaultPrevented).toBe(true);
    expect(terminal.clearSelection).not.toHaveBeenCalled();
    await act(async () => resolve());
    expect(writeText).toHaveBeenCalledExactlyOnceWith('雪\nsecond line');
    expect(terminal.clearSelection).toHaveBeenCalledOnce();
    expect(terminal.keyHandler?.(new KeyboardEvent('keydown', { ...init, repeat: true }))).toBe(false);
    expect(terminal.keyHandler?.(new KeyboardEvent('keyup', init))).toBe(false);
    expect(writeText).toHaveBeenCalledOnce();
    expect(terminal.keyHandler?.(new KeyboardEvent('keydown', init))).toBe(true);
  });
  it('preserves selection on failure, then clears after retry succeeds', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('blocked')).mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    terminal.selection = 'keep me';
    terminal.keyHandler?.(new KeyboardEvent('keydown', { code: 'KeyC', ctrlKey: true }));
    const retry = await screen.findByRole('button', { name: 'Copy' });
    expect(terminal.clearSelection).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await waitFor(() => expect(terminal.clearSelection).toHaveBeenCalledOnce());
  });
  it.each(['selection change', 'unmount'])('does not clear stale selection after %s', async scenario => {
    let resolve!: () => void;
    const writeText = vi.fn().mockReturnValue(new Promise<void>(done => { resolve = done; }));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const view = render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    terminal.selection = 'original';
    terminal.keyHandler?.(new KeyboardEvent('keydown', { code: 'KeyC', ctrlKey: true }));
    if (scenario === 'selection change') { terminal.selection = ''; terminal.selection = 'original'; }
    else view.unmount();
    await act(async () => resolve());
    expect(terminal.clearSelection).not.toHaveBeenCalled();
  });

  it('copies the selection with Ctrl+Shift+C exactly once per key press', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined); vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    terminal.selection = 'picked text';
    const init = { code: 'KeyC', ctrlKey: true, shiftKey: true, cancelable: true };
    const down = new KeyboardEvent('keydown', init);
    expect(terminal.keyHandler?.(down)).toBe(false); expect(down.defaultPrevented).toBe(true);
    expect(terminal.keyHandler?.(new KeyboardEvent('keyup', init))).toBe(false);
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith('picked text'));
    expect(await screen.findByText('Copied to clipboard')).toBeInTheDocument();
    terminal.selection = ''; terminal.keyHandler?.(new KeyboardEvent('keydown', init)); expect(writeText).toHaveBeenCalledOnce();
  });
  it('copies on select only when enabled', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined); vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    const output = screen.getByLabelText('Shell output');
    terminal.selection = 'dragged';
    fireEvent.mouseDown(output, { button: 0 }); fireEvent.mouseUp(document);
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Terminal settings' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Copy on select' }));
    fireEvent.mouseDown(output, { button: 2 }); fireEvent.mouseUp(document); expect(writeText).not.toHaveBeenCalled();
    fireEvent.mouseDown(output, { button: 0 }); fireEvent.mouseUp(document);
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith('dragged'));
    fireEvent.mouseDown(output, { button: 0 }); fireEvent.mouseUp(document);
    expect(writeText).toHaveBeenCalledOnce();
    expect(JSON.parse(localStorage.getItem('shelldeck.terminalPrefs')!)).toEqual({ copyOnSelect: true });
  });
});

describe('shaped terminal transport', () => {
  it('decodes restoration, acknowledges logical bytes, batches input and stops timers on unmount', async () => {
    Socket.selectedProtocol = shapedProtocol;
    const view = render(<TerminalView />); const { socket, terminal } = await start(false);
    expect(socket.protocol).toBe(shapedProtocol);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    act(() => socket.onopen?.());
    act(() => vi.advanceTimersByTime(25));
    expect(JSON.parse(decodeEnvelope(socket.send.mock.calls[0][0].buffer) as string)).toMatchObject({ type: 'attach' });
    ready(socket, 3);
    act(() => socket.onmessage?.({ data: encodeEnvelope(1, new Uint8Array([0xe9, 0x9b, 0xaa])).buffer }));
    expect([...terminal.write.mock.calls[0][0]]).toEqual([0xe9, 0x9b, 0xaa]);
    complete(socket); act(() => terminal.write.mock.calls[0][1]());
    expect(terminal.options.disableStdin).toBe(false);
    act(() => { terminal.data?.('a'); terminal.data?.('b'); vi.advanceTimersByTime(25); });
    const messages = socket.send.mock.calls.slice(1).map(([data]) => decodeEnvelope(data.buffer));
    const ack = messages.find(message => typeof message === 'string' && JSON.parse(message).type === 'ack');
    expect(JSON.parse(ack as string)).toEqual({ type: 'ack', bytes: 3 });
    const input = messages.find(message => message instanceof Uint8Array);
    expect([...(input as Uint8Array)]).toEqual([97, 98]);
    const writes = terminal.write.mock.calls.length;
    act(() => socket.onmessage?.({ data: encodeEnvelope(0, new Uint8Array()).buffer }));
    expect(terminal.write).toHaveBeenCalledTimes(writes);
    view.unmount(); const sends = socket.send.mock.calls.length;
    act(() => vi.advanceTimersByTime(1000)); expect(socket.send).toHaveBeenCalledTimes(sends);
  });
  it('uses the server choice on every connection and ignores obsolete browser preferences', async () => {
    localStorage.setItem('shelldeck.terminalPrefs', '{"trafficShaping":true}');
    render(<TerminalView />); const { socket } = await start(); ready(socket); complete(socket);
    expect(socket.offeredProtocols).toEqual([shapedProtocol, 'shelldeck.terminal.v3']);
    expect(socket.protocol).toBe('shelldeck.terminal.v3');
    fireEvent.click(screen.getByRole('button', { name: 'Terminal settings' }));
    expect(screen.queryByRole('switch', { name: 'Traffic shaping' })).not.toBeInTheDocument();
    Socket.selectedProtocol = shapedProtocol;
    act(() => { socket.readyState = 3; socket.onclose?.(); });
    await waitFor(() => expect(Socket.instances).toHaveLength(2), { timeout: 3000 });
    expect(Socket.instances[1].protocol).toBe(shapedProtocol);
  });
  it('rejects an unsupported server-selected protocol', async () => {
    Socket.selectedProtocol = shapedProtocol;
    render(<TerminalView />); const { socket } = await start(false);
    socket.protocol = ''; act(() => socket.onopen?.());
    expect(screen.getByRole('status')).toHaveTextContent('The server selected an unsupported terminal protocol. Update the server and reload.');
    expect(socket.send).not.toHaveBeenCalled(); expect(Socket.instances).toHaveLength(1);
  });
  it('rejects a malformed shaped response before rendering it', async () => {
    Socket.selectedProtocol = shapedProtocol;
    render(<TerminalView />); const { socket, terminal } = await start();
    act(() => socket.onmessage?.({ data: new ArrayBuffer(255) }));
    expect(screen.getByRole('status')).toHaveTextContent('Invalid terminal response.');
    expect(terminal.write).not.toHaveBeenCalled(); expect(socket.close).toHaveBeenCalled();
  });
});

describe('terminal preferences', () => {
  it('applies, saves and resets settings from the popover', async () => {
    render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    expect(terminal.ctor).toMatchObject({ lineHeight: 1, cursorStyle: 'block', cursorBlink: true });
    fireEvent.click(screen.getByRole('button', { name: 'Terminal settings' }));
    expect(screen.getByRole('dialog', { name: 'Terminal settings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled();
    mocks.fits.mockClear();
    fireEvent.change(screen.getByRole('slider', { name: 'Line height' }), { target: { value: '1.25' } });
    expect(terminal.options).toMatchObject({ lineHeight: 1.25 }); expect(mocks.fits).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: 'Bar' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Blinking cursor' }));
    expect(terminal.options).toMatchObject({ cursorStyle: 'bar', cursorBlink: false });
    fireEvent.change(screen.getByRole('slider', { name: 'Font size' }), { target: { value: '18' } });
    expect(terminal.options).toMatchObject({ fontSize: 18 }); expect(localStorage.getItem('shelldeck.terminalFontSize')).toBe('18');
    expect(JSON.parse(localStorage.getItem('shelldeck.terminalPrefs')!)).toEqual({ lineHeight: 1.25, cursorStyle: 'bar', cursorBlink: false });
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(terminal.options).toMatchObject({ lineHeight: 1, cursorStyle: 'block', cursorBlink: true, fontSize: 14 });
    expect(localStorage.getItem('shelldeck.terminalPrefs')).toBeNull(); expect(localStorage.getItem('shelldeck.terminalFontSize')).toBeNull();
  });
  it('restores saved settings, ignores invalid ones and closes with Escape or an outside click', async () => {
    localStorage.setItem('shelldeck.terminalPrefs', JSON.stringify({ lineHeight: 9, cursorStyle: 'wavy', cursorBlink: false, copyOnSelect: 'yes' }));
    render(<TerminalView />); const { terminal } = await start();
    expect(terminal.ctor).toMatchObject({ lineHeight: 1.5, cursorStyle: 'block', cursorBlink: false });
    const trigger = screen.getByRole('button', { name: 'Terminal settings' });
    fireEvent.click(trigger); expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Font size' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(trigger).toHaveFocus();
    fireEvent.click(trigger); fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('tabs', () => {
  it('flags background tabs with new output or a bell until they are opened', async () => {
    await startTwo();
    output(1);
    expect(screen.getByRole('tab', { name: /Terminal 2.*new output/ })).toBeInTheDocument();
    act(() => mocks.terminals[1].belled?.());
    expect(screen.getByRole('tab', { name: /Terminal 2.*bell/ })).toBeInTheDocument();
    output(1);
    expect(screen.getByRole('tab', { name: /Terminal 2.*bell/ })).toBeInTheDocument();
    output(0);
    expect(screen.getByRole('tab', { name: /Terminal 1/ })).not.toHaveAccessibleName(/output|bell/);
    fireEvent.click(screen.getByRole('tab', { name: /Terminal 2/ }));
    expect(screen.getByRole('tab', { name: /Terminal 2/ })).not.toHaveAccessibleName(/output|bell/);
    fireEvent.click(screen.getByRole('tab', { name: /Terminal 1/ }));
    expect(screen.getByRole('tab', { name: /Terminal 2/ })).not.toHaveAccessibleName(/output|bell/);
  });
  it('ignores output written while a tab is still restoring', async () => {
    mocks.list.mockResolvedValue([info, second]); render(<TerminalView />);
    await waitFor(() => expect(Socket.instances).toHaveLength(2));
    ready(Socket.instances[1], 1); output(1); written(mocks.terminals[1]);
    expect(screen.getByRole('tab', { name: /Terminal 2/ })).not.toHaveAccessibleName(/output/);
    complete(Socket.instances[1]); output(1);
    expect(screen.getByRole('tab', { name: /Terminal 2/ })).toHaveAccessibleName(/new output/);
  });
  it('shows how a shell ended', async () => {
    await startTwo();
    control(Socket.instances[0], { type: 'exit', exitCode: 2 });
    control(Socket.instances[1], { type: 'exit', exitCode: null, signal: 9 });
    expect(screen.getByRole('tab', { name: /Terminal 1.*exit 2/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Terminal 2.*signal 9/ })).toBeInTheDocument();
    mocks.list.mockResolvedValue([]); fireEvent.click(screen.getByRole('button', { name: 'Refresh terminals' }));
    await act(async () => {});
    expect(screen.getByRole('tab', { name: /Terminal 1.*exit 2/ })).toBeInTheDocument();
  });
  it('closes tabs with the middle button after confirming, without autoscroll', async () => {
    mocks.list.mockResolvedValue([info]); render(<TerminalView />);
    await waitFor(() => expect(Socket.instances).toHaveLength(1));
    const wrapper = screen.getByRole('tab', { name: /Terminal 1/ }).parentElement!;
    expect(fireEvent.mouseDown(wrapper, { button: 1 })).toBe(false);
    expect(fireEvent.mouseDown(wrapper, { button: 0 })).toBe(true);
    fireEvent(wrapper, new MouseEvent('auxclick', { button: 0, bubbles: true })); expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent(wrapper, new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
    expect(screen.getByRole('dialog')).toHaveTextContent('End “Terminal 1”?');
    expect(mocks.end).not.toHaveBeenCalled();
  });
  it('reorders tabs with Shift+arrows and remembers the order', async () => {
    const view = await startTwo();
    expect(tabNames()).toEqual(['Terminal 1', 'Terminal 2']);
    fireEvent.keyDown(screen.getByRole('tab', { name: /Terminal 1/ }), { key: 'ArrowRight', shiftKey: true });
    expect(tabNames()).toEqual(['Terminal 2', 'Terminal 1']);
    fireEvent.keyDown(screen.getByRole('tab', { name: /Terminal 1/ }), { key: 'ArrowRight', shiftKey: true });
    expect(tabNames()).toEqual(['Terminal 2', 'Terminal 1']);
    expect(Socket.instances).toHaveLength(2);
    expect(localStorage.getItem('shelldeck.tabOrder')).toBe(JSON.stringify(['second', 'test-id']));
    view.unmount(); Socket.instances = [];
    render(<TerminalView />); await waitFor(() => expect(Socket.instances).toHaveLength(2));
    expect(tabNames()).toEqual(['Terminal 2', 'Terminal 1']);
    mocks.list.mockResolvedValue([info, second, { ...info, id: 'third', title: 'Terminal 3' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh terminals' })); await act(async () => {});
    expect(tabNames()).toEqual(['Terminal 2', 'Terminal 1', 'Terminal 3']);
  });
  it('reorders tabs by dragging', async () => {
    await startTwo();
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() };
    const first = screen.getByRole('tab', { name: /Terminal 1/ }).parentElement!, other = screen.getByRole('tab', { name: /Terminal 2/ }).parentElement!;
    fireEvent.dragStart(first, { dataTransfer });
    fireEvent.dragOver(other, { dataTransfer, clientX: 10 });
    fireEvent.drop(other, { dataTransfer, clientX: 10 });
    expect(tabNames()).toEqual(['Terminal 2', 'Terminal 1']);
    fireEvent.dragOver(first, { dataTransfer }); fireEvent.drop(first, { dataTransfer });
    expect(tabNames()).toEqual(['Terminal 2', 'Terminal 1']);
  });
  it('toggles focus mode from the keyboard and hides the tab strip', async () => {
    const toggle = vi.fn(); const view = render(<TerminalView onToggleFocus={toggle} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'New terminal' })).toBeEnabled());
    fireEvent.keyDown(window, { code: 'KeyF', altKey: true, shiftKey: true }); expect(toggle).toHaveBeenCalledOnce();
    view.rerender(<TerminalView onToggleFocus={toggle} focusMode />);
    expect(screen.queryByRole('button', { name: 'New terminal' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    view.rerender(<TerminalView onToggleFocus={toggle} />);
    expect(screen.getByRole('button', { name: 'New terminal' })).toBeInTheDocument();
  });
});

describe('terminal search', () => {
  it('gates search on restoration, debounces literal queries, navigates and restores focus', async () => {
    render(<TerminalView />); const { socket, terminal } = await start();
    expect(screen.getByRole('button', { name: 'Find in terminal' })).toBeDisabled();
    ready(socket); complete(socket);
    fireEvent.keyDown(window, { code: 'KeyF', ctrlKey: true, shiftKey: true });
    const input = screen.getByRole('textbox', { name: 'Find text' });
    expect(input).toHaveFocus(); expect(input).toHaveAttribute('maxlength', '1024');
    vi.useFakeTimers();
    fireEvent.change(input, { target: { value: 'a.* ' } });
    act(() => vi.advanceTimersByTime(149)); expect(mocks.searches[0].findNext).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(mocks.searches[0].findNext).toHaveBeenCalledWith('a.* ', expect.objectContaining({ regex: false, caseSensitive: false, wholeWord: false, incremental: true }));
    act(() => mocks.searches[0].result?.({ resultIndex: 0, resultCount: 2 }));
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mocks.searches[0].findNext).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(mocks.searches[0].findPrevious).toHaveBeenCalledOnce();
    const sends = socket.send.mock.calls.length;
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('search')).not.toBeInTheDocument(); expect(terminal.focus).toHaveBeenCalled();
    expect(socket.send).toHaveBeenCalledTimes(sends); expect(Socket.instances).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Find in terminal' }));
    expect(screen.getByRole('textbox', { name: 'Find text' })).toHaveValue('a.* ');
    fireEvent.change(screen.getByRole('textbox', { name: 'Find text' }), { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Next match' })).toBeDisabled();
  });

  it('reports missing and limited results and keeps navigation available at the limit', async () => {
    render(<TerminalView />); const { socket } = await start(); ready(socket); complete(socket);
    fireEvent.click(screen.getByRole('button', { name: 'Find in terminal' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Find text' }), { target: { value: 'needle' } });
    act(() => mocks.searches[0].result?.({ resultIndex: -1, resultCount: 0 }));
    expect(screen.getByText('No matches')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next match' })).toBeDisabled();
    act(() => mocks.searches[0].result?.({ resultIndex: -1, resultCount: 1000 }));
    expect(screen.getByText('Many matches—refine search')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next match' })).toBeEnabled();
  });

  it('keeps queries per tab without stealing tab-bar focus or recreating sockets', async () => {
    mocks.list.mockResolvedValue([info, { ...info, id: 'second', title: 'Terminal 2' }]);
    render(<TerminalView />); await waitFor(() => expect(Socket.instances).toHaveLength(2));
    for (const socket of Socket.instances) { ready(socket); complete(socket); }
    fireEvent.keyDown(window, { code: 'KeyF', metaKey: true, shiftKey: true });
    fireEvent.change(screen.getByRole('textbox', { name: 'Find text' }), { target: { value: 'first' } });
    fireEvent.keyDown(window, { code: 'KeyF', metaKey: true, shiftKey: true });
    fireEvent.click(screen.getByRole('tab', { name: /Terminal 2/ }));
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Find in terminal' }));
    expect(screen.getByRole('textbox', { name: 'Find text' })).toHaveValue('');
    fireEvent.change(screen.getByRole('textbox', { name: 'Find text' }), { target: { value: 'second' } });
    fireEvent.keyDown(screen.getByRole('tab', { name: /Terminal 2/ }), { key: 'ArrowLeft' });
    expect(screen.getByRole('textbox', { name: 'Find text' })).toHaveValue('first');
    expect(screen.getByRole('tab', { name: /Terminal 1/ })).toHaveFocus();
    expect(Socket.instances).toHaveLength(2); expect(mocks.searches).toHaveLength(2);
  });

  it('retains the query on reconnect, waits for restoration, and searches ended output', async () => {
    const view = render(<TerminalView />); const { socket } = await start(); ready(socket); complete(socket);
    fireEvent.click(screen.getByRole('button', { name: 'Find in terminal' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Find text' }), { target: { value: 'saved' } });
    vi.useFakeTimers(); await act(async () => socket.close());
    expect(screen.getByRole('textbox', { name: 'Find text' })).toBeDisabled();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(mocks.searches).toHaveLength(2); expect(mocks.searches[0].listenerDisposed).toHaveBeenCalledOnce();
    expect(mocks.searches[1].findNext).not.toHaveBeenCalled();
    ready(Socket.instances[1]); complete(Socket.instances[1]);
    act(() => vi.advanceTimersByTime(150));
    expect(mocks.searches[1].findNext).toHaveBeenCalledWith('saved', expect.anything());
    control(Socket.instances[1], { type: 'exit', exitCode: 0 });
    expect(screen.getByRole('textbox', { name: 'Find text' })).toBeEnabled();
    view.unmount(); expect(mocks.searches[1].listenerDisposed).toHaveBeenCalledOnce();
  });

  it('suppresses the terminal find shortcut and respects rename and modal focus', async () => {
    render(<TerminalView />); const { socket, terminal } = await start(); ready(socket); complete(socket);
    expect(terminal.keyHandler?.(new KeyboardEvent('keydown', { code: 'KeyF', ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(terminal.keyHandler?.(new KeyboardEvent('keydown', { code: 'KeyF', ctrlKey: true }))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    fireEvent.keyDown(window, { code: 'KeyF', ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByLabelText('Terminal name'), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'End terminal' }));
    fireEvent.keyDown(window, { code: 'KeyF', ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
  });
});

describe('native image paste transport', () => {
  function imageGesture() {
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 2, height: 2, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(new Blob(['png'], { type: 'image/png' })));
    const file = new File(['image'], 'image.png', { type: 'image/png' });
    fireEvent.paste(screen.getByLabelText('Shell output'), { clipboardData: {
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }], getData: () => '',
    } });
  }
  function imageReady(socket: Socket) {
    control(socket, { type: 'ready', rows: 24, cols: 80, restoreBytes: 0, restoreKind: 'snapshot',
      historyTruncated: false, scrollbackLines: 1000, nativeImageClipboard: true, attachmentId: 'image-lease' });
    complete(socket);
  }
  it.each(['shelldeck.terminal.v3', shapedProtocol])('sends raw Ctrl+V after upload over %s', async protocol => {
    Socket.selectedProtocol = protocol; mocks.uploadImage.mockResolvedValue(undefined);
    render(<TerminalView />); const { socket } = await start(); imageReady(socket);
    imageGesture();
    await waitFor(() => expect(mocks.uploadImage).toHaveBeenCalledWith('test-id', 'image-lease', expect.any(Blob), expect.any(AbortSignal)));
    await waitFor(() => expect(socket.send.mock.calls.some(([value]) => {
      if (typeof value === 'string') return false;
      const bytes = protocol === shapedProtocol ? decodeEnvelope(value.buffer) : value;
      return bytes instanceof Uint8Array && bytes.length === 1 && bytes[0] === 0x16;
    })).toBe(true));
  });
  it('never triggers image paste after a connection closes during upload', async () => {
    let resolve!: () => void;
    mocks.uploadImage.mockImplementation(() => new Promise<void>(done => { resolve = done; }));
    render(<TerminalView />); const { socket } = await start(); imageReady(socket);
    imageGesture(); await waitFor(() => expect(mocks.uploadImage).toHaveBeenCalledOnce());
    act(() => socket.close());
    await act(async () => resolve());
    expect(socket.send.mock.calls.some(([value]) => value instanceof Uint8Array && value[0] === 0x16)).toBe(false);
    const signal = mocks.uploadImage.mock.calls[0][3] as AbortSignal;
    expect(signal.aborted).toBe(true);
  });
});
