import type { WebglAddon } from '@xterm/addon-webgl';

let loading: Promise<typeof WebglAddon | null> | undefined;
/**
 * Loads the WebGL renderer on demand so it stays out of the main workspace bundle. Resolves to null when it cannot
 * be loaded; the terminal then keeps xterm's DOM renderer.
 */
export function loadWebglAddon(): Promise<typeof WebglAddon | null> {
  loading ??= import('@xterm/addon-webgl').then(module => module.WebglAddon, () => null);
  return loading;
}
