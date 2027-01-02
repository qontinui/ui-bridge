/**
 * Form Fill Utility
 *
 * Standalone function to fill multiple form fields atomically.
 * Works directly with the DOM, dispatching proper events so that
 * frameworks (React, Vue, Angular) detect the changes.
 */

import type { FillResult, FillFieldResult } from '../core/types';
import { findElementByIdentifier } from '../core/element-identifier';
import { sdkDispatch } from '../core/sdk-dispatch';
import { applyValueMutation } from './value-mutation';

/**
 * Options for fillFormFields
 */
export interface FillFormFieldsOptions {
  /** Whether to trigger validation after filling (default: true) */
  triggerValidation?: boolean;
  /** Whether to clear existing values first (default: true) */
  clearFirst?: boolean;
}

/**
 * Fill multiple form fields atomically.
 *
 * For each field entry, finds the element by ID (HTML id, data-testid, or
 * CSS selector) and sets the value based on element type:
 * - `<input type="checkbox/radio">`: sets `.checked` for boolean values
 * - `<select>`: sets `.value` or selected options for string[] values
 * - `<select multiple>`: sets multiple selected options for string[] values
 * - `<input>/<textarea>`: sets `.value` for string values
 *
 * Dispatches proper events (focus, input, change, blur) so that framework
 * state management (React, Vue, Angular) detects the changes.
 *
 * @param fields - Map of element ID (or CSS selector) to value
 * @param options - Optional configuration for validation and clearing
 * @returns Result summary with per-field status
 */
export function fillFormFields(
  fields: Record<string, string | boolean | string[]>,
  options?: FillFormFieldsOptions
): FillResult {
  const results: Record<string, FillFieldResult> = {};
  let filledCount = 0;
  let errorCount = 0;

  const triggerValidation = options?.triggerValidation !== false;
  const clearFirst = options?.clearFirst !== false;

  for (const [fieldId, value] of Object.entries(fields)) {
    try {
      // Resolve element: try findElementByIdentifier (handles id, data-testid, etc.)
      // then fall back to querySelector
      let element: HTMLElement | SVGElement | null = findElementByIdentifier(fieldId);
      if (!element && typeof document !== 'undefined') {
        try {
          element = document.querySelector<HTMLElement>(fieldId);
        } catch {
          // Invalid selector — ignore
        }
      }

      if (!element) {
        results[fieldId] = { success: false, error: `Element not found: ${fieldId}` };
        errorCount++;
        continue;
      }

      // Fill based on element type and value type
      fillSingleField(element, value, clearFirst);

      // Trigger validation if requested
      let validationError: string | undefined;
      if (triggerValidation && 'reportValidity' in element) {
        const isValid = (element as HTMLInputElement).reportValidity();
        if (!isValid) {
          validationError = (element as HTMLInputElement).validationMessage || 'Validation failed';
        }
      }

      results[fieldId] = { success: true, validationError };
      filledCount++;
    } catch (err) {
      results[fieldId] = {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
      errorCount++;
    }
  }

  return {
    success: errorCount === 0,
    filledCount,
    errorCount,
    fields: results,
  };
}

/**
 * Fill a single form field with the given value, dispatching proper events.
 *
 * Handles checkboxes, radios, selects (single and multi), inputs, and textareas.
 * Dispatches proper focus/input/change/blur events so framework state management
 * (React, Vue, Angular) detects the changes.
 */
export function fillSingleField(
  element: HTMLElement | SVGElement,
  value: string | boolean | string[],
  // fill always replaces the full value, so the clear-first flag is a no-op for
  // the input/textarea branch and unused by the checkbox/radio/select branches.
  // Kept in the signature for call-site stability; prefixed `_` to satisfy lint.
  _clearFirst: boolean
): void {
  if (isCheckable(element)) {
    const checked = checkedStateFor(element, value);
    if (element.checked !== checked) {
      element.focus();
      // React reads a checkbox or radio from its click, so press it where a
      // press reaches the asked state: a press never unticks a radio, and a
      // disabled control takes none.
      if (!element.matches(':disabled') && (checked || element.type === 'checkbox')) {
        sdkDispatch(() => element.click());
        element.blur();
        if (element.checked !== checked) {
          throw new Error(
            `The page did not let the ${element.type} be ${checked ? '' : 'un'}ticked`
          );
        }
        return;
      }
      element.checked = checked;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      element.blur();
    }
    return;
  }

  // Handle select elements
  if (element instanceof HTMLSelectElement) {
    const wanted = Array.isArray(value) ? value : [String(value)];
    const offered = new Set(Array.from(element.options, (option) => option.value));
    const unknown = wanted.filter((v) => !offered.has(v));
    if (unknown.length > 0) {
      throw new Error(`No option has the value ${unknown.map((v) => `"${v}"`).join(', ')}`);
    }
    element.focus();

    if (element.multiple && Array.isArray(value)) {
      // Multi-select: set selected state on matching options
      for (const option of element.options) {
        option.selected = value.includes(option.value);
      }
    } else {
      // Single select
      const strValue = Array.isArray(value) ? value[0] : String(value);
      element.value = strValue;
    }

    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    element.blur();
    return;
  }

  // Handle input and textarea elements with string values.
  // fill's contract sets the full value (it does not append), so this is always
  // a replace — route through the shared helper. `blur: true` preserves fill's
  // focus → input → change → blur lifecycle.
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    applyValueMutation(element, { value: String(value), mode: 'replace', blur: true });
    return;
  }

  throw new Error(`Unsupported element type for fill: ${element.tagName.toLowerCase()}`);
}

function isCheckable(element: Element): element is HTMLInputElement {
  return (
    element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio')
  );
}

/**
 * The ticked state `value` asks of a checkbox or radio: a boolean (or its
 * spelling), or the control's own value, which ticks it.
 */
function checkedStateFor(element: HTMLInputElement, value: string | boolean | string[]): boolean {
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    if (value.every((v) => v === element.value)) return value.length > 0;
  } else {
    if (value === element.value || value === 'true') return true;
    if (value === 'false') return false;
  }
  throw new Error(
    `The ${element.type} takes true, false or its own value, not ${JSON.stringify(value)}`
  );
}

/**
 * Fill the control(s) one field of a form consists of: a single control, the
 * radio that has the value, or the boxes of a checkbox group whose values are
 * listed. Returns the control that holds the field's validity.
 */
export function fillControls(
  controls: Array<HTMLElement | SVGElement>,
  value: string | boolean | string[]
): HTMLElement | SVGElement {
  // A hidden input beside a box of the same name is the value sent when the box
  // is not ticked; the field the user fills is the box.
  const visible = controls.filter((c) => !(c instanceof HTMLInputElement && c.type === 'hidden'));
  const [first, ...rest] = visible.length > 0 ? visible : controls;
  if (rest.length === 0 || !isCheckable(first)) {
    fillSingleField(first, value, true);
    return first;
  }

  const group = visible.filter(isCheckable);
  const wanted = Array.isArray(value) ? value : [String(value)];
  const unknown = wanted.filter((v) => !group.some((box) => box.value === v));
  if (unknown.length > 0 || (first.type === 'radio' && wanted.length !== 1)) {
    throw new Error(`The ${first.type} group has no choice ${JSON.stringify(value)}`);
  }
  for (const box of group) {
    const chosen = wanted.includes(box.value);
    // A radio is released by the choice of another, and one value given alone
    // ticks its box without clearing the rest.
    if (chosen || (box.type === 'checkbox' && Array.isArray(value))) {
      fillSingleField(box, chosen, true);
    }
  }
  return first;
}
