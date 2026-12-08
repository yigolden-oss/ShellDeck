import { useId } from 'react';
import type { ReactNode } from 'react';
import { CircleAlert, X } from 'lucide-react';
import { statusTone } from '../lib/status';

const dotTones = {
  ok: 'bg-success shadow-[0_0_0_3px] shadow-success/15',
  pending: 'bg-warning motion-safe:animate-pulse',
  error: 'bg-danger shadow-[0_0_0_3px] shadow-danger/15',
  off: 'bg-subtle',
};

export function StatusDot({ status, className = '' }: { status: string; className?: string }) {
  return <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full ${dotTones[statusTone(status)]} ${className}`} />;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-line-strong border-b-2 bg-raised px-1.5
    font-mono text-[11px] leading-none text-fg">{children}</kbd>;
}

export function Logo({ className = 'size-7' }: { className?: string }) {
  const gradient = useId();
  return <svg viewBox="0 0 32 32" className={className} aria-hidden>
    <defs>
      <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#34d399" /><stop offset="1" stopColor="#047857" />
      </linearGradient>
    </defs>
    <rect width="32" height="32" rx="8" fill={`url(#${gradient})`} />
    <path d="M9.5 11l5 5-5 5" fill="none" stroke="#03241a" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M16.5 21.5h6.5" fill="none" stroke="#03241a" strokeWidth="2.6" strokeLinecap="round" />
  </svg>;
}

/** Inline alert banner. Uses role="alert" so it never competes with terminal status regions. */
export function Notice({ children, onDismiss, className = '' }: { children: ReactNode; onDismiss?: () => void; className?: string }) {
  return <div role="alert" className={`flex items-start gap-2.5 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5
    text-sm text-fg ${className}`}>
    <CircleAlert aria-hidden className="mt-px size-4 shrink-0 text-danger-hover" />
    <p className="min-w-0 flex-1 leading-5">{children}</p>
    {onDismiss && <button type="button" aria-label="Dismiss message" onClick={onDismiss}
      className="-m-1 cursor-pointer rounded p-1 text-muted transition-colors hover:bg-raised hover:text-fg"><X aria-hidden className="size-3.5" /></button>}
  </div>;
}
