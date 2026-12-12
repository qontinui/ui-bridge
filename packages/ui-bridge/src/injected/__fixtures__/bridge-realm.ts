/**
 * Test-only typed view of the page's `__UI_BRIDGE__` realm object (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * `bridgeGlobal()` hands back `unknown`; the injected tests read and write
 * named slots on it (`browserCapture`, `consoleCapture`, navigation slots …).
 * Any non-null object can be indexed by a string key and yields `unknown`, so
 * the narrowing below is a runtime check, not an assertion.
 */

import { bridgeGlobal } from '../../core/__fixtures__/bridge-global';

/** True for any non-null object: every such value reads as `Record<string, unknown>`. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The current `__UI_BRIDGE__` realm, or `undefined` when none (or a non-object) is set. */
export function bridgeRealm(): Record<string, unknown> | undefined {
  const root = bridgeGlobal();
  return isRecord(root) ? root : undefined;
}
