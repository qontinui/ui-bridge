/**
 * Form Diff Tracking
 *
 * Utilities for snapshotting form state and computing diffs between snapshots.
 * Useful for AI verification: snapshot before an action, snapshot after, diff to
 * see what the action changed.
 */

import type { FormState, FormFieldState } from './types';
import {
  verdictOf,
  scrubContentRequired,
  scrubValueRequired,
  scrubContentByVerdict,
  scrubContent,
  nameOutsideBoundary,
} from '../core/redaction';
import { readAriaLabelAttr, readPlaceholderAttr } from '../core/a11y';
import { getLabelText } from './form-discovery';

// ============================================================================
// Types
// ============================================================================

/**
 * A point-in-time capture of all form state on the page.
 */
export interface FormSnapshot {
  /** All forms detected at snapshot time */
  forms: FormState[];
  /** Timestamp when the snapshot was captured */
  timestamp: number;
}

/**
 * Describes how a single form field changed between two snapshots.
 */
export interface FormFieldDiff {
  /** The ID of the form the field is in */
  formId: string;
  /** The field ID */
  fieldId: string;
  /** The field label (human-readable name) */
  fieldName?: string;
  /** The field input type (e.g. "text", "checkbox", "select") */
  fieldType: string;
  /** Property-level changes */
  changes: {
    value?: { before: string; after: string };
    checked?: { before: boolean; after: boolean };
    selectedOptions?: { before: string[]; after: string[] };
    validationError?: { before: string | undefined; after: string | undefined };
    isDirty?: { before: boolean; after: boolean };
    isValid?: { before: boolean; after: boolean };
  };
}

/**
 * The result of comparing two form snapshots.
 */
export interface FormDiff {
  /** Fields that changed between snapshots */
  changedFields: FormFieldDiff[];
  /** Field IDs added (present in after but not before) */
  addedFields: string[];
  /** Field IDs removed (present in before but not after) */
  removedFields: string[];
  /** Form IDs added between snapshots */
  formsAdded: string[];
  /** Form IDs removed between snapshots */
  formsRemoved: string[];
  /** Human-readable summary */
  summary: string;
  /** Time between snapshots in milliseconds */
  timeDeltaMs: number;
  /** Whether any changes were detected */
  hasChanges: boolean;
}

// ============================================================================
// Snapshot Capture
// ============================================================================

/**
 * Capture current form state as a snapshot.
 *
 * Queries all form elements and input/textarea/select elements from the DOM
 * and builds FormState objects. Designed to run in a browser environment.
 */
export function captureFormSnapshot(): FormSnapshot {
  if (typeof document === 'undefined') {
    return { forms: [], timestamp: Date.now() };
  }

  const forms: FormState[] = [];

  // Collect all form elements
  const formElements = document.querySelectorAll('form');
  const allInputs = document.querySelectorAll<FormControl>('input, textarea, select');

  // Track which inputs belong to a form
  const inputsInForms = new Set<FormControl>();

  // Process explicit <form> elements
  const ids = formIds(Array.from(formElements));
  formElements.forEach((formEl, position) => {
    const formInputs: FormControl[] = [];
    allInputs.forEach((input) => {
      if (formEl.contains(input)) {
        formInputs.push(input);
        inputsInForms.add(input);
      }
    });

    const fields = buildFieldStates(formInputs);
    const submitButton = formEl.querySelector<HTMLElement>(
      'button[type="submit"], input[type="submit"]'
    );

    forms.push({
      id: ids[position],
      name: scrubContent(formEl.getAttribute('name') || undefined, formEl),
      purpose: inferPurposeFromFields(fields),
      fields,
      isValid: fields.every((f) => f.valid),
      submitButton: submitButton?.id || undefined,
      isDirty: fields.some((f) => f.isDirty),
    });
  });

  // Process orphan inputs (not inside any <form>)
  const orphanInputs: FormControl[] = [];
  allInputs.forEach((input) => {
    if (!inputsInForms.has(input)) {
      orphanInputs.push(input);
    }
  });

  if (orphanInputs.length > 0) {
    const fields = buildFieldStates(orphanInputs);
    forms.push({
      id: 'implicit-form',
      purpose: inferPurposeFromFields(fields),
      fields,
      isValid: fields.every((f) => f.valid),
      isDirty: fields.some((f) => f.isDirty),
    });
  }

  return {
    forms,
    timestamp: Date.now(),
  };
}

