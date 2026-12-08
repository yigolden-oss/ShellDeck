import { useState } from 'react';
import type { FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button } from './Button';
import { Logo, Notice } from './Primitives';

export function LoginScreen({ busy, error, onSubmit }: {
  busy: boolean; error: string; onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const [reveal, setReveal] = useState(false);
  return <main className="relative isolate flex min-h-full items-center justify-center overflow-hidden px-4 py-12">
    <div aria-hidden className="bg-grid absolute inset-0 -z-10 [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_70%)]" />
    <div aria-hidden className="absolute top-1/2 left-1/2 -z-10 size-[36rem] -translate-x-1/2 -translate-y-[60%] rounded-full bg-accent/10 blur-3xl" />
    <div className="w-full max-w-sm motion-safe:animate-[dialog-in_240ms_ease-out]">
      <div className="mb-8 flex flex-col items-center text-center">
        <Logo className="size-12 drop-shadow-[0_8px_24px_rgb(16_185_129/0.35)]" />
        <h1 className="mt-5 text-2xl font-semibold tracking-tight">ShellDeck</h1>
        <p className="mt-1.5 text-sm text-muted">Your server, in the browser.</p>
      </div>
      <form onSubmit={onSubmit} className="space-y-4 rounded-2xl border border-line bg-surface/80 p-6 shadow-2xl shadow-black/40 backdrop-blur">
        {error && <Notice>{error}</Notice>}
        <div className="space-y-1.5">
          <label htmlFor="login-username" className="block text-sm font-medium text-fg">Username</label>
          <input id="login-username" name="username" autoComplete="username" autoFocus required maxLength={128} disabled={busy}
            spellCheck={false} autoCapitalize="none" className="field" />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="login-password" className="block text-sm font-medium text-fg">Password</label>
          <div className="relative">
            <input id="login-password" name="password" type={reveal ? 'text' : 'password'} autoComplete="current-password" required
              maxLength={1024} disabled={busy} className="field pr-10" />
            {/* Name comes from content, not aria-label, so label lookups for "Password" stay unambiguous. */}
            <button type="button" onClick={() => setReveal(value => !value)} aria-pressed={reveal} disabled={busy}
              className="absolute inset-y-0 right-0 flex w-10 cursor-pointer items-center justify-center rounded-r-lg text-subtle transition-colors hover:text-fg">
              {reveal ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
              <span className="sr-only">{reveal ? 'Hide password' : 'Show password'}</span>
            </button>
          </div>
        </div>
        <Button type="submit" variant="primary" size="lg" loading={busy} className="mt-2 w-full">{busy ? 'Signing in…' : 'Sign in'}</Button>
      </form>
      <p className="mt-6 text-center text-xs text-subtle">Shells keep running on the server after you sign out.</p>
    </div>
  </main>;
}
