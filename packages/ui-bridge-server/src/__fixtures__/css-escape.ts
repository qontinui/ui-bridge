/**
 * jsdom has no `CSS.escape`, which `UIBridgeRegistry` uses to build a selector
 * for a registered id; the engine package polyfills it in its test setup.
 *
 * Excluded from the declaration build (`tsconfig.build.json`): it ships
 * nowhere.
 */

/**
 * Install an identity `CSS.escape` when the environment has none. The ids the
 * tests register are plain word characters, so escaping them is the identity.
 */
export function polyfillCssEscape(): void {
  const css: unknown = Reflect.get(globalThis, 'CSS');
  const host: object = typeof css === 'object' && css !== null ? css : {};
  if (typeof Reflect.get(host, 'escape') === 'function') return;
  Reflect.set(host, 'escape', (s: string) => s);
  if (host !== css) Reflect.set(globalThis, 'CSS', host);
}
