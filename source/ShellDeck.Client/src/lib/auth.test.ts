import { afterEach, expect, it, vi } from 'vitest';
import { login, logout, session } from './auth';
afterEach(() => vi.unstubAllGlobals());
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
it('treats only a 401 as signed out', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  expect(await session()).toBeNull();
  fetch.mockResolvedValue(new Response(null, { status: 500 }));
  await expect(session()).rejects.toThrow();
});
it('uses CSRF on login and refreshes after the identity change', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({ token: 'before' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(json({ token: 'after' }))
    .mockResolvedValueOnce(json({ authenticated: true, expiresAt: 123 }));
  vi.stubGlobal('fetch', fetch);
  expect(await login('owner', 'secret')).toEqual({ authenticated: true, expiresAt: 123 });
  expect(fetch.mock.calls[1]).toEqual(['/api/auth/login', expect.objectContaining({
    credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-TOKEN': 'before' },
    body: JSON.stringify({ username: 'owner', password: 'secret' }),
  })]);
  expect(fetch.mock.calls[2][0]).toBe('/api/auth/csrf');
});
it('sends CSRF with logout', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({ token: 'signed-in' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(json({ token: 'anonymous' }));
  vi.stubGlobal('fetch', fetch);
  await logout();
  expect(fetch.mock.calls[1][1].headers['X-CSRF-TOKEN']).toBe('signed-in');
});
it('shows throttling without retrying the password request', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({ token: 'csrf' }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }));
  vi.stubGlobal('fetch', fetch);
  await expect(login('owner', 'wrong')).rejects.toThrow('Too many attempts');
  expect(fetch).toHaveBeenCalledTimes(2);
});
