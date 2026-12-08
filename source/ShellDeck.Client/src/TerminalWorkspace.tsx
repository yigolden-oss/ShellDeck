import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent as ReactKeyboardEvent, WheelEvent } from 'react';
import { Bell, Check, Pencil, Plus, Power, RefreshCw, SquareTerminal, X } from 'lucide-react';
import TerminalView from './TerminalView';
import type { ActivityKind, ExitInfo } from './TerminalView';
import type { SearchBinding } from './TerminalSearch';
import { ApiError, createTerminal, endTerminal, listTerminals, renameTerminal } from './lib/sessions';
import type { TerminalInfo, TerminalTitleInfo } from './lib/sessions';
import { normalizeTerminalTitle } from './lib/terminalTitle';
import { clampFontSize, fontSizes, loadFontSize, saveFontSize } from './lib/terminalTheme';
import { clampLineHeight, defaultPrefs, loadPrefs, savePrefs } from './lib/terminalSettings';
import type { TerminalPrefs } from './lib/terminalSettings';
import { matchShortcut } from './lib/shortcuts';
import { statusLabel } from './lib/status';
import { Button, IconButton, Spinner } from './components/Button';
import { Dialog } from './components/Dialog';
import { Kbd, Notice, StatusDot } from './components/Primitives';

type Tab = { info: TerminalInfo; ended: boolean; exit?: ExitInfo };
const selectionKey = 'shelldeck.selectedTerminal';
const orderKey = 'shelldeck.tabOrder';
function savedSelection(): string {
  try { return sessionStorage.getItem(selectionKey) ?? ''; } catch { return ''; }
}
function savedOrder(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(orderKey) ?? '[]') as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}
/** Applies the order the user arranged in this browser; terminals it has not seen keep their server order at the end. */
function inSavedOrder(tabs: Tab[]): Tab[] {
  const order = savedOrder();
  const rank = (tab: Tab) => { const index = order.indexOf(tab.info.id); return index < 0 ? order.length : index; };
  return [...tabs].sort((a, b) => rank(a) - rank(b));
}
function exitLabel(exit?: ExitInfo): string {
  if (!exit) return '';
  if (exit.signal != null) return `signal ${exit.signal}`;
  return exit.exitCode != null ? `exit ${exit.exitCode}` : '';
}

