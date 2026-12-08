import { decodeEnvelope, shapedProtocol, ShapedWriter } from './lib/shapedTransport';
import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Minus, Plus, RotateCw, WifiOff } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { WebglAddon } from '@xterm/addon-webgl';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { UnicodeGraphemesAddon } from '@xterm/addon-unicode-graphemes';
import '@xterm/xterm/css/xterm.css';
import { uploadClipboardImage } from './lib/imageClipboard';
import type { ImagePaste } from './lib/imageClipboard';
import { session } from './lib/auth';
import { ApiError, listTerminals, retryDelay } from './lib/sessions';
import type { TerminalInfo, TerminalTitleInfo } from './lib/sessions';
import { binaryInput, inputChunks, inputLimit, outputLimit, validSize } from './lib/terminal';
import { fontSizes, terminalFontFamily, terminalTheme } from './lib/terminalTheme';
import { statusLabel } from './lib/status';
import { Button, IconButton, Spinner } from './components/Button';
import { terminalClipboard } from './lib/terminalClipboard';
import { linkActivation, linkHint, openLink } from './lib/links';
import { loadWebglAddon } from './lib/terminalRenderer';
import { defaultPrefs } from './lib/terminalSettings';
import type { TerminalPrefs } from './lib/terminalSettings';
import { TerminalClipboard } from './TerminalClipboard';
import type { CopyRequest } from './TerminalClipboard';
import { TerminalSearch } from './TerminalSearch';
import type { SearchBinding } from './TerminalSearch';
import { StatusDot } from './components/Primitives';
import { SettingsPopover } from './components/SettingsPopover';

