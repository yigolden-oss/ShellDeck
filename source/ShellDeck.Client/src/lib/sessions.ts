import { csrf } from './auth';
export type TerminalInfo = {
  id: string; title: string; state: 'starting' | 'running' | 'closing' | 'failed'; attached: boolean;
  createdAt: string; lastConnectedAt: string | null; rows: number; cols: number;
  activity?: 'unknown' | 'idle' | 'busy'; defaultTitle: string; isTitleCustom: boolean;
};
export type TerminalTitleInfo = Pick<TerminalInfo, 'defaultTitle' | 'isTitleCustom'>;
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number) { super(`Terminal request failed (${status}).`); this.status = status; }
}
async function request(path: string, method = 'GET', body?: unknown): Promise<Response> {
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['X-CSRF-TOKEN'] = await csrf();
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, { method, headers, credentials: 'same-origin', cache: 'no-store',
    body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) throw new ApiError(response.status);
  return response;
}
export async function listTerminals(): Promise<TerminalInfo[]> {
  return (await request('/api/terminals')).json() as Promise<TerminalInfo[]>;
}
export async function createTerminal(rows: number, cols: number): Promise<TerminalInfo> {
  return (await request('/api/terminals', 'POST', { rows, cols })).json() as Promise<TerminalInfo>;
}
export async function endTerminal(id: string): Promise<void> { await request(`/api/terminals/${id}`, 'DELETE'); }
export function retryDelay(attempt: number): number {
  return Math.min(15000, Math.min(15000, 1000 * 2 ** Math.min(attempt, 4)) * (0.8 + Math.random() * 0.4));
}

export async function renameTerminal(id: string, title: string): Promise<TerminalInfo> {
  return (await request(`/api/terminals/${id}`, 'PATCH', { title })).json() as Promise<TerminalInfo>;
}
