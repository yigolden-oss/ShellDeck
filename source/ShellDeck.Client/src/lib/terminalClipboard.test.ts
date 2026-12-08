import { describe, expect, it, vi } from 'vitest';
import headless from '@xterm/headless';
import type { Terminal } from '@xterm/xterm';
import { decodeClipboardRequest, terminalClipboard } from './terminalClipboard';
const encode = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const sequence = (text: string) => `\x1b]52;c;${encode(text)}\x07`;
describe('terminal application clipboard', () => {
  it('decodes default and clipboard targets as UTF-8', () => {
    for (const target of ['', 'c']) expect(decodeClipboardRequest(`${target};${encode('雪 Ω\nsecond')}`)).toBe('雪 Ω\nsecond');
  });
  it.each(['c;?', 'p;aGk=', 'c;!!!!', 'c;/w==', 'c;', 'missing', 'c;a==='])('ignores invalid or unsupported request %s', data => {
    expect(decodeClipboardRequest(data)).toBeNull();
  });
  it('bounds decoded payload size', () => {
    expect(decodeClipboardRequest(`c;${btoa('x'.repeat(100_000))}`)).toHaveLength(100_000);
    expect(decodeClipboardRequest(`c;${btoa('x'.repeat(100_001))}`)).toBeNull();
  });
  it.each(['\x1b]52;c;', '\x1b]5', '\x1b]', '\x9d52;c;', '\x1b]00052;c;'])('cancels partial replay clipboard prefix %j', async prefix => {
    const terminal = new headless.Terminal({ allowProposedApi: true });
    const copy = vi.fn();
    const bridge = terminalClipboard(terminal as unknown as Terminal, () => true, copy);
    const write = (text: string) => new Promise<void>(resolve => terminal.write(text, resolve));
    for (const byte of new TextEncoder().encode(prefix)) bridge.trackReplay(new Uint8Array([byte]));
    await write(prefix); bridge.finishReplay();
    await write(`${prefix.endsWith(']') ? '52;c;' : prefix.endsWith('5') ? '2;c;' : ''}${encode('old')}\x1b\\`);
    expect(copy).not.toHaveBeenCalled();
    await write(sequence('new').replace('\x07', '\x1b\\'));
    expect(copy).toHaveBeenCalledExactlyOnceWith('new');
    bridge.dispose(); terminal.dispose();
  });
  it('preserves non-clipboard parser continuation', async () => {
    const terminal = new headless.Terminal({ allowProposedApi: true });
    const bridge = terminalClipboard(terminal as unknown as Terminal, () => true, vi.fn());
    const write = (text: string) => new Promise<void>(resolve => terminal.write(text, resolve));
    bridge.trackReplay(new TextEncoder().encode('\x1b[31'));
    await write('\x1b[31'); bridge.finishReplay(); await write('mX');
    expect(terminal.buffer.active.getLine(0)?.getCell(0)?.getFgColor()).toBe(1);
    bridge.dispose(); terminal.dispose();
  });
  it('handles split sequences, suppresses replay and disposes the handler', async () => {
    const terminal = new headless.Terminal({ allowProposedApi: true });
    const copy = vi.fn(); let active = true;
    const bridge = terminalClipboard(terminal as unknown as Terminal, () => active, copy);
    const write = (text: string) => new Promise<void>(resolve => terminal.write(text, resolve));
    bridge.trackReplay(new TextEncoder().encode(sequence('old')));
    await write(sequence('old'));
    const partial = sequence('partial');
    bridge.trackReplay(new TextEncoder().encode(partial.slice(0, -1)));
    await write(partial.slice(0, -1));
    bridge.finishReplay();
    await write(partial.slice(-1));
    expect(copy).not.toHaveBeenCalled();
    const live = sequence('雪\nhello');
    for (const character of live) await write(character);
    expect(copy).toHaveBeenCalledExactlyOnceWith('雪\nhello');
    active = false; await write(sequence('hidden'));
    active = true; bridge.dispose(); await write(sequence('disposed'));
    expect(copy).toHaveBeenCalledOnce();
    terminal.dispose();
  });
});
