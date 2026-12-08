import { Keyboard } from 'lucide-react';
import { Dialog } from './Dialog';
import { Kbd } from './Primitives';
import { Button } from './Button';
import { shortcutGroups } from '../lib/shortcuts';

export function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <Dialog open={open} onClose={onClose} wide title="Keyboard shortcuts and help"
    icon={<span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent-hover"><Keyboard aria-hidden className="size-4.5" /></span>}
    footer={<Button variant="secondary" size="sm" onClick={onClose} data-autofocus>Done</Button>}>
    <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
      {shortcutGroups.map(group => <section key={group.title}>
        <h3 className="mb-2 text-xs font-semibold tracking-wider text-subtle uppercase">{group.title}</h3>
        <ul className="space-y-1.5">
          {group.items.map(item => <li key={item.label} className="flex items-center justify-between gap-4 text-sm">
            <span className="text-muted">{item.label}</span>
            <span className="flex shrink-0 gap-1">{item.keys.map(key => <Kbd key={key}>{key}</Kbd>)}</span>
          </li>)}
        </ul>
      </section>)}
      <section>
        <h3 className="mb-2 text-xs font-semibold tracking-wider text-subtle uppercase">How sessions work</h3>
        <ul className="list-disc space-y-1.5 pl-4 text-sm leading-6 text-muted marker:text-subtle">
          <li>Refreshing or signing out leaves shells running on the server.</li>
          <li>Ending a terminal terminates the shell and its processes.</li>
          <li>Reconnecting restores the screen and recent history. Unsupported terminal features may fall back to replaying recent output.</li>
        </ul>
      </section>
    </div>
  </Dialog>;
}
