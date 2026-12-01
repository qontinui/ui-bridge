/**
 * The DOM fallback scan reads an element's role by ARIA's token rule
 * (`hasExplicitAriaRole`: case-insensitive, first recognised token wins), not
 * by an exact, case-sensitive `[role="button"]` selector.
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
import { countDOMInteractiveElements, scanDOMForInteractiveElements } from './dom-fallback';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('scanDOMForInteractiveElements — explicit roles by the ARIA token rule', () => {
  it('scans a div with role="Button" (and role="x-custom Button")', () => {
    document.body.innerHTML =
      '<div role="Button">Save</div><div role="x-custom Button">Send</div><div>plain</div>';
    const rows = scanDOMForInteractiveElements();
    expect(rows.map((r) => r.type)).toEqual(['button', 'button']);
    expect(countDOMInteractiveElements()).toBe(2);
  });
});
