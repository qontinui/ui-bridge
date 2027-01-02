/**
 * Command Handlers for the browser-side Command Relay
 *
 * Maps every relay command action to a browser-side implementation.
 * Commands access the UIBridgeRegistry, trackers on window.__UI_BRIDGE__,
 * and DOM APIs to fulfill server-side relay requests.
 */

import type {
  RegisteredElement,
  ElementState,
  ElementAssertionSpec,
  ElementAssertionFailure,
  ElementAssertionResult,
  ElementAssertionUnknown,
} from '../core/types';
import {
  captureDocumentVisibility,
  getGlobalRegistry,
  serializeRegisteredElement,
  serializeRegisteredComponent,
} from '../core/registry';
import { serializeElementCustomActions } from '../core/element-actions';
import { withSiblingIndexPass } from '../core/sibling-index';
import {
  applyCanonicalFindFilter,
  isFindRefusalError,
  reportedState,
  type CanonicalFindContext,
  type CanonicalFindCriteria,
} from '../core/find-filter';
import {
  isProjectionRequestError,
  parseProjectionRequest,
  projectElement,
  type ElementProjectionRequest,
} from '../core/element-projection';
import { pageSentinelState, resolvePageSentinel } from '../core/page-sentinel';
import { focusAndReadBack } from '../core/composed-tree';
import { truncateCodePoints } from '../core/text';
import { cssStringBody } from '../core/selector-literals';
import { withoutInspectorPanelRecords } from '../core/inspector-panel';
import { buildKeyboardEventInit, normalizeKeyDescriptors } from '../core/key-events';
import {
  computeSnapshotSignature,
  evaluateSnapshotFreshness,
  supersededSnapshotMessage,
  type SnapshotFreshness,
} from '../core/snapshot-signature';
import {
  isAssertionRequestError,
  normalizeAssertion,
  normalizeAssertionBatch,
} from '../ai/nl-assertion-parser';
import { getGlobalStubRegistry, validateStubRequest, type StubRequestSpec } from '../network/stubs';
import type { NetworkActivitySource } from '../idle/types';
import type { OpenBodySource } from '../network/open-bodies';
import { NetworkRequestTracker } from '../network/tracker';
import { isRelayOwnTraffic, __clearRelayTrafficForTest } from '../relay/relay-traffic';
import { getGlobalBookmarkStore } from '../ai/bookmarks';
import { isSemanticSearchRequestError, runSemanticSearch } from '../ai/semantic-search';
import type {
  ActionDiffResult,
  ActionWithDiffRequest,
  NLActionResponse,
  SemanticSearchCriteria,
  SemanticSnapshot,
} from '../ai/types';
import type { SemanticDiffDoor } from '../ai/semantic-diff-door';
import { stateSourceFromRegistry, type StateRegistryLike } from '../ai/timeline-recorder';
import { computeFingerprint, extractSourceLocation } from '../debug/error-fingerprint';
import { hasNestedQuantifiers, getDefaultParamValidationMode } from '../core/param-schema';
import { gateActionParams, type ParamGateRefusal } from '../core/param-gate';
import {
  applyKeyToTextField,
  forcedHoverTiming,
  readHandlerErrorEnvelope,
  DefaultActionExecutor,
  requestFormSubmit,
  SELECT_VALUE_REQUIRED_MESSAGE,
  SEND_KEYS_KEYS_REQUIRED_MESSAGE,
  SET_VALUE_REQUIRED_MESSAGE,
} from '../control/action-executor';
import { typeTextRequiredMessage } from '../control/type-text-message';
import { readTypeDelay } from '../control/type-delay';
import {
  MAX_ACTION_WAIT_TIMEOUT_MS,
  actionAcceptsAsEnabled,
  blockedMessage,
  buildActionWaitTimeoutFailure,
  getClickRefusal,
  isProgrammaticDispatch,
  measureSettledReachability,
  readReachability,
  refuseCoveredTrigger,
  refuseWhenBlocked,
  refusedWhenNativelyDisabled,
  readWaitOptions,
  waitForActionTarget,
  type ActionTarget,
  type BlockedReading,
} from '../control/action-wait';
import {
  dispatchHoverEnterChain,
  dispatchMiddleClick,
  dispatchRightClick,
  primaryClick,
} from '../control/pointer-input';
import {
  forcePseudoState,
  releaseHeldAfterDispatch,
  releaseForcedPseudoState,
  revealSourceOf,
  type ForcedHoverActionReport,
  type ForcedPseudoElementSource,
  type ForcedPseudoReleaseReport,
  type ForcedPseudoReport,
} from '../control/forced-hover';
import { captureStateVariations, INTERACTION_STATES } from '../ai/design-inspector';
import { invalidStatesMessage } from '../ai/interaction-states';
import type {
  ActionActuation,
  FillResult,
  GeometryPointerVerb,
  InteractionStateName,
} from '../core/types';
import { snapshotFields, type FormControl } from '../ai/form-diff';
import { inertAbortSignal } from '../core/abortable';
import type {
  AutocompleteAction,
  ComponentActionRequest,
  ComponentActionResponse,
  DragAction,
  FillFormRequest,
  MouseAction,
  SetFilesResult,
} from '../control/types';
import { workflowCommandAnswer } from '../control/workflow-command-answer';
import { autocompleteSelect, comboboxSelect } from '../control/combobox-select';
import { ActuationRecorder } from '../control/actuation';
import { gatedPrimaryClick } from '../control/gated-click';
import { selectNativeOptions } from '../control/native-select';
import { fillControls } from '../control/fill-form';
import { findScrollToElement } from '../control/scroll-to-element';
import {
  checkArm,
  clearArm,
  formOwnerArm,
  clickTargetArm,
  focusArm,
  selectArm,
  setValueArm,
  textEntryArm,
  toggleArm,
  typeArm,
  geometryDropTargetRefusal,
  geometryElementArm,
  type ElementKindRefusal,
  type GeometryPointerArm,
} from '../control/element-arms';
import {
  GEOMETRY_TAG_NAME,
  geometryEntityKindField,
  geometryName,
  geometryNoNodeMessage,
  isGeometryElement,
  type GeometryRegisteredElement,
} from '../core/geometry-element';
import { performDragSequence } from '../control/drag-sequence';
import { performSetFiles, takesFilesUnrendered } from '../control/set-files';
import { elementActionParams } from '../control/element-action-params';
import { requestFieldAsks, unhonouredRequestFields } from '../control/request-field-handling';
import {
  componentWaitAfterRefusalResponse,
  readWaitAfter,
  waitAfterAction,
  waitAfterRefusal,
  type DetectorLoadFailure,
  type WaitAfterResult,
  type WaitAfterSpec,
} from '../control/wait-after';
import {
  findScrollContainer,
  pageScrollContainer,
  pageViewportContext,
} from '../control/page-scroll-container';
import {
  NO_SCROLL_EFFECT,
  scrollIntoViewVerified,
  settleScroll,
  noScrollIntoViewMessage,
} from '../control/scroll-visibility';
import { findElementByIdentifier } from '../core/element-identifier';
import {
  EMPTY_WAIT_PREDICATE_MESSAGE,
  EMPTY_WAIT_SELECTOR_MESSAGE,
  WAIT_SELECTOR_FIELDS,
  predicateNamesAField,
  unknownMatchModeMessage,
} from '../core/wait-predicate';
import { getEventStack } from '../debug/shared-utils';
import { createStableRef, resolveStableRef } from '../core/stable-ref';
import type { StableElementRef } from '../core/stable-ref';
import type { WaitTarget } from '../idle/types';
import type { CompositeIdleDetector } from '../idle/composite-idle';
import type { DOMSettlingDetector } from '../idle/dom-settling';
import type { AnyCapturedEvent } from '../debug/browser-capture-types';
import { buildComponentNotFoundError } from '../server/component-not-found';
import {
  componentActionInvocation,
  componentActionRequestFromWire,
} from '../server/component-action-invocation';
import { selectorTypeMatches } from '../server/selector-match';
import { materializeSelectorMatch } from '../server/materialize-elements';
import { diagnoseSnapshotPageHealth } from '../server/page-health';
import {
  readValuePrimitive,
  findByTextPrimitive,
  clickByTextPrimitive,
  clickBySelectorPrimitive,
  typeIntoPrimitive,
  sendKeysToPagePrimitive,
} from '../server/page-primitives';
import {
  isContentRedacted,
  nameOutsideBoundary,
  verdictOf,
  scrubContent,
  scrubContentRequired,
  scrubMediaMetadata,
  trustDeveloperContent,
  readScrubbedValue,
  readScrubbedText,
  REDACTED_VALUE,
} from '../core/redaction';
import {
  computeVisibleText,
  explicitAriaRole,
  explicitRoleSelector,
  isInteractionBlocked,
  readAriaLabelAttr,
  readDisabledSignals,
  readInteractionBlockers,
  readTitleAttr,
  registeredRowRole,
} from '../core/a11y';
import {
  isRenderedForAction,
  isVisibilityUnmeasured,
  readElementVisibility,
} from '../core/element-state';
import {
  VISIBILITY_UNMEASURED_TIMEOUT,
  visibleWaitTimeoutReason,
} from '../core/visible-wait-timeout';
import type { AssertionOutcome } from '../observation/outcome';
import { readLiveValue, readLiveText } from '../control/value-mutation';
import {
  pollWaitForElement,
  snapshotFromRegisteredElement,
  WAIT_FOR_ELEMENT_STATES,
  type WaitForElementState,
  type ElementSnapshot,
} from '../ai/wait-for-element';
import { isTypedWithKeys, textEntryControl } from '../core/element-kind';
import { buildActionFailureDetails, mapInternalErrorCode } from '../diagnostics';
import { describeUnknownAction, unknownActionContext } from '../control/actionVocabulary';
import { devControlsDisabledResponse, devControlsEnabled } from '../core/dev-controls';
import {
  applyMediaOverride,
  listMediaOverrides,
  restoreMediaOverrides,
} from '../control/media-override';
import { setTextVisibility } from '../control/text-visibility';
import { captureComponent, componentCaptureCommandResult } from '../control/component-capture';
import { listContexts } from '../specs/quality-contexts';
import {
  captureQualityBaseline,
  diffQualityBaseline,
  evaluateRegisteredQuality,
  qualityFailureCode,
} from '../specs/quality-request';
import {
  diffRegisteredDesignTokens,
  inferRegisteredStyleGuide,
  styleInferenceFailureCode,
} from '../specs/style-inference-request';
import { compareRegisteredDesigns, fingerprintRegistered } from '../specs/design-compare-request';
import { designCompareFailureCode } from '../specs/design-snapshot';
import type { SnapshotBaseline } from '../specs/quality-types';
import {
  designAuditOf,
  designFailureCode,
  designSnapshotOf,
  elementStylesOf,
  responsiveSnapshotsOf,
  viewportConstraintsOf,
} from '../specs/design-request';
import type { StyleGuideConfig } from '../specs/style-types';
import { sdkDispatch } from '../core/sdk-dispatch';
import { readControlBatchRequest, runControlBatch } from '../control/control-batch';
import {
  extractReactState,
  geometryNoReactInternals,
  noReactInternals,
} from '../control/extract-react-state';
import { buildSdkDiagnostics } from '../core/sdk-diagnostics';
import { elementHistoryCommand, recentEffectsCommand } from './history-commands';
import {
  checkNavigationUrl,
  isBareRouteName,
  navigationPathForm,
  originChangingPathMessage,
  parserNormalized,
  sameOriginPathOf,
  softNavigationPath,
  softResolutionBase,
} from '../core/navigation-url';
import { withComponentActionEvents, withElementActionEvents } from '../core/element-action-events';
import type { NavigationAdapter } from '../navigation/navigation-adapter';
import {
  getRoutesCommand,
  navigateByAdapterCommand,
  navigationRefusal,
  resolveNavigationAdapter,
} from './navigation-commands';
import {
  ELEMENT_ACTION_PAYLOAD_SHAPE,
  ELEMENT_READ_PAYLOAD_SHAPE,
  readElementActionPayload,
  readElementIdPayload,
  type ElementPayloadRefusal,
} from './element-command-payload';
import { evaluateVisionAssertions } from '../vision/dom-assertions';
import { VisionAssertRequestError } from '../vision/assertion-request';
import {
  createInstrumentUnavailable,
  fromCapture,
  isRecording,
  noCapture,
  noRenderLog,
  noteUnavailable,
} from '../core/instrument-unavailable';
import { replaceMethod } from '../core/replace-method';
import { watchHistory } from '../core/watch-history';
import { answerActionHistory, answerMetrics } from '../debug/metrics-source';
import {
  pageCaptureBaseline,
  pageCompareBaseline,
  pageEndErrorSession,
  pageErrorReport,
  pageErrorSessions,
  pageErrorSnapshots,
  pageHealthReport,
  pageStartErrorSession,
} from '../debug/page-error-reads';
import type { RenderLogEntryQuery } from '../render-log/select-entries';
import { readRenderLog, type ReadableRenderLog, type RenderLogSource } from '../render-log/source';
import {
  CONSOLE_ERRORS_QUERY_TYPES,
  ERROR_SNAPSHOTS_QUERY_TYPES,
  HEALTH_QUERY_TYPES,
  EVENT_WINDOW_QUERY_TYPES,
  RENDER_LOG_QUERY_TYPES,
  queryValueFailure,
  typedQuery,
  type QueryTypes,
} from '../core/query-values';

// ============================================================================
// Types
// ============================================================================

/**
 * A dispatcher refusal that names its cause with a `code`, so the relay's
 * thrown-error arm (`codeOfThrown`) classifies it by type and never by
 * wording. The message is the one a caller reads; reword it freely.
 */
class CommandDispatchError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'UNSUPPORTED_ACTION'
      | 'ELEMENT_NOT_FOUND'
      | 'VALIDATION_ERROR'
      | 'SIGNAL_NOT_FOUND'
  ) {
    super(message);
    this.name = 'CommandDispatchError';
  }
}

/** Registry interface for state management access */
export interface RegistryAccess {
  getAllStates?: () => unknown[];
  getState?: (id: string) => unknown;
  getActiveStates?: () => string[];
  activateState?: (id: string) => void;
  deactivateState?: (id: string) => void;
  getAllStateGroups?: () => unknown[];
  getStateGroup?: (id: string) => unknown;
  activateStateGroup?: (id: string) => void;
  deactivateStateGroup?: (id: string) => void;
  getAllTransitions?: () => unknown[];
  getTransition?: (id: string) => unknown;
  canExecuteTransition?: (id: string) => boolean;
  executeTransition?: (id: string) => Promise<unknown>;
  findPath?: (targets: string[]) => unknown;
  navigateTo?: (targets: string[]) => Promise<unknown>;
  getStateSnapshot?: () => unknown;
  find?: (criteria: unknown) => unknown;
}

/** Minimal interface for what useUIBridge() + context provides */
export interface BridgeAccess {
  elements: RegisteredElement[];
  getElement: (id: string) => RegisteredElement | undefined;
  components: Array<{
    id: string;
    name: string;
    description?: string;
    actions?: Array<{ id: string; name: string; description?: string }>;
    elementIds?: string[];
    getState?: () => unknown;
  }>;
  workflows: Array<{ id: string; name: string; description?: string; steps?: unknown[] }>;
  executeAction?: (elementId: string, request: unknown) => Promise<unknown>;
  executeComponentAction?: (componentId: string, request: unknown) => Promise<unknown>;
  runWorkflow?: (workflowId: string, request?: unknown) => Promise<unknown>;
  getWorkflowStatus?: (runId: string) => Promise<unknown>;
  /**
   * The page's render log, absent when none is running (the `renderLog`
   * feature is off). The hook's `getRenderLogEntries()` answers an empty list
   * then, so the commands read this instead and can refuse.
   */
  renderLog?: RenderLogSource;
  /**
   * Both answer `undefined` when no metrics collector runs (a provider with the
   * `debug` feature off, an injected runtime with `metrics: false`).
   */
  getMetrics?: () => unknown;
  getActionHistory?: () => unknown[] | undefined;
  find?: (options?: unknown) => Promise<unknown>;
  registry?: RegistryAccess;
}

/**
 * The verbs the relay's `executeElementAction` switch implements — the
 * accepted list its unknown-action refusal names when the element advertises
 * none (keep in step with the `switch (request.action)` cases below).
 */
const RELAY_ELEMENT_ACTIONS: readonly string[] = [
  'click',
  'hoverClick',
  'focus',
  'blur',
  'hover',
  'unhover',
  'scrollIntoView',
  'scroll',
  'toggle',
  'doubleClick',
  'rightClick',
  'middleClick',
  'type',
  'clear',
  'setValue',
  'select',
  'check',
  'uncheck',
  'submit',
  'reset',
  'sendKeys',
  'drag',
  'autocomplete',
  'setFiles',
];

/**
 * The verbs an unknown-verb refusal may list (and suggest) on this door: the
 * element's advertised actions that this relay actually runs, plus its custom
 * actions, so the suggestion is never a verb the relay would refuse in turn.
 * The switch below runs any verb it has a case for, whatever the element
 * advertises, so when the element advertises no verb the relay runs AND has no
 * custom actions (a content element, whose registry entry carries
 * `actions: []`, or one advertising only verbs the relay has no case for) the
 * refusal lists every verb the relay runs. A media element is not that case:
 * its row carries its kind's verbs (`core/element-kind`), like any other. An element with custom actions but
 * no runnable advertised verb lists only those, as the HTTP executor does.
 */
function relayAcceptedVerbs(
  registered: { actions?: readonly string[]; customActions?: Record<string, unknown> } | undefined
): string[] {
  const custom = Object.keys(registered?.customActions ?? {});
  const own = [
    ...(registered?.actions ?? []).filter((verb) => RELAY_ELEMENT_ACTIONS.includes(verb)),
    ...custom,
  ];
  return own.length > 0 ? own : [...RELAY_ELEMENT_ACTIONS, ...custom];
}
/** Browser-side global __UI_BRIDGE__ */
/** One form of `snapshotForms`, as `diffForms` takes it back. */
interface RelayFormSnapshot {
  id: string;
  fields: Record<string, { value: string; checked?: boolean }>;
}

interface UIBridgeGlobal {
  browserCapture?: BrowserCapture;
  consoleCapture?: BrowserCapture;
  navigationTracker?: NavigationTracker;
  shortcutTracker?: ShortcutTracker;
  modalDetector?: ModalDetector;
  toastCapture?: ToastCapture;
  relationshipTracker?: RelationshipTracker;
  dragDropDetector?: DragDropDetector;
  undoTracker?: UndoTracker;
  specs?: { getGlobalSpecStore: () => SpecStore };
  /** Optional client-side navigation handler (e.g., Next.js router.push) */
  navigateHandler?: (url: string) => void;
  /**
   * The app's navigation adapter, set by `<UIBridgeProvider navigation={…}>`
   * (or assigned by the app). `getRoutes` / `navigateByAdapter` read it
   * through `./navigation-commands.ts`.
   */
  navigationAdapter?: NavigationAdapter;
  /** Render log access for getRenderLog relay command */
  renderLog?: ReadableRenderLog;
  /**
   * The page's NetworkRequestTracker, when the app exposes one. The relay's
   * idle detector and interaction timeline listen on it; without it the relay
   * creates and installs its own.
   */
  networkTracker?: Pick<NetworkRequestTracker, 'onEvent'> &
    Partial<Pick<NetworkRequestTracker, 'getInFlight'>>;
}

interface BrowserCapture {
  /** `false` once it was uninstalled; an older SDK's capture does not say. */
  readonly isInstalled?: boolean;
  /** How often it has been stopped; an older SDK's capture does not say. */
  readonly stopCount?: number;
  getSince: (ts: number) => unknown[];
  getRecent: (n: number) => unknown[];
  getByType: (type: string) => unknown[];
  getConsoleSince: (ts: number) => unknown[];
  getConsoleRecent: (n: number) => unknown[];
  getFrameworkOverlays: () => unknown;
  getMemoryTrend: () => unknown;
  clear: () => void;
}
interface NavigationTracker {
  getCurrentPage: () => unknown;
  getRecentNavigations: () => unknown[];
}
interface ShortcutTracker {
  getSince?: (ts: number) => unknown[];
  getRecent?: (n: number) => unknown[];
}
interface ModalDetector {
  detect: () => unknown;
}
interface ToastCapture {
  getRecent: (n: number) => unknown[];
  getSince: (ts: number) => unknown[];
}
interface RelationshipTracker {
  declare: (source: string, target: string, type: string) => void;
  getRelationships: () => unknown[];
}
interface DragDropDetector {
  getSources: () => unknown[];
  getZones: () => unknown[];
}
interface UndoTracker {
  getState: () => unknown;
  setDeclaredState?: (state: unknown) => void;
  // The two execute arms are the whole point of registering a tracker: they
  // run the app's declared `onUndo` / `onRedo` handler and only fall back to a
  // synthetic Ctrl/Cmd+Z when none was declared. They were absent from this
  // structural type, so the relay arms below could not reach them and
  // hand-rolled a bare keydown instead — see `case 'executeUndo'`.
  executeUndo?: () => boolean;
  executeRedo?: () => boolean;
}
interface SpecStore {
  load?: (id: string, config: unknown) => void;
  get?: (id: string) => unknown;
  getAll?: () => unknown[];
}

// Intent store (globalThis-backed for HMR persistence)
function getIntentStore(): Map<string, unknown> {
  const g = globalThis as unknown as { __UI_BRIDGE_INTENTS__?: Map<string, unknown> };
  if (!g.__UI_BRIDGE_INTENTS__) g.__UI_BRIDGE_INTENTS__ = new Map();
  return g.__UI_BRIDGE_INTENTS__;
}

// Payload type alias
type P = Record<string, unknown>;

// ============================================================================
// Helpers
// ============================================================================

function getBridge(): UIBridgeGlobal {
  return (globalThis as unknown as { __UI_BRIDGE__?: UIBridgeGlobal }).__UI_BRIDGE__ ?? {};
}

function getRecoverySuggestions(errorCode: string) {
  switch (errorCode) {
    case 'ELEMENT_NOT_FOUND':
      return [
        {
          suggestion: 'Wait for the page to fully load',
          confidence: 0.7,
          retryable: true,
        },
        {
          suggestion: 'Use a different description for the element',
          confidence: 0.8,
          retryable: false,
        },
      ];
    case 'ELEMENT_NOT_VISIBLE':
      return [
        {
          suggestion: 'Scroll to make the element visible',
          confidence: 0.9,
          retryable: true,
        },
        {
          suggestion: 'Close any blocking modals or popups',
          confidence: 0.8,
          retryable: true,
        },
      ];
    case 'ELEMENT_NOT_ENABLED':
      return [
        { suggestion: 'Fill in required fields first', confidence: 0.8, retryable: false },
        { suggestion: 'Wait for the element to become enabled', confidence: 0.6, retryable: true },
      ];
    default:
      return [
        {
          suggestion: 'Try a different approach or check the page state',
          confidence: 0.5,
          retryable: false,
        },
      ];
  }
}

/**
 * The relay's NO_SCROLL_EFFECT failure, shaped like the executor's: top-level
 * `code`, `failureDetails.errorCode`, and `scrollInfo` (when measured) in
 * `failureDetails.context`.
 */
function createNoScrollEffectFailure(
  id: string,
  message: string,
  startTime: number,
  scrollInfo?: unknown
) {
  const failure = createActionFailure(id, NO_SCROLL_EFFECT, message, startTime);
  return {
    ...failure,
    code: NO_SCROLL_EFFECT,
    failureDetails: {
      ...failure.failureDetails,
      context: { action: 'scroll', scrollInfo },
    },
  };
}

function createActionFailure(
  id: string,
  errorCode: string,
  message: string,
  startTime: number,
  elementState?: unknown
) {
  return {
    success: false,
    error: message,
    failureDetails: {
      errorCode,
      message,
      elementId: id,
      selectorsTried: [`registry:${id}`],
      elementState,
      suggestedActions: getRecoverySuggestions(errorCode),
      retryRecommended: ['ELEMENT_NOT_VISIBLE', 'ACTION_TIMEOUT'].includes(errorCode),
      durationMs: performance.now() - startTime,
    },
    durationMs: performance.now() - startTime,
    timestamp: Date.now(),
  };
}

// `createInstrumentUnavailable` / `noCapture` live in `../core/instrument-unavailable`,
// shared with the direct HTTP transport (`server/handlers.ts`).
const noIdleDetector = () =>
  createInstrumentUnavailable(
    'IDLE_DETECTOR_UNAVAILABLE',
    'No idle detector is available in this page, so whether it is idle is UNKNOWN (not idle)'
  );
/** What is missing on a page whose `fetch` cannot be replaced (`../core/replace-method.ts`). */
const FETCH_NOT_REPLACEABLE = "This page's fetch cannot be replaced";
/** A detector is present but lacks the method this action needs. */
const idleDetectorLacks = (method: 'waitForSignal' | 'waitFor', subject: string) =>
  createInstrumentUnavailable(
    'IDLE_DETECTOR_UNAVAILABLE',
    `The idle detector in this page has no ${method} method, so whether ${subject} is UNKNOWN (not idle)`
  );

/**
 * The relay's refusal envelope for a click `getClickRefusal` blocked, from the
 * pre-dispatch guard. (`submit` used to share it through a no-form click
 * fallback; that fallback is gone — a form-less `submit` is the element-kind
 * refusal.)
 */
function createClickRefusalFailure(
  id: string,
  action: string,
  refusal: NonNullable<ReturnType<typeof getClickRefusal>>,
  startTime: number
) {
  const failure = createActionFailure(
    id,
    'ELEMENT_NOT_ENABLED',
    `Element ${id} is disabled (${refusal.reasons.join(', ')}); ${action} was not dispatched`,
    startTime,
    refusal.signals
  );
  // Waiting never clears a hover-gated `pointer-events: none`; the verb that
  // drives it is `hoverClick`. Lead with that advice.
  if (refusal.reasons.includes('pointer-events:none')) {
    failure.failureDetails.suggestedActions.unshift({
      suggestion:
        'The control is pointer-events:none — if it is revealed on hover, use the hoverClick action',
      confidence: 0.9,
      retryable: true,
    });
  }
  return failure;
}

/**
 * The relay's refusal envelope for a click-like action whose target another
 * element was measured covering (`refuseWhenBlocked`): the executor's code,
 * fields and message, from the same catalog builder.
 */
function createBlockedFailure(
  id: string,
  action: string,
  reading: BlockedReading,
  startTime: number
) {
  const message = blockedMessage(action, reading);
  const durationMs = performance.now() - startTime;
  return {
    success: false,
    error: message,
    failureDetails: {
      ...buildActionFailureDetails('UB-ELEM-BLOCKED', message, {
        elementId: id,
        occludedBy: reading.occludedBy,
        occludedPct: reading.occludedPct,
        durationMs,
      }),
      selectorsTried: [`registry:${id}`],
    },
    durationMs,
    timestamp: Date.now(),
  };
}

/** A failed `clickByText` / `clickBySelector`: a covered target also names its occluder. */
function createClickByFailure(r: {
  error: string;
  code: string;
  occludedBy?: string;
  occludedPct?: number;
}) {
  return {
    success: false,
    error: r.error,
    code: r.code,
    ...(r.occludedBy === undefined ? {} : { occludedBy: r.occludedBy, occludedPct: r.occludedPct }),
  };
}

/**
 * The relay's typed element-kind refusal: a built-in verb has no arm for this
 * element (`control/element-arms.ts`). `failureDetails.context.refusal` carries
 * the same `'element-kind'` marker the HTTP executor's refusal does, so a
 * caller keys on it whichever door it reached; `errorCode` stays the relay's
 * `UNSUPPORTED_ACTION`.
 */
function createKindRefusalFailure(
  id: string,
  action: string,
  refusal: ElementKindRefusal,
  startTime: number
) {
  const failure = createActionFailure(id, 'UNSUPPORTED_ACTION', refusal.message, startTime);
  return {
    ...failure,
    failureDetails: {
      ...failure.failureDetails,
      context: { action, refusal: refusal.refusal },
    },
  };
}

/**
 * The relay's envelope for a param-gate refusal (`core/param-gate.ts`): the
 * gate's own `errorCode` (`UB-ACTION-REJECTED` or `UB-VALIDATION-ERROR`, the
 * codes the executor answers on every door), with `invalidParams` or the
 * schema fault beside it. Nothing was dispatched.
 */
function createParamGateFailure(
  id: string,
  action: string,
  refusal: ParamGateRefusal,
  startTime: number
) {
  const failure = createActionFailure(id, refusal.errorCode, refusal.message, startTime);
  return {
    ...failure,
    // Hoisted like the executor's and both native executors' refusal.
    code: refusal.errorCode,
    failureDetails: {
      ...failure.failureDetails,
      ...(refusal.errorCode === 'UB-ACTION-REJECTED'
        ? {
            invalidParams: refusal.invalidParams,
            context: { action, invalidParams: refusal.invalidParams },
          }
        : { context: { action, paramSchemaFault: refusal.paramSchemaFault } }),
    },
  };
}

/**
 * Finish an `INVALID_REQUEST` failure for a payload the element-command
 * grammar refused (`./element-command-payload.ts`): `failureDetails` gains the
 * shape the command expects and the keys it received, and the first suggested
 * recovery is to resend in that shape. Nothing was looked up, so no selector
 * was tried.
 */
function withPayloadGrammar(
  failure: ReturnType<typeof createActionFailure>,
  refusal: ElementPayloadRefusal,
  expectedPayload: string
) {
  return {
    ...failure,
    failureDetails: {
      ...failure.failureDetails,
      selectorsTried: [],
      expectedPayload,
      receivedKeys: refusal.receivedKeys,
      suggestedActions: [
        {
          suggestion: `Resend the payload as ${expectedPayload}`,
          confidence: 0.95,
          retryable: true,
        },
        ...failure.failureDetails.suggestedActions,
      ],
    },
  };
}

/**
 * Fallback resolution chain for stale element IDs.
 *
 * When an action targets an element ID that no longer exists in the registry
 * (e.g., after a React re-render replaced the DOM node), this chain tries
 * progressively less precise strategies to find the replacement element:
 *
 *   1. data-ui-bridge-id DOM attribute match
 *   2. Fingerprint match via resolveStableRef (checks current registry + semantic path)
 *   3. If a match is found, transparently returns the new RegisteredElement
 *   4. If not, returns undefined (caller should return the existing "element not found" error)
 */
function resolveElementWithFallback(id: string): RegisteredElement | undefined {
  const registry = getGlobalRegistry();

  // Strategy 1: Direct registry lookup (already tried by caller, but cheap)
  const direct = registry.getElement(id);
  if (direct) return direct;

  // Strategy 2: data-ui-bridge-id DOM attribute match
  if (typeof document !== 'undefined') {
    try {
      const byAttr = document.querySelector(
        `[data-ui-bridge-id="${CSS.escape(id)}"]`
      ) as HTMLElement | null;
      if (byAttr) {
        const registered = registry.findByDOMElement(byAttr);
        if (registered && registered.mounted) return registered;
      }
    } catch {
      // Invalid selector — skip
    }
  }

  // Strategy 3: Fingerprint match via resolveStableRef
  // Build a minimal StableElementRef from just the ID and attempt resolution
  // through the full resolution chain (fingerprint + semantic path)
  const syntheticRef: StableElementRef = {
    id,
    idStrategy: 'prefer-existing',
    primaryId: id,
    fingerprint: '', // unknown — resolveStableRef will skip fingerprint match with empty hash
    semanticPath: '',
    lastSeenAt: 0,
  };
  const resolved = resolveStableRef(syntheticRef);
  if (resolved) return resolved.element;

  return undefined;
}

/**
 * The node a relay read may treat as `el`'s OWN. A geometry element (a 3D
 * entity drawn in a canvas) has none: its `element` is a host canvas shared
 * by every entity there, whose attributes, text, visibility and layout are
 * not the entity's.
 */
function ownNodeOf(el: RegisteredElement): HTMLElement | SVGElement | null {
  return isGeometryElement(el) ? null : (el.element ?? null);
}

/**
 * The relay's six pointer verbs on `dom`, at `params.position` (its centre
 * when unset) — the same primitives as the executor's `performPointerVerb`.
 * A DOM element's `executeElementAction` and a geometry element's pointer arm
 * (`executeGeometryElementAction`) both dispatch through here, so a click on
 * an entity is the relay's click on its host canvas.
 *
 * - `click` / `doubleClick`: behind the click arm (a `<details>` is clicked
 *   through its `<summary>`, refused without one), the shared primary-click
 *   sequence (`control/pointer-input.ts`), whose press focuses after an
 *   un-prevented `mousedown`; `doubleClick` is that sequence with a click
 *   count of 2.
 * - `hoverClick`: composite reveal-then-click for a control whose
 *   interactivity is gated behind a CSS `:hover` / Tailwind `group-hover` rule
 *   (the runner's `ZoneHoverActions` toolbar is the canonical case). The click
 *   arm first, so a refusal changes nothing; then the real CSS `:hover` is
 *   forced on the target and its ancestors (`forced-hover.ts`) with the enter
 *   events and the pointer move, the transitions it started are awaited, and
 *   the click is dispatched at the same point — on the element, which a
 *   dispatched event reaches whatever its `pointer-events`.
 * - `hover`: forces the real CSS `:hover` and HOLDS it (until `unhover`, the
 *   next hover, a dispatched write-class action, or `holdMs`); the enter
 *   events and the pointer move cover JS-driven reveals and canvas handlers.
 * - `rightClick` / `middleClick`: the secondary and auxiliary clicks.
 *
 * `onHoverApplied` receives the forced hover's report as soon as it is
 * applied, so a click that then throws still reports it. A `refusal` touched
 * nothing on the page. `refuseAfterHover` (a DOM element's dispatch) may answer
 * the failure of a `hoverClick` whose target is covered, or gone, once the
 * hover has revealed it: the hover WAS applied, the click was not. A geometry
 * element's reader hit-tests and refuses for itself.
 */
async function dispatchRelayPointerVerb(
  dom: HTMLElement | SVGElement,
  action: GeometryPointerVerb,
  params: Record<string, unknown> | undefined,
  revealSource: ForcedPseudoElementSource,
  onHoverApplied: (applied: ForcedPseudoReport) => void,
  hooks: {
    beforeDispatch?: () => void;
    refuseAfterHover?: (target: HTMLElement | SVGElement) => Promise<object | null>;
  } = {}
): Promise<
  | { ok: true }
  | { ok: false; refusal: ElementKindRefusal; failure: null }
  | { ok: false; refusal: null; failure: object }
> {
  const { beforeDispatch } = hooks;
  const mouse = params as MouseAction | undefined;
  switch (action) {
    case 'click':
    case 'doubleClick': {
      const clickArm = clickTargetArm(dom);
      if (!clickArm.ok) return { ok: false, refusal: clickArm, failure: null };
      await primaryClick(
        clickArm.target,
        action === 'doubleClick' ? { ...mouse, clickCount: 2 } : mouse,
        { beforeGroup: beforeDispatch }
      );
      return { ok: true };
    }
    case 'hoverClick': {
      const clickArm = clickTargetArm(dom);
      if (!clickArm.ok) return { ok: false, refusal: clickArm, failure: null };
      const applied = await forcePseudoState(dom, 'hover', {
        ...forcedHoverTiming(params),
        registry: revealSource,
        afterMark: () => {
          // A throwing hook never skips the enter chain (`afterMark`'s caller
          // swallows a throw).
          try {
            beforeDispatch?.();
          } finally {
            dispatchHoverEnterChain(clickArm.target, mouse);
          }
        },
      });
      onHoverApplied(applied);
      const failure = await hooks.refuseAfterHover?.(clickArm.target);
      if (failure) return { ok: false, refusal: null, failure };
      // After the hover's settle, which may have waited frames, the click
      // runs the hook before each of its own groups.
      await primaryClick(clickArm.target, mouse, { beforeGroup: beforeDispatch });
      return { ok: true };
    }
    case 'hover': {
      const applied = await forcePseudoState(dom, 'hover', {
        ...forcedHoverTiming(params),
        registry: revealSource,
        afterMark: () => {
          try {
            beforeDispatch?.();
          } finally {
            dispatchHoverEnterChain(dom, mouse);
          }
        },
      });
      onHoverApplied(applied);
      return { ok: true };
    }
    case 'rightClick':
      beforeDispatch?.();
      dispatchRightClick(dom, mouse);
      return { ok: true };
    case 'middleClick':
      beforeDispatch?.();
      dispatchMiddleClick(dom, mouse);
      return { ok: true };
  }
}

