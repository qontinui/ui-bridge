/**
 * Test-only typed builders for the registry's element shapes (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * Each returns the FULL declared type with no cast, so a test that builds its
 * element here type-checks against `ElementState` / `RegisteredElement` as they
 * are declared: when either gains a required member, every fixture built here
 * fails to compile in one place instead of hiding behind an
 * `as unknown as RegisteredElement` at each call site.
 */

import type { ElementIdentifier, ElementState, RegisteredElement } from '../types';

/** A visible, enabled, unfocused state with a 200x30 rect at the origin. */
export function makeElementState(overrides: Partial<ElementState> = {}): ElementState {
  return {
    visible: true,
    enabled: true,
    disabled: false,
    ariaDisabled: false,
    ariaBusy: false,
    focused: false,
    rect: { x: 0, y: 0, width: 200, height: 30, top: 0, right: 200, bottom: 30, left: 0 },
    ...overrides,
  };
}

/**
 * A mounted `button` row for `element` with id `id`, a `click` action, a
 * {@link makeElementState} state and an identifier derived from the id.
 * `overrides` replaces any member, `getState` included.
 */
export function makeRegisteredElement(
  id: string,
  element: HTMLElement,
  overrides: Partial<RegisteredElement> = {}
): RegisteredElement {
  const identifier: ElementIdentifier = {
    uiId: id,
    xpath: `//*[@data-ui-id="${id}"]`,
    selector: `[data-ui-id="${id}"]`,
  };
  return {
    id,
    element,
    type: 'button',
    actions: ['click'],
    getState: () => makeElementState(),
    getIdentifier: () => identifier,
    registeredAt: 0,
    mounted: true,
    ...overrides,
  };
}
