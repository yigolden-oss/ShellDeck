export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

/** Label for the primary modifier used in on-screen hints. */
export function modifierLabel(): string {
  return isApplePlatform() ? '⌘' : 'Ctrl';
}
