/**
 * Test-only typed `RegistryLike` fakes for this package (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * - `makeControlSnapshot(overrides)` — an empty `ControlSnapshot`.
 * - `fakeRegistryLike(overrides)` — the five required `RegistryLike` members
 *   over nothing (no elements, no components, an empty snapshot); an optional
 *   member is absent unless an override supplies it.
 * - `liveRegistryLike(registry)` — a real `UIBridgeRegistry` served through
 *   `RegistryLike`, as a host serving the live page does.
 *
 * Excluded from the declaration build (`tsconfig.build.json`): it ships
 * nowhere.
 */

import type { ControlSnapshot, DiscoveredElement } from '@qontinui/ui-bridge/control';
import type { UIBridgeRegistry } from '@qontinui/ui-bridge/core';
import type { RegistryLike } from '../handlers';

/** A snapshot with no elements, components or workflows, at time 0. */
export function makeControlSnapshot(overrides: Partial<ControlSnapshot> = {}): ControlSnapshot {
  return { timestamp: 0, elements: [], components: [], workflows: [], ...overrides };
}

/** A registry that holds nothing, with `overrides` on top. */
export function fakeRegistryLike(overrides: Partial<RegistryLike> = {}): RegistryLike {
  return {
    getAllElements: () => [],
    getElement: () => undefined,
    getAllComponents: () => [],
    getComponent: () => undefined,
    createSnapshot: () => makeControlSnapshot(),
    ...overrides,
  };
}

/**
 * `registry` served through `RegistryLike`: every member reads the live
 * registry, so its entries are the live `RegisteredElement`s (DOM node and
 * all) and its snapshot is the registry's own.
 */
export function liveRegistryLike(registry: UIBridgeRegistry): RegistryLike {
  const entries = (): DiscoveredElement[] =>
    // type-boundary: the subject is a live registry's `RegisteredElement` entries, which `RegistryLike.getAllElements` declares as wire rows; the handlers project a live entry on purpose (`toElementRow` in `handlers.ts`), and these tests pin that projection
    registry.getAllElements() as unknown as DiscoveredElement[];
  return {
    getAllElements: entries,
    getElement: (id) => entries().find((entry) => entry.id === id),
    getAllComponents: () => registry.getAllComponents(),
    getComponent: (id) => registry.getComponent(id),
    getComponentState: (id) => registry.getComponentState(id),
    getSemanticContributions: () => registry.getSemanticContributions(),
    createSnapshot: () => registry.createSnapshot(),
  };
}
