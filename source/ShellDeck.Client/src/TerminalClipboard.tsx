import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode, RefObject } from 'react';
import type { Terminal } from '@xterm/xterm';
import { ClipboardPaste, Copy, Search, TextSelect } from 'lucide-react';
import { Button } from './components/Button';
import { Dialog } from './components/Dialog';
import { Toast } from './components/Toast';
import { clipboardImages, normalizeClipboardImage } from './lib/imageClipboard';
import type { ImagePaste } from './lib/imageClipboard';
import { isApplePlatform } from './lib/platform';

export type CopyOptions = {
  /** Shorter confirmation, for copies the user did not explicitly ask for (copy on select). */
  quiet?: boolean;
  /** Runs after a successful, still-current copy. */
  onCopied?: () => void;
  /** Initiated by a user gesture in this terminal, so it is allowed while the shell is not running. */
  user?: boolean;
};
export type CopyRequest = (text: string, options?: CopyOptions) => void;

type ToastState = {
  id: number; kind: 'copied' | 'blocked' | 'manual' | 'notice'; text: string; message?: string; quiet?: boolean; user?: boolean; onCopied?: () => void;
};
type PendingPaste = { text: string; terminal: Terminal; epoch: number };

const lineBreak = /\r\n|\r|\n/;
function summarize(text: string): string {
  const lines = text.replace(/(?:\r\n|\r|\n)$/, '').split(lineBreak).length;
  const characters = `${text.length.toLocaleString()} ${text.length === 1 ? 'character' : 'characters'}`;
  return lines > 1 ? `${characters} · ${lines} lines` : characters;
}

function MenuItem({ icon, label, hint, disabled, onClick }: {
  icon: ReactNode; label: string; hint?: string; disabled?: boolean; onClick: () => void;
}) {
  return <button type="button" role="menuitem" disabled={disabled} onClick={onClick}
    className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm text-fg transition-colors
      hover:bg-raised focus:bg-raised focus-visible:-outline-offset-2 disabled:pointer-events-none disabled:opacity-40">
    <span aria-hidden className="grid size-4 place-items-center text-muted">{icon}</span>
    <span className="flex-1">{label}</span>
    {hint && <span aria-hidden className="font-mono text-[10px] text-subtle">{hint}</span>}
  </button>;
}

