/**
 * ONE implementation of "select a value on a custom combobox".
 *
 * ## Why this module exists
 *
 * There are two action paths into this package and they used to disagree about
 * the same element:
 *
 * - `control/action-executor.ts` (`performSelect`) routed a `role="combobox"` /
 *   `aria-expanded` element to a combobox implementation.
 * - `react/commandHandlers.ts` — the path the relay's
 *   `POST /control/element/<id>/action` actually reaches — handled
 *   `HTMLSelectElement` ONLY, and answered `Cannot select on BUTTON`.
 *
 * Meanwhile `serializeRegisteredElement` reports that same node as
 * `role: "combobox", tagName: "button"`. So the payload advertised a contract
 * one action path honoured and the other refused, and a driver could not tell
 * from the element which answer it would get. A verification instrument whose
 * own surfaces disagree cannot be used to decide anything.
 *
 * Both paths now call {@link comboboxSelect}. Copying it a third time would
 * rebuild exactly the divergence this closes.
 *
 * ## Why the outcome is a value, not a resolved promise
 *
 * The previous implementation `console.warn`ed and RESOLVED when the dropdown
 * never opened or the option was not there, so the caller reported
 * `success: true` over a no-op — a false green
 * [`ux-priorities` `a-status-signal-must-observe-the-state-it-names`]. Every
 * dead end is now a typed {@link ComboboxSelectOutcome} the caller must handle.
 *
 * Plan: 2026-09-06-ui-bridge-element-metadata-is-stale-and-misdeclared
 */

import { readAriaLabelAttr } from '../core/a11y';
import { explicitRoleSelector, hasExplicitAriaRole } from '../core/aria-role';
import { queryByNonRoleOrRole } from '../core/interactive';
import { opensListbox } from '../core/element-kind';
import type { AutocompleteAction, SelectAction } from './types';
import { sdkDispatch } from '../core/sdk-dispatch';
import { applyValueMutation } from './value-mutation';

/** Why a combobox select could not be completed. */
export type ComboboxSelectFailure =
  /** No `value` was supplied — nothing to look for. */
  | 'no-value'
  /** The trigger was actuated but no listbox/dropdown ever appeared. */
  | 'dropdown-not-found'
  /** The dropdown opened but carried no option matching the requested value. */
  | 'option-not-found';

/** The result of driving a custom combobox. Never silently successful. */
export type ComboboxSelectOutcome =
  | { ok: true; matchedText: string }
  | { ok: false; reason: ComboboxSelectFailure; message: string };

/** How many animation-frame-spaced attempts to give an async dropdown. */
const MAX_DROPDOWN_ATTEMPTS = 5;
/** Gap between dropdown lookups, in ms. */
const DROPDOWN_ATTEMPT_INTERVAL_MS = 50;

/**
 * Does this node present itself as a combobox?
 *
 * Deliberately the ATTRIBUTES (`role="combobox"` / `aria-haspopup="listbox"`,
 * the role read by ARIA's token rule — any case, first recognised token), not
 * the computed ARIA role: this predicate has to agree with what a page
 * author actually wrote. It is `core/element-kind`'s {@link opensListbox}, the
 * predicate `select` is advertised from, so the two cannot drift. A bare
 * `aria-expanded` no longer qualifies: accordion and disclosure triggers carry
 * it, and `select` on one clicked it open and reported success.
 */
export function isComboboxLike(element: HTMLElement): boolean {
  return opensListbox(element);
}

/**
 * Actuate a combobox trigger the way a real user does.
 *
 * A bare `element.click()` — which this implementation used to issue — fires
 * only the synthetic `click` MouseEvent. Radix, Headless UI and most other
 * headless-select libraries open on `pointerdown` and never see `click` for
 * their open logic, so the trigger stayed shut and the retry loop then timed
 * out looking for a dropdown that was never asked to appear.
 */
function actuateTrigger(element: HTMLElement): void {
  const rect =
    typeof element.getBoundingClientRect === 'function'
      ? element.getBoundingClientRect()
      : ({ left: 0, top: 0, width: 0, height: 0 } as DOMRect);
  const clientX = rect.left + rect.width / 2;
  const clientY = rect.top + rect.height / 2;

  const make = (type: string, buttons: number): Event => {
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      button: 0,
      buttons,
      clientX,
      clientY,
    };
    // jsdom below a certain version has no PointerEvent constructor. Falling
    // back to MouseEvent keeps the sequence dispatchable there; pointer-only
    // handlers simply do not fire, which is a limitation of the environment
    // rather than a silent difference in this code.
    if (typeof PointerEvent === 'function') {
      return new PointerEvent(type, { ...init, pointerType: 'mouse', isPrimary: true });
    }
    return new MouseEvent(type, init);
  };

  element.dispatchEvent(make('pointerdown', 1));
  element.dispatchEvent(
    new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
  );
  element.dispatchEvent(make('pointerup', 0));
  element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
  sdkDispatch(() => element.click());
}

