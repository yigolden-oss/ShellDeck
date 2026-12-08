import { describe, expect, it } from 'vitest';
import { binaryInput, inputChunks, validSize } from './terminal';
describe('terminal byte transport', () => {
  it('preserves binary code units without UTF-8 encoding', () => {
    expect([...binaryInput('\x00\x80\xff')]).toEqual([0, 128, 255]);
  });
  it('splits pastes without changing bytes', () => {
    const bytes = new TextEncoder().encode('雪'.repeat(20000));
    const chunks = inputChunks(bytes);
    expect(chunks.every(chunk => chunk.length <= 16384)).toBe(true);
    expect(chunks.flatMap(chunk => [...chunk])).toEqual([...bytes]);
  });
  it('rejects invalid dimensions instead of clamping', () => {
    expect(validSize(80, 24)).toBe(true);
    for (const [cols, rows] of [[1, 24], [501, 24], [80, 0], [80, 201], [80.5, 24]]) expect(validSize(cols, rows)).toBe(false);
  });
});
