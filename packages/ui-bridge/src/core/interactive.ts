/**
 * The ONE interactive-element definition, and the generic "non-role selector OR
 * explicit role" query and match every `button, a, [role="button"]`-shaped
 * site is built from.
 *
 * A role is never matched with a `[role="x"]` selector here: that is an exact,
 * case-sensitive string match, so `role="Button"` and `role="x-custom button"`
 * (both a button under ARIA's role rule) were missed. Roles are decided by
 * `hasExplicitAriaRole` (`core/aria-role`) instead — the first recognised token,
 * any case. The query is ONE `querySelectorAll` of the non-role part plus each
 * role's token nomination (`[role~="r" i]`, {@link explicitRoleSelector}: a
 * superset of what the role rule keeps), and its results are filtered by the
 * predicate, so document order holds and no element is returned twice. A
 * non-role match is kept whatever its `role` says, so `<button
 * role="x-custom">` is not dropped.
 *
 * The role and non-role sets below are the majority of the copies this
 * replaces: `react/useAutoRegister.ts` (`INTERACTIVE_SELECTORS`,
 * `INTERACTIVE_CLOSEST_SELECTOR`), `server/dom-fallback.ts`,
 * `render-log/dom-capture.ts`, `control/action-executor.ts`
 * (`EXECUTOR_SCAN_SELECTORS`), the `native/core/registry.ts` under-registration
 * counter, and the `isInteractiveElement` checks in
 * `react/content-discovery.ts` and `react/media-discovery.ts`. A site whose set
 * genuinely differs passes its own lists to {@link queryByNonRoleOrRole} /
 * {@link matchesNonRoleOrRole}.
 */

import { explicitRoleSelector, hasExplicitAriaRole } from './aria-role';

/**
 * The non-role part of the interactive definition, one selector per entry: the
 * list `render-log/dom-capture.ts` and `control/action-executor.ts` hold
 * verbatim and `server/dom-fallback.ts` holds as a subset.
 */
export const INTERACTIVE_NON_ROLE_SELECTORS: readonly string[] = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  '[onclick]',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
  '[data-ui-element]',
  '[data-testid]',
];

/** {@link INTERACTIVE_NON_ROLE_SELECTORS} as one selector list. */
export const INTERACTIVE_NON_ROLE_SELECTOR = INTERACTIVE_NON_ROLE_SELECTORS.join(', ');

/**
 * The explicit roles that make an element interactive (lower-case ARIA role
 * tokens): the widget roles the DOM fallback scan (`server/dom-fallback.ts`)
 * and content discovery's interactive exclusion enumerate. Every other copy's
 * set is a subset of it, except the auto-register scan's, which adds
 * `tablist` and `status`.
 */
export const INTERACTIVE_ROLES: readonly string[] = [
  'button',
  'link',
  'checkbox',
  'radio',
  'menuitem',
  'tab',
  'switch',
  'slider',
  'spinbutton',
  'combobox',
  'listbox',
  'option',
  'textbox',
];

/**
 * The seven "core" interactive roles: the role set of the scans that do not
 * enumerate the widget roles — `render-log/dom-capture.ts` (`isInteractive`),
 * `control/action-executor.ts` (`find()`'s DOM scan) and
 * `react/media-discovery.ts`'s interactive check. A subset of
 * {@link INTERACTIVE_ROLES}.
 */
export const INTERACTIVE_CORE_ROLES: readonly string[] = [
  'button',
  'link',
  'checkbox',
  'radio',
  'menuitem',
  'tab',
  'switch',
];

/**
 * The non-role part of the NESTING check (`react/useAutoRegister.ts`
 * `findParentInteractive`): an element inside one of these is a child of an
 * interactive element.
 */
export const INTERACTIVE_CLOSEST_NON_ROLE_SELECTOR = 'a[href], button';

/**
 * The roles of the nesting check — narrower than {@link INTERACTIVE_ROLES}:
 * a checkbox or radio, or a non-clickable widget, does not own the elements
 * inside it.
 */
export const INTERACTIVE_CLOSEST_ROLES: readonly string[] = [
  'button',
  'tab',
  'menuitem',
  'link',
  'option',
  'switch',
];

/**
 * Whether `el` matches `nonRoleSelector` (an empty string matches nothing) or
 * has an explicit role in `roles` (`hasExplicitAriaRole`: first recognised
 * token, any case).
 */
export function matchesNonRoleOrRole(
  el: Element,
  nonRoleSelector: string,
  roles: readonly string[]
): boolean {
  return (
    (nonRoleSelector !== '' && el.matches(nonRoleSelector)) || hasExplicitAriaRole(el, ...roles)
  );
}

/**
 * Every descendant of `root` that {@link matchesNonRoleOrRole}, in document
 * order and without duplicates: one `querySelectorAll` of the non-role part
 * plus each role's token nomination ({@link explicitRoleSelector}: only
 * elements whose `role` holds one of `roles` as a token, any case, not every
 * `[role]` element), filtered by the predicate.
 */
export function queryByNonRoleOrRole(
  root: ParentNode,
  nonRoleSelector: string,
  roles: readonly string[]
): Element[] {
  const selector = [nonRoleSelector, explicitRoleSelector(roles)]
    .filter((part) => part !== '')
    .join(', ');
  if (selector === '') return [];
  // An element with no `role` attribute can only have been nominated by the
  // non-role part, so it is kept without re-matching that selector list.
  return Array.from(root.querySelectorAll(selector)).filter(
    (el) => !el.hasAttribute('role') || matchesNonRoleOrRole(el, nonRoleSelector, roles)
  );
}
