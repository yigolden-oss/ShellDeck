export type Session = { authenticated: true; expiresAt: number };
export async function csrf(): Promise<string> {
  const response = await fetch('/api/auth/csrf', { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw new Error('Unable to initialize secure login.');
  return ((await response.json()) as { token: string }).token;
}
export async function session(): Promise<Session | null> {
  const response = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error('Unable to check your login.');
  return response.json() as Promise<Session>;
}
async function post(path: string, body?: unknown): Promise<void> {
  // Always bootstrap a fresh token: identity may have changed in another tab.
  const token = await csrf();
  const response = await fetch(path, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-TOKEN': token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 429) throw new Error('Too many attempts. Try again in a minute.');
  if (response.status === 401) throw new Error('Invalid credentials or expired login.');
  if (!response.ok) throw new Error('Request failed. Please try again.');
}
export async function login(username: string, password: string): Promise<Session> {
  await post('/api/auth/login', { username, password });
  await csrf(); // Refresh the anonymous token after identity changes.
  const current = await session();
  if (!current) throw new Error('Login could not be confirmed.');
  return current;
}
export async function logout(): Promise<void> {
  await post('/api/auth/logout');
  await csrf();
}
