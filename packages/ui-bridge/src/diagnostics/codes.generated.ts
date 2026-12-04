// @generated from diagnostics/codes.json — do not edit
/* eslint-disable */

/**
 * Canonical UI Bridge diagnostic code vocabulary + recovery catalog.
 * Generated from `diagnostics/codes.json`. See `scripts/gen-diagnostics.ts`.
 */

export type UiBridgeErrorCode =
  | 'UB-ACTION-FAILED'
  | 'UB-ACTION-REJECTED'
  | 'UB-ACTION-TIMEOUT'
  | 'UB-AMBIGUOUS-MATCH'
  | 'UB-ASSERT-CONTRAST'
  | 'UB-ASSERT-ELEMENT-MISSING'
  | 'UB-ASSERT-LAYOUT'
  | 'UB-ASSERT-TEXT-MISMATCH'
  | 'UB-ASSERT-TIMEOUT'
  | 'UB-ASSERT-VISIBILITY'
  | 'UB-CAPABILITY-UNAVAILABLE'
  | 'UB-ELEM-BLOCKED'
  | 'UB-ELEM-DISABLED'
  | 'UB-ELEM-NOT-ENABLED'
  | 'UB-ELEM-NOT-FOUND'
  | 'UB-ELEM-NOT-INTERACTABLE'
  | 'UB-ELEM-NOT-VISIBLE'
  | 'UB-HEALTH-EMPTY-CONTENT-AREA'
  | 'UB-HEALTH-EMPTY-TEXT-SIGNAL'
  | 'UB-HEALTH-ERROR-TEXT-SIGNAL'
  | 'UB-HEALTH-LOADING-CLASS-SIGNAL'
  | 'UB-HEALTH-LOADING-TEXT-SIGNAL'
  | 'UB-HEALTH-LOW-ELEMENT-DIVERSITY'
  | 'UB-HEALTH-LOW-SPATIAL-COVERAGE'
  | 'UB-HEALTH-MANY-DISABLED-INTERACTIVE'
  | 'UB-HEALTH-NO-CONTENT-ELEMENTS'
  | 'UB-HEALTH-OFF-SCREEN-ELEMENT'
  | 'UB-HEALTH-SPARSE-CONTENT'
  | 'UB-HEALTH-ZERO-SIZE-ELEMENT'
  | 'UB-LOW-CONFIDENCE'
  | 'UB-MULTIPLE-ELEMENTS'
  | 'UB-NAVIGATION-ERROR'
  | 'UB-NET-ERROR'
  | 'UB-OBS-APP-UNREACHABLE'
  | 'UB-OBS-BELOW-CONFIDENCE-FLOOR'
  | 'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD'
  | 'UB-OBS-FRONTIER-OPEN'
  | 'UB-OBS-HIT-TEST-UNMEASURABLE'
  | 'UB-OBS-INPUT-MISSING'
  | 'UB-OBS-LEDGER-SCHEMA-ABSENT'
  | 'UB-OBS-LEDGER-WRITE-FAILING'
  | 'UB-OBS-MODEL-REPLY-UNPARSEABLE'
  | 'UB-OBS-NEEDS-MULTI-FRAME-INPUT'
  | 'UB-OBS-NO-EVENT-BEFORE-TIMEOUT'
  | 'UB-OBS-NO-EXPECTATION'
  | 'UB-OBS-NO-OBSERVATIONS'
  | 'UB-OBS-NO-RESULTS'
  | 'UB-OBS-NOT-ATTEMPTED-BY-POLICY'
  | 'UB-OBS-NOT-ATTEMPTED-DESTRUCTIVE'
  | 'UB-OBS-NOT-ATTEMPTED-WRITE'
  | 'UB-OBS-NOT-REPORTED'
  | 'UB-OBS-PERFORMANCE-OBSERVER-UNSUPPORTED'
  | 'UB-OBS-PRODUCER-FAILED'
  | 'UB-OBS-PRODUCER-NOT-RUN'
  | 'UB-OBS-STALE-INPUT'
  | 'UB-OBS-TO-NODE-UNOBSERVED'
  | 'UB-PAGE-LOAD-ERROR'
  | 'UB-PARSE-ERROR'
  | 'UB-STALE-ELEMENT'
  | 'UB-STATE-NOT-REACHED'
  | 'UB-UNEXPECTED-STATE'
  | 'UB-UNKNOWN-ERROR'
  | 'UB-UNSUPPORTED-ACTION'
  | 'UB-VALIDATION-ERROR'
  | 'UB-VLM-STRUCTURED-PARSE-FAIL';

