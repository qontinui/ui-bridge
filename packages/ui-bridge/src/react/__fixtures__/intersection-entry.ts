/**
 * Test-only typed `IntersectionObserverEntry` builder (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`).
 *
 * Fake IntersectionObservers used to deliver `{ target, isIntersecting } as
 * IntersectionObserverEntry`, a partial fake missing the rects, ratio and time
 * a reader may touch. This returns a complete entry for `target`: both rects
 * are the target's own `getBoundingClientRect()`, the ratio follows
 * `isIntersecting`, and `overrides` go on top.
 */

/** A complete entry for `target`, intersecting or not, with `overrides` on top. */
export function makeIntersectionObserverEntry(
  target: Element,
  isIntersecting: boolean,
  overrides: Partial<IntersectionObserverEntry> = {}
): IntersectionObserverEntry {
  const rect = target.getBoundingClientRect();
  return {
    target,
    isIntersecting,
    intersectionRatio: isIntersecting ? 1 : 0,
    boundingClientRect: rect,
    intersectionRect: rect,
    rootBounds: null,
    time: Date.now(),
    ...overrides,
  };
}
