/**
 * Test-only typed access to the page's `__UI_BRIDGE__` global (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * Tests that plant or clear the bridge root used to write
 * `(globalThis as unknown as { __UI_BRIDGE__?: unknown }).__UI_BRIDGE__`, a
 * double cast per site. A `Window` augmentation would be the other way, but
 * `tsconfig.json` includes every file under `src/`, so it would leak into the
 * production program. These accessors go through `Reflect` instead: no cast,
 * no global declaration, and the value is `unknown` until a test narrows it.
 */

const KEY = '__UI_BRIDGE__';

/** The current `globalThis.__UI_BRIDGE__`, or `undefined` when none is set. */
export function bridgeGlobal(): unknown {
  const value: unknown = Reflect.get(globalThis, KEY);
  return value;
}

/** Sets `globalThis.__UI_BRIDGE__`; `undefined` deletes the property. */
export function setBridgeGlobal(value: unknown): void {
  if (value === undefined) {
    Reflect.deleteProperty(globalThis, KEY);
  } else {
    Reflect.set(globalThis, KEY, value);
  }
}
