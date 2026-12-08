import { modifierLabel } from './platform';

/** Only web links are ever opened from terminal output. */
export function safeLink(uri: string): URL | null {
  try {
    const url = new URL(uri);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch { return null; }
}

/** Opens a link in a new tab without giving it access to this window. Returns false for unsupported schemes. */
export function openLink(uri: string): boolean {
  const url = safeLink(uri);
  if (!url) return false;
  window.open(url.href, '_blank', 'noopener,noreferrer');
  return true;
}

/** A plain click must stay available for selecting text, so links require a modifier. */
export function linkActivation(event: Pick<MouseEvent, 'ctrlKey' | 'metaKey'>): boolean {
  return event.ctrlKey || event.metaKey;
}

export function linkHint(): string {
  return `${modifierLabel()}+click to open link`;
}