export function TerminalClipboard({ terminalRef, requestCopyRef, imagePasteRef, enabled, active, confirmPaste = true, onFind, children }: {
  requestCopyRef?: RefObject<CopyRequest | null>;
  imagePasteRef?: RefObject<ImagePaste | null>;
  terminalRef: RefObject<Terminal | null>; enabled: boolean; active: boolean;
  /** Ask before pasting line breaks into programs that did not enable bracketed paste. */
  confirmPaste?: boolean; onFind?: () => void; children: ReactNode;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; selection: string } | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [pending, setPending] = useState<PendingPaste | null>(null);
  const copyVersion = useRef(0);
  const toastId = useRef(0);
  const copyNow = useRef<((text: string) => void) | null>(null);
  const retryCopy = useRef<((text: string, user?: boolean, onCopied?: () => void) => void) | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const toastRef = useRef<HTMLDivElement>(null);
  const available = useRef(false);
  const clipboardEpoch = useRef(0);
  const imageUpload = useRef<AbortController | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const apple = isApplePlatform();
  useEffect(() => {
    clipboardEpoch.current++;
    available.current = enabled && active;
    return () => { available.current = false; setPending(null); imageUpload.current?.abort(); imageUpload.current = null; setUploadingImage(false); };
  }, [enabled, active]);
  useEffect(() => {
    let current = true;
    async function copy(text: string, { retry = false, quiet = false, user = false, onCopied }: CopyOptions & { retry?: boolean } = {}) {
      if (!current || !active || !enabled && !user) return;
      const terminal = terminalRef.current;
      const version = ++copyVersion.current;
      const valid = () => current && terminalRef.current === terminal && version === copyVersion.current;
      const show = (kind: ToastState['kind']) => setToast({ id: ++toastId.current, kind, text, quiet, user, onCopied });
      try {
        await navigator.clipboard.writeText(text);
        if (valid()) { show('copied'); onCopied?.(); }
      } catch {
        if (valid()) show(retry || !navigator.clipboard?.writeText ? 'manual' : 'blocked');
      }
    }
    if (requestCopyRef) requestCopyRef.current = (text, options) => { void copy(text, options); };
    copyNow.current = text => { void copy(text, { retry: true, user: true }); };
    retryCopy.current = (text, user, onCopied) => { void copy(text, { retry: true, user, onCopied }); };
    return () => {
      current = false;
      if (requestCopyRef) requestCopyRef.current = null;
      copyNow.current = null; retryCopy.current = null;
      setToast(null);
    };
  }, [active, enabled, terminalRef, requestCopyRef]);
  useLayoutEffect(() => {
    // Keep the menu on screen using its real size.
    const element = menuRef.current;
    if (!menu || !element) return;
    const { width, height } = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - height - 8))}px`;
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const element = menuRef.current;
    element?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const dismiss = (event: Event) => {
      if (!element?.contains(event.target as Node)) setMenu(null);
    };
    const close = () => setMenu(null);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);
  function blockRightButton(event: MouseEvent) {
    // Capture before xterm reports mouse-down/up or a right-button drag to the PTY.
    if (event.button === 2 || (event.buttons & 2) !== 0) event.stopPropagation();
  }
  function notify(message: string) {
    setToast({ id: ++toastId.current, kind: 'notice', text: '', message });
  }
  function dismissToast() {
    copyVersion.current++;
    // Hand focus back to the shell only if the toast itself held it (for example its text box).
    if (toastRef.current?.contains(document.activeElement)) terminalRef.current?.focus();
    setToast(null);
  }
  function needsConfirmation(terminal: Terminal, text: string) {
    return confirmPaste && lineBreak.test(text) && !terminal.modes.bracketedPasteMode;
  }
  function paste(terminal: Terminal, text: string, epoch: number) {
    if (needsConfirmation(terminal, text)) setPending({ text, terminal, epoch });
    else terminal.paste(text);
  }
  function confirmPending() {
    const item = pending;
    setPending(null);
    if (!item) return;
    const { terminal, text, epoch } = item;
    if (epoch === clipboardEpoch.current && available.current && terminalRef.current === terminal && !terminal.options.disableStdin) terminal.paste(text);
    terminal.focus();
  }
  function cancelPending() {
    setPending(null);
    terminalRef.current?.focus();
  }
  async function pasteImage(images: Blob[]) {
    if (!available.current) return;
    if (images.length !== 1) { notify('Paste or drop one image at a time.'); return; }
    const send = imagePasteRef?.current;
    if (!send) { notify('Native image paste is not enabled for this terminal.'); return; }
    if (imageUpload.current) { notify('An image is already uploading. Wait before pasting another.'); return; }
    const controller = new AbortController();
    imageUpload.current = controller; setUploadingImage(true);
    const epoch = clipboardEpoch.current;
    const terminal = terminalRef.current;
    try {
      const png = await normalizeClipboardImage(images[0], controller.signal);
      if (epoch !== clipboardEpoch.current || !available.current || terminalRef.current !== terminal) return;
      await send(png, controller.signal);
      if (!controller.signal.aborted && epoch === clipboardEpoch.current) {
        terminal?.focus(); notify('Image sent to the clipboard. Check the CLI for its attachment.');
      }
    } catch (error) {
      if (!controller.signal.aborted && epoch === clipboardEpoch.current && !(error instanceof Error && error.name === 'AbortError'))
        notify(error instanceof Error ? error.message : 'Image paste failed.');
    } finally {
      if (imageUpload.current === controller) { imageUpload.current = null; setUploadingImage(false); }
    }
  }
  async function clipboard(action: 'copy' | 'paste') {
    const terminal = terminalRef.current;
    const epoch = clipboardEpoch.current;
    const selection = menu?.selection ?? '';
    setMenu(null);
    if (!terminal) return;
    terminal.focus();
    if (action === 'copy') { copyNow.current?.(selection); return; }
    try {
      let text: string;
      if (navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        if (epoch !== clipboardEpoch.current || !available.current || terminalRef.current !== terminal || terminal.options.disableStdin) return;
        const images: Blob[] = [];
        for (const item of items) {
          const type = item.types.find(type => type.startsWith('image/'));
          if (type) images.push(await item.getType(type));
        }
        if (images.length) {
          if (epoch === clipboardEpoch.current && available.current && terminalRef.current === terminal) await pasteImage(images);
          return;
        }
        const item = items.find(item => item.types.includes('text/plain'));
        text = item ? await (await item.getType('text/plain')).text() : '';
      } else text = await navigator.clipboard.readText();
      // Permission prompts can outlive the connection, tab, or component.
      if (epoch === clipboardEpoch.current && available.current && terminalRef.current === terminal && !terminal.options.disableStdin) paste(terminal, text, epoch);
    } catch {
      if (terminalRef.current === terminal && available.current) notify('Use Ctrl+V / ⌘V to paste.');
    }
  }
  function selectAll() {
    const terminal = terminalRef.current;
    setMenu(null);
    terminal?.selectAll(); terminal?.focus();
  }
  function find() {
    setMenu(null);
    onFind?.();
  }
  const lines = pending ? pending.text.replace(/(?:\r\n|\r|\n)+$/, '').split(lineBreak).length : 0;
  const preview = pending ? pending.text.length > 3000 ? `${pending.text.slice(0, 3000)}…` : pending.text : '';
  return <>
    <div className="relative h-full w-full" onMouseDownCapture={blockRightButton} onMouseUpCapture={blockRightButton}
      onMouseMoveCapture={blockRightButton} onPointerDownCapture={blockRightButton} onPointerUpCapture={blockRightButton}
      onPointerMoveCapture={blockRightButton} onAuxClickCapture={blockRightButton}
      onPasteCapture={event => {
        // Browser paste shortcuts reach xterm as a paste event; intercept it before xterm turns it into input.
        const terminal = terminalRef.current;
        if (!terminal || !available.current || terminal.options.disableStdin || toastRef.current?.contains(event.target as Node)) return;
        const images = clipboardImages(event.clipboardData);
        if (images.length) {
          event.preventDefault(); event.stopPropagation(); void pasteImage(images); return;
        }
        const text = event.clipboardData?.getData('text/plain') ?? '';
        if (!needsConfirmation(terminal, text)) return;
        event.preventDefault(); event.stopPropagation();
        setPending({ text, terminal, epoch: clipboardEpoch.current });
      }}
      onDragOverCapture={event => {
        if (Array.from(event.dataTransfer.types).includes('Files')) {
          event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = available.current ? 'copy' : 'none';
        }
      }}
      onDropCapture={event => {
        if (!Array.from(event.dataTransfer.types).includes('Files')) return;
        event.preventDefault(); event.stopPropagation();
        if (!available.current || terminalRef.current?.options.disableStdin) return;
        const files = Array.from(event.dataTransfer.files);
        if (files.length !== 1 || !files[0].type.startsWith('image/')) { notify('Drop one PNG, JPEG, WebP, or GIF image.'); return; }
        void pasteImage(files);
      }}
      onContextMenuCapture={event => {
        event.preventDefault(); event.stopPropagation();
        if (!active) return;
        setToast(previous => previous?.kind === 'notice' ? null : previous);
        setMenu({ x: event.clientX, y: event.clientY, selection: terminalRef.current?.getSelection() ?? '' });
      }}>
      {children}
      {uploadingImage && active && <div role="status" className="pointer-events-none absolute inset-x-3 bottom-16 z-20 flex justify-center text-sm text-fg">
        <span className="rounded-lg border border-line bg-surface px-3 py-2 shadow-lg">Uploading image…</span>
      </div>}
      {menu && active && <div ref={menuRef} role="menu" aria-label="Terminal clipboard"
        className="fixed z-50 w-60 rounded-lg border border-line-strong bg-surface p-1 shadow-xl shadow-black/40
          motion-safe:animate-[fade-in_100ms_ease-out]"
        style={{ left: menu.x, top: menu.y }} onKeyDown={event => {
          if (event.key === 'Escape' || event.key === 'Tab') {
            event.preventDefault(); event.stopPropagation(); setMenu(null); terminalRef.current?.focus();
          } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault(); event.stopPropagation();
            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
            const current = items.indexOf(document.activeElement as HTMLButtonElement);
            const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
              : (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
            items[index]?.focus();
          }
        }}>
        <MenuItem icon={<Copy className="size-3.5" />} label="Copy" hint={apple ? '⌘C' : 'Ctrl+Shift+C'}
          disabled={!menu.selection} onClick={() => void clipboard('copy')} />
        <MenuItem icon={<ClipboardPaste className="size-3.5" />} label="Paste" hint={apple ? '⌘V' : 'Ctrl+V'}
          disabled={!enabled} onClick={() => void clipboard('paste')} />
        <div role="separator" className="my-1 h-px bg-line" />
        <MenuItem icon={<TextSelect className="size-3.5" />} label="Select all" onClick={selectAll} />
        <MenuItem icon={<Search className="size-3.5" />} label="Find…" hint={apple ? '⌘⇧F' : 'Ctrl+Shift+F'}
          disabled={!onFind} onClick={find} />
      </div>}
      {toast && active && <div ref={toastRef} className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center">
        {toast.kind === 'copied'
          ? <Toast key={toast.id} tone="success" message="Copied to clipboard" meta={toast.text ? summarize(toast.text) : undefined}
            autoDismissMs={toast.quiet ? 1400 : 2200} dismissLabel="Dismiss copy notification" onDismiss={dismissToast} />
          : toast.kind === 'blocked'
            ? <Toast key={toast.id} tone="warning" message="Your browser requires a click to copy." dismissLabel="Dismiss copy notification"
              onDismiss={dismissToast} actions={<Button size="sm" variant="primary" icon={<Copy aria-hidden className="size-3.5" />}
                onClick={() => retryCopy.current?.(toast.text, toast.user, toast.onCopied)}>Copy</Button>} />
            : toast.kind === 'manual'
              ? <Toast key={toast.id} tone="warning" className="w-full max-w-lg" message="Select the text and use Ctrl+C / ⌘C to copy."
                dismissLabel="Dismiss copy notification" onDismiss={dismissToast}>
                <textarea aria-label="Text to copy" readOnly value={toast.text} rows={Math.min(6, Math.max(2, toast.text.split(lineBreak).length))}
                  className="mt-1.5 mb-0.5 block max-h-40 w-full resize-none rounded-lg border border-line bg-canvas p-2 font-mono text-xs leading-5 text-fg
                    focus-visible:border-accent focus-visible:outline-none"
                  onFocus={event => event.currentTarget.select()} />
              </Toast>
              : <Toast key={toast.id} tone="info" message={toast.message} autoDismissMs={4000}
                dismissLabel="Dismiss notification" onDismiss={dismissToast} />}
      </div>}
    </div>
    <Dialog open={!!pending && active && enabled} onClose={cancelPending}
      title={`Paste ${lines} ${lines === 1 ? 'line' : 'lines'}?`}
      description="This text contains line breaks and the running program has not asked for bracketed paste, so each line may run as soon as it is pasted."
      footer={<>
        <Button size="sm" onClick={cancelPending} data-autofocus>Cancel</Button>
        <Button size="sm" variant="primary" onClick={confirmPending}>Paste</Button>
      </>}>
      <pre aria-label="Text to paste" className="max-h-48 overflow-auto rounded-lg border border-line bg-canvas p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-muted">{preview}</pre>
    </Dialog>
  </>;
}