/**
 * The elements under `root` matching `selector` that `keep` accepts, in
 * document order. Roles are never matched with a `[role="x"]` selector here (an
 * exact, case-sensitive string): a site nominates by role token
 * (`explicitRoleSelector`) and keeps the ones whose explicit role is right by
 * `hasExplicitAriaRole` (ARIA's token rule).
 */
function queryWhere(root: ParentNode, selector: string, keep: (e: Element) => boolean): Element[] {
  return Array.from(root.querySelectorAll(selector)).filter(keep);
}

/**
 * Whether `el` sits INSIDE an element matching `ancestorSelector` (a proper
 * ancestor, as a CSS descendant combinator `A B` requires).
 */
function isInside(el: Element, ancestorSelector: string): boolean {
  return el.parentElement?.closest(ancestorSelector) != null;
}

/** A `role="listbox"` (ARIA's token rule) inside an element matching `ancestorSelector`. */
function isListboxInside(ancestorSelector: string): (e: Element) => boolean {
  return (e) => hasExplicitAriaRole(e, 'listbox') && isInside(e, ancestorSelector);
}

/**
 * Find the open dropdown/listbox associated with a trigger.
 * Supports: ARIA listbox, Radix, MUI, Select2, Ant Design, Headless UI.
 * A listbox / menu role is read by ARIA's token rule (`role="Listbox"`,
 * `role="x-custom listbox"`), never by an exact `[role="listbox"]` match.
 */
export function findOpenDropdown(trigger: HTMLElement): Element | null {
  // 1. ARIA listbox via aria-controls/aria-owns
  const listboxId = trigger.getAttribute('aria-controls') || trigger.getAttribute('aria-owns');
  if (listboxId) {
    const el = document.getElementById(listboxId);
    if (el) return el;
  }

  // 2. Radix / shadcn popper
  const radixListbox = queryWhere(
    document,
    explicitRoleSelector(['listbox']),
    isListboxInside('[data-radix-popper-content-wrapper], [data-state="open"]')
  )[0];
  if (radixListbox) return radixListbox;

  // 3. Generic ARIA listbox
  const ariaListbox = queryByNonRoleOrRole(document, '', ['listbox'])[0];
  if (ariaListbox) return ariaListbox;

  // 4. MUI Select (renders a popover with role="presentation" containing <ul role="listbox">)
  const muiListbox = queryWhere(
    document,
    `.MuiMenu-list, ${explicitRoleSelector(['listbox'])}`,
    (e) => e.matches('.MuiMenu-list') || isListboxInside('.MuiPopover-root, .MuiPopper-root')(e)
  )[0];
  if (muiListbox) return muiListbox;

  // 5. Select2 (jQuery-based, renders .select2-results__options)
  const select2Dropdown = document.querySelector(
    '.select2-container--open .select2-results__options'
  );
  if (select2Dropdown) return select2Dropdown;

  // 6. Ant Design (renders .ant-select-dropdown with .ant-select-item)
  const antDropdown = document.querySelector(
    '.ant-select-dropdown:not(.ant-select-dropdown-hidden)'
  );
  if (antDropdown) return antDropdown;

  // 7. Headless UI listbox
  const headlessListbox = queryWhere(
    document,
    explicitRoleSelector(['listbox']),
    isListboxInside('[data-headlessui-state~="open"]')
  )[0];
  if (headlessListbox) return headlessListbox;

  // 8. Generic open dropdown (last resort): an open `role="menu"` or a shown
  // Bootstrap `.dropdown-menu`, whichever comes first in document order
  return (
    queryWhere(
      document,
      `${explicitRoleSelector(['menu'], '[data-state="open"]')}, .dropdown-menu.show`,
      (e) => e.matches('.dropdown-menu.show') || hasExplicitAriaRole(e, 'menu')
    )[0] ?? null
  );
}

/**
 * Find a matching option element within a dropdown container.
 * Handles various option patterns across frameworks.
 */
