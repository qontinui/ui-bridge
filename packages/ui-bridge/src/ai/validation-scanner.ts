/**
 * Validation Error Heuristic Scanner
 *
 * Detects validation errors near form fields using multiple strategies:
 * 1. HTML5 Constraint Validation API
 * 2. ARIA attributes (aria-invalid, aria-errormessage, aria-describedby)
 * 3. Adjacent sibling elements with error CSS classes
 * 4. CSS class heuristics on the input itself
 *
 * Each strategy returns a confidence score. The highest-confidence match wins.
 */
import { textExcludingBoundaries } from '../core/redaction';
import { explicitRoleSelector, hasExplicitAriaRole } from '../core/a11y';

export interface DetectedValidationError {
  /** Associated form field element ID or DOM selector */
  fieldId: string;
  /** The error message text (may be empty if only class-based detection) */
  message: string;
  /** Confidence score 0-1 */
  confidence: number;
  /** Which strategy detected this error */
  source: 'html5' | 'aria' | 'adjacent-element' | 'css-class';
}

/**
 * One kind of error message container: the elements `query` matches that
 * `accept` (when given) also accepts. The `alert` rule nominates by role token
 * (`explicitRoleSelector`, any case) and decides the role with `hasExplicitAriaRole` (ARIA role tokens are
 * case-insensitive and the first recognised one wins), so `role="Alert"`
 * counts where a `[role="alert"]` attribute selector would not.
 */
interface ErrorContainerRule {
  query: string;
  accept?: (el: Element) => boolean;
}

/** CSS classes (and the alert role) commonly used on error message containers */
const ERROR_CONTAINER_RULES: ErrorContainerRule[] = [
  { query: '.error' },
  { query: '.field-error' },
  { query: '.form-error' },
  { query: '.invalid-feedback' },
  { query: '.help-block.error' },
  { query: '.error-message' },
  { query: '.validation-error' },
  { query: '.form-text.text-danger' },
  { query: explicitRoleSelector(['alert']), accept: (el) => hasExplicitAriaRole(el, 'alert') },
  // Material UI
  { query: '.MuiFormHelperText-root.Mui-error' },
  // Ant Design
  { query: '.ant-form-item-explain-error' },
  // Chakra UI
  { query: '.chakra-form__error-message' },
  // Tailwind UI common patterns
  { query: '.text-red-500' },
  { query: '.text-red-600' },
  { query: '.text-destructive' },
];

/** CSS classes that indicate an input is in error state */
const INPUT_ERROR_CLASSES = [
  'is-invalid',
  'has-error',
  'error',
  'invalid',
  'field-error',
  'border-red-500',
  'border-destructive',
  'Mui-error',
  'ant-input-status-error',
];

/**
 * Scan registered elements for validation errors using DOM heuristics.
 *
 * @param elements - Array of objects with `id` and `element` (DOM reference)
 * @returns Detected validation errors, one per field maximum
 */
export function scanValidationErrors(
  elements: Array<{ id: string; element: HTMLElement | SVGElement }>
): DetectedValidationError[] {
  const errors: DetectedValidationError[] = [];
  const seen = new Set<string>();

  for (const { id, element } of elements) {
    // Only scan form control elements
    if (
      !(element instanceof HTMLInputElement) &&
      !(element instanceof HTMLTextAreaElement) &&
      !(element instanceof HTMLSelectElement)
    ) {
      continue;
    }

    const result = detectFieldError(id, element);
    if (result && !seen.has(id)) {
      errors.push(result);
      seen.add(id);
    }
  }

  return errors;
}

/**
 * Detect a validation error for a single form control element.
 * Tries strategies in order of confidence, returns the first match.
 */
function detectFieldError(
  fieldId: string,
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
): DetectedValidationError | null {
  // Strategy 1: HTML5 Constraint Validation API (highest confidence)
  if ('validity' in element && !element.validity.valid) {
    return {
      fieldId,
      message: element.validationMessage || 'Invalid value',
      confidence: 1.0,
      source: 'html5',
    };
  }

  // Strategy 2: ARIA invalid attribute
  if (element.getAttribute('aria-invalid') === 'true') {
    // Try to find the error message via aria-errormessage or aria-describedby
    const errorMessage = getAriaErrorMessage(element);
    return {
      fieldId,
      message: errorMessage || '',
      confidence: 0.95,
      source: 'aria',
    };
  }

  // Strategy 3: Adjacent/sibling error elements
  const adjacentError = findAdjacentError(element);
  if (adjacentError) {
    return {
      fieldId,
      message: adjacentError,
      confidence: 0.8,
      source: 'adjacent-element',
    };
  }

  // Strategy 4: CSS class on the input itself
  if (hasErrorClass(element)) {
    return {
      fieldId,
      message: '',
      confidence: 0.6,
      source: 'css-class',
    };
  }

  return null;
}

/**
 * Get error message from ARIA attributes
 */
function getAriaErrorMessage(element: HTMLElement): string | null {
  // aria-errormessage points to the element containing the error text
  const errorMsgId = element.getAttribute('aria-errormessage');
  if (errorMsgId) {
    const errorEl = document.getElementById(errorMsgId);
    const errorText = errorEl ? textExcludingBoundaries(errorEl)?.trim() : undefined;
    if (errorText) return errorText;
  }

  // aria-describedby may also reference error text
  const describedById = element.getAttribute('aria-describedby');
  if (describedById) {
    // Can be space-separated list of IDs
    const ids = describedById.split(/\s+/);
    for (const id of ids) {
      const el = document.getElementById(id);
      // §4.6: the referenced element's verdict is not the field's.
      const text = el ? textExcludingBoundaries(el)?.trim() : undefined;
      if (el && text) {
        // Check if it looks like an error (not just a description)
        if (
          hasExplicitAriaRole(el, 'alert') ||
          hasErrorClass(el) ||
          text.length < 200 // Short text near an aria-invalid input is likely an error
        ) {
          return text;
        }
      }
    }
  }

  return null;
}

/**
 * Find error message in adjacent DOM elements
 */
function findAdjacentError(element: HTMLElement): string | null {
  // Look in the form-field container
  const container =
    element.closest(
      '.form-group, .form-field, .field, .form-item, ' +
        '[class*="field"], [class*="form-group"], [class*="FormControl"], ' +
        '.MuiFormControl-root, .ant-form-item, .chakra-form-control'
    ) || element.parentElement;

  if (!container) return null;

  // Check each error rule within the container: its first accepted match
  for (const { query, accept } of ERROR_CONTAINER_RULES) {
    try {
      const errorEl = accept
        ? (Array.from(container.querySelectorAll(query)).find(accept) ?? null)
        : container.querySelector(query);
      if (errorEl && errorEl !== element) {
        const text = textExcludingBoundaries(errorEl)?.trim();
        if (text) return text;
      }
    } catch {
      // Invalid selector, skip
    }
  }

  // Also check the immediate next sibling
  const next = element.nextElementSibling;
  if (next && hasErrorClass(next as HTMLElement)) {
    const text = textExcludingBoundaries(next)?.trim();
    if (text) return text;
  }

  return null;
}

/**
 * Check if an element has error-indicating CSS classes
 */
function hasErrorClass(element: HTMLElement): boolean {
  for (const cls of INPUT_ERROR_CLASSES) {
    if (element.classList.contains(cls)) return true;
  }
  // Also check data attributes
  if (
    element.getAttribute('data-invalid') === 'true' ||
    element.getAttribute('data-error') !== null
  ) {
    return true;
  }
  return false;
}
