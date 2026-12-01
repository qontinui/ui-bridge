/**
 * A CSS selector that re-selects exactly one element, for a detector to report
 * where it found something (`modal/modal-detector`, `undo/undo-detector`).
 *
 * Identity, not meaning: a `role` is kept as written, because the raw
 * attribute is what re-selects the element.
 */

/**
 * A selector for `el`: `#id`, else `[data-testid="…"]`, else
 * `tag[role="…"]` or `tag` when that alone is unique in the document, else a
 * child-combinator path from the root whose every step is counted among its
 * parent's same-tag children (`:nth-of-type`), so it names `el` and no other.
 */
export function buildElementSelector(el: Element): string {
  if (el.id) {
    return `#${CSS.escape(el.id)}`;
  }

  const testId = el.getAttribute('data-testid');
  if (testId) {
    return `[data-testid="${CSS.escape(testId)}"]`;
  }

  const role = el.getAttribute('role');
  const tag = el.tagName.toLowerCase();
  const own = role ? `${tag}[role="${CSS.escape(role)}"]` : tag;
  if (document.querySelectorAll(own).length === 1) return own;

  const parent = el.parentElement;
  return parent ? `${nthOfTypePath(parent)} > ${own}${nthOfType(el)}` : own;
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