export type ExitInfo = { exitCode: number | null; signal: number | null };
export type ActivityKind = 'output' | 'bell' | 'clear';
type Status = 'checking' | 'idle' | 'connecting' | 'replaying' | 'running' | 'disconnected' | 'ended';
const resumeAfter = 15000;
const attachmentGrace = 5000;
export default function TerminalView({ info, active, focusOnActivate, fontSize = fontSizes.default, onZoom, onFontSize, prefs = defaultPrefs, onPrefs, onResetPrefs,
  registerSearch, onSignedOut, onStatus, onEnded, onActivity, onDimensions, onTitle, onCommandActivity }: {
  info: TerminalInfo; active: boolean; focusOnActivate: boolean; onSignedOut?: () => void;
  registerSearch: (id: string, binding: React.RefObject<SearchBinding | null>) => () => void;
  fontSize?: number; onZoom?: (step: -1 | 0 | 1) => void; onFontSize?: (size: number) => void;
  prefs?: TerminalPrefs; onPrefs?: (patch: Partial<TerminalPrefs>) => void; onResetPrefs?: () => void;
  onDimensions: (id: string, rows: number, cols: number) => void;
  onStatus: (id: string, status: string) => void; onEnded: (id: string, exit?: ExitInfo) => void;
  onActivity?: (id: string, kind: ActivityKind) => void;
  onCommandActivity: (id: string, activity: string) => void;
  onTitle: (id: string, title: string, metadata?: TerminalTitleInfo) => void;
}) {
  const id = info.id;
  const dimensions = useRef({ rows: info.rows, cols: info.cols });
  const activeRef = useRef(active);
  const focusRef = useRef(focusOnActivate);
  const activateRef = useRef<() => void>(() => {});
  const fontSizeRef = useRef(fontSize);
  const applyFontSizeRef = useRef<(size: number) => void>(() => {});
  const prefsRef = useRef(prefs);
  const applyPrefsRef = useRef<(value: TerminalPrefs) => void>(() => {});
  const rendererRef = useRef<(accelerated: boolean) => void>(() => {});
  const activityRef = useRef(onActivity);
  const search = useRef<SearchBinding | null>(null);
  useEffect(() => registerSearch(id, search), [id, registerSearch]);
  const terminalRef = useRef<Terminal | null>(null);
  const requestCopyRef = useRef<CopyRequest | null>(null);
  const imagePasteRef = useRef<ImagePaste | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const retryCount = useRef(0);
  const hiddenAt = useRef<number | null>(null);
  const resumeRecovery = useRef<{ deadline: number; retries: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>('checking');
  const [message, setMessage] = useState('Checking for a running shell…');
  const [size, setSize] = useState({ cols: info.cols, rows: info.rows });
  const [scrolledUp, setScrolledUp] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const [bell, setBell] = useState(0);
  useEffect(() => { activityRef.current = onActivity; }, [onActivity]);
  useEffect(() => {
    activeRef.current = active;
    focusRef.current = focusOnActivate;
    // Only the visible terminal holds a WebGL context; browsers cap how many may exist at once.
    rendererRef.current(active);
    if (active) { activateRef.current(); activityRef.current?.(id, 'clear'); }
  }, [id, active, focusOnActivate]);
  useEffect(() => { onStatus(id, status); }, [id, status, onStatus]);
  useEffect(() => { fontSizeRef.current = fontSize; applyFontSizeRef.current(fontSize); }, [fontSize]);
  useEffect(() => { prefsRef.current = prefs; applyPrefsRef.current(prefs); }, [prefs]);
  useEffect(() => {
    if (!container.current) return;
    let disposed = false, stopped = false, ready = false, accepted = false, pending = 0, frame = 0;
    let initialized = false;
    let lastSize = '', replayRemaining = 0, replayFinished = false, truncated = false, degraded = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let recovering = false;
    let socket: WebSocket | null = null;
    let shapedWriter: ShapedWriter | null = null;
    let shaped = false;
    const imageCancellation = new AbortController();
    const element = container.current;
    // Links need a modifier so a plain click and drag still selects text.
    const linkHover = () => { element.title = linkHint(); };
    const linkLeave = () => { element.removeAttribute('title'); };
    const terminal = new Terminal({ rows: dimensions.current.rows, cols: dimensions.current.cols, scrollback: 1000, disableStdin: true, allowProposedApi: true,
      // A line height of 1 lets block and half-block characters meet, so pictures drawn with them have no gaps.
      fontFamily: terminalFontFamily, fontSize: fontSizeRef.current, fontWeight: 400, fontWeightBold: 600, lineHeight: prefsRef.current.lineHeight,
      cursorStyle: prefsRef.current.cursorStyle, cursorBlink: prefsRef.current.cursorBlink,
      cursorInactiveStyle: 'outline', theme: terminalTheme,
      linkHandler: { activate: (event, uri) => { if (linkActivation(event)) openLink(uri); }, hover: linkHover, leave: linkLeave, allowNonHttpProtocols: false } });
    terminalRef.current = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(new UnicodeGraphemesAddon());
    terminal.loadAddon(fit); terminal.open(element); if (activeRef.current) fit.fit();
    terminal.loadAddon(new WebLinksAddon((event, uri) => { if (linkActivation(event)) openLink(uri); }, { hover: linkHover, leave: linkLeave }));
    let webgl: WebglAddon | null = null, wantsWebgl = false;
    rendererRef.current = accelerated => {
      wantsWebgl = accelerated;
      if (!accelerated) { webgl?.dispose(); webgl = null; return; }
      if (webgl || disposed) return;
      void loadWebglAddon().then(Renderer => {
        if (!Renderer || !wantsWebgl || webgl || disposed) return;
        try {
          // The WebGL renderer draws block and box characters itself, edge to edge, so they join across rows.
          const addon = new Renderer();
          addon.onContextLoss(() => { addon.dispose(); if (webgl === addon) webgl = null; });
          terminal.loadAddon(addon); webgl = addon;
        } catch { webgl = null; /* The DOM renderer remains in use. */ }
      });
    };
    rendererRef.current(activeRef.current);
    const detachSearch = search.current?.attach(terminal);
    // Leave paste shortcuts to the browser so xterm receives the clipboard event.
    // In particular, xterm otherwise sends Ctrl+V to the shell as SYN (\x16).
    let selectionVersion = 0;
    const selectionChanged = terminal.onSelectionChange(() => { selectionVersion++; });
    let copyingWithControlC = false;
    terminal.attachCustomKeyEventHandler(event => {
      const keyC = event.code === 'KeyC' || event.key.toLowerCase() === 'c';
      // A fresh press also resets the latch if focus moved before keyup.
      if (keyC && event.type === 'keydown' && !event.repeat) copyingWithControlC = false;
      if (keyC && copyingWithControlC) {
        event.preventDefault();
        if (event.type === 'keyup') copyingWithControlC = false;
        return false;
      }
      if (keyC && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && terminal.hasSelection()) {
        event.preventDefault();
        if (event.type === 'keydown') {
          copyingWithControlC = true;
          const text = terminal.getSelection();
          const version = selectionVersion;
          requestCopyRef.current?.(text, { user: true, onCopied: () => {
            if (!disposed && selectionVersion === version) terminal.clearSelection();
          } });
        }
        return false;
      }
      const paste = !event.altKey && (event.key.toLowerCase() === 'v' && (event.ctrlKey || event.metaKey)
        || event.key === 'Insert' && event.shiftKey && !event.ctrlKey && !event.metaKey);
      const find = event.code === 'KeyF' && event.shiftKey && (event.ctrlKey || event.metaKey) && !event.altKey;
      if (event.code === 'KeyC' && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey) {
        if (event.type === 'keydown') {
          event.preventDefault();
          const text = terminal.getSelection();
          if (text) requestCopyRef.current?.(text, { user: true });
        }
        return false;
      }
      return !paste && !find;
    });
    let lastSelection = '';
    const copySelection = () => {
      if (disposed || !prefsRef.current.copyOnSelect) return;
      const text = terminal.hasSelection() ? terminal.getSelection() : '';
      if (text && text !== lastSelection) requestCopyRef.current?.(text, { quiet: true, user: true });
      lastSelection = text;
    };
    const pointerDown = (event: MouseEvent) => { if (event.button === 0) document.addEventListener('mouseup', copySelection, { once: true }); };
    element.addEventListener('mousedown', pointerDown);
    function syncScroll() {
      const buffer = terminal.buffer.active;
      const up = buffer.viewportY < buffer.baseY;
      setScrolledUp(up); if (!up) setUnseen(false);
    }
    const scrolled = terminal.onScroll(syncScroll);
    const belled = terminal.onBell(() => {
      if (disposed || stopped || !ready) return;
      if (activeRef.current) setBell(count => count + 1); else activityRef.current?.(id, 'bell');
    });
    applyPrefsRef.current = value => {
      if (disposed) return;
      const options = terminal.options;
      const layout = options.lineHeight !== value.lineHeight;
      if (layout) options.lineHeight = value.lineHeight;
      if (options.cursorStyle !== value.cursorStyle) options.cursorStyle = value.cursorStyle;
      if (options.cursorBlink !== value.cursorBlink) options.cursorBlink = value.cursorBlink;
      // Hidden terminals refit when activated.
      if (layout && ready && activeRef.current) fit.fit();
    };
    const clipboard = terminalClipboard(terminal,
      () => !disposed && !stopped && activeRef.current && document.hasFocus(),
      text => requestCopyRef.current?.(text));
    const titleChanged = terminal.onTitleChange(title => {
      if (!disposed && !stopped && ready) onTitle(id, title);
    });
    function disable() { imageCancellation.abort(); imagePasteRef.current = null; ready = false; terminal.options.disableStdin = true; }
    function stop() {
      if (stopped) return;
      shapedWriter?.stop(); stopped = true; clearTimeout(retryTimer); disable(); socket?.close(1000, 'detached');
    }
    activateRef.current = () => {
      if (ready && !disposed && !stopped) { fit.fit(); resize(); if (focusRef.current) terminal.focus(); }
    };
    applyFontSizeRef.current = value => {
      if (disposed || terminal.options.fontSize === value) return;
      // Hidden terminals refit when activated; the resulting resize reaches the PTY then.
      terminal.options.fontSize = value; if (ready && activeRef.current) fit.fit();
    };
    function fail(text: string) {
      stop();
      if (!disposed) { setStatus('disconnected'); setMessage(text); }
    }
    function signedOut() { stop(); if (!disposed) onSignedOut?.(); }
    function restart() {
      if (disposed || stopped) return;
      stop();
      setStatus('connecting'); setMessage('Reconnecting…');
      setAttempt(value => value + 1);
    }
    function resume() {
      if (document.visibilityState !== 'visible') return;
      const absentSince = hiddenAt.current;
      hiddenAt.current = null;
      if (disposed || stopped) return;
      if (absentSince !== null && Date.now() - absentSince >= resumeAfter) {
        resumeRecovery.current = { deadline: Date.now() + attachmentGrace, retries: 0 };
        retryCount.current = 0;
        restart();
      } else if (retryTimer || recovering || socket?.readyState === WebSocket.CLOSED) {
        retryCount.current = 0;
        restart();
      }
    }
    function visibilityChanged() {
      if (document.visibilityState === 'hidden') hiddenAt.current ??= Date.now();
      else resume();
    }
    function online() {
      if (document.visibilityState === 'visible' && (retryTimer || recovering || socket?.readyState === WebSocket.CLOSED)) resume();
    }
    function sendControl(control: object): boolean {
      if (stopped || socket?.readyState !== WebSocket.OPEN) return false;
      const text = JSON.stringify(control);
      if (socket.bufferedAmount + new TextEncoder().encode(text).length > inputLimit) {
        fail('Input connection is too slow. Reconnect when ready.'); return false;
      }
      if (shapedWriter) return shapedWriter.send(text);
      socket.send(text); return true;
    }
    function resize() {
      if (!ready || !activeRef.current) return;
      if (!validSize(terminal.cols, terminal.rows)) { fail('Resize the window to a supported size, then reconnect.'); return; }
      onDimensions(id, terminal.rows, terminal.cols);
      setSize(previous => previous.cols === terminal.cols && previous.rows === terminal.rows ? previous : { cols: terminal.cols, rows: terminal.rows });
      const size = `${terminal.cols}:${terminal.rows}`;
      if (size !== lastSize && sendControl({ type: 'resize', cols: terminal.cols, rows: terminal.rows })) lastSize = size;
    }
    function finishReplay() {
      if (stopped || disposed || !replayFinished || replayRemaining !== 0 || pending !== 0 || ready) return;
      ready = true; terminal.options.disableStdin = false;
      resumeRecovery.current = null;
      if (activeRef.current) { fit.fit(); resize(); } retryCount.current = 0; syncScroll();
      setStatus('running'); setMessage(degraded ? 'Connected · screen snapshot unavailable; recent output restored.' : truncated ? 'Connected · screen restored; older history was discarded.' : 'Connected · screen restored'); if (activeRef.current && focusRef.current) terminal.focus();
    }
    function sendInput(bytes: Uint8Array) {
      if (!activeRef.current || !ready || socket?.readyState !== WebSocket.OPEN) return;
      for (const chunk of inputChunks(bytes)) {
        if (socket.bufferedAmount + chunk.length > inputLimit) { fail('Input connection is too slow. Reconnect when ready.'); return; }
        if (shapedWriter) { if (!shapedWriter.send(chunk)) return; }
        else socket.send(chunk);
      }
    }
    async function recover() {
      if (stopped || disposed || retryTimer || recovering) return;
      disable(); recovering = true;
      let delay: number | undefined;
      try {
        const authenticated = await session();
        if (disposed || stopped) return;
        if (!authenticated) { signedOut(); return; }
        const sessions = await listTerminals();
        if (disposed || stopped) return;
        const existing = sessions.find(item => item.id === id);
        if (!existing) { stop(); setStatus('ended'); setMessage('The shell has ended.'); onEnded(id); return; }
        if (existing.attached && !accepted) {
          const grace = resumeRecovery.current;
          const remaining = grace ? grace.deadline - Date.now() : 0;
          if (!grace || remaining <= 0) { fail('Connected in another browser. Reconnect after it disconnects.'); return; }
          delay = Math.min(remaining, Math.min(1000, 250 * 2 ** Math.min(grace.retries++, 2)));
        }
        if (existing.state !== 'running') { fail(`Terminal is ${existing.state}. End it or restart the service if cleanup failed.`); return; }
      } catch (error) {
        if (disposed || stopped) return;
        if (error instanceof ApiError && error.status === 401) { signedOut(); return; }
        // A network failure is retried; no new shell is created.
      }
      if (disposed || stopped) return;
      setStatus('disconnected'); setMessage('Connection lost. Reconnecting…');
      retryTimer = setTimeout(restart, delay ?? retryDelay(retryCount.current++));
    }
    async function connect() {
      try {
        const sessions = await listTerminals();
        if (disposed || stopped) return;
        const existing = sessions.find(item => item.id === id);
        if (!existing) { stop(); setStatus('ended'); setMessage('The shell has ended.'); onEnded(id); return; }
        if (existing.state !== 'running') { fail(`Terminal is ${existing.state}. End it or restart the service if cleanup failed.`); return; }
        // Let the server arbitrate: a previous page may still be releasing its attachment.
        setStatus('connecting'); setMessage('Connecting…');
        const url = new URL(`/api/terminals/${existing.id}/stream`, window.location.href); url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        socket = new WebSocket(url, [shapedProtocol, 'shelldeck.terminal.v3']); socket.binaryType = 'arraybuffer';
        socket.onopen = () => { if (!disposed && !stopped && socket) {
          if (socket.protocol !== shapedProtocol && socket.protocol !== 'shelldeck.terminal.v3') { fail('The server selected an unsupported terminal protocol. Update the server and reload.'); return; }
          shaped = socket.protocol === shapedProtocol;
          if (shaped) shapedWriter = new ShapedWriter(socket, inputLimit, () => fail('Input connection is too slow. Reconnect when ready.'));
          accepted = true; sendControl({ type: 'attach', cols: terminal.cols, rows: terminal.rows }); } };
        socket.onmessage = event => {
          if (disposed || stopped) return;
          let message: unknown = event.data;
          if (shaped) {
            try {
              if (!(message instanceof ArrayBuffer)) throw new Error('Expected binary envelope');
              const decoded = decodeEnvelope(message);
              if (decoded === null) return;
              message = typeof decoded === 'string' ? decoded : decoded.buffer;
            } catch { fail('Invalid terminal response.'); return; }
          }
          if (message instanceof ArrayBuffer) {
            if (!initialized || !replayFinished && replayRemaining <= 0) { fail('Unexpected terminal output.'); return; }
            const bytes = new Uint8Array(message);
            if (bytes.length > 16384 || pending + bytes.length > outputLimit) { fail('Output is arriving faster than it can be displayed. Reconnect when ready.'); return; }
            // Output after the restored screen is new: it marks background tabs and the scrolled-up view.
            const live = replayFinished;
            if (!replayFinished) { replayRemaining -= bytes.length; clipboard.trackReplay(bytes); }
            else if (!activeRef.current) activityRef.current?.(id, 'output');
            if (replayRemaining < 0) { fail('Invalid terminal replay.'); return; }
            pending += bytes.length;
            terminal.write(bytes, () => {
              if (disposed || stopped) return;
              pending -= bytes.length; sendControl({ type: 'ack', bytes: bytes.length }); finishReplay();
              if (live) {
                const buffer = terminal.buffer.active;
                if (buffer.viewportY < buffer.baseY) { setScrolledUp(true); setUnseen(true); }
              }
            });
            return;
          }
          try {
            const control = JSON.parse(String(message)) as { type: string; activity?: string; rows?: number; cols?: number; restoreBytes?: number; historyTruncated?: boolean; restoreKind?: string; scrollbackLines?: number; exitCode?: number | null; signal?: number | null; code?: string; title?: string; defaultTitle?: string; isTitleCustom?: boolean; nativeImageClipboard?: boolean; attachmentId?: string };
            if (control.type === 'ready' || control.type === 'activity') onCommandActivity(id, control.activity ?? 'unknown');
            if (control.type === 'activity') return;
            if (control.type === 'ready' && !initialized && control.rows && control.cols && validSize(control.cols, control.rows)
                && (control.restoreKind === 'snapshot' || control.restoreKind === 'recent_output') && typeof control.historyTruncated === 'boolean'
                && Number.isInteger(control.scrollbackLines) && control.scrollbackLines! >= 0 && control.scrollbackLines! <= 10000
                && Number.isInteger(control.restoreBytes) && control.restoreBytes! >= 0 && control.restoreBytes! <= 33554432) {
              if (control.nativeImageClipboard === true && typeof control.attachmentId === 'string') {
                const attachmentId = control.attachmentId;
                const attachedSocket = socket;
                imagePasteRef.current = async (png, signal) => {
                  if (!activeRef.current || !ready || disposed || stopped || socket !== attachedSocket) throw new Error('Terminal is not ready for image paste.');
                  const uploadSignal = AbortSignal.any([signal, imageCancellation.signal]);
                  await uploadClipboardImage(id, attachmentId, png, uploadSignal);
                  uploadSignal.throwIfAborted();
                  if (!activeRef.current || !ready || disposed || stopped || socket !== attachedSocket || socket?.readyState !== WebSocket.OPEN)
                    throw new Error('Terminal connection changed. Paste the image again when connected.');
                  // Raw Ctrl+V asks the CLI to read the native clipboard. Bracketed paste is for text only.
                  sendInput(new Uint8Array([0x16]));
                };
              }
              initialized = true; terminal.options.scrollback = control.scrollbackLines!;
              if (typeof control.title === 'string' && typeof control.defaultTitle === 'string' && typeof control.isTitleCustom === 'boolean') {
                onTitle(id, control.title, { defaultTitle: control.defaultTitle, isTitleCustom: control.isTitleCustom });
              }
              terminal.resize(control.cols, control.rows); replayRemaining = control.restoreBytes!; truncated = control.historyTruncated === true; degraded = control.restoreKind === 'recent_output';
              setStatus('replaying'); setMessage('Restoring recent output…');
            } else if (control.type === 'restore_complete' && initialized && !replayFinished && replayRemaining === 0) {
              replayFinished = true; clipboard.finishReplay(); finishReplay();
            } else if (control.type === 'exit') {
              stop(); setStatus('ended'); onEnded(id, { exitCode: control.exitCode ?? null, signal: control.signal ?? null });
              setMessage(control.signal != null ? `Shell ended with signal ${control.signal}.` : `Shell exited${control.exitCode == null ? '' : ` with code ${control.exitCode}`}.`);
            } else if (control.type === 'error') {
              if (control.code === 'logged_out' || control.code === 'auth_expired') signedOut();
              else fail(control.code === 'slow_client' ? 'Connection is too slow. The shell is still running; reconnect when ready.' : 'Terminal connection failed. Reconnect to check the shell.');
            } else fail('Unexpected terminal response.');
          } catch { fail('Invalid terminal response.'); }
        };
        socket.onclose = () => {
          shapedWriter?.stop();
          if (!stopped) void recover();
        };
        socket.onerror = () => { /* onclose handles recovery, including failed upgrades. */ };
      } catch (error) {
        if (disposed || stopped) return;
        if (error instanceof ApiError && error.status === 401) signedOut();
        else if (error instanceof ApiError && error.status !== 409) fail(error.message);
        else void recover();
      }
    }
    if (document.visibilityState === 'hidden') hiddenAt.current ??= Date.now();
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('online', online);
    void connect();
    const data = terminal.onData(value => sendInput(new TextEncoder().encode(value)));
    const binary = terminal.onBinary(value => sendInput(binaryInput(value)));
    const resized = terminal.onResize(resize);
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (!disposed && ready && activeRef.current) fit.fit(); });
    });
    observer.observe(container.current);
    return () => {
      terminalRef.current = null;
      disposed = true; stop(); cancelAnimationFrame(frame); observer.disconnect();
      if (socket) socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('online', online);
      element.removeEventListener('mousedown', pointerDown); document.removeEventListener('mouseup', copySelection);
      rendererRef.current = () => {}; applyPrefsRef.current = () => {};
      detachSearch?.(); selectionChanged.dispose(); clipboard.dispose(); titleChanged.dispose(); data.dispose(); binary.dispose(); resized.dispose();
      scrolled.dispose(); belled.dispose(); terminal.dispose();
    };
  }, [attempt, id, onSignedOut, onEnded, onDimensions, onTitle, onCommandActivity, search]);
  function reconnect() { retryCount.current = 0; resumeRecovery.current = null; setStatus('connecting'); setAttempt(value => value + 1); }
  const retrying = status === 'disconnected' && message.endsWith('Reconnecting…');
  return <section className="relative flex h-full min-h-0 flex-col" aria-label={info.title}>
    <div className="relative min-h-0 flex-1 bg-canvas">
      <div className="absolute inset-0 py-2 pr-1 pl-3">
        <TerminalClipboard requestCopyRef={requestCopyRef} imagePasteRef={imagePasteRef} terminalRef={terminalRef} enabled={status === 'running'} active={active}
          confirmPaste={prefs.confirmMultilinePaste} onFind={status === 'running' || status === 'ended' ? () => search.current?.open() : undefined}>
          <div ref={container} className="h-full w-full overflow-hidden" aria-label="Shell output" />
        </TerminalClipboard>
      </div>
      {bell > 0 && <div key={bell} aria-hidden className="pointer-events-none absolute inset-0 z-10 opacity-0 ring-2 ring-accent/60 ring-inset
        motion-safe:animate-[bell-flash_450ms_ease-out_forwards]" />}
      {scrolledUp && status !== 'disconnected' && <button type="button" aria-label={unseen ? 'Scroll to new output' : 'Scroll to latest output'}
        onClick={() => { terminalRef.current?.scrollToBottom(); terminalRef.current?.focus(); }}
        className="absolute right-6 bottom-3 z-10 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-line-strong bg-raised/95 pr-3.5 pl-2.5
          text-xs font-medium text-fg shadow-lg shadow-black/40 backdrop-blur-md transition-colors hover:bg-overlay
          motion-safe:animate-[toast-in_160ms_ease-out]">
        <ArrowDownToLine aria-hidden className="size-3.5 text-accent-hover" />
        {unseen ? 'New output' : 'Jump to latest'}
        {unseen && <span aria-hidden className="size-1.5 rounded-full bg-accent motion-safe:animate-pulse" />}
      </button>}
      {status === 'disconnected' && <div className="absolute inset-0 z-10 flex items-center justify-center bg-canvas/75 p-6 backdrop-blur-[3px]
        motion-safe:animate-[fade-in_150ms_ease-out]">
        <div className="w-full max-w-sm rounded-xl border border-line bg-surface p-6 text-center shadow-2xl shadow-black/50">
          <span className="mx-auto grid size-11 place-items-center rounded-full bg-danger-soft text-danger-hover">
            {retrying ? <Spinner className="size-5" /> : <WifiOff aria-hidden className="size-5" />}
          </span>
          <h3 className="mt-4 text-base font-semibold">{retrying ? 'Reconnecting' : 'Disconnected'}</h3>
          <p aria-hidden className="mt-1.5 text-sm leading-6 text-muted">{message}</p>
          <Button variant="primary" className="mt-5" onClick={reconnect} icon={<RotateCw aria-hidden className="size-4" />}>Reconnect</Button>
        </div>
      </div>}
    </div>
    <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-line bg-surface pr-1 pl-3 font-mono text-[11px] text-muted">
      <StatusDot status={status} />
      <span className="sr-only">{statusLabel(status)}:</span>
      <span role="status" className="min-w-0 flex-1 truncate">{message}</span>
      <span className="hidden tabular-nums sm:inline" title="Terminal size (columns × rows)">{size.cols}×{size.rows}</span>
      <TerminalSearch bindingRef={search} terminalRef={terminalRef} active={active} enabled={status === 'running' || status === 'ended'} />
      {onZoom && <div className="flex items-center border-l border-line pl-1">
        <IconButton label="Decrease font size" shortcut="Ctrl+−" side="top" align="end" className="size-6!" disabled={fontSize <= fontSizes.min}
          onClick={() => onZoom(-1)} icon={<Minus aria-hidden className="size-3" />} />
        <button type="button" onClick={() => onZoom(0)} title="Reset font size (Ctrl+0)" aria-label={`Font size ${fontSize}px, reset`}
          className="h-6 cursor-pointer rounded px-1 tabular-nums transition-colors hover:bg-raised hover:text-fg">{fontSize}px</button>
        <IconButton label="Increase font size" shortcut="Ctrl++" side="top" align="end" className="size-6!" disabled={fontSize >= fontSizes.max}
          onClick={() => onZoom(1)} icon={<Plus aria-hidden className="size-3" />} />
      </div>}
      {onPrefs && onFontSize && <SettingsPopover fontSize={fontSize} prefs={prefs} onFontSize={onFontSize} onPrefs={onPrefs}
        onReset={() => onResetPrefs?.()} />}
    </footer>
  </section>;
}
