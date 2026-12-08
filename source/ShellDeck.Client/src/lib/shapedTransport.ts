export const shapedProtocol = 'shelldeck.terminal.v4.shaped';
export const envelopeBuckets = [256, 512, 1024, 2048, 4096, 8192, 16384, 32768] as const;
type Kind = 0 | 1 | 2;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export function encodeEnvelope(kind: Kind, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  if (kind > 2 || kind < 0 || payload.length > 16384 || kind === 0 && payload.length !== 0) throw new Error('Invalid envelope');
  const size = envelopeBuckets.find(size => size >= payload.length + 5);
  if (!size) throw new Error('Message too large');
  const envelope = crypto.getRandomValues(new Uint8Array(size));
  envelope[0] = kind;
  new DataView(envelope.buffer).setUint32(1, payload.length);
  envelope.set(payload, 5);
  return envelope;
}

export function decodeEnvelope(data: ArrayBuffer): Uint8Array<ArrayBuffer> | string | null {
  const envelope = new Uint8Array(data);
  if (!envelopeBuckets.some(size => size === envelope.length)) throw new Error('Invalid envelope size');
  const kind = envelope[0], length = new DataView(data).getUint32(1);
  if (kind > 2 || length > 16384 || length + 5 > envelope.length || kind === 0 && length !== 0
      || envelopeBuckets.find(size => size >= length + 5) !== envelope.length) throw new Error('Invalid envelope');
  if (kind === 0) return null;
  const payload = envelope.slice(5, 5 + length);
  return kind === 1 ? payload : decoder.decode(payload);
}

/** One bounded writer for controls, terminal input and cover traffic. */
export class ShapedWriter {
  private queue: { kind: 1 | 2; payload: Uint8Array; envelope: Uint8Array<ArrayBuffer> }[] = [];
  private queuedBytes = 0;
  private lastSent = performance.now();
  private timer: ReturnType<typeof setInterval> | undefined;
  private stopped = false;

  private socket: WebSocket;
  private limit: number;
  private failed: () => void;

  constructor(socket: WebSocket, limit: number, failed: () => void) {
    this.socket = socket; this.limit = limit; this.failed = failed;
    this.timer = setInterval(() => this.flush(), 25);
  }

  send(data: string | Uint8Array): boolean {
    if (this.stopped || this.socket.readyState !== WebSocket.OPEN) return false;
    const kind = typeof data === 'string' ? 2 : 1;
    let payload = typeof data === 'string' ? encoder.encode(data) : data;
    if (payload.length > (kind === 2 ? 1024 : 16384)) { this.fail(); return false; }
    const previous = this.queue.at(-1);
    const merge = kind === 1 && previous?.kind === 1 && previous.payload.length + payload.length <= 16384;
    if (merge) {
      const joined = new Uint8Array(previous.payload.length + payload.length);
      joined.set(previous.payload); joined.set(payload, previous.payload.length); payload = joined;
    }
    const envelope = encodeEnvelope(kind, payload);
    const total = this.queuedBytes + envelope.length - (merge ? previous.envelope.length : 0);
    if (total + this.socket.bufferedAmount > this.limit) { this.fail(); return false; }
    if (merge) this.queue.pop();
    this.queue.push({ kind, payload, envelope }); this.queuedBytes = total;
    return true;
  }

  private fail() { this.stop(); this.failed(); }
  private flush() {
    if (this.stopped || this.socket.readyState !== WebSocket.OPEN) { this.stop(); return; }
    try {
      const pending = this.queue; this.queue = []; this.queuedBytes = 0;
      for (const item of pending) {
        if (this.socket.bufferedAmount + item.envelope.length > this.limit) { this.fail(); return; }
        this.socket.send(item.envelope); this.lastSent = performance.now();
      }
      if (!pending.length && this.socket.bufferedAmount === 0 && performance.now() - this.lastSent >= 250) {
        this.socket.send(encodeEnvelope(0, new Uint8Array())); this.lastSent = performance.now();
      }
    } catch { this.fail(); }
  }

  stop() {
    this.stopped = true; clearInterval(this.timer); this.timer = undefined;
    this.queue = []; this.queuedBytes = 0;
  }
}
