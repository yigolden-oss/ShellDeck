import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, CircleAlert, Info, X } from 'lucide-react';
import { IconButton } from './Button';

type Tone = 'success' | 'warning' | 'info';
const tones: Record<Tone, { icon: typeof Check; chip: string }> = {
  success: { icon: Check, chip: 'bg-accent-soft text-accent-hover' },
  warning: { icon: CircleAlert, chip: 'bg-warning/15 text-warning' },
  info: { icon: Info, chip: 'bg-overlay text-muted' },
};

/**
 * Floating notification pill. The caller positions it; it only provides the surface, animation and
 * auto-dismiss. The timer pauses while the pointer or keyboard focus is inside so actions stay reachable.
 */
export function Toast({ tone = 'info', message, meta, children, actions, onDismiss, dismissLabel = 'Dismiss', autoDismissMs, className = '' }: {
  tone?: Tone; message: ReactNode; meta?: ReactNode; children?: ReactNode; actions?: ReactNode;
  onDismiss?: () => void; dismissLabel?: string; autoDismissMs?: number; className?: string;
}) {
  const [paused, setPaused] = useState(false);
  const dismiss = useRef(onDismiss);
  useEffect(() => { dismiss.current = onDismiss; });
  useEffect(() => {
    if (!autoDismissMs || paused) return;
    const timer = setTimeout(() => dismiss.current?.(), autoDismissMs);
    return () => clearTimeout(timer);
  }, [autoDismissMs, paused]);
  const { icon: Icon, chip } = tones[tone];
  return <div className={`pointer-events-auto flex max-w-full gap-3 rounded-xl border border-line-strong bg-raised/95 p-2 pl-2.5 text-sm
    shadow-xl ring-1 shadow-black/40 ring-black/20 backdrop-blur-md motion-safe:animate-[toast-in_180ms_cubic-bezier(0.2,0.8,0.2,1)]
    ${children ? 'items-start' : 'items-center'} ${className}`}
    onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
    onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
    onKeyDown={event => { if (event.key === 'Escape' && onDismiss) { event.stopPropagation(); onDismiss(); } }}>
    <span aria-hidden className={`grid size-6 shrink-0 place-items-center rounded-full ${chip}`}>
      <Icon className="size-3.5" strokeWidth={2.75} />
    </span>
    <div className="min-w-0 flex-1">
      <div className="flex min-h-6 items-baseline gap-2.5 leading-6">
        <div role="status" className="font-medium text-fg">{message}</div>
        {meta && <span className="text-xs whitespace-nowrap text-muted tabular-nums">{meta}</span>}
      </div>
      {children}
    </div>
    {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    {onDismiss && <IconButton label={dismissLabel} tooltip={false} className="size-6!" onClick={onDismiss}
      icon={<X aria-hidden className="size-3.5" />} />}
  </div>;
}
