export type Tone = 'ok' | 'pending' | 'error' | 'off';

/** Maps a terminal connection state to a visual tone. */
export function statusTone(status: string): Tone {
  switch (status) {
    case 'running': return 'ok';
    case 'disconnected': case 'failed': return 'error';
    case 'ended': case 'closing': case 'exited': return 'off';
    default: return 'pending';
  }
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'running': return 'Connected';
    case 'checking': case 'idle': return 'Checking';
    case 'connecting': return 'Connecting';
    case 'replaying': return 'Restoring';
    case 'disconnected': return 'Disconnected';
    case 'ended': return 'Ended';
    default: return status.charAt(0).toUpperCase() + status.slice(1);
  }
}
