/**
 * Form Discovery
 *
 * Shared form discovery logic used by both the `/control/forms` endpoint
 * and `createSemanticSnapshot({ includeForms: true })`.
 *
 * Discovers all forms on the page (both explicit `<form>` elements and
 * implicit forms from orphaned inputs), analyses field state, validation
 * errors, dirty tracking, and constraints.
 */

import type { ElementState, GeometryReading } from '../core/types';
import { isGeometryRow } from '../core/geometry-element';
import type { FormState, FormFieldState, FormsResponse } from './types';
import { scanValidationErrors } from './validation-scanner';
import {
  verdictOf,
  scrubContentRequired,
  scrubValueRequired,
  scrubContent,
  scrubContentByVerdict,
  isContentRedacted,
  textExcludingBoundaries,
  REDACTED_VALUE,
} from '../core/redaction';
import { readAriaLabelAttr, readPlaceholderAttr } from '../core/a11y';

/**
 * A registered element with DOM access — the minimal shape both the
 * server handler and snapshot manager can provide.
 */
export interface FormDiscoveryElement {
  id: string;
  element: HTMLElement | SVGElement;
  type: string;
  label?: string;
  getState: () => ElementState;
  /**
   * The reader of a geometry-backed row (`RegisteredElement.geometry`). Such a
   * row has no DOM node of its own: its `element` is the host it is drawn in,
   * so {@link discoverForms} skips it.
   */
  geometry?: () => GeometryReading;
}

/**
 * Discover all forms on the page and return a `FormsResponse`.
 *
 * This is the single source of truth for form discovery — the
 * `/control/forms` handler and the semantic snapshot both delegate here.
 *
 * Geometry-backed rows (a 3D entity drawn in a canvas) are skipped before any
 * read: form discovery is a view over DOM form semantics (containment,
 * attributes, values), and such a row's `element` is its host, shared by every
 * entity drawn there, so each of those reads would answer for the host. The
 * rows stay in the element snapshot and in `find`.
 */
