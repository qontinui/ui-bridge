/**
 * The explicit ARIA role rule, with NO imports.
 *
 * ARIA role tokens are ASCII case-insensitive and a `role` attribute is a token
 * list whose first RECOGNISED token wins (`role="x-custom Dialog"` is a
 * dialog). Every semantic role read in the SDK decides through this family, so
 * no site compares the raw attribute or matches it with a case-sensitive
 * `[role="x"]` selector.
 *
 * Kept free of imports on purpose: `core/interactive` (and through it the
 * native bundle's under-registration counter) depends on it, and must not pull
 * `dom-accessibility-api` or the redaction machinery that `core/a11y` carries.
 * `core/a11y` re-exports everything here.
 */

/** The non-abstract WAI-ARIA 1.2 roles (plus the 1.3 `image` synonym). */
export const ARIA_ROLES: ReadonlySet<string> = new Set([
  'alert',
  'alertdialog',
  'application',
  'article',
  'banner',
  'blockquote',
  'button',
  'caption',
  'cell',
  'checkbox',
  'code',
  'columnheader',
  'combobox',
  'complementary',
  'contentinfo',
  'definition',
  'deletion',
  'dialog',
  'directory',
  'document',
  'emphasis',
  'feed',
  'figure',
  'form',
  'generic',
  'grid',
  'gridcell',
  'group',
  'heading',
  'image',
  'img',
  'insertion',
  'link',
  'list',
  'listbox',
  'listitem',
  'log',
  'main',
  'marquee',
  'math',
  'menu',
  'menubar',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'meter',
  'navigation',
  'none',
  'note',
  'option',
  'paragraph',
  'presentation',
  'progressbar',
  'radio',
  'radiogroup',
  'region',
  'row',
  'rowgroup',
  'rowheader',
  'scrollbar',
  'search',
  'searchbox',
  'separator',
  'slider',
  'spinbutton',
  'status',
  'strong',
  'subscript',
  'superscript',
  'switch',
  'tab',
  'table',
  'tablist',
  'tabpanel',
  'term',
  'textbox',
  'time',
  'timer',
  'toolbar',
  'tooltip',
  'tree',
  'treegrid',
  'treeitem',
]);

/**
 * The element's explicit `role` (lower-cased): the first token that is a
 * recognised ARIA role, as the ARIA role-fallback rule reads a token list
 * (`role="x-custom navigation"` is navigation), or null when none is.
 *
 * `generic` is a recognised role like any other, and like any other it
 * overrides the tag's implicit role: `<nav role="generic">` is not navigation,
 * as ARIA's explicit-role rule says and Chromium's accessibility tree computes
 * (`<nav role="generic">` and `<header role="generic">` are both `generic`
 * there). Density's resolver (`density/structure.ts`) reads it the same way, so
 * the quality metrics and the density metric still answer one landmark.
 */
export function explicitAriaRole(el: Element): string | null {
  return ariaRoleFromAttr(el.getAttribute?.('role') ?? null);
}

/**
 * The token rule {@link explicitAriaRole} applies, on a `role` attribute VALUE
 * rather than an element: lower-cased, the first token that is a recognised
 * ARIA role, else null (absent, empty, or no recognised token). For a role
 * string that was captured off the element — a snapshot row's `role`, the
 * `[role="…"]` hint of a semantic path — so it reads the same as the live
 * element would.
 */
export function ariaRoleFromAttr(value: string | null | undefined): string | null {
  const tokens = asciiFold(value ?? '').split(ASCII_WHITESPACE);
  return tokens.find((t) => ARIA_ROLES.has(t)) ?? null;
}

/**
 * ASCII whitespace as HTML and ARIA define it (tab, LF, FF, CR, space): the
 * separator of a role token list. Splitting on JS `\s` would also split on
 * NBSP or a vertical tab, which ARIA does not, and which CSS `[role~="x"]`
 * (the nomination selector, {@link explicitRoleSelector}) does not either.
 */
const ASCII_WHITESPACE = /[\t\n\f\r ]+/;

/**
 * Trimmed of ASCII whitespace and ASCII-lower-cased, as ARIA's role matching
 * is an ASCII case-insensitive match. A Unicode `toLowerCase` would also fold
 * the KELVIN SIGN to `k`, turning a non-role (`LIN\u212A`) into `link` and
 * disagreeing with CSS's ASCII-only `i` flag.
 */
function asciiFold(value: string): string {
  return asciiLower(value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, ''));
}

