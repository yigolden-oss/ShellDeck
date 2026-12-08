import { useEffect, useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

const focusable = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Accessible modal: traps focus, closes on Escape or backdrop click and restores focus on close. */
export function Dialog({ open, onClose, title, description, icon, children, footer, wide = false }: {
  open: boolean; onClose: () => void; title: ReactNode; description?: ReactNode; icon?: ReactNode;
  children?: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId(), descriptionId = useId();
  useEffect(() => {
    if (!open || !panel.current) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = panel.current;
    (node.querySelector<HTMLElement>('[data-autofocus]') ?? node.querySelector<HTMLElement>(focusable) ?? node).focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [open]);
  if (!open) return null;
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); return; }
    if (event.key !== 'Tab' || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>(focusable)];
    if (!items.length) { event.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  return createPortal(<div className="fixed inset-0 z-100 flex items-center justify-center p-4">
    <div aria-hidden className="absolute inset-0 bg-black/60 backdrop-blur-[2px] motion-safe:animate-[fade-in_120ms_ease-out]" onClick={onClose} />
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined}
      tabIndex={-1} onKeyDown={keyDown}
      className={`relative w-full ${wide ? 'max-w-3xl' : 'max-w-md'} rounded-xl border border-line bg-surface shadow-2xl shadow-black/50
        outline-none motion-safe:animate-[dialog-in_160ms_ease-out]`}>
      <div className="flex items-start gap-3 px-5 pt-5">
        {icon}
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-base font-semibold text-fg">{title}</h2>
          {description && <p id={descriptionId} className="mt-1.5 text-sm leading-6 text-muted">{description}</p>}
        </div>
        <button type="button" aria-label="Close dialog" onClick={onClose}
          className="-mt-1 -mr-1 cursor-pointer rounded-md p-1.5 text-muted transition-colors hover:bg-raised hover:text-fg">
          <X aria-hidden className="size-4" />
        </button>
      </div>
      {children && <div className="px-5 pt-4">{children}</div>}
      {footer && <div className="mt-5 flex justify-end gap-2 rounded-b-xl border-t border-line bg-canvas/40 px-5 py-3">{footer}</div>}
      {!footer && <div className="h-5" />}
    </div>
  </div>, document.body);
}
