/**
 * Test-only typed `RegistryLike` fakes (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2 and Phase 2).
 *
 * A real `UIBridgeRegistry` already satisfies `RegistryLike` structurally
 * (`server/registry-like.test-d.ts`), so a test holding one passes it as is,
 * with no cast. These builders are for the tests that want something else:
 *
 * - `makeRegistryLike(overrides)` — the minimal six-member registry the
 *   handlers need, delegating to the global registry, so a handler sees only
 *   the required members (an optional member is absent unless an override
 *   supplies it). Overrides replace or add members, fully typed.
 * - `fakeRegistryLike(overrides)` — a registry with no elements, no components
 *   and an empty snapshot, for tests that never touch the DOM registry.
 */

import { getGlobalRegistry, type UIBridgeRegistry } from '../../core/registry';
import type { ControlSnapshot } from '../../control/types';
import { makeControlSnapshot } from '../../control/__fixtures__/control-snapshot';
import type { RegistryLike } from '../handlers';

/**
 * The six required `RegistryLike` members, delegating to `registry` (the
 * global registry by default), then `overrides` on top.
 */
export function makeRegistryLike(
  overrides: Partial<RegistryLike> = {},
  registry: UIBridgeRegistry = getGlobalRegistry()
): RegistryLike {
  return {
    getAllElements: () => registry.getAllElements(),
    getElement: (id) => registry.getElement(id),
    getAllComponents: () => registry.getAllComponents(),
    getComponent: (id) => registry.getComponent(id),
    getComponentState: (id) => registry.getComponentState?.(id) ?? null,
    createSnapshot: () => registry.createSnapshot() as ControlSnapshot,
    ...overrides,
  };
}

/** A registry that holds nothing, with `overrides` on top. */
export function fakeRegistryLike(overrides: Partial<RegistryLike> = {}): RegistryLike {
  return {
    getAllElements: () => [],
    getElement: () => undefined,
    getAllComponents: () => [],
    getComponent: () => undefined,
    getComponentState: () => null,
    createSnapshot: () => makeControlSnapshot(),
    ...overrides,
  };
}
