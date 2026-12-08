import { CircleHelp, LogOut, Server } from 'lucide-react';
import { Button, IconButton } from './Button';
import { Logo } from './Primitives';

export function TopBar({ busy, onSignOut, onHelp }: { busy: boolean; onSignOut: () => void; onHelp: () => void }) {
  const host = window.location.hostname;
  return <header className="relative z-30 flex h-12 shrink-0 items-center gap-3 border-b border-line bg-surface px-3 sm:px-4">
    <div className="flex items-center gap-2.5">
      <Logo className="size-6" />
      <h1 className="text-sm font-semibold tracking-tight">ShellDeck</h1>
    </div>
    {host && <div className="hidden items-center gap-1.5 rounded-md border border-line bg-canvas px-2 py-0.5 font-mono text-xs text-muted sm:flex">
      <Server aria-hidden className="size-3.5 text-subtle" />{host}
    </div>}
    <div className="ml-auto flex items-center gap-1">
      <IconButton label="Help and keyboard shortcuts" shortcut="Alt+Shift+?" align="end" onClick={onHelp} icon={<CircleHelp aria-hidden className="size-4" />} />
      <span aria-hidden className="mx-1 h-5 w-px bg-line" />
      <Button variant="ghost" size="sm" disabled={busy} onClick={onSignOut} icon={<LogOut aria-hidden className="size-3.5" />}>
        <span className="sr-only sm:not-sr-only">Sign out</span>
      </Button>
    </div>
  </header>;
}