export default function TerminalWorkspace({ onSignedOut, onShowHelp, onToggleFocus, focusMode = false, suspended = false }: {
  onSignedOut?: () => void; onShowHelp?: () => void; onToggleFocus?: () => void; focusMode?: boolean; suspended?: boolean;
}) {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [selected, setSelected] = useState(savedSelection);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [discovered, setDiscovered] = useState(false);
  const [message, setMessage] = useState('');
  const [focusTerminal, setFocusTerminal] = useState(true);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState('');
  const [confirmEnd, setConfirmEnd] = useState('');
  const [fontSize, setFontSize] = useState(loadFontSize);
  const [prefs, setPrefs] = useState(loadPrefs);
  const [activity, setActivity] = useState<Record<string, 'output' | 'bell'>>({});
  const [dragId, setDragId] = useState('');
  const [drop, setDrop] = useState<{ id: string; side: 'before' | 'after' } | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const strip = useRef<HTMLDivElement>(null);
  const searches = useRef(new Map<string, { current: SearchBinding | null }>());
  const registerSearch = useCallback((id: string, binding: { current: SearchBinding | null }) => {
    searches.current.set(id, binding);
    return () => { searches.current.delete(id); };
  }, []);
  const shortcut = useRef<(event: KeyboardEvent) => void>(() => {});
  const mounted = useRef(false);
  const mutation = useRef(false);
  const revision = useRef(0);
  const dismissed = useRef(new Set<string>());
  const sizes = useRef(new Map<string, { rows: number; cols: number }>());
  const savedIds = useRef('');
  const current = tabs.find(tab => tab.info.id === selected) ?? tabs[0];
  const activeId = current?.info.id ?? tabs[0]?.info.id ?? '';

  const reconcile = useCallback((list: TerminalInfo[]) => {
    setTabs(previous => {
      const byId = new Map(list.filter(info => !dismissed.current.has(info.id)).map(info => [info.id, info]));
      const result = previous.map(tab => {
        const info = byId.get(tab.info.id);
        byId.delete(tab.info.id);
        // Leave final output mounted when a shell disappears from the registry.
        return info ? { ...tab, info } : { ...tab, ended: true };
      });
      const added = [...byId.values()].map(info => ({ info, ended: false }));
      return [...result, ...(previous.length ? added : inSavedOrder(added))];
    });
    setDiscovered(true);
  }, []);

  const refresh = useCallback(async () => {
    if (!mounted.current || mutation.current) return;
    const request = ++revision.current;
    try {
      const list = await listTerminals();
      if (!mounted.current || request !== revision.current) return;
      reconcile(list); setMessage('');
    } catch (error) {
      if (!mounted.current || request !== revision.current) return;
      if (error instanceof ApiError && error.status === 401) onSignedOut?.();
      else setMessage('Unable to refresh terminals. Try again when connected.');
    }
  }, [onSignedOut, reconcile]);

  useEffect(() => {
    mounted.current = true;
    void Promise.resolve().then(refresh);
    const focus = () => { void refresh(); };
    window.addEventListener('focus', focus);
    return () => { mounted.current = false; window.removeEventListener('focus', focus); };
  }, [refresh]);

  useEffect(() => {
    try {
      if (activeId) sessionStorage.setItem(selectionKey, activeId);
      else sessionStorage.removeItem(selectionKey);
    } catch { /* Selection persistence is optional. */ }
  }, [activeId]);

  const status = useCallback((id: string, value: string) => {
    setStatuses(previous => previous[id] === value ? previous : { ...previous, [id]: value });
  }, []);
  const ended = useCallback((id: string, exit?: ExitInfo) => {
    setTabs(previous => previous.map(tab => tab.info.id === id ? { ...tab, ended: true, exit: exit ?? tab.exit } : tab));
  }, []);
  const noteActivity = useCallback((id: string, kind: ActivityKind) => {
    setActivity(previous => {
      if (kind === 'clear') {
        if (!(id in previous)) return previous;
        const rest = { ...previous };
        delete rest[id];
        return rest;
      }
      // A bell is more urgent than output and stays until the tab is opened.
      return previous[id] === kind || previous[id] === 'bell' ? previous : { ...previous, [id]: kind };
    });
  }, []);
  const dimensions = useCallback((id: string, rows: number, cols: number) => {
    sizes.current.set(id, { rows, cols });
  }, []);
  const commandActivity = useCallback((id: string, value: string) => {
    revision.current++;
    const activity = value === "busy" || value === "idle" ? value : "unknown";
    setTabs(previous => previous.map(tab => tab.info.id === id ? { ...tab, info: { ...tab.info, activity } } : tab));
  }, []);
  const terminalTitle = useCallback((id: string, value: string, metadata?: TerminalTitleInfo) => {
    // An older in-flight list response must not undo newer output.
    revision.current++;
    setTabs(previous => previous.map(tab => {
      if (tab.info.id !== id || tab.info.isTitleCustom) return tab;
      const info = { ...tab.info, ...metadata };
      const title = normalizeTerminalTitle(value) || info.defaultTitle || info.title;
      return { ...tab, info: { ...info, title } };
    }));
  }, []);
  const zoom = useCallback((step: -1 | 0 | 1) => {
    setFontSize(size => step === 0 ? fontSizes.default : clampFontSize(size + step));
  }, []);
  useEffect(() => { saveFontSize(fontSize); }, [fontSize]);
  const changeFontSize = useCallback((size: number) => setFontSize(clampFontSize(size)), []);
  const updatePrefs = useCallback((patch: Partial<TerminalPrefs>) => {
    setPrefs(previous => ({ ...previous, ...patch, lineHeight: clampLineHeight(patch.lineHeight ?? previous.lineHeight) }));
  }, []);
  const resetPrefs = useCallback(() => { setPrefs(defaultPrefs); setFontSize(fontSizes.default); }, []);
  useEffect(() => { savePrefs(prefs); }, [prefs]);
  useEffect(() => {
    if (!discovered || !tabs.length) return;
    const ids = JSON.stringify(tabs.map(tab => tab.info.id));
    if (ids === savedIds.current) return;
    savedIds.current = ids;
    try { localStorage.setItem(orderKey, ids); } catch { /* Tab order persistence is optional. */ }
  }, [discovered, tabs]);

  useEffect(() => {
    document.title = current ? `${current.info.title} · ShellDeck` : 'ShellDeck';
  }, [current]);
  useEffect(() => () => { document.title = 'ShellDeck'; }, []);

  const measure = useCallback(() => {
    const node = strip.current;
    if (!node) return;
    const left = node.scrollLeft > 1, right = node.scrollLeft + node.clientWidth < node.scrollWidth - 1;
    setOverflow(previous => previous.left === left && previous.right === right ? previous : { left, right });
  }, []);
  useEffect(() => {
    const node = strip.current;
    if (!node) return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [measure]);
  useEffect(() => {
    document.getElementById(`tab-${activeId}`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    const frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
  }, [activeId, tabs, renaming, measure]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcut.current(event);
    // Capture phase: handle shortcuts before xterm consumes the key.
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);

  function select(id: string, focus = true) { setSelected(id); setFocusTerminal(focus); setRenaming(false); }
  function begin(): boolean {
    if (mutation.current) return false;
    mutation.current = true; revision.current++; setBusy(true); setMessage('');
    return true;
  }
  function finish() { mutation.current = false; if (mounted.current) setBusy(false); }
  function failure(error: unknown, text: string) {
    if (!mounted.current) return;
    if (error instanceof ApiError && error.status === 401) onSignedOut?.();
    else setMessage(text);
  }
  async function create() {
    if (!discovered || !begin()) return;
    try {
      const size = sizes.current.get(activeId) ?? { rows: 24, cols: 80 };
      const info = await createTerminal(size.rows, size.cols);
      if (!mounted.current) return;
      setTabs(previous => [...previous, { info, ended: false }]); select(info.id);
      try { const list = await listTerminals(); if (mounted.current) reconcile(list); }
      catch (error) { failure(error, 'Terminal created, but the list could not be refreshed.'); }
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiError && error.status === 401) { onSignedOut?.(); return; }
      setDiscovered(false);
      try { const list = await listTerminals(); if (mounted.current) reconcile(list); }
      catch (discoveryError) { failure(discoveryError, 'Unable to discover terminals.'); }
      failure(error, error instanceof ApiError && error.status === 409
        ? 'Terminal capacity is occupied or the service is stopping. End a terminal before trying again.'
        : 'Creation could not be confirmed. Review the terminal list before starting another shell. No creation was retried.');
    } finally { finish(); }
  }
  function remove(id: string) {
    dismissed.current.add(id);
    const index = tabs.findIndex(tab => tab.info.id === id);
    const next = tabs[index + 1] ?? tabs[index - 1];
    setTabs(previous => previous.filter(tab => tab.info.id !== id));
    sizes.current.delete(id);
    noteActivity(id, 'clear');
    setStatuses(previous => { const copy = { ...previous }; delete copy[id]; return copy; });
    select(next?.info.id ?? '');
  }
  async function end(id: string) {
    if (!tabs.some(tab => tab.info.id === id) || !begin()) return;
    try {
      await endTerminal(id);
      if (!mounted.current) return;
      remove(id);
      try { const list = await listTerminals(); if (mounted.current) reconcile(list); }
      catch (error) { failure(error, 'Terminal ended, but the list could not be refreshed.'); }
    } catch (error) {
      failure(error, 'Unable to confirm termination. Retry End terminal or refresh the list.');
    } finally { finish(); }
  }
  async function rename() {
    if (!current || !begin()) return;
    try {
      const info = await renameTerminal(current.info.id, title);
      if (!mounted.current) return;
      setTabs(previous => previous.map(tab => tab.info.id === info.id ? { ...tab, info } : tab));
      setRenaming(false);
      try { const list = await listTerminals(); if (mounted.current) reconcile(list); }
      catch (error) { failure(error, 'Terminal renamed, but the list could not be refreshed.'); }
    } catch (error) { failure(error, 'Unable to rename terminal. Use 1–80 characters without control characters.'); }
    finally { finish(); }
  }

  const statusOf = (tab: Tab) => tab.ended ? 'ended' : statuses[tab.info.id] ?? tab.info.state;
  const renamable = (tab?: Tab): tab is Tab => !busy && !!tab && !tab.ended && tab.info.state === 'running';
  const confirmTab = tabs.find(tab => tab.info.id === confirmEnd);
  function startRename(tab = current) {
    if (!renamable(tab)) return;
    if (tab.info.id !== activeId) select(tab.info.id, false);
    setTitle(tab.info.title); setRenaming(true);
  }
  function stopRename() {
    setRenaming(false);
    requestAnimationFrame(() => document.getElementById(`tab-${activeId}`)?.focus());
  }
  function requestClose(id: string) {
    const tab = tabs.find(item => item.info.id === id);
    if (!tab) return;
    if (tab.ended) { remove(id); return; }
    if (!busy) { setRenaming(false); setConfirmEnd(id); }
  }
  function confirmClose() {
    const id = confirmEnd;
    setConfirmEnd('');
    if (id) void end(id);
  }
  function shiftTab(id: string, step: -1 | 1) {
    setTabs(previous => {
      const from = previous.findIndex(tab => tab.info.id === id), to = from + step;
      if (from < 0 || to < 0 || to >= previous.length) return previous;
      const copy = [...previous];
      [copy[from], copy[to]] = [copy[to], copy[from]];
      return copy;
    });
  }
  function dropTab(id: string, target: string, side: 'before' | 'after') {
    setTabs(previous => {
      const from = previous.findIndex(tab => tab.info.id === id);
      if (from < 0 || id === target) return previous;
      const copy = [...previous];
      const [item] = copy.splice(from, 1);
      const at = copy.findIndex(tab => tab.info.id === target);
      if (at < 0) return previous;
      copy.splice(side === 'after' ? at + 1 : at, 0, item);
      return copy.every((tab, index) => tab === previous[index]) ? previous : copy;
    });
  }
  function dropSide(event: DragEvent<HTMLElement>): 'before' | 'after' {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientX < box.left + box.width / 2 ? 'before' : 'after';
  }
  function endDrag() { setDragId(''); setDrop(null); }
  function wheel(event: WheelEvent<HTMLDivElement>) {
    if (strip.current && Math.abs(event.deltaY) > Math.abs(event.deltaX)) strip.current.scrollLeft += event.deltaY;
  }
  function tabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    if (event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      // Keyboard alternative to dragging a tab.
      event.preventDefault();
      const id = tabs[index].info.id;
      shiftTab(id, event.key === 'ArrowLeft' ? -1 : 1);
      // Moving the node drops focus in some browsers.
      requestAnimationFrame(() => document.getElementById(`tab-${id}`)?.focus());
      return;
    }
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else if (event.key === 'F2') { event.preventDefault(); startRename(tabs[index]); return; }
    else if (event.key === 'Delete') { event.preventDefault(); requestClose(tabs[index].info.id); return; }
    else return;
    event.preventDefault(); select(tabs[next].info.id, false);
    document.getElementById(`tab-${tabs[next].info.id}`)?.focus();
  }
  useEffect(() => {
    shortcut.current = event => {
      const action = matchShortcut(event);
      if (!action || suspended || confirmTab || action.type === 'find' && renaming) return;
      event.preventDefault(); event.stopPropagation();
      if (event.repeat && action.type !== 'zoom') return;
      const index = tabs.findIndex(tab => tab.info.id === activeId);
      switch (action.type) {
        case 'find': searches.current.get(activeId)?.current?.open(); break;
        case 'new': if (!busy && discovered) void create(); break;
        case 'close': if (current) requestClose(current.info.id); break;
        case 'rename': startRename(); break;
        case 'help': onShowHelp?.(); break;
        case 'focus': onToggleFocus?.(); break;
        case 'previous': if (tabs.length) select(tabs[(index + tabs.length - 1) % tabs.length].info.id); break;
        case 'next': if (tabs.length) select(tabs[(index + 1) % tabs.length].info.id); break;
        case 'jump': if (tabs[action.index]) select(tabs[action.index].info.id); break;
        case 'zoom': zoom(action.step); break;
      }
    };
  });

  return <section className="flex min-h-0 flex-1 flex-col" aria-label="Terminal workspace">
    <div hidden={focusMode} className="relative z-20 flex h-10 shrink-0 items-stretch border-b border-line bg-surface">
      <div className="relative flex min-w-0 items-stretch">
        <div ref={strip} onScroll={measure} onWheel={wheel} onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop(null);
        }} className="scrollbar-none flex min-w-0 items-stretch overflow-x-auto overflow-y-hidden">
          <div role="tablist" aria-label="Terminals" className="flex items-stretch">
            {tabs.map((tab, index) => {
              const status = statusOf(tab), selected = activeId === tab.info.id;
              if (renaming && selected) return <form key={tab.info.id} onSubmit={event => { event.preventDefault(); void rename(); }}
                className="relative flex shrink-0 items-center gap-1 border-r border-line bg-canvas pr-1.5 pl-3">
                <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-accent" />
                <StatusDot status={status} className="mr-1" />
                <input autoFocus aria-label="Terminal name" value={title} maxLength={80} required disabled={busy} spellCheck={false}
                  onFocus={event => event.currentTarget.select()} onChange={event => setTitle(event.target.value)}
                  onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); stopRename(); } }}
                  className="h-7 w-44 rounded-md border border-accent bg-surface px-2 text-[13px] text-fg ring-3 ring-accent/20 outline-none disabled:opacity-60" />
                <IconButton type="submit" label="Save" tooltip={false} disabled={busy || !title.trim()} className="size-7! hover:text-accent-hover"
                  icon={<Check aria-hidden className="size-4" />} />
                <IconButton label="Cancel" tooltip={false} disabled={busy} className="size-7!" onClick={stopRename}
                  icon={<X aria-hidden className="size-4" />} />
              </form>;
              const note = selected ? undefined : activity[tab.info.id], exit = tab.ended ? exitLabel(tab.exit) : '';
              return <div key={tab.info.id} draggable={!busy}
                onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', tab.info.id); setDragId(tab.info.id); }}
                onDragOver={event => {
                  if (!dragId) return;
                  event.preventDefault(); event.dataTransfer.dropEffect = 'move';
                  const side = dropSide(event);
                  setDrop(previous => previous?.id === tab.info.id && previous.side === side ? previous : { id: tab.info.id, side });
                }}
                onDrop={event => { event.preventDefault(); if (dragId) dropTab(dragId, tab.info.id, dropSide(event)); endDrag(); }}
                onDragEnd={endDrag}
                // Middle-click closes; suppress the browser's autoscroll that a middle press would start.
                onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
                onAuxClick={event => { if (event.button === 1) { event.preventDefault(); requestClose(tab.info.id); } }}
                className={`group relative flex shrink-0 items-stretch border-r border-line transition-colors ${
                selected ? 'bg-canvas text-fg' : 'text-muted hover:bg-raised/60 hover:text-fg'} ${dragId === tab.info.id ? 'opacity-40' : ''}`}>
                {selected && <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-accent" />}
                {drop?.id === tab.info.id && dragId !== tab.info.id
                  && <span aria-hidden className={`absolute inset-y-1.5 z-10 w-0.5 rounded-full bg-accent ${drop.side === 'before' ? 'left-0' : 'right-0'}`} />}
                <button role="tab" id={`tab-${tab.info.id}`} aria-controls={`panel-${tab.info.id}`} aria-selected={selected}
                  tabIndex={selected ? 0 : -1} title={`${tab.info.title} — ${statusLabel(status)}`}
                  onClick={() => select(tab.info.id)} onDoubleClick={() => startRename(tab)} onKeyDown={event => tabKeyDown(event, index)}
                  className="flex max-w-60 cursor-pointer items-center gap-2 pr-1 pl-3 text-[13px] focus-visible:-outline-offset-2">
                  <StatusDot status={status} />
                  <span aria-label={tab.info.activity === "busy" ? "Command running" : tab.info.activity === "idle" ? "Ready" : "Activity unknown"} title={tab.info.activity === "busy" ? "Command running" : tab.info.activity === "idle" ? "Ready" : "Activity unknown"}>{!tab.ended && status === "running" && tab.info.activity === "busy" && <Spinner className="size-3 motion-reduce:animate-none" />}</span>
                  <span className={`truncate ${tab.ended ? 'text-subtle italic' : ''}`}>{tab.info.title}</span>
                  {exit && <span title={tab.exit?.signal != null ? `Ended by signal ${tab.exit.signal}` : `Exited with code ${tab.exit?.exitCode}`}
                    className={`shrink-0 rounded px-1 font-mono text-[10px] leading-4 ${tab.exit?.signal != null || tab.exit?.exitCode ? 'bg-danger-soft text-danger-hover' : 'bg-raised text-subtle'}`}>{exit}</span>}
                  {note === 'bell' && <Bell aria-hidden className="size-3 shrink-0 text-warning motion-safe:animate-pulse" />}
                  {note === 'output' && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />}
                  <span className="sr-only">, {status}{note === 'bell' ? ', bell' : note === 'output' ? ', new output' : ''}</span>
                </button>
                <button type="button" tabIndex={-1} aria-label={`Close ${tab.info.title}`} disabled={busy && !tab.ended}
                  onClick={() => requestClose(tab.info.id)}
                  className={`my-auto mr-1.5 grid size-5 cursor-pointer place-items-center rounded text-subtle transition hover:bg-overlay hover:text-fg
                    disabled:opacity-40 ${selected ? '' : 'opacity-0 group-hover:opacity-100'}`}>
                  <X aria-hidden className="size-3.5" />
                </button>
              </div>;
            })}
          </div>
        </div>
        {overflow.left && <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-linear-to-r from-surface to-transparent" />}
        {overflow.right && <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-linear-to-l from-surface to-transparent" />}
      </div>
      <div className="flex items-center px-1">
        <IconButton label="New terminal" shortcut="Alt+Shift+N" align="start" disabled={busy || !discovered} onClick={() => void create()}
          icon={<Plus aria-hidden className="size-4" />} />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-0.5 border-l border-line px-1.5">
        {busy && <Spinner className="mx-1.5 size-3.5 text-muted" />}
        <IconButton label="Refresh terminals" align="end" disabled={busy} onClick={() => void refresh()}
          icon={<RefreshCw aria-hidden className="size-4" />} />
        <IconButton label="Rename" shortcut="Alt+Shift+R" align="end" disabled={!renamable(current)} onClick={() => startRename()}
          icon={<Pencil aria-hidden className="size-4" />} />
        {current?.ended
          ? <IconButton label="Dismiss terminal" shortcut="Alt+Shift+W" align="end" disabled={busy} onClick={() => remove(current.info.id)}
            icon={<X aria-hidden className="size-4" />} />
          : <IconButton label="End terminal" shortcut="Alt+Shift+W" align="end" tone="danger" disabled={busy || !current}
            onClick={() => current && requestClose(current.info.id)} icon={<Power aria-hidden className="size-4" />} />}
      </div>
    </div>
    {message && <Notice className="mx-3 mt-3 motion-safe:animate-[slide-down_150ms_ease-out]" onDismiss={() => setMessage('')}>{message}</Notice>}
    <div className="relative min-h-0 flex-1">
      {tabs.map(tab => <div key={tab.info.id} role="tabpanel" id={`panel-${tab.info.id}`} className="absolute inset-0"
        aria-labelledby={`tab-${tab.info.id}`} hidden={activeId !== tab.info.id}>
        <TerminalView info={tab.info} active={activeId === tab.info.id} focusOnActivate={focusTerminal} onSignedOut={onSignedOut}
          registerSearch={registerSearch}
          fontSize={fontSize} onZoom={zoom} onFontSize={changeFontSize} prefs={prefs} onPrefs={updatePrefs} onResetPrefs={resetPrefs}
          onStatus={status} onEnded={ended} onActivity={noteActivity} onDimensions={dimensions} onTitle={terminalTitle} onCommandActivity={commandActivity} />
      </div>)}
      {!tabs.length && (discovered || message
        ? <div className="flex h-full flex-col items-center justify-center p-6 text-center motion-safe:animate-[fade-in_200ms_ease-out]">
          <span className="mb-5 grid size-14 place-items-center rounded-2xl border border-line bg-surface text-accent-hover shadow-lg shadow-black/30">
            <SquareTerminal aria-hidden className="size-6" />
          </span>
          <h2 className="text-lg font-semibold tracking-tight">No terminals running</h2>
          <p className="mt-1.5 max-w-sm text-sm leading-6 text-muted">Start a shell on the server. It keeps running when you close the browser or sign out.</p>
          <Button variant="primary" className="mt-6" disabled={busy || !discovered} onClick={() => void create()}
            icon={<Plus aria-hidden className="size-4" />}>Start a shell</Button>
          <p className="mt-4 flex items-center gap-1 text-xs text-subtle">or press <Kbd>Alt</Kbd><Kbd>Shift</Kbd><Kbd>N</Kbd></p>
        </div>
        : <div className="flex h-full items-center justify-center gap-2.5 text-sm text-muted">
          <Spinner className="size-4 text-accent" /><span role="status">Checking for running shells…</span>
        </div>)}
    </div>
    <Dialog open={!!confirmTab} onClose={() => setConfirmEnd('')} title={`End “${confirmTab?.info.title ?? ''}”?`}
      description="The shell and every process started from it will be terminated. This cannot be undone."
      icon={<span className="grid size-9 shrink-0 place-items-center rounded-lg bg-danger-soft text-danger-hover"><Power aria-hidden className="size-4.5" /></span>}
      footer={<>
        <Button size="sm" onClick={() => setConfirmEnd('')} data-autofocus>Cancel</Button>
        <Button size="sm" variant="danger" onClick={confirmClose}>Terminate</Button>
      </>} />
  </section>;
}
