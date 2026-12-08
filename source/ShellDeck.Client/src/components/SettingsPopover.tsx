import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { RotateCcw, Settings2 } from 'lucide-react';
import { Button } from './Button';
import { cursorStyles, lineHeights } from '../lib/terminalSettings';
import type { TerminalPrefs } from '../lib/terminalSettings';
import { fontSizes } from '../lib/terminalTheme';

const cursorLabels = { block: 'Block', bar: 'Bar', underline: 'Underline' } as const;

function Row({ label, value, children, hint }: { label: string; value?: string; children: ReactNode; hint?: string }) {
  return <div>
    <div className="mb-1.5 flex items-baseline justify-between text-xs">
      <span className="font-medium text-fg">{label}</span>
      {value && <span className="font-mono text-muted tabular-nums">{value}</span>}
    </div>
    {children}
    {hint && <p className="mt-1 text-xs leading-4 text-subtle">{hint}</p>}
  </div>;
}

function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
    className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-md px-1 py-1 text-left text-sm text-fg transition-colors hover:bg-raised">
    <span>{label}</span>
    <span aria-hidden className={`relative h-4.5 w-8 shrink-0 rounded-full transition-colors ${checked ? 'bg-accent' : 'bg-overlay'}`}>
      <span className={`absolute top-0.5 left-0.5 size-3.5 rounded-full bg-fg shadow transition-transform ${checked ? 'translate-x-3.5' : ''}`} />
    </span>
  </button>;
}

/** Per-browser terminal preferences, opened from the status bar. */
export function SettingsPopover({ fontSize, prefs, onFontSize, onPrefs, onReset }: {
  fontSize: number; prefs: TerminalPrefs; onFontSize: (size: number) => void;
  onPrefs: (patch: Partial<TerminalPrefs>) => void; onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>('input, button')?.focus();
    const outside = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);
  const defaults = prefs.lineHeight === 1 && prefs.cursorStyle === 'block' && prefs.cursorBlink && !prefs.copyOnSelect
    && prefs.confirmMultilinePaste && fontSize === fontSizes.default;
  return <div ref={root} className="relative flex items-center"
    onKeyDown={event => {
      if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}>
    <button ref={trigger} type="button" aria-label="Terminal settings" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined}
      onClick={() => setOpen(value => !value)} title="Terminal settings"
      className={`inline-flex size-6 cursor-pointer items-center justify-center rounded transition-colors hover:bg-raised hover:text-fg ${open ? 'bg-raised text-fg' : ''}`}>
      <Settings2 aria-hidden className="size-3" />
    </button>
    {open && <div ref={panel} id={panelId} role="dialog" aria-label="Terminal settings"
      className="absolute right-0 bottom-full z-40 mb-2 w-72 space-y-3.5 rounded-xl border border-line-strong bg-surface p-3.5 font-sans text-sm text-fg
        shadow-2xl shadow-black/50 motion-safe:animate-[toast-in_140ms_ease-out]">
      <Row label="Font size" value={`${fontSize}px`}>
        <input type="range" aria-label="Font size" min={fontSizes.min} max={fontSizes.max} step={1} value={fontSize}
          onChange={event => onFontSize(Number(event.target.value))} className="block w-full cursor-pointer accent-accent" />
      </Row>
      <Row label="Line height" value={prefs.lineHeight.toFixed(2)} hint="1.00 keeps pictures drawn with block characters free of gaps.">
        <input type="range" aria-label="Line height" min={lineHeights.min} max={lineHeights.max} step={lineHeights.step} value={prefs.lineHeight}
          onChange={event => onPrefs({ lineHeight: Number(event.target.value) })} className="block w-full cursor-pointer accent-accent" />
      </Row>
      <Row label="Cursor">
        <div role="radiogroup" aria-label="Cursor style" className="grid grid-cols-3 gap-1 rounded-lg border border-line bg-canvas p-0.5">
          {cursorStyles.map(style => <button key={style} type="button" role="radio" aria-checked={prefs.cursorStyle === style}
            onClick={() => onPrefs({ cursorStyle: style })}
            className={`h-7 cursor-pointer rounded-md text-xs transition-colors ${prefs.cursorStyle === style
              ? 'bg-overlay font-medium text-fg shadow-sm' : 'text-muted hover:text-fg'}`}>{cursorLabels[style]}</button>)}
        </div>
      </Row>
      <div className="-mx-1 space-y-0.5 border-t border-line pt-2.5">
        <Switch label="Blinking cursor" checked={prefs.cursorBlink} onChange={cursorBlink => onPrefs({ cursorBlink })} />
        <Switch label="Copy on select" checked={prefs.copyOnSelect} onChange={copyOnSelect => onPrefs({ copyOnSelect })} />
        <Switch label="Confirm multi-line paste" checked={prefs.confirmMultilinePaste}
          onChange={confirmMultilinePaste => onPrefs({ confirmMultilinePaste })} />
      </div>
      <div className="flex items-center justify-between border-t border-line pt-2.5">
        <span className="text-xs text-subtle">Saved in this browser</span>
        <Button variant="ghost" size="sm" disabled={defaults} onClick={onReset} icon={<RotateCcw aria-hidden className="size-3.5" />}>Reset</Button>
      </div>
    </div>}
  </div>;
}
