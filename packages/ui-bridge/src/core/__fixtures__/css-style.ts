/**
 * Test-only typed `CSSStyleDeclaration` (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, Phase 5).
 *
 * A test that fakes `getComputedStyle` used to answer an object literal cast to
 * the declaration (`{ opacity: 'x' } as CSSStyleDeclaration`), missing every
 * other member. `CSSStyleDeclaration` has no constructor, and jsdom's parser
 * refuses a value it cannot parse (`opacity: nonsense`), which is often the
 * very input under test. So this takes a REAL declaration and shadows the named
 * properties with own values: every other member stays the real one.
 */

/** `base` with each of `overrides` read back as given; `base` is returned. */
export function styleWith(
  base: CSSStyleDeclaration,
  overrides: Partial<CSSStyleDeclaration>
): CSSStyleDeclaration {
  for (const [key, value] of Object.entries(overrides)) {
    Object.defineProperty(base, key, { value, configurable: true, enumerable: true });
  }
  return base;
}

/** A detached element's empty inline declaration with `overrides` on top. */
export function makeStyle(overrides: Partial<CSSStyleDeclaration>): CSSStyleDeclaration {
  return styleWith(document.createElement('div').style, overrides);
}
