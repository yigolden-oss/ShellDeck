import { useCallback, useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';

/** How often a long-lived window re-checks the server for a new service worker. */
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
/** A tab that just regained focus only re-checks when the last check is at least this old. */
const VISIBILITY_CHECK_MIN_GAP_MS = 5 * 60 * 1000;

/**
 * Registers the service worker once and flips `needRefresh` when a new bundle is waiting.
 * `reload` activates the waiting worker and reloads the page, which is safe because terminal
 * sessions are owned by the server and restore on reconnect. `dismiss` hides the notice for
 * the rest of the page session; the waiting worker still activates once every ShellDeck window
 * is closed, so the next page load picks up the new build without pressing Reload.
 * The new build downloads in the background while it waits, and long-lived windows keep
 * discovering deployments through the hourly and on-visible registration checks.
 */
export function useServiceWorkerUpdate() {
  const [dismissed, setDismissed] = useState(false);
  const registration = useRef<ServiceWorkerRegistration>(undefined);
  const lastCheck = useRef(0);
  const { needRefresh: [needRefresh], updateServiceWorker } = useRegisterSW({
    immediate: true,
    onRegisteredSW: (_scriptUrl, value) => { registration.current = value; },
  });
  useEffect(() => {
    lastCheck.current = Date.now();
    const check = () => {
      lastCheck.current = Date.now();
      void registration.current?.update().catch(() => { /* Offline or server error: keep the current worker. */ });
    };
    const timer = window.setInterval(check, UPDATE_CHECK_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheck.current >= VISIBILITY_CHECK_MIN_GAP_MS) check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  const reload = useCallback(() => { void updateServiceWorker(true); }, [updateServiceWorker]);
  const dismiss = useCallback(() => setDismissed(true), []);
  return { showUpdate: needRefresh && !dismissed, reload, dismiss };
}
