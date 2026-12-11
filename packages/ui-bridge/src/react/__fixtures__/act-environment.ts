/**
 * Test-only typed access to React's `IS_REACT_ACT_ENVIRONMENT` global (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * Tests that switch `act()` warnings on or off used to reach the flag through
 * `globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }`, a double
 * cast per file. No shipped declaration names the flag, and a global
 * declaration here would leak into the production program (`tsconfig.json`
 * includes every file under `src/`), so these go through `Reflect`.
 */

const KEY = 'IS_REACT_ACT_ENVIRONMENT';

/** The current flag, as whatever value the realm holds (usually `boolean | undefined`). */
export function actEnvironment(): unknown {
  const value: unknown = Reflect.get(globalThis, KEY);
  return value;
}

/** Sets the flag; a value saved by `actEnvironment()` restores it as it was. */
export function setActEnvironment(value: unknown): void {
  Reflect.set(globalThis, KEY, value);
}