/**
 * The relay's `executeElementAction` arm for a geometry element, through the
 * SAME {@link geometryElementArm} the executor uses: its own custom action
 * runs its handler; a pointer verb on an entity with a `pointerTarget` reader
 * runs the relay's own pointer verb on the host canvas at the reader's point
 * (`params.position`, the caller's other params kept) and reports that point
 * as `pointerTarget`; a reader refusal answers `success: false` with the
 * reader's `code` hoisted and nothing dispatched; any other built-in verb is
 * the typed element-kind refusal; a custom action on an entity whose reading
 * says `hidden` is refused as not visible. The preconditions come from the
 * reading — the host canvas's visibility and disabled state are never
 * consulted.
 */
async function executeGeometryElementAction(
  id: string,
  el: GeometryRegisteredElement,
  action: string,
  params: Record<string, unknown> | undefined,
  startTime: number,
  snapshotFreshness: SnapshotFreshness | undefined,
  revealSource: ForcedPseudoElementSource
) {
  const arm = geometryElementArm(el, action);
  if (!arm.ok) {
    if (arm.refusal === 'geometry-pointer') {
      // The reader's own code (`entity_occluded`, …), hoisted as a component
      // refusal's is; its fields ride in `context`. Nothing was dispatched.
      const failure = createActionFailure(id, 'ACTION_REJECTED', arm.message, startTime);
      return {
        ...failure,
        code: arm.code,
        failureDetails: {
          ...failure.failureDetails,
          // The reader's fields first: `action`, `refusal` and `code` are the door's.
          context: { ...arm.fields, action, refusal: arm.refusal, code: arm.code },
        },
      };
    }
    if (arm.refusal === 'not-rendered') {
      return createActionFailure(
        id,
        'ELEMENT_NOT_VISIBLE',
        `Element ${id} exists but is not visible`,
        startTime
      );
    }
    if (arm.refusal === 'disabled') {
      // The same envelope a disabled DOM control's refusal uses.
      return createActionFailure(
        id,
        'ELEMENT_NOT_ENABLED',
        `Element ${id} is disabled (its app marks the entity disabled); ${action} was not dispatched`,
        startTime,
        { disabled: true, entityDisabled: true }
      );
    }
    return createKindRefusalFailure(id, action, arm, startTime);
  }
  if ('pointer' in arm) {
    return executeGeometryPointerArm(
      id,
      action as GeometryPointerVerb,
      arm.pointer,
      params,
      startTime,
      snapshotFreshness,
      revealSource
    );
  }
  const gate = gateActionParams(arm.paramSchema, params, getDefaultParamValidationMode(), {
    action,
    ownerKind: 'element',
    ownerId: id,
  });
  if (!gate.ok) return createParamGateFailure(id, action, gate, startTime);
  let heldRelease: ForcedPseudoReleaseReport | undefined;
  const actuation = ActuationRecorder.forHandlerWithoutBox('geometry-entity').report();
  try {
    const result = await arm.handler(params, { signal: inertAbortSignal() });
    heldRelease = await releaseHeldAfterDispatch(action);
    return {
      success: true,
      action,
      elementId: id,
      result,
      snapshotFreshness,
      ...(heldRelease ? { forcedHover: { released: heldRelease } } : {}),
      actuation,
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
    };
  } catch (err) {
    heldRelease = await releaseHeldAfterDispatch(action);
    const handlerError = readHandlerErrorEnvelope(err);
    const failure = createActionFailure(
      id,
      'ACTION_REJECTED',
      `Action failed: ${(err as Error).message}`,
      startTime
    );
    const released = {
      ...(heldRelease ? { forcedHover: { released: heldRelease } } : {}),
      actuation,
    };
    if (!handlerError) return { ...failure, ...released };
    return {
      ...failure,
      code: handlerError.code,
      failureDetails: {
        ...failure.failureDetails,
        context: { action, code: handlerError.code, ...handlerError.fields },
      },
      ...released,
    };
  }
}

/**
 * A geometry element's pointer arm on the relay: the verb on the host canvas
 * at the reader's point, through {@link dispatchRelayPointerVerb}. From the
 * reader's answer to the first dispatched event nothing waits on a timer or a
 * frame for the four clicks; `hover` / `hoverClick` that REPLACE a held hover
 * first release it, which waits a frame (`forced-hover.ts` `settleAfter`).
 */
async function executeGeometryPointerArm(
  id: string,
  action: GeometryPointerVerb,
  pointer: GeometryPointerArm['pointer'],
  params: Record<string, unknown> | undefined,
  startTime: number,
  snapshotFreshness: SnapshotFreshness | undefined,
  revealSource: ForcedPseudoElementSource
) {
  let forcedHover: ForcedHoverActionReport | undefined;
  const released = async () => {
    const heldRelease = await releaseHeldAfterDispatch(action);
    if (heldRelease) forcedHover = { ...forcedHover, released: heldRelease };
  };
  const actuation = ActuationRecorder.forGeometryPointer(
    action,
    params,
    pointer.target.detail
  ).report();
  // A hover's enter events are sent even when its hook throws; a press's are not.
  let pressed = action === 'hover' || action === 'hoverClick';
  try {
    const out = await dispatchRelayPointerVerb(
      pointer.host,
      action,
      { ...params, position: pointer.position },
      revealSource,
      (applied) => {
        forcedHover = { applied };
      },
      {
        beforeDispatch: () => {
          pointer.beforeDispatch?.();
          pressed = true;
        },
      }
    );
    // A refusal touched nothing, so it keeps a held hover.
    if (!out.ok && out.refusal) return createKindRefusalFailure(id, action, out.refusal, startTime);
  } catch (err) {
    await released();
    const failure = createActionFailure(
      id,
      'ACTION_REJECTED',
      `Action failed: ${(err as Error).message}`,
      startTime
    );
    return {
      ...failure,
      ...(forcedHover ? { forcedHover } : {}),
      ...(pressed ? { actuation } : {}),
    };
  }
  await released();
  return {
    success: true,
    action,
    elementId: id,
    snapshotFreshness,
    ...(forcedHover ? { forcedHover } : {}),
    pointerTarget: pointer.target,
    actuation,
    durationMs: performance.now() - startTime,
    timestamp: Date.now(),
  };
}

/**
 * The scroll container `pageScroll` names by id: the registered node, else a
 * node found by identifier. A geometry element names none — its `element` is
 * the host canvas, which is not the container the caller meant.
 */
function scrollContainerOf(
  id: string,
  entry: RegisteredElement | undefined
): HTMLElement | SVGElement | null {
  if (isGeometryElement(entry)) return null;
  return entry?.element ?? findElementByIdentifier(id) ?? null;
}

/**
 * The ONE `DefaultActionExecutor` behind the Tauri IPC channel.
 *
 * Plan `2026-08-20-ui-bridge-action-declaration-shape`. The two
 * component-action commands below used to resolve the action off the registry
 * and call `action.handler(params)` **directly**, bypassing the executor
 * entirely — so on this channel there was no `paramSchema` validation, no
 * `runAbortable` race, no `signal` and no `timeoutMs`. That made it a FOURTH
 * invocation seam the plan's census missed, and it is not a marginal one: the
 * Tauri IPC channel is half of UI Bridge's dual-channel design and the half a
 * Tauri app actually uses.
 *
 * Routing through the executor rather than re-implementing the three guards
 * inline is the point — a fourth inline copy is how the first three drifted.
 *
 * Memoized per registry instance (a `WeakMap`, so a discarded registry in a
 * test does not pin an executor). `DefaultActionExecutor`'s constructor is
 * cheap; it builds an `ErrorImpactAssessor` only when a `document` exists.
 */
const IPC_EXECUTORS = new WeakMap<object, DefaultActionExecutor>();

function ipcActionExecutor(registry: ReturnType<typeof getGlobalRegistry>): DefaultActionExecutor {
  const existing = IPC_EXECUTORS.get(registry);
  if (existing) return existing;
  const created = new DefaultActionExecutor(registry);
  IPC_EXECUTORS.set(registry, created);
  return created;
}

/**
 * Invoke a component action through {@link ipcActionExecutor} and answer with
 * the executor's response whole.
 *
 * Whole, not a hand-listed envelope. The list this replaced first left out
 * `effectVerification`, which made every component action driven through the
 * relay unverifiable. It still left out `stack`, and it would have dropped the
 * next field added to `ComponentActionResponse` the same way. The direct
 * server route already returns the executor's response unchanged, so the two
 * channels now answer alike.
 *
 * The executor waits after the action with the relay's own idle detector
 * ({@link loadIdleDetector}, which follows the registry's signals, a scene's
 * `scene:<sceneId>` among them). The detector is resolved only for a request
 * whose `waitAfter` asks, so an action that asks for no wait installs no
 * network tracker. A wait this door cannot run as sent is refused before the
 * executor runs anything, bound to what the runner's command budget leaves a
 * wait (`control/wait-after.ts`). That pre-check is what refuses `waitAfter`
 * when the detector fails to load, and its refusal names why. The shared
 * executor is then given the detector the pre-check read, or `null`, so its
 * wait runs on what was checked and it never keeps a detector from an earlier
 * call. The detector is leased until the executor answers, so a network-source
 * change while the wait runs parks it rather than destroying it under the wait.
 * `waitAfterDeadline` is the door's deadline (its arrival plus
 * `MAX_ACTION_WAIT_TIMEOUT_MS`, or a batch's), which the executor caps the wait
 * at.
 */
async function runComponentActionViaExecutor(
  registry: ReturnType<typeof getGlobalRegistry>,
  componentId: string,
  request: ComponentActionRequest,
  waitAfterDeadline: number
): Promise<ComponentActionResponse> {
  const startTime = performance.now();
  const load = requestFieldAsks('value', request.waitAfter) ? await loadIdleDetector() : undefined;
  try {
    const detector = load?.detector ?? null;
    const executor = ipcActionExecutor(registry);
    executor.setIdleDetector(detector);
    const refusal = waitAfterRefusal(
      request,
      detector,
      { maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS },
      load?.failure
    );
    if (refusal) return componentWaitAfterRefusalResponse(componentId, request, refusal, startTime);
    return await executor.executeComponentAction(componentId, request, { waitAfterDeadline });
  } finally {
    load?.release();
  }
}

/**
 * Answer one component action command: the page's two command arms
 * (`execute_component_action`, `executeComponentAction`) differ only in how
 * they read their payload.
 *
 * The run, not-found answers included, sits between its `action:*` events on
 * the registry (`../core/element-action-events.ts`), so the page's action
 * history records it. A payload whose component id or action is not a
 * non-empty string names nothing to record and runs without events.
 *
 * It goes through the executor, not the action's own handler — see
 * {@link ipcActionExecutor}. The lookups here stay only because they produce
 * this channel's richer not-found prose; the executor re-resolves both and
 * would answer identically.
 */
async function runComponentActionCommand(
  registry: ReturnType<typeof getGlobalRegistry>,
  componentId: unknown,
  request: Partial<ComponentActionRequest>,
  waitAfterDeadline: number
): Promise<unknown> {
  const id = componentId as string;
  const actionId: unknown = request.action;
  const run = async (): Promise<unknown> => {
    const comp = registry.getComponent(id);
    if (!comp) {
      return {
        success: false,
        error: inProcessComponentNotFoundMessage(id),
        timestamp: Date.now(),
      };
    }
    const action = comp.actions.find((a) => a.id === actionId);
    if (!action) {
      return {
        success: false,
        error: `Action "${actionId}" not found on component "${id}". Available actions: ${comp.actions.map((a) => a.id).join(', ')}`,
        timestamp: Date.now(),
      };
    }
    return runComponentActionViaExecutor(
      registry,
      id,
      { ...request, action: action.id },
      waitAfterDeadline
    );
  };
  const named =
    typeof componentId === 'string' &&
    componentId.length > 0 &&
    typeof actionId === 'string' &&
    actionId.length > 0;
  return named ? withComponentActionEvents(registry, componentId, actionId, run) : run();
}

/**
 * Phase 1.1 (plan 2026-05-03) — enriched component-not-found message for
 * the four in-process call sites. Uses the global registry to source
 * available components, route, and Phase-1.2 byRoute metadata, then
 * defers to `buildComponentNotFoundError` so every site emits the same
 * shape (with cross-route hint when applicable).
 */
function inProcessComponentNotFoundMessage(id: string): string {
  let available: string[] = [];
  let byRoute: Record<string, { count: number; ids: string[] }> | undefined;
  let currentRoute: string | undefined;
  try {
    const reg = getGlobalRegistry();
    available = reg.getAllComponents().map((c) => c.id);
    try {
      byRoute = reg.getCountsByRoute();
    } catch {
      byRoute = undefined;
    }
  } catch {
    // Registry probe failed — fall through with empties.
  }
  if (typeof window !== 'undefined' && window.location?.pathname) {
    currentRoute = window.location.pathname;
  }
  return buildComponentNotFoundError(id, available, byRoute, currentRoute);
}

/**
 * Serialize one registered element for the `find` / `discover` relay reply.
 *
 * This is a SECOND producer of the find shape — the injected / CDP-driven
 * path (qontinui-web and anything else driven through the relay) — running
 * alongside the executor's own `find()` in `control/action-executor.ts`. Both
 * feed the same consumer folds, so both must emit the same identity fields:
 *
 * - **`registeredAt`** — WHICH MOUNT the element belongs to. Without it the
 *   `generation` half of every downstream signature (the runner's
 *   `SnapshotSignature`, `core/snapshot-signature.ts`) folds ids alone, and a
 *   same-shape remount is invisible: the ids survive by design
 *   (`preserveIdAcrossRemount`) and the text is identical, so the fold reports
 *   "nothing changed" about a subtree that was destroyed and rebuilt.
 * - **`category`** — part of the `content` half of the same fold, and the
 *   discriminator every `interactive` / `content` / `media` filter reads.
 *
 * Both were missing here while the direct path emitted them, which made the
 * whole staleness story silently inert on exactly the consumers that are not
 * the runner's own frontend.
 *
 * - **`customActions`** — the element's APP-DEFINED actions. Same class of
 *   defect, found the same way: this producer and the executor's `find()` both
 *   emitted `actions` alone, so a discover consumer read `actions: []` off a
 *   pane that dispatches five custom actions and concluded it supported
 *   nothing — while `POST /element/<id>/action` executed all five. Kept in its
 *   own field rather than merged into `actions`, and produced by the ONE
 *   canonical projection (`core/element-actions.ts`
 *   `serializeElementCustomActions`) rather than an inline expression of its
 *   own — including the undefined-for-none convention, and the
 *   `SerializedElementAction` object shape the projection widened to on
 *   2026-09-11. An inline copy here would have to be re-found and re-fixed on
 *   every future shape change; a call cannot drift.
 */
function elementToFindResult(
  e: RegisteredElement,
  // The read the find filter already made for this row (`reportedState`),
  // else the caller's own `getState()`, so a kept row's state is read once
  // and reports what decided it.
  state: ElementState
) {
  return {
    id: e.id,
    type: e.type,
    // §4.6: the label is scraped on auto-registered elements — on a media
    // element it IS the alt text or file name — so it is scrubbed like every
    // other projection's.
    label: scrubContent(e.label, e.element),
    // A geometry element has no node of its own: tag, role and name come from
    // its registration, never from the host canvas (§4.6 still scrubs by the
    // host's boundary — an entity drawn in a redacted canvas is inside it).
    tagName: isGeometryElement(e) ? GEOMETRY_TAG_NAME : e.element.tagName.toLowerCase(),
    // The registered row role (`registeredRowRole`, `core/a11y`): an explicit
    // recognised role, then the tag's implicit W3C role, then the registration
    // hint, then an unrecognised computed role, then the raw hint — the same
    // value `/control/elements` and `serializeRegisteredElement` report. There
    // is no kind fallback: a role-less element with no hint reports none. A
    // geometry element passes no node, so its registration hint decides.
    role: registeredRowRole(isGeometryElement(e) ? undefined : e.element, e.role),
    // §4.6: accessibleName reaches the client — scrub the scraped aria-label
    // (and the label fallback) against the element's boundary.
    accessibleName: scrubContent(
      isGeometryElement(e) ? geometryName(e) : (readAriaLabelAttr(e.element) ?? e.label),
      e.element
    ),
    actions: e.actions,
    customActions: serializeElementCustomActions(e.customActions),
    state,
    registered: true,
    registeredAt: e.registeredAt,
    category: e.category,
    // A geometry row's domain kind, scrubbed by the host's verdict (D12).
    ...geometryEntityKindField(e, verdictOf(e.element)),
    stableRef: createStableRef(e),
    // The media row's observation, scrubbed against the element's own
    // verdict. This producer emitted none until ui-bridge 0.33.0, so a media
    // find over the relay carried its facts only inside `state`.
    mediaMetadata: scrubMediaMetadata(e.mediaMetadata, verdictOf(e.element)),
  };
}

/**
 * A network event source: what the relay's idle detector and timeline subscribe
 * to. `null` where the relay cannot watch the page's requests, because the page's
 * `fetch` or `XMLHttpRequest` cannot be replaced: the relay then has no idle
 * detector (whether the page is idle is UNKNOWN), and its timeline does not name
 * `network` as observed.
 */
type RelayNetworkSource = NetworkActivitySource | null;

/**
 * The relay's NetworkRequestTracker: the app's own (`__UI_BRIDGE__.
 * networkTracker`) when it set one, else ONE tracker this dispatcher creates
 * and installs lazily. Resolved once per relay call; the idle detector and the
 * relay ChangeTracker both listen on the resolved tracker — through
 * {@link withoutRelayTraffic}, never by changing its config — mirroring
 * `createHandlers` in `server/handlers.ts`.
 */
let relayNetworkTracker: NetworkRequestTracker | null = null;
/** Whether the page's console has been told that its requests cannot be watched. */
let relayNetworkRefusalLogged = false;

function resolveRelayNetworkTracker(): RelayNetworkSource {
  const appTracker = getBridge().networkTracker;
  if (appTracker) return appTracker;
  if (!relayNetworkTracker) {
    // The relay's own endpoints bypass this tracker entirely (straight to the
    // original fetch): its long-lived SSE stream is never wrapped, and the
    // relay's Authorization header never lands in an entry.
    const tracker = new NetworkRequestTracker({ ignore: isRelayOwnTraffic });
    try {
      tracker.install();
    } catch (error) {
      // Once: every command tries again.
      if (!relayNetworkRefusalLogged) {
        relayNetworkRefusalLogged = true;
        noteUnavailable("the relay cannot watch this page's requests:", error);
      }
      return null;
    }
    relayNetworkTracker = tracker;
  }
  return relayNetworkTracker;
}

/**
 * Start watching the page's requests now rather than at the first command that
 * asks, so a wait knows about the requests the page sent before it. For a runtime
 * that is in the page before the page's own code. Returns what stops it: the
 * relay's own tracker then forwards only, and a wrapper the page put on top of it
 * stays. A no-op where the app has a tracker, or its requests cannot be watched.
 */
export function startRelayNetworkTracking(): () => void {
  const source = resolveRelayNetworkTracker();
  const tracker = relayNetworkTracker;
  if (!tracker || source !== tracker) return () => {};
  return () => {
    if (relayNetworkTracker === tracker) relayNetworkTracker = null;
    try {
      tracker.destroy({ onlyIfOurs: true });
    } catch {
      // The page locked its fetch since: the tracker left in place only forwards.
    }
  };
}

/**
 * An adapter over `source` that drops the relay's own endpoints
 * (`isRelayOwnTraffic`): the transport carrying a command is not page
 * activity. Works for an app-supplied tracker without touching its config.
 */
function withoutRelayTraffic(
  source: NonNullable<RelayNetworkSource>
): NonNullable<RelayNetworkSource> {
  return {
    onEvent: (callback) =>
      source.onEvent((event) => {
        if (!isRelayOwnTraffic(event.entry.request.url)) callback(event);
      }),
    getInFlight: () =>
      (source.getInFlight?.() ?? []).filter((entry) => !isRelayOwnTraffic(entry.request.url)),
    bodies: source.bodies && withoutRelayBodies(source.bodies),
    get observedSince() {
      return source.observedSince;
    },
  };
}

function withoutRelayBodies(bodies: OpenBodySource): OpenBodySource {
  return {
    list: () => bodies.list().filter((body) => !isRelayOwnTraffic(body.url)),
    onChange: (listener) => bodies.onChange(listener),
    progressed: () => bodies.progressed(),
    watchProgress: () => bodies.watchProgress(),
  };
}

// Idle detector (lazy), always over the currently resolved network tracker:
// rebuilt when that tracker changes, so idle and timeline never disagree. Every
// relay wait leases the detector it waits on, and a rebuild
// parks a detector that still has leases instead of destroying it under them:
// it is destroyed when its last lease is released. A destroyed detector would
// end an 'idle' or array wait as a success once its stable window passed. The
// waits that lease: `waitAfter` on the element and component doors, the
// `waitForIdle` / `waitForSignalIdle` / `waitForTargets` commands and the
// pre-read settle (`loadIdleDetector`, released in a `finally`), and the relay
// ChangeTracker's settle, whose detector is leased for each `executeWithDiff`
// it runs (`leaseRelayTrackerIdleDetector`). A read that does not wait (the
// idle status) takes no lease. The relay ChangeTracker is rebuilt when its
// source changes OR when the detector it settles on is no longer the one served
// here (`relayTrackerIsCurrent`): a source sequence A -> B -> A retires the
// detector a tracker over A was built with, and a tracker built while the
// detector failed to load has none.
let idleDetector: CompositeIdleDetector | null = null;
/** Open leases per detector; a detector with none is absent. */
const idleDetectorLeases = new Map<CompositeIdleDetector, number>();
/** Detectors a rebuild replaced while they had leases, destroyed on their last release. */
const parkedIdleDetectors = new Set<CompositeIdleDetector>();
let idleDetectorSource: RelayNetworkSource | null = null;
// The registry whose registered idle signals the detector follows, and the
// detachment from it. The relay serves the global registry, which can be
// replaced, so each lookup re-attaches to the current one when it moved.
let idleDetectorRegistry: ReturnType<typeof getGlobalRegistry> | null = null;
let idleDetectorRegistryDetach: (() => void) | null = null;

function followRegistrySignals(detector: {
  attachRegistrySignals?: (registry: ReturnType<typeof getGlobalRegistry>) => () => void;
}): void {
  const registry = getGlobalRegistry();
  if (idleDetectorRegistry === registry && idleDetectorRegistryDetach) return;
  idleDetectorRegistryDetach?.();
  idleDetectorRegistryDetach = null;
  idleDetectorRegistry = registry;
  // The page's registry can be older than this runtime (an injected runtime
  // serves a page that ships an earlier SDK). One without registered idle
  // signals contributes none.
  if (
    typeof detector.attachRegistrySignals === 'function' &&
    typeof registry.onIdleSignalsChanged === 'function'
  ) {
    idleDetectorRegistryDetach = detector.attachRegistrySignals(registry);
  }
}

/** Destroy a detector the relay no longer serves; a failing teardown is ignored. */
function destroyIdleDetectorQuietly(detector: CompositeIdleDetector): void {
  try {
    // Destroying the detector also detaches it from the registry.
    detector.destroy();
  } catch {
    // A failing teardown must not block the replacement.
  }
}

/**
 * A lease on `detector`, taken now: the returned release gives it back (once;
 * a second call does nothing), and the last release of a parked detector
 * destroys it.
 */
function leaseIdleDetector(detector: CompositeIdleDetector): () => void {
  idleDetectorLeases.set(detector, (idleDetectorLeases.get(detector) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const open = (idleDetectorLeases.get(detector) ?? 1) - 1;
    if (open > 0) {
      idleDetectorLeases.set(detector, open);
      return;
    }
    idleDetectorLeases.delete(detector);
    if (parkedIdleDetectors.delete(detector)) destroyIdleDetectorQuietly(detector);
  };
}

/** A detector the relay no longer serves: parked while leased, else destroyed. */
function retireIdleDetector(detector: CompositeIdleDetector): void {
  if ((idleDetectorLeases.get(detector) ?? 0) > 0) parkedIdleDetectors.add(detector);
  else destroyIdleDetectorQuietly(detector);
}

const NO_LEASE = (): void => {};

async function getIdleDetector(
  source: RelayNetworkSource = resolveRelayNetworkTracker()
): Promise<CompositeIdleDetector | null> {
  return (await resolveIdleDetector(source, false)).detector;
}

/** The relay's idle detector, or `null` and why it failed to load. */
interface IdleDetectorLoad {
  readonly detector: CompositeIdleDetector | null;
  readonly failure?: DetectorLoadFailure;
  /**
   * Give the lease back. Every relay wait holds one for as long as it runs, so
   * a network-source change parks the detector instead of destroying it under
   * the wait. A no-op when no detector loaded; safe to call more than once.
   */
  readonly release: () => void;
}

/**
 * The relay's idle detector, leased: call `release` once the wait it is for
 * has ended. See {@link IdleDetectorLoad}.
 */
async function loadIdleDetector(
  source: RelayNetworkSource = resolveRelayNetworkTracker()
): Promise<IdleDetectorLoad> {
  return resolveIdleDetector(source, true);
}

/**
 * The detector over `source`, built (and its predecessor retired) when the
 * source changed. With `lease`, the lease is taken in the same turn the
 * detector is resolved, so no rebuild can retire it in between.
 */
async function resolveIdleDetector(
  source: RelayNetworkSource,
  lease: boolean
): Promise<IdleDetectorLoad> {
  const served = (detector: CompositeIdleDetector): IdleDetectorLoad => {
    followRegistrySignals(detector);
    return { detector, release: lease ? leaseIdleDetector(detector) : NO_LEASE };
  };
  if (!source) {
    const reason =
      'its requests cannot be watched (its fetch or XMLHttpRequest cannot be replaced)';
    return { detector: null, failure: { reason, onThisPage: true }, release: NO_LEASE };
  }
  if (idleDetector && idleDetectorSource === source) return served(idleDetector);
  try {
    const { CompositeIdleDetector } = await import('../idle');
    if (idleDetector && idleDetectorSource === source) return served(idleDetector);
    if (idleDetector) {
      // Parked while a wait still holds it, destroyed otherwise.
      retireIdleDetector(idleDetector);
      // Forgotten before the replacement is built: if building it throws, a
      // later lookup over the old source must not get back the detector
      // retired here. Its registry attachment is its own, and goes with it.
      idleDetector = null;
      idleDetectorSource = null;
      idleDetectorRegistryDetach = null;
      idleDetectorRegistry = null;
    }
    const detector = CompositeIdleDetector.create({
      network: { tracker: withoutRelayTraffic(source) },
    });
    idleDetector = detector;
    idleDetectorSource = source;
    return served(detector);
  } catch (error) {
    console.warn('[ui-bridge] the relay could not load its idle detector:', error);
    return {
      detector: null,
      failure: { reason: error instanceof Error ? error.message : String(error) },
      release: NO_LEASE,
    };
  }
}

// The relay's `/ai/diff` door (lazy): one per registry, cached the way the
// idle detector is. `getSemanticDiff` and `getSemanticSnapshot` record into its
// one history, so a `since` names a snapshot this page holds
// (`../ai/semantic-diff-door.ts`). `__resetRelayForTest` drops it.
let relayDiffDoor: SemanticDiffDoor | null = null;
let relayDiffDoorRegistry: ReturnType<typeof getGlobalRegistry> | null = null;

async function getRelayDiffDoor(): Promise<SemanticDiffDoor> {
  const registry = getGlobalRegistry();
  if (relayDiffDoor && relayDiffDoorRegistry === registry) return relayDiffDoor;
  const { createSemanticDiffDoor } = await import('../ai');
  if (relayDiffDoor && relayDiffDoorRegistry === registry) return relayDiffDoor;
  relayDiffDoor = createSemanticDiffDoor({
    // The registry's own snapshot, which every in-process door takes too: each
    // element as `serializeRegisteredElement` writes it (category,
    // contentMetadata, role and custom actions included), scraped labels
    // refreshed. So the relay diffs exactly what those doors diff.
    takeControlSnapshot: () => getGlobalRegistry().createSnapshot(),
    // The same registry contributors the in-process route reads; a page
    // registry from an SDK without them contributes nothing.
    contributionSource: () => getGlobalRegistry().getSemanticContributions?.(),
  });
  relayDiffDoorRegistry = registry;
  return relayDiffDoor;
}

/**
 * The DOM signal alone, for a page whose requests cannot be watched. The settle
 * before a read waits on the DOM and nothing else, so such a page settles as any
 * other does. It is no idle detector: that page has none, because a detector
 * without its network signal would call the page idle.
 */
let relayDomSignal: DOMSettlingDetector | null = null;

async function resolveRelayDomSignal(): Promise<DOMSettlingDetector | null> {
  if (relayDomSignal) return relayDomSignal;
  try {
    const { DOMSettlingDetector } = await import('../idle');
    if (!relayDomSignal) {
      const signal = new DOMSettlingDetector();
      signal.install();
      relayDomSignal = signal;
    }
    return relayDomSignal;
  } catch (error) {
    noteUnavailable('the relay could not load its DOM signal:', error);
    return null;
  }
}

/**
 * Wait briefly for the DOM idle signal so the registry settles before a
 * read. Mirrors the standalone server's `awaitDOMSettled` so the relay
 * path's aiFind/aiExecute/aiAssert see the same element set as
 * `/control/snapshot` (which already settles inside `getControlSnapshot`).
 * Without this, navigation-triggered re-renders register elements
 * lazily and the relay's `registry.getAllElements()` snapshot can be
 * strictly smaller than what the snapshot endpoint returned moments
 * earlier — the long-standing 193-vs-118 divergence symptom.
 */
async function awaitDOMSettledRelay(
  timeout = 500,
  source: RelayNetworkSource = resolveRelayNetworkTracker()
): Promise<void> {
  // Leased for the settle, like every relay wait: a network-source change while
  // it runs parks the detector instead of destroying it under the wait.
  const { detector, release } = await loadIdleDetector(source);
  try {
    const domSignal = source ? detector?.getSignal?.('dom') : await resolveRelayDomSignal();
    if (!domSignal || domSignal.isIdle?.()) return;
    try {
      await domSignal.waitForIdle({ timeout, minStableMs: 0 });
    } catch {
      /* timeout — return whatever is registered now */
    }
  } finally {
    release();
  }
}

// Annotation store singleton (lazy-initialized)
async function getAnnotationStore() {
  try {
    const { getGlobalAnnotationStore } = await import('../annotations/store');
    return getGlobalAnnotationStore();
  } catch {
    return null;
  }
}

// Network request tracking (via fetch interception)
interface TrackedRequest {
  id: string;
  url: string;
  method: string;
  status?: number;
  statusText?: string;
  startTime: number;
  endTime?: number;
  duration?: number;
  headers?: Record<string, string>;
  error?: string;
  inFlight: boolean;
  /** F2: present when the request was served from the stub registry. */
  stubId?: string;
}

const networkRequests: TrackedRequest[] = [];
let networkIntercepted = false;
const MAX_TRACKED_REQUESTS = 500;

/**
 * Install the fetch interceptor used for both request tracking and the F2
 * stub registry. Idempotent — safe to call on every relay command.
 *
 * The interceptor checks the global stub registry BEFORE calling the real
 * fetch. Matched stubs produce a synthetic `Response` and are recorded in
 * `networkRequests` with `stubId` set so callers can audit. Unmatched
 * requests pass through to the real network.
 */
function installNetworkInterceptor() {
  if (networkIntercepted) return;

  const originalFetch = window.fetch;
  // A tracker that is there already sits below, where a stubbed request never comes by.
  const trackerBelow = relayNetworkTracker;
  const interceptedFetch = async function (this: unknown, ...args: Parameters<typeof fetch>) {
    // Extract URL + method WITHOUT constructing a `new Request(...)` because
    // jsdom (and some older runtimes) reject relative URLs there even though
    // real browsers accept them via fetch. Mirror what `network/tracker.ts`
    // does.
    const [input, init] = args;
    let reqUrl: string;
    if (typeof input === 'string') reqUrl = input;
    else if (input instanceof URL) reqUrl = input.href;
    else if (typeof Request !== 'undefined' && input instanceof Request) reqUrl = input.url;
    else reqUrl = String(input);
    let reqMethod = 'GET';
    if (init?.method) reqMethod = init.method.toUpperCase();
    else if (typeof Request !== 'undefined' && input instanceof Request)
      reqMethod = input.method.toUpperCase();

    const id = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const tracked: TrackedRequest = {
      id,
      url: reqUrl,
      method: reqMethod,
      startTime: Date.now(),
      inFlight: true,
    };
    networkRequests.push(tracked);
    if (networkRequests.length > MAX_TRACKED_REQUESTS) networkRequests.shift();

    // F2: check the stub registry first. A hit short-circuits the network.
    const stubMatch = getGlobalStubRegistry().match(reqUrl, reqMethod);
    if (stubMatch) {
      try {
        const response = stubMatch.buildResponse();
        tracked.status = response.status;
        tracked.statusText = response.statusText;
        tracked.endTime = Date.now();
        tracked.duration = tracked.endTime - tracked.startTime;
        tracked.inFlight = false;
        tracked.stubId = stubMatch.id;
        trackerBelow?.recordAnswered({ url: reqUrl, method: reqMethod }, response);
        return response;
      } catch (err) {
        tracked.error = (err as Error).message;
        tracked.endTime = Date.now();
        tracked.duration = tracked.endTime - tracked.startTime;
        tracked.inFlight = false;
        tracked.stubId = stubMatch.id;
        throw err;
      }
    }

    try {
      const response = await originalFetch.apply(this, args);
      tracked.status = response.status;
      tracked.statusText = response.statusText;
      tracked.endTime = Date.now();
      tracked.duration = tracked.endTime - tracked.startTime;
      tracked.inFlight = false;
      return response;
    } catch (err) {
      tracked.error = (err as Error).message;
      tracked.endTime = Date.now();
      tracked.duration = tracked.endTime - tracked.startTime;
      tracked.inFlight = false;
      throw err;
    }
  };
  replaceMethod(window, 'fetch', interceptedFetch);
  networkIntercepted = true;
}

/** Whether the interceptor is installed, now if need be: not where the page's `fetch` cannot be replaced. */
function interceptsNetwork(): boolean {
  try {
    installNetworkInterceptor();
    return true;
  } catch {
    return false;
  }
}
const noNetworkCapture = () =>
  noCapture('its requests are UNKNOWN (not none)', FETCH_NOT_REPLACEABLE);

// Change buffer
interface ChangeEntry {
  timestamp: number;
  type: string;
  detail: unknown;
}
let changeBufferEnabled = false;
const changeBuffer: ChangeEntry[] = [];
/** The buffer keeps the newest entries: nobody may ever drain it. */
const MAX_CHANGE_ENTRIES = 1000;
let changeObserver: MutationObserver | null = null;

function enableChangeTracking() {
  if (changeObserver) return;
  changeObserver = new MutationObserver((mutations) => {
    if (!changeBufferEnabled) return;
    // The debug inspector panel's own DOM (its root's `pointer-events`
    // toggle, its re-renders) is not a page change.
    for (const m of withoutInspectorPanelRecords(mutations)) {
      changeBuffer.push({
        timestamp: Date.now(),
        type: m.type,
        detail: {
          target: (m.target as HTMLElement).tagName,
          attributeName: m.attributeName,
          addedNodes: m.addedNodes.length,
          removedNodes: m.removedNodes.length,
        },
      });
    }
    if (changeBuffer.length > MAX_CHANGE_ENTRIES) {
      changeBuffer.splice(0, changeBuffer.length - MAX_CHANGE_ENTRIES);
    }
  });
  changeObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    characterData: true,
  });
}

// The `/design/evaluate/baseline` capture `diffBaseline` reads. Distinct from
// the user-visible bookmark registry (`/ai/bookmarks`): it holds design data in
// the shape `specs/quality-request.ts` diffs, the same shape the server
// handlers keep, so both transports answer the baseline routes with one model.
let qualityBaseline: SnapshotBaseline | null = null;

