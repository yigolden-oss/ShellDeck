import type { Terminal } from '@xterm/xterm';

const maxCopyBytes = 100_000;
export function decodeClipboardRequest(data: string): string | null {
  const separator = data.indexOf(';');
  if (separator < 0 || !['', 'c'].includes(data.slice(0, separator))) return null;
  const encoded = data.slice(separator + 1);
  if (!encoded || encoded.length > Math.ceil(maxCopyBytes / 3) * 4
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return null;
  try {
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
    if (bytes.length > maxCopyBytes) return null;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { return null; }
}

export function terminalClipboard(terminal: Pick<Terminal, 'parser' | 'write'>, canCopy: () => boolean, copy: (text: string) => void) {
  let live = false, disposed = false;
  const decoder = new TextDecoder();
  let string: 'osc' | 'other' | null = null, escape = false, selector = '', payload = false;
  function trackReplay(bytes: Uint8Array) {
    for (const character of decoder.decode(bytes, { stream: true })) {
      if (character === '\x18' || character === '\x1a') { string = null; escape = false; continue; }
      if (escape) {
        escape = false;
        if (string) {
          if (character === '\\') { string = null; continue; }
          // ESC followed by anything except ST cancels an OSC in xterm.
          if (string === 'osc') string = null;
          else continue;
        }
        if (character === ']') { string = 'osc'; selector = ''; payload = false; continue; }
        if (['P', '_', '^', 'X'].includes(character)) { string = 'other'; continue; }
      }
      if (character === '\x1b') { escape = true; continue; }
      if (!string && character === '\x9d') { string = 'osc'; selector = ''; payload = false; continue; }
      if (!string && ['\x90', '\x98', '\x9e', '\x9f'].includes(character)) { string = 'other'; continue; }
      if (character === '\x9c' || string === 'osc' && character === '\x07') { string = null; continue; }
      if (string === 'osc' && !payload) {
        if (character === ';') payload = true;
        else if (character >= '0' && character <= '9') selector = String(Math.min(1000, Number(selector) * 10 + Number(character)));
        else if (character >= ' ') selector = 'invalid';
      }
    }
  }
  const handler = terminal.parser.registerOscHandler(52, data => {
    if (live && !disposed && canCopy()) {
      const text = decodeClipboardRequest(data);
      if (text !== null) copy(text);
    }
    return true;
  });
  return {
    trackReplay,
    finishReplay() {
      // Cancel only an unfinished clipboard OSC. Preserve other parser continuation
      // (colors, cursor sequences, etc.) supplied by the screen snapshot.
      const partialCopy = string === 'osc' && (payload ? Number(selector) === 52 : /^(?:0*|0*5|0*52)$/.test(selector));
      terminal.write(partialCopy ? '\x18' : '', () => { if (!disposed) live = true; });
    },
    dispose() { disposed = true; live = false; handler.dispose(); },
  };
}
