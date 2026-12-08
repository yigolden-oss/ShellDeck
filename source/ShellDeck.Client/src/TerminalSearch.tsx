import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Terminal } from '@xterm/xterm';
import { SearchAddon } from '@xterm/addon-search';
import { ArrowDown, ArrowUp, Search, X } from 'lucide-react';
import { IconButton } from './components/Button';

const options = {
  regex: false, wholeWord: false, caseSensitive: false,
  decorations: {
    matchBackground: '#3f3826', matchBorder: '#e5c07b', matchOverviewRuler: '#e5c07b',
    activeMatchBackground: '#255b4b', activeMatchBorder: '#34d399', activeMatchColorOverviewRuler: '#34d399',
  },
};
type Results = { resultIndex: number; resultCount: number };
export type SearchBinding = { attach: (terminal: Terminal) => () => void; open: () => void };

export function TerminalSearch({ bindingRef, terminalRef, active, enabled }: {
  bindingRef: RefObject<SearchBinding | null>; terminalRef: RefObject<Terminal | null>; active: boolean; enabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Results | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const addon = useRef<SearchAddon | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const requestedFocus = useRef(false);
  const attach = useCallback((terminal: Terminal) => {
    const search = new SearchAddon({ highlightLimit: 1000 });
    terminal.loadAddon(search); addon.current = search;
    const listener = search.onDidChangeResults(setResults);
    return () => {
      clearTimeout(timer.current); listener.dispose();
      if (addon.current === search) addon.current = null;
      // The terminal owns and disposes its addons.
    };
  }, []);
  useEffect(() => {
    bindingRef.current = { attach, open: () => {
      if (!active || !enabled) return;
      requestedFocus.current = !input.current;
      setOpen(true);
      input.current?.focus(); input.current?.select();
    } };
    return () => { bindingRef.current = null; };
  }, [bindingRef, attach, active, enabled]);
  useEffect(() => {
    if (open && active && enabled && requestedFocus.current) {
      input.current?.focus(); input.current?.select(); requestedFocus.current = false;
    }
  }, [open, active, enabled]);
  useEffect(() => {
    const search = addon.current;
    clearTimeout(timer.current);
    if (!open || !active || !enabled || !query) {
      search?.clearDecorations();
      if (open && active && enabled) terminalRef.current?.clearSelection();
      return;
    }
    timer.current = setTimeout(() => search?.findNext(query, { ...options, incremental: true }), 150);
    return () => { clearTimeout(timer.current); search?.clearDecorations(); };
  }, [open, active, enabled, query, terminalRef]);
  function close() {
    requestedFocus.current = false;
    clearTimeout(timer.current); addon.current?.clearDecorations();
    terminalRef.current?.clearSelection(); setOpen(false); setResults(null);
    if (active) terminalRef.current?.focus();
  }
  function navigate(previous: boolean) {
    clearTimeout(timer.current);
    if (!query || !enabled) return;
    if (previous) addon.current?.findPrevious(query, options);
    else addon.current?.findNext(query, options);
    input.current?.focus();
  }
  const label = !query || !enabled || !results ? '' : results.resultCount === 0 ? 'No matches'
    : results.resultCount >= 1000 || results.resultIndex < 0 ? 'Many matches—refine search' : `${results.resultIndex + 1} / ${results.resultCount}`;
  return <>
    <IconButton label="Find in terminal" shortcut="Ctrl+Shift+F" side="top" align="end" className="size-6!"
      disabled={!enabled} onClick={() => bindingRef.current?.open()} icon={<Search aria-hidden className="size-3" />} />
    {open && active && <div role="search" aria-label="Find in terminal"
      className="absolute top-2 right-2 z-20 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-1 rounded-lg border border-line-strong bg-surface p-2 font-sans text-sm shadow-xl"
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
        else if (event.key === 'Enter' && event.target === input.current && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); navigate(event.shiftKey); }
      }}>
      <input ref={input} aria-label="Find text" placeholder="Find in terminal" maxLength={1024} disabled={!enabled}
        value={query} spellCheck={false} autoComplete="off"
        className="h-8 min-w-0 flex-1 rounded border border-line bg-canvas px-2 text-fg outline-none focus:border-accent"
        onChange={event => { setQuery(event.target.value); setResults(null); }}
        onBlur={() => addon.current?.clearActiveDecoration()} />
      <span aria-live="polite" aria-atomic="true" className="min-w-12 text-xs text-muted">{label}</span>
      <IconButton label="Previous match" disabled={!enabled || !query || results?.resultCount === 0}
        onClick={() => navigate(true)} icon={<ArrowUp aria-hidden className="size-4" />} />
      <IconButton label="Next match" disabled={!enabled || !query || results?.resultCount === 0}
        onClick={() => navigate(false)} icon={<ArrowDown aria-hidden className="size-4" />} />
      <IconButton label="Close search" onClick={close} icon={<X aria-hidden className="size-4" />} />
    </div>}
  </>;
}
