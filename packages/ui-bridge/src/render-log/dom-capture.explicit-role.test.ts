/**
 * The render log's interactive filter (`isInteractive`) reads an element's
 * role by ARIA's token rule (`hasExplicitAriaRole`: case-insensitive, first
 * recognised token wins), not by an exact, case-sensitive `[role="link"]`
 * selector.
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
import { captureInteractiveElements } from './dom-capture';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('captureInteractiveElements — explicit roles by the ARIA token rule', () => {
  it('captures a span with role="Link" (and role="x-custom Link") as interactive', () => {
    document.body.innerHTML =
      '<span role="Link">Go</span><span role="x-custom Link">Next</span><span>plain</span>';
    const snapshot = captureInteractiveElements({ includeHidden: true });
    // `role` is an echo: the attribute as captured.
    expect(snapshot.elements.map((e) => e.role)).toEqual(['Link', 'x-custom Link']);
  });
});
