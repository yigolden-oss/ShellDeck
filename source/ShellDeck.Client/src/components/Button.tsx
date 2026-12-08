import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-accent-fg shadow-sm shadow-accent/20 hover:bg-accent-hover',
  secondary: 'border border-line-strong bg-raised text-fg hover:border-subtle hover:bg-overlay',
  ghost: 'text-muted hover:bg-raised hover:text-fg',
  danger: 'bg-danger text-white shadow-sm shadow-danger/20 hover:bg-danger-hover',
};
const sizes: Record<Size, string> = {
  sm: 'h-8 gap-1.5 px-3 text-xs',
  md: 'h-9 gap-2 px-3.5 text-sm',
  lg: 'h-10 gap-2 px-4 text-sm',
};

export function Spinner({ className = 'size-4' }: { className?: string }) {
  return <LoaderCircle aria-hidden className={`${className} motion-safe:animate-spin`} />;
}

export function Button({ variant = 'secondary', size = 'md', loading = false, icon, className = '', children, disabled, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; loading?: boolean; icon?: ReactNode }) {
  return <button type="button" {...rest} disabled={disabled || loading}
    className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg font-medium whitespace-nowrap transition-colors
      disabled:pointer-events-none disabled:opacity-50 ${variants[variant]} ${sizes[size]} ${className}`}>
    {loading ? <Spinner /> : icon}
    {children}
  </button>;
}

export function IconButton({ label, shortcut, icon, tone = 'default', side = 'bottom', align = 'center', tooltip = true, className = '', ...rest }:
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
    label: string; icon: ReactNode; shortcut?: string; tone?: 'default' | 'danger';
    side?: 'top' | 'bottom'; align?: 'start' | 'center' | 'end'; tooltip?: boolean;
  }) {
  const position = `${side === 'top' ? 'bottom-full mb-2' : 'top-full mt-2'} ${
    align === 'start' ? 'left-0' : align === 'end' ? 'right-0' : 'left-1/2 -translate-x-1/2'}`;
  const toneClass = tone === 'danger' ? 'hover:bg-danger-soft hover:text-danger-hover' : 'hover:bg-raised hover:text-fg';
  return <button type="button" aria-label={label} {...rest}
    className={`group/tip relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted transition-colors
      disabled:pointer-events-none disabled:opacity-40 ${toneClass} ${className}`}>
    {icon}
    {tooltip && <span aria-hidden className={`pointer-events-none absolute z-50 flex items-center gap-2 rounded-md border border-line bg-raised px-2 py-1
      text-xs font-medium whitespace-nowrap text-fg opacity-0 shadow-lg shadow-black/40 transition-opacity duration-150
      group-hover/tip:opacity-100 group-hover/tip:delay-300 group-focus-visible/tip:opacity-100 ${position}`}>
      {label}{shortcut && <span className="font-mono text-[10px] text-muted">{shortcut}</span>}
    </span>}
  </button>;
}