/**
 * ASCII-only lower-casing, as ARIA's role matching is an ASCII
 * case-insensitive match: `A`–`Z` fold, nothing else does. A Unicode
 * `toLowerCase` would also fold the KELVIN SIGN to `k`.
 */
export function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * The role a `role` attribute VALUE answers to when a caller QUERIES by role
 * (`withRole`, registry `find`, `SearchEngine` scoring, the find filter): the
 * first recognised token ({@link ariaRoleFromAttr}), else the value itself
 * trimmed and lower-cased — so an author's custom role (`role="x-custom"`)
 * stays matchable as written — else null (absent or blank). The site's own
 * implicit-role fallback, where it has one, goes after this.
 */
export function roleAttrForMatching(value: string | null | undefined): string | null {
  return ariaRoleFromAttr(value) ?? (asciiFold(value ?? '') || null);
}

/**
 * The role a caller REQUESTS on a role-query surface (`withRole`, registry
 * `find`, `SearchEngine` role scoring, the find filter), read by the SAME rule
 * as the element side ({@link roleAttrForMatching}): the first recognised
 * token, else the folded value, else null when blank or absent — a blank
 * request names no role, so it constrains nothing. One function on both sides
 * means a role a result REPORTS (the attribute as written, e.g.
 * `x-custom Button`) finds its own element again when passed back as a query.
 */
export function requestedRole(value: string | null | undefined): string | null {
  return roleAttrForMatching(value);
}

/** {@link roleAttrForMatching} on the element's live `role` attribute. */
export function roleForMatching(el: Element): string | null {
  return roleAttrForMatching(el.getAttribute?.('role') ?? null);
}

/**
 * Whether the element's EXPLICIT role ({@link explicitAriaRole}: the first
 * recognised token, any case) is one of `roles` (given lower-case). So
 * `role="Dialog"` and `role="x-custom dialog"` are a dialog, `role="button
 * dialog"` is a button and not a dialog. Implicit roles never count — a
 * `<dialog>` with no `role` answers false; the computed role, implicit ones
 * included, is `computeRoleSafe`. A null element answers false.
 */
export function hasExplicitAriaRole(el: Element | null | undefined, ...roles: string[]): boolean {
  if (!el) return false;
  const role = explicitAriaRole(el);
  return role !== null && roles.includes(role);
}

/**
 * A CSS selector that NOMINATES the elements whose explicit role may be one of
 * `roles`: `${compound}[role~="r" i]` per role, comma-joined, so a query
 * returns only elements whose `role` holds that token in any case rather than
 * every `[role]` element. It is a superset — `role="button dialog"` is
 * nominated for `dialog` though its role is button — so the caller still
 * decides with {@link hasExplicitAriaRole}; the selector only narrows the
 * candidates. `compound` (e.g. `[aria-modal="true"]`) is prefixed to every
 * part. `roles` are ARIA role literals (`a`–`z`); anything else throws. An
 * empty `roles` is the empty string, which a caller must not query alone.
 */
export function explicitRoleSelector(roles: readonly string[], compound = ''): string {
  // Built once per (roles, compound): the scans that use it run per mutation.
  const key = `${compound}\u0000${roles.join(' ')}`;
  const cached = ROLE_SELECTOR_CACHE.get(key);
  if (cached !== undefined) return cached;
  const selector = roles
    .map((role) => {
      if (!/^[a-z]+$/.test(role)) {
        throw new Error(`explicitRoleSelector: not an ARIA role literal: ${JSON.stringify(role)}`);
      }
      return `${compound}[role~="${role}" i]`;
    })
    .join(', ');
  ROLE_SELECTOR_CACHE.set(key, selector);
  return selector;
}

/** {@link explicitRoleSelector}'s results; the (roles, compound) keys come from code, so it stays small. */
const ROLE_SELECTOR_CACHE = new Map<string, string>();

/** The nearest of `el` and its ancestors that `pred` accepts, else null. */
export function closestWhere(
  el: Element | null | undefined,
  pred: (e: Element) => boolean
): Element | null {
  for (let p = el ?? null; p; p = p.parentElement) if (pred(p)) return p;
  return null;
}

/**
 * The nearest of `el` and its ancestors whose explicit role is one of `roles`
 * ({@link hasExplicitAriaRole}) — `Element.closest('[role="x"]')` with ARIA's
 * token rule instead of an exact, case-sensitive attribute match. Includes
 * `el` itself, as `closest` does; pass `el.parentElement` for ancestors only.
 */
export function closestWithExplicitRole(
  el: Element | null | undefined,
  ...roles: string[]
): Element | null {
  return closestWhere(el, (e) => hasExplicitAriaRole(e, ...roles));
}
