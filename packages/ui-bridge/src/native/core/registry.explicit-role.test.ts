/**
 * The native snapshot's under-registration diagnostic (`totalInteractiveInDOM`)
 * reads an element's role by ARIA's token rule (`hasExplicitAriaRole`:
 * case-insensitive, first recognised token wins), not by an exact,
 * case-sensitive `[role="button"]` selector.
 *
 * jsdom's selector engine matches `[role="x"]` case-INSENSITIVELY (browsers
 * compare `role` case-sensitively), so a mixed-case role alone passes the old
 * selector here; the token-list form (`role="x-custom …"`), which no exact
 * `[role="x"]` match accepts anywhere, is what fails without the change.
 *
 * Plan: 2026-12-01-ui-bridge-semantic-role-reads-go-through-explicit-aria-role
 * (Phase 3).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { NativeUIBridgeRegistry } from './registry';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('NativeUIBridgeRegistry.createSnapshot — totalInteractiveInDOM', () => {
  it('counts a div with role="Button" (and role="x-custom Button")', () => {
    document.body.innerHTML =
      '<div role="Button">Save</div><div role="x-custom Button">Send</div><div role="x-custom">no</div>';
    const snapshot = new NativeUIBridgeRegistry().createSnapshot();
    expect(snapshot.totalInteractiveInDOM).toBe(2);
  });
});
