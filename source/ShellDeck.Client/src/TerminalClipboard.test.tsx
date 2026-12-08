import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { TerminalClipboard } from './TerminalClipboard';
import type { ImagePaste } from './lib/imageClipboard';
import type { CopyRequest } from './TerminalClipboard';
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function setup(selection = '', enabled = true, extra: { bracketed?: boolean; onFind?: () => void; confirmPaste?: boolean } = {}) {
  const terminal = { getSelection: () => selection, focus: vi.fn(), paste: vi.fn(), selectAll: vi.fn(),
    modes: { bracketedPasteMode: extra.bracketed ?? false }, options: { disableStdin: !enabled } };
  const terminalRef = { current: terminal as unknown as Terminal | null };
  const readText = vi.fn().mockResolvedValue('first\nsecond');
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { readText, writeText } });
  const requestCopyRef = { current: null as CopyRequest | null };
  const imagePasteRef = { current: null as ImagePaste | null };
  const props = { terminalRef, requestCopyRef, imagePasteRef, enabled, active: true, onFind: extra.onFind, confirmPaste: extra.confirmPaste };
  const view = render(<TerminalClipboard {...props}><div data-testid="terminal" /></TerminalClipboard>);
  const target = screen.getByTestId('terminal');
  const open = () => fireEvent.contextMenu(target, { clientX: 10, clientY: 10 });
  return { ...view, requestCopyRef, imagePasteRef, props, target, open, terminal, terminalRef, readText, writeText };
}
describe('terminal clipboard menu', () => {
  it('blocks right-button events before native terminal listeners, preserving other mouse input', () => {
    const { target, open } = setup();
    const listener = vi.fn();
    for (const name of ['mousedown', 'mouseup', 'mousemove', 'contextmenu', 'auxclick']) target.addEventListener(name, listener);
    fireEvent.mouseDown(target, { button: 2 });
    fireEvent.mouseMove(target, { buttons: 2 });
    fireEvent.mouseUp(target, { button: 2 });
    fireEvent(target, new MouseEvent('auxclick', { button: 2, bubbles: true }));
    open(); expect(listener).not.toHaveBeenCalled();
    fireEvent.mouseDown(target, { button: 0 });
    fireEvent.mouseUp(target, { button: 0 });
    fireEvent.mouseDown(target, { button: 1 });
    expect(listener).toHaveBeenCalledTimes(3);
  });
  it('pastes browser text through xterm and disables copy without a selection', async () => {
    const { open, terminal, readText } = setup('', true, { bracketed: true }); open();
    expect(screen.getByRole('menuitem', { name: 'Copy' })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: 'Paste' })).toHaveFocus();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith('first\nsecond'));
    expect(readText).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
  it('copies the selection and supports keyboard navigation and Escape', async () => {
    const { open, terminal, writeText } = setup('selected text'); open();
    expect(screen.getByRole('menuitem', { name: 'Copy' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Paste' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(terminal.focus).toHaveBeenCalled();
    open(); fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('selected text'));
    expect(await screen.findByText('Copied to clipboard')).toBeInTheDocument();
  });
  it('offers selecting all output and finding, and keeps the menu on screen', () => {
    const onFind = vi.fn();
    const { open, terminal } = setup('', true, { onFind });
    vi.stubGlobal('innerWidth', 300); vi.stubGlobal('innerHeight', 200);
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 240, height: 150 } as DOMRect);
    fireEvent.contextMenu(screen.getByTestId('terminal'), { clientX: 290, clientY: 190 });
    const menu = screen.getByRole('menu');
    expect(menu.style.left).toBe('52px'); expect(menu.style.top).toBe('42px');
    rect.mockRestore();
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['CopyCtrl+Shift+C', 'PasteCtrl+V', 'Select all', 'Find…Ctrl+Shift+F']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Select all' }));
    expect(terminal.selectAll).toHaveBeenCalledOnce(); expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    open(); fireEvent.click(screen.getByRole('menuitem', { name: 'Find…' }));
    expect(onFind).toHaveBeenCalledOnce(); expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
  it('disables Find when the terminal cannot be searched', () => {
    const { open } = setup(); open();
    expect(screen.getByRole('menuitem', { name: 'Find…' })).toBeDisabled();
  });
  it.each(['denied', 'unavailable'])('offers keyboard paste when clipboard access is %s', async kind => {
    const { open, terminal, readText } = setup();
    if (kind === 'denied') readText.mockRejectedValue(new Error('denied'));
    else vi.stubGlobal('navigator', {});
    open(); fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Use Ctrl+V / ⌘V to paste.');
    expect(terminal.paste).not.toHaveBeenCalled();
  });
  it('lets a paste notice time out', async () => {
    const { open, readText } = setup(); readText.mockRejectedValue(new Error('denied'));
    vi.useFakeTimers();
    open(); fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    await act(async () => {});
    expect(screen.getByRole('status')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(3999); }); expect(screen.getByRole('status')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1); }); expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
  it.each(['inactive', 'disconnected', 'replaced', 'unmounted'])('discards a pending clipboard read when %s', async change => {
    const { open, terminal, terminalRef, readText, rerender, props, unmount } = setup();
    let resolve!: (text: string) => void;
    readText.mockReturnValue(new Promise<string>(done => { resolve = done; }));
    open(); fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    if (change === 'unmounted') unmount();
    else if (change === 'replaced') terminalRef.current = null;
    else rerender(<TerminalClipboard {...props} active={change !== 'inactive'} enabled={change !== 'disconnected'}><div /></TerminalClipboard>);
    await act(async () => resolve('late text'));
    expect(terminal.paste).not.toHaveBeenCalled();
  });
  it('disables paste before ready and dismisses on outside clicks', () => {
    const { open } = setup('selection', false); open();
    expect(screen.getByRole('menuitem', { name: 'Paste' })).toBeDisabled();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

describe('multi-line paste guard', () => {
  it('asks before pasting line breaks into programs without bracketed paste', async () => {
    const { open, terminal } = setup();
    open(); fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Paste 2 lines?');
    expect(screen.getByLabelText('Text to paste')).toHaveTextContent(/first\s+second/);
    expect(terminal.paste).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(terminal.paste).not.toHaveBeenCalled(); expect(terminal.focus).toHaveBeenCalled();
    open(); fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Paste' }));
    expect(terminal.paste).toHaveBeenCalledExactlyOnceWith('first\nsecond');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('pastes single lines and bracketed pastes immediately, and honours the setting', async () => {
    const single = setup(); single.readText.mockResolvedValue('ls -la');
    single.open(); fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    await waitFor(() => expect(single.terminal.paste).toHaveBeenCalledWith('ls -la'));
    cleanup();
    const off = setup('', true, { confirmPaste: false });
    off.open(); fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    await waitFor(() => expect(off.terminal.paste).toHaveBeenCalledWith('first\nsecond'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('intercepts browser paste events before xterm handles them', async () => {
    const { target, terminal } = setup();
    const paste = (text: string) => {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
      target.dispatchEvent(event); return event;
    };
    expect(paste('one line').defaultPrevented).toBe(false);
    const multi = paste('rm -rf x\nls');
    expect(multi.defaultPrevented).toBe(true);
    expect(await screen.findByRole('dialog')).toHaveTextContent('Paste 2 lines?');
    fireEvent.click(screen.getByRole('button', { name: 'Paste' }));
    expect(terminal.paste).toHaveBeenCalledExactlyOnceWith('rm -rf x\nls');
  });
  it('does not intercept pastes while the shell is not accepting input', () => {
    const { target } = setup('', false);
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => 'a\nb' } });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false); expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('discards a confirmation when the terminal becomes unavailable', async () => {
    const { open, terminal, rerender, props } = setup();
    open(); fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    await screen.findByRole('dialog');
    rerender(<TerminalClipboard {...props} enabled={false}><div /></TerminalClipboard>);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<TerminalClipboard {...props}><div /></TerminalClipboard>);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(terminal.paste).not.toHaveBeenCalled();
  });
});

describe('terminal app copy requests', () => {
  it('reports success only after writing the requested text, then dismisses itself', async () => {
    const { requestCopyRef, writeText } = setup();
    let resolve!: () => void;
    writeText.mockReturnValue(new Promise<void>(done => { resolve = done; }));
    vi.useFakeTimers();
    act(() => requestCopyRef.current?.('雪\nhello'));
    expect(writeText).toHaveBeenCalledWith('雪\nhello');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await act(async () => resolve());
    expect(screen.getByText('Copied to clipboard')).toBeInTheDocument();
    expect(screen.getByText('7 characters · 2 lines')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(2199); }); expect(screen.getByText('Copied to clipboard')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1); }); expect(screen.queryByText('Copied to clipboard')).not.toBeInTheDocument();
  });
  it('keeps the confirmation while hovered and dismisses it when asked', async () => {
    const { requestCopyRef } = setup();
    vi.useFakeTimers();
    await act(async () => requestCopyRef.current?.('x'));
    const toast = screen.getByText('Copied to clipboard').closest('div.pointer-events-auto')!;
    fireEvent.mouseEnter(toast); act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByText('Copied to clipboard')).toBeInTheDocument();
    fireEvent.mouseLeave(toast); act(() => { vi.advanceTimersByTime(2200); });
    expect(screen.queryByText('Copied to clipboard')).not.toBeInTheDocument();
    await act(async () => requestCopyRef.current?.('y'));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss copy notification' }));
    expect(screen.queryByText('Copied to clipboard')).not.toBeInTheDocument();
  });
  it('shortens the confirmation for quiet copies and allows user copies after the shell ends', async () => {
    const { requestCopyRef, writeText } = setup('', false);
    act(() => requestCopyRef.current?.('ignored while not running'));
    expect(writeText).not.toHaveBeenCalled();
    vi.useFakeTimers();
    await act(async () => requestCopyRef.current?.('selected', { quiet: true, user: true }));
    expect(screen.getByText('Copied to clipboard')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1400); });
    expect(screen.queryByText('Copied to clipboard')).not.toBeInTheDocument();
  });
  it('retries blocked copies with a click and offers selectable text if retry fails', async () => {
    const { requestCopyRef, writeText } = setup();
    writeText.mockRejectedValue(new Error('denied'));
    act(() => requestCopyRef.current?.('requested text'));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('textbox', { name: 'Text to copy' })).toHaveValue('requested text');
    expect(writeText).toHaveBeenCalledTimes(2);
  });
  it('copies successfully on click after automatic copying is blocked', async () => {
    const { requestCopyRef, writeText } = setup();
    writeText.mockRejectedValueOnce(new Error('activation required'));
    act(() => requestCopyRef.current?.('requested text'));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    expect(await screen.findByText('Copied to clipboard')).toBeInTheDocument();
  });
  it('offers manual copying when the clipboard API is unavailable', async () => {
    const { requestCopyRef } = setup();
    vi.stubGlobal('navigator', {});
    act(() => requestCopyRef.current?.('manual'));
    expect(await screen.findByRole('textbox', { name: 'Text to copy' })).toHaveValue('manual');
  });
  it.each(['inactive', 'disconnected', 'replaced', 'unmounted', 'newer', 'dismissed'])('ignores late results after %s', async change => {
    const { requestCopyRef, terminalRef, writeText, rerender, props, unmount } = setup();
    let reject!: (error: Error) => void;
    if (change === 'dismissed') {
      // A blocked copy is retried with a click; dismissing while that retry is pending must discard its result.
      writeText.mockRejectedValueOnce(new Error('activation required'));
      act(() => requestCopyRef.current?.('old'));
      writeText.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
      fireEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    } else {
      writeText.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
      act(() => requestCopyRef.current?.('old'));
    }
    if (change === 'unmounted') unmount();
    else if (change === 'replaced') terminalRef.current = null;
    else if (change === 'newer') await act(async () => requestCopyRef.current?.('new'));
    else if (change === 'dismissed') fireEvent.click(screen.getByRole('button', { name: 'Dismiss copy notification' }));
    else rerender(<TerminalClipboard {...props} active={change !== 'inactive'} enabled={change !== 'disconnected'}><div /></TerminalClipboard>);
    await act(async () => reject(new Error('late')));
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('terminal image gestures', () => {
  function imageData() {
    const file = new File(['image'], 'image.png', { type: 'image/png' });
    return { types: ['Files'], files: [file], items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }], getData: () => 'unwanted text' };
  }
  function normalize() {
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 2, height: 2, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(new Blob(['png'], { type: 'image/png' })));
  }
  it('prefers images to text and rejects images when the server capability is unavailable', async () => {
    const { target, terminal } = setup();
    fireEvent.paste(target, { clipboardData: imageData() });
    expect(await screen.findByText('Native image paste is not enabled for this terminal.')).toBeInTheDocument();
    expect(terminal.paste).not.toHaveBeenCalled();
  });
  it.each(['paste', 'drop', 'menu'])('sends a normalized image through %s', async gesture => {
    normalize();
    const { target, terminal, imagePasteRef, open } = setup();
    imagePasteRef.current = vi.fn().mockResolvedValue(undefined);
    if (gesture === 'paste') fireEvent.paste(target, { clipboardData: imageData() });
    if (gesture === 'drop') fireEvent.drop(target, { dataTransfer: imageData() });
    if (gesture === 'menu') {
      Object.assign(navigator.clipboard, { read: vi.fn().mockResolvedValue([{ types: ['image/png', 'text/plain'], getType: async () => imageData().files[0] }]) });
      open(); fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    }
    await waitFor(() => expect(imagePasteRef.current).toHaveBeenCalledOnce());
    expect(terminal.paste).not.toHaveBeenCalled();
    expect(await screen.findByText('Image sent to the clipboard. Check the CLI for its attachment.')).toBeInTheDocument();
  });
  it('rejects overlapping gestures and aborts a pending upload when inactive', async () => {
    normalize();
    const { target, imagePasteRef, rerender, props } = setup();
    let signal: AbortSignal;
    imagePasteRef.current = vi.fn((_png, value) => { signal = value; return new Promise<void>(() => {}); });
    fireEvent.paste(target, { clipboardData: imageData() });
    await waitFor(() => expect(imagePasteRef.current).toHaveBeenCalledOnce());
    fireEvent.drop(target, { dataTransfer: imageData() });
    expect(await screen.findByText('An image is already uploading. Wait before pasting another.')).toBeInTheDocument();
    rerender(<TerminalClipboard {...props} active={false}><div data-testid="terminal" /></TerminalClipboard>);
    expect(signal!.aborted).toBe(true);
  });
  it('rejects multiple dropped files', async () => {
    const { target } = setup(); const data = imageData(); data.files.push(data.files[0]);
    fireEvent.drop(target, { dataTransfer: data });
    expect(await screen.findByText('Drop one PNG, JPEG, WebP, or GIF image.')).toBeInTheDocument();
  });
});
