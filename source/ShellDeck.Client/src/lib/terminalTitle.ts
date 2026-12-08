export function normalizeTerminalTitle(value: string): string {
  // C0 and C1 controls; match TerminalTitle.Normalize on the server.
  const title = Array.from(value).filter(char => {
    const code = char.codePointAt(0)!;
    return code > 0x1f && (code < 0x7f || code > 0x9f);
  }).join('').trim();
  let length = Math.min(title.length, 80);
  if (length < title.length && title.charCodeAt(length - 1) >= 0xd800 && title.charCodeAt(length - 1) <= 0xdbff
      && title.charCodeAt(length) >= 0xdc00 && title.charCodeAt(length) <= 0xdfff) length--;
  return title.slice(0, length);
}
