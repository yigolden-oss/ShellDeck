import { RefreshCw } from 'lucide-react';
import { Button } from '../components/Button';
import { Toast } from '../components/Toast';
import { useServiceWorkerUpdate } from './useServiceWorkerUpdate';

/** Persistent floating notice that a new ShellDeck build is ready. */
export function UpdateToast() {
  const { showUpdate, reload, dismiss } = useServiceWorkerUpdate();
  if (!showUpdate) return null;
  return <div className="pointer-events-none fixed inset-x-0 top-4 z-40 flex justify-center">
    <Toast tone="info" message="A new version of ShellDeck is available." onDismiss={dismiss} dismissLabel="Dismiss update notice"
      actions={<Button variant="primary" size="sm" onClick={reload} icon={<RefreshCw aria-hidden className="size-3.5" />}>Reload</Button>} />
  </div>;
}