/** All diagnostic codes, in stable sorted order. */
export const UI_BRIDGE_ERROR_CODES: readonly UiBridgeErrorCode[] = [
  'UB-ACTION-FAILED',
  'UB-ACTION-REJECTED',
  'UB-ACTION-TIMEOUT',
  'UB-AMBIGUOUS-MATCH',
  'UB-ASSERT-CONTRAST',
  'UB-ASSERT-ELEMENT-MISSING',
  'UB-ASSERT-LAYOUT',
  'UB-ASSERT-TEXT-MISMATCH',
  'UB-ASSERT-TIMEOUT',
  'UB-ASSERT-VISIBILITY',
  'UB-CAPABILITY-UNAVAILABLE',
  'UB-ELEM-BLOCKED',
  'UB-ELEM-DISABLED',
  'UB-ELEM-NOT-ENABLED',
  'UB-ELEM-NOT-FOUND',
  'UB-ELEM-NOT-INTERACTABLE',
  'UB-ELEM-NOT-VISIBLE',
  'UB-HEALTH-EMPTY-CONTENT-AREA',
  'UB-HEALTH-EMPTY-TEXT-SIGNAL',
  'UB-HEALTH-ERROR-TEXT-SIGNAL',
  'UB-HEALTH-LOADING-CLASS-SIGNAL',
  'UB-HEALTH-LOADING-TEXT-SIGNAL',
  'UB-HEALTH-LOW-ELEMENT-DIVERSITY',
  'UB-HEALTH-LOW-SPATIAL-COVERAGE',
  'UB-HEALTH-MANY-DISABLED-INTERACTIVE',
  'UB-HEALTH-NO-CONTENT-ELEMENTS',
  'UB-HEALTH-OFF-SCREEN-ELEMENT',
  'UB-HEALTH-SPARSE-CONTENT',
  'UB-HEALTH-ZERO-SIZE-ELEMENT',
  'UB-LOW-CONFIDENCE',
  'UB-MULTIPLE-ELEMENTS',
  'UB-NAVIGATION-ERROR',
  'UB-NET-ERROR',
  'UB-OBS-APP-UNREACHABLE',
  'UB-OBS-BELOW-CONFIDENCE-FLOOR',
  'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD',
  'UB-OBS-FRONTIER-OPEN',
  'UB-OBS-HIT-TEST-UNMEASURABLE',
  'UB-OBS-INPUT-MISSING',
  'UB-OBS-LEDGER-SCHEMA-ABSENT',
  'UB-OBS-LEDGER-WRITE-FAILING',
  'UB-OBS-MODEL-REPLY-UNPARSEABLE',
  'UB-OBS-NEEDS-MULTI-FRAME-INPUT',
  'UB-OBS-NO-EVENT-BEFORE-TIMEOUT',
  'UB-OBS-NO-EXPECTATION',
  'UB-OBS-NO-OBSERVATIONS',
  'UB-OBS-NO-RESULTS',
  'UB-OBS-NOT-ATTEMPTED-BY-POLICY',
  'UB-OBS-NOT-ATTEMPTED-DESTRUCTIVE',
  'UB-OBS-NOT-ATTEMPTED-WRITE',
  'UB-OBS-NOT-REPORTED',
  'UB-OBS-PERFORMANCE-OBSERVER-UNSUPPORTED',
  'UB-OBS-PRODUCER-FAILED',
  'UB-OBS-PRODUCER-NOT-RUN',
  'UB-OBS-STALE-INPUT',
  'UB-OBS-TO-NODE-UNOBSERVED',
  'UB-PAGE-LOAD-ERROR',
  'UB-PARSE-ERROR',
  'UB-STALE-ELEMENT',
  'UB-STATE-NOT-REACHED',
  'UB-UNEXPECTED-STATE',
  'UB-UNKNOWN-ERROR',
  'UB-UNSUPPORTED-ACTION',
  'UB-VALIDATION-ERROR',
  'UB-VLM-STRUCTURED-PARSE-FAIL',
] as const;

export type DiagnosticCategory = 'element' | 'action' | 'assertion' | 'network' | 'system';

/**
 * Canonical recovery suggestion shape (D6). One type across every
 * failure surface: ActionFailureDetails, StructuredFailureInfo,
 * ERROR_SUGGESTIONS, getRecoverySuggestions, codes.json.recoveryTemplate.
 */
export interface RecoverySuggestion {
  /** Human-readable suggestion. */
  suggestion: string;
  /** Optional machine-executable command. */
  command?: string;
  /** Confidence this will help (0-1). */
  confidence: number;
  /** Whether retrying the original action may help. */
  retryable: boolean;
  /** Order hint (lower = try first). */
  priority?: number;
}

export interface DiagnosticEntry {
  description: string;
  commonCauses: string[];
  recoveryTemplate: RecoverySuggestion[];
  category: DiagnosticCategory;
}