export function findDropdownOption(
  dropdown: Element,
  targetValue: string,
  byLabel?: boolean
): HTMLElement | null {
  const targetLower = targetValue.toLowerCase();

  const all = (selector: string) => (d: Element) => Array.from(d.querySelectorAll(selector));
  const optionFinders: ReadonlyArray<(d: Element) => Element[]> = [
    (d) => queryByNonRoleOrRole(d, '', ['option']), // ARIA standard (Headless UI's options included)
    all('.ant-select-item-option'), // Ant Design
    all('.select2-results__option'), // Select2
    all('.MuiMenuItem-root'), // MUI
    all('li[data-value]'), // Generic data-value
  ];

  for (const find of optionFinders) {
    const candidates = find(dropdown) as HTMLElement[];
    if (candidates.length === 0) continue;

    for (const opt of candidates) {
      const optDataValue = opt.getAttribute('data-value') ?? '';
      const optText = opt.textContent?.trim() ?? '';

      // Match by data-value, text content, or aria-label
      if (byLabel || !optDataValue) {
        if (optText === targetValue || optText.toLowerCase() === targetLower) {
          return opt;
        }
      } else {
        if (optDataValue === targetValue || optDataValue.toLowerCase() === targetLower) {
          return opt;
        }
      }

      const ariaLabel = readAriaLabelAttr(opt);
      if (ariaLabel && ariaLabel.toLowerCase() === targetLower) {
        return opt;
      }
    }
  }

  return null;
}

/**
 * Drive a custom combobox: actuate the trigger, wait for the listbox, click the
 * matching option. Resolves to a typed outcome — never to an unqualified
 * success.
 */
export function comboboxSelect(
  element: HTMLElement,
  options?: SelectAction
): Promise<ComboboxSelectOutcome> {
  const targetValue = Array.isArray(options?.value) ? options.value[0] : options?.value;
  if (!targetValue) {
    return Promise.resolve({
      ok: false,
      reason: 'no-value',
      message: "select on a combobox requires a 'value' parameter (the option to choose).",
    });
  }

  actuateTrigger(element);

  return new Promise<ComboboxSelectOutcome>((resolve) => {
    let attempts = 0;

    const tryFindOption = (): void => {
      attempts++;
      const dropdown = findOpenDropdown(element);

      if (!dropdown && attempts < MAX_DROPDOWN_ATTEMPTS) {
        setTimeout(tryFindOption, DROPDOWN_ATTEMPT_INTERVAL_MS);
        return;
      }

      if (!dropdown) {
        resolve({
          ok: false,
          reason: 'dropdown-not-found',
          message:
            `The combobox trigger was actuated but no listbox appeared within ` +
            `${MAX_DROPDOWN_ATTEMPTS} attempts, so "${targetValue}" was never offered. ` +
            `The control did not open — this is not a completed selection.`,
        });
        return;
      }

      const matched = findDropdownOption(dropdown, targetValue, options?.byLabel);
      if (!matched) {
        resolve({
          ok: false,
          reason: 'option-not-found',
          message: `The combobox opened but carries no option matching "${targetValue}".`,
        });
        return;
      }

      sdkDispatch(() => matched.click());
      resolve({ ok: true, matchedText: matched.textContent?.trim() ?? targetValue });
    };

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(tryFindOption);
    } else {
      setTimeout(tryFindOption, 0);
    }
  });
}

/** Gap between suggestion-popup lookups while an autocomplete waits, in ms. */
const SUGGESTION_POLL_INTERVAL_MS = 100;

/**
 * ONE implementation of `autocomplete`, for both dispatchers: type the search
 * text into the field, wait for the suggestion popup, and click the suggestion
 * matching `selectValue` (else the search text itself). The popup is found the
 * way a combobox's is ({@link findOpenDropdown}).
 *
 * The caller has already checked the field is a text field and that
 * `searchText` is present. Never silently successful: a popup that never
 * offers the value is a typed failure, as for {@link comboboxSelect}.
 */
export async function autocompleteSelect(
  field: HTMLInputElement | HTMLTextAreaElement,
  options: Pick<AutocompleteAction, 'searchText' | 'suggestionTimeout' | 'clear'> & {
    selectValue?: string;
  }
): Promise<{ ok: true } | { ok: false; message: string }> {
  const timeout = options.suggestionTimeout ?? 2000;
  const selectValue = options.selectValue || options.searchText;

  if (options.clear !== false) {
    applyValueMutation(field, { value: '', mode: 'clear', blur: false });
  }
  applyValueMutation(field, { value: options.searchText, mode: 'append', blur: false });

  const startTime = Date.now();
  while (Date.now() - startTime < timeout) {
    await new Promise((r) => setTimeout(r, SUGGESTION_POLL_INTERVAL_MS));
    const dropdown = findOpenDropdown(field);
    if (!dropdown) continue;
    const match = findDropdownOption(dropdown, selectValue);
    if (match) {
      sdkDispatch(() => match.click());
      return { ok: true };
    }
  }
  return {
    ok: false,
    message: `Autocomplete: no matching suggestion for "${selectValue}" within ${timeout}ms`,
  };
}