// ============================================================================
// Diff Computation
// ============================================================================

/**
 * Compare two form snapshots and return the differences.
 *
 * Matches forms by ID and fields by form and field ID. Detects value changes,
 * validation state changes, dirty state changes, and added/removed
 * forms and fields.
 */
export function diffFormSnapshots(before: FormSnapshot, after: FormSnapshot): FormDiff {
  const beforeFormIds = new Set(before.forms.map((f) => f.id));
  const afterFormIds = new Set(after.forms.map((f) => f.id));

  const formsAdded = after.forms.filter((f) => !beforeFormIds.has(f.id)).map((f) => f.id);

  const formsRemoved = before.forms.filter((f) => !afterFormIds.has(f.id)).map((f) => f.id);

  const beforeFields = buildFieldMap(before.forms);
  const afterFields = buildFieldMap(after.forms);

  const beforeFieldIds = new Set(beforeFields.keys());
  const afterFieldIds = new Set(afterFields.keys());

  const addedFields: string[] = [];
  afterFieldIds.forEach((id) => {
    if (!beforeFieldIds.has(id)) {
      addedFields.push(afterFields.get(id)!.field.id);
    }
  });

  const removedFields: string[] = [];
  beforeFieldIds.forEach((id) => {
    if (!afterFieldIds.has(id)) {
      removedFields.push(beforeFields.get(id)!.field.id);
    }
  });

  // Compare fields that exist in both snapshots
  const changedFields: FormFieldDiff[] = [];
  beforeFieldIds.forEach((id) => {
    if (!afterFieldIds.has(id)) return;

    const { formId, field } = afterFields.get(id)!;
    const diff = diffFields(beforeFields.get(id)!.field, field);
    if (diff) {
      changedFields.push({ formId, ...diff });
    }
  });

  const timeDeltaMs = after.timestamp - before.timestamp;
  const hasChanges =
    changedFields.length > 0 ||
    addedFields.length > 0 ||
    removedFields.length > 0 ||
    formsAdded.length > 0 ||
    formsRemoved.length > 0;

  const summary = summarizeFormDiff({
    changedFields,
    addedFields,
    removedFields,
    formsAdded,
    formsRemoved,
    summary: '',
    timeDeltaMs,
    hasChanges,
  });

  return {
    changedFields,
    addedFields,
    removedFields,
    formsAdded,
    formsRemoved,
    summary,
    timeDeltaMs,
    hasChanges,
  };
}

// ============================================================================
// Summary Generation
// ============================================================================

/**
 * Generate a human-readable summary of form changes.
 */
export function summarizeFormDiff(diff: FormDiff): string {
  if (!diff.hasChanges) {
    return 'No changes detected';
  }

  const parts: string[] = [];

  // Form-level changes
  if (diff.formsAdded.length > 0) {
    parts.push(`Forms added: ${diff.formsAdded.join(', ')}`);
  }
  if (diff.formsRemoved.length > 0) {
    parts.push(`Forms removed: ${diff.formsRemoved.join(', ')}`);
  }

  // Field-level changes
  for (const field of diff.changedFields) {
    const fieldLabel = field.fieldName || field.fieldId;
    const changeParts: string[] = [];

    if (field.changes.value) {
      const before = field.changes.value.before || '(empty)';
      const after = field.changes.value.after || '(empty)';
      changeParts.push(`value: "${before}" -> "${after}"`);
    }
    if (field.changes.checked) {
      changeParts.push(
        `checked: ${field.changes.checked.before} -> ${field.changes.checked.after}`
      );
    }
    if (field.changes.selectedOptions) {
      const before = field.changes.selectedOptions.before.join(', ') || '(none)';
      const after = field.changes.selectedOptions.after.join(', ') || '(none)';
      changeParts.push(`selected: [${before}] -> [${after}]`);
    }
    if (field.changes.validationError) {
      const before = field.changes.validationError.before || '(none)';
      const after = field.changes.validationError.after || '(none)';
      changeParts.push(`error: "${before}" -> "${after}"`);
    }
    if (field.changes.isValid) {
      changeParts.push(`valid: ${field.changes.isValid.before} -> ${field.changes.isValid.after}`);
    }
    if (field.changes.isDirty) {
      changeParts.push(`dirty: ${field.changes.isDirty.before} -> ${field.changes.isDirty.after}`);
    }

    if (changeParts.length > 0) {
      parts.push(`${fieldLabel}: ${changeParts.join(', ')}`);
    }
  }

  // Added/removed fields
  if (diff.addedFields.length > 0) {
    parts.push(`Fields added: ${diff.addedFields.join(', ')}`);
  }
  if (diff.removedFields.length > 0) {
    parts.push(`Fields removed: ${diff.removedFields.join(', ')}`);
  }

  return parts.join('; ');
}

