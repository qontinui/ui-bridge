/**
 * Realm-safe DOM node checks.
 *
 * `instanceof Element` / `instanceof HTMLElement` answer against the CURRENT
 * realm's constructors, so a node from another realm — an iframe's document,
 * a `document.implementation.createHTMLDocument()` document in some
 * environments, a second jsdom window — fails them although it is a live
 * element. These checks read the node's own shape instead.
 */

/**
 * Is `node` an element (realm-safe: no `instanceof`)?
 *
 * True for any element node that can query its subtree — an `HTMLElement` or
 * an `SVGElement`, and the predicate says both.
 */
export function isDomElement(node: unknown): node is HTMLElement | SVGElement {
  return (
    node !== null &&
    typeof node === 'object' &&
    (node as { nodeType?: unknown }).nodeType === 1 &&
    typeof (node as { querySelectorAll?: unknown }).querySelectorAll === 'function'
  );
}
