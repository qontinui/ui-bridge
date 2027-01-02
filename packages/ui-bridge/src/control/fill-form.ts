/**
 * Form Fill Utility
 *
 * Standalone function to fill multiple form fields atomically.
 * Works directly with the DOM, dispatching proper events so that
 * frameworks (React, Vue, Angular) detect the changes.
 */

import type { FillResult, FillFieldResult, RegisteredElement } from '../core/types';
import type { FillFormRequest } from './types';
import { formIds, type FormControl } from '../ai/form-diff';
import { findElementByIdentifier } from '../core/element-identifier';
import { isGeometryElement } from '../core/geometry-element';
import { mapInternalErrorCode } from '../diagnostics';
import { scrubContent } from '../core/redaction';
import { cssStringBody } from '../core/selector-literals';
import { sdkDispatch } from '../core/sdk-dispatch';
import { applyValueMutation } from './value-mutation';

/**
 * Options for fillFormFields
 */
export interface FillFormFieldsOptions {
  /** Whether to trigger validation after filling (default: true) */
  triggerValidation?: boolean;
  /** Whether a text field is cleared before it is filled (default: true) */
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

      results[fieldId] = fillAndValidate([element], value, { triggerValidation, clearFirst });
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
 *
 * `clearFirst: false` adds the value to what a textarea or a text, search, URL,
 * telephone, email or password input holds. Any other control holds one value,
 * which the new one replaces either way.
 */
export function fillSingleField(
  element: HTMLElement | SVGElement,
  value: string | boolean | string[],
  clearFirst: boolean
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
    if (!element.multiple && wanted.length !== 1) {
      throw new Error(`The select takes one value, not ${JSON.stringify(value)}`);
    }
    element.focus();

    if (element.multiple && Array.isArray(value)) {
      // Multi-select: set selected state on matching options
      for (const option of element.options) {
        option.selected = value.includes(option.value);
      }
    } else {
      // Single select
      element.value = wanted[0];
    }

    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    element.blur();
    return;
  }

  // Text inputs and textareas go through the shared value helper (the native
  // setter, so React sees the change), with fill's focus → input → change →
  // blur lifecycle. The value replaces what the field holds, unless the caller
  // asked to keep it and the field holds free text.
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    if (Array.isArray(value)) {
      throw new Error(`The field takes one text, not ${JSON.stringify(value)}`);
    }
    const mode = clearFirst || !holdsFreeText(element) ? 'replace' : 'append';
    applyValueMutation(element, { value: String(value), mode, blur: true });
    return;
  }

  throw new Error(`Unsupported element type for fill: ${element.tagName.toLowerCase()}`);
}

/** The input types whose value is free text, which more text can be added to. */
const FREE_TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password']);

function holdsFreeText(element: HTMLInputElement | HTMLTextAreaElement): boolean {
  return element instanceof HTMLTextAreaElement || FREE_TEXT_INPUT_TYPES.has(element.type);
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
  value: string | boolean | string[],
  clearFirst = true
): HTMLElement | SVGElement {
  // A hidden input beside a box of the same name is the value sent when the box
  // is not ticked; the field the user fills is the box.
  const visible = controls.filter((c) => !(c instanceof HTMLInputElement && c.type === 'hidden'));
  const [first, ...rest] = visible.length > 0 ? visible : controls;
  if (rest.length === 0 || !isCheckable(first)) {
    fillSingleField(first, value, clearFirst);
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

/** {@link fillControls}, then the field's validation message, unless not asked for. */
function fillAndValidate(
  controls: Array<HTMLElement | SVGElement>,
  value: string | boolean | string[],
  { triggerValidation, clearFirst }: Required<FillFormFieldsOptions>
): FillFieldResult {
  const control = fillControls(controls, value, clearFirst);
  let validationError: string | undefined;
  if (triggerValidation && 'reportValidity' in control) {
    const field = control as HTMLInputElement;
    if (!field.reportValidity()) {
      // A page's own message can quote what the field holds.
      validationError = scrubContent(field.validationMessage || 'Validation failed', field);
    }
  }
  return { success: true, validationError };
}

/** The form `formId` names: by its id, or by the id a form snapshot gives it. */
export function findFormById(formId: string): HTMLFormElement | undefined {
  const byId = document.getElementById(formId);
  if (byId instanceof HTMLFormElement) return byId;
  const forms = Array.from(document.querySelectorAll('form'));
  return forms[formIds(forms).indexOf(formId)];
}

/** The control(s) of the field `key` names, inside `form` when one is given. */
function controlsOfField(
  key: string,
  value: string | boolean | string[],
  form: HTMLFormElement | undefined,
  registered: RegisteredElement | undefined
): Array<HTMLElement | SVGElement> {
  // A geometry element has no form field: its `element` is a host canvas, and
  // filling that would type into the canvas.
  if (isGeometryElement(registered)) {
    throw new Error(
      `Element ${key} is a geometry element (a 3D entity drawn in a canvas) and has no form field to fill`
    );
  }
  const inForm = (el: Element) => !form || form.contains(el);
  const node = registered?.element;
  const own = node?.isConnected && inForm(node) ? node : undefined;
  // A registered radio or box whose name is the key stands for its whole group,
  // unless a boolean sets it alone.
  const standsForGroup = own && isCheckable(own) && own.name === key && typeof value !== 'boolean';
  if (own && !standsForGroup) return [own];

  // The rest of a group is in the same root as the registered control, which can
  // be a shadow root. A connected element's root is a document or a shadow root.
  const ownRoot = own?.getRootNode() as Document | ShadowRoot | undefined;
  const scope = form ?? ownRoot ?? document.querySelector('form') ?? document;
  const byName = scope.querySelectorAll<FormControl>(
    ['input', 'select', 'textarea'].map((tag) => `${tag}[name="${cssStringBody(key)}"]`).join(', ')
  );
  // A group is the controls of one form: another form's, or those of none, are
  // other fields.
  if (own) return Array.from(byName).filter((control) => control.form === own.form);
  if (byName.length > 0) return Array.from(byName);
  const found = findElementByIdentifier(key, form ?? document);
  return found && inForm(found) ? [found] : [];
}

/**
 * Fill the fields a request names. A key is a registered id, else the name of a
 * field of the form (the first form of the page when `form` is not given), else
 * any other identifier of an element.
 */
export function fillRequestedFields(
  request: FillFormRequest,
  form: HTMLFormElement | undefined,
  registeredElement: (id: string) => RegisteredElement | undefined
): FillResult {
  const fields: Record<string, FillFieldResult> = {};
  for (const [key, value] of Object.entries(request.fields)) {
    try {
      const controls = controlsOfField(key, value, form, registeredElement(key));
      if (controls.length === 0) throw new Error(`Field not found: ${key}`);
      fields[key] = fillAndValidate(controls, value, {
        triggerValidation: request.triggerValidation !== false,
        clearFirst: request.clearFirst !== false,
      });
    } catch (err) {
      fields[key] = { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  const errorCount = Object.values(fields).filter((field) => !field.success).length;
  return {
    success: errorCount === 0,
    filledCount: Object.keys(fields).length - errorCount,
    errorCount,
    fields,
  };
}

/** A result with failed fields, as the failure a door answers: it names each of them. */
export function fillFailure(result: FillResult): FillResult & { error: string; code: string } {
  const failed = Object.entries(result.fields).filter(([, field]) => !field.success);
  return {
    ...result,
    error: `Fields not filled: ${failed.map(([key, f]) => `${key} (${f.error})`).join('; ')}`,
    code: mapInternalErrorCode('COMMAND_FAILED'),
  };
}
