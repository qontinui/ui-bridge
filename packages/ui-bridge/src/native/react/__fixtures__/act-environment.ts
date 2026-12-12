/**
 * Test-only typed access to React's `IS_REACT_ACT_ENVIRONMENT` global (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2). Native tests live
 * under `tsconfig.native.json`, so their builders sit beside them rather than
 * in the web fixture homes.
 *
 * The flag is a property React reads off `globalThis`; no lib type declares
 * it. These accessors go through `Reflect`, so no cast and no global
 * declaration is needed.
 */

const KEY = 'IS_REACT_ACT_ENVIRONMENT';

/** The current `globalThis.IS_REACT_ACT_ENVIRONMENT` (unknown until a test narrows it). */
export function readActEnvironment(): unknown {
  const value: unknown = Reflect.get(globalThis, KEY);
  return value;
}

/** Sets `globalThis.IS_REACT_ACT_ENVIRONMENT`. */
export function writeActEnvironment(value: unknown): void {
  Reflect.set(globalThis, KEY, value);
}