// ============================================================================
// Internal Helpers
// ============================================================================

/** Every form's fields, keyed by form and field: two forms can hold fields of one ID. */
function buildFieldMap(forms: FormState[]): Map<string, { formId: string; field: FormFieldState }> {
  const map = new Map<string, { formId: string; field: FormFieldState }>();
  for (const form of forms) {
    for (const field of form.fields) {
      map.set(JSON.stringify([form.id, field.id]), { formId: form.id, field });
    }
  }
  return map;
}

/** `base`, or `base#2`, `base#3`, … when `taken` holds it already; added to `taken`. */
function untaken(base: string, taken: Set<string>): string {
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}#${n}`;
  taken.add(key);
  return key;
}

/**
 * What a snapshot addresses each of the page's forms by: its id, else its
 * position. Forms that share an id are told apart by their order.
 */
export function formIds(forms: HTMLFormElement[]): string[] {
  const taken = new Set<string>();
  return forms.map((form, position) => untaken(form.id || `form-${position}`, taken));
}

/** An `<input>`, `<select>` or `<textarea>`. */
export type FormControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** One field of a form snapshot. */
export interface SnapshotField {
  /** What the field is addressed by: no other field of the form has it. */
  key: string;
  /** The field's control: in a radio group the chosen radio, else the first. */
  element: FormControl;
  /** The radios of the group, when the field is one. */
  radioGroup?: HTMLInputElement[];
}

/**
 * The fields a form's controls make up, each keyed by what `identify` answers
 * (a name or an id), else by its position. Radios that share a name are one
 * field. Fields that would share a key are told apart by their order.
 */
export function snapshotFields(
  controls: FormControl[],
  identify: (element: FormControl) => string | undefined
): SnapshotField[] {
  const groups = new Map<string, HTMLInputElement[]>();
  const taken = new Set<string>();
  const fields: SnapshotField[] = [];
  const radioName = (el: FormControl) => (el.type === 'radio' ? el.name : '');
  controls.forEach((el, position) => {
    const name = radioName(el);
    if (name && groups.has(name)) return;
    const radioGroup = name
      ? controls.filter((c): c is HTMLInputElement => radioName(c) === name)
      : undefined;
    if (radioGroup) groups.set(name, radioGroup);

    const base = (radioGroup && nameOutsideBoundary(el)) || identify(el) || `field-${position}`;
    const key = untaken(base, taken);
    fields.push({ key, element: radioGroup?.find((r) => r.checked) ?? el, radioGroup });
  });
  return fields;
}

/**
 * Compare two field states and return a diff if they differ, or null if identical.
 */