export const DIAGNOSTICS: Record<UiBridgeErrorCode, DiagnosticEntry> = {
  'UB-ACTION-FAILED': {
    description: 'The action could not be completed.',
    commonCauses: [
      'The element became non-interactable mid-action',
      'A transient runtime error interrupted the action',
      'The underlying handler threw',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Check if the element is interactable',
        confidence: 0.7,
        retryable: false,
        priority: 1,
      },
      {
        suggestion: 'Wait and retry the action',
        command: 'wait 1 second then retry',
        confidence: 0.6,
        retryable: true,
        priority: 2,
      },
    ],
    category: 'action',
  },
  'UB-ACTION-REJECTED': {
    description:
      'The action was rejected before execution (e.g. by a guard, policy, or validation gate).',
    commonCauses: [
      'A safety guard blocked the action',
      'The action is not permitted in the current state',
      'Preconditions for the action were not met',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Check whether the action is permitted in the current state',
        confidence: 0.6,
        retryable: false,
        priority: 1,
      },
      {
        suggestion: "Satisfy the action's preconditions and retry",
        confidence: 0.5,
        retryable: true,
        priority: 2,
      },
    ],
    category: 'action',
  },
  'UB-ACTION-TIMEOUT': {
    description: 'The action timed out waiting for a condition to be met.',
    commonCauses: [
      'The awaited condition can never be satisfied',
      'The configured timeout is too short for the operation',
      'The page stopped responding',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Increase the timeout duration (the wait gave up after ${waitDurationMs}ms)',
        confidence: 0.8,
        retryable: true,
        priority: 1,
      },
      {
        suggestion: "Check if the condition '${waitCondition}' can ever be met",
        confidence: 0.7,
        retryable: false,
        priority: 2,
      },
      {
        suggestion: 'Verify the page is responding',
        command: 'check page status',
        confidence: 0.6,
        retryable: true,
        priority: 3,
      },
    ],
    category: 'action',
  },
  'UB-AMBIGUOUS-MATCH': {
    description:
      'Multiple elements match with similar confidence; a single best match could not be chosen.',
    commonCauses: [
      'Two or more elements have near-identical text',
      'The search criteria are not discriminating enough',
      'Section context was not provided',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Be more specific about which element you mean',
        confidence: 0.9,
        retryable: false,
        priority: 1,
      },
      {
        suggestion: 'Include the section or form name in the description',
        confidence: 0.8,
        retryable: false,
        priority: 2,
      },
      { suggestion: 'Use the element ID directly', confidence: 0.7, retryable: false, priority: 3 },
    ],
    category: 'element',
  },
  'UB-ASSERT-CONTRAST': {
    description: 'A color-contrast (accessibility) assertion failed.',
    commonCauses: [
      'Foreground/background contrast is below the required ratio',
      'A theme change reduced contrast',
      'The element is over a low-contrast background',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Adjust the color tokens to meet the required contrast ratio',
        confidence: 0.4,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'assertion',
  },
  'UB-ASSERT-ELEMENT-MISSING': {
    description: 'An assertion targeted an element that does not exist.',
    commonCauses: [
      'The target element was never registered or rendered',
      'The element was removed before the assertion ran',
      'The selector/id is wrong',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Verify the element id/selector and that it is rendered before asserting',
        command: 'wait for element',
        confidence: 0.5,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'assertion',
  },
  'UB-ASSERT-LAYOUT': {
    description: 'A layout/geometry assertion failed (position, size, alignment, overlap).',
    commonCauses: [
      "The element's geometry differs from the expected layout",
      'A responsive breakpoint changed the layout',
      'The assertion ran before layout settled',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Wait for layout to settle and re-assert',
        confidence: 0.5,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'assertion',
  },
  'UB-ASSERT-TEXT-MISMATCH': {
    description: 'An assertion about element text content failed (exact/contains/regex mismatch).',
    commonCauses: [
      'The actual text differs from the expected text',
      'The text had not finished updating when asserted',
      'Whitespace or casing differences',
    ],
    recoveryTemplate: [
      {
        suggestion:
          'Re-read the element text and compare; relax to a contains/regex match if appropriate',
        confidence: 0.5,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'assertion',
  },
  'UB-ASSERT-TIMEOUT': {
    description: 'An assertion timed out waiting for its condition.',
    commonCauses: [
      'The asserted condition never became true',
      'The timeout was shorter than the time the condition needs',
      'The page stopped updating',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Increase the assertion timeout or verify the condition can be met',
        confidence: 0.5,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'assertion',
  },
  'UB-ASSERT-VISIBILITY': {
    description: 'An assertion about element visibility failed.',
    commonCauses: [
      'The element was expected visible but is hidden (or vice versa)',
      'The element had not rendered when the assertion ran',
      'An overlay changed effective visibility',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Wait for the element to reach the expected visibility and re-assert',
        command: 'wait for element',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'assertion',
  },
  'UB-CAPABILITY-UNAVAILABLE': {
    description:
      'The running build does not serve this capability (e.g. a runner-direct `/vision/*` route called on an SDK-only bridge). Nothing was attempted; this is not an action rejection.',
    commonCauses: [
      'The route is served only by the qontinui runner and no runner is mounted',
      'The bridge build predates the capability',
      'The capability is disabled in this build',
    ],
    recoveryTemplate: [
      {
        suggestion:
          'Call the route on the runner (http://127.0.0.1:9876/ui-bridge/...) instead of the SDK-only bridge',
        confidence: 0.8,
        retryable: false,
        priority: 1,
      },
      {
        suggestion: 'Upgrade the bridge/runner build to one that serves this capability',
        confidence: 0.5,
        retryable: false,
        priority: 2,
      },
    ],
    category: 'system',
  },
  'UB-ELEM-BLOCKED': {
    description: 'The element is blocked by another element such as a modal, overlay, or popup.',
    commonCauses: [
      'A modal dialog is open over the target',
      'A toast or notification overlay intercepts pointer events',
      'A full-screen loading layer is present',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Close the modal or popup',
        command: 'click close button',
        confidence: 0.9,
        retryable: true,
        priority: 1,
      },
      { suggestion: 'Dismiss the overlay', confidence: 0.8, retryable: true, priority: 2 },
      {
        suggestion: 'Wait for the blocking element to disappear',
        confidence: 0.6,
        retryable: true,
        priority: 3,
      },
    ],
    category: 'element',
  },
  'UB-ELEM-DISABLED': {
    description: 'The element is disabled and cannot be interacted with.',
    commonCauses: [
      'Required prerequisite fields are not yet filled',
      'A guard condition keeps the control disabled',
      'An async dependency has not resolved',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Fill in required fields first',
        confidence: 0.8,
        retryable: false,
        priority: 1,
      },
      { suggestion: 'Complete prerequisite steps', confidence: 0.7, retryable: false, priority: 2 },
      {
        suggestion: "Wait for '${elementId}' to become enabled",
        command: 'wait for element to be enabled',
        confidence: 0.6,
        retryable: true,
        priority: 3,
      },
    ],
    category: 'element',
  },
  'UB-ELEM-NOT-ENABLED': {
    description:
      'The element is present and visible but disabled, so it cannot be interacted with.',
    commonCauses: [
      'Required form fields have not been filled',
      'A prerequisite step in a workflow is incomplete',
      'The element is intentionally disabled until an async operation completes',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Fill in required fields first',
        confidence: 0.8,
        retryable: false,
        priority: 1,
      },
      {
        suggestion: 'Complete prerequisite steps in the form',
        confidence: 0.7,
        retryable: false,
        priority: 2,
      },
      {
        suggestion: 'Wait for the element to become enabled',
        command: 'wait for element to be enabled',
        confidence: 0.6,
        retryable: true,
        priority: 3,
      },
    ],
    category: 'element',
  },
  'UB-ELEM-NOT-FOUND': {
    description: 'No element matching the target description or selector could be found.',
    commonCauses: [
      'The page had not finished loading when the action ran',
      'The element is rendered only after a user interaction',
      'The description/selector does not match any element on the page',
      'The element is in a different route or tab than the active one',
    ],
    recoveryTemplate: [
      {
        suggestion: "Wait for the page to fully load, then look for '${elementId}' again",
        command: 'wait for page to load',
        confidence: 0.7,
        retryable: true,
        priority: 1,
      },
      {
        suggestion: "Use a different description for the element '${elementId}'",
        confidence: 0.8,
        retryable: false,
        priority: 2,
      },
      {
        suggestion: "Scroll the page to reveal '${elementId}'",
        command: 'scroll down',
        confidence: 0.6,
        retryable: true,
        priority: 3,
      },
    ],
    category: 'element',
  },
  'UB-ELEM-NOT-INTERACTABLE': {
    description:
      'The element is visible and enabled but cannot receive the interaction (e.g. covered, animating, or pointer-events:none).',
    commonCauses: [
      'A modal or popup is overlaying the element',
      'A CSS animation or transition is in progress',
      'The element is partially outside the viewport',
      'pointer-events:none is set on the element or an ancestor',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Close any modal or popup blocking the element',
        command: 'click close button',
        confidence: 0.9,
        retryable: true,
        priority: 1,
      },
      {
        suggestion: 'Scroll the element into the viewport',
        command: 'scroll to element',
        confidence: 0.8,
        retryable: true,
        priority: 2,
      },
      {
        suggestion: 'Wait for animations to complete',
        confidence: 0.7,
        retryable: true,
        priority: 3,
      },
    ],
    category: 'element',
  },
  'UB-ELEM-NOT-VISIBLE': {
    description: 'The element exists in the DOM but is not currently visible.',
    commonCauses: [
      'The element is scrolled out of the viewport',
      'A loading overlay or modal is covering it',
      'A parent has display:none or visibility:hidden',
      'The element has zero size or no layout box',
    ],
    recoveryTemplate: [
      {
        suggestion: "Scroll to make '${elementId}' visible",
        command: 'scroll to element',
        confidence: 0.9,
        retryable: true,
        priority: 1,
      },
      {
        suggestion: 'Close any blocking modals or popups',
        command: 'click close button',
        confidence: 0.8,
        retryable: true,
        priority: 2,
      },
      {
        suggestion: 'Wait for any loading overlays to disappear',
        command: 'wait for loading',
        confidence: 0.7,
        retryable: true,
        priority: 3,
      },
    ],
    category: 'element',
  },
  'UB-HEALTH-EMPTY-CONTENT-AREA': {
    description:
      'Page health: the main content area is nearly empty while the sidebar/left region has content.',
    commonCauses: [
      'The content panel failed to render',
      'A data fetch for the main view errored',
      'A routing issue left the content region blank',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Reload the view and re-run the health check',
        command: 'refresh page',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-HEALTH-EMPTY-TEXT-SIGNAL': {
    description: 'Page health: empty-state text was detected (e.g. "no results", "nothing here").',
    commonCauses: [
      'A data set returned no items',
      'A filter excluded all results',
      'The expected data failed to load',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Verify the data source and filters; re-run the health check after data loads',
        confidence: 0.4,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-HEALTH-ERROR-TEXT-SIGNAL': {
    description: 'Page health: error-indicating text was detected on the page.',
    commonCauses: [
      'An application error was rendered to the user',
      'A failed request surfaced an error banner',
      'An exception boundary rendered a fallback',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Inspect the error message and address the underlying failure before retrying',
        confidence: 0.5,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-HEALTH-LOADING-CLASS-SIGNAL': {
    description:
      'Page health: a loading/skeleton/spinner CSS class was detected on a visible element.',
    commonCauses: ['A skeleton or spinner is still showing', 'An async region has not resolved'],
    recoveryTemplate: [
      {
        suggestion: 'Wait for the loading indicator to clear and re-run the health check',
        command: 'wait for loading',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-HEALTH-LOADING-TEXT-SIGNAL': {
    description:
      'Page health: loading-indicating text was detected, suggesting the page is not settled.',
    commonCauses: ['An async load is still in progress', 'The page is stuck in a loading state'],
    recoveryTemplate: [
      {
        suggestion: 'Wait for loading to complete and re-run the health check',
        command: 'wait for loading',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-HEALTH-LOW-ELEMENT-DIVERSITY': {
    description:
      'Page health: all visible elements are navigation-type, suggesting the content body is missing.',
    commonCauses: [
      'Only chrome/navigation rendered; the body did not',
      'Content failed to load behind the navigation shell',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Reload the page and re-run the health check',
        command: 'refresh page',
        confidence: 0.5,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-HEALTH-LOW-SPATIAL-COVERAGE': {
    description:
      'Page health: rendered elements occupy a critically/abnormally small fraction of the viewport.',
    commonCauses: [
      'The page is still loading content',
      'A render error left most of the page blank',
      'The main content failed to mount',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Wait for the page to finish loading and re-run the health check',
        command: 'wait for page to load',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-HEALTH-MANY-DISABLED-INTERACTIVE': {
    description: 'Page health: over half of interactive elements are disabled.',
    commonCauses: [
      'The page is gated behind an unmet precondition',
      'A loading state disabled most controls',
      'The user lacks permission for most actions',
    ],
    recoveryTemplate: [
      {
        suggestion:
          'Satisfy the precondition that enables the controls, then re-run the health check',
        confidence: 0.4,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-HEALTH-NO-CONTENT-ELEMENTS': {
    description: 'Page health: no elements were found in the content region.',
    commonCauses: [
      'The content view did not mount',
      'An exception prevented content rendering',
      'The page is stuck before content load',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Reload the page and re-run the health check',
        command: 'refresh page',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-HEALTH-OFF-SCREEN-ELEMENT': {
    description: 'Page health: a visible element is positioned entirely off-screen.',
    commonCauses: [
      'A negative-offset or transform pushed the element out of view',
      'A layout bug positioned the element outside the viewport',
    ],
    recoveryTemplate: [
      {
        suggestion:
          "Inspect the element's positioning/CSS; this typically indicates a layout defect",
        confidence: 0.3,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-HEALTH-SPARSE-CONTENT': {
    description: 'Page health: the content region has very few elements.',
    commonCauses: [
      'Content is only partially rendered',
      'A list/grid returned few or no items',
      'The page is mid-load',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Wait for content to finish loading and re-run the health check',
        command: 'wait for loading',
        confidence: 0.5,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-HEALTH-ZERO-SIZE-ELEMENT': {
    description: 'Page health: a visible element has zero width or height.',
    commonCauses: [
      'A CSS layout bug collapsed the element',
      'Missing content gave the element no intrinsic size',
      'A fl/grid sizing rule produced a zero box',
    ],
    recoveryTemplate: [
      {
        suggestion: "Inspect the element's layout/CSS; this typically indicates a rendering defect",
        confidence: 0.3,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-LOW-CONFIDENCE': {
    description: 'The best matching element has confidence below the acceptance threshold.',
    commonCauses: [
      "The description does not closely match any element's text",
      'The confidence threshold is set higher than the actual best match',
      'The element label differs from the human-expected wording',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Use the exact text shown on the element',
        confidence: 0.9,
        retryable: false,
        priority: 1,
      },
      {
        suggestion: 'Try a different description that more closely matches the element',
        confidence: 0.8,
        retryable: false,
        priority: 2,
      },
      {
        suggestion: 'Lower the confidence threshold if the match is correct',
        confidence: 0.7,
        retryable: true,
        priority: 3,
      },
    ],
    category: 'element',
  },
  'UB-MULTIPLE-ELEMENTS': {
    description: 'Multiple elements match the description; the target is ambiguous.',
    commonCauses: [
      'The description is too generic',
      'Repeated list/grid items share the same label',
      'Several controls have identical accessible names',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Use a more specific description',
        confidence: 0.9,
        retryable: false,
        priority: 1,
      },
      {
        suggestion: 'Include the element position (first, second, etc.)',
        confidence: 0.8,
        retryable: false,
        priority: 2,
      },
      { suggestion: 'Use the element ID directly', confidence: 0.7, retryable: false, priority: 3 },
    ],
    category: 'element',
  },
  'UB-NAVIGATION-ERROR': {
    description: 'Navigation to the target page failed.',
    commonCauses: [
      'The target URL is incorrect or unreachable',
      'A navigation guard blocked the route',
      'The route does not exist',
    ],
    recoveryTemplate: [
      { suggestion: 'Try the navigation again', confidence: 0.7, retryable: true, priority: 1 },
      { suggestion: 'Check if the URL is correct', confidence: 0.6, retryable: false, priority: 2 },
    ],
    category: 'network',
  },
  'UB-NET-ERROR': {
    description: 'A network error occurred while performing the action or loading data.',
    commonCauses: [
      'The backing request failed or timed out',
      'Connectivity was lost',
      'A CORS or proxy error blocked the request',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Retry the action once connectivity is restored',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
      { suggestion: 'Check network connectivity', confidence: 0.5, retryable: false, priority: 2 },
    ],
    category: 'network',
  },
  'UB-OBS-APP-UNREACHABLE': {
    description:
      'The bridge, the runner, or the app behind it could not be reached, so nothing was attempted or observed (an observation carrying it is unknown, not empty).',
    commonCauses: [
      'The app or runner is not running',
      'The browser tab / device is disconnected from the relay',
      'Wrong host or port',
      'The runner a proxied call needs is not running',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Check the app/runner is running and reachable, then observe again',
        command: 'check health',
        confidence: 0.7,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'network',
  },
  'UB-OBS-BELOW-CONFIDENCE-FLOOR': {
    description:
      "Observation unknown: observations existed but every one fell under the caller's confidence floor.",
    commonCauses: [
      "The confidence floor is set higher than the model's scores for this content",
      'Low-contrast or small text',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Lower the confidence floor (e.g. `minConfidence`) or zoom/crop to the region',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-CAPABILITY-UNAVAILABLE-IN-BUILD': {
    description:
      'Observation unknown: the running build does not serve the capability this observation needs.',
    commonCauses: [
      'An SDK-only bridge was asked for a runner-only observation',
      'The build predates the observation producer',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Ask a build that serves the capability (usually the runner)',
        confidence: 0.7,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-FRONTIER-OPEN': {
    description:
      'Observation unknown: the answer depends on frontier entries (declared affordances never yet activated) that are still open, so a negative answer would be a claim about unexplored territory.',
    commonCauses: [
      'The explorer has not activated every declared affordance on the reachable nodes',
      'Some affordances are not declared safe to activate, so they stay frontier',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Run the explorer (or drive the remaining frontier affordances) and ask again',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-HIT-TEST-UNMEASURABLE': {
    description:
      "Observation unknown: the hit-test looked and cannot tell whether a pointer reaches the target (a null hit, a hit on a shadow host on the target's composed path, a cross-origin frame, no `document.elementFromPoint`, or a target computing `pointer-events: none`), so the target is neither reachable nor blocked as far as is known.",
    commonCauses: [
      '`document.elementFromPoint` returned nothing at the sample points (a null hit)',
      "The hit landed on a shadow host on the target's composed path, which cannot see into its shadow tree",
      'The target is inside a cross-origin frame',
      'The runtime has no `document.elementFromPoint`',
      'The target computes `pointer-events: none` when measured, so the hit-test skips it',
      "Some sample points were covered and the rest unmeasurable, so no point was measured as the target's own",
    ],
    recoveryTemplate: [
      {
        suggestion:
          "Read `unknown.detail` for the hit-test arm that could not measure, and treat the target's reachability as not known rather than as reachable",
        confidence: 0.6,
        retryable: false,
        priority: 1,
      },
      {
        suggestion:
          'Measure in a real browser layout, with the target scrolled into view and in a same-origin frame, then act again',
        confidence: 0.5,
        retryable: true,
        priority: 2,
      },
    ],
    category: 'system',
  },
  'UB-OBS-INPUT-MISSING': {
    description:
      'Observation unknown: a required input was absent (no `elements` array, no geometry/bbox, no frame, no viewport). This says nothing about the page itself.',
    commonCauses: [
      'The snapshot/discover reply carried no elements',
      'Elements carry no normalized geometry yet',
      'No frame could be captured',
      'The device viewport is unknown',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Re-take the snapshot once the page has settled, then observe again',
        command: 'wait for page to load',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
      {
        suggestion:
          'Supply the missing input explicitly (e.g. a snapshot or viewport) if the route accepts it',
        confidence: 0.5,
        retryable: false,
        priority: 2,
      },
    ],
    category: 'system',
  },
  'UB-OBS-LEDGER-SCHEMA-ABSENT': {
    description:
      "Observation unknown: the observation ledger's storage does not exist in this deployment, so nothing could be recorded or read.",
    commonCauses: [
      "The ledger's database migration has not landed on this backend",
      'The producer is pointed at a database without the ledger tables',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Apply the ledger migration on this deployment, then observe again',
        confidence: 0.6,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-LEDGER-WRITE-FAILING': {
    description:
      'Observation unknown: the observation ledger exists but its writes are failing, so recent observations are missing from it.',
    commonCauses: [
      'The database is unreachable or rejecting writes',
      'A schema mismatch between the producer and the ledger',
    ],
    recoveryTemplate: [
      {
        suggestion:
          "Check the producer's log for the failing ledger write and fix it, then observe again",
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-MODEL-REPLY-UNPARSEABLE': {
    description:
      'Observation unknown: a model reply could not be parsed or failed strict validation.',
    commonCauses: [
      'The model returned malformed or non-JSON output',
      'The reply did not validate against the closed schema',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Retry the call once; model JSON-mode output is intermittently malformed',
        confidence: 0.5,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-NEEDS-MULTI-FRAME-INPUT': {
    description:
      'Observation unknown: the question needs more than one frame (e.g. animation_settled) and only one was available.',
    commonCauses: ['The check compares frames over time and was given a single frame'],
    recoveryTemplate: [
      {
        suggestion: 'Use a check that decides from one frame, or supply a prior frame/baseline',
        confidence: 0.5,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-NO-EVENT-BEFORE-TIMEOUT': {
    description:
      'Observation unknown: the awaited event did not occur before the observation window closed, so the timing it would have measured does not exist for this run.',
    commonCauses: [
      'The action produced no observable response',
      'The response arrived after the observation window closed',
    ],
    recoveryTemplate: [
      {
        suggestion:
          'Widen the observation window (e.g. settleTimeout) or check that the action took effect',
        confidence: 0.5,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-NO-EXPECTATION': {
    description:
      'Verdict unknown: there was no usable expectation to judge against (assertion criteria that do not parse, an empty `activateStates`), so the result can be called neither passed nor failed.',
    commonCauses: [
      "The assertion's criteria do not parse",
      'The expected-state list (e.g. `activateStates`) is empty',
      'A verdict arrived for a check whose expectation was never committed',
    ],
    recoveryTemplate: [
      {
        suggestion:
          'Fix or supply the expectation (the criteria, the expected states, or the committed check), then verify again',
        confidence: 0.7,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-NO-OBSERVATIONS': {
    description:
      'Observation unknown: the ledger holds no observations at all for the question asked, so nothing can be said either way.',
    commonCauses: [
      'Nothing has driven the app since the ledger started recording',
      'The filter (app, run, window) matches no recorded observation',
    ],
    recoveryTemplate: [
      {
        suggestion:
          'Drive the app (or run the explorer) so observations are recorded, then ask again',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-NO-RESULTS': {
    description:
      'Verdict unknown: there was nothing to judge — zero results or assertions were folded, so the verdict is unknown, never passed. An empty set is not a pass.',
    commonCauses: [
      'The assertion batch, check group or condition set was empty',
      'The producer returned a report with zero results',
      'A filter or selector matched nothing, so no check ran',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Supply at least one assertion or check, then run the verification again',
        confidence: 0.7,
        retryable: false,
        priority: 1,
      },
      {
        suggestion:
          'Check that the filter or selector that builds the set matches what you meant to verify',
        confidence: 0.5,
        retryable: false,
        priority: 2,
      },
    ],
    category: 'system',
  },
  'UB-OBS-NOT-ATTEMPTED-BY-POLICY': {
    description:
      'Verdict unknown: a policy withheld the attempt (e.g. `stopOnFailure` after an earlier failure, an effects allow-list), so the check never ran — skipped is not passed.',
    commonCauses: [
      '`stopOnFailure` ended the batch after an earlier failure',
      'An effects allow-list forbids the effect the check needs',
      'The check, or its group, is disabled by configuration',
    ],
    recoveryTemplate: [
      {
        suggestion:
          'Fix the earlier failure (or turn off `stopOnFailure`) and run again so this check is attempted',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
      {
        suggestion:
          'If the policy is intended, report this check as not verified rather than as passed',
        confidence: 0.5,
        retryable: false,
        priority: 2,
      },
    ],
    category: 'system',
  },
  'UB-OBS-NOT-ATTEMPTED-DESTRUCTIVE': {
    description:
      'Verdict unknown: the check was deliberately not attempted because performing it would be a destructive action, so nothing was observed and nothing passed.',
    commonCauses: [
      "The check's action would delete, overwrite or otherwise irreversibly change state",
      'The run is configured to skip destructive actions',
    ],
    recoveryTemplate: [
      {
        suggestion:
          'Run the check against a disposable environment or fixture where the destructive action is safe, or verify the behaviour another way',
        confidence: 0.5,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-NOT-ATTEMPTED-WRITE': {
    description:
      'Verdict unknown: the check was deliberately not attempted because performing it would be a write, so nothing was observed and nothing passed.',
    commonCauses: [
      "The check's action would submit, save or otherwise write data",
      'The run is read-only or configured to skip writes',
    ],
    recoveryTemplate: [
      {
        suggestion:
          'Run the check where writes are allowed (e.g. a test account or a stubbed backend), or verify the behaviour another way',
        confidence: 0.5,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-NOT-REPORTED': {
    description:
      'Verdict unknown: the producer ran but reported no result for this item, so the missing result is unknown, never passed.',
    commonCauses: [
      'The report covered other items and left this one out',
      'The producer stopped or was cut off before reporting this item',
      'The item was dispatched but no verdict for it reached the report',
    ],
    recoveryTemplate: [
      {
        suggestion:
          'Re-run the producer, and read its log for why this item was left out of the report',
        confidence: 0.5,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-PERFORMANCE-OBSERVER-UNSUPPORTED': {
    description:
      "Observation unknown: the webview's PerformanceObserver does not support the entry type this measurement needs (e.g. layout-shift, longtask), so the value was not measured — it is not zero.",
    commonCauses: [
      'The webview engine (e.g. WebKitGTK, Safari) does not implement the entry type',
      'PerformanceObserver is absent from this environment',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Measure in a Chromium-based webview, or treat the field as not measured',
        confidence: 0.6,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-PRODUCER-FAILED': {
    description:
      'The producer (an observation producer, or the runner answering a proxied call) ran and failed: transport error, HTTP error status, timeout, or a thrown exception. An observation carrying it is unknown — nothing is known about the page.',
    commonCauses: [
      'A model/OCR endpoint returned an error or timed out',
      'The producer threw while analyzing its input',
      'An upstream call failed',
    ],
    recoveryTemplate: [
      {
        suggestion:
          'Retry the observation once; if it fails again read `unknown.detail` for the failing call',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-PRODUCER-NOT-RUN': {
    description:
      'Observation unknown: the producer did not run because there was nothing to look at yet (e.g. zero registered elements and components).',
    commonCauses: [
      'The page has not hydrated or mounted the UI Bridge provider yet',
      'The registry is empty — nothing has registered',
      'The wrong app/tab is connected',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Wait for the page to finish loading and observe again',
        command: 'wait for page to load',
        confidence: 0.7,
        retryable: true,
        priority: 1,
      },
      {
        suggestion: 'Confirm the UI Bridge provider is mounted in the app',
        confidence: 0.5,
        retryable: false,
        priority: 2,
      },
    ],
    category: 'system',
  },
  'UB-OBS-STALE-INPUT': {
    description:
      'Observation unknown: the input is known to be stale, so an answer over it would describe a page that no longer exists.',
    commonCauses: [
      'The cached snapshot predates a page change',
      'The relay could not refresh from the browser',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Refresh the snapshot and observe again',
        confidence: 0.7,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-OBS-TO-NODE-UNOBSERVED': {
    description:
      "Observation unknown: the query's destination node has never been observed, so whether it is reachable is not known.",
    commonCauses: [
      'The destination has not been visited by any recorded run',
      'The destination id is misspelled or belongs to another app',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Check the destination id, or drive the app to that node once, then ask again',
        confidence: 0.5,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-PAGE-LOAD-ERROR': {
    description: 'The page failed to load correctly.',
    commonCauses: [
      'A critical resource failed to load',
      'The server returned an error response',
      'Network connectivity was interrupted during load',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Refresh the page',
        command: 'refresh page',
        confidence: 0.8,
        retryable: true,
        priority: 1,
      },
      { suggestion: 'Check network connectivity', confidence: 0.6, retryable: false, priority: 2 },
    ],
    category: 'network',
  },
  'UB-PARSE-ERROR': {
    description: 'Could not parse the natural language instruction.',
    commonCauses: [
      'The instruction is too complex or ambiguous to parse',
      'The instruction does not reference a recognizable action',
      'The instruction format is unsupported',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Use a simpler instruction format like "click Submit button"',
        confidence: 0.8,
        retryable: false,
        priority: 1,
      },
      {
        suggestion: 'Use specific element names visible on the page',
        confidence: 0.7,
        retryable: false,
        priority: 2,
      },
    ],
    category: 'system',
  },
  'UB-STALE-ELEMENT': {
    description: 'The element reference is no longer attached to the DOM.',
    commonCauses: [
      'The component unmounted between discovery and action',
      'A re-render replaced the element node',
      'The element was detached by a parent update',
    ],
    recoveryTemplate: [
      { suggestion: "Re-find '${elementId}'", confidence: 0.9, retryable: true, priority: 1 },
      {
        suggestion: 'Wait for page to stabilize',
        command: 'wait 1 second',
        confidence: 0.7,
        retryable: true,
        priority: 2,
      },
    ],
    category: 'element',
  },
  'UB-STATE-NOT-REACHED': {
    description: 'The expected post-action state was not reached.',
    commonCauses: [
      'The action did not produce the expected state transition',
      'An async side-effect has not completed yet',
      'The expected state assertion is incorrect',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Wait for state to stabilize and re-check',
        command: 'wait 2 seconds',
        confidence: 0.6,
        retryable: true,
        priority: 1,
      },
      {
        suggestion: 'Verify the expected state condition is correct',
        confidence: 0.5,
        retryable: false,
        priority: 2,
      },
    ],
    category: 'system',
  },
  'UB-UNEXPECTED-STATE': {
    description: 'The element or page is in an unexpected state.',
    commonCauses: [
      'The page state drifted from what the workflow assumed',
      'A concurrent update changed the state',
      'Stale state was used for the decision',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Refresh the page state',
        command: 'refresh',
        confidence: 0.7,
        retryable: true,
        priority: 1,
      },
      {
        suggestion: 'Wait for state to stabilize',
        command: 'wait 2 seconds',
        confidence: 0.6,
        retryable: true,
        priority: 2,
      },
    ],
    category: 'system',
  },
  'UB-UNKNOWN-ERROR': {
    description: 'An unknown or uncategorized error occurred.',
    commonCauses: [
      'An unexpected runtime exception with no specific code',
      'An error path that has not yet been mapped to a stable code',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Try a different approach or check the page state',
        confidence: 0.5,
        retryable: false,
        priority: 1,
      },
    ],
    category: 'system',
  },
  'UB-UNSUPPORTED-ACTION': {
    description: 'The requested action type is not supported for this element or surface.',
    commonCauses: [
      'The action verb is not implemented for the element type',
      'A composite action needs to be broken into primitives',
    ],
    recoveryTemplate: [
      { suggestion: 'Use a different action type', confidence: 0.9, retryable: false, priority: 1 },
      {
        suggestion: 'Break down into simpler actions',
        confidence: 0.7,
        retryable: false,
        priority: 2,
      },
    ],
    category: 'action',
  },
  'UB-VALIDATION-ERROR': {
    description: 'The parsed action failed validation.',
    commonCauses: [
      'Required parameters for the action are missing',
      'A parameter value is out of range or the wrong type',
      'The instruction format is invalid',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Provide required parameters for the action',
        confidence: 0.9,
        retryable: false,
        priority: 1,
      },
      {
        suggestion: 'Check the instruction format',
        confidence: 0.7,
        retryable: false,
        priority: 2,
      },
    ],
    category: 'system',
  },
  'UB-VLM-STRUCTURED-PARSE-FAIL': {
    description:
      'The VLM Describe response could not be parsed into the closed structured schema; the prose-only response was returned with structured=null.',
    commonCauses: [
      'The model returned malformed or non-JSON output in JSON mode',
      'The structured payload did not validate against the schema',
      'Model-specific JSON-mode unreliability',
    ],
    recoveryTemplate: [
      {
        suggestion: 'Fall back to the prose description; retry the describe call once',
        confidence: 0.4,
        retryable: true,
        priority: 1,
      },
    ],
    category: 'system',
  },
};