// Style guide
let loadedStyleGuide: unknown = null;

/**
 * The style guide `loadStyleGuide` stored. The relay keeps that command's
 * payload verbatim, and on the wire it is `{ guide }`
 * (`UIBridgeServerHandlers.loadStyleGuide`), so the guide sits one level down.
 */
function loadedGuideConfig(): StyleGuideConfig | null {
  const stored = loadedStyleGuide as { guide?: StyleGuideConfig } | null;
  return stored?.guide ?? null;
}

/**
 * A failure of a route both transports answer through a shared module
 * (`/design/evaluate*` via `specs/quality-request.ts`, the design-inspection
 * routes via `specs/design-request.ts`), coded as the server handlers code it. Their
 * `error()` maps the internal code onto the canonical `UB-*` vocabulary, while
 * the relay forwards a command's own `code` verbatim, so mapping it here keeps
 * one failure one code over either transport.
 */
function sharedRouteFailure(message: string, internalCode: string): Record<string, unknown> {
  return { success: false, error: message, code: mapInternalErrorCode(internalCode, message) };
}

/**
 * React-aware value fill for the app-agnostic `typeInto` relay command.
 *
 * The standalone-server `typeInto` (server/handlers.ts) sets `el.value += text`
 * raw, which does NOT update React's internal `_valueTracker`, so controlled
 * inputs silently revert on the next render. The element-registry `type`
 * action (in `executeElementAction`) already does this correctly; this helper
 * factors out that React-fidelity logic so the relay `typeInto` case behaves
 * identically to the registry path (native setter + tracker reset + input/
 * change dispatch + direct `__reactProps$.onChange` invocation for embedded
 * WebViews). Falls back to `textContent` / `execCommand` for contenteditable.
 */
function reactAwareFill(el: HTMLElement, text: string, clear: boolean): void {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;

    const domEl = el as unknown as Record<string, unknown>;
    const rPropsKey = Object.keys(domEl).find((k) => k.startsWith('__reactProps$'));
    const rProps = rPropsKey
      ? (domEl[rPropsKey] as Record<string, unknown> | undefined)
      : undefined;

    const notifyReact = (oldValue: string) => {
      const tracker = (el as unknown as { _valueTracker?: { setValue(v: string): void } })
        ._valueTracker;
      if (tracker) tracker.setValue(oldValue);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      if (rProps?.onChange && typeof rProps.onChange === 'function') {
        (rProps.onChange as (e: unknown) => void)({
          target: el,
          currentTarget: el,
          type: 'change',
          bubbles: true,
          preventDefault: () => {},
          stopPropagation: () => {},
          nativeEvent: new Event('input'),
        });
      }
    };

    if (clear) {
      const prevClear = readLiveValue(el);
      if (setter) setter.call(el, '');
      else el.value = '';
      notifyReact(prevClear);
    }
    el.focus();
    const cur = readLiveValue(el);
    if (setter) setter.call(el, cur + text);
    else el.value = cur + text;
    notifyReact(cur);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  // contenteditable / non-input fallback
  el.focus();
  if (clear) el.textContent = '';
  if (el.isContentEditable) {
    // insertText fires a TRUSTED `input` — the SDK's (core/sdk-dispatch.ts).
    sdkDispatch(() => document.execCommand('insertText', false, text));
  } else {
    el.textContent = readLiveText(el) + text;
  }
}

// ============================================================================
// Main Command Executor
// ============================================================================

// Actions whose result depends on the registry being settled — they read
// `elements` and dispatch matchers that fail silently when registrations
// are still in flight. We DOM-settle once up front for these so the
// `registry.getAllElements()` read below sees the same element set the
// snapshot endpoint would see.
const SETTLE_BEFORE_READ_ACTIONS: ReadonlySet<string> = new Set([
  'aiFind',
  'aiSearch',
  'aiExecute',
  'aiAssert',
  'aiAssertBatch',
  'executeElementAction',
  // Measures layout, paint order and colours: an element still registering
  // would read as "not in the snapshot", a page mid-transition as a failure.
  'visionAssert',
]);

/**
 * Actions that EMIT or MATCH ON `RegisteredElement.label`, and therefore must
 * re-derive DOM-scraped labels before reading the registry.
 *
 * `label` is copied out of the DOM at registration and every scanner is
 * idempotent by element identity, so a node discovered once is never
 * re-labelled — an `aria-label` that changes afterwards is served stale
 * forever, including on an explicit `discover`. `registry.refreshScrapedText()`
 * closes that; see its doc-comment for what it touches and why it is scoped to
 * this set rather than run on every command (the action paths must stay
 * layout-free).
 *
 * `getControlSnapshot` is here because the relay builds its element array from
 * the `elements` captured below rather than going through
 * `registry.createSnapshot()`, which refreshes on its own. `getElement` is NOT
 * here: it answers one element, so its case re-derives that element's own
 * scraped text (`registry.refreshScrapedTextOf`) instead of the whole page's.
 * Nor are `getSemanticSnapshot` and `getSemanticDiff`: both build from
 * `registry.createSnapshot()`.
 */
const LABEL_REFRESH_ACTIONS: ReadonlySet<string> = new Set([
  'getControlSnapshot',
  'captureSnapshot',
  'find',
  'discover',
  'findByText',
  'getElementTree',
  'expectElement',
  'assert_element',
  'aiFind',
  'aiSearch',
  'aiExecute',
  'aiSemanticSearch',
  'getPageSummary',
]);

/**
 * The relay's ChangeTracker — one per page, built lazily on first use and
 * rebuilt when the resolved network tracker changes (its idle detector and
 * timeline network feed are bound to that tracker), or when the idle detector
 * it settles on is no longer the one the relay serves over that source
 * ({@link relayTrackerIsCurrent}).
 *
 * Its action deps resolve through `relayTrackerBridge`, the bridge of the
 * call in flight: the relay dispatcher is handed one `BridgeAccess` per page,
 * so the holder only ever moves between equivalent views of the same
 * registry.
 */
let relayTracker: import('../ai').ChangeTracker | null = null;
let relayTrackerSource: RelayNetworkSource | null = null;
let relayTrackerBridge: BridgeAccess | null = null;
/**
 * The snapshot manager the relay ChangeTracker takes its snapshots (and saves
 * its bookmarks) with, beside the tracker it belongs to.
 */
let relayTrackerSnapshots: {
  manager: ReturnType<typeof import('../ai').createSnapshotManager>;
  tracker: import('../ai').ChangeTracker;
} | null = null;
/**
 * The idle detector each relay ChangeTracker was built with. The tracker holds
 * it for its whole life and settles on it inside `executeWithDiff`, an await
 * this module cannot bracket, so each `executeWithDiff` the relay runs leases
 * it for that call's span ({@link leaseRelayTrackerIdleDetector}).
 */
const relayTrackerIdleDetectors = new WeakMap<
  import('../ai').ChangeTracker,
  CompositeIdleDetector
>();

/**
 * A lease on the detector `tracker` settles on, for one `executeWithDiff`: a
 * network-source change during its settle parks the detector instead of
 * destroying it under the wait. A no-op release when the tracker has none.
 */
function leaseRelayTrackerIdleDetector(tracker: import('../ai').ChangeTracker): () => void {
  const detector = relayTrackerIdleDetectors.get(tracker);
  return detector ? leaseIdleDetector(detector) : NO_LEASE;
}

/**
 * Whether `tracker` may serve a call over `source`: it was built over `source`,
 * and it settles on the idle detector the relay serves over `source` now. A
 * tracker whose detector a source change retired (A -> B -> A), or that was
 * built while the detector failed to load, is not current, and the next call
 * rebuilds it ({@link buildRelayChangeTracker}).
 */
function relayTrackerIsCurrent(
  tracker: import('../ai').ChangeTracker,
  source: RelayNetworkSource
): boolean {
  return (
    relayTrackerSource === source &&
    idleDetector !== null &&
    idleDetectorSource === source &&
    relayTrackerIdleDetectors.get(tracker) === idleDetector
  );
}

/** A declared-state view that always reads the CURRENT global registry. */
function liveRegistryView(): StateRegistryLike {
  return {
    getActiveStates: () => getGlobalRegistry().getActiveStates(),
    getState: (id) => getGlobalRegistry().getState(id),
    on: (type, listener) =>
      getGlobalRegistry().on(type, listener as Parameters<UIBridgeRegistryOn>[1]),
  };
}
type UIBridgeRegistryOn = ReturnType<typeof getGlobalRegistry>['on'];

/** The relay ChangeTracker, for a read that does not settle: no lease is kept. */
async function getRelayChangeTracker(
  source: RelayNetworkSource
): Promise<import('../ai').ChangeTracker> {
  const { tracker, release } = await acquireRelayChangeTracker(source);
  release();
  return tracker;
}

/** A relay ChangeTracker with a lease on the idle detector it settles on. */
interface LeasedRelayChangeTracker {
  readonly tracker: import('../ai').ChangeTracker;
  /** Give the lease back; safe to call more than once. */
  readonly release: () => void;
}

/**
 * The relay ChangeTracker over `source`, with its detector leased in the same
 * turn the tracker (and so its detector) is resolved: no network-source change
 * can retire the detector between the resolution and the caller's settle.
 * Call `release` once the `executeWithDiff` it is for has ended.
 */
async function acquireRelayChangeTracker(
  source: RelayNetworkSource
): Promise<LeasedRelayChangeTracker> {
  if (relayTracker && relayTrackerIsCurrent(relayTracker, source)) {
    return { tracker: relayTracker, release: leaseRelayTrackerIdleDetector(relayTracker) };
  }
  // Concurrent first calls share one build per source; each is counted as a
  // waiter, and the build takes one lease per waiter as it ends. A tracker
  // that is not current falls through to the same build, whose
  // `loadIdleDetector` reuses the live detector or builds one.
  let build = relayTrackerBuilds.get(source);
  if (!build) {
    let waiters = 0;
    const done = buildRelayChangeTracker(source, () => waiters).finally(() =>
      relayTrackerBuilds.delete(source)
    );
    build = { done, join: () => void waiters++ };
    relayTrackerBuilds.set(source, build);
  }
  build.join();
  const { tracker, leases } = await build.done;
  const lease = leases.pop();
  if (lease) return { tracker, release: lease };
  if (relayTrackerIdleDetectors.has(tracker)) {
    // Should not happen: every waiter that joins before the build reads its
    // count gets a lease. A caller that joins in the microtask between that
    // read and the build leaving the map (having missed the cached path) gets
    // none, and this settle then runs on an unleased detector.
    console.warn(
      '[ui-bridge] the relay ChangeTracker build left a waiter without a lease on its idle detector'
    );
  }
  return { tracker, release: NO_LEASE };
}

/** What a build answers: the tracker, and one lease for each of its waiters. */
interface RelayTrackerBuilt {
  readonly tracker: import('../ai').ChangeTracker;
  readonly leases: Array<() => void>;
}

/** A build in flight; `join` counts one more caller awaiting it. */
interface RelayTrackerBuild {
  readonly done: Promise<RelayTrackerBuilt>;
  readonly join: () => void;
}

const relayTrackerBuilds = new Map<RelayNetworkSource, RelayTrackerBuild>();

let relayTrackerBuildCount = 0;

/**
 * Build the relay ChangeTracker over `source`. Its detector is resolved leased
 * ({@link loadIdleDetector}), and that lease is held until the build has taken
 * one lease for each of its `waiters()` in the same turn it ends, so the
 * detector is never unleased between its resolution and a waiter's settle.
 */
async function buildRelayChangeTracker(
  source: RelayNetworkSource,
  waiters: () => number
): Promise<RelayTrackerBuilt> {
  relayTrackerBuildCount++;
  const ai = await import('../ai');
  const { detector: idle, release: releaseBuildLease } = await loadIdleDetector(source);
  try {
    const tracker = createRelayChangeTracker(source, idle, ai);
    const leases = Array.from({ length: waiters() }, () => leaseRelayTrackerIdleDetector(tracker));
    return { tracker, leases };
  } finally {
    releaseBuildLease();
  }
}

/**
 * The relay ChangeTracker over `source` settling on `idle`, made the relay's
 * own — or the one another build already made, when it finished first.
 */
function createRelayChangeTracker(
  source: RelayNetworkSource,
  idle: CompositeIdleDetector | null,
  ai: typeof import('../ai')
): import('../ai').ChangeTracker {
  // Re-check after the awaits: another call may have finished a build. Only a
  // tracker that settles on the detector THIS build resolved is handed back,
  // so a stale tracker (its detector retired, or none loaded) is replaced, and
  // a build that raced a later source change cannot pair a tracker with the
  // wrong detector. While every load fails (`idle` null) a tracker without a
  // detector is handed back, so the retried load drops none of its state.
  if (
    relayTracker &&
    relayTrackerSource === source &&
    relayTrackerIdleDetectors.get(relayTracker) === (idle ?? undefined)
  ) {
    return relayTracker;
  }
  const { ChangeTracker, createSnapshotManager, registeredIdsInScope } = ai;
  const network = source && withoutRelayTraffic(source);
  const bridgeNow = (): BridgeAccess => {
    if (!relayTrackerBridge) throw new Error('relay ChangeTracker used outside a command');
    return relayTrackerBridge;
  };
  const snapshotManager = createSnapshotManager();
  const tracker = new ChangeTracker({
    snapshotManager,
    idleDetector: idle,
    // DOM containment, the rule the in-process tracker scopes by.
    resolveScope: (scope) =>
      registeredIdsInScope(
        scope,
        () => getGlobalRegistry().getAllElements() as Array<{ id: string; element?: unknown }>
      ),
    // The registry snapshot carries no workflow-run plane on this
    // transport; the diff never reads it. Read the CURRENT global
    // registry each time (it can be replaced, e.g. by the injected runtime).
    createControlSnapshot: () => ({ ...getGlobalRegistry().createSnapshot(), activeRuns: [] }),
    refreshElements: () => {
      try {
        getGlobalRegistry().refreshScrapedText();
      } catch {
        // A failing label refresh must not fail the diff.
      }
    },
    // The action runs through this dispatcher's own arms. `skipSettle`:
    // the tracker owns timing — a settle inside the action would be
    // recorded as action time and push every offset late.
    executeNLAction: async (instruction, options) =>
      (await executeCommand(
        'aiExecute',
        { ...options, instruction, skipSettle: true },
        bridgeNow()
      )) as NLActionResponse,
    // The action goes to the `executeElementAction` arm in the documented
    // spelling: `action`, and the params bag whole. Every arm reads `params`
    // (`../control/element-action-params`), and a registered custom action's
    // handler receives the bag itself, so nothing else needs to be at the
    // request root. Nothing is spread there either, so a param named `params`
    // cannot replace the bag and a param named `action` cannot retarget the
    // verb. `fromSnapshotId` arrives at the root already, lifted out of the
    // bag by ChangeTracker itself (`../ai/change-tracker`), and is passed on.
    executeElementAction: async (elementId, request) => {
      return executeCommand(
        'executeElementAction',
        {
          id: elementId,
          request: {
            action: request.action,
            ...(request.params !== undefined ? { params: request.params } : {}),
            ...(request.fromSnapshotId !== undefined
              ? { fromSnapshotId: request.fromSnapshotId }
              : {}),
          },
          skipSettle: true,
        },
        bridgeNow()
      );
    },
    // The same tracker the idle detector listens on, minus relay traffic.
    subscribeNetworkEvents: network
      ? (callback) =>
          network.onEvent((event) =>
            callback({
              type: event.type,
              timestamp: event.timestamp,
              entry: {
                request: {
                  id: event.entry.request.id,
                  url: event.entry.request.url,
                  method: event.entry.request.method,
                  startedAt: event.entry.request.startedAt,
                },
                response: event.entry.response
                  ? {
                      statusCode: event.entry.response.statusCode,
                      durationMs: event.entry.response.durationMs,
                    }
                  : undefined,
                ...(event.entry.error !== undefined ? { error: event.entry.error } : {}),
              },
            })
          )
      : undefined,
    states: stateSourceFromRegistry(liveRegistryView()),
  });
  if (idle) relayTrackerIdleDetectors.set(tracker, idle);
  if (relayTracker) tracker.continueBufferOf(relayTracker);
  relayTracker = tracker;
  relayTrackerSource = source;
  relayTrackerSnapshots = { manager: snapshotManager, tracker };
  return tracker;
}

/**
 * The page now, as the relay ChangeTracker snapshots it — the "after" of a
 * structured diff from a bookmark that tracker saved. Read once the tracker is
 * built (`structuredChangesRead` builds it first).
 */
function relayTrackerSnapshotNow(): SemanticSnapshot {
  if (!relayTrackerSnapshots || relayTrackerSnapshots.tracker !== relayTracker) {
    throw new Error('relay ChangeTracker snapshot taken before the tracker was built');
  }
  return relayTrackerSnapshots.manager.createSnapshot({
    ...getGlobalRegistry().createSnapshot(),
    activeRuns: [],
  });
}

/**
 * What this page's diff reads read (`../ai/diff-reads.ts`): its `/ai/diff`
 * door, and its relay ChangeTracker — built on first use for the reads that
 * compute through it, never for the last-diff reads (an unbuilt tracker
 * holds no last diff).
 */
async function relayDiffReads(): Promise<import('../ai').DiffReadDeps> {
  return {
    door: await getRelayDiffDoor(),
    tracker: () => getRelayChangeTracker(resolveRelayNetworkTracker()),
    // Only the tracker the current network source would get: after a source
    // change `tracker()` builds a new one, and the last-diff reads must read
    // that one too (an unbuilt tracker holds no last diff). Deliberately by
    // source alone, not `relayTrackerIsCurrent`: these reads only read the
    // tracker's last diff and never settle on its detector, and a tracker
    // whose detector is stale still holds the last diff computed over this
    // source. Testing the detector too would answer no last diff for ever on a
    // page whose detector never loads.
    builtTracker: () =>
      relayTrackerSource === (getBridge().networkTracker ?? relayNetworkTracker)
        ? relayTracker
        : null,
    refresh: () => {
      try {
        getGlobalRegistry().refreshScrapedText();
      } catch {
        // A failing label refresh must not fail the diff.
      }
    },
  };
}

/**
 * A diff read's answer as a relay command answers: its data, or a failed
 * command under the code the in-process route answers it with.
 */
function relayDiffReadAnswer<T>(result: import('../ai').DiffReadResult<T>): unknown {
  return result.ok ? result.data : sharedRouteFailure(result.error, result.code);
}

/** Test-only: how many relay ChangeTracker builds have started. */
export function __relayTrackerBuildCountForTest(): number {
  return relayTrackerBuildCount;
}

/** Test-only: the NetworkRequestTracker the relay created, or `null`. */
export function __peekRelayNetworkTrackerForTest(): NetworkRequestTracker | null {
  return relayNetworkTracker;
}

/** Test-only: the lazily-built relay tracker, or `null` before first use. */
export function __peekRelayChangeTrackerForTest(): import('../ai').ChangeTracker | null {
  return relayTracker;
}

/** Test-only: the idle detector the relay tracker settles on, or `null` (none, or no tracker). */
export function __peekRelayTrackerIdleDetectorForTest(): CompositeIdleDetector | null {
  return relayTracker ? (relayTrackerIdleDetectors.get(relayTracker) ?? null) : null;
}

/**
 * Test-only: tear the relay's network plumbing down — uninstall the tracker
 * the relay created (restoring fetch/XHR), destroy the idle detector, drop the
 * relay ChangeTracker and the relay's `/ai/diff` door (and its history), and
 * forget every registered relay base. Parked idle detectors (replaced while a
 * wait held them) are destroyed too, and every lease is forgotten.
 */
export function __resetRelayForTest(): void {
  relayDiffDoor = null;
  relayDiffDoorRegistry = null;
  relayNetworkTracker?.destroy();
  relayNetworkTracker = null;
  relayNetworkRefusalLogged = false;
  networkIntercepted = false;
  try {
    idleDetector?.destroy();
  } catch {
    // ignore
  }
  relayDomSignal?.destroy();
  relayDomSignal = null;
  for (const parked of parkedIdleDetectors) destroyIdleDetectorQuietly(parked);
  parkedIdleDetectors.clear();
  idleDetectorLeases.clear();
  idleDetector = null;
  idleDetectorSource = null;
  idleDetectorRegistry = null;
  idleDetectorRegistryDetach = null;
  relayTracker?.disableBuffer();
  relayTracker = null;
  relayTrackerSource = null;
  relayTrackerSnapshots = null;
  relayTrackerBuilds.clear();
  changeObserver?.disconnect();
  changeObserver = null;
  changeBufferEnabled = false;
  changeBuffer.length = 0;
  __clearRelayTrafficForTest();
}

/**
 * {@link relayExecuteWithDiff}, with a malformed request (a typed
 * `ChangeTrackerRequestError`) answered as a failed command carrying its
 * `code`, the way every other relay command reports failure.
 */
async function relayExecuteWithDiffOrRefusal(
  payload: P,
  bridge: BridgeAccess
): Promise<{ result: ActionDiffResult } | { refusal: Record<string, unknown> }> {
  try {
    return { result: await relayExecuteWithDiff(payload, bridge) };
  } catch (err) {
    const { ChangeTrackerRequestError } = await import('../ai');
    if (err instanceof ChangeTrackerRequestError) {
      return { refusal: { success: false, error: err.message, code: err.code } };
    }
    throw err;
  }
}

/**
 * `executeWithDiff` on the relay transport: the SAME producer the direct
 * transport runs (`ChangeTracker.executeWithDiff` over the live global
 * registry), so a relay consumer gets the identical `ActionDiffResult` —
 * semantic diff, settle and the default-on interaction timeline (`timeline:
 * false` opts out; `expectStates` + `withinMs` answered from the
 * declared-state registry). The action itself still runs through this
 * dispatcher's own arms (`aiExecute`, `executeElementAction`), so the relay's
 * action semantics are unchanged.
 */
async function relayExecuteWithDiff(payload: P, bridge: BridgeAccess): Promise<ActionDiffResult> {
  const req = payload as Partial<ActionWithDiffRequest> & {
    elementId?: string;
    action?: string;
    params?: P;
  };
  const eId = req.elementAction?.elementId ?? req.elementId;
  const eAct = req.elementAction?.action ?? req.action;
  const eParams = req.elementAction?.params ?? req.params;
  // Resolve the network tracker ONCE for this call: the pre-settle, the idle
  // detector and the timeline all use the same one.
  const source = resolveRelayNetworkTracker();
  // The tracker's settle waits on its detector: leased for this call, in the
  // same turn the tracker is resolved.
  const { tracker, release } = await acquireRelayChangeTracker(source);
  try {
    // One pre-read settle, BEFORE the timeline's zero, so the before-snapshot
    // sees the settled registry (the inner action calls skip their own).
    if ((payload as { skipSettle?: unknown }).skipSettle !== true) {
      await awaitDOMSettledRelay(req.settleTimeout, source);
    }
    relayTrackerBridge = bridge;
    return await runRelayExecuteWithDiff(tracker, req, eId, eAct, eParams);
  } finally {
    release();
  }
}

/**
 * The settle budget for a `withDiff` timed wait whose caller named none: what
 * the wait leaves of the relay's 8 s command budget, so a page that never goes
 * idle is still answered. `undefined` (the tracker's default) otherwise.
 */
async function timedWaitSettleTimeout(
  instruction: string | undefined
): Promise<number | undefined> {
  if (instruction === undefined) return undefined;
  const { parseNLInstruction, timedWaitMs } = await import('../ai');
  const parsed = parseNLInstruction(instruction);
  const waitMs = parsed ? timedWaitMs(parsed) : undefined;
  return waitMs === undefined ? undefined : Math.min(5000, Math.max(500, 6500 - waitMs));
}

/** The relay ChangeTracker's `executeWithDiff` over a relay request. */
async function runRelayExecuteWithDiff(
  tracker: import('../ai').ChangeTracker,
  req: Partial<ActionWithDiffRequest>,
  eId: string | undefined,
  eAct: string | undefined,
  eParams: P | undefined
): Promise<ActionDiffResult> {
  return tracker.executeWithDiff({
    instruction: req.instruction,
    timeout: req.timeout,
    confidenceThreshold: req.confidenceThreshold,
    elementAction:
      req.instruction === undefined && eId !== undefined && eAct !== undefined
        ? { elementId: eId, action: eAct, params: eParams }
        : undefined,
    settleTimeout: req.settleTimeout ?? (await timedWaitSettleTimeout(req.instruction)),
    settleMinStable: req.settleMinStable,
    scope: req.scope,
    categorize: req.categorize,
    timeline: req.timeline,
    timelineInterval: req.timelineInterval,
    expectStates: req.expectStates,
    withinMs: req.withinMs,
    summaryBudget: req.summaryBudget,
    analyzeStructured: req.analyzeStructured,
  });
}

/**
 * Marks the inner `executeCommand` call {@link withElementActionEvents} makes,
 * so the action it records is dispatched once — not exported, and checked with
 * `instanceof`, so no caller can skip the events — and carries what the inner
 * call measured and checked back to the wrapper: how long its `waitOptions`
 * wait took, and the wait after the action it checked (the detector its
 * `waitAfterRefusal` read, and the wait it asks for).
 */
class ElementActionRun {
  waitDurationMs: number | undefined;
  /**
   * The wait after the action the inner call checked, run by the wrapper once
   * the action succeeds, with the lease on its detector, which the wrapper
   * releases whatever the answer.
   */
  idleWait:
    | { detector: CompositeIdleDetector; spec: WaitAfterSpec; release: () => void }
    | undefined;
  /** How long that wait took and how it ended, once it has run. */
  idleWaitResult: WaitAfterResult | undefined;

  /**
   * @param waitAfterDeadline The door's deadline for the wait after the action
   *   (`performance.now()` time): the command's arrival plus
   *   `MAX_ACTION_WAIT_TIMEOUT_MS`, or the batch's own deadline.
   */
  constructor(readonly waitAfterDeadline: number) {}
}

/**
 * The deadline a relayed batch gives each of its steps' waits, passed to
 * {@link executeCommand} in-process. Not exported, and checked with
 * `instanceof`, so no payload can set it.
 */
class RelayWaitDeadline {
  constructor(readonly at: number) {}
}

/**
 * `answer` with what the executor reports on every answer: the run's wait
 * duration, the wait after the action when one ran, and the request's
 * `requestId` when it is a string. The inner call stamped `durationMs` and
 * `timestamp` before the wait after the action ran, so when one ran they are
 * moved past it, as the executor stamps them after its wait.
 */
function withRunFields(answer: unknown, run: ElementActionRun, requestId: unknown): unknown {
  if (answer === null || typeof answer !== 'object') return answer;
  const echoed = typeof requestId === 'string';
  const idleWait = run.idleWaitResult;
  if (run.waitDurationMs === undefined && idleWait === undefined && !echoed) return answer;
  const durationMs = Reflect.get(answer, 'durationMs');
  const waited =
    idleWait !== undefined
      ? {
          idleWaitMs: idleWait.idleWaitMs,
          idleWaitOutcome: idleWait.outcome,
          ...(typeof durationMs === 'number'
            ? { durationMs: durationMs + idleWait.idleWaitMs }
            : {}),
          ...(typeof Reflect.get(answer, 'timestamp') === 'number'
            ? { timestamp: Date.now() }
            : {}),
        }
      : {};
  return {
    ...answer,
    ...(run.waitDurationMs !== undefined ? { waitDurationMs: run.waitDurationMs } : {}),
    ...waited,
    ...(echoed ? { requestId } : {}),
  };
}

/**
 * Run the wait after the action the inner call checked, when the action
 * succeeded. A failed action does not wait, and a wait that times out is still
 * a success, as on the executor (`../control/action-executor.ts`). Every answer
 * the element arm gives passes through here, so no arm can skip the wait. The
 * wait is capped at the run's deadline, as the executor caps it.
 */
async function runIdleWait(answer: unknown, run: ElementActionRun): Promise<void> {
  if (run.idleWait === undefined) return;
  if (answer === null || typeof answer !== 'object') return;
  if (Reflect.get(answer, 'success') !== true) return;
  const { detector, spec } = run.idleWait;
  run.idleWaitResult = await waitAfterAction(
    detector,
    spec.target,
    spec.timeoutMs,
    spec.minStableMs,
    run.waitAfterDeadline
  );
}

/**
 * The component id and the request a `executeComponentAction` payload carries,
 * in either of its two shapes: the relay's `{ id, request }`, or the wrapper
 * vocabulary's `{ componentId, actionId, body }` that the runner's SDK route
 * sends over its WebSocket. The second is read with `componentActionInvocation`,
 * the reader of the HTTP route whose body `body` is, so flat keys fold into
 * `params` and the request fields (the keys of `COMPONENT_ACTION_REQUEST_FIELDS`
 * other than `action` and `params`) are hoisted onto the request exactly as
 * `POST /control/component/:id/action/:actionId` does.
 * Routing keys (`tabId`, `targetTabId`, `__callerUserId`) are dropped: this
 * page is already the routed-to tab, and on the relay path `extractTabRouting`
 * lifts the same keys off the request before it reaches the page.
 */
export function componentActionPayloadParts(raw: Record<string, unknown> | null | undefined): {
  id: string;
  wire: object;
} {
  const payload = raw ?? {};
  if (payload.request === undefined && typeof payload.componentId === 'string') {
    const actionId = typeof payload.actionId === 'string' ? payload.actionId : '';
    const body =
      payload.body !== null && typeof payload.body === 'object' && !Array.isArray(payload.body)
        ? (payload.body as Record<string, unknown>)
        : undefined;
    const { request } = componentActionInvocation(actionId, body);
    return { id: payload.componentId, wire: request };
  }
  const wire = payload.request;
  return {
    id: payload.id as string,
    wire: wire !== null && typeof wire === 'object' ? wire : {},
  };
}

/**
 * `getNetworkRequests`' typed keys in this page: `status` is the HTTP status a
 * tracked request answered, so an integer (the direct transport reads it as a
 * lifecycle name, so its route leaves it untyped).
 */
const NETWORK_REQUESTS_QUERY: QueryTypes = {
  ...EVENT_WINDOW_QUERY_TYPES,
  status: 'int',
  failuresOnly: 'boolean',
};