function diffFields(
  before: FormFieldState,
  after: FormFieldState
): Omit<FormFieldDiff, 'formId'> | null {
  const changes: FormFieldDiff['changes'] = {};

  // Value change
  if (before.value !== after.value) {
    changes.value = { before: before.value, after: after.value };
  }

  // Checked state change. A side that does not say it shows no change.
  if (
    before.checked !== undefined &&
    after.checked !== undefined &&
    before.checked !== after.checked
  ) {
    changes.checked = { before: before.checked, after: after.checked };
  }

  // Selected options change
  if (!arraysEqual(before.selectedOptions, after.selectedOptions)) {
    changes.selectedOptions = {
      before: before.selectedOptions ?? [],
      after: after.selectedOptions ?? [],
    };
  }

  // Validation error change
  if (before.error !== after.error) {
    changes.validationError = {
      before: before.error,
      after: after.error,
    };
  }

  // isDirty change
  if (before.isDirty !== after.isDirty) {
    changes.isDirty = {
      before: before.isDirty ?? false,
      after: after.isDirty ?? false,
    };
  }

  // Validity change
  if (before.valid !== after.valid) {
    changes.isValid = {
      before: before.valid,
      after: after.valid,
    };
  }

  // Check if any changes were detected
  if (Object.keys(changes).length === 0) {
    return null;
  }

  return {
    fieldId: after.id,
    fieldName: after.label || before.label,
    fieldType: after.type,
    changes,
  };
}

/**
 * Compare two optional string arrays for equality.
 */
function arraysEqual(a: string[] | undefined, b: string[] | undefined): boolean {
  if (a === b) return true;
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Build FormFieldState[] from raw DOM elements.
 */
function buildFieldStates(inputs: FormControl[]): FormFieldState[] {
  const fields = snapshotFields(inputs, (el) => el.id || nameOutsideBoundary(el));
  return fields.map(({ key, element: el, radioGroup }) => {
    const isInput = el instanceof HTMLInputElement;
    const isTextarea = el instanceof HTMLTextAreaElement;
    const isSelect = el instanceof HTMLSelectElement;

    let value = '';
    let checked: boolean | undefined;
    let selectedOptions: string[] | undefined;
    let inputType = 'text';

    if (isInput) {
      inputType = el.type || 'text';
      if (radioGroup) {
        // The group's state is the value chosen in it.
        value = el.checked ? el.value : '';
      } else if (inputType === 'checkbox' || inputType === 'radio') {
        checked = el.checked;
        value = el.value;
      } else {
        value = el.value;
      }
    } else if (isTextarea) {
      inputType = 'textarea';
      value = el.value;
    } else if (isSelect) {
      inputType = 'select';
      value = el.value;
      selectedOptions = Array.from(el.selectedOptions).map((o) => o.value);
    }

    // Determine validity from HTML5 validation
    const validity = (el as HTMLInputElement).validity;
    const valid = validity ? validity.valid : true;
    const validationMessage = (el as HTMLInputElement).validationMessage || undefined;

    // Label resolution
    const label =
      // A radio's own label names one choice, not the group.
      (radioGroup && el.name) ||
      readAriaLabelAttr(el) ||
      getLabelText(el) ||
      readPlaceholderAttr(el) ||
      el.id ||
      el.getAttribute('name') ||
      '';

    // Dirty state
    const defaultValue = el.getAttribute('value') ?? '';
    const isDirty = radioGroup
      ? radioGroup.some((radio) => radio.checked !== radio.defaultChecked)
      : value !== defaultValue;

    // §4.6: this producer reads raw `el.value` + DOM label/placeholder. VALUE
    // axis for value/selectedOptions; CONTENT axis for label/placeholder/error.
    const verdict = verdictOf(el);
    return {
      id: key,
      label: scrubContentRequired(label, verdict),
      type: inputType,
      value: scrubValueRequired(value, verdict),
      valid,
      error: scrubContentByVerdict(validationMessage, verdict),
      required: el.hasAttribute('required'),
      touched: (value?.length ?? 0) > 0,
      placeholder: scrubContentByVerdict(readPlaceholderAttr(el) || undefined, verdict),
      isDirty,
      // Whether a private box is ticked is as private as its value.
      checked: verdict.content ? undefined : checked,
      selectedOptions: selectedOptions?.map((o) => scrubValueRequired(o, verdict)),
    };
  });
}

/**
 * Infer form purpose from field labels.
 */
function inferPurposeFromFields(fields: FormFieldState[]): string {
  const labels = fields.map((f) => f.label.toLowerCase()).join(' ');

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
