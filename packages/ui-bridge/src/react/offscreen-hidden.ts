/**
 * Whether an element sits in a subtree React has hidden offscreen.
 *
 * React 19 hides an `<Activity mode="hidden">` subtree (and a Suspense boundary
 * re-hiding content it already showed) by writing
 * `style.setProperty('display', 'none', 'important')` on the subtree's nearest
 * host nodes (react-dom `hideInstance`). It sets no `hidden`, `inert` or
 * `aria-hidden` attribute. Next.js `cacheComponents` keeps visited routes
 * mounted that way, so a cached route's nodes stay CONNECTED while the user
 * sees another route.
 *
 * The `important` priority is the signal: React's `style` prop cannot express
 * it, and a legitimately hidden owner (a `hidden` tab panel, a closed
 * `<details>`, a CSS-class collapse) is not hidden by an inline `!important`.
 * The predicate names what it detects rather than "Activity": a page script
 * writing the same declaration matches too, and it means the same thing — not
 * what the user sees now.
 *
 * O(depth): walks `el` and its ancestors, stepping from a shadow root to its
 * host. Callers ask only about a contested id, never on the uncontested path.
 */
export function isOffscreenHidden(el: Element): boolean {
  let node: Element | null = el;
  while (node) {
    const style = (node as HTMLElement).style as CSSStyleDeclaration | undefined;
    if (
      style &&
      style.getPropertyValue('display') === 'none' &&
      style.getPropertyPriority('display') === 'important'
    ) {
      return true;
    }
    if (node.parentElement) {
      node = node.parentElement;
      continue;
    }
    const root: Node | null = node.parentNode;
    node = root instanceof ShadowRoot ? root.host : null;
  }
  return false;
}
