/**
 * A CSS selector that re-selects one element (exactly one, in a document), for a
 * detector to report where it found something (`modal/modal-detector`, `undo/undo-detector`).
 *
 * Identity, not meaning: a `role` is kept as written, because the raw
 * attribute is what re-selects the element.
 */

/**
 * A selector for `el`: the first of `#id`, `[data-testid="…"]`, and
 * `tag[role="…"]` (or `tag`) that selects `el` alone within its root node (the
 * document, or the shadow root it lives in), else a child-combinator path from
 * the topmost ancestor whose every step is counted among its parent's same-tag
 * children (`:nth-of-type`). In a document that path starts at `html`, so it
 * names `el` and no other; in a shadow root or a detached tree its first step is
 * unanchored and it is best-effort (it can also match a same-shaped subtree).
 * An id or test id that is shared is NOT trusted to be unique — it falls
 * through like any other.
 */
export function buildElementSelector(el: Element): string {
  if (el.id) {
    const byId = `#${CSS.escape(el.id)}`;
    if (selectsOnly(el, byId)) return byId;
  }

  const testId = el.getAttribute('data-testid');
  if (testId) {
    const byTestId = `[data-testid="${CSS.escape(testId)}"]`;
    if (selectsOnly(el, byTestId)) return byTestId;
  }

  const role = el.getAttribute('role');
  const tag = el.tagName.toLowerCase();
  const own = role ? `${tag}[role="${CSS.escape(role)}"]` : tag;
  if (selectsOnly(el, own)) return own;

  const parent = el.parentElement;
  return parent ? `${nthOfTypePath(parent)} > ${own}${nthOfType(el)}` : own;
}

/**
 * Whether `selector` selects `el` and nothing else within `el`'s root node —
 * the document, a shadow root, or (detached) the topmost ancestor, counted
 * along with its descendants.
 */
function selectsOnly(el: Element, selector: string): boolean {
  const root = el.getRootNode();
  const scope = root as Partial<ParentNode>;
  if (typeof scope.querySelectorAll !== 'function') return false;
  const found = scope.querySelectorAll(selector);
  const rootMatches = root instanceof Element && root.matches(selector) ? 1 : 0;
  if (found.length + rootMatches !== 1) return false;
  return rootMatches === 1 ? root === el : found[0] === el;
}

/** `:nth-of-type(k)` for `el` among its parent's same-tag children, or '' when it is the only one. */
function nthOfType(el: Element): string {
  const parent = el.parentElement;
  if (!parent) return '';
  const sameTag = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
  return sameTag.length === 1 ? '' : `:nth-of-type(${sameTag.indexOf(el) + 1})`;
}

/** The child-combinator path from the topmost ancestor down to `el`, one `tag:nth-of-type` step per level. */
function nthOfTypePath(el: Element): string {
  const steps: string[] = [];
  for (let e: Element | null = el; e !== null; e = e.parentElement) {
    steps.unshift(`${e.tagName.toLowerCase()}${nthOfType(e)}`);
  }
  return steps.join(' > ');
}