export async function executeCommand(
  action: string,
  payload: P,
  bridge: BridgeAccess,
  context?: ElementActionRun | RelayWaitDeadline
): Promise<unknown> {
  // When the command arrived: a wire door's wait after an action must end by
  // this plus `MAX_ACTION_WAIT_TIMEOUT_MS`, so the handler's own run time counts
  // (`../control/wait-after.ts`). A batch step carries its batch's deadline.
  const waitAfterDeadline =
    context instanceof RelayWaitDeadline
      ? context.at
      : performance.now() + MAX_ACTION_WAIT_TIMEOUT_MS;
  const elementActionRun = context instanceof ElementActionRun ? context : undefined;
  // An element action runs between its `action:started` and
  // `action:completed` / `action:failed` events on the global registry, so its
  // `ElementEventLog` (and `getElementHistory`) records what was done to the
  // element (`../core/element-action-events.ts`). A payload the grammar
  // refuses names no action that ran, and records nothing.
  if (action === 'executeElementAction' && elementActionRun === undefined) {
    const parsed = readElementActionPayload(payload);
    if (parsed.ok) {
      const run = new ElementActionRun(waitAfterDeadline);
      return withElementActionEvents(
        getGlobalRegistry(),
        parsed.id,
        parsed.request.action,
        async () => {
          try {
            const answer = await executeCommand(action, payload, bridge, run);
            await runIdleWait(answer, run);
            return withRunFields(answer, run, parsed.request.requestId);
          } finally {
            // The lease the inner call took for the wait, whatever it answered.
            run.idleWait?.release();
          }
        }
      );
    }
  }
  const g = getBridge();

  // For AI actions, wait for the DOM to settle BEFORE reading the registry
  // so we observe the same element set `/control/snapshot` would (which
  // settles inside `getControlSnapshot`). Without this the relay path's
  // `getAllElements()` can run mid-route-change and miss elements still
  // being registered — the 193-vs-118 divergence the previous ai/find
  // commit only partially closed.
  if (SETTLE_BEFORE_READ_ACTIONS.has(action)) {
    const settleTimeout =
      typeof (payload as { settleTimeout?: unknown })?.settleTimeout === 'number'
        ? ((payload as { settleTimeout?: number }).settleTimeout as number)
        : undefined;
    const skipSettle =
      (payload as { skipSettle?: unknown })?.skipSettle === true ||
      // `aiExecute` with `withDiff` settles inside the change tracker, as the
      // direct transport's does; settling first would hide the response.
      (action === 'aiExecute' && (payload as { withDiff?: unknown })?.withDiff === true);
    if (!skipSettle) {
      await awaitDOMSettledRelay(settleTimeout);
    }
  }

  // `pageHealth` — the SDK's page-health producer, run IN the app. It answers
  // exactly what the server `pageHealth` handler (`/control/page-health`)
  // answers: an `Observation<PageHealthValue>` (producer `sdk/page-health`)
  // over the live global registry's snapshot, through the same shared
  // `diagnoseSnapshotPageHealth`, so a WS client (the qontinui-runner) can
  // forward to the app instead of re-implementing the analyzer.
  //
  // "Could not look" is an ANSWER: a snapshot that throws, a snapshot with no
  // `elements`, or an empty registry is a typed `unknown` observation — never
  // a rejected command, never a CRITICAL report over zero elements. That is
  // why it is answered BEFORE the shared registry prologue below: a throw from
  // `getAllElements` & co. would otherwise reject the command. The snapshot,
  // the producer's only input, is taken inside the producer's guard.
  if (action === 'pageHealth') {
    return diagnoseSnapshotPageHealth(() => getGlobalRegistry().createSnapshot());
  }

  // Read elements, components, and workflows from the live global registry
  // instead of the stale memoized bridge arrays. The bridge collections are
  // captured via useMemo in useUIBridge and never update when
  // AutoRegisterProvider registers elements, because registry mutations
  // don't trigger React re-renders.
  const registry = getGlobalRegistry();
  // Re-derive DOM-scraped labels before the element array is captured — see
  // LABEL_REFRESH_ACTIONS. Non-fatal: a throwing refresh must not fail the read.
  if (LABEL_REFRESH_ACTIONS.has(action)) {
    try {
      registry.refreshScrapedText();
    } catch {
      // Fall through with whatever labels the registry already holds.
    }
  }
  const elements = registry.getAllElements();
  const components = registry.getAllComponents();
  const workflows = registry.getAllWorkflows();
  /** Resolve an element by ID, falling back through the stable-ref resolution chain. */
  const getElement = (id: string) => registry.getElement(id) ?? resolveElementWithFallback(id);

  switch (action) {
    // ======================================================================
    // Control — Snapshot & Elements
    // ======================================================================

    case 'getControlSnapshot': {
      // F3: include registration metadata + route so callers can distinguish
      // "no elements on this page" from "this app has no bridge coverage".
      // Computed from public registry APIs; degrades gracefully if the global
      // registry is unavailable for any reason.
      let route: string | undefined;
      // `contentDropped` stays absent (UNKNOWN) in the fallback: a registry this
      // could not read has not said that nothing was dropped.
      let registration: {
        totalRegistered: number;
        everHadRegistrations: boolean;
        byRoute: Record<string, { count: number; ids: string[] }>;
        contentDropped?: number;
      } = {
        totalRegistered: elements.length,
        everHadRegistrations: false,
        byRoute: {},
      };
      try {
        const reg = getGlobalRegistry();
        registration = {
          totalRegistered: elements.length,
          everHadRegistrations: reg.hasEverHadRegistrations(),
          byRoute: reg.getCountsByRoute(),
        };
        // Absent while a counting source has not measured: UNKNOWN, not 0.
        const contentDropped = reg.getContentDropped();
        if (contentDropped !== undefined) registration.contentDropped = contentDropped;
      } catch {
        // Fall back to the conservative default above.
      }
      if (typeof window !== 'undefined' && window.location?.pathname) {
        route = window.location.pathname;
      }
      // Document visibility at snapshot time. Components that gate work on
      // `document.hidden` (WS subscriptions, polling loops, idle observers)
      // silently no-op when `hidden=true`; surfacing this in the snapshot
      // lets headless tests detect the gating without an extra evaluate
      // round-trip.
      const visibility = captureDocumentVisibility();
      // Phase 6: relay callers can pin the component-action base path so the
      // serialized `componentActionBasePath` matches the host's mount prefix
      // (e.g. the runner's `/ui-bridge/control/component`). Defaults to the
      // standalone-server prefix when omitted, matching `createSnapshot`'s
      // contract.
      const rawComponentBasePath = (payload as { componentBasePath?: unknown }).componentBasePath;
      const componentBasePath =
        typeof rawComponentBasePath === 'string' && rawComponentBasePath.length > 0
          ? rawComponentBasePath
          : undefined;
      const now = Date.now();
      // Delegate per-element serialization to the canonical
      // `serializeRegisteredElement` so the relay snapshot matches what
      // `registry.createSnapshot()` emits server-side: tagName, identifier,
      // category/kind, role/content/contentMetadata/mediaMetadata,
      // ownedByComponent, componentActionBasePath, bbox, visible, origin,
      // variant/position/color/contextPath, stableRef, route, and
      // customActions all come along automatically when the underlying
      // RegisteredElement carries them. Prior code emitted the much sparser
      // `{id,type,label,actions,state}` shape and dropped every other field.
      const serializeOpts = componentBasePath !== undefined ? { componentBasePath } : {};
      const result: Record<string, unknown> = {
        timestamp: now,
        snapshotTakenAtMs: now,
        ...(route !== undefined ? { route } : {}),
        ...(visibility !== undefined ? { visibility } : {}),
        registration,
        elements: withSiblingIndexPass(() =>
          elements.map((el) => serializeRegisteredElement(el, serializeOpts))
        ),
        // Delegate to the canonical `serializeRegisteredComponent` so the
        // relay emits the same shape as `createSnapshot()` — canonical
        // `ComponentActionInfo` action objects (the previous inline map
        // leaked raw `ComponentAction` objects including `handler`),
        // `registeredAt`/`mounted`, and a `componentBasePath`-aware
        // `actionInvocationPath`. The relay-only `state` extra is preserved.
        components: components.map((c) => ({
          ...serializeRegisteredComponent(c, serializeOpts),
          state: c.getState?.() ?? {},
        })),
        // Relay handler keeps the legacy `steps` array (not `stepCount`)
        // alongside `activeRuns: []` because existing relay-driven callers
        // (runner Tauri IPC, command-relay HTTP wrappers) read these fields
        // directly. `createSnapshot()` returns the leaner shape; the relay's
        // workflow shape intentionally stays richer here.
        workflows: workflows.map((w) => ({
          id: w.id,
          name: w.name,
          description: w.description,
          steps: w.steps,
        })),
        activeRuns: [],
        // Viewport + page scroll context, as `/control/snapshot` carries it
        // standalone. Read from the page's real scroll container, so after a
        // relay `pageScroll` in the body-scrolling SPA / Tauri layout the
        // snapshot shows the moved position and an honest `canScrollDown`.
        ...(typeof window !== 'undefined' && typeof document !== 'undefined'
          ? { viewport: pageViewportContext() }
          : {}),
      };

      // Run the registry's snapshot enrichers (canonical seven + any
      // pluggable extras) so the relay snapshot picks up the same enriched
      // fields as `registry.createSnapshot()`. Without this, fields like
      // `page`, `modalStack`, `toasts`, `relationships`, `dragDrop`,
      // `undoRedo`, `shortcuts` would never reach WS clients — exactly the
      // drift class memory note `proj_issue_snapshot_two_channel_drift.md`
      // is about. The relay shape isn't a `BridgeSnapshot` (workflows have
      // `steps`, components have `state`/`elementIds`), but the enricher
      // helper only mutates known canonical fields plus whatever custom
      // enrichers `Object.assign`, so the cast is safe.
      try {
        const reg = getGlobalRegistry();
        reg.runSnapshotEnrichers(result as unknown as import('../core/types').BridgeSnapshot);
      } catch {
        // Defensive: if the global registry is unavailable for any reason,
        // fall through with the un-enriched relay shape rather than failing
        // the whole snapshot.
      }

      return result;
    }

    case 'getElementState': {
      // The request-scoped projection (`properties` / `attributes`) is
      // validated before anything is read: a malformed list is refused whole,
      // typed, never half-answered. See `core/element-projection.ts`.
      let projection: ElementProjectionRequest | undefined;
      try {
        projection = parseProjectionRequest(payload, 'query');
      } catch (err) {
        if (!isProjectionRequestError(err)) throw err;
        return { success: false, error: `element state ${err.message}`, code: err.code };
      }
      const el = getElement(payload.id as string);
      if (!el) {
        // The `document` sentinel names `<html>`, which has no registration:
        // its read answers the projection off it (core/page-sentinel.ts).
        const page = resolvePageSentinel(payload.id, 'read');
        if (page) return pageSentinelState(payload.id as string, page, projection);
        throw new CommandDispatchError(`Element ${payload.id} not found`, 'ELEMENT_NOT_FOUND');
      }
      const state = el.getState();
      // Spread the full canonical `ElementState` so callers see every field
      // the SDK populates (role, accessibleName, normalizedRect,
      // selectedOptions, availableOptions, textContent, innerHTML, href,
      // dataset, opacityHidden, ariaCurrent, required, validationState,
      // constraints, mediaMetadata, scrollInfo, …). Legacy aliases
      // `isVisible`/`isEnabled`/`text` are preserved for back-compat with
      // existing relay callers that read those names. New code should prefer
      // `visible`/`enabled`/`textContent` from the spread state.
      return {
        id: el.id,
        ...state,
        isVisible: state.visible,
        isEnabled: state.enabled,
        text: state.textContent,
        // A geometry element has no node: every requested name is `unmeasured`.
        ...(projection ? { projection: projectElement(ownNodeOf(el), projection) } : {}),
      };
    }

    case 'getElement': {
      // A point read of the snapshot projection: the same object the matching
      // `getControlSnapshot` element is, and the relay's cached answer already
      // was — redaction scrubbing included. The relay and the runner's SDK
      // route send this action to browser tabs; until this case existed it
      // threw `Unknown command action: getElement`. It takes `{id}` or the
      // WebSocket protocol's `{elementId}` (`./element-command-payload.ts`).
      //
      // No settle, like `getElementState`: a caller that needs a settled read
      // runs `waitForSelector` / `waitForChange` first. A not-found — no
      // registration, or a registration whose DOM node is gone — is a RETURNED
      // `ELEMENT_NOT_FOUND`: never `null`, which exec mode would print as a
      // result and exit 0 on, and never a throw.
      const startTime = performance.now();
      const parsed = readElementIdPayload('getElement', payload);
      if (!parsed.ok) {
        return withPayloadGrammar(
          createActionFailure(parsed.elementId, 'INVALID_REQUEST', parsed.message, startTime),
          parsed,
          ELEMENT_READ_PAYLOAD_SHAPE
        );
      }
      const el = getElement(parsed.id);
      if (!el) {
        return createActionFailure(
          parsed.id,
          'ELEMENT_NOT_FOUND',
          `Element ${parsed.id} not found`,
          startTime
        );
      }
      // A geometry row's `element` is the host it is drawn in, not a node of its
      // own: an entity whose host has detached is gone with it, and answers not
      // found as a node would.
      if (!el.element?.isConnected) {
        return createActionFailure(
          parsed.id,
          'ELEMENT_NOT_FOUND',
          `DOM element for ${parsed.id} not found`,
          startTime
        );
      }
      // Re-derive THIS element's DOM-scraped label / content before it is
      // serialized, so a changed `aria-label` is read fresh — one element's
      // closures, not the page's (`LABEL_REFRESH_ACTIONS` would sweep every
      // registered element). Non-fatal, like the sweep.
      try {
        registry.refreshScrapedTextOf(el);
      } catch {
        // Answer with the label the registry already holds.
      }
      return serializeRegisteredElement(el);
    }

    case 'controlBatch': {
      // One batch contract for every transport (`../control/control-batch.ts`).
      // Each step runs through THIS dispatcher's own `executeElementAction` /
      // `getControlSnapshot`, so a batched step is settled, grammar-checked,
      // redacted and hover-released exactly as the single command is. A failed
      // batch is a RETURNED `success: false` carrying every step result.
      // A relayed batch answers inside ONE relay command, so its planned wait
      // must fit that command's budget, not the HTTP door's batch budget.
      // Every step's wait shares the batch's one deadline (its arrival plus that
      // same bound), never a fresh one per step.
      const batchDeadline = new RelayWaitDeadline(waitAfterDeadline);
      return runControlBatch(
        readControlBatchRequest(payload, { maxTotalWaitMs: MAX_ACTION_WAIT_TIMEOUT_MS }),
        {
          runAction: (step) =>
            executeCommand('executeElementAction', { ...step }, bridge, batchDeadline),
          // A component action takes this dispatcher's `executeComponentAction` arm, as the
          // single command does; its request was read by the route's own reader.
          runComponentAction: ({ componentId, request }) =>
            executeCommand(
              'executeComponentAction',
              { id: componentId, request },
              bridge,
              batchDeadline
            ),
          snapshot: () => executeCommand('getControlSnapshot', {}, bridge),
          now: () => performance.now(),
        }
      );
    }

    case 'getElementReactState': {
      // The element's React props and hook state, through the one §4.6-scrubbed
      // projection the in-process route serves (`../control/extract-react-state.ts`).
      // Payload grammar and not-found answer exactly as `getElement`'s: a
      // RETURNED `ELEMENT_NOT_FOUND` for no registration or a gone DOM node.
      const startTime = performance.now();
      const parsed = readElementIdPayload('getElementReactState', payload);
      if (!parsed.ok) {
        return withPayloadGrammar(
          createActionFailure(parsed.elementId, 'INVALID_REQUEST', parsed.message, startTime),
          parsed,
          ELEMENT_READ_PAYLOAD_SHAPE
        );
      }
      const el = getElement(parsed.id);
      if (!el) {
        return createActionFailure(
          parsed.id,
          'ELEMENT_NOT_FOUND',
          `Element ${parsed.id} not found`,
          startTime
        );
      }
      // A geometry row's `element` is the host it is drawn in, not a node of its
      // own: an entity whose host has detached is gone with it, and answers not
      // found as a node would.
      if (!el.element?.isConnected) {
        return createActionFailure(
          parsed.id,
          'ELEMENT_NOT_FOUND',
          `DOM element for ${parsed.id} not found`,
          startTime
        );
      }
      // A geometry element has no node of its own, so no fiber is reachable
      // from it — its host canvas's fiber is the scene's, not the entity's.
      if (isGeometryElement(el)) return geometryNoReactInternals();
      return extractReactState(el.element) ?? noReactInternals();
    }

    case 'getDiagnostics':
      // The one diagnostics builder (`../core/sdk-diagnostics.ts`), over THIS
      // page's registry and the capture / navigation pieces the page carries.
      return buildSdkDiagnostics({
        registeredElements: elements.length,
        hasConsoleCapture: isRecording(g.consoleCapture),
        hasNavigationTracker: !!g.navigationTracker,
        hasNavigationAdapter: !!resolveNavigationAdapter(g),
      });

    case 'getElementHistory':
      // The registry's per-element event log (`./history-commands.ts`); a
      // registry that keeps none answers `UB-CAPABILITY-UNAVAILABLE`, never `[]`.
      return elementHistoryCommand(payload, registry);

    case 'getRecentEffects':
      // The page's effect store, newest first (`./history-commands.ts`).
      return recentEffectsCommand(payload);

    case 'executeElementAction': {
      const startTime = performance.now();
      // One grammar, two accepted spellings beside the canonical {id, request},
      // and a RETURNED refusal for every other shape — before the first
      // `request` read below, so a mis-shaped payload can never throw a
      // TypeError out of this case (`./element-command-payload.ts`).
      const parsed = readElementActionPayload(payload);
      if (!parsed.ok) {
        return withPayloadGrammar(
          createActionFailure(parsed.elementId, 'INVALID_REQUEST', parsed.message, startTime),
          parsed,
          ELEMENT_ACTION_PAYLOAD_SHAPE
        );
      }
      const { id } = parsed;
      // Every arm below reads `params` only: the request's `params` with its
      // flat root fields folded in, the same way as on the HTTP executor
      // (`../control/element-action-params`). A new object, so the caller's
      // request is never written to. A `params` the root fields cannot be
      // folded into is refused, with the executor's code and message.
      const paramsReading = elementActionParams(parsed.request);
      if (!paramsReading.ok) {
        const failure = createActionFailure(
          id,
          'UB-VALIDATION-ERROR',
          paramsReading.message,
          startTime
        );
        return {
          ...failure,
          code: paramsReading.code,
          failureDetails: {
            ...failure.failureDetails,
            context: { action: parsed.request.action, field: 'params' },
          },
        };
      }
      const request = { ...parsed.request, params: paramsReading.params };
      // A request field this door cannot honour is refused by name, never
      // dropped: the one table both doors read
      // (`../control/request-field-handling`). The request is checked in the
      // executor's order: params, then request fields, then the wait after
      // the action, then `waitOptions`, then (in the dispatch below) the verb.
      // The relay reads `waitAfter` with its own idle detector, so the table
      // is told it has one, and a detector that failed to load is refused by
      // `waitAfterRefusal` below, naming why.
      const unhonoured = unhonouredRequestFields(parsed.request, 'relay', {
        idleDetector: true,
      });
      if (unhonoured) {
        const failure = createActionFailure(
          id,
          'UB-VALIDATION-ERROR',
          unhonoured.message,
          startTime
        );
        return {
          ...failure,
          failureDetails: {
            ...failure.failureDetails,
            context: { action: parsed.request.action, fields: unhonoured.fields },
          },
        };
      }
      // The wait after the action, checked before the action runs, as on the
      // executor and the relay's component path. The detector is loaded only
      // for a `waitAfter` that asks, so an action that asks for no wait builds
      // none; the wait then runs on the detector this check read, never on one
      // fetched again after the action. The relay is a wire door, so the wait
      // is bounded to what the runner's command budget leaves it.
      const waitAfterLimits = { maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS };
      const idleLoad = requestFieldAsks('value', parsed.request.waitAfter)
        ? await loadIdleDetector()
        : undefined;
      // Every exit between this load and the handoff below gives the lease
      // back: the refusal and the no-wait arm by name, a throw by the catch
      // (release is idempotent, so a lease already given back is not counted
      // twice).
      try {
        const idleRefusal = waitAfterRefusal(
          parsed.request,
          idleLoad?.detector ?? null,
          waitAfterLimits,
          idleLoad?.failure
        );
        if (idleRefusal) {
          idleLoad?.release();
          const failure = createActionFailure(
            id,
            'UB-VALIDATION-ERROR',
            idleRefusal.message,
            startTime
          );
          return {
            ...failure,
            failureDetails: {
              ...failure.failureDetails,
              context: { action: parsed.request.action, fields: [idleRefusal.field] },
            },
          };
        }
        const idleReading = readWaitAfter(parsed.request, waitAfterLimits);
        if (elementActionRun && idleLoad?.detector && idleReading.ok && idleReading.wait) {
          // The lease goes with the wait: the wrapper releases it once it has run.
          elementActionRun.idleWait = {
            detector: idleLoad.detector,
            spec: idleReading.wait,
            release: idleLoad.release,
          };
        } else {
          idleLoad?.release();
        }
      } catch (error) {
        idleLoad?.release();
        throw error;
      }

      // `waitOptions` is checked here, before anything reads it: the request's
      // fields reach this case as sent, and the shared wait takes a typed value.
      const waitOptionsReading = readWaitOptions(parsed.request.waitOptions, {
        maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS,
      });
      if (!waitOptionsReading.ok) {
        return createActionFailure(id, 'INVALID_REQUEST', waitOptionsReading.message, startTime);
      }
      const { waitOptions } = waitOptionsReading;

      // The verb, last of the request's own checks and before the stale-snapshot
      // gate or any element is resolved, as on the executor: a verb this switch
      // has no case for, and the element no custom action of, is refused here
      // with the refusal its `default:` arm would give.
      {
        const owner = getElement(id);
        if (
          !RELAY_ELEMENT_ACTIONS.includes(request.action) &&
          owner?.customActions?.[request.action] === undefined
        ) {
          const hint = describeUnknownAction(request.action, {
            elementId: owner?.id,
            accepted: relayAcceptedVerbs(owner),
            keyboardEntry: isTypedWithKeys(owner?.type),
          });
          const failure = createActionFailure(id, 'UNSUPPORTED_ACTION', hint.message, startTime);
          return {
            ...failure,
            failureDetails: {
              ...failure.failureDetails,
              context: { action: request.action, ...unknownActionContext(hint) },
            },
          };
        }
      }

      // Opt-in stale-snapshot precondition, on the INJECTED/RELAY path.
      //
      // This case is a wholly separate DOM implementation from
      // `DefaultActionExecutor.executeAction` — it never calls the executor —
      // so every guarantee the executor grew had to be wired here explicitly or
      // it simply did not exist for the consumers that reach the SDK this way
      // (qontinui-web and anything else driven through the relay or CDP). A
      // freshness gate that silently does nothing on one transport is exactly
      // the "shipped but unreachable" defect it was built to prevent.
      //
      // The verdict itself comes from the SHARED evaluator, not a second copy
      // of the rules: two implementations of "is this snapshot current?" would
      // drift, and a driver cannot pattern-match a failure whose prose depends
      // on which transport it happened to reach.
      let snapshotFreshness: SnapshotFreshness | undefined;
      if (typeof request.fromSnapshotId === 'string') {
        const freshnessRegistry = getGlobalRegistry();
        // A page registry from an SDK without snapshot identities answers
        // neither, so its verdict is 'indeterminate', as in the executor.
        snapshotFreshness = evaluateSnapshotFreshness(request.fromSnapshotId, {
          liveMountFold: freshnessRegistry.computeLiveMountFold?.(),
          lastSnapshotIdentity: freshnessRegistry.getLastSnapshotIdentity?.(),
        });
        if (snapshotFreshness.verdict === 'superseded') {
          const message = supersededSnapshotMessage(snapshotFreshness, id);
          const failure = createActionFailure(id, 'UB-STALE-ELEMENT', message, startTime);
          return {
            ...failure,
            failureDetails: {
              ...failure.failureDetails,
              staleReason: 'snapshot-superseded',
              // Re-FINDING this id would succeed and click the wrong thing, so
              // the re-snapshot recovery has to lead. Same ordering as the
              // executor's arm.
              suggestedActions: [
                {
                  suggestion: 'Take a fresh snapshot and re-resolve the target from it',
                  confidence: 0.95,
                  retryable: true,
                  priority: 0,
                },
                ...failure.failureDetails.suggestedActions,
              ],
            },
            snapshotFreshness,
          };
        }
      }

      // A page sentinel ("document", "body", "window") scrolls the page: the
      // shared resolver names `<html>` for it, bypassing the element registry
      // — for an id the registry does not hold, the precedence every sentinel
      // site applies (core/page-sentinel.ts).
      const pageScrollTarget =
        request.action === 'scroll' && !getElement(id) ? resolvePageSentinel(id, 'scroll') : null;

      // The executor's wait, on THIS path too (plan
      // 2026-12-08-the-ui-bridge-relay-drops-the-wait-an-element-action-asks-for):
      // the shared wait, run where the executor runs it — after the element
      // resolved (an id that resolves to nothing is refused at once, as there)
      // and before EVERY refusal on its state, or a refusal the wait was asked
      // to outlast would answer first. Nothing is dispatched when it runs out:
      // the answer is the executor's `UB-ACTION-TIMEOUT` failure. A page
      // sentinel resolves through no registration and never waits (a malformed
      // `waitOptions` on it is still refused above).
      // `registration` answers the registration the door would act through right
      // now, asked again on every poll: a remount replaces it with its node. The
      // answer's `target` is the node the last poll read.
      const waitForTarget = async (
        target: ActionTarget,
        registration: () => RegisteredElement,
        resolve: () => HTMLElement | SVGElement | null
      ): Promise<{
        target: ActionTarget;
        failure?: ReturnType<typeof buildActionWaitTimeoutFailure>;
      }> => {
        if (!waitOptions) return { target };
        // The relay's own gate below, so the wait passes exactly what that
        // gate accepts: `isRenderedForAction` (none for `unhover`), then the
        // click refusal / native-disabled refusal.
        const action = request.action;
        const custom = () => registration().customActions?.[action] !== undefined;
        const waitResult = await waitForActionTarget(
          target,
          waitOptions,
          {
            action,
            params: request.params,
            custom,
            rendered: (node) =>
              action === 'unhover' ||
              takesFilesUnrendered(node, action, custom()) ||
              isRenderedForAction(node),
            enabled: (node) => actionAcceptsAsEnabled(node, action, custom()),
          },
          resolve
        );
        // Reported on the answer, success or failure, as the executor does.
        if (elementActionRun) elementActionRun.waitDurationMs = waitResult.waitedMs;
        if (waitResult.met) return { target: waitResult.target };
        return {
          target: waitResult.target,
          failure: buildActionWaitTimeoutFailure(
            id,
            waitOptions,
            waitResult,
            startTime,
            snapshotFreshness,
            undefined
          ),
        };
      };

      // The refusals the element's own state decides, before and after any wait
      // for a cover: `null` lets the action through. `custom`: the element's
      // registration handles it.
      const stateFailure = (node: HTMLElement | SVGElement, custom: boolean) => {
        // `unhover` releases the page's single forced hover whichever element
        // it names, and that element is often the one the release just hid
        // again: it is never refused for visibility or `disabled`.
        if (request.action === 'unhover') return null;
        // NOT the canonical visibility verdict, deliberately: the dispatch
        // gate asks "is the node rendered at all" (`isRenderedForAction`,
        // `core/element-state`). Both arms share that check and its scope:
        // it runs before every action on a registered element except
        // `unhover` and a page-sentinel `scroll` (above), here and in
        // the HTTP executor's pre-dispatch gate (`performAction`), which adds
        // explicit inline zero-size and -9999px off-screen reads on top for
        // click-like actions only. The canonical
        // verdict would wrongly refuse here: an `off-screen` target is
        // scrolled into view by the action, an `occluded` one is the click
        // gate's (and the caller's) concern, and an `opacity: 0` control (its
        // `hidden` reason, e.g. a styled file input) still takes input. A
        // covered click-like target is refused by `refuseWhenBlocked`, below.
        if (!isRenderedForAction(node) && !takesFilesUnrendered(node, request.action, custom))
          return createActionFailure(
            id,
            'ELEMENT_NOT_VISIBLE',
            `Element ${id} exists but is not visible`,
            startTime
          );
        // Click-like actions refuse `aria-disabled`, native `disabled` and
        // effective `pointer-events: none` (waived for `hoverClick`) — the
        // SAME verdict the HTTP executor reaches and `ElementState.enabled`
        // publishes, so a relay click cannot report success on a control the
        // executor refuses. It runs before custom-action precedence, as in the
        // executor.
        const clickRefusal = getClickRefusal(node, request.action);
        if (clickRefusal)
          return createClickRefusalFailure(id, request.action, clickRefusal, startTime);
        // Every other action: native `disabled` only, and only for a verb
        // `refusedWhenNativelyDisabled` names — a mutating one or a custom
        // action; `hover`, `unhover`, `scroll`, `scrollIntoView` and `blur`
        // pass, as in the executor. A hover-revealed `pointer-events:none`
        // target must still be focusable, typeable, etc.
        if (
          refusedWhenNativelyDisabled(request.action, custom) &&
          readDisabledSignals(node).disabled
        )
          return createActionFailure(
            id,
            'ELEMENT_NOT_ENABLED',
            `Element ${id} is disabled`,
            startTime
          );
        return null;
      };

      let dom: HTMLElement;
      // The element's own registration, kept so the custom-action lookup below
      // can consult it. A page sentinel has no registration and therefore no
      // custom actions.
      let registered: RegisteredElement | undefined;
      if (pageScrollTarget) {
        dom = pageScrollTarget;
      } else {
        const found = getElement(id);
        if (!found)
          return createActionFailure(id, 'ELEMENT_NOT_FOUND', `Element ${id} not found`, startTime);
        let el: RegisteredElement = found;
        // A geometry element is dispatched by its own arm: never against the
        // host canvas, and gated on its reading rather than the canvas's.
        if (isGeometryElement(found)) {
          const { failure } = await waitForTarget(
            found,
            () => found,
            () => null
          );
          if (failure) return failure;
          return executeGeometryElementAction(
            id,
            found,
            request.action,
            request.params,
            startTime,
            snapshotFreshness,
            revealSourceOf(registry)
          );
        }
        const foundNode = (el.element ?? null) as HTMLElement | null;
        if (!foundNode)
          return createActionFailure(
            id,
            'ELEMENT_NOT_FOUND',
            `DOM element for ${id} not found`,
            startTime,
            el
          );
        // A registration whose node left the document is stale, not a state to
        // wait on: refused at once, with the executor's code and reason
        // (`UB-STALE-ELEMENT`, `staleReason: 'unmounted'`), before any wait.
        // Not the built-in `unhover`: it releases the page's forced hover
        // whichever element it names, an unmounted one included. A registered
        // `unhover` handler is the unmounted component's own, so it is refused.
        // Its details come from the shared catalog builder the executor uses, so
        // both doors give the same re-find advice and retry hint.
        if (!foundNode.isConnected && (request.action !== 'unhover' || el.customActions?.unhover)) {
          const message = `Element not found: ${id}. Element '${id}' was registered but is no longer in the DOM (component may have unmounted). Try re-discovering with find() or navigate to the page containing this element.`;
          return {
            success: false,
            error: message,
            failureDetails: {
              ...buildActionFailureDetails('UB-STALE-ELEMENT', message, {
                elementId: id,
                staleReason: 'unmounted',
                durationMs: performance.now() - startTime,
              }),
              selectorsTried: [`registry:${id}`],
            },
            durationMs: performance.now() - startTime,
            timestamp: Date.now(),
            snapshotFreshness,
          };
        }
        // The wait may end on another node than it began on (the element
        // remounted under its id). Everything below reads that node and the
        // registration that came with it, never the ones resolved above, or the
        // action would run the unmounted component's own handler.
        const waited = await waitForTarget(
          foundNode,
          () => el,
          () => {
            const now = getElement(id);
            // A geometry entity's `element` is the canvas it shares.
            if (!now || isGeometryElement(now) || !now.element?.isConnected) return null;
            el = now;
            return now.element;
          }
        );
        if (waited.failure) return waited.failure;
        const domEl = waited.target as HTMLElement;
        // A target another element covers: no user could make this press. The
        // executor's gate, awaited where the executor awaits it, before
        // custom-action precedence. It dispatched nothing, so a held forced
        // hover is kept. `hoverClick` is measured after its own hover, below.
        const custom = el.customActions?.[request.action] !== undefined;
        const refused = stateFailure(domEl, custom);
        if (refused) return refused;
        const covered = refuseWhenBlocked(domEl, request.action, request.params, custom);
        if (covered) {
          const blocked = await covered;
          if (blocked) return createBlockedFailure(id, request.action, blocked, startTime);
          // Time passed while the cover was waited out.
          const changed = stateFailure(domEl, custom);
          if (changed) return changed;
        }
        dom = domEl;
        registered = el;
      }

      // Auto-release, on THIS path too (plan
      // 2026-10-22-ui-bridge-hover-forces-the-css-hover-state, sub-decision 6).
      // qontinui-web (`createRelayHandlers`) and the runner's WS route reach the
      // SDK only through this case, which never calls the executor, so the
      // executor's `releaseAfter` does not cover them. Everything that returned
      // above (freshness, resolution, visibility, the click gate) did not
      // dispatch and keeps the hold; a write-class action that got here
      // releases it in the `finally` below once it completes, success or
      // failure — the same `releaseHeldAfterDispatch` `releaseAfter` runs.
      //
      // A failure returned from inside the switch BEFORE it touched the page
      // (`Cannot type into DIV`, a refused submit, malformed keys, an unknown
      // verb) is a validation refusal: `refuse` marks it not-dispatched, so it
      // keeps the hold like the refusals above. A response for an action that
      // did dispatch goes through `settleDispatched`, which releases first and
      // reports the release on that response — failure responses included.
      let forcedHover: ForcedHoverActionReport | undefined;
      let heldRelease: ForcedPseudoReleaseReport | undefined;
      // A drag's sequence warning, answered as `result: { warning }`, where the
      // executor answers its `performDrag` result.
      let dragWarning: string | undefined;
      // A `setFiles`'s `{ mode, files, … }`, answered as `result`, where the
      // executor answers its `performSetFiles` result.
      let setFilesResult: SetFilesResult | undefined;
      let relayDispatched = true;
      let releaseSettled = false;
      const refuse = <T>(failure: T): T => {
        relayDispatched = false;
        return failure;
      };
      const actuation = ActuationRecorder.forElement(
        dom,
        request.action,
        request.params,
        registered?.customActions?.[request.action] !== undefined
      );
      const settleDispatched = async <T extends object>(
        response: T
      ): Promise<T & { actuation: ActionActuation; forcedHover?: ForcedHoverActionReport }> => {
        releaseSettled = true;
        heldRelease = await releaseHeldAfterDispatch(request.action);
        return {
          ...response,
          ...(heldRelease ? { forcedHover: { ...forcedHover, released: heldRelease } } : {}),
          actuation: actuation.report(),
        };
      };
      // A missing or non-string verb never reaches this point: the payload
      // grammar at the top of this case refuses it as INVALID_REQUEST, so
      // `request.action` is a non-empty string from here on.
      // The registry and its discovery rescan, shared by both relay arms
      // (`hover`, `hoverClick`), exactly as the executor's `revealSource()`.
      const revealSource = revealSourceOf(registry);
      try {
        // Custom-action precedence — a registered handler wins over a
        // same-named built-in. This is the SAME defect, and the same fix, as
        // the block in `control/action-executor.ts` `performAction`; that fix
        // landed on the executor path only, so this transport still dispatched
        // the SDK's DOM synthesis over the top of a registered handler.
        //
        // THE DEFECT this closes: the runner's terminal pane registers a
        // `sendKeys` custom action whose handler writes to the pty. `sendKeys`
        // is ALSO a built-in verb in the switch below, so driving it through
        // the relay ran the built-in KeyboardEvent synthesis, the registered
        // handler never ran, no bytes reached the pty — and the call still
        // returned `success: true`. An instrument that reports success while
        // doing nothing is worse than one that fails loudly.
        //
        // Precedence is decided on THIS element's own registration, never on a
        // global name check: an element that does not register `sendKeys` still
        // gets the built-in. The options bag is ALWAYS supplied because
        // `ActionHandlerOptions` promises it and a handler written the
        // documented way (`(params, { signal }) => …`) throws on `undefined`;
        // an element action carries no cancellation source, so the signal is
        // inert (see `inertAbortSignal`). A handler throw falls to the outer
        // catch, which preserves its typed `code`.
        const customAction = registered?.customActions?.[request.action];
        if (customAction) {
          // The action's published `paramSchema` is validated first — the ONE
          // gate every custom-action door calls (`core/param-gate.ts`). A
          // refusal never reached the handler, so it keeps a held hover.
          const gate = gateActionParams(
            customAction.paramSchema,
            request.params,
            getDefaultParamValidationMode(),
            { action: request.action, ownerKind: 'element', ownerId: id }
          );
          if (!gate.ok) return refuse(createParamGateFailure(id, request.action, gate, startTime));
          const handlerResult = await customAction.handler(request.params, {
            signal: inertAbortSignal(),
          });
          return settleDispatched({
            success: true,
            action: request.action,
            elementId: id,
            // Additive: `JSON.stringify` drops it when the handler returned
            // nothing, so a void handler's envelope is unchanged.
            result: handlerResult,
            snapshotFreshness,
            durationMs: performance.now() - startTime,
            timestamp: Date.now(),
          });
        }

        switch (request.action) {
          case 'click':
          case 'hoverClick':
          case 'hover':
          case 'doubleClick':
          case 'rightClick':
          case 'middleClick': {
            // The six pointer verbs, one path shared with a geometry element's
            // pointer arm (`dispatchRelayPointerVerb`).
            const out = await dispatchRelayPointerVerb(
              dom,
              request.action,
              request.params,
              revealSource,
              (applied) => {
                forcedHover = { applied };
              },
              {
                refuseAfterHover: async (target) => {
                  const programmatic = isProgrammaticDispatch(request.params);
                  const reading = programmatic
                    ? readReachability(target, request.params, 'hoverClick')
                    : await measureSettledReachability(target, request.params, 'hoverClick');
                  actuation.measured(reading);
                  if (!programmatic && reading.verdict === 'blocked')
                    return createBlockedFailure(id, request.action, reading, startTime);
                  return stateFailure(dom, false);
                },
              }
            );
            // The hover changed the page, so its hold is released with the
            // refusal, which reports it applied, as the executor's does.
            if (!out.ok && out.failure) return settleDispatched({ ...out.failure, forcedHover });
            if (!out.ok)
              return refuse(createKindRefusalFailure(id, request.action, out.refusal, startTime));
            break;
          }
          case 'focus': {
            const arm = focusArm(dom);
            if (!arm.ok) return refuse(createKindRefusalFailure(id, 'focus', arm, startTime));
            // Read back, as the executor's `performFocus` does: a `focus()` the
            // browser ignored (an unrendered or inert node) is a dispatched
            // failure, not a success.
            if (!focusAndReadBack(dom)) {
              const failure = createActionFailure(
                id,
                'UB-ACTION-FAILED',
                'focus did not land on the element (focus_not_taken)',
                startTime
              );
              return settleDispatched({
                ...failure,
                failureDetails: {
                  ...failure.failureDetails,
                  context: { action: 'focus', reason: 'focus_not_taken' },
                },
              });
            }
            break;
          }
          case 'blur':
            dom.blur();
            break;
          case 'unhover':
            // Releases the single forced hover, whichever element it names;
            // `released: false` when nothing was held.
            forcedHover = { released: await releaseForcedPseudoState('explicit') };
            break;
          case 'scrollIntoView': {
            type ScrollLogicalPos = 'start' | 'center' | 'end' | 'nearest';
            const sivParams = request.params as
              | { smooth?: boolean; block?: ScrollLogicalPos; inline?: ScrollLogicalPos }
              | undefined;
            // `smooth` is read as the executor reads it: truthy is smooth,
            // anything else (unset included) instant. This door read
            // `smooth !== false`, so an unset `smooth` scrolled smoothly here
            // and instantly over the executor.
            const sivSmooth = Boolean(sivParams?.smooth);
            const sivBlock = sivParams?.block || 'center';
            const sivInline = sivParams?.inline || 'nearest';
            // Measured against the element's scroll containers, not the window
            // alone, then re-read after the native call (which can be a real
            // no-op, e.g. under an `overflow:hidden` ancestor).
            const siv = await scrollIntoViewVerified(dom, {
              smooth: sivSmooth,
              block: sivBlock,
              inline: sivInline,
            });
            if (!siv.alreadyVisible && !siv.scrolled) {
              return settleDispatched(
                createNoScrollEffectFailure(id, noScrollIntoViewMessage(), startTime)
              );
            }
            return settleDispatched({
              success: true,
              action: 'scrollIntoView',
              elementId: id,
              durationMs: performance.now() - startTime,
              alreadyVisible: siv.alreadyVisible,
              scrolled: siv.scrolled,
              visible: siv.visible,
              timestamp: Date.now(),
            });
          }
          case 'scroll': {
            type ScrollDir = 'up' | 'down' | 'left' | 'right';
            const scrollParams = request.params as
              | {
                  direction?: ScrollDir;
                  amount?: number;
                  deltaY?: number;
                  deltaX?: number;
                  position?: { x: number; y: number };
                  toElement?: string;
                  smooth?: boolean;
                }
              | undefined;
            const behavior = scrollParams?.smooth ? ('smooth' as const) : ('auto' as const);
            // The nearest scroll container, the element itself included,
            // else the page's: the one rule both doors read
            // (`findScrollContainer`). This door used to keep the element
            // itself when nothing scrolled it and the page did not overflow.
            const scrollTarget = findScrollContainer(dom);
            const before = {
              scrollTop: scrollTarget.scrollTop,
              scrollLeft: scrollTarget.scrollLeft,
            };
            // The params are read in the order the executor's `performScroll`
            // reads them: `toElement`, else `position`, else `deltaX` /
            // `deltaY`, else `direction` and `amount` (100 when unset or 0). This
            // door used to ignore `toElement` and `position`, and scrolled 300 for
            // an unset `amount`.
            let revealed = false;
            if (scrollParams?.toElement) {
              const lookup = findScrollToElement(scrollParams.toElement);
              if (!lookup.ok)
                return refuse(
                  createActionFailure(id, 'UB-ACTION-FAILED', lookup.message, startTime)
                );
              const r = await scrollIntoViewVerified(lookup.target, {
                smooth: behavior === 'smooth',
                block: 'start',
              });
              revealed = r.alreadyVisible || r.scrolled;
            } else {
              if (scrollParams?.position) {
                scrollTarget.scrollTo({
                  left: scrollParams.position.x,
                  top: scrollParams.position.y,
                  behavior,
                });
              } else {
                let dx: number;
                let dy: number;
                if (scrollParams?.deltaY !== undefined || scrollParams?.deltaX !== undefined) {
                  // deltaY/deltaX use wheel-event semantics: positive = down/right, negative = up/left.
                  dx = scrollParams.deltaX ?? 0;
                  dy = scrollParams.deltaY ?? 0;
                } else {
                  const direction = scrollParams?.direction || 'down';
                  const amount = scrollParams?.amount || 100;
                  dx = direction === 'right' ? amount : direction === 'left' ? -amount : 0;
                  dy = direction === 'down' ? amount : direction === 'up' ? -amount : 0;
                }
                scrollTarget.scrollBy({ left: dx, top: dy, behavior });
              }
            }
            // After every branch, `toElement` included, as the executor waits:
            // a smooth scroll can still be moving the container after the
            // target's own settle, and `scrollInfo.after` must not be read
            // mid-scroll. Use setTimeout instead of requestAnimationFrame —
            // rAF doesn't fire when the tab is backgrounded, which causes SSE
            // relay timeouts. scrollBy with behavior:'auto' is synchronous, so
            // a minimal yield suffices; a smooth scroll waits (bounded) for the
            // position to settle.
            await settleScroll(
              () => `${scrollTarget.scrollTop}:${scrollTarget.scrollLeft}`,
              behavior === 'smooth'
            );
            const after = {
              scrollTop: scrollTarget.scrollTop,
              scrollLeft: scrollTarget.scrollLeft,
            };
            const scrollChanged =
              before.scrollTop !== after.scrollTop || before.scrollLeft !== after.scrollLeft;
            const scrollInfo = { before, after, changed: scrollChanged };
            if (!scrollChanged && !revealed) {
              // Not scrollable that way, or already at the boundary: nothing
              // moved, and no `toElement` was brought into view.
              return settleDispatched(
                createNoScrollEffectFailure(
                  id,
                  'scroll had no effect: the scroll position did not change (the target is not ' +
                    'scrollable in that direction, or is already at its boundary)',
                  startTime,
                  scrollInfo
                )
              );
            }
            return settleDispatched({
              success: true,
              action: 'scroll',
              elementId: id,
              durationMs: performance.now() - startTime,
              scrollInfo,
              timestamp: Date.now(),
            });
          }
          case 'toggle': {
            // The executor's arms, shared: a checkbox, details/summary, dialog,
            // aria-expanded or ARIA switch/checkbox — never a click on an element
            // that has none of them.
            const arm = toggleArm(dom);
            if (!arm.ok)
              return refuse(createKindRefusalFailure(id, request.action, arm, startTime));
            arm.apply();
            break;
          }
          case 'type': {
            const arm = typeArm(dom);
            if (!arm.ok)
              return refuse(createKindRefusalFailure(id, request.action, arm, startTime));
            // No `text` string is refused, as on the executor and with its
            // message: typing '' in its place answered success and wrote nothing.
            const text = request.params?.text;
            if (typeof text !== 'string')
              return refuse(
                createActionFailure(
                  id,
                  'UB-ACTION-FAILED',
                  typeTextRequiredMessage(request.params),
                  startTime
                )
              );
            // Cleared first only on `clear === true`, as on the executor: a
            // truthy `"true"` or `1` used to clear here and append there.
            // `delay` is read and bounded as there, and refused with its message.
            // A date, time or colour input never reads `delay`, as there.
            const delay = arm.writesWhole
              ? ({ ok: true, delayMs: 0 } as const)
              : readTypeDelay(request.params?.delay, text);
            if (!delay.ok)
              return refuse(createActionFailure(id, 'UB-ACTION-FAILED', delay.message, startTime));
            await arm.apply(text, {
              clearFirst: request.params?.clear === true,
              delayMs: delay.delayMs,
            });
            break;
          }
          case 'clear': {
            const arm = clearArm(dom);
            if (!arm.ok)
              return refuse(createKindRefusalFailure(id, request.action, arm, startTime));
            arm.apply();
            break;
          }
          case 'setValue': {
            // A <select> too, as on the executor: a registered select advertises
            // `setValue`, and this door used to refuse it.
            const arm = setValueArm(dom);
            if (!arm.ok)
              return refuse(createKindRefusalFailure(id, request.action, arm, startTime));
            // No `value` is refused, as on the executor and with its message:
            // writing '' in its place answered success.
            const value = request.params?.value as string | null | undefined;
            // `null` is no value: written, it became `''`.
            if (value === undefined || value === null)
              return refuse(
                createActionFailure(id, 'UB-ACTION-FAILED', SET_VALUE_REQUIRED_MESSAGE, startTime)
              );
            arm.apply(value);
            break;
          }
          case 'autocomplete': {
            const arm = textEntryArm(dom, 'autocomplete');
            if (!arm.ok)
              return refuse(createKindRefusalFailure(id, request.action, arm, startTime));
            const options = request.params as AutocompleteAction | undefined;
            if (!options?.searchText)
              return refuse(
                createActionFailure(
                  id,
                  'UB-ACTION-FAILED',
                  'Autocomplete action requires searchText parameter',
                  startTime
                )
              );
            const outcome = await autocompleteSelect(arm.control, options);
            if (!outcome.ok) {
              // The field was typed into: a missing suggestion is an outcome of
              // a dispatched action, not a refusal.
              return settleDispatched(
                createActionFailure(id, 'UB-ACTION-FAILED', outcome.message, startTime)
              );
            }
            break;
          }
          case 'select': {
            const arm = selectArm(dom);
            if (!arm.ok)
              return refuse(createKindRefusalFailure(id, request.action, arm, startTime));
            // No `value` is refused before either arm, as on the executor and
            // with its message: a native <select> used to be set to '' and
            // answer success.
            if (request.params?.value === undefined || request.params.value === null)
              return refuse(
                createActionFailure(
                  id,
                  'UB-ACTION-FAILED',
                  SELECT_VALUE_REQUIRED_MESSAGE,
                  startTime
                )
              );
            if (arm.arm === 'native') {
              // The executor's native arm (`control/native-select`): this door
              // used to set `.value` from `value` alone, ignoring `byLabel`,
              // `additive` and an array value, and fired `change` without
              // `input`. A value no option matches is refused before anything
              // changes, with the executor's message.
              const outcome = selectNativeOptions(arm.control, {
                value: request.params.value,
                byLabel: request.params.byLabel,
                additive: request.params.additive,
              });
              if (!outcome.ok)
                return refuse(
                  createActionFailure(id, 'UB-ACTION-FAILED', outcome.message, startTime)
                );
            } else {
              // A Radix/shadcn `<SelectTrigger>` is a `<button role="combobox">`.
              // The snapshot reports it as `role: "combobox"`, and the HTTP
              // action-executor has serviced it for months — this path used to
              // answer `Cannot select on BUTTON` for the SAME element, so the
              // payload advertised a contract only one of the two action paths
              // honoured. Both now call one implementation.
              // Opening it is a click on the trigger, so a covered trigger is
              // refused, as on the executor.
              const covered = refuseCoveredTrigger(dom, request.params);
              if (covered) {
                const blocked = await covered;
                if (blocked) return refuse(createBlockedFailure(id, 'select', blocked, startTime));
                const changed = stateFailure(dom, false);
                if (changed) return refuse(changed);
                actuation.remeasure();
              }
              const outcome = await comboboxSelect(dom, {
                value: request.params?.value as string,
                byLabel: request.params?.byLabel as boolean | undefined,
              });
              if (!outcome.ok) {
                // Typed failure, not a resolved no-op: a `success: true` over a
                // control that never opened is a false green.
                // The combobox WAS driven (it was opened and searched); its failure
                // is an outcome of a dispatched action, not a refusal.
                return settleDispatched(
                  createActionFailure(id, 'UB-ACTION-FAILED', outcome.message, startTime)
                );
              }
            }
            break;
          }
          case 'check':
          case 'uncheck': {
            // The executor's arms, shared: a checkbox or radio <input>, or an
            // ARIA switch / checkbox / radio — not any <input> (a text field has
            // no checked state), and a role="switch" is no longer refused here.
            const arm = checkArm(dom, request.action === 'check');
            if (!arm.ok)
              return refuse(createKindRefusalFailure(id, request.action, arm, startTime));
            arm.apply();
            break;
          }
          case 'submit': {
            // No owner form is the typed refusal, as on the executor. A click
            // fallback here used to report success for an element with no form
            // to submit.
            const arm = formOwnerArm(dom, 'submit');
            if (!arm.ok)
              return refuse(createKindRefusalFailure(id, request.action, arm, startTime));
            const refused = requestFormSubmit(arm.form, dom);
            if (refused)
              return refuse(
                createActionFailure(id, 'ACTION_REJECTED', `Element ${id}: ${refused}`, startTime)
              );
            break;
          }
          case 'reset': {
            const arm = formOwnerArm(dom, 'reset');
            if (!arm.ok)
              return refuse(createKindRefusalFailure(id, request.action, arm, startTime));
            arm.form.reset();
            break;
          }
          case 'sendKeys': {
            const rawKeys = request.params?.keys;
            // A non-empty `keys` array is the one spelling, as on the
            // executor and with its message, refused before anything is
            // dispatched. This door used to type a string `keys` (or a `text`)
            // character by character, so `keys: "Enter"` typed E-n-t-e-r here
            // while the array element "Enter" is the Enter key on both doors.
            if (!Array.isArray(rawKeys) || rawKeys.length === 0 || request.params?.text != null)
              return refuse(
                createActionFailure(
                  id,
                  'UB-ACTION-FAILED',
                  SEND_KEYS_KEYS_REQUIRED_MESSAGE,
                  startTime
                )
              );
            // Normalize through the ONE shared key grammar before anything is
            // dispatched: a bare string element is shorthand for `{ key }`,
            // and any other malformed element fails the action. This loop
            // used to `continue` past an element with no usable `key`, so
            // `keys: [42]` dispatched nothing and reported success.
            const normalized = normalizeKeyDescriptors(rawKeys);
            if (!normalized.ok)
              return refuse(
                createActionFailure(
                  id,
                  'UB-ACTION-FAILED',
                  `sendKeys: ${normalized.error}`,
                  startTime
                )
              );
            dom.focus();
            actuation.focused(dom);
            const keyDelay = (request.params?.delay as number | undefined) || 0;
            // A key edits the value of a text field only, with the helper the
            // executor's sendKeys uses (`applyKeyToTextField`): this door used
            // to dispatch the key events alone, so the value never changed.
            // Every element still receives the key events.
            const field = textEntryControl(dom);
            // Helper: determine if a key should produce a keypress event.
            // Only printable characters (single char, no ctrl/alt/meta modifiers) generate keypress.
            const shouldKeypress = (
              key: string,
              mods: { ctrl?: boolean; alt?: boolean; meta?: boolean }
            ) => key.length === 1 && !mods.ctrl && !mods.alt && !mods.meta;

            // The events come from the ONE shared builder in `core/key-events`,
            // which supplies `code` and the legacy `keyCode`/`which`/`charCode`
            // fields. Hand-rolled inits here used to omit all four, so an app
            // handler reading `e.keyCode` saw 0 and the dispatch reached
            // nothing.
            for (const { key, modifiers } of normalized.keys) {
              const mods = modifiers || {};
              dom.dispatchEvent(
                new KeyboardEvent('keydown', buildKeyboardEventInit(key, mods, 'keydown'))
              );
              if (shouldKeypress(key, mods)) {
                dom.dispatchEvent(
                  new KeyboardEvent('keypress', buildKeyboardEventInit(key, mods, 'keypress'))
                );
              }
              if (field) applyKeyToTextField(field, key, mods);
              dom.dispatchEvent(
                new KeyboardEvent('keyup', buildKeyboardEventInit(key, mods, 'keyup'))
              );
              // `delay` ms after each key, read as the executor's sendKeys
              // reads it. This door did not read `delay` and sent every key at
              // once.
              if (keyDelay > 0) await new Promise((r) => setTimeout(r, keyDelay));
            }
            break;
          }
          case 'drag': {
            // The flat root fields are already in `params`, folded the same
            // way as on the executor; the target is `target` alone, as there.
            const dragOptions = (request.params ?? {}) as DragAction;
            const dragTarget = dragOptions.target;
            // A geometry drop target has no node to drop onto (its `element`
            // is the host canvas): refused before anything is dispatched, as
            // the executor refuses it. The target is resolved only when no
            // `targetPosition` is given (`performDragSequence`).
            if (
              !dragOptions.targetPosition &&
              dragTarget?.elementId &&
              isGeometryElement(getElement(dragTarget.elementId))
            ) {
              return refuse(
                createKindRefusalFailure(
                  id,
                  request.action,
                  geometryDropTargetRefusal(dragTarget.elementId),
                  startTime
                )
              );
            }
            // This path used to dispatch ONLY HTML5 drag events, so a
            // pointer- or mouse-driven drag (most React drag code) silently
            // no-oped here while the HTTP executor drove it. It now runs the
            // shared sequence; `html5` defaults ON to keep emitting the
            // HTML5 events this path always sent.
            const dragOutcome = await performDragSequence(
              dom as HTMLElement,
              { ...dragOptions, html5: dragOptions.html5 ?? true },
              (t) => {
                if (t.elementId) {
                  const registered = getElement(t.elementId)?.element as HTMLElement | undefined;
                  if (registered) return registered;
                  return findElementByIdentifier(t.elementId);
                }
                return t.selector ? document.querySelector<HTMLElement>(t.selector) : null;
              },
              actuation.remeasure
            );
            if (!dragOutcome.ok)
              return refuse(
                createActionFailure(id, 'UB-ACTION-FAILED', dragOutcome.message, startTime)
              );
            dragWarning = dragOutcome.warning;
            break;
          }
          case 'setFiles': {
            // The executor's verb, shared (`control/set-files.ts`): every
            // refusal is decided before an event is dispatched, so it keeps a
            // held hover like the refusals above.
            const outcome = performSetFiles(dom, request.params);
            if (!outcome.ok)
              return refuse(
                createActionFailure(id, 'UB-ACTION-FAILED', outcome.message, startTime)
              );
            setFilesResult = outcome.result;
            break;
          }
          default: {
            const hint = describeUnknownAction(request.action, {
              elementId: registered?.id,
              accepted: relayAcceptedVerbs(registered),
              keyboardEntry: isTypedWithKeys(registered?.type),
            });
            const failure = createActionFailure(id, 'UNSUPPORTED_ACTION', hint.message, startTime);
            return refuse({
              ...failure,
              failureDetails: {
                ...failure.failureDetails,
                context: { action: request.action, ...unknownActionContext(hint) },
              },
            });
          }
        }
      } catch (err) {
        // A custom-action handler's typed throw carries its own
        // machine-readable code (+ any fields it attached) — preserve it
        // instead of flattening to prose, exactly as the executor path does.
        // `readHandlerErrorEnvelope` returns undefined for an ordinary `Error`,
        // so every pre-existing failure keeps its historical shape.
        const handlerError = readHandlerErrorEnvelope(err);
        const failure = createActionFailure(
          id,
          'ACTION_REJECTED',
          `Action failed: ${(err as Error).message}`,
          startTime
        );
        if (!handlerError) return settleDispatched(failure);
        return settleDispatched({
          ...failure,
          // Hoisted so callers can match on `code` without walking
          // `failureDetails.context` — parity with the executor path.
          code: handlerError.code,
          failureDetails: {
            ...failure.failureDetails,
            context: {
              action: request.action,
              code: handlerError.code,
              ...handlerError.fields,
            },
          },
        });
      } finally {
        if (relayDispatched && !releaseSettled) {
          heldRelease = await releaseHeldAfterDispatch(request.action);
        }
      }
      if (heldRelease) forcedHover = { ...forcedHover, released: heldRelease };
      return {
        success: true,
        action: request.action,
        elementId: id,
        // Present only when the caller opted in — and `indeterminate` is a real
        // answer here, not an omission: it says the action ran WITHOUT its
        // freshness being verified.
        snapshotFreshness,
        // `hover` / `hoverClick` / `unhover`, and a write-class action that
        // released a held hover: what was forced and/or released.
        ...(forcedHover ? { forcedHover } : {}),
        // A drag whose source does not look draggable: the sequence's warning,
        // as the executor answers it.
        ...(dragWarning !== undefined ? { result: { warning: dragWarning } } : {}),
        ...(setFilesResult !== undefined ? { result: setFilesResult } : {}),
        actuation: actuation.report(),
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
      };
    }

    // Phase 2.1 (plan 2026-05-03) — POST /control/element/:id/expect served
    // by the in-browser SDK runtime. Reuses `pollWaitForElement` so the
    // predicate semantics stay aligned with `/ai/wait-for-element`. The
    // 422 status is stamped by the relay handler upstream — this command
    // returns the data body unchanged.
    case 'expectElement': {
      const { id, request } = payload as {
        id: string;
        request: { state: WaitForElementState; timeout?: number; pollMs?: number };
      };
      const requestedState = request?.state;
      if (typeof requestedState !== 'string') {
        return {
          success: false,
          error: "expectElement: 'state' is required",
          timestamp: Date.now(),
        };
      }
      if (!WAIT_FOR_ELEMENT_STATES.includes(requestedState)) {
        return {
          success: false,
          error: `expectElement: invalid state '${requestedState}', expected one of ${WAIT_FOR_ELEMENT_STATES.join('|')}`,
          timestamp: Date.now(),
        };
      }
      const timeoutMs = Math.min(
        Math.max(typeof request?.timeout === 'number' ? request.timeout : 5000, 0),
        30_000
      );
      const pollMs = Math.max(typeof request?.pollMs === 'number' ? request.pollMs : 100, 10);
      const takeSnapshot = (): ElementSnapshot => {
        try {
          return snapshotFromRegisteredElement(getElement(id));
        } catch {
          return { registered: false, state: null };
        }
      };
      const outcome = await pollWaitForElement({
        takeSnapshot,
        predicate: requestedState,
        timeoutMs,
        pollMs,
      });
      const observedState = outcome.observed
        ? {
            registered: outcome.observed.registered,
            state: (outcome.observed.state as Record<string, unknown> | null) ?? null,
          }
        : null;
      return {
        passed: outcome.found,
        observedState,
        durationMs: outcome.durationMs,
        ...(outcome.visibilityUnmeasured ? VISIBILITY_UNMEASURED_TIMEOUT : {}),
      };
    }

    case 'highlightElement': {
      const highlighted = getElement(payload.id as string);
      // Outlining a geometry element's host would outline the whole canvas.
      if (isGeometryElement(highlighted)) {
        return {
          success: false,
          error: `Element ${highlighted.id} is a geometry element (a 3D entity drawn in a canvas): it has no DOM node to outline`,
        };
      }
      const dom = (highlighted?.element ?? null) as HTMLElement | null;
      if (dom) {
        const origOutline = dom.style.outline;
        const origTransition = dom.style.transition;
        dom.style.transition = 'outline 0.2s';
        dom.style.outline = '3px solid #ff6b00';
        setTimeout(() => {
          dom.style.outline = origOutline;
          dom.style.transition = origTransition;
        }, 2000);
      }
      return { success: true };
    }

    // ======================================================================
    // App-agnostic interaction relay commands
    //
    // These mirror the standalone-server convenience endpoints
    // (server/handlers.ts: clickByText/clickBySelector/typeInto/readValue/
    // findByText) so the relay path (web SSE, runner WS) executes the SAME
    // app-agnostic interactions against the connected tab's live DOM instead
    // of hitting `default: throw` and silently falling back to the runner's
    // own webview. Each case returns the bare data object the standalone
    // handler passes to `success(...)`; `relayCommand` re-wraps it. The
    // action strings are pinned canonical in
    // `INTERACTION_RELAY_COMMAND_ACTIONS` (server/types.ts) and guarded by
    // `relay-handlers.contract.test.ts`.
    // ======================================================================

    // clickByText / clickBySelector / typeInto / readValue / findByText share
    // their bodies with the standalone server dispatcher (`server/handlers.ts`)
    // via `server/page-primitives` (browser-safe, zero-dependency), so the
    // §4.6 redaction gates exist exactly once. This relay path supplies only
    // its side-effect adapter (`gatedPrimaryClick` — an element action's click
    // refusals, then the shared primary-click sequence at `position`, the
    // same adapter the standalone server passes — and `reactAwareFill`) and returns the bare data object (or
    // `{ success: false, error }`) that `relayCommand` re-wraps.
    case 'clickByText': {
      const { text, tag, exact, position } = payload as {
        text?: string;
        tag?: string;
        exact?: boolean;
        position?: MouseAction['position'];
      };
      const r = await clickByTextPrimitive(text, { tag, exact }, (el) =>
        gatedPrimaryClick(el, position)
      );
      return r.ok ? r.data : createClickByFailure(r);
    }

    case 'clickBySelector': {
      const { selector, index, position } = payload as {
        selector?: string;
        index?: number;
        position?: MouseAction['position'];
      };
      const r = await clickBySelectorPrimitive(selector, index, (el) =>
        gatedPrimaryClick(el, position)
      );
      return r.ok ? r.data : createClickByFailure(r);
    }

    case 'typeInto': {
      const { selector, label, text, clear } = payload as {
        selector?: string;
        label?: string;
        text?: string;
        clear?: boolean;
      };
      const r = typeIntoPrimitive({ selector, label, text, clear }, reactAwareFill);
      return r.ok ? r.data : { success: false, error: r.error };
    }

    case 'readValue': {
      const { selector, index, all } = payload as {
        selector?: string;
        index?: number;
        all?: unknown;
      };
      const r = readValuePrimitive(selector, index, { all });
      return r.ok ? r.data : { success: false, error: r.error };
    }

    // Document-scoped key dispatch. Unlike the element-scoped `sendKeys`
    // action (inside `executeElementAction`), this reaches global
    // `document`/`window` keydown listeners, which is where Escape-to-close
    // behavior actually lives.
    case 'sendKeysToPage': {
      const { keys, target, delay } = payload as {
        keys?: unknown;
        target?: unknown;
        delay?: number;
      };
      const r = await sendKeysToPagePrimitive({ keys, target, delay });
      return r.ok ? r.data : { success: false, error: r.error };
    }

    case 'findByText': {
      const { text, tag, exact } = payload as {
        text?: string;
        tag?: string;
        exact?: boolean;
      };
      const r = findByTextPrimitive(text, { tag, exact });
      return r.ok ? r.data : { success: false, error: r.error };
    }

    case 'find':
    case 'discover': {
      // Canonical filter (src/core/find-filter.ts) — shared with the executor,
      // the direct server handlers and the relay's cached arm, so the
      // historical copies cannot drift again. It owns the WHOLE FindRequest
      // surface: interactive / hidden (default TRUE — hidden elements included
      // unless explicitly excluded), type / role / label / text / testId,
      // content and media (rows IN unless `includeContent` / `includeMedia`
      // is false; `mediaOnly`, `mediaType`, `brokenOnly`, `missingAltOnly`,
      // `srcPattern`, `oversizeThreshold`), `root` / `selector`, and `limit`.
      // A request it cannot honour is answered as a typed failure — the relay
      // server reads `code` off this reply — never as an empty page.
      let filtered: RegisteredElement[];
      const filterCtx: CanonicalFindContext = { transport: 'relay', registrySize: elements.length };
      try {
        filtered = applyCanonicalFindFilter(elements, payload as CanonicalFindCriteria, filterCtx);
      } catch (err) {
        if (isFindRefusalError(err)) {
          return { success: false, error: err.message, code: err.code, refusal: err.refusal };
        }
        throw err;
      }
      // F3 readiness signal (plan 2026-06-12 item 5): mirror the snapshot's
      // `registration` block on find/discover so pollers can distinguish
      // "page not hydrated/registered yet" (`everHadRegistrations: false`)
      // from "genuinely zero matches" (`true` + empty). Degrades gracefully
      // to the conservative default if the registry probe throws.
      // `contentDropped` stays absent (UNKNOWN) in the fallback: a registry this
      // could not read has not said that nothing was dropped.
      let registration: {
        totalRegistered: number;
        everHadRegistrations: boolean;
        byRoute: Record<string, { count: number; ids: string[] }>;
        contentDropped?: number;
      } = {
        totalRegistered: elements.length,
        everHadRegistrations: false,
        byRoute: {},
      };
      try {
        const reg = getGlobalRegistry();
        registration = {
          totalRegistered: elements.length,
          everHadRegistrations: reg.hasEverHadRegistrations(),
          byRoute: reg.getCountsByRoute(),
        };
        // Absent while a counting source has not measured: UNKNOWN, not 0.
        const contentDropped = reg.getContentDropped();
        if (contentDropped !== undefined) registration.contentDropped = contentDropped;
      } catch {
        // Fall back to the conservative default above.
      }
      // The request-scoped projection (`properties` / `attributes`), read off
      // each RETURNED row's live node. See `core/element-projection.ts`.
      const projection = filterCtx.projection;
      const findElements = filtered.map((e) => {
        // The state (the filter's own read, else `getState()` here) is taken
        // before the row is built: on a media element `getState()` re-captures
        // the observation, so the top-level `mediaMetadata` is as fresh as
        // `state`.
        const row = elementToFindResult(
          e,
          (reportedState(filterCtx, e) as ElementState | undefined) ?? e.getState()
        );
        return projection ? { ...row, projection: projectElement(ownNodeOf(e), projection) } : row;
      });
      return {
        elements: findElements,
        total: filtered.length,
        // Folded over exactly the array being returned. This is the payload
        // the runner re-folds in Rust to answer "did that click change
        // anything?", so it must carry `mountEvidence` — otherwise a driver
        // cannot tell a generation that matched from a generation that was
        // never able to move. See `FindResponse.signature`.
        signature: computeSnapshotSignature(findElements),
        durationMs: 0,
        timestamp: Date.now(),
        registration,
        // Rows a media-fact filter could not evaluate — out of `elements`,
        // and said so. See `FindResponse.unevaluated`.
        ...(filterCtx.unevaluated ? { unevaluated: filterCtx.unevaluated } : {}),
      };
    }

    case 'getElementTree':
      return {
        root: document.title,
        elements: elements.length,
        tree: elements.slice(0, 50).map((e) => ({
          id: e.id,
          // A geometry element's tag and text come from its registration,
          // never from its host canvas.
          tag: isGeometryElement(e) ? GEOMETRY_TAG_NAME : e.element.tagName.toLowerCase(),
          // §4.6: inside a boundary, both the scraped label and the textContent
          // are the boundary's secret — collapse the whole cell.
          text: isContentRedacted(e.element)
            ? REDACTED_VALUE
            : truncateCodePoints(
                isGeometryElement(e)
                  ? geometryName(e)
                  : (e.label ?? readScrubbedText(e.element) ?? ''),
                50
              ),
        })),
      };

    case 'getTabInfo':
      return {
        url: window.location.href,
        pathname: window.location.pathname,
        title: document.title,
        timestamp: Date.now(),
      };

    // ======================================================================
    // Control — Components
    // ======================================================================

    // Tauri runner sends these command names (snake_case) directly via IPC
    case 'get_components': {
      return {
        count: components.length,
        components: components.map((c) => ({
          id: c.id,
          name: c.name,
          description: c.description,
          // Phase 4 carries `effect` onto the Tauri IPC channel too — it is
          // half of UI Bridge's dual-channel design, so a walker driving a
          // Tauri app must be able to exclude destructive actions here as
          // well as over HTTP. `paramSchema` was still absent at this seam
          // when Phase 4 landed; it is emitted below as of 2026-08-23, at the
          // same time the seam started routing through the executor that
          // enforces it.
          actions: c.actions.map((a) => ({
            id: a.id,
            label: a.label,
            description: a.description,
            effect: a.effect,
            // `paramSchema` too, as of 2026-08-23. It is what an agent reads
            // to build conforming params, and the executor now VALIDATES
            // against it on this channel — publishing the enforcement without
            // the declaration would be the same self-contradiction the plan
            // is fixing on the HTTP side.
            paramSchema: a.paramSchema,
            // Phase 5's `signature` is deliberately NOT emitted here: it holds
            // a closure, and this is an IPC projection that gets structured-
            // cloned. See the note on `serializeRegisteredComponent`.
          })),
          elementIds: c.elementIds,
          state: c.getState?.() ?? {},
          mounted: true,
        })),
        timestamp: Date.now(),
      };
    }

    case 'get_component': {
      const compId = (payload.componentId ?? payload.id) as string;
      const comp = registry.getComponent(compId);
      if (!comp) {
        return {
          success: false,
          error: inProcessComponentNotFoundMessage(compId),
          timestamp: Date.now(),
        };
      }
      return {
        id: comp.id,
        name: comp.name,
        description: comp.description,
        actions: comp.actions.map((a) => ({
          id: a.id,
          label: a.label,
          description: a.description,
          // Phase 4 — see the `get_components` twin above.
          effect: a.effect,
          // `paramSchema` — see the `get_components` twin above.
          paramSchema: a.paramSchema,
          // `signature` deliberately absent — see the `get_components` twin.
        })),
        elementIds: comp.elementIds,
        state: comp.getState?.() ?? {},
        mounted: true,
        timestamp: Date.now(),
      };
    }

    case 'execute_component_action': {
      const compId = (payload.componentId ?? payload.id) as string;
      // The payload whole, minus the keys that name the component and the
      // action: see `componentActionRequestFromWire`.
      const request = componentActionRequestFromWire(payload);
      return await runComponentActionCommand(registry, compId, request, waitAfterDeadline);
    }

    case 'getComponentState': {
      const compId = payload.id as string;
      const comp = registry.getComponent(compId);
      if (!comp) {
        return {
          success: false,
          error: inProcessComponentNotFoundMessage(compId),
          timestamp: Date.now(),
        };
      }
      return {
        success: true,
        state: comp.getState?.() ?? {},
        computed: comp.getComputed?.() ?? {},
        timestamp: Date.now(),
      };
    }

    // `GET /control/{component,element}/:id/capture` (matches_isolated_render).
    case 'getComponentCapture':
    case 'getElementCapture':
      return componentCaptureCommandResult(
        captureComponent(
          registry,
          {
            kind: action === 'getComponentCapture' ? 'component' : 'element',
            id: payload.id as string,
          },
          { props: payload.props === true }
        )
      );

    case 'executeComponentAction': {
      // Two senders use this action name, each with its own payload:
      // - the relay (`relay-handlers.ts`) forwards `{ id, request }`, the whole
      //   `ComponentActionRequest`, and this arm hands it on whole (`actionId`
      //   is the IPC spelling of `action`);
      // - the runner's SDK route (`sdk_client.rs` `handle_component_action`)
      //   sends the wrapper vocabulary's `{ componentId, actionId, body }`,
      //   where `body` is the HTTP route's body. That body is read here with
      //   the route's own reader, exactly as the relay's
      //   `invokeComponentAction` reads it, so there is no second field list.
      const { id, wire } = componentActionPayloadParts(payload);
      const request = componentActionRequestFromWire(wire);
      return await runComponentActionCommand(registry, id, request, waitAfterDeadline);
    }

    /**
     * Phase 6 — the relay/IPC arm of the predict route.
     *
     * Deliberately reuses the SAME `ipcActionExecutor` the invocation case
     * above uses, so the twin answers from the registry, the signatures and
     * the DOM the handler would actually run against. A second, hand-rolled
     * resolution here would be a fourth inline copy of exactly the drift the
     * comment above warns about.
     *
     * Unlike its twin it does NOT pre-check the component / action: the
     * executor's own `'unresolved'` answer is richer (it lists the available
     * action ids) and it is the shape every other transport already returns,
     * so short-circuiting here would give the relay path a different payload
     * for the same condition.
     */
    case 'predictComponentAction': {
      const { id, actionId, request } = payload as {
        id: string;
        actionId: string;
        request?: { params?: P; requestId?: string };
      };
      const prediction = await ipcActionExecutor(registry).predictComponentAction(id, actionId, {
        params: request?.params as Record<string, unknown> | undefined,
        requestId: request?.requestId,
      });
      // Spread verbatim: every field of the prediction is part of the answer,
      // and a hand-written field list here is how `coverageCaveat` would go
      // missing on exactly the transport that most needs it.
      return { ...prediction };
    }

    // ======================================================================
    // Control — Workflows
    // ======================================================================

    case 'runWorkflow': {
      const { id, request } = payload as { id: string; request?: unknown };
      if (bridge.runWorkflow) {
        try {
          return workflowCommandAnswer(await bridge.runWorkflow(id, request));
        } catch (err) {
          return { success: false, error: (err as Error).message };
        }
      }
      return { success: false, error: 'Workflows not available' };
    }

    case 'getWorkflowStatus': {
      const statusRunId = payload.runId as string;
      if (bridge.getWorkflowStatus) {
        try {
          const status = await bridge.getWorkflowStatus(statusRunId);
          if (status) return workflowCommandAnswer(status);
          return { success: false, error: `Run not found: ${statusRunId}` };
        } catch (err) {
          return { success: false, error: (err as Error).message };
        }
      }
      return { success: false, error: 'Workflow status not available' };
    }

    // ======================================================================
    // Render Log
    // ======================================================================

    case 'captureSnapshot':
      if (!bridge.renderLog) return noRenderLog('no snapshot was captured');
      await bridge.renderLog.captureSnapshot();
      return { captured: true, timestamp: Date.now() };

    // ======================================================================
    // Specs
    // ======================================================================

    case 'getSpecs': {
      const g = getBridge();
      const store = g.specs?.getGlobalSpecStore?.();
      const result: Record<string, unknown> = {};
      if (store) {
        const all = store.getAll?.();
        if (all instanceof Map) {
          for (const [specId, config] of all) {
            result[specId] = config;
          }
        } else if (all && typeof all === 'object') {
          for (const [specId, config] of Object.entries(all)) {
            result[specId] = config;
          }
        }
      }
      return result;
    }

    // ======================================================================
    // Debug — Action History & Metrics
    // ======================================================================

    case 'getActionHistory':
      return answerActionHistory(bridge.getActionHistory?.(), payload.limit);

    case 'getMetrics':
      return answerMetrics(bridge.getMetrics?.());

    // ======================================================================
    // AI — Search, Execute, Assert
    // ======================================================================

    case 'aiSearch': {
      const { createSearchEngine } = await import('../ai');
      const engine = createSearchEngine({ includeHidden: true });
      engine.updateElements(elements);
      const criteria = payload as Parameters<typeof engine.search>[0] & { query?: string };
      // Map 'query' to 'text' for NL-style search requests
      if (criteria.query && !criteria.text) {
        criteria.text = criteria.query;
      }
      const resp = engine.search({
        fuzzy: true,
        ...criteria,
      });
      return {
        results: resp.results,
        total: resp.results.length,
        scannedCount: resp.scannedCount,
        timestamp: Date.now(),
      };
    }

    case 'aiFind': {
      // B0 — Delegate to the canonical `find()` pipeline so the relay path
      // (the runner's primary route) gets exactly the same matcher behavior
      // as the standalone server's `aiFind` handler. Prior to this, the
      // relay implementation here built a fresh SearchEngine and called
      // `engine.search({text, type, fuzzy})` directly, bypassing target
      // decomposition, soft-type fallback, B1 mirror lifting, and the B4
      // hard-pinned synonym fallback — so the two transports diverged
      // sharply on natural-language queries. Now both paths share the same
      // engine + the same `find()` orchestration, and the registry
      // source-of-truth is unambiguously `registry.getAllElements()` for
      // both.
      const { createSearchEngine, find } = await import('../ai');
      const engine = createSearchEngine({ includeHidden: true });
      engine.updateElements(elements);
      const payloadObj = (payload ?? {}) as {
        query?: string;
        type?: string;
        context?: import('../ai/find').FindContext;
        confidenceThreshold?: number;
        debug?: boolean;
        strict?: boolean;
      };
      const { query, type, context: ctx, confidenceThreshold, debug, strict } = payloadObj;
      // Some legacy callers still send `{query, type}` as a structured
      // shorthand. Promote that to a SearchCriteria so `find()` can dispatch
      // through its structured-query path; otherwise treat the input as a
      // free-text NL query so target decomposition runs.
      const findInput: string | import('../ai/types').SearchCriteria =
        typeof query === 'string' && query.length > 0
          ? type
            ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
              { text: query, type: type as any, fuzzy: true }
            : query
          : { fuzzy: true };
      const result = find(findInput, engine, {
        context: ctx,
        confidenceThreshold,
        pickFirst: true,
        debug: debug === true,
        strict: strict === true,
      });
      return result;
    }

    case 'aiExecute': {
      // `withDiff: true` — the shared tracker path, answering the same merged
      // shape as the direct transport's `aiExecute` (`success` IS the strict
      // `actionSuccess`, a failure always carries `error` for the relay lift).
      if ((payload as { withDiff?: unknown }).withDiff === true) {
        const { mergeNLActionWithDiff } = await import('../ai');
        const outcome = await relayExecuteWithDiffOrRefusal(payload, bridge);
        if ('refusal' in outcome) return outcome.refusal;
        return mergeNLActionWithDiff(outcome.result);
      }
      const t0 = performance.now();
      const {
        parseNLInstruction,
        createSearchEngine,
        isPageScroll,
        pageScrollDelta,
        timedWaitMs,
        placeholderElement,
        DEFAULT_EXECUTOR_CONFIG,
      } = await import('../ai');
      const {
        instruction,
        confidenceThreshold = 0.7,
        timeout,
      } = payload as {
        instruction: string;
        confidenceThreshold?: number;
        timeout?: number;
      };
      // `NLActionResponse` requires `confidence`, `elementUsed` and
      // `elementState` on every answer (the Python client validates them), so
      // one that reached no element says so with a stand-in, as
      // NLActionExecutor does.
      const standIn = (id: string, description: string, visible: boolean) => {
        const element = placeholderElement(id, description, visible);
        return { confidence: 0, elementUsed: element, elementState: element.state };
      };
      const unmatched = () => standIn('not-found', 'Element not found', false);
      const parsed = parseNLInstruction(instruction);
      if (!parsed)
        return {
          ...unmatched(),
          success: false,
          executedAction: instruction,
          error: `Could not parse: "${instruction}"`,
          errorCode: 'PARSE_ERROR',
          durationMs: performance.now() - t0,
          timestamp: Date.now(),
        };
      // "scroll down" names no element: scroll the page through the relay's
      // own `pageScroll`, rather than fuzzy-searching for an element called
      // "down" (which failed, or scrolled a "Download" button's container).
      if (isPageScroll(parsed)) {
        const actuation = ActuationRecorder.forElement(
          pageScrollContainer(),
          'scroll',
          undefined,
          false
        ).report();
        const scrolled = (await executeCommand(
          'pageScroll',
          pageScrollDelta(parsed.scrollDirection),
          bridge
        )) as { success?: boolean; error?: string };
        if (scrolled?.success !== true)
          return {
            ...standIn('page', 'The page (page scroll)', true),
            success: false,
            executedAction: instruction,
            error: `Action failed: ${scrolled?.error ?? 'unknown error'}`,
            errorCode: 'ACTION_REJECTED',
            durationMs: performance.now() - t0,
            timestamp: Date.now(),
          };
        return {
          ...standIn('page', 'The page (page scroll)', true),
          success: true,
          executedAction: `pageScroll ${parsed.scrollDirection}`,
          confidence: 1,
          actuation,
          durationMs: performance.now() - t0,
          timestamp: Date.now(),
        };
      }
      // A timed wait ("wait 2 seconds") names no element either: sit it out, as
      // NLActionExecutor does. A caller's `timeout` can only shorten the limit:
      // the relay gives up on a command after 8 s by default, so a longer wait
      // would be reported as a relay failure while the page was still waiting.
      const waitMs = timedWaitMs(parsed);
      if (waitMs !== undefined) {
        const { defaultTimeout } = DEFAULT_EXECUTOR_CONFIG;
        const limitMs = Math.min(
          Number.isFinite(timeout) ? (timeout as number) : defaultTimeout,
          defaultTimeout
        );
        if (waitMs > limitMs)
          return {
            ...unmatched(),
            success: false,
            executedAction: instruction,
            error: `A wait of ${waitMs}ms is longer than the ${limitMs}ms action timeout`,
            errorCode: 'UB-VALIDATION-ERROR',
            durationMs: performance.now() - t0,
            timestamp: Date.now(),
          };
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        return {
          ...standIn('page', 'The page (timed wait)', true),
          success: true,
          executedAction: instruction,
          confidence: 1,
          durationMs: performance.now() - t0,
          timestamp: Date.now(),
        };
      }
      const engine = createSearchEngine({ includeHidden: true });
      engine.updateElements(elements);
      const resp = engine.search({ text: parsed.targetDescription, fuzzy: true });
      if (!resp.results.length)
        return {
          ...unmatched(),
          success: false,
          executedAction: instruction,
          error: `No element matching: "${parsed.targetDescription}"`,
          errorCode: 'ELEMENT_NOT_FOUND',
          durationMs: performance.now() - t0,
          timestamp: Date.now(),
        };
      const best = resp.results[0];
      if (!best || best.confidence < confidenceThreshold)
        return {
          ...unmatched(),
          success: false,
          executedAction: instruction,
          error: 'Best match confidence too low',
          errorCode: 'LOW_CONFIDENCE',
          confidence: best?.confidence || 0,
          durationMs: performance.now() - t0,
          timestamp: Date.now(),
        };
      const bestEntry = getElement(best.element.id);
      // The element the search chose, with its state read when the answer is
      // built: after the action, for one that ran.
      const matched = () => ({
        elementUsed: best.element,
        elementState: bestEntry?.getState() ?? best.element.state,
        confidence: best.confidence,
      });
      // A geometry element takes no built-in verb: acting on its `element`
      // would act on the host canvas. Its custom actions go through
      // `executeElementAction`.
      if (isGeometryElement(bestEntry)) {
        return {
          ...matched(),
          success: false,
          executedAction: instruction,
          error: `${parsed.action} is not supported on geometry element ${bestEntry.id} (a 3D entity drawn in a canvas): it has no DOM node; invoke one of its custom actions instead`,
          errorCode: 'UNSUPPORTED_ACTION',
          durationMs: performance.now() - t0,
          timestamp: Date.now(),
        };
      }
      const dom = (bestEntry?.element ?? null) as HTMLElement | null;
      if (!dom)
        return {
          ...matched(),
          success: false,
          executedAction: instruction,
          error: `DOM not found for ${best.element.id}`,
          errorCode: 'ELEMENT_NOT_FOUND',
          durationMs: performance.now() - t0,
          timestamp: Date.now(),
        };
      try {
        // No `hoverClick` case here: this switch dispatches `parsed.action`
        // from `parseNLInstruction`, whose `ParsedAction['action']` union
        // (ai/types.ts) does not include `hoverClick`, so it is unreachable on
        // this NL-instruction path. `hoverClick` is an explicit element-action
        // verb handled in the `executeElementAction` switch above.
        switch (parsed.action) {
          case 'wait':
          case 'assert':
            // No element-action verb exists for these, and this arm (which
            // `withDiff: true` runs through too) implements only the timed wait
            // above. Refuse rather than report a success for an action that
            // never ran.
            return {
              ...matched(),
              success: false,
              executedAction: instruction,
              error: `"${parsed.action}" is not executable through the relay`,
              errorCode: 'ACTION_REJECTED',
              durationMs: performance.now() - t0,
              timestamp: Date.now(),
            };
          default: {
            // Every other parsed verb (`click`, `type`, `hover`, `focus`,
            // `check`, `clear`, ...) IS an element action, so it meets the
            // element action's gates (a covered or disabled target is refused): run it through the relay's own
            // `executeElementAction`, so `hover` forces the real CSS `:hover`
            // and `unhover` releases it, exactly as the direct verb does. A
            // fall-through `break` here used to answer `success: true` for a
            // verb that was never dispatched. `select` runs the element
            // action's `select` arm with the parsed value, so a native or a
            // custom select is set, and anything else is refused, as
            // NLActionExecutor's select is: this path used to set a native
            // `<select>` alone and answer success, having written nothing, on
            // any other element.
            // "scroll to X" (no direction) brings X into view, as
            // NLActionExecutor.performAction does.
            const elementAction =
              parsed.action === 'scroll' && !parsed.scrollDirection
                ? 'scrollIntoView'
                : parsed.action;
            const delegated = (await executeCommand(
              'executeElementAction',
              {
                id: best.element.id,
                request: {
                  action: elementAction,
                  ...(parsed.value !== undefined ? { value: parsed.value } : {}),
                  // `scroll` reads its direction from `params` only; without
                  // this, "scroll up X" scrolled the handler's default (down).
                  // Mirrors NLActionExecutor.performAction's scroll params.
                  ...(parsed.action === 'scroll' && parsed.scrollDirection
                    ? { params: { direction: parsed.scrollDirection } }
                    : {}),
                  // An instruction to type replaces what the field holds.
                  ...(parsed.action === 'type'
                    ? { params: { text: parsed.value ?? '', clear: true } }
                    : {}),
                },
              },
              bridge
            )) as {
              success?: boolean;
              error?: string;
              forcedHover?: unknown;
              failureDetails?: unknown;
              actuation?: ActionActuation;
            };
            if (delegated?.success !== true) {
              return {
                ...matched(),
                success: false,
                executedAction: instruction,
                error: `Action failed: ${delegated?.error ?? 'unknown error'}`,
                errorCode: 'ACTION_REJECTED',
                ...(delegated?.failureDetails ? { failureDetails: delegated.failureDetails } : {}),
                ...(delegated?.actuation ? { actuation: delegated.actuation } : {}),
                durationMs: performance.now() - t0,
                timestamp: Date.now(),
              };
            }
            return {
              ...matched(),
              success: true,
              executedAction: `${elementAction} on ${best.element.id}`,
              ...(delegated.forcedHover ? { forcedHover: delegated.forcedHover } : {}),
              ...(delegated.actuation ? { actuation: delegated.actuation } : {}),
              durationMs: performance.now() - t0,
              timestamp: Date.now(),
            };
          }
        }
      } catch (err) {
        return {
          ...matched(),
          success: false,
          executedAction: instruction,
          error: `Action failed: ${(err as Error).message}`,
          errorCode: 'ACTION_REJECTED',
          durationMs: performance.now() - t0,
          timestamp: Date.now(),
        };
      }
    }

    case 'aiAssert': {
      // Support NL assertions: {assertion: "a button exists"} → {target, type}.
      // The parsed request is passed WHOLE: `attributeName`, `propertyName`,
      // `allowedValues`, `range`, `tokenPath`, `relatedTarget`, `minGap`, … are
      // what the attribute, style and spatial checks read, and the in-process
      // handlers have always forwarded them. A request that names nothing to
      // check is refused, typed — the relay refuses it before it is queued, so
      // this answer is for a caller that reaches the dispatcher directly.
      let parsed: import('../ai').AssertionRequest;
      try {
        parsed = normalizeAssertion(payload);
      } catch (err) {
        if (!isAssertionRequestError(err)) throw err;
        return { success: false, error: err.message, code: err.code };
      }
      const { createAssertionExecutor } = await import('../ai');
      const exec = createAssertionExecutor({});
      exec.updateElements(elements as unknown as Parameters<typeof exec.updateElements>[0]);
      return exec.assert(parsed);
    }

    case 'aiAssertBatch': {
      // The batch normalisation the in-process handlers use, so a batch means
      // the same thing on both transports: bare strings are NL assertions,
      // every entry passes through whole, `stopOnFailure` is honoured, and a
      // malformed batch is refused, typed (see `aiAssert`).
      let batch: import('../ai').BatchAssertionRequest;
      try {
        batch = normalizeAssertionBatch(payload as Parameters<typeof normalizeAssertionBatch>[0]);
      } catch (err) {
        if (!isAssertionRequestError(err)) throw err;
        return { success: false, error: err.message, code: err.code };
      }
      const { createAssertionExecutor } = await import('../ai');
      const exec = createAssertionExecutor({});
      exec.updateElements(elements as unknown as Parameters<typeof exec.updateElements>[0]);
      return exec.assertBatch(batch);
    }

    case 'getSemanticSnapshot': {
      // The door is taken first, so no await sits between taking the control
      // snapshot and recording it: a command the relay client starts meanwhile
      // cannot record a newer snapshot in between
      // (`relay-semantic-snapshot.record-order.test.ts`).
      const door = await getRelayDiffDoor();
      // The registry's own snapshot, as the door and the in-process route take it.
      const control = getGlobalRegistry().createSnapshot();
      // The relay's `/ai/diff` door records it once, uncapped (each element
      // converted and each contributor read once), and answers a copy capped
      // at this request's token budget under the record's id and timestamp.
      return door.snapshotForAnswer(control, {
        maxTokens: typeof payload.maxTokens === 'number' ? payload.maxTokens : 0,
      });
    }

    case 'getSemanticDiff':
      // A `SemanticDiff`, or `null` while the door holds no snapshot. A `since`
      // it holds none for THROWS `SEMANTIC_DIFF_BASELINE_UNAVAILABLE`, which
      // the relay client's thrown-error arm answers as `UB-VALIDATION-ERROR`.
      return (await getRelayDiffDoor()).diff(payload.since);

    case 'getPageSummary': {
      const { generatePageSummary } = await import('../ai');
      const aiEls = elements.map((e) => {
        // §4.6: `e.label` is DOM-scraped on auto-registered elements, and
        // `description` falls back to it — CONTENT-scrub both against the live
        // node (redacted inside a boundary, passthrough out). `e.aliases` is
        // developer-SET on the registration (never scraped), the documented
        // boundary exemption, so it stays branded via `trustDeveloperContent`.
        const verdict = verdictOf(e.element);
        return {
          id: e.id,
          type: e.type,
          label: scrubContent(e.label, e.element),
          tagName: isGeometryElement(e) ? GEOMETRY_TAG_NAME : e.element.tagName.toLowerCase(),
          actions: e.actions as string[],
          state: e.getState(),
          registered: true,
          description: scrubContentRequired(e.description || e.label || e.id, verdict),
          aliases: (e.aliases || []).map((a: string) => trustDeveloperContent(a)),
          suggestedActions: [],
        };
      });
      return generatePageSummary(aiEls as Parameters<typeof generatePageSummary>[0]);
    }

    case 'getScreenAnalysis': {
      // The SAME producer the direct transport runs, over the registry's own
      // snapshot (which refreshes scraped labels itself).
      const { buildScreenAnalysis } = await import('../ai');
      return buildScreenAnalysis(getGlobalRegistry().createSnapshot(), {
        // A tracker already running only: a read installs none.
        inFlightRequests: (getBridge().networkTracker ?? relayNetworkTracker)
          ?.getInFlight?.()
          .filter((e) => !isRelayOwnTraffic(e.request.url)).length,
      });
    }

    case 'aiSemanticSearch':
      // The SAME producer the direct transport runs — see `runSemanticSearch`.
      // It answers `SemanticSearchResponse` and honours `query`; this case once
      // ran `SearchEngine.search`, which has no `query` and answered
      // `{ results, total, timestamp }`. A request with no string `query` is
      // refused, typed — the relay refuses it before it is queued, so this
      // answer is for a caller that reaches the dispatcher directly.
      try {
        return runSemanticSearch(registry, payload as unknown as SemanticSearchCriteria);
      } catch (err) {
        if (!isSemanticSearchRequestError(err)) throw err;
        return { success: false, error: err.message, code: err.code };
      }

    // ======================================================================
    // Change Tracking & Buffer
    // ======================================================================

    case 'executeWithDiff': {
      // The SAME producer the direct transport runs — see `relayExecuteWithDiff`.
      const outcome = await relayExecuteWithDiffOrRefusal(payload, bridge);
      if ('refusal' in outcome) return outcome.refusal;
      const { result } = outcome;
      // The action's verdict is the tracker's own, strict reading: only a
      // literal `success: true` succeeded.
      const { actionResult } = result;
      if (result.actionSuccess) return result;
      const inner =
        actionResult !== null && typeof actionResult === 'object' && !Array.isArray(actionResult)
          ? (actionResult as Record<string, unknown>)
          : undefined;
      // A failed action is a failed command. This payload used to carry no
      // verdict at all, so `relayCommand`'s inner-failure lift
      // (`readRelayInnerFailure`, keyed on a literal `success: false`) never
      // fired and the caller got an outer success. Report it the way every
      // other relay command does — `success: false` plus the inner action's
      // `error` and code carriers, hoisted so the lift can read them — while
      // keeping the whole diff result (diff, timeline), which is diagnostic.
      const hoist = (key: 'code' | 'errorCode'): Record<string, string> =>
        typeof inner?.[key] === 'string' && (inner[key] as string).length > 0
          ? { [key]: inner[key] as string }
          : {};
      const nestedErrorCode = [inner?.failureDetails, inner?.failureInfo]
        .map((h) => (h as { errorCode?: unknown } | undefined)?.errorCode)
        .find((c): c is string => typeof c === 'string' && c.length > 0);
      return {
        success: false,
        error:
          typeof inner?.error === 'string' && inner.error.length > 0
            ? inner.error
            : 'The action did not report success and supplied no error message.',
        ...hoist('code'),
        ...(nestedErrorCode ? { errorCode: nestedErrorCode } : {}),
        ...hoist('errorCode'),
        ...result,
      };
    }

    case 'waitForChange': {
      const opts = payload as {
        predicate?: unknown;
        options?: { timeout?: number };
        timeout?: number;
      };
      const timeout = opts.timeout ?? opts.options?.timeout ?? 5000;
      return new Promise((resolve) => {
        const observer = new MutationObserver((records) => {
          // The debug inspector panel's own DOM is not a change.
          if (withoutInspectorPanelRecords(records).length === 0) return;
          observer.disconnect();
          resolve({ changed: true, timestamp: Date.now() });
        });
        observer.observe(document.body, { childList: true, subtree: true, attributes: true });
        setTimeout(() => {
          observer.disconnect();
          resolve({ changed: false, timedOut: true, timestamp: Date.now() });
        }, timeout as number);
      });
    }

    // ======================================================================
    // Wait-for-element / wait-for-route — relay path.
    //
    // The server-side handlers in `src/server/handlers.ts` own the canonical
    // implementations for in-process consumers (the runner). When the bridge
    // is paired to a real browser the server-side relay-handlers
    // (`src/server/relay-handlers.ts:1832-1842`) forward each request through
    // `relayCommand(...)` to this dispatcher.
    //
    // The browser context owns the DOM + the SDK registry, so we re-implement
    // a DOM-driven version here that matches the server-side shape (success
    // payload vs `{reason: 'timeout', ...}` timeout payload). This was an
    // outstanding gap that shipped 2026-04-24 in `0b5b438` — the relay routed
    // the command to the browser but the browser dispatcher threw
    // `Unknown command action: …`, so every web-frontend wait-for-element /
    // wait-for-route call was failing.
    //
    // Wrapping shape: the relay-handlers thread the success envelope around
    // the browser response inside the runner (relayCommand returns
    // `APIResponse<T>` after wrapping a successful dispatch result via
    // `success(...)`), so we return the inner payload here only.
    // ======================================================================

    case 'waitForElementRegistered': {
      const req = (payload ?? {}) as {
        predicate?: {
          id?: string;
          label?: string;
          testId?: string;
          selector?: string;
        };
        requirement?: 'registered' | 'visible' | 'has-layout';
        pollMs?: number;
        timeoutMs?: number;
      };
      const predicate = req.predicate ?? {};
      if (!predicateNamesAField(predicate)) {
        // An EMPTY predicate constrains nothing, so every registered element
        // would match and the wait would return the FIRST one immediately —
        // the same false success a selector-only predicate produced before
        // its arm existed. Refuse it rather than answer with an arbitrary
        // element.
        throw new CommandDispatchError(EMPTY_WAIT_PREDICATE_MESSAGE, 'VALIDATION_ERROR');
      }
      const requirement = req.requirement ?? 'registered';
      const pollMs = Math.min(
        Math.max(typeof req.pollMs === 'number' ? req.pollMs : 100, 50),
        1000
      );
      const timeoutMs = Math.min(
        Math.max(typeof req.timeoutMs === 'number' ? req.timeoutMs : 5000, 100),
        60_000
      );

      const labelNeedle =
        typeof predicate.label === 'string' && predicate.label.length > 0
          ? predicate.label.toLowerCase()
          : null;

      const predicateMatches = (
        el: RegisteredElement,
        domEl: HTMLElement | SVGElement | null
      ): boolean => {
        if (typeof predicate.id === 'string' && predicate.id.length > 0) {
          if (el.id !== predicate.id) return false;
        }
        if (labelNeedle) {
          const label = typeof el.label === 'string' ? el.label.toLowerCase() : '';
          const ariaLabel = (domEl ? readAriaLabelAttr(domEl) : null)?.toLowerCase() ?? '';
          if (!label.includes(labelNeedle) && !ariaLabel.includes(labelNeedle)) {
            return false;
          }
        }
        if (typeof predicate.testId === 'string' && predicate.testId.length > 0) {
          const testId = domEl?.getAttribute?.('data-testid');
          if (testId !== predicate.testId) return false;
        }
        if (
          typeof predicate.selector === 'string' &&
          predicate.selector.length > 0 &&
          !(typeof predicate.id === 'string' && predicate.id.length > 0) &&
          !labelNeedle &&
          !(typeof predicate.testId === 'string' && predicate.testId.length > 0)
        ) {
          // A SELECTOR-ONLY predicate must not match an arbitrary registered
          // element: without this arm nothing constrained the registry match,
          // so the wait returned the FIRST registered element immediately. A
          // registered element now matches only when its own node matches the
          // selector. When id / label / testId is also given, those identify
          // the element and `selector` stays the fallback lookup it is
          // documented as, so a selector aimed at a descendant still resolves
          // the registered element. An invalid selector matches nothing here,
          // and the DOM fallback below treats it as no match too, so the wait
          // times out.
          let selectorMatches: boolean;
          try {
            selectorMatches = domEl?.matches?.(predicate.selector) === true;
          } catch {
            selectorMatches = false;
          }
          if (!selectorMatches) return false;
        }
        return true;
      };

      const requirementMet = (
        el: RegisteredElement,
        domEl: HTMLElement | SVGElement | null
      ): boolean => {
        if (requirement === 'registered') return true;

        if (requirement === 'visible') {
          // The canonical verdict on the live node (`core/element-state`)
          // whenever there is one; the registry's tracked `visible` (a
          // bounding-box hint) only without a node. A geometry element's
          // verdict is its reading's, never its host canvas's.
          if (isGeometryElement(el)) return el.getState().visible;
          if (domEl) return readElementVisibility(domEl).visible;
          return el.visible === true;
        }

        if (requirement === 'has-layout') {
          // A geometry element is laid out when its reading has a rect.
          if (isGeometryElement(el)) {
            const { width, height } = el.getState().rect;
            return width > 0 && height > 0;
          }
          const w = el.bbox?.width ?? 0;
          const h = el.bbox?.height ?? 0;
          if (w > 0 && h > 0) return true;
          if (domEl) {
            const rect = domEl.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          }
          return false;
        }

        return true;
      };

      const started = Date.now();

      type Match = { element: Record<string, unknown>; domEl: HTMLElement | SVGElement | null };

      const attempt = (): Match | null => {
        try {
          // Re-read the registry each tick — the outer `elements` snapshot
          // was captured before the poll started, so elements registered
          // mid-wait would otherwise be invisible. Matches the runner-side
          // handler's behaviour of calling `registry.getAllElements()` on
          // every poll pass.
          const live = registry.getAllElements();
          for (const el of live) {
            const domEl = ownNodeOf(el);
            if (!predicateMatches(el, domEl)) continue;
            if (!requirementMet(el, domEl)) continue;
            return { element: serializeRegisteredElement(el), domEl };
          }
        } catch {
          // Registry serialization errors are non-fatal; keep polling.
        }

        // DOM-selector fallback — only kicks in when caller supplied one and
        // the registry didn't satisfy the predicate. Matches the
        // server-side handler's behaviour for un-instrumented widgets.
        if (
          typeof predicate.selector === 'string' &&
          predicate.selector.length > 0 &&
          typeof document !== 'undefined'
        ) {
          try {
            const domEl = document.querySelector(predicate.selector) as HTMLElement | null;
            if (domEl) {
              // A minimal RegisteredElement-shaped object purely for
              // requirementMet's interface: visibility/layout checks fall
              // through to the live DOM since `visible`/`bbox` are absent.
              const reqMet = requirementMet(
                { visible: undefined, bbox: undefined } as unknown as RegisteredElement,
                domEl
              );
              if (!reqMet) return null;
              // The row this wait REPORTS: built by the canonical materializer
              // (the engine's server path builds the same row), so it carries
              // `role` and the §4.6 scrub like every other row.
              return { element: materializeSelectorMatch(domEl, predicate.selector), domEl };
            }
          } catch {
            // Invalid selector — treat as no match.
          }
        }

        return null;
      };

      // Fast path — check before scheduling any timers.
      const first = attempt();
      if (first) {
        return {
          element: first.element,
          elapsedMs: Date.now() - started,
        };
      }

      return new Promise((resolve) => {
        let done = false;
        let lastPartial: Record<string, unknown> | undefined;

        const poll = () => {
          if (done) return;
          const elapsed = Date.now() - started;

          const match = attempt();
          if (match) {
            done = true;
            resolve({
              element: match.element,
              elapsedMs: Date.now() - started,
            });
            return;
          }

          // Track "closest match" — predicate-matched but requirement-failed
          // element, so timeouts surface why they failed. Re-read the live
          // registry for the same reason as `attempt()`.
          const matches: ReturnType<typeof serializeRegisteredElement>[] = [];
          if (requirement !== 'registered') {
            try {
              withSiblingIndexPass(() => {
                for (const el of registry.getAllElements()) {
                  const domEl = ownNodeOf(el);
                  if (predicateMatches(el, domEl)) matches.push(serializeRegisteredElement(el));
                }
              });
            } catch {
              /* ignore */
            }
          }
          lastPartial = matches[0] ?? lastPartial;

          if (elapsed >= timeoutMs) {
            done = true;
            resolve({
              ...visibleWaitTimeoutReason(requirement, matches),
              elapsedMs: elapsed,
              closestMatch: lastPartial,
            });
            return;
          }

          setTimeout(poll, pollMs);
        };

        setTimeout(poll, pollMs);
      });
    }

    case 'waitForElementByCondition': {
      const req = (payload ?? {}) as {
        selector?: {
          id?: string;
          title?: string;
          aria_label?: string;
          text?: string;
          type?: string;
        };
        timeout_ms?: number;
        condition?: 'present' | 'visible' | 'clickable' | 'text-matches';
        text_match?: string;
      };
      if (!predicateNamesAField(req.selector, WAIT_SELECTOR_FIELDS)) {
        return sharedRouteFailure(EMPTY_WAIT_SELECTOR_MESSAGE, 'VALIDATION_ERROR');
      }
      const selector = req.selector ?? {};
      const condition = req.condition ?? 'present';
      const text_match = req.text_match;

      const timeoutMs = Math.min(
        Math.max(typeof req.timeout_ms === 'number' ? req.timeout_ms : 5000, 100),
        60_000
      );

      const started = Date.now();
      const POLL_MS = 100;

      const matchesSelector = (el: RegisteredElement): boolean => {
        const domEl = ownNodeOf(el);
        const elType = typeof el.type === 'string' ? el.type.toLowerCase() : '';
        // A geometry element's tag is `geometry`, as its serialized row says
        // (the HTTP door matches the materialized row's `tagName`).
        const elTag = isGeometryElement(el)
          ? GEOMETRY_TAG_NAME
          : (domEl?.tagName ?? '').toLowerCase();
        if (selector.type && !selectorTypeMatches(selector.type, elType, elTag)) return false;
        if (selector.id && el.id !== selector.id) return false;

        const ariaLabel = (domEl ? readAriaLabelAttr(domEl) : null) ?? undefined;
        const title = (domEl ? readTitleAttr(domEl) : null) ?? undefined;

        if (selector.title) {
          const needle = selector.title.toLowerCase();
          const t = (title ?? '').toLowerCase();
          const a = (ariaLabel ?? '').toLowerCase();
          const l = (el.label ?? '').toLowerCase();
          if (!t.includes(needle) && !a.includes(needle) && !l.includes(needle)) {
            return false;
          }
        }
        if (selector.aria_label) {
          const needle = selector.aria_label.toLowerCase();
          const a = (ariaLabel ?? '').toLowerCase();
          const l = (el.label ?? '').toLowerCase();
          if (!a.includes(needle) && !l.includes(needle)) return false;
        }
        if (selector.text) {
          const needle = selector.text.toLowerCase();
          const l = (el.label ?? '').toLowerCase();
          const i = el.id.toLowerCase();
          if (!l.includes(needle) && !i.includes(needle)) return false;
        }
        return true;
      };

      // Whether any row the current poll judged for `visible` reads
      // unmeasured: a timeout then answers UNKNOWN, not "never visible".
      let visibleReadUnmeasured = false;

      const checkCondition = (
        el: RegisteredElement,
        domEl: HTMLElement | SVGElement | null
      ): boolean => {
        switch (condition) {
          case 'present':
            return true;
          case 'visible': {
            // The canonical verdict (`core/element-state`): laid out, not
            // hidden, in the viewport and not fully occluded or clipped. A
            // geometry element's verdict is its reading's.
            const read = isGeometryElement(el)
              ? el.getState()
              : domEl
                ? readElementVisibility(domEl)
                : undefined;
            visibleReadUnmeasured ||= isVisibilityUnmeasured(read);
            return read?.visible === true;
          }
          case 'clickable': {
            // "The next click would not be refused" by THIS arm's click path,
            // the relay `executeElementAction`: its dispatch gate's render
            // check (`isRenderedForAction`), NOT the visibility verdict (a
            // below-the-fold or opacity:0 control is clicked), plus the
            // interaction blockers. A geometry element is clicked through its
            // own `click` custom action or its pointer reader
            // (`geometryElementArm`, the dispatch this arm runs for it):
            // clickable exactly when that arm would dispatch. The arm's
            // `beforeDispatch` is not called, so a poll marks nothing.
            if (isGeometryElement(el)) return geometryElementArm(el, 'click').ok;
            if (!domEl) return false;
            if (!isRenderedForAction(domEl)) return false;
            // Same predicate as `ElementState.enabled` and the click-path
            // pre-check, so "clickable" means the next click is not refused.
            return !isInteractionBlocked(readInteractionBlockers(domEl));
          }
          case 'text-matches': {
            if (!text_match) return true;
            const needle = text_match.toLowerCase();
            const label = typeof el.label === 'string' ? el.label.toLowerCase() : '';
            const ariaLabel = ((domEl ? readAriaLabelAttr(domEl) : null) ?? '').toLowerCase();
            const title = ((domEl ? readTitleAttr(domEl) : null) ?? '').toLowerCase();
            const textContent =
              (domEl ? computeVisibleText(domEl) : undefined)?.toLowerCase() ?? '';
            return (
              label.includes(needle) ||
              ariaLabel.includes(needle) ||
              title.includes(needle) ||
              textContent.includes(needle)
            );
          }
          default:
            return true;
        }
      };

      return new Promise((resolve) => {
        let done = false;

        const poll = () => {
          if (done) return;
          const waited_ms = Date.now() - started;
          visibleReadUnmeasured = false;

          try {
            // Re-read the live registry each tick so elements registered
            // mid-wait are visible (the outer `elements` snapshot was
            // captured before the poll started).
            for (const el of registry.getAllElements()) {
              if (!matchesSelector(el)) continue;
              const domEl = ownNodeOf(el);
              if (checkCondition(el, domEl)) {
                done = true;
                resolve({
                  matched: true,
                  element: serializeRegisteredElement(el),
                  waited_ms,
                });
                return;
              }
            }
          } catch {
            // Registry errors are non-fatal; keep polling.
          }

          if (waited_ms >= timeoutMs) {
            done = true;
            resolve({
              matched: false,
              waited_ms,
              ...(visibleReadUnmeasured ? VISIBILITY_UNMEASURED_TIMEOUT : {}),
            });
            return;
          }

          setTimeout(poll, POLL_MS);
        };

        poll();
      });
    }

    case 'waitForRouteChange': {
      const req = (payload ?? {}) as {
        fromRoute?: string;
        toRoute?: string;
        matchMode?: 'exact' | 'prefix' | 'regex';
        timeoutMs?: number;
      };
      const matchMode = req.matchMode ?? 'exact';
      const badMatchMode = unknownMatchModeMessage(matchMode);
      if (badMatchMode) return sharedRouteFailure(badMatchMode, 'VALIDATION_ERROR');
      const timeoutMs = Math.min(
        Math.max(typeof req.timeoutMs === 'number' ? req.timeoutMs : 5000, 100),
        60_000
      );

      // Validate `toRoute` matcher up front so invalid regex surfaces as a
      // synchronous validation error — matches the server-side handler shape.
      let toMatcher: ((candidate: string) => boolean) | null = null;
      if (typeof req.toRoute === 'string' && req.toRoute.length > 0) {
        const needle = req.toRoute;
        if (matchMode === 'exact') {
          toMatcher = (c) => c === needle;
        } else if (matchMode === 'prefix') {
          toMatcher = (c) => c.startsWith(needle);
        } else if (matchMode === 'regex') {
          let re: RegExp;
          try {
            re = new RegExp(needle);
          } catch (err) {
            return sharedRouteFailure(
              `Invalid regex toRoute: ${(err as Error).message}`,
              'VALIDATION_ERROR'
            );
          }
          toMatcher = (c) => re.test(c);
        }
      }

      const fromMatcher =
        typeof req.fromRoute === 'string' && req.fromRoute.length > 0
          ? (candidate: string) => candidate === req.fromRoute
          : null;

      const started = Date.now();
      const initialRoute = typeof window !== 'undefined' ? window.location.pathname : '';

      return new Promise((resolve) => {
        let settled = false;
        let lastFrom = initialRoute;
        let lastTo: string | undefined;
        const cleanups: Array<() => void> = [];

        const done = (value: unknown) => {
          if (settled) return;
          settled = true;
          for (const c of cleanups) {
            try {
              c();
            } catch {
              /* ignore */
            }
          }
          resolve(value);
        };

        const checkAndFire = (from: string, to: string) => {
          lastTo = to;
          if (from === to) return; // Not a transition.
          if (fromMatcher && !fromMatcher(from)) return;
          if (toMatcher && !toMatcher(to)) return;
          done({ from, to, elapsedMs: Date.now() - started });
        };

        // This sees pushState, replaceState and popstate: back and forward, and
        // the events that a page dispatches itself. A page that moves with the
        // Navigation API is not seen.
        if (typeof window !== 'undefined' && window.history) {
          cleanups.push(
            watchHistory(() => {
              const from = lastFrom;
              lastFrom = window.location.pathname;
              checkAndFire(from, lastFrom);
            })
          );
        }

        // Timeout. Mirror the server-side shape: `{reason: 'timeout',
        // lastKnownRoute, elapsedMs}`.
        const timer = setTimeout(() => {
          done({
            reason: 'timeout',
            lastKnownRoute: lastTo ?? lastFrom,
            elapsedMs: Date.now() - started,
          });
        }, timeoutMs);
        cleanups.push(() => clearTimeout(timer));
      });
    }

    // The four diff reads beside `/ai/diff`: the SAME module the in-process
    // `createHandlers` answers them through (`../ai/diff-reads.ts`), over this
    // page's `/ai/diff` door and relay ChangeTracker.
    case 'categorizeLastDiff': {
      const { categorizeLastDiffRead } = await import('../ai');
      return relayDiffReadAnswer(categorizeLastDiffRead(await relayDiffReads()));
    }

    case 'getScopedDiff': {
      const { scopedDiffRead } = await import('../ai');
      return relayDiffReadAnswer(
        await scopedDiffRead(await relayDiffReads(), {
          scope: payload.scope as string,
          fromBookmark: payload.fromBookmark as string | undefined,
        })
      );
    }

    case 'summarizeDiff': {
      const { summarizeDiffRead } = await import('../ai');
      return relayDiffReadAnswer(
        await summarizeDiffRead(await relayDiffReads(), {
          budget: payload.budget as number,
          includeIds: payload.includeIds as boolean | undefined,
          includeCategory: payload.includeCategory as boolean | undefined,
          fromBookmark: payload.fromBookmark as string | undefined,
        })
      );
    }

    case 'analyzeStructuredChanges': {
      const { structuredChangesRead } = await import('../ai');
      const deps = await relayDiffReads();
      return relayDiffReadAnswer(
        await structuredChangesRead(
          deps,
          payload as Parameters<typeof structuredChangesRead>[1],
          // A bookmark's "after" is taken the way the tracker took the bookmark.
          relayTrackerSnapshotNow
        )
      );
    }

    case 'enableChangeBuffer': {
      changeBufferEnabled = true;
      enableChangeTracking();
      // The relay ChangeTracker buffers what each action changed, which
      // `getChangesSince` answers.
      const tracker = await getRelayChangeTracker(resolveRelayNetworkTracker());
      // A disable may have come while the tracker was built.
      if (changeBufferEnabled) await tracker.enableBuffer();
      return { enabled: changeBufferEnabled, timestamp: Date.now() };
    }

    case 'disableChangeBuffer':
      changeBufferEnabled = false;
      relayTracker?.disableBuffer();
      return { enabled: false, timestamp: Date.now() };

    case 'drainChangeBuffer': {
      const drained = [...changeBuffer];
      changeBuffer.length = 0;
      return { changes: drained, count: drained.length, timestamp: Date.now() };
    }

    case 'getChangesSince': {
      const typed = typedQuery(payload, EVENT_WINDOW_QUERY_TYPES);
      if (!typed.ok) return queryValueFailure(typed);
      const { changesSinceRead } = await import('../ai');
      return changesSinceRead(relayTracker, typed.query as { since?: number; limit?: number });
    }

    case 'getChangeBufferSize':
      return { size: changeBuffer.length, enabled: changeBufferEnabled, timestamp: Date.now() };

    // ======================================================================
    // Snapshot Bookmarks
    // ======================================================================

    case 'saveBookmark': {
      const { name } = payload as { name: string };
      // A real `SemanticSnapshot`, saved by the relay ChangeTracker exactly as
      // the in-process route saves one, so the scoped, summary and structured
      // diffs `fromBookmark` read it as they read an in-process bookmark
      // (`../ai/diff-reads.ts`).
      const tracker = await getRelayChangeTracker(resolveRelayNetworkTracker());
      const { savedAt } = tracker.saveBookmark(name);
      return { success: true, name, timestamp: savedAt, savedAt };
    }

    case 'getBookmark': {
      const bm = getGlobalBookmarkStore().get(payload.name as string);
      if (!bm) return { success: false, error: `Bookmark '${payload.name}' not found` };
      // Preserve the legacy `timestamp` alias for callers that haven't
      // migrated to `savedAt` yet.
      return { name: bm.name, snapshot: bm.snapshot, savedAt: bm.savedAt, timestamp: bm.savedAt };
    }

    case 'deleteBookmark': {
      const deleted = getGlobalBookmarkStore().delete(payload.name as string);
      return { success: deleted, name: payload.name, timestamp: Date.now() };
    }

    case 'listBookmarks':
      return {
        bookmarks: getGlobalBookmarkStore()
          .list()
          .map((b) => ({ name: b.name, savedAt: b.savedAt, timestamp: b.savedAt })),
        timestamp: Date.now(),
      };

    case 'diffFromBookmark': {
      const bm = getGlobalBookmarkStore().get(payload.name as string);
      if (!bm) return { success: false, error: `Bookmark '${payload.name}' not found` };
      // Both counts from the relay tracker's snapshots: `saveBookmark` stores
      // one, so the page now is counted the same way.
      await getRelayChangeTracker(resolveRelayNetworkTracker());
      const current = relayTrackerSnapshotNow();
      return {
        bookmarkTimestamp: bm.savedAt,
        currentTimestamp: Date.now(),
        beforeCount: bm.snapshot.elements?.length ?? 0,
        afterCount: current.elements.length,
      };
    }

    // ======================================================================
    // State Management (via registry)
    // ======================================================================

    case 'getStates':
      return bridge.registry?.getAllStates?.() ?? [];

    case 'getState':
      return bridge.registry?.getState?.(payload.id as string) ?? null;

    case 'getActiveStates':
      return bridge.registry?.getActiveStates?.() ?? [];

    case 'activateState': {
      if (!bridge.registry?.activateState)
        return { success: false, error: 'State management not available' };
      try {
        bridge.registry.activateState(payload.id as string);
        return { success: true, id: payload.id, timestamp: Date.now() };
      } catch (err) {
        return { success: false, error: (err as Error).message, timestamp: Date.now() };
      }
    }

    case 'deactivateState': {
      if (!bridge.registry?.deactivateState)
        return { success: false, error: 'State management not available' };
      try {
        bridge.registry.deactivateState(payload.id as string);
        return { success: true, id: payload.id, timestamp: Date.now() };
      } catch (err) {
        return { success: false, error: (err as Error).message, timestamp: Date.now() };
      }
    }

    case 'getStateGroups':
      return bridge.registry?.getAllStateGroups?.() ?? [];

    case 'activateStateGroup': {
      if (!bridge.registry?.activateStateGroup)
        return { success: false, error: 'State groups not available' };
      try {
        bridge.registry.activateStateGroup(payload.id as string);
        return { success: true, id: payload.id, timestamp: Date.now() };
      } catch (err) {
        return { success: false, error: (err as Error).message, timestamp: Date.now() };
      }
    }

    case 'deactivateStateGroup': {
      if (!bridge.registry?.deactivateStateGroup)
        return { success: false, error: 'State groups not available' };
      try {
        bridge.registry.deactivateStateGroup(payload.id as string);
        return { success: true, id: payload.id, timestamp: Date.now() };
      } catch (err) {
        return { success: false, error: (err as Error).message, timestamp: Date.now() };
      }
    }

    case 'getTransitions':
      return bridge.registry?.getAllTransitions?.() ?? [];

    case 'canExecuteTransition': {
      if (!bridge.registry?.canExecuteTransition)
        return { success: false, canExecute: false, error: 'Transitions not available' };
      try {
        const canExec = bridge.registry.canExecuteTransition(payload.id as string);
        return {
          success: true,
          canExecute: canExec,
          transitionId: payload.id,
          timestamp: Date.now(),
        };
      } catch (err) {
        return {
          success: false,
          canExecute: false,
          error: (err as Error).message,
          timestamp: Date.now(),
        };
      }
    }
    case 'executeTransition': {
      if (!bridge.registry?.executeTransition)
        return { success: false, error: 'Transitions not available', timestamp: Date.now() };
      try {
        const result = await bridge.registry.executeTransition(payload.id as string);
        return { success: true, result, timestamp: Date.now() };
      } catch (err) {
        return { success: false, error: (err as Error).message, timestamp: Date.now() };
      }
    }

    case 'findPath': {
      // A lookup that did not run is a failure (`success: false`); a lookup
      // that ran and found no route is a success carrying `found: false`.
      if (!bridge.registry?.findPath)
        return {
          success: false,
          found: false,
          transitions: [],
          error: 'Pathfinding not available',
          timestamp: Date.now(),
        };
      const { targetStates } = payload as { targetStates: string[] };
      try {
        const result = bridge.registry.findPath(targetStates);
        return { success: true, ...(result as Record<string, unknown>) };
      } catch (err) {
        return {
          success: false,
          found: false,
          transitions: [],
          error: (err as Error).message,
          timestamp: Date.now(),
        };
      }
    }
    case 'navigateTo': {
      if (!bridge.registry?.navigateTo)
        return { success: false, error: 'Navigation not available', timestamp: Date.now() };
      const { targetStates } = payload as { targetStates: string[] };
      try {
        return await bridge.registry.navigateTo(targetStates);
      } catch (err) {
        return { success: false, error: (err as Error).message, timestamp: Date.now() };
      }
    }

    case 'getStateSnapshot':
      return (
        bridge.registry?.getStateSnapshot?.() ?? {
          timestamp: Date.now(),
          activeStates: [],
          states: [],
          groups: [],
          transitions: [],
        }
      );

    // ======================================================================
    // Intent System
    // ======================================================================

    case 'listIntents': {
      const intents = getIntentStore();
      return Array.from(intents.values());
    }

    case 'executeIntent':
    case 'executeIntentFromQuery':
      return {
        success: false,
        error: 'Intent execution not available without app-level intent registration',
        timestamp: Date.now(),
      };

    case 'findIntent': {
      const intents = getIntentStore();
      const query = ((payload as { query?: string }).query ?? '').toLowerCase();
      const matches = Array.from(intents.values()).filter((i) => {
        const intent = i as { name?: string; description?: string };
        return (
          (intent.name ?? '').toLowerCase().includes(query) ||
          (intent.description ?? '').toLowerCase().includes(query)
        );
      });
      return { results: matches, timestamp: Date.now() };
    }

    case 'registerIntent': {
      const intents = getIntentStore();
      const intent = payload as { id: string; [k: string]: unknown };
      intents.set(intent.id, intent);
      return { success: true, id: intent.id, timestamp: Date.now() };
    }

    case 'deleteIntent': {
      const intents = getIntentStore();
      const { name } = payload as { name: string };
      let found = false;
      for (const [id, intent] of intents.entries()) {
        const i = intent as { name?: string };
        if (i.name === name || id === name) {
          intents.delete(id);
          found = true;
          break;
        }
      }
      return { deleted: found };
    }

    // ======================================================================
    // Recovery
    // ======================================================================

    case 'attemptRecovery':
      // Not implemented here, so no strategy ran — but the verdict is still
      // stated (`attemptSucceeded`). This is the IN-PAGE answer: over the
      // relay server, `relayInnerFailureResponse` nests this whole envelope
      // under the outer `data`, so the verdict sits at
      // `data.data.attemptSucceeded` there (outer `success: false`).
      return {
        success: false,
        error: 'Recovery not implemented for generic relay',
        data: {
          attemptSucceeded: false,
          originalActionPerformed: false,
          originalActionAttempted: false,
          strategiesAttempted: [],
        },
        suggestions: getRecoverySuggestions('UNKNOWN_ERROR'),
        timestamp: Date.now(),
      };

    // ======================================================================
    // Cross-App Analysis
    // ======================================================================

    case 'analyzePageData': {
      const tables: unknown[] = [];
      document.querySelectorAll('table').forEach((t) => {
        // §4.6: table cell text is DOM content — scrub each against its cell so
        // a cell inside a data-bridge-redact boundary ships REDACTED_VALUE.
        const headers = Array.from(t.querySelectorAll('th')).map((h) => readScrubbedText(h));
        const rows = Array.from(t.querySelectorAll('tbody tr')).map((r) =>
          Array.from(r.querySelectorAll('td')).map((c) => readScrubbedText(c))
        );
        tables.push({ headers, rowCount: rows.length, rows: rows.slice(0, 10) });
      });
      const forms = Array.from(document.querySelectorAll('form')).map((f) => ({
        id: f.id,
        action: f.action,
        method: f.method,
        // §4.6 VALUE axis: `input.value` here was the live pre-existing HIGH
        // leak — it shipped password fields and boundary values in cleartext.
        // The reader-minter redacts password/boundary values to the sentinel.
        fields: Array.from(f.querySelectorAll('input, select, textarea')).map((i) => ({
          name: isContentRedacted(i as HTMLInputElement)
            ? REDACTED_VALUE
            : (i as HTMLInputElement).name,
          type: (i as HTMLInputElement).type,
          value: readScrubbedValue(i as HTMLInputElement) ?? '',
        })),
      }));
      return {
        url: window.location.href,
        title: document.title,
        tables,
        forms,
        timestamp: Date.now(),
      };
    }

    case 'analyzePageRegions': {
      const regions: Array<{ role: string; tag: string; text: string }> = [];
      const landmarkRoles = [
        'banner',
        'navigation',
        'main',
        'complementary',
        'contentinfo',
        'search',
        'form',
      ];
      // One query nominating the landmark role tokens, each element's role
      // then read by ARIA's token rule (`role="Navigation"`, `role="x-custom
      // navigation"`); the region reports the normalized token. Grouped by
      // landmark, as before.
      const withRole = Array.from(document.querySelectorAll(explicitRoleSelector(landmarkRoles)));
      for (const role of landmarkRoles) {
        withRole.forEach((el) => {
          if (explicitAriaRole(el) !== role) return;
          regions.push({
            role,
            tag: el.tagName.toLowerCase(),
            text: readScrubbedText(el, undefined, { maxLen: 100 }) ?? '',
          });
        });
      }
      // Also check semantic HTML
      const semanticMap: Record<string, string> = {
        header: 'banner',
        nav: 'navigation',
        main: 'main',
        aside: 'complementary',
        footer: 'contentinfo',
      };
      for (const [tag, role] of Object.entries(semanticMap)) {
        document.querySelectorAll(tag).forEach((el) => {
          // The tag's implicit landmark, unless an explicit (recognised) role overrides it.
          if (explicitAriaRole(el) === null)
            regions.push({
              role,
              tag,
              text: readScrubbedText(el, undefined, { maxLen: 100 }) ?? '',
            });
        });
      }
      return { regions, timestamp: Date.now() };
    }

    case 'analyzeStructuredData': {
      const tables: unknown[] = [];
      document.querySelectorAll('table').forEach((t) => {
        // §4.6: scrub each cell against its boundary (see analyzePageData).
        const headers = Array.from(t.querySelectorAll('th')).map((h) => readScrubbedText(h));
        const rows = Array.from(t.querySelectorAll('tbody tr')).map((r) =>
          Array.from(r.querySelectorAll('td')).map((c) => readScrubbedText(c))
        );
        tables.push({ headers, rowCount: rows.length, rows: rows.slice(0, 20) });
      });
      const lists = Array.from(document.querySelectorAll('ul, ol'))
        .slice(0, 10)
        .map((l) => ({
          type: l.tagName.toLowerCase(),
          items: Array.from(l.querySelectorAll(':scope > li')).map(
            (li) => readScrubbedText(li, undefined, { maxLen: 100 }) ?? ''
          ),
        }));
      return { tables, lists, timestamp: Date.now() };
    }

    case 'crossAppCompare': {
      const { compareAppSnapshots } = await import('../ai');
      const compared = compareAppSnapshots(payload);
      return compared.ok
        ? compared.report
        : sharedRouteFailure(compared.message, 'VALIDATION_ERROR');
    }

    // ======================================================================
    // Page Navigation
    // ======================================================================

    case 'pageRefresh':
      window.location.reload();
      return { success: true, timestamp: Date.now() };

    case 'pageNavigate': {
      // F1: accept an optional `mode` field ("hard" | "soft") in addition to
      // the legacy `hard` boolean. Back-compat: omitted `mode` + omitted `hard`
      // = a registered navigate-handler's client-side push (answered as
      // `mode: 'soft'`), else a full reload. An explicit `mode: "hard"` or
      // `hard: true` always reloads and never calls the handler.
      // `mode: "soft"` forces a `history.pushState` + synthetic `popstate`
      // navigation that preserves injected window state.
      const {
        url,
        hard,
        mode: rawMode,
      } = payload as {
        url: string;
        hard?: boolean;
        mode?: string;
      };
      if (rawMode !== undefined && rawMode !== 'hard' && rawMode !== 'soft') {
        return {
          success: false,
          error: `invalid mode: "${rawMode}" (expected "hard" or "soft")`,
          timestamp: Date.now(),
        };
      }
      // The one navigation URL gate (`../core/navigation-url.ts`): a URL that
      // could execute script in the tab (or break the SSE relay) is refused
      // with its code under `failureDetails`, before anything navigates.
      if (typeof url !== 'string' || navigationPathForm(url) === '') {
        return navigationRefusal(
          'INVALID_REQUEST',
          'pageNavigate: "url" must be a non-empty string'
        );
      }
      const urlVerdict = checkNavigationUrl(url, window.location.href);
      if (!urlVerdict.ok) return navigationRefusal(urlVerdict.code, urlVerdict.message);

      // Soft mode: pure client-side navigation via pushState + synthetic
      // popstate. React Router v6 subscribes to popstate by default, so this
      // drives the router without destroying window state (fetch patches,
      // spies, `window.__*` globals).
      if (rawMode === 'soft') {
        // The same-origin path, re-checked (`softNavigationPath`): a URL on
        // another origin, or one whose path the parser collapses to
        // `//host/…`, is refused rather than handed to the router.
        const soft = softNavigationPath(url, window.location.href);
        if (!soft.ok) return navigationRefusal(soft.code, soft.message);
        const pathname = soft.path;
        const softBridge = getBridge();
        if (softBridge.navigateHandler) {
          try {
            softBridge.navigateHandler(pathname);
          } catch {
            window.history.pushState(null, '', pathname);
            try {
              window.dispatchEvent(new PopStateEvent('popstate'));
            } catch {
              window.dispatchEvent(new Event('popstate'));
            }
          }
        } else {
          window.history.pushState(null, '', pathname);
          try {
            window.dispatchEvent(new PopStateEvent('popstate'));
          } catch {
            window.dispatchEvent(new Event('popstate'));
          }
        }
        window.dispatchEvent(
          new CustomEvent('ui-bridge:navigate', { detail: { url: pathname, mode: 'soft' } })
        );
        return {
          success: true,
          url: pathname,
          hard: false,
          mode: 'soft',
          clientSideNavigation: true,
          timestamp: Date.now(),
        };
      }

      const g = getBridge();
      // Use client-side navigation for same-origin URLs when a handler is
      // registered (e.g., Next.js router.push). This avoids destroying the
      // SSE/WebSocket connection. Callers that need a full, SDK-reinitialising
      // reload (e.g. automation capture loops hitting pages that unmount the
      // UI Bridge provider tree) pass `mode: "hard"` or `hard: true` to bypass
      // the handler; only an omitted mode takes it. The handler path is a
      // client-side push, so it answers `mode: 'soft'` and `hard: false` —
      // `hard` is true only when `window.location.href` is assigned below.
      if (!hard && rawMode === undefined && g.navigateHandler) {
        // Resolved as soft navigation is (`softResolutionBase`): a bare name
        // against the origin root, anything else against the full page URL.
        const pageUrl = window.location.href;
        const samePath = sameOriginPathOf(url, softResolutionBase(url, pageUrl) ?? pageUrl);
        if (samePath === null) {
          return navigationRefusal('INVALID_URL_FORMAT', originChangingPathMessage(url));
        }
        try {
          if (samePath !== undefined) {
            g.navigateHandler(samePath);
            return {
              success: true,
              url: new URL(samePath, window.location.href).pathname,
              clientSideNavigation: true,
              hard: false,
              mode: 'soft',
              timestamp: Date.now(),
            };
          }
        } catch {
          // Invalid URL — fall through to hard navigation
        }
      }
      // Assigned as every other site resolves it: a bare route name as its
      // root-relative path form (`settings` → `/settings`, not
      // `/app/settings`), anything else cleaned as the gate read it — a
      // relative reference keeps its page-relative meaning.
      window.location.href = isBareRouteName(url) ? navigationPathForm(url) : parserNormalized(url);
      return { success: true, url, hard: true, mode: 'hard', timestamp: Date.now() };
    }

    case 'getRoutes':
      // The registered adapter's routes, or the window's one current-page
      // route — and whether that list is the app's whole route table
      // (`./navigation-commands.ts`, D4).
      return getRoutesCommand(g);

    case 'navigateByAdapter':
      // Through the URL gate, then the adapter; with none, exactly
      // `pageNavigate` on the path form of `page` (`./navigation-commands.ts`).
      return navigateByAdapterCommand(payload, g, {
        base: window.location.href,
        pageNavigate: (url) => executeCommand('pageNavigate', { url }, bridge),
      });

    case 'pageGoBack':
      window.history.back();
      return { success: true, timestamp: Date.now() };

    case 'pageGoForward':
      window.history.forward();
      return { success: true, timestamp: Date.now() };

    case 'pageEvaluate': {
      const evalExpr = (payload as { expression?: string })?.expression;
      if (!evalExpr) {
        return { success: false, error: 'expression is required', timestamp: Date.now() };
      }
      try {
        const evalResult = await Promise.resolve(eval(evalExpr));
        // Ensure the result is JSON-serializable (eval can return DOM nodes, functions, etc.)
        let safeValue: unknown;
        try {
          safeValue = JSON.parse(JSON.stringify(evalResult));
        } catch {
          safeValue =
            typeof evalResult === 'undefined'
              ? undefined
              : typeof evalResult === 'function'
                ? `[Function: ${evalResult.name || 'anonymous'}]`
                : String(evalResult);
        }
        return { success: true, result: { value: safeValue }, timestamp: Date.now() };
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : String(err),
          timestamp: Date.now(),
        };
      }
    }

    case 'pageScroll': {
      const scrollReq = payload as {
        top?: number;
        left?: number;
        smooth?: boolean;
        selector?: string;
        elementId?: string;
      };
      // Scroll the page's real scroll container. Where `<body>` scrolls
      // itself (the SPA / Tauri layout) the viewport does not move, so
      // `window.scrollBy` would be a silent no-op; everywhere else the
      // container is the viewport and the window drives it. With a `selector`
      // or `elementId` the named container is scrolled instead.
      // Contract: with NO named container the call keeps its historical
      // `success:true, changed:false` when the page cannot move; with a NAMED
      // container (selector/elementId) a no-op is NO_SCROLL_EFFECT, because the
      // caller asked for that specific container to move.
      let container: HTMLElement | SVGElement;
      if (scrollReq?.selector || scrollReq?.elementId) {
        const named: HTMLElement | SVGElement | null = scrollReq.elementId
          ? scrollContainerOf(scrollReq.elementId, getElement(scrollReq.elementId))
          : (() => {
              try {
                return document.querySelector<HTMLElement>(scrollReq.selector as string);
              } catch {
                return null;
              }
            })();
        if (!named) {
          return {
            success: false,
            error: `pageScroll container not found: ${scrollReq.elementId ?? scrollReq.selector}`,
            code: 'ELEMENT_NOT_FOUND',
            timestamp: Date.now(),
          };
        }
        container = named;
      } else {
        container = pageScrollContainer();
      }
      const viewport =
        !(scrollReq?.selector || scrollReq?.elementId) &&
        container === (document.scrollingElement ?? document.documentElement);
      const target: Window | HTMLElement | SVGElement = viewport ? window : container;
      const position = () =>
        viewport
          ? { scrollX: window.scrollX, scrollY: window.scrollY }
          : { scrollX: container.scrollLeft, scrollY: container.scrollTop };
      const before = position();
      const useSmooth = !!scrollReq?.smooth;
      target.scrollBy({
        top: scrollReq?.top ?? 0,
        left: scrollReq?.left ?? 0,
        behavior: useSmooth ? 'smooth' : 'auto',
      });
      // For smooth scrolling, wait for scrollend event before reading final position
      if (useSmooth) {
        await new Promise<void>((resolve) => {
          const onEnd = () => {
            target.removeEventListener('scrollend', onEnd);
            resolve();
          };
          target.addEventListener('scrollend', onEnd, { once: true });
          // Fallback timeout in case scrollend doesn't fire (e.g., already at boundary)
          setTimeout(onEnd, 500);
        });
      }
      const after = position();
      const pageChanged = after.scrollX !== before.scrollX || after.scrollY !== before.scrollY;
      const containerName = viewport
        ? 'viewport'
        : scrollReq?.selector || scrollReq?.elementId
          ? 'element'
          : 'body';
      if (!pageChanged && (scrollReq?.selector || scrollReq?.elementId)) {
        // A named container that did not move is a failure, not `changed:false`.
        return {
          success: false,
          error:
            'pageScroll had no effect: the container is not scrollable in that direction, ' +
            'or is already at its boundary',
          code: NO_SCROLL_EFFECT,
          container: containerName,
          before,
          after,
          changed: false,
          timestamp: Date.now(),
        };
      }
      return {
        success: true,
        container: containerName,
        before,
        after,
        changed: pageChanged,
        timestamp: Date.now(),
      };
    }

    // ======================================================================
    // In-situ asset override — a DEV CONTROL (core/dev-controls.ts). It
    // rewrites what the page renders, so it answers only in a realm that
    // opted in: the injected runtime, or an app passing features.devControls
    // on a dev build. Everywhere else: capability_unavailable_in_build.
    // ======================================================================

    case 'mediaOverride':
      if (!devControlsEnabled()) return devControlsDisabledResponse('mediaOverride');
      // A geometry element has no media node: its `element` is the host canvas.
      return applyMediaOverride(payload, (id) => {
        const entry = getElement(id);
        return isGeometryElement(entry) ? undefined : entry?.element;
      });

    case 'mediaOverrideRestore':
      if (!devControlsEnabled()) return devControlsDisabledResponse('mediaOverrideRestore');
      return restoreMediaOverrides(payload);

    case 'mediaOverrideList':
      if (!devControlsEnabled()) return devControlsDisabledResponse('mediaOverrideList');
      return listMediaOverrides();

    // Text visibility (Phase 16) — the same gate: frame B of a text-over-image
    // measurement is captured with every glyph transparent, then restored.
    case 'textVisibility':
      if (!devControlsEnabled()) return devControlsDisabledResponse('textVisibility');
      return setTextVisibility(payload);

    case 'clipboardWrite': {
      const clipText = (payload as { text?: string })?.text ?? '';
      const clipHtml = (payload as { html?: string })?.html;

      // Strategy 1: execCommand with hidden textarea (most reliable, no gesture needed)
      try {
        const ta = document.createElement('textarea');
        ta.value = clipText;
        ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0.01';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const execResult = sdkDispatch(() => document.execCommand('copy'));
        document.body.removeChild(ta);
        if (execResult) {
          return {
            success: true,
            written: true,
            method: 'execCommand',
            formats: ['text/plain'],
            timestamp: Date.now(),
          };
        }
      } catch {
        // execCommand failed, try next strategy
      }

      // Strategy 2: Clipboard API (requires user gesture or permissions)
      try {
        if (clipHtml) {
          const blob = new Blob([clipHtml], { type: 'text/html' });
          const textBlob = new Blob([clipText], { type: 'text/plain' });
          await navigator.clipboard.write([
            new ClipboardItem({ 'text/html': blob, 'text/plain': textBlob }),
          ]);
        } else {
          await navigator.clipboard.writeText(clipText);
        }
        return {
          success: true,
          written: true,
          method: 'clipboardAPI',
          formats: clipHtml ? ['text/html', 'text/plain'] : ['text/plain'],
          timestamp: Date.now(),
        };
      } catch {
        // Clipboard API also failed
      }

      // Strategy 3: Gesture-wrapped Clipboard API
      try {
        const written = await new Promise<boolean>((resolve) => {
          const btn = document.createElement('button');
          btn.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0.01';
          btn.textContent = '.';
          document.body.appendChild(btn);
          btn.addEventListener('click', () => {
            navigator.clipboard.writeText(clipText).then(
              () => {
                try {
                  document.body.removeChild(btn);
                } catch {
                  /* element may already be removed */
                }
                resolve(true);
              },
              () => {
                try {
                  document.body.removeChild(btn);
                } catch {
                  /* element may already be removed */
                }
                resolve(false);
              }
            );
          });
          btn.focus();
          sdkDispatch(() => btn.click());
          // Timeout fallback
          setTimeout(() => {
            try {
              document.body.removeChild(btn);
            } catch {
              /* element may already be removed */
            }
            resolve(false);
          }, 500);
        });
        if (written) {
          return {
            success: true,
            written: true,
            method: 'gestureClick',
            formats: ['text/plain'],
            timestamp: Date.now(),
          };
        }
      } catch {
        // All strategies exhausted
      }

      return {
        success: false,
        error: 'Clipboard write denied by all strategies (execCommand, Clipboard API, gesture)',
        timestamp: Date.now(),
      };
    }

    case 'clipboardRead': {
      // Strategy 1: Clipboard API
      try {
        const readText = await navigator.clipboard.readText();
        return {
          success: true,
          text: readText,
          method: 'clipboardAPI',
          formats: ['text/plain'],
          timestamp: Date.now(),
        };
      } catch {
        // Clipboard API denied
      }

      // Strategy 2: execCommand paste (very limited browser support)
      try {
        const ta = document.createElement('textarea');
        ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0.01';
        document.body.appendChild(ta);
        ta.focus();
        const execResult = sdkDispatch(() => document.execCommand('paste'));
        // Temp off-DOM textarea (no boundary/password) — reader passes it through.
        const pastedText = readScrubbedValue(ta) ?? '';
        document.body.removeChild(ta);
        if (execResult && pastedText) {
          return {
            success: true,
            text: pastedText,
            method: 'execCommand',
            formats: ['text/plain'],
            timestamp: Date.now(),
          };
        }
      } catch {
        // execCommand also failed
      }

      return {
        success: false,
        error:
          'Clipboard read denied. The browser tab must be focused and have clipboard permission.',
        timestamp: Date.now(),
      };
    }

    // ======================================================================
    // Annotations
    // ======================================================================

    case 'getAnnotations': {
      const store = await getAnnotationStore();
      if (!store) return {};
      return (store as unknown as { getAll: () => unknown }).getAll();
    }

    case 'getAnnotation': {
      const store = await getAnnotationStore();
      if (!store) return null;
      return (store as unknown as { get: (id: string) => unknown }).get(payload.id as string);
    }

    case 'setAnnotation': {
      const store = await getAnnotationStore();
      if (!store) return { success: false, error: 'Annotation store not available' };
      (store as unknown as { set: (id: string, ann: unknown) => void }).set(
        payload.id as string,
        payload.annotation
      );
      return { success: true, id: payload.id, timestamp: Date.now() };
    }

    case 'deleteAnnotation': {
      const store = await getAnnotationStore();
      if (!store) return { success: false, error: 'Annotation store not available' };
      (store as unknown as { delete: (id: string) => void }).delete(payload.id as string);
      return { success: true, id: payload.id, timestamp: Date.now() };
    }

    case 'importAnnotations': {
      const store = await getAnnotationStore();
      if (!store) return { success: false, error: 'Annotation store not available' };
      (store as unknown as { importConfig: (config: unknown) => void }).importConfig(payload);
      return { success: true, timestamp: Date.now() };
    }

    case 'exportAnnotations': {
      const store = await getAnnotationStore();
      if (!store) return {};
      return (store as unknown as { exportConfig: () => unknown }).exportConfig();
    }

    case 'getAnnotationCoverage': {
      const store = await getAnnotationStore();
      if (!store) return { total: 0, annotated: 0, coverage: 0 };
      const allElementIds = elements.map((el: { id: string }) => el.id);
      return (store as unknown as { getCoverage: (ids: string[]) => unknown }).getCoverage(
        allElementIds
      );
    }

    // ======================================================================
    // Performance & Browser Events
    // ======================================================================

    case 'getPerformanceEntries': {
      const entries = performance
        .getEntriesByType('navigation')
        .concat(performance.getEntriesByType('resource').slice(-50))
        .concat(performance.getEntriesByType('measure'));
      return {
        entries: entries.map((e) => ({
          name: e.name,
          entryType: e.entryType,
          startTime: e.startTime,
          duration: e.duration,
        })),
        timestamp: Date.now(),
      };
    }

    case 'clearPerformanceEntries':
      performance.clearResourceTimings();
      performance.clearMeasures();
      performance.clearMarks();
      return { success: true, timestamp: Date.now() };

    case 'getBrowserEvents': {
      const typed = typedQuery(payload, EVENT_WINDOW_QUERY_TYPES);
      if (!typed.ok) return queryValueFailure(typed);
      const {
        type,
        since,
        limit = 100,
      } = typed.query as { type?: string; since?: number; limit?: number };
      const cap = g.browserCapture;
      const subject = 'its browser events are UNKNOWN (not none)';
      if (!cap) return noCapture(subject);
      let events: unknown[];
      if (type) events = cap.getByType(type);
      else if (since) events = cap.getSince(since);
      else events = cap.getRecent(limit);
      return fromCapture(cap, subject, events, {
        events: events.slice(0, limit),
        timestamp: Date.now(),
      });
    }

    case 'getTimeline': {
      const typed = typedQuery(payload, EVENT_WINDOW_QUERY_TYPES);
      if (!typed.ok) return queryValueFailure(typed);
      const { since, limit = 100 } = typed.query as { since?: number; limit?: number };
      const cap = g.browserCapture;
      const subject = 'its event timeline is UNKNOWN (not empty)';
      if (!cap) return noCapture(subject);
      const events = since ? cap.getSince(since) : cap.getRecent(limit);
      return fromCapture(cap, subject, events, {
        events: events.slice(0, limit),
        timestamp: Date.now(),
      });
    }

    case 'getHealthReport': {
      const typed = typedQuery(payload, HEALTH_QUERY_TYPES);
      if (!typed.ok) return queryValueFailure(typed);
      return pageHealthReport(g.browserCapture, typed.query.windowMs as number | undefined);
    }

    // ======================================================================
    // Render Log
    // ======================================================================

    case 'getRenderLog': {
      const typed = typedQuery(payload, RENDER_LOG_QUERY_TYPES);
      if (!typed.ok) return queryValueFailure(typed);
      const entries = await readRenderLog(
        bridge?.renderLog ?? g.renderLog,
        typed.query as RenderLogEntryQuery
      );
      return entries ? { count: entries.length, entries } : noRenderLog();
    }

    case 'clearRenderLog': {
      if (!bridge?.renderLog) return noRenderLog('it had nothing to clear');
      await bridge.renderLog.clear();
      return { success: true, timestamp: Date.now() };
    }

    // ======================================================================
    // Console Errors
    // ======================================================================

    case 'getConsoleErrors': {
      // Typed first: a string `limit` would flip `getConsoleRecent` to its
      // options-object overload, and `"false"` would read as grouped.
      const typed = typedQuery(payload, CONSOLE_ERRORS_QUERY_TYPES);
      if (!typed.ok) return queryValueFailure(typed);
      const {
        limit = 50,
        since,
        group = false,
        groupBy = 'fingerprint',
      } = typed.query as {
        limit?: number;
        since?: number;
        group?: boolean;
        groupBy?: 'fingerprint' | 'message' | 'source';
      };
      const cap = g.browserCapture;
      // Flat and grouped alike: no capture means the errors are UNKNOWN.
      const subject = 'its console errors are UNKNOWN (not zero)';
      if (!cap) return noCapture(subject, 'No console capture is installed in this page');
      const errors = since ? cap.getConsoleSince(since) : cap.getConsoleRecent(limit);

      if (!group) {
        return fromCapture(cap, subject, errors, {
          errors: errors.slice(0, limit),
          timestamp: Date.now(),
        });
      }

      // Grouped mode: aggregate errors by the chosen groupBy strategy
      const rawEvents = (
        since
          ? cap.getSince(since).filter((e: unknown) => {
              const ev = e as AnyCapturedEvent;
              return ev.type === 'console' || ev.type === 'hmr';
            })
          : cap.getRecent(limit * 10).filter((e: unknown) => {
              const ev = e as AnyCapturedEvent;
              return ev.type === 'console' || ev.type === 'hmr';
            })
      ) as AnyCapturedEvent[];

      const groupMap = new Map<
        string,
        {
          fingerprint: string;
          count: number;
          firstSeen: number;
          lastSeen: number;
          level: string;
          message: string;
          source: string | undefined;
          sample: unknown;
        }
      >();
      const insertionOrder: string[] = [];

      for (const event of rawEvents) {
        let key: string;
        if (groupBy === 'message') {
          key = `msg:${(event as { message?: string }).message ?? ''}`;
        } else if (groupBy === 'source') {
          key = `src:${extractSourceLocation(getEventStack(event)) ?? 'unknown'}`;
        } else {
          key = computeFingerprint(event);
        }

        const existing = groupMap.get(key);
        if (existing) {
          existing.count += 1;
          existing.lastSeen = event.timestamp;
        } else {
          const msg = (event as { message?: string }).message ?? '';
          const lvl =
            event.type === 'hmr'
              ? (event as { level: string }).level === 'warning'
                ? 'warn'
                : (event as { level: string }).level
              : (event as { level: string }).level;
          const src = extractSourceLocation(getEventStack(event));
          groupMap.set(key, {
            fingerprint: key,
            count: 1,
            firstSeen: event.timestamp,
            lastSeen: event.timestamp,
            level: lvl,
            message: msg,
            source: src,
            sample: {
              timestamp: event.timestamp,
              level: lvl,
              message: msg,
              stack: (event as { stack?: string }).stack,
            },
          });
          insertionOrder.push(key);
        }
      }

      const groups = insertionOrder.map((k) => groupMap.get(k)!);
      return fromCapture(cap, subject, rawEvents, {
        groups,
        totalErrors: rawEvents.length,
        totalGroups: groups.length,
        timestamp: Date.now(),
      });
    }

    case 'clearConsoleErrors':
      g.browserCapture?.clear();
      // As the HTTP handler answers: with no capture, nothing was cleared.
      return { success: true, cleared: Boolean(g.browserCapture), timestamp: Date.now() };

    // ======================================================================
    // Network
    // ======================================================================

    case 'getNetworkRequests': {
      if (!interceptsNetwork()) return noNetworkCapture();
      // `status` here is the HTTP status code a tracked request answered, so
      // it is an integer; `"404"` compared with `===` matched no row.
      const typed = typedQuery(payload, NETWORK_REQUESTS_QUERY);
      if (!typed.ok) return queryValueFailure(typed);
      const {
        status,
        method,
        urlPattern,
        failuresOnly,
        since,
        limit = 50,
      } = typed.query as {
        status?: number;
        method?: string;
        urlPattern?: string;
        failuresOnly?: boolean;
        since?: number;
        limit?: number;
      };
      let filtered = [...networkRequests];
      if (since) filtered = filtered.filter((r) => r.startTime >= since);
      if (status) filtered = filtered.filter((r) => r.status === status);
      if (method)
        filtered = filtered.filter((r) => r.method.toLowerCase() === method.toLowerCase());
      if (urlPattern) {
        if (urlPattern.length > 200 || hasNestedQuantifiers(urlPattern)) {
          filtered = filtered.filter((r) => r.url.includes(urlPattern));
        } else {
          try {
            const re = new RegExp(urlPattern);
            filtered = filtered.filter((r) => re.test(r.url));
          } catch {
            // invalid regex — fall back to substring match
            filtered = filtered.filter((r) => r.url.includes(urlPattern));
          }
        }
      }
      if (failuresOnly) filtered = filtered.filter((r) => r.error || (r.status && r.status >= 400));
      return { requests: filtered.slice(-limit), total: filtered.length, timestamp: Date.now() };
    }

    case 'getNetworkRequestsInFlight': {
      if (!interceptsNetwork()) return noNetworkCapture();
      const inFlight = networkRequests.filter((r) => r.inFlight);
      return { requests: inFlight, count: inFlight.length, timestamp: Date.now() };
    }

    case 'waitForNetworkRequest': {
      if (!interceptsNetwork()) return noNetworkCapture();
      const {
        url: urlMatch,
        method: methodMatch,
        timeout = 10000,
      } = payload as { url?: string; method?: string; timeout?: number };
      const waitStartTime = Date.now();
      return new Promise((resolve) => {
        const check = () => {
          // Only match requests initiated after the wait started
          const match = networkRequests.find(
            (r) =>
              !r.inFlight &&
              r.startTime >= waitStartTime &&
              (!urlMatch || r.url.includes(urlMatch)) &&
              (!methodMatch || r.method.toLowerCase() === methodMatch.toLowerCase())
          );
          if (match) {
            resolve({ request: match, timestamp: Date.now() });
            return true;
          }
          return false;
        };
        const interval = setInterval(() => {
          if (check()) clearInterval(interval);
        }, 200);
        setTimeout(() => {
          clearInterval(interval);
          resolve({ timedOut: true, timestamp: Date.now() });
        }, timeout);
      });
    }

    case 'getNetworkRequest': {
      if (!interceptsNetwork()) return noNetworkCapture();
      const req = networkRequests.find((r) => r.id === (payload.id as string));
      return req ?? sharedRouteFailure(`Request not found: ${String(payload.id)}`, 'NOT_FOUND');
    }

    case 'getNetworkChains': {
      const cap = g.browserCapture;
      const typed = typedQuery(payload, EVENT_WINDOW_QUERY_TYPES);
      if (!typed.ok) return queryValueFailure(typed);
      const subject = 'its network chains are UNKNOWN (not none)';
      if (!cap) return noCapture(subject);
      const events = cap.getByType('network');
      // `limit` is a positive integer or absent (`EVENT_WINDOW_QUERY_TYPES`).
      return fromCapture(cap, subject, events, {
        chains: events.slice(-((typed.query.limit as number | undefined) ?? 50)),
        timestamp: Date.now(),
      });
    }

    // ======================================================================
    // F2 — Network Stub Registry
    // Module-level registry lives in `../network/stubs`. Stubs survive F1
    // soft navigations (module state is preserved) and clear on hard reload
    // when the SDK reinitialises.
    // ======================================================================

    case 'registerNetworkStub': {
      const validation = validateStubRequest(payload);
      if (validation) {
        return {
          success: false,
          error: `${validation.field}: ${validation.message}`,
          timestamp: Date.now(),
        };
      }
      // Ensure the interceptor is actually attached so the stub fires.
      if (!interceptsNetwork()) {
        return noCapture('no stub can answer its requests', FETCH_NOT_REPLACEABLE);
      }
      const id = getGlobalStubRegistry().register(payload as unknown as StubRequestSpec);
      return { success: true, id, timestamp: Date.now() };
    }

    case 'listNetworkStubs': {
      return { success: true, stubs: getGlobalStubRegistry().list(), timestamp: Date.now() };
    }

    case 'deleteNetworkStub': {
      const { id } = payload as { id?: string };
      if (typeof id !== 'string' || id.length === 0) {
        return { success: false, error: 'id is required', timestamp: Date.now() };
      }
      const removed = getGlobalStubRegistry().delete(id);
      return removed
        ? { success: true, timestamp: Date.now() }
        : {
            success: false,
            error: `stub ${id} not found`,
            code: 'NOT_FOUND',
            timestamp: Date.now(),
          };
    }

    case 'clearNetworkStubs': {
      const cleared = getGlobalStubRegistry().clear();
      return { success: true, cleared, timestamp: Date.now() };
    }

    // ======================================================================
    // N3 — Non-consuming stub verification
    // Returns what `match()` WOULD return for the given url+method pair
    // without decrementing `times: 1` stubs or bumping `hitCount`. Lets
    // tests assert "this stub is still armed" cheaply, and lets them read
    // the hypothetical response body without going through `page/evaluate`.
    // ======================================================================

    case 'verifyNetworkStub': {
      const { urlPattern, method } = payload as { urlPattern?: unknown; method?: unknown };
      if (typeof urlPattern !== 'string' || urlPattern.length === 0) {
        return {
          success: false,
          error: 'urlPattern: urlPattern must be a non-empty string',
          timestamp: Date.now(),
        };
      }
      const methodStr =
        typeof method === 'string' && method.length > 0 ? method.toUpperCase() : '*';

      const registry = getGlobalStubRegistry();
      const hit = registry.peek(urlPattern, methodStr);
      if (!hit) {
        return {
          success: true,
          data: {
            matched: false,
            stubId: null,
            response: null,
            stubEntry: null,
          },
          timestamp: Date.now(),
        };
      }
      const entry = registry.peekEntry(urlPattern, methodStr);
      const resp = hit.buildResponse();
      // Extract headers without consuming the Response stream; peek() returned
      // a freshly-built Response instance, so reading it here is safe.
      const headers: Record<string, string> = {};
      resp.headers.forEach((v, k) => {
        headers[k] = v;
      });
      const body = await resp.text();

      return {
        success: true,
        data: {
          matched: true,
          stubId: hit.id,
          response: {
            status: resp.status,
            headers,
            body,
          },
          stubEntry: entry,
        },
        timestamp: Date.now(),
      };
    }

    // ======================================================================
    // Error Sessions
    // ======================================================================

    case 'startErrorSession':
      return pageStartErrorSession(g.browserCapture, payload.label as string | undefined);

    case 'endErrorSession':
      return pageEndErrorSession(g.browserCapture);

    case 'getErrorSessions':
      return pageErrorSessions(g.browserCapture);

    case 'captureErrorBaseline':
      return pageCaptureBaseline(g.browserCapture, payload.label as string | undefined);

    case 'compareErrorBaseline':
      return pageCompareBaseline(g.browserCapture, payload.label as string | undefined);

    case 'getErrorSnapshots': {
      const typed = typedQuery(payload, ERROR_SNAPSHOTS_QUERY_TYPES);
      if (!typed.ok) return queryValueFailure(typed);
      return pageErrorSnapshots(g.browserCapture, typed.query.limit as number | undefined);
    }

    case 'getErrorReport':
      return pageErrorReport(g.browserCapture);

    // ======================================================================
    // Design Review
    // ======================================================================

    // The design-inspection routes run through specs/design-request.ts, which
    // the server handlers call too — one model whichever transport answers,
    // failures included (see `sharedRouteFailure`).
    case 'getElementStyles': {
      try {
        return elementStylesOf(payload.id as string, getElement(payload.id as string));
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          designFailureCode(err, 'DESIGN_STYLES_ERROR')
        );
      }
    }

    case 'getElementStateStyles': {
      // The relay default is the HTTP default minus `disabled` (which writes
      // the element's `disabled` property), derived so a new state reaches
      // both doors.
      const { id, states: requested } = payload as {
        id: string;
        states?: string[] | null;
      };
      // Refused, as the HTTP door does, rather than silently dropped: a
      // caller that asked for a state it misspelled must not get a reply that
      // looks complete. Omitted and `null` both take the default.
      const invalid = invalidStatesMessage(requested);
      if (invalid) return sharedRouteFailure(invalid, 'VALIDATION_ERROR');
      const states = requested ?? INTERACTION_STATES.filter((s) => s !== 'disabled');
      const el = getElement(id);
      if (!el) return sharedRouteFailure(`Element not found: ${id}`, 'ELEMENT_NOT_FOUND');
      // A geometry element has no CSS interaction states: forcing `:hover`
      // on its host would read the canvas's styles.
      if (isGeometryElement(el)) {
        return sharedRouteFailure(geometryNoNodeMessage(id), 'NO_DOM_REFERENCE');
      }
      const dom = el.element as HTMLElement;
      // The same implementation the HTTP handler uses: `hover`/`active` are
      // forced through the in-place selector rewrite (`forced-hover.ts`) and
      // released after the read, `focus` through `el.focus()` with the
      // previous focus restored (its entry carries `focusVisible`, the
      // browser's own match, or `'not_focused'` / `'document_unfocused'`),
      // `focus-visible` through `el.focus()` plus the forced rewrite (its
      // entry carries `forced`, `notForcedReason` when not forced,
      // `focusCaveat` when forced in an unfocused document, and `focused`).
      // Each state is read in its real computed appearance, never
      // the placeholder this case used to return without interacting at all.
      const stateStyles = await captureStateVariations(dom, states as InteractionStateName[]);
      return { elementId: id, stateStyles, timestamp: Date.now() };
    }

    case 'getDesignSnapshot': {
      try {
        return designSnapshotOf(elements, payload);
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          designFailureCode(err, 'DESIGN_SNAPSHOT_ERROR')
        );
      }
    }

    case 'getResponsiveSnapshots': {
      try {
        // Read inside the root-width lock, once the capture's turn comes.
        return await responsiveSnapshotsOf(() => registry.getAllElements(), payload);
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          designFailureCode(err, 'RESPONSIVE_SNAPSHOT_ERROR')
        );
      }
    }

    case 'setViewportConstraints': {
      try {
        // Serialized with responsive captures (`core/root-width-lock`), and
        // narrows the root exactly as they do (`specs/design-request`).
        return await viewportConstraintsOf(payload);
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          designFailureCode(err, 'VIEWPORT_CONSTRAINTS_ERROR')
        );
      }
    }

    case 'runDesignAudit': {
      try {
        return designAuditOf(elements, payload, loadedGuideConfig());
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          designFailureCode(err, 'DESIGN_AUDIT_ERROR')
        );
      }
    }

    case 'loadStyleGuide':
      loadedStyleGuide = payload;
      return { success: true, timestamp: Date.now() };

    case 'getStyleGuide':
      return loadedStyleGuide ?? { loaded: false };

    case 'clearStyleGuide':
      loadedStyleGuide = null;
      return { success: true, timestamp: Date.now() };

    // The same functions the server handlers call
    // (specs/style-inference-request.ts), so the two routes answer with one
    // model over either transport, failures included.
    case 'inferStyleGuide': {
      try {
        return inferRegisteredStyleGuide(elements, payload);
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          styleInferenceFailureCode(err, 'STYLE_INFERENCE_ERROR')
        );
      }
    }

    case 'diffDesignTokens': {
      try {
        return diffRegisteredDesignTokens(elements, payload, loadedGuideConfig());
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          styleInferenceFailureCode(err, 'TOKEN_DRIFT_ERROR')
        );
      }
    }

    // The same functions the server handlers call
    // (specs/design-compare-request.ts), failures included.
    case 'compareDesigns': {
      try {
        return compareRegisteredDesigns(elements, payload);
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          designCompareFailureCode(err, 'DESIGN_COMPARE_ERROR')
        );
      }
    }

    case 'styleFingerprint': {
      try {
        return fingerprintRegistered(elements, payload);
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          designCompareFailureCode(err, 'STYLE_FINGERPRINT_ERROR')
        );
      }
    }

    // ======================================================================
    // Quality Evaluation
    // ======================================================================

    // The same functions the server handlers call (specs/quality-request.ts),
    // so `/design/evaluate*` answers with one model over either transport,
    // failures included (see `sharedRouteFailure`).
    case 'evaluateQuality': {
      try {
        return evaluateRegisteredQuality(elements, payload, loadedGuideConfig());
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          qualityFailureCode(err, 'QUALITY_EVALUATION_ERROR')
        );
      }
    }

    case 'getQualityContexts':
      return listContexts();

    // ======================================================================
    // Vision assertions
    // ======================================================================

    // `POST /vision/assert` with no runner: the same function the in-process
    // handlers call (vision/dom-assertions.ts), measuring this page. The relay
    // handler validated the body before queuing it; it is validated again
    // here for a WS client that dispatches the command directly, and a
    // malformed one is answered as a failed command carrying its code.
    case 'visionAssert': {
      try {
        return evaluateVisionAssertions(registry, payload);
      } catch (err) {
        if (err instanceof VisionAssertRequestError) {
          return {
            success: false,
            error: err.message,
            code: mapInternalErrorCode(err.code, err.message),
          };
        }
        throw err;
      }
    }

    case 'saveBaseline': {
      try {
        qualityBaseline = captureQualityBaseline(elements, payload);
        return { saved: true, elementCount: qualityBaseline.elements.length };
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          qualityFailureCode(err, 'SAVE_BASELINE_ERROR')
        );
      }
    }

    case 'diffBaseline': {
      if (!qualityBaseline) {
        return sharedRouteFailure('No baseline saved. Call saveBaseline first.', 'NO_BASELINE');
      }
      try {
        return diffQualityBaseline(qualityBaseline, elements, payload);
      } catch (err) {
        return sharedRouteFailure(
          (err as Error).message,
          qualityFailureCode(err, 'DIFF_BASELINE_ERROR')
        );
      }
    }

    // ======================================================================
    // Forms
    // ======================================================================

    case 'getForms': {
      const forms = Array.from(document.querySelectorAll('form')).map((f, i) => ({
        id: f.id || `form-${i}`,
        action: f.action,
        method: f.method,
        fields: Array.from(f.querySelectorAll('input, select, textarea')).map((inp) => {
          const el = inp as HTMLInputElement;
          // §4.6: this relay `getForms` walks the raw DOM (NOT deduped with the
          // server handler — `find`/`getForms` genuinely diverge) and read
          // `el.value` ungated. Gate the value (VALUE axis — password/boundary)
          // and the name (CONTENT axis — a boundary hides it).
          return {
            name: isContentRedacted(el) ? REDACTED_VALUE : el.name,
            type: el.type,
            value: readScrubbedValue(el) ?? '',
            required: el.required,
            disabled: el.disabled,
            id: el.id,
          };
        }),
      }));
      return { forms, timestamp: Date.now() };
    }

    case 'fillForm': {
      const { formId, fields, triggerValidation } = (payload ?? {}) as Partial<FillFormRequest> & {
        formId?: string;
      };
      if (!fields || typeof fields !== 'object') {
        return sharedRouteFailure('fillForm: `fields` must be an object', 'VALIDATION_ERROR');
      }
      // `form-<n>` is the id getForms and snapshotForms give a form without one.
      const named = formId
        ? (document.getElementById(formId) ??
          Array.from(document.querySelectorAll('form')).find((_f, i) => `form-${i}` === formId))
        : undefined;
      if (formId && !(named instanceof HTMLFormElement)) {
        return sharedRouteFailure(`Form not found: ${formId}`, 'NOT_FOUND');
      }
      const controlsFor = (key: string): Element[] => {
        const byName = (named ?? document.querySelector('form') ?? document).querySelectorAll(
          ['input', 'select', 'textarea']
            .map((tag) => `${tag}[name="${cssStringBody(key)}"]`)
            .join(', ')
        );
        if (byName.length > 0) return Array.from(byName);
        const registered = getElement(key);
        if (isGeometryElement(registered)) return [];
        const el =
          (registered && ownNodeOf(registered)) ?? findElementByIdentifier(key, named ?? document);
        return el && (!named || named.contains(el)) ? [el] : [];
      };

      const results: FillResult['fields'] = {};
      const filledFields: string[] = [];
      for (const [key, value] of Object.entries(fields)) {
        try {
          const controls = controlsFor(key);
          if (controls.length === 0) throw new Error(`Field not found: ${key}`);
          const control = fillControls(controls as Array<HTMLElement | SVGElement>, value);
          let validationError: string | undefined;
          if (
            triggerValidation !== false &&
            'reportValidity' in control &&
            !(control as HTMLInputElement).reportValidity()
          ) {
            validationError = scrubContent(
              (control as HTMLInputElement).validationMessage || 'Validation failed',
              control
            );
          }
          results[key] = { success: true, validationError };
          filledFields.push(key);
        } catch (err) {
          results[key] = { success: false, error: (err as Error).message };
        }
      }
      const failed = Object.entries(results).filter(([, field]) => !field.success);
      const result: FillResult = {
        success: failed.length === 0,
        filledCount: filledFields.length,
        errorCount: failed.length,
        fields: results,
      };
      return {
        ...result,
        filledFields,
        totalFields: Object.keys(fields).length,
        timestamp: Date.now(),
        ...(failed.length > 0
          ? {
              error: `Fields not filled: ${failed.map(([key, f]) => `${key} (${f.error})`).join('; ')}`,
              code: mapInternalErrorCode('COMMAND_FAILED'),
            }
          : {}),
      };
    }

    case 'snapshotForms': {
      const forms = Array.from(document.querySelectorAll('form')).map((f, i) => ({
        id: f.id || `form-${i}`,
        fields: Object.fromEntries(
          snapshotFields(
            Array.from(f.querySelectorAll<FormControl>('input, select, textarea')),
            (el) => nameOutsideBoundary(el) || el.id
          ).map(({ key, element, radioGroup }) => [
            key,
            {
              // §4.6 VALUE axis — same leak class as `getForms` above.
              value:
                radioGroup && !(element as HTMLInputElement).checked && !isContentRedacted(element)
                  ? ''
                  : (readScrubbedValue(element) ?? ''),
              // A radio group's state is the value chosen in it.
              checked: radioGroup ? undefined : (element as HTMLInputElement).checked,
              type: element.type,
            },
          ])
        ),
      }));
      return { forms, timestamp: Date.now() };
    }

    case 'diffForms': {
      const { before, after } = payload as {
        before: { forms: RelayFormSnapshot[] };
        after: { forms: RelayFormSnapshot[] };
      };
      const changes: Array<{ formId: string; field: string; before: unknown; after: unknown }> = [];
      if (before?.forms && after?.forms) {
        for (const bf of before.forms) {
          const af = after.forms.find((f) => f.id === bf.id);
          if (!af) continue;
          for (const [name, bv] of Object.entries(bf.fields)) {
            const av = af.fields[name];
            if (!av) continue;
            if (bv.value !== av.value)
              changes.push({ formId: bf.id, field: name, before: bv.value, after: av.value });
            if (bv.checked !== av.checked)
              changes.push({ formId: bf.id, field: name, before: bv.checked, after: av.checked });
          }
        }
      }
      return { changes, timestamp: Date.now() };
    }

    // ======================================================================
    // Clipboard
    // ======================================================================

    case 'getClipboard':
      try {
        const text = await navigator.clipboard.readText();
        return { text, timestamp: Date.now() };
      } catch {
        return sharedRouteFailure('Clipboard access denied', 'CLIPBOARD_DENIED');
      }

    case 'setClipboard': {
      const { text, html } = payload as { text: string; html?: string };
      try {
        if (html && navigator.clipboard.write) {
          const blob = new Blob([html], { type: 'text/html' });
          const textBlob = new Blob([text], { type: 'text/plain' });
          await navigator.clipboard.write([
            new ClipboardItem({ 'text/html': blob, 'text/plain': textBlob }),
          ]);
        } else {
          await navigator.clipboard.writeText(text);
        }
        return { success: true, timestamp: Date.now() };
      } catch {
        return { success: false, error: 'Clipboard write denied', timestamp: Date.now() };
      }
    }

    // ======================================================================
    // Idle Detection
    // ======================================================================

    case 'getIdleStatus': {
      const detector = await getIdleDetector();
      if (!detector) return noIdleDetector();
      return detector.getStatus();
    }

    case 'getIdleSignalStatus': {
      const detector = await getIdleDetector();
      if (!detector) return noIdleDetector();
      const status = detector.getSignalStatus(payload.signal as string);
      // The direct route's refusal, so both transports agree: an unknown
      // signal is SIGNAL_NOT_FOUND (UB-VALIDATION-ERROR), not a null result.
      if (!status) {
        throw new CommandDispatchError(
          `Signal not found: ${String(payload.signal)}. Available: ${detector.getSignalNames().join(', ')}`,
          'SIGNAL_NOT_FOUND'
        );
      }
      return status;
    }

    // The three idle waits each lease the detector for as long as they run, as
    // `waitAfter` does: a network-source change parks it rather than destroying
    // it under the wait (`loadIdleDetector`).
    case 'waitForIdle': {
      const load = await loadIdleDetector();
      try {
        const detector = load.detector;
        if (!detector) return noIdleDetector();
        return await detector.waitForIdle(payload);
      } finally {
        load.release();
      }
    }

    case 'waitForSignalIdle': {
      const load = await loadIdleDetector();
      try {
        const detector = load.detector;
        if (!detector) return noIdleDetector();
        const { signal, ...opts } = payload;
        if (detector.waitForSignal) return await detector.waitForSignal(signal as string, opts);
        return idleDetectorLacks('waitForSignal', 'the signal is idle');
      } finally {
        load.release();
      }
    }

    case 'waitForTargets': {
      const load = await loadIdleDetector();
      try {
        const detector = load.detector;
        if (!detector) return noIdleDetector();
        const { targets, ...opts } = payload as { targets: unknown[]; [k: string]: unknown };
        // type-boundary: targets is unvalidated wire JSON from the command payload, and waitFor does
        // not validate it: depending on its shape a malformed entry is skipped, reads idle, or rejects
        // the wait. Typing it needs a payload validator (out of scope).
        if (detector.waitFor) return await detector.waitFor(targets as WaitTarget[], opts);
        return idleDetectorLacks('waitFor', 'the targets are idle');
      } finally {
        load.release();
      }
    }

    // ======================================================================
    // Undo/Redo
    // ======================================================================

    case 'getUndoState':
      return (
        g.undoTracker?.getState() ?? {
          canUndo: false,
          canRedo: false,
          undoStack: [],
          redoStack: [],
        }
      );

    // Undo/redo over the relay must answer the same way the in-process
    // handler does (`server/handlers.ts` `executeUndo`/`executeRedo`), which
    // calls the registered tracker and reports `{ executed }`. Both arms serve
    // the SAME route — `POST /control/undo` / `/control/redo` — so a caller
    // reading `data.executed` must not get a boolean from one and `undefined`
    // from the other.
    //
    // Two defects this replaces, both of the "reports success while reaching
    // nothing" shape:
    //  - the tracker was never consulted, so an app that declared `onUndo`
    //    (the documented way to wire undo) never had it called over the relay;
    //  - the fallback keydown was hand-built, so it carried no
    //    `keyCode`/`which`/`code` and any handler written
    //    `if (e.ctrlKey && e.keyCode === 90)` saw 0 and no-opped — the exact
    //    bug `buildKeyboardEventInit` exists to prevent. It was also Ctrl-only
    //    (dead on macOS) and aimed at `document` rather than the focused
    //    element, while the tracker's own fallback is neither.
    // It returned `success: true` unconditionally through all of that.
    case 'executeUndo':
    case 'executeRedo': {
      const isUndo = action === 'executeUndo';

      // 1. The tracker, when one is registered — it honours the app's declared
      //    handler and falls back to its own (correctly built) keystroke.
      const viaTracker = isUndo ? g.undoTracker?.executeUndo?.() : g.undoTracker?.executeRedo?.();
      if (viaTracker !== undefined) {
        return {
          success: viaTracker,
          executed: viaTracker,
          method: 'tracker',
          timestamp: Date.now(),
        };
      }

      // 2. No tracker registered: keep the keystroke fallback, but built by the
      //    ONE shared builder and aimed at the focused element, matching
      //    `UndoTracker.executeUndo`. `document` is the floor when nothing is
      //    focused, so the dispatch still happens rather than silently not.
      const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
      const target: EventTarget = document.activeElement ?? document;
      const event = new KeyboardEvent(
        'keydown',
        buildKeyboardEventInit('z', { ctrl: !isMac, meta: isMac, shift: !isUndo }, 'keydown')
      );
      target.dispatchEvent(event);
      // `executed` mirrors `UndoTracker.executeUndo()`: a trigger was available
      // and dispatched. It is NOT `dispatchEvent`'s return, which is
      // `!defaultPrevented` and so reads FALSE for the handler that actually
      // took the shortcut. That signal is still worth reporting, separately and
      // under its own name.
      return {
        success: true,
        executed: true,
        method: 'keyboard',
        defaultPrevented: event.defaultPrevented,
        timestamp: Date.now(),
      };
    }

    // ======================================================================
    // Element Image Metadata — removed in Phase 2 of the UI Bridge Vision
    // Pipeline (2026-05-13). The legacy `getElementImages` browser-side
    // command was the DOM-img-scan backing for `/control/get-element-images`;
    // both are gone in favor of the runner-direct `/vision/*` routes.
    // ======================================================================

    // ======================================================================
    // Element Assertion
    // ======================================================================

    case 'assert_element': {
      const { elementId, spec } = payload as {
        elementId: string;
        spec: ElementAssertionSpec;
      };

      const el = getElement(elementId);
      if (!el) {
        return {
          passed: false,
          outcome: 'unknown',
          checked: 0,
          passedCount: 0,
          failures: [],
          unknown: [],
          error: 'ELEMENT_NOT_FOUND',
          errorMessage: `Element '${elementId}' not found in registry`,
        };
      }

      // Detect stale elements (in registry but detached from DOM). A geometry
      // row's `element` is the host it is drawn in: an entity whose host has
      // detached is stale with it.
      if (!el.element.isConnected) {
        return {
          passed: false,
          outcome: 'unknown',
          checked: 0,
          passedCount: 0,
          failures: [],
          unknown: [],
          error: 'ELEMENT_STALE',
          errorMessage: `Element '${elementId}' exists in registry but is detached from DOM`,
        };
      }

      const state = el.getState();
      // A geometry element has no node of its own: no text, attribute or
      // class is read off its host canvas.
      const htmlEl = ownNodeOf(el);
      const failures: ElementAssertionFailure[] = [];
      const unknown: ElementAssertionUnknown[] = [];
      let checked = 0;

      // visible — an unmeasured visibility is neither value: the predicate is
      // not evaluated.
      if (spec.visible !== undefined && isVisibilityUnmeasured(state)) {
        unknown.push({ field: 'visible', code: 'hit_test_unmeasurable' });
      } else if (spec.visible !== undefined) {
        checked++;
        if (state.visible !== spec.visible) {
          failures.push({
            field: 'visible',
            expected: spec.visible,
            actual: state.visible,
            kind: 'exact',
          });
        }
      }

      // enabled
      if (spec.enabled !== undefined) {
        checked++;
        if (state.enabled !== spec.enabled) {
          failures.push({
            field: 'enabled',
            expected: spec.enabled,
            actual: state.enabled,
            kind: 'exact',
          });
        }
      }

      // focused
      if (spec.focused !== undefined) {
        checked++;
        if (state.focused !== spec.focused) {
          failures.push({
            field: 'focused',
            expected: spec.focused,
            actual: state.focused,
            kind: 'exact',
          });
        }
      }

      // text (exact match)
      if (spec.text !== undefined) {
        checked++;
        const actualText =
          state.textContent ?? (htmlEl ? readScrubbedText(htmlEl) : undefined) ?? '';
        if (actualText !== spec.text) {
          failures.push({ field: 'text', expected: spec.text, actual: actualText, kind: 'exact' });
        }
      }

      // textContains (substring)
      if (spec.textContains !== undefined) {
        checked++;
        const actualText =
          state.textContent ?? (htmlEl ? readScrubbedText(htmlEl) : undefined) ?? '';
        if (!actualText.includes(spec.textContains)) {
          failures.push({
            field: 'textContains',
            expected: spec.textContains,
            actual: actualText,
            kind: 'contains',
          });
        }
      }

      // textMatches (regex)
      if (spec.textMatches !== undefined) {
        checked++;
        const actualText =
          state.textContent ?? (htmlEl ? readScrubbedText(htmlEl) : undefined) ?? '';
        // Safety: cap pattern length and check for nested quantifiers to prevent ReDoS
        const rawPattern =
          spec.textMatches.length > 500 ? spec.textMatches.slice(0, 500) : spec.textMatches;
        const pattern = hasNestedQuantifiers(rawPattern)
          ? rawPattern.replace(/[+*?{}]/g, '')
          : rawPattern;
        try {
          const re = new RegExp(pattern);
          if (!re.test(actualText)) {
            failures.push({
              field: 'textMatches',
              expected: spec.textMatches,
              actual: actualText,
              kind: 'regex',
            });
          }
        } catch {
          failures.push({
            field: 'textMatches',
            expected: spec.textMatches,
            actual: 'INVALID_REGEX',
            kind: 'error',
          });
        }
      }

      // value
      if (spec.value !== undefined) {
        checked++;
        const actualValue = state.value ?? '';
        if (actualValue !== spec.value) {
          failures.push({
            field: 'value',
            expected: spec.value,
            actual: actualValue,
            kind: 'exact',
          });
        }
      }

      // checked
      if (spec.checked !== undefined) {
        checked++;
        if (state.checked !== spec.checked) {
          failures.push({
            field: 'checked',
            expected: spec.checked,
            actual: state.checked,
            kind: 'exact',
          });
        }
      }

      // attributes — a geometry element has no node, so it carries no
      // attribute: each one is compared against null and fails honestly
      // rather than being skipped as if it had passed.
      if (spec.attributes) {
        for (const [attrName, expectedVal] of Object.entries(spec.attributes)) {
          checked++;
          const actualVal = htmlEl ? htmlEl.getAttribute(attrName) : null;
          if (actualVal !== expectedVal) {
            failures.push({
              field: `attributes.${attrName}`,
              expected: expectedVal,
              actual: actualVal,
              kind: 'exact',
            });
          }
        }
      }

      // classList — a geometry element has no classes (an empty list).
      if (spec.classList) {
        const classes = htmlEl ? Array.from(htmlEl.classList) : [];
        if (spec.classList.has) {
          for (const cls of spec.classList.has) {
            checked++;
            if (!classes.includes(cls)) {
              failures.push({
                field: `classList.has`,
                expected: cls,
                actual: classes.join(' '),
                kind: 'contains',
              });
            }
          }
        }
        if (spec.classList.missing) {
          for (const cls of spec.classList.missing) {
            checked++;
            if (classes.includes(cls)) {
              failures.push({
                field: `classList.missing`,
                expected: `not ${cls}`,
                actual: classes.join(' '),
                kind: 'absent',
              });
            }
          }
        }
      }

      // boundingBox
      if (spec.boundingBox) {
        const bb = spec.boundingBox;
        if (bb.minWidth !== undefined) {
          checked++;
          if (state.rect.width < bb.minWidth) {
            failures.push({
              field: 'boundingBox.minWidth',
              expected: bb.minWidth,
              actual: state.rect.width,
              kind: 'min',
            });
          }
        }
        if (bb.maxWidth !== undefined) {
          checked++;
          if (state.rect.width > bb.maxWidth) {
            failures.push({
              field: 'boundingBox.maxWidth',
              expected: bb.maxWidth,
              actual: state.rect.width,
              kind: 'max',
            });
          }
        }
        if (bb.minHeight !== undefined) {
          checked++;
          if (state.rect.height < bb.minHeight) {
            failures.push({
              field: 'boundingBox.minHeight',
              expected: bb.minHeight,
              actual: state.rect.height,
              kind: 'min',
            });
          }
        }
        if (bb.maxHeight !== undefined) {
          checked++;
          if (state.rect.height > bb.maxHeight) {
            failures.push({
              field: 'boundingBox.maxHeight',
              expected: bb.maxHeight,
              actual: state.rect.height,
              kind: 'max',
            });
          }
        }
      }

      // Build element snapshot for context
      const elementSnapshot = {
        id: el.id,
        visible: state.visible,
        visibilityReason: state.visibilityReason,
        enabled: state.enabled,
        focused: state.focused,
        textContent: state.textContent,
        value: state.value,
        checked: state.checked,
        rect: state.rect,
      };

      const outcome: AssertionOutcome =
        failures.length > 0 ? 'failed' : unknown.length > 0 ? 'unknown' : 'passed';
      const result: ElementAssertionResult = {
        passed: outcome === 'passed',
        outcome,
        checked,
        passedCount: checked - failures.length,
        failures,
        unknown,
        elementSnapshot,
      };
      return result;
    }

    // ======================================================================
    // Stable Element References
    // ======================================================================

    case 'resolve_stable_ref': {
      const { stableRef, includeAlternates } = payload as {
        stableRef: StableElementRef;
        includeAlternates?: boolean;
      };
      const resolved = resolveStableRef(stableRef, {
        includeAlternates: includeAlternates === true,
      });
      // `resolution` carries which of the four strategies won and how stable
      // that class of evidence is — an exact registry hit and a semantic-path
      // guess used to be indistinguishable on this channel. Ranked alternates
      // are opt-in per call (`includeAlternates`), never a config setting.
      return {
        resolved: !!resolved,
        elementId: resolved?.element.id ?? null,
        resolution: resolved?.resolution,
        timestamp: Date.now(),
      };
    }

    // ======================================================================
    // Tab management
    // ======================================================================

    case 'tabActivate': {
      try {
        window.focus();
      } catch {
        /* ignore */
      }
      return { success: true, focused: document.hasFocus(), timestamp: Date.now() };
    }

    case 'tabClose': {
      try {
        window.close();
      } catch {
        /* ignore — only works for script-opened tabs */
      }
      return { success: true, timestamp: Date.now() };
    }

    // ======================================================================
    // Fallback
    // ======================================================================

    default:
      throw new CommandDispatchError(`Unknown command action: ${action}`, 'UNSUPPORTED_ACTION');
  }
}
