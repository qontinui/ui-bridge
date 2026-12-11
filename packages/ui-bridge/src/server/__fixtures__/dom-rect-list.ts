/**
 * Test-only typed `DOMRectList` (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * jsdom lays nothing out, so a test stubbing `getClientRects` needs a list to
 * return, and `DOMRectList` has no constructor. An array carrying `item`
 * satisfies the interface structurally (length, index, iterator, `item`), so
 * no cast is needed.
 */

export function makeDOMRectList(rects: DOMRect[]): DOMRectList {
  const copy = [...rects];
  return Object.assign(copy, { item: (index: number): DOMRect | null => copy[index] ?? null });
}
