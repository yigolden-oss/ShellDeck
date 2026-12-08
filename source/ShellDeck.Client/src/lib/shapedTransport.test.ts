import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeEnvelope, encodeEnvelope, envelopeBuckets, ShapedWriter } from './shapedTransport';

const text = new TextEncoder();
class Socket {
  static OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  send = vi.fn();
}
beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] }); vi.stubGlobal('WebSocket', Socket); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
function create(limit = 65536) {
  const socket = new Socket(), failed = vi.fn();
  const writer = new ShapedWriter(socket as unknown as WebSocket, limit, failed);
  return { socket, failed, writer };
}

describe('shaped envelope', () => {
  it.each(envelopeBuckets)('round trips bucket %i with big-endian lengths', size => {
    const payload = new Uint8Array(Math.min(16384, size - 5)).fill(42);
    const encoded = encodeEnvelope(1, payload);
    expect(encoded.length).toBe(size);
    expect(new DataView(encoded.buffer).getUint32(1)).toBe(payload.length);
    expect(decodeEnvelope(encoded.buffer)).toEqual(payload);
  });
  it('matches the server fixture for JSON and cover', () => {
    const encoded = encodeEnvelope(2, text.encode('{"type":"ack","bytes":3}'));
    expect([...encoded.slice(0, 5)]).toEqual([2, 0, 0, 0, 24]);
    expect(decodeEnvelope(encoded.buffer)).toBe('{"type":"ack","bytes":3}');
    expect(decodeEnvelope(encodeEnvelope(0, new Uint8Array()).buffer)).toBeNull();
  });
  it('pads the next bucket at the boundary and rejects oversized payloads', () => {
    expect(encodeEnvelope(1, new Uint8Array(252))).toHaveLength(512);
    expect(() => encodeEnvelope(1, new Uint8Array(16385))).toThrow();
  });
  it('rejects invalid kinds, lengths, nonminimal padding and malformed UTF-8', () => {
    for (const [kind, length] of [[3, 0], [0, 1], [1, 252], [1, 16385]]) {
      const data = new Uint8Array(256); data[0] = kind; new DataView(data.buffer).setUint32(1, length);
      expect(() => decodeEnvelope(data.buffer)).toThrow();
    }
    expect(() => decodeEnvelope(new ArrayBuffer(255))).toThrow();
    expect(() => decodeEnvelope(new ArrayBuffer(512))).toThrow();
    expect(() => decodeEnvelope(encodeEnvelope(2, new Uint8Array([255])).buffer)).toThrow();
  });
});

describe('shaped writer', () => {
  it('batches adjacent input and preserves control ordering', () => {
    const { socket, writer } = create();
    writer.send(text.encode('a')); writer.send(text.encode('b')); writer.send('{"type":"ack","bytes":2}'); writer.send(text.encode('c'));
    vi.advanceTimersByTime(24); expect(socket.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(socket.send.mock.calls.map(([value]) => {
      const decoded = decodeEnvelope((value as Uint8Array<ArrayBuffer>).buffer);
      return typeof decoded === 'string' || decoded === null ? decoded : [...decoded];
    })).toEqual([[97, 98], '{"type":"ack","bytes":2}', [99]]);
    writer.stop();
  });
  it('sends cover only after 250 ms of silence and cleans up', () => {
    const { socket, writer } = create();
    vi.advanceTimersByTime(249); expect(socket.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); expect(decodeEnvelope(socket.send.mock.calls[0][0].buffer)).toBeNull();
    writer.send('hello'); vi.advanceTimersByTime(25); expect(socket.send).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(249); expect(socket.send).toHaveBeenCalledTimes(2);
    writer.stop(); vi.advanceTimersByTime(1000); expect(socket.send).toHaveBeenCalledTimes(2);
  });
  it('counts wire overhead, skips cover during backpressure and discards queued input on stop', () => {
    const { socket, failed, writer } = create(256);
    socket.bufferedAmount = 1; vi.advanceTimersByTime(500); expect(socket.send).not.toHaveBeenCalled();
    expect(writer.send(text.encode('a'))).toBe(false); expect(failed).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(500); expect(socket.send).not.toHaveBeenCalled();
    const second = create(); second.writer.send(text.encode('unsent')); second.writer.stop();
    vi.advanceTimersByTime(500); expect(second.socket.send).not.toHaveBeenCalled();
  });
  it('stops after the socket closes or send throws', () => {
    const first = create(); first.socket.readyState = 3; vi.advanceTimersByTime(25); expect(first.writer.send('late')).toBe(false);
    const second = create(); second.socket.send.mockImplementation(() => { throw new Error('closed'); });
    second.writer.send('queued'); vi.advanceTimersByTime(25); expect(second.failed).toHaveBeenCalledOnce();
    expect(second.writer.send('late')).toBe(false);
  });
});
