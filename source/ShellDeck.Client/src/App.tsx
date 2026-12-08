import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Minimize2 } from 'lucide-react';
import { login, logout, session } from './lib/auth';
import type { Session } from './lib/auth';
import { terminalFontReady } from './lib/terminalTheme';
import { loadWebglAddon } from './lib/terminalRenderer';
import { LoginScreen } from './components/LoginScreen';
import { TopBar } from './components/TopBar';
import { HelpDialog } from './components/HelpDialog';
import { Notice } from './components/Primitives';
import { Spinner } from './components/Button';
import { Toast } from './components/Toast';
import { UpdateToast } from './pwa/UpdateToast';
// Load the terminal font and renderer with the workspace so xterm measures the final glyph metrics and never switches renderer visibly.
const TerminalWorkspace = lazy(() => Promise.all([import('./TerminalWorkspace'), terminalFontReady(), loadWebglAddon()]).then(([module]) => module));

function Loading({ children }: { children: string }) {
  return <div className="flex flex-1 items-center justify-center gap-2.5 text-sm text-muted">
    <Spinner className="size-4 text-accent" /><span role="status">{children}</span>
  </div>;
}

export default function App() {
  const [current, setCurrent] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [help, setHelp] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [focusHint, setFocusHint] = useState(false);
  const focusRef = useRef(false);
  // Focus mode hides the page chrome and asks the browser for full screen; leaving either leaves both.
  const applyFocus = useCallback((next: boolean) => {
    focusRef.current = next;
    setFocusMode(next); setFocusHint(next);
    if (next) document.documentElement.requestFullscreen?.()?.catch(() => { /* Full screen is optional. */ });
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => { /* Already left. */ });
  }, []);
  const toggleFocus = useCallback(() => applyFocus(!focusRef.current), [applyFocus]);
  useEffect(() => {
    const changed = () => { if (!document.fullscreenElement && focusRef.current) applyFocus(false); };
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, [applyFocus]);
  const signedOut = useCallback(() => { setCurrent(null); setHelp(false); applyFocus(false); }, [applyFocus]);
  const showHelp = useCallback(() => setHelp(true), []);
  useEffect(() => {
    let active = true;
    session().then(value => { if (active) setCurrent(value); })
      .catch(() => { if (active) setError('Unable to connect to ShellDeck.'); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => setCurrent(null), Math.max(0, current.expiresAt * 1000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [current]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true); setError('');
    try { setCurrent(await login(String(fields.get('username')), String(fields.get('password')))); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Login failed.'); }
    finally { form.reset(); setBusy(false); }
  }
  async function signOut() {
    setBusy(true); setError('');
    try { await logout(); setCurrent(null); setHelp(false); applyFocus(false); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Logout failed.'); }
    finally { setBusy(false); }
  }
  if (checking) return <div className="flex h-full"><Loading>Checking login…</Loading></div>;
  if (!current) return <>
    <LoginScreen busy={busy} error={error} onSubmit={event => void submit(event)} />
    <UpdateToast />
  </>;
  return <div className="flex h-dvh flex-col overflow-hidden">
    {!focusMode && <TopBar busy={busy} onSignOut={() => void signOut()} onHelp={showHelp} />}
    {error && <Notice className="mx-3 mt-3" onDismiss={() => setError('')}>{error}</Notice>}
    <main className="flex min-h-0 flex-1 flex-col">
      <Suspense fallback={<Loading>Loading terminal…</Loading>}>
        <TerminalWorkspace onSignedOut={signedOut} onShowHelp={showHelp} onToggleFocus={toggleFocus} focusMode={focusMode} suspended={help} />
      </Suspense>
    </main>
    {focusMode && <button type="button" aria-label="Exit focus mode" title="Exit focus mode (Alt+Shift+F)" onClick={() => applyFocus(false)}
      className="fixed top-2 right-5 z-40 grid size-8 cursor-pointer place-items-center rounded-lg border border-line-strong bg-raised/95 text-muted opacity-0
        shadow-lg shadow-black/40 backdrop-blur-md transition-opacity hover:text-fg hover:opacity-100 focus-visible:opacity-100">
      <Minimize2 aria-hidden className="size-4" />
    </button>}
    {focusMode && focusHint && <div className="pointer-events-none fixed inset-x-0 top-4 z-40 flex justify-center">
      <Toast tone="info" message="Focus mode" meta="Alt+Shift+F to exit" autoDismissMs={3500} onDismiss={() => setFocusHint(false)} dismissLabel="Dismiss hint" />
    </div>}
    <HelpDialog open={help} onClose={() => setHelp(false)} />
    <UpdateToast />
  </div>;
}