export function discoverForms(elements: FormDiscoveryElement[]): FormsResponse {
  elements = elements.filter((el) => !isGeometryRow(el));

  // Scan for validation errors using DOM heuristics
  const validationErrors = scanValidationErrors(
    elements.map((el) => ({ id: el.id, element: el.element }))
  );
  const errorsByField = new Map(validationErrors.map((e) => [e.fieldId, e]));

  // Build form-centric view
  const formElements = elements.filter((el) => el.type === 'form');
  const inputTypes = new Set([
    'input',
    'textarea',
    'select',
    'checkbox',
    'radio',
    'textbox',
    'combobox',
    'switch',
    'slider',
    'listbox',
  ]);
  const allInputs = elements.filter((el) => inputTypes.has(el.type));

  const forms: FormState[] = [];

  if (formElements.length > 0) {
    // Analyze each <form> element
    for (const formEl of formElements) {
      const formDom = formEl.element;
      // Find inputs inside this form
      const formInputs = allInputs.filter((input) => formDom.contains(input.element));
      const fields = buildFormFields(formInputs, errorsByField);

      // Find submit button
      const submitButton = elements.find(
        (el) =>
          el.type === 'button' &&
          formDom.contains(el.element) &&
          (el.element.getAttribute('type') === 'submit' ||
            el.element.textContent?.toLowerCase().match(/submit|save|send|continue|sign in|log in/))
      );

      forms.push({
        id: formEl.id,
        name: scrubContent(formEl.label || formDom.getAttribute('name') || undefined, formDom),
        purpose: inferFormPurpose(formInputs),
        fields,
        isValid: fields.every((f) => f.valid),
        submitButton: submitButton?.id,
        isDirty: fields.some((f) => f.isDirty),
      });
    }
  }

  // Check for implicit form (inputs not inside any <form>)
  const inputsInForms = new Set(
    formElements.flatMap((f) =>
      allInputs.filter((i) => f.element.contains(i.element)).map((i) => i.id)
    )
  );
  const orphanInputs = allInputs.filter((i) => !inputsInForms.has(i.id));

  if (orphanInputs.length > 0) {
    const fields = buildFormFields(orphanInputs, errorsByField);
    const submitButton = elements.find(
      (el) =>
        el.type === 'button' &&
        !formElements.some((f) => f.element.contains(el.element)) &&
        el.element.textContent?.toLowerCase().match(/submit|save|send|continue|sign in|log in/)
    );

    forms.push({
      id: 'implicit-form',
      purpose: inferFormPurpose(orphanInputs),
      fields,
      isValid: fields.every((f) => f.valid),
      submitButton: submitButton?.id,
      isDirty: fields.some((f) => f.isDirty),
    });
  }

  // Generate summary
  const totalFields = forms.reduce((sum, f) => sum + f.fields.length, 0);
  const totalErrors = forms.reduce((sum, f) => sum + f.fields.filter((ff) => !ff.valid).length, 0);
  const filledFields = forms.reduce(
    (sum, f) => sum + f.fields.filter((ff) => ff.value !== '' || ff.checked).length,
    0
  );
  const summaryParts = [`${forms.length} form(s), ${totalFields} field(s)`];
  if (filledFields > 0) summaryParts.push(`${filledFields} filled`);
  if (totalErrors > 0) summaryParts.push(`${totalErrors} error(s)`);

  return {
    forms,
    summary: summaryParts.join(', '),
    timestamp: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Internal helpers (moved from handlers.ts)
// ---------------------------------------------------------------------------

/**
 * Get label text for a form element by checking associated `<label>` elements.
 * The one label reader for both `/control/forms` and the form-diff snapshot
 * (`form-diff.ts`), so the §4.6 boundary exclusion cannot drift between them.
 */
export function getLabelText(element: HTMLElement | SVGElement): string | undefined {
  if (typeof document === 'undefined') return undefined;

  // Check for <label for="id">
  const id = element.id;
  if (id) {
    // §4.6: a label's verdict is not the field's — read it with any boundary
    // it holds (or sits in) replaced by the sentinel.
    const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
    const labelText = label ? textExcludingBoundaries(label)?.trim() : undefined;
    if (labelText) return labelText;
  }

  // Check for wrapping <label>
  const parentLabel = element.closest('label');
  if (parentLabel) {
    const clone = parentLabel.cloneNode(true) as HTMLElement;
    const inputs = clone.querySelectorAll('input, textarea, select');
    inputs.forEach((inp) => inp.remove());
    // The clone is detached, so a boundary AROUND the label is checked on the
    // live node; a boundary inside it is excluded from the clone's text.
    const text = isContentRedacted(parentLabel)
      ? REDACTED_VALUE
      : textExcludingBoundaries(clone)?.trim();
    if (text) return text;
  }

  return undefined;
}

/**
 * Build `FormFieldState[]` from registered input elements.
 */
function buildFormFields(
  inputs: FormDiscoveryElement[],
  errorsByField: Map<string, import('./validation-scanner').DetectedValidationError>
): FormFieldState[] {
  return inputs.map((input) => {
    const state = input.getState();
    const el = input.element;
    const detectedError = errorsByField.get(input.id);

    // Determine validity: HTML5 validation > heuristic scanner
    let valid = true;
    let errorMsg: string | undefined;
    let errorSource: FormFieldState['errorSource'];

    if (state.validationState && !state.validationState.valid) {
      valid = false;
      errorMsg = state.validationState.validationMessage;
      errorSource = 'html5';
    } else if (detectedError) {
      valid = false;
      errorMsg = detectedError.message || undefined;
      errorSource = detectedError.source;
    }

    // Determine dirty state
    const defaultValue = el.getAttribute('value') ?? '';
    const isDirty = state.value !== undefined && state.value !== defaultValue;

    // §4.6: this projection re-reads raw DOM label/placeholder; `state.value`
    // is already scrubbed but re-minted for the required branded slot. CONTENT
    // axis for label/placeholder/error; VALUE axis for value.
    const verdict = verdictOf(el);
    return {
      id: input.id,
      label: scrubContentRequired(
        readAriaLabelAttr(el) ||
          input.label ||
          getLabelText(el) ||
          readPlaceholderAttr(el) ||
          input.id,
        verdict
      ),
      type: el instanceof HTMLInputElement ? el.type : input.type,
      value: scrubValueRequired(state.value ?? '', verdict),
      valid,
      error: scrubContentByVerdict(errorMsg, verdict),
      errorSource,
      required: state.required ?? false,
      touched: state.focused || (state.value?.length ?? 0) > 0,
      placeholder: scrubContentByVerdict(readPlaceholderAttr(el) || undefined, verdict),
      isDirty,
      // Whether a private box is ticked is as private as its value.
      checked: verdict.content ? undefined : state.checked,
      selectedOptions: state.selectedOptions,
      constraints: state.constraints,
    };
  });
}

/**
 * Infer form purpose from field labels. A private field's label and name say
 * nothing here: the purpose is sent, and it would tell what they hold.
 */
function inferFormPurpose(fields: FormDiscoveryElement[]): string {
  const labels = fields
    .filter((f) => !isContentRedacted(f.element))
    .map((f) =>
      (
        readAriaLabelAttr(f.element) ||
        f.label ||
        f.element.getAttribute('name') ||
        ''
      ).toLowerCase()
    )
    .join(' ');

  if (labels.includes('email') && labels.includes('password')) {
    if (labels.includes('confirm') || labels.includes('name') || labels.includes('register')) {
      return 'Registration';
    }
    return 'Login';
  }
  if (labels.includes('search')) return 'Search';
  if (labels.includes('address') || labels.includes('city')) return 'Address';
  if (labels.includes('card') || labels.includes('payment')) return 'Payment';
  if (labels.includes('contact') || labels.includes('message')) return 'Contact';
  return 'Form';
}
