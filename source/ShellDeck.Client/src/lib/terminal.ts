export const inputLimit = 64 * 1024;
export const outputLimit = 256 * 1024;
export function binaryInput(value: string): Uint8Array {
  return Uint8Array.from(value, char => char.charCodeAt(0));
}
export function inputChunks(bytes: Uint8Array): Uint8Array<ArrayBuffer>[] {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16384) chunks.push(bytes.slice(offset, offset + 16384));
  return chunks;
}
export function validSize(cols: number, rows: number): boolean {
  return Number.isInteger(cols) && Number.isInteger(rows) && cols >= 2 && cols <= 500 && rows >= 1 && rows <= 200;
}
