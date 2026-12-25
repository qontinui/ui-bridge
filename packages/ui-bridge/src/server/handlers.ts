/**
 * UI Bridge Server Handlers
 *
 * Factory function to create handler implementations for all UI Bridge endpoints.
 */

import type {
  UIBridgeServerHandlers,
  APIResponse,
  RenderLogQuery,
  BrowserEventsResponse,
  CapabilitiesResponse,
  WaitForElementByConditionRequest,
  WaitForElementByConditionResponse,
  WaitForRouteChangeRequest,
  WaitForRouteChangeResponse,
  WaitForElementRequest,
  WaitForElementSuccessResponse,
  ControlBatchRequest,
  ControlBatchResponse,
  StateSummary,
  ElementExpectRequest,
  ElementExpectResponse,
  SpawnHeadlessRequest,
  SpawnHeadlessResponse,
  RunnerWindowsList,
  ElementStateQuery,
  HandlerContext,
  ComponentCaptureResponse,
  ComponentCaptureQuery,
} from './types';
import { EMPTY_WAIT_PREDICATE_MESSAGE, predicateNamesAField } from '../core/wait-predicate';
import type {
  ActionExecutor,
  ControlActionRequest,
  ControlActionResponse,
  ComponentActionRequest,
  ComponentActionResponse,
  ComponentActionInvokeOptions,
  ElementActionInvokeOptions,
  ControlSnapshot,
  DiscoveredElement,
  FindRequest,
  FindResponse,
  WorkflowRunResponse,
  PageNavigateRequest,
  PageNavigationResponse,
  FillFormRequest,
  ActionChanges,
  ElementFieldChange,
  EffectRecordEntry,
  ComponentActionPredictRequest,
  ComponentActionPredictResponse,
} from '../control';
import {
  applyCanonicalFindFilter,
  isFindRefusalError,
  reportedState,
  rowFamiliesFor,
  type CanonicalFindContext,
  type FindFilterableElement,
} from '../core/find-filter';
import {
  isProjectionRequestError,
  liveElementOf,
  parseProjectionRequest,
  projectElement,
  type ElementProjectionRequest,
} from '../core/element-projection';
import { isPageSentinelId, pageSentinelState, resolvePageSentinel } from '../core/page-sentinel';
import { diagnoseSnapshotPageHealth } from './page-health';
import {
  type RunnerRunPayload,
  runnerRunStatus,
  runnerRunVerdict,
  startedRunVerdict,
} from '../control/runner-run-verdict';
import { buildVisibilityReport, countLaidOutUnmeasured } from './visibility-report';
import {
  scanDOMForInteractiveElements,
  scanDOMForInteractiveElementsWithRefs,
} from './dom-fallback';
import { materializeElements, materializeSelectorMatch } from './materialize-elements';
import {
  matchesElementSelector,
  selectorTypeMatches,
  type MatchableElement,
} from './selector-match';
import { buildComponentNotFoundError } from './component-not-found';
import { describeInnerFailure } from './inner-failure';
import {
  CAPTURE_STOPPED,
  createInstrumentUnavailable,
  fromCapture,
  isRecording,
  noCapture,
  noActionHistory,
  noRenderLog,
  noteUnavailable,
} from '../core/instrument-unavailable';
import { selectRenderLogEntries } from '../render-log/select-entries';
import { readRenderLog, type RenderLogSource } from '../render-log/source';
import type { MetricsCollector } from '../debug/metrics';
import {
  CONSOLE_ERRORS_QUERY_TYPES,
  ERROR_SNAPSHOTS_QUERY_TYPES,
  RENDER_LOG_QUERY_TYPES,
  typedQuery,
} from '../core/query-values';
import {
  MAX_BATCH_TOTAL_WAIT_MS,
  readControlBatchRequest,
  runControlBatch,
} from '../control/control-batch';
import { elementActionParams } from '../control/element-action-params';
import {
  readValuePrimitive,
  findByTextPrimitive,
  clickByTextPrimitive,
  clickBySelectorPrimitive,
  typeIntoPrimitive,
  sendKeysToPagePrimitive,
  type ReadValueResult,
  type SendKeysToPageResult,
} from './page-primitives';
import type { NavigationAdapter } from '../navigation/navigation-adapter';
import {
  getRoutesCommand,
  isNavigationFailure,
  navigateByAdapterCommand,
  navigationRefusal,
  type NavigatedAnswer,
  type NavigationSlots,
  type RoutesAnswer,
} from '../react/navigation-commands';
import {
  checkNavigationUrl,
  isBareRouteName,
  navigationPathForm,
  parserNormalized,
  softNavigationPath,
} from '../core/navigation-url';
import { recordingActionExecutor } from '../core/element-action-events';
import {
  extractReactState,
  geometryNoReactInternals,
  noReactInternals,
} from '../control/extract-react-state';
import { buildSdkDiagnostics, type SdkDiagnostics } from '../core/sdk-diagnostics';
import {
  elementHistoryCommand,
  isHistoryCommandFailure,
  recentEffectsCommand,
  type HistoryCommandFailure,
} from '../react/history-commands';
import {
  captureComponent,
  componentCaptureRefusalEnvelope,
  wantsCaptureProps,
  type ComponentCaptureResult,
} from '../control/component-capture';
import { computeVisibleText, isInteractionBlocked, readInteractionBlockers } from '../core/a11y';
import { queryByNonRoleOrRole } from '../core/interactive';
import { isVisibilityUnmeasured, readElementVisibility } from '../core/element-state';
import {
  VISIBILITY_UNMEASURED_TIMEOUT,
  visibleWaitTimeoutReason,
  type WaitForElementTimeoutResponse,
} from '../core/visible-wait-timeout';
import {
  MAX_ACTION_WAIT_TIMEOUT_MS,
  getClickVisibilityReason,
  readWaitOptions,
} from '../control/action-wait';
import {
  componentWaitAfterRefusalResponse,
  readWaitAfter,
  waitAfterRefusal,
  type WaitAfterRefusal,
} from '../control/wait-after';
import {
  geometryNoNodeMessage,
  isGeometryElement,
  isGeometryRow,
  type GeometryRegisteredElement,
} from '../core/geometry-element';
import { geometryElementArm } from '../control/element-arms';
import { isDomElement } from '../core/dom-node';
import { isContentRedacted, scrubContent, readScrubbedText } from '../core/redaction';
import type { ActionActuation, ElementState } from '../core/types';
import type { RenderLogEntry } from '../render-log';
import type { ActionFailureDetails, FillResult } from '../core';
import type { DiagnosticCatalogEntry, UiBridgeErrorCode } from '../diagnostics';
import {
  codeOfThrown,
  diagnosticCatalog,
  getRecoverySuggestions,
  mapInternalErrorCode,
} from '../diagnostics';
import { diagnosticCodeResponse } from './diagnostic-code';
import type {
  SearchCriteria,
  SearchResponse,
  NLActionRequest,
  NLActionResponse,
  AssertionRequest,
  AssertionResult,
  BatchAssertionRequest,
  BatchAssertionResult,
  SemanticSnapshot,
  SemanticContribution,
  SemanticDiff,
  SemanticSearchCriteria,
  SemanticSearchResponse,
  AIDiscoveredElement,
  Intent,
  IntentSearchResponse,
  IntentExecutionResult,
  RecoveryAttemptRequest,
  RecoveryAttemptResult,
  ParsedAction,
  PageDataMap,
  PageRegionMap,
  StructuredDataExtraction,
  CrossAppComparisonReport,
  ComponentInfo,
  ActionWithDiffRequest,
  ActionDiffResult,
  CategorizedDiff,
  ChangeBufferDrainResult,
  SnapshotBookmark,
  ChangePredicate,
  WaitForChangeOptions,
  FormsResponse,
  StructuredChangeAnalysis,
  FormSnapshot,
  FormDiff,
  FindResult,
  FindContext,
  DiffReadDeps,
  DiffReadResult,
  ScreenAnalysis,
} from '../ai';
import {
  isAssertionRequestError,
  normalizeAssertion,
  normalizeAssertionBatch,
} from '../ai/nl-assertion-parser';
import { find } from '../ai/find';
import { buildScreenAnalysis } from '../ai/screen-analysis';
import { isSemanticSearchRequestError, runSemanticSearch } from '../ai/semantic-search';
import { stateSourceFromRegistry, type StateRegistryLike } from '../ai/timeline-recorder';
import { captureFormSnapshot, diffFormSnapshots } from '../ai/form-diff';
import { discoverForms } from '../ai/form-discovery';
import type { FormDiscoveryElement } from '../ai/form-discovery';
import type {
  UIState,
  UIStateGroup,
  UITransition,
  PathResult,
  TransitionResult,
  NavigationResult,
  StateSnapshot,
  ElementHistoryOptions,
  ElementLogEntry,
} from '../core';
import {
  SearchEngine,
  NLActionExecutor,
  AssertionExecutor,
  SemanticSnapshotManager,
  createSemanticDiffDoor,
  semanticDiffRefusal,
  categorizeLastDiffRead,
  scopedDiffRead,
  summarizeDiffRead,
  structuredChangesRead,
  registeredIdsInScope,
  ChangeTracker,
  ChangeTrackerRequestError,
  mergeNLActionWithDiff,
  generatePageSummary,
  extractPageData,
  segmentPageRegions,
  extractStructuredData,
  generateComparisonReport,
  captureStateVariations,
  parseNLInstruction,
} from '../ai';
import { invalidStatesMessage } from '../ai/interaction-states';
import type { InteractionStateName, StateStyles } from '../core/types';
import type { NavigationTracker } from '../navigation';
import type { ShortcutTracker } from '../shortcuts';
import type { ModalDetector } from '../modal';
import type { SnapshotModalContext } from '../modal/types';
import type { ToastCapture } from '../toast';
import type { RelationshipTracker } from '../relationships';
import type { DragDropDetector } from '../drag-drop';
import type { UndoTracker } from '../undo';
import type { StyleGuideConfig } from '../specs/style-types';
import {
  designAuditOf,
  designFailureCode,
  designSnapshotOf,
  elementStylesOf,
  responsiveSnapshotsOf,
  viewportConstraintsOf,
  type DesignAuditRequest,
  type ElementStylesResponse,
  type DesignAuditResponse,
  type DesignSnapshotRequest,
  type DesignSnapshotResponse,
  type ResponsiveSnapshotsRequest,
  type ResponsiveSnapshotsResponse,
  type ViewportConstraintsResponse,
} from '../specs/design-request';
import type {
  QualityEvaluationReport,
  SnapshotDiffReport,
  SnapshotBaseline,
  EvaluateRequest,
} from '../specs/quality-types';
import { listContexts } from '../specs/quality-contexts';
import { componentActionInvocation } from './component-action-invocation';
import {
  captureQualityBaseline,
  diffQualityBaseline,
  evaluateRegisteredQuality,
  qualityFailureCode,
  type QualityBaselineRequest,
  type QualityDiffRequest,
} from '../specs/quality-request';
import {
  diffRegisteredDesignTokens,
  inferRegisteredStyleGuide,
  styleInferenceFailureCode,
} from '../specs/style-inference-request';
import { compareRegisteredDesigns, fingerprintRegistered } from '../specs/design-compare-request';
import { designCompareFailureCode } from '../specs/design-snapshot';
import { getGlobalSpecStore } from '../specs/store';
import type { ElementAnnotation, AnnotationConfig, AnnotationCoverage } from '../annotations';
import { AnnotationStore, getGlobalAnnotationStore } from '../annotations';
import type {
  CapturedError,
  AnyCapturedEvent,
  BrowserEventType,
} from '../debug/browser-capture-types';
import { deduplicateEvents, extractSourceLocation } from '../debug/error-fingerprint';
import { classifyEvent, filterBySeverity, type ErrorSeverity } from '../debug/error-severity';
import { TimelineBuffer } from '../debug/error-timeline';
import type { TimelineEntry } from '../debug/error-timeline';
import { computeHealthReport } from '../debug/health-score';
import type { HealthReport } from '../debug/health-score';
import { ErrorSessionManager } from '../debug/error-session';
import type { ErrorSessionSummary, BaselineComparison } from '../debug/error-session';
import { NetworkChainTracker } from '../debug/network-chain';
import type { NetworkChain } from '../debug/network-chain';
import { ErrorSnapshotBuffer } from '../debug/error-snapshot';
import type { ErrorSnapshot } from '../debug/error-snapshot';
import { BrowserEventStream } from '../debug/ws-streaming';
import { CompositeIdleDetector, DOMSettlingDetector, type IdleSignalSource } from '../idle';
import type { CompositeIdleConfig } from '../idle';
import { NetworkRequestTracker } from '../network';
import type { NetworkRequestFilter, NetworkRequestStatus, NetworkTrackerConfig } from '../network';
import { ChangeObserver } from '../core/change-observer';
import type { BridgeEvent } from '../core';
import { findElements } from '../core/find';
import type { ElementQuery } from '../core/find';
// The identity fold, stamped onto find/discover payloads so an off-process
// driver can read `mountEvidence` instead of guessing what its own fold saw.
import { computeSnapshotSignature } from '../core/snapshot-signature';
import {
  pollWaitForElement,
  snapshotFromRegisteredElement,
  type WaitForElementState,
  WAIT_FOR_ELEMENT_STATES,
  type ElementSnapshot,
} from '../ai/wait-for-element';
import type { RegisteredElement } from '../core/types';
import type { VisionAssertResponse, VisionCaptureRequest, VisionRawRequest } from '../vision/wire';
import { evaluateVisionAssertions } from '../vision/dom-assertions';
import { VisionAssertRequestError } from '../vision/assertion-request';
import { pageViewportContext } from '../control/page-scroll-container';
import { sdkDispatch } from '../core/sdk-dispatch';
import { gatedPrimaryClick } from '../control/gated-click';

/**
 * Minimal structural type for the optional `@qontinui/ui-bridge-headless`
 * peer, covering only the `launchHeadlessTab` surface the spawn-headless
 * handler uses. Declared locally (rather than via
 * `typeof import('@qontinui/ui-bridge-headless')`) so the engine's .d.ts
 * rollup does NOT have to resolve the optional peer's compiled declarations
 * at build time — that resolution fails (TS2307) whenever headless hasn't
 * been built yet, coupling the engine's declaration build to a sibling
 * workspace's build order. The peer is optional and the import is dynamic +
 * caught, so the engine's emitted types stay self-contained.
 */
interface HeadlessLauncherModule {
  launchHeadlessTab(options: {
    url: string;
    headless?: boolean;
    waitForUiBridgeMs?: number;
    viewportWidth?: number;
    viewportHeight?: number;
  }): Promise<{
    close(): Promise<void>;
    finalUrl: string;
    uiBridgeRegistered: boolean;
    tabId: string | null;
  }>;
}

// The canonical row materializer lives in its own module so the relay
// (`react/commandHandlers.ts`) builds rows through it without loading this file.
export { materializeElements, materializeSelectorMatch } from './materialize-elements';

/**
 * The semantic snapshot manager option that reads `registry`'s semantic
 * contributors, or none when the registry has no such method.
 */
function contributionsOf(registry: RegistryLike): {
  contributionSource?: () => Record<string, SemanticContribution> | undefined;
} {
  return typeof registry.getSemanticContributions === 'function'
    ? { contributionSource: () => registry.getSemanticContributions?.() }
    : {};
}

/**
 * The port of the runner whose workflow engine `runWorkflow` and
 * `getWorkflowStatus` proxy to: `QONTINUI_PORT`, else 9876. Read per call, so
 * a host that sets it after import is honoured.
 */
function workflowRunnerPort(): string {
  const configured = typeof process === 'undefined' ? undefined : process.env?.QONTINUI_PORT;
  return configured || '9876';
}

/** A run as the runner's workflow API reports it. */
interface RunnerRun extends RunnerRunPayload {
  task_run_id?: string;
  execution_id?: string;
  workflow_id?: string;
  workflowId?: string;
  steps?: WorkflowRunResponse['steps'];
  total_steps?: number;
  totalSteps?: number;
  current_step?: number;
  currentStep?: number;
  created_at?: string;
  completed_at?: string;
  duration_ms?: number;
  durationMs?: number;
  error?: string;
}

/** The runner's JSON answer (a run, bare or under `data`), or why there is none. */
type RunnerAnswer =
  | { ok: true; body: RunnerRun & { data?: RunnerRun } }
  | { ok: false; error: string; code: 'RUNNER_UNAVAILABLE' | 'RUNNER_ERROR' | 'NOT_FOUND' };

/**
 * Call the runner's workflow API. A runner that cannot be reached and one that
 * answers a failure are different faults with different remedies, so each
 * keeps its own code, and a body that is not JSON is quoted, never parsed into
 * a syntax error. An id the runner does not hold is the caller's to fix, not a
 * runner fault: `NOT_FOUND`, for a 404 and for the `null` its `/task-runs/:id`
 * answers with a 200.
 */
async function callWorkflowRunner(path: string, init?: RequestInit): Promise<RunnerAnswer> {
  const base = `http://127.0.0.1:${workflowRunnerPort()}`;
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${base}${path}`, init);
    text = await response.text();
  } catch (err) {
    return {
      ok: false,
      error: `Failed to reach runner at ${base}: ${(err as Error).message}`,
      code: 'RUNNER_UNAVAILABLE',
    };
  }
  let record: (RunnerRun & { data?: RunnerRun }) | undefined;
  try {
    const body = JSON.parse(text);
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) record = body;
  } catch {
    // Not JSON: `text` is quoted below.
  }
  if (response.ok && record) return { ok: true, body: record };
  if (response.ok && text.trim() === 'null') {
    return { ok: false, error: `Runner holds nothing at ${path}`, code: 'NOT_FOUND' };
  }
  const said = typeof record?.error === 'string' && record.error ? record.error : text;
  return {
    ok: false,
    error: response.ok
      ? `Runner answered ${response.status} with a body that is not a JSON object: ${said}`
      : `Runner returned ${response.status}: ${said}`,
    code: response.status === 404 ? 'NOT_FOUND' : 'RUNNER_ERROR',
  };
}

/**
 * Registry interface - minimal contract for handler usage
 */
export interface RegistryLike {
  getAllElements(): unknown[];
  getElement(id: string): unknown | undefined;
  getAllComponents(): unknown[];
  getComponent(id: string): unknown | undefined;
  getComponentState?(id: string): {
    state: Record<string, unknown>;
    computed: Record<string, unknown>;
    timestamp: number;
  } | null;
  createSnapshot(): ControlSnapshot;
  /**
   * Tracked modal stack, for `/control/visibility`'s expected-overlay
   * classification. Optional: a registry that does not implement it — or one
   * with no `modalDetector` enricher — yields `undefined`, which the report
   * surfaces as `expectedOverlayDetection: 'unavailable'` rather than
   * silently claiming no overlay was expected.
   */
  getModalContext?(): SnapshotModalContext | undefined;
  /**
   * Registered idle signals (`UIBridgeRegistry.registerIdleSignal`), which
   * the handlers' idle detector follows. Optional: a registry without them
   * contributes no signal.
   */
  getIdleSignals?: IdleSignalSource['getIdleSignals'];
  onIdleSignalsChanged?: IdleSignalSource['onIdleSignalsChanged'];
  /**
   * The registry's semantic contributions
   * (`UIBridgeRegistry.getSemanticContributions`), which `GET /ai/snapshot`
   * carries and `GET /ai/diff` compares. Optional: a registry without them
   * contributes nothing. It must answer a fresh record on each call (each
   * contribution and its `facts` included), never one it keeps and hands out
   * again, because the `/ai/diff` door records what it returns
   * (`createSemanticDiffDoor`'s `contributionSource`).
   */
  getSemanticContributions?(): Record<string, SemanticContribution> | undefined;
  getRenderLog?(): RenderLogEntry[];
  clearRenderLog?(): void;
  captureSnapshot?(): unknown;
  findElements?(request?: unknown): unknown[];
  getAllWorkflows?(): unknown[];
  getWorkflow?(id: string): unknown;
  getActionHistory?(): unknown[];
  getMetrics?(): unknown;
  highlightElement?(id: string): void;
  getElementTree?(): unknown;

  // State management
  getStates?(): UIState[];
  getState?(id: string): UIState | undefined;
  /**
   * The active states, as ids (what `UIBridgeRegistry.getActiveStates`
   * answers) or as whole states. The handlers normalize either form.
   */
  getActiveStates?(): ReadonlyArray<string | UIState>;
  activateState?(id: string): void;
  deactivateState?(id: string): void;
  getStateGroups?(): UIStateGroup[];
  activateStateGroup?(id: string): void;
  deactivateStateGroup?(id: string): void;
  getTransitions?(): UITransition[];
  /**
   * A bare boolean (what `UIBridgeRegistry.canExecuteTransition` answers) or
   * the verdict with its reason. The handler normalizes either form.
   */
  canExecuteTransition?(id: string): boolean | { canExecute: boolean; reason?: string };
  executeTransition?(id: string): Promise<TransitionResult>;
  findPath?(targetStates: string[]): PathResult;
  navigateTo?(targetStates: string[]): Promise<NavigationResult>;
  getStateSnapshot?(): StateSnapshot;

  // Element event log
  getElementHistory?(elementId: string, options?: ElementHistoryOptions): ElementLogEntry[];
  /** `false` when the registry keeps no element event log (`react/history-commands.ts`). */
  hasElementHistory?(): boolean;

  /** Emit a bridge event (the element-action events, `../core/element-action-events.ts`). */
  dispatchEvent?<T>(type: import('../core').BridgeEventType, data: T): void;

  // Event subscription (for push-based change observation)
  on?<T = unknown>(
    type: import('../core').BridgeEventType,
    listener: (event: import('../core').BridgeEvent<T>) => void
  ): () => void;
}

/**
 * Action executor interface - minimal contract for handler usage
 */
export interface ActionExecutorLike {
  /**
   * The request is the WHOLE {@link ControlActionRequest}, deliberately not a
   * narrowed `{ action, params, waitOptions }` literal. A narrowed parameter
   * type here is what let the handler above forward a hand-written field list
   * and still type-check, silently dropping every request option added since
   * that list was written. Widen this, and the handler's pass-through, together
   * — never one without the other.
   *
   * `options.waitAfterDeadline` is the wire door's deadline for the wait after
   * the action (`control/wait-after.ts`): in-process only, never read off the
   * request. A host executor that ignores it keeps the per-field cap.
   */
  executeAction(
    elementId: string,
    request: ControlActionRequest,
    options?: ElementActionInvokeOptions
  ): Promise<unknown>;
  /**
   * The WHOLE {@link ComponentActionRequest}, for the reason given on
   * `executeAction` above. A narrowed literal here used to be a hand-written
   * copy of the request's fields, which the handlers below forwarded one by
   * one. That is how `timeoutMs`, and later `verifyEffect` and `requestId`,
   * went missing for every HTTP and WebSocket caller. The executor validates
   * each request field it reads, the wait fields among them
   * (`control/wait-after.ts`). `options.waitAfterDeadline` is as on
   * `executeAction`.
   */
  executeComponentAction(
    componentId: string,
    request: ComponentActionRequest,
    options?: ComponentActionInvokeOptions
  ): Promise<unknown>;
  /**
   * The node an element action on `elementId` would act on, resolved by the
   * chain `executeAction` uses but as a read-only probe (no CTR self-healing,
   * no cache writes, no events), or `null`. Optional: a host executor without
   * it gets the registry node (while connected) where this is consulted (the
   * wait-for-element `clickable` condition, which polls).
   */
  probeActionTarget?(elementId: string): HTMLElement | SVGElement | null;
  /**
   * Phase 6 — the predict route's executor arm.
   *
   * **Optional on purpose, and the absence is reported rather than defaulted.**
   * `ActionExecutorLike` is the structural contract a host supplies; several
   * hosts (the Next.js server-side stub, every test double) implement only the
   * two invocation methods. Making this required would break them, and making
   * the handler synthesize a `predicted: null` answer when it is missing would
   * be far worse: the caller cannot distinguish "this executor cannot predict"
   * from "nobody described this action", and the second reads as a coverage gap
   * rather than a wiring gap. The handler answers a canonical
   * `UB-UNSUPPORTED-ACTION` error envelope instead, naming the host
   * [policy: unknown-must-not-render-as-a-default].
   */
  predictComponentAction?(
    componentId: string,
    actionId: string,
    request?: ComponentActionPredictRequest
  ): Promise<ComponentActionPredictResponse>;
  fillForm?(request: FillFormRequest): Promise<FillResult>;
}

/**
 * Request-level keys on a predict body that are NOT action params.
 *
 * The predict route accepts both the wrapped shape (`{"params":{…}}`) and the
 * bare shape an action's `paramSchema` advertises (`{"layoutId":"single"}`) —
 * parity with the invocation route's flat-format handling in
 * `relay-handlers.ts`. Without this list, `{"requestId":"abc"}` would arrive at
 * `signature.predicts` as a *parameter* named `requestId`, and a signature that
 * branches on its param bag would be asked to predict for a bag the caller
 * never intended to invoke with.
 *
 * `tabId` / `targetTabId` / `__callerUserId` are adapter-spliced routing
 * fields (see `server/express.ts` and `server/nextjs.ts`), never params.
 */
const PREDICT_REQUEST_LEVEL_KEYS = new Set([
  'params',
  'requestId',
  'tabId',
  'targetTabId',
  '__callerUserId',
]);

/**
 * Normalize a predict body into `{ params, requestId }`.
 *
 * An explicit `params` object wins over flat top-level keys on collision — the
 * caller that spelled it out meant it.
 */
export function normalizePredictBody(
  body: (ComponentActionPredictRequest & Record<string, unknown>) | undefined
): ComponentActionPredictRequest {
  if (!body) return {};
  const explicit = body.params;
  const flat = Object.fromEntries(
    Object.entries(body).filter(([k]) => !PREDICT_REQUEST_LEVEL_KEYS.has(k))
  );
  const params = { ...flat, ...(explicit ?? {}) };
  return {
    // An empty bag is passed as `undefined`, not `{}` — `ActionParams.params`
    // is optional and a signature that tests `params === undefined` must see
    // the same thing an in-process caller passing nothing would produce.
    params: Object.keys(params).length > 0 ? params : undefined,
    requestId: typeof body.requestId === 'string' ? body.requestId : undefined,
  };
}

/**
 * Console capture interface — minimal contract for handler usage
 * @deprecated Use BrowserEventCaptureLike instead
 */
export interface ConsoleCapturelike {
  getConsoleSince(ts: number): CapturedError[];
  getConsoleRecent(n?: number): CapturedError[];
  clear(): void;
}

/**
 * Browser event capture interface — full contract for handler usage.
 * Extends the legacy ConsoleCapturelike with full event query methods.
 */
export interface BrowserEventCaptureLike extends ConsoleCapturelike {
  getSince(ts: number): AnyCapturedEvent[];
  getRecent(n?: number): AnyCapturedEvent[];
  getByType(type: BrowserEventType): AnyCapturedEvent[];
  getFrameworkOverlays?(): import('../debug/captures/framework-overlays').DetectedErrorOverlay[];
  /**
   * Receive every captured event without taking the capture's single
   * `setOnEvent` slot (`BrowserEventCapture.subscribe`). `createHandlers`
   * feeds its error sessions, snapshots and event stream ONLY through this:
   * a capture without it is not claimed as a feed.
   */
  subscribe?(cb: (event: AnyCapturedEvent) => void): () => void;
}

/**
 * Structural read-view over a registry/DOM element used by the design-review
 * glue. All optional; covers the union of fields those
 * handlers read off a `RegisteredElement` (which exposes `.element` /
 * `.getState()`) or a snapshot/DOM-fallback element. Glue-only; not a wire type.
 */
interface RegistryElementView {
  id: string;
  type?: string;
  label?: string;
  tagName?: string;
  role?: string;
  accessibleName?: string;
  placeholder?: string;
  title?: string;
  actions?: string[];
  state?: { textContent?: string } & Record<string, unknown>;
  element?: unknown;
  getState?: () => ({ textContent?: string } & Record<string, unknown>) | undefined;
}

/**
 * Configuration for creating handlers
 */
export interface CreateHandlersConfig {
  /** Optional render log path */
  renderLogPath?: string;
  /**
   * The render log that `GET /render-log`, `DELETE /render-log` and
   * `POST /render-log/snapshot` serve: a `RenderLogManager` you start and stop
   * yourself. When it is given, the registry's `getRenderLog`,
   * `clearRenderLog` and `captureSnapshot` are not used for these routes.
   * With neither, they refuse with `RENDER_LOG_UNAVAILABLE`.
   */
  renderLog?: RenderLogSource;
  /**
   * The metrics collector that `GET /debug/action-history` and
   * `GET /debug/metrics` serve: a `MetricsCollector` you feed from the
   * registry's `action:completed` and `action:failed` events. When it is given,
   * the registry's `getActionHistory` and `getMetrics` are not used. With no
   * history from either, the action history refuses with
   * `METRICS_UNAVAILABLE`.
   */
  metrics?: Pick<MetricsCollector, 'getHistory' | 'getMetrics'>;
  /** Verbose logging */
  verbose?: boolean;
  /** Optional annotation store (defaults to global singleton) */
  annotationStore?: AnnotationStore;
  /**
   * Browser event capture instance for error/event monitoring.
   * Accepts either the full BrowserEventCaptureLike or the legacy ConsoleCapturelike.
   *
   * When it has `subscribe` (`BrowserEventCapture` does), `createHandlers`
   * subscribes to it to feed the error-session manager, the snapshot buffer
   * and the browser event stream. A subscription is one of many: no write to
   * the capture's `setOnEvent` slot (the provider's `onBrowserEvent` prop,
   * written on every mount and cleared on unmount) displaces it, so the
   * handlers own no slot and assume nothing about who else listens. One
   * handlers instance feeds from a capture at a time: a later `createHandlers`
   * on the same capture takes the feed, after which this instance's error
   * session, snapshot and error report reads refuse (`UB-OBS-PRODUCER-NOT-RUN`,
   * naming the displacement) and its `subscribeBrowserEvents` listeners stop
   * receiving events. A capture without `subscribe` feeds none of those
   * stores, and their reads refuse as UNKNOWN rather than answer from a feed
   * nobody guarantees.
   */
  consoleCapture?: BrowserEventCaptureLike | ConsoleCapturelike;
  /**
   * Navigation tracker instance for page/route awareness in snapshots.
   * @deprecated For snapshot enrichment, the registry's `setEnrichers({ navigationTracker })`
   * is now the source of truth — `<UIBridgeProvider>` wires it automatically.
   * This field is retained only because some callers still pass it, and because
   * `modalDetector` / `undoTracker` etc. remain required for non-snapshot paths.
   */
  navigationTracker?: NavigationTracker;
  /**
   * Shortcut tracker instance for keyboard shortcut discovery in snapshots.
   * @deprecated For snapshot enrichment, the registry's `setEnrichers({ shortcutTracker })`
   * is now the source of truth.
   */
  shortcutTracker?: ShortcutTracker;
  /**
   * Modal detector instance for modal/dialog stack detection in snapshots.
   * @deprecated For snapshot enrichment, the registry's `setEnrichers({ modalDetector })`
   * is now the source of truth. Still consumed by non-snapshot code paths
   * (e.g. action-executor modal scoping).
   */
  modalDetector?: ModalDetector;
  /**
   * Toast capture instance for toast/notification detection in snapshots.
   * @deprecated For snapshot enrichment, the registry's `setEnrichers({ toastCapture })`
   * is now the source of truth.
   */
  toastCapture?: ToastCapture;
  /**
   * Relationship tracker instance for element relationship hints in snapshots.
   * @deprecated For snapshot enrichment, the registry's `setEnrichers({ relationshipTracker })`
   * is now the source of truth.
   */
  relationshipTracker?: RelationshipTracker;
  /**
   * Drag-drop detector instance for drag source and drop zone discovery in snapshots.
   * @deprecated For snapshot enrichment, the registry's `setEnrichers({ dragDropDetector })`
   * is now the source of truth.
   */
  dragDropDetector?: DragDropDetector;
  /**
   * Undo tracker instance for undo/redo awareness in snapshots.
   * @deprecated For snapshot enrichment, the registry's `setEnrichers({ undoTracker })`
   * is now the source of truth. Still REQUIRED for non-snapshot paths:
   * `recordAction` (action history) and `/control/undo` / `/control/redo`.
   */
  undoTracker?: UndoTracker;
  /** Spec store instance for serving loaded specs (defaults to global singleton) */
  specStore?: import('../specs/store').SpecStore;
  /** Idle detection configuration. Set to false to disable. */
  idleDetection?: CompositeIdleConfig | false;
  /**
   * Callback for idle detection events (app:busy, network:idle, etc.).
   * Wire this to UIBridgeWSHandler.broadcastEvent() to push idle events to WebSocket clients.
   */
  onIdleEvent?: (event: import('../core').BridgeEvent) => void;
  /**
   * Callback for browser error/warning events.
   * Wire this to UIBridgeWSHandler.broadcastEvent() to push error events to WebSocket clients.
   * Events are classified by severity before being emitted.
   */
  onBrowserEvent?: (event: import('../core').BridgeEvent) => void;
  /**
   * Network request monitoring configuration.
   * Set to `false` to disable, or provide a `NetworkTrackerConfig` object.
   * Defaults to enabled with default settings.
   */
  networkMonitoring?: NetworkTrackerConfig | false;
  /**
   * Callback for push-based change observation events (snapshot:changed).
   * Wire this to SSEManager.broadcast() and/or UIBridgeWSHandler.broadcastEvent()
   * to push change events to connected clients.
   */
  onChangeEvent?: (event: BridgeEvent) => void;
  /**
   * Navigation adapter for app-agnostic page navigation.
   * If not provided, falls back to window.location navigation.
   */
  navigationAdapter?: NavigationAdapter;
  /**
   * Phase 4.1 (plan 2026-05-03) — enable POST /control/sdk/spawn-headless.
   *
   * When `true`, the spawn-headless handler dynamically imports
   * `@qontinui/ui-bridge-headless` (an optional peer) and launches a real
   * Chromium tab. When omitted/`false`, the route exists but returns 503.
   *
   * Precedence (highest first):
   *   1. Explicit `true` here → enabled.
   *   2. Environment: `ENABLE_HEADLESS_SPAWN=1` or `=true` → enabled.
   *   3. Default → disabled.
   *
   * Disabled by default because the in-process Playwright launcher pulls
   * in Chromium (~300 MB download) and a server-controlled headless browser
   * has security implications outside dev environments.
   */
  enableHeadlessSpawn?: boolean;
}

/**
 * Add `path` to each action and `actionInvocationPath` to the component itself
 * so callers can discover how to invoke actions without reading docs or
 * reverse-engineering the route. The path uses `{actionId}` as a placeholder
 * at the component level and a concrete URL per action.
 */
function annotateComponentWithInvocationPaths(comp: unknown): Record<string, unknown> {
  const c = (comp ?? {}) as { id?: string; actions?: unknown[]; [k: string]: unknown };
  const id = typeof c.id === 'string' ? c.id : '';
  const rawActions = Array.isArray(c.actions) ? c.actions : [];
  const annotatedActions = rawActions.map((a) => {
    if (a && typeof a === 'object' && 'id' in a) {
      const action = a as { id: string; [k: string]: unknown };
      return {
        ...action,
        path: `/control/component/${id}/action/${action.id}`,
      };
    }
    return a;
  });
  return {
    ...c,
    actions: annotatedActions,
    actionInvocationPath: `/control/component/${id}/action/{actionId}`,
  };
}

/**
 * Create a success response
 */
function success<T>(data: T): APIResponse<T> {
  return {
    success: true,
    data,
    timestamp: Date.now(),
  };
}

/**
 * The text after `RECOVERY_FAILED: ` for an attempt in which no strategy
 * reported success. It says what actually stopped the attempt: every strategy
 * ran, the `maxRetries` action budget ran out first (suggestions untried, or
 * the direct-instruction fallback never run), or the at-most-once guard
 * skipped strategies that would have re-run the original action.
 */
function recoveryFailureDetail(d: {
  maxRetries: number;
  executions: number;
  untried: number;
  fallbackSkippedForBudget: boolean;
  skippedAsOriginal: number;
}): string {
  const parts: string[] = [];
  const budgetSpent = d.executions >= d.maxRetries;
  if (budgetSpent && (d.untried > 0 || d.fallbackSkippedForBudget)) {
    const cut: string[] = [];
    if (d.untried > 0) cut.push(`${d.untried} suggestion(s) untried`);
    if (d.fallbackSkippedForBudget) cut.push('the direct-instruction fallback not run');
    parts.push(`action budget of ${d.maxRetries} used up (${cut.join(', ')})`);
  }
  if (d.skippedAsOriginal > 0) {
    parts.push(
      `${d.skippedAsOriginal} strategy(ies) skipped because the original action already ran`
    );
  }
  return parts.length > 0 ? parts.join('; ') : 'All recovery strategies exhausted';
}

/**
 * The envelope of a recovery attempt in which no strategy reported success
 * (`attemptRecovery`).
 *
 * Envelope `success: false`, the stated verdict under `data`
 * (`attemptSucceeded: false`, never absent), the human text in both `error`
 * fields, and an HTTP status hint: 400 when the attempt ran and no strategy
 * reported success, or was refused for the caller's payload (the runner's
 * `RECOVERY_FAILED` / refusal 400s), 500 when the server itself failed.
 */
function recoveryNotSucceeded(
  data: Omit<RecoveryAttemptResult, 'originalActionPerformed' | 'originalActionAttempted'> & {
    attemptSucceeded: false;
    error: string;
    /** Defaults to `false`: a refusal runs nothing. */
    originalActionAttempted?: boolean;
  },
  internalCode: string,
  httpStatus: 400 | 500
): APIResponse<RecoveryAttemptResult> {
  return {
    success: false,
    // No strategy reported success, so no acting strategy performed the
    // original action.
    data: {
      ...data,
      originalActionPerformed: false,
      originalActionAttempted: data.originalActionAttempted ?? false,
    },
    error: data.error,
    code: mapInternalErrorCode(internalCode, data.error),
    timestamp: Date.now(),
    httpStatus,
  };
}

/**
 * What is wrong with a recovery-attempt payload, or `null` when every field
 * `attemptRecovery` reads has the shape it reads:
 *
 * - `failure`: an object; its `errorCode` and `message`, when present, strings;
 * - `instruction`: a non-empty string;
 * - `maxRetries`: a positive integer (required, no default). A budget below 1
 *   would still reach the direct-instruction fallback and run the original
 *   action, so it is refused rather than run;
 * - `failure.suggestedActions`, when present, an array of objects whose
 *   `suggestion` (string), `command` (string), `confidence` / `priority`
 *   (finite numbers) and `retryable` (boolean) have those types when present.
 *
 * "Present" means neither absent nor `null`. `null` is accepted wherever a
 * field is optional because the repo's own Python clients serialize every
 * unset optional as `null` (`model_dump(by_alias=True)` of
 * `StructuredFailureInfo` / `RecoverySuggestionInfo`, where `command` is
 * `str | None`), and a commandless suggestion is ordinary.
 */
function recoveryPayloadProblem(request: unknown): string | null {
  if (typeof request !== 'object' || request === null) return 'the body is not an object';
  const body = request as { failure?: unknown; instruction?: unknown; maxRetries?: unknown };
  const failure = body.failure;
  if (typeof failure !== 'object' || failure === null || Array.isArray(failure)) {
    return '`failure` must be an object';
  }
  const f = failure as Record<string, unknown>;
  for (const key of ['errorCode', 'message']) {
    const v = f[key];
    if (isPresent(v) && typeof v !== 'string') {
      return `\`failure.${key}\` must be a string`;
    }
  }
  if (typeof body.instruction !== 'string' || body.instruction.trim() === '') {
    return '`instruction` must be a non-empty string';
  }
  if (
    typeof body.maxRetries !== 'number' ||
    !Number.isInteger(body.maxRetries) ||
    body.maxRetries < 1
  ) {
    return '`maxRetries` must be a positive integer';
  }
  const suggested = f.suggestedActions;
  if (!isPresent(suggested)) return null;
  if (!Array.isArray(suggested)) return '`failure.suggestedActions` must be an array';
  for (let i = 0; i < suggested.length; i++) {
    const s: unknown = suggested[i];
    const at = `failure.suggestedActions[${i}]`;
    if (typeof s !== 'object' || s === null || Array.isArray(s)) {
      return `\`${at}\` must be an object`;
    }
    const field = s as Record<string, unknown>;
    for (const key of ['suggestion', 'command']) {
      const v = field[key];
      if (isPresent(v) && typeof v !== 'string') {
        return `\`${at}.${key}\` must be a string`;
      }
    }
    for (const key of ['confidence', 'priority']) {
      const v = field[key];
      if (isPresent(v) && (typeof v !== 'number' || !Number.isFinite(v))) {
        return `\`${at}.${key}\` must be a finite number`;
      }
    }
    const retryable = field.retryable;
    if (isPresent(retryable) && typeof retryable !== 'boolean') {
      return `\`${at}.retryable\` must be a boolean`;
    }
  }
  return null;
}

/**
 * Whether a recovery suggestion carries a command to run: a string with
 * content, where "blank" means empty after `String.prototype.trim`, which
 * strips ECMAScript white space and line terminators (U+0085 and the zero-width
 * space U+200B are not stripped, so they are content: a command of only those
 * is sent as written). The payload check only requires `command` to be a
 * string, so a blank one reaches the handler, and a blank string is truthy.
 * It is no command: the suggestion then reads exactly as a commandless one,
 * running the original instruction (at most once) and sorting with the advice
 * that has nothing to execute. The instruction choice and the strategy order
 * both ask this one question, so they cannot disagree. A command with content
 * is sent as written, untrimmed.
 */
function hasCommand(s: { command?: string | null }): s is { command: string } {
  return typeof s.command === 'string' && s.command.trim() !== '';
}

/**
 * Whether two instructions name the SAME action, for the recovery's
 * at-most-once guard. Running one after the other would run the original
 * action twice.
 *
 * Both are PARSED (`parseNLInstruction`) and compared on what the action
 * does:
 * - the action and its modifiers / scroll direction / wait condition /
 *   assertion type;
 * - the target, case- and whitespace-insensitively. The parser already drops
 *   filler, so `Click the Submit button` and `click Submit` both target
 *   `Submit`;
 * - the typed or selected value, case-SENSITIVELY: `type 'ABC' into name` and
 *   `type 'abc' into name` are different actions.
 *
 * The wait condition is compared case-insensitively too.
 *
 * When either side does not parse, the two raw strings are compared, trimmed,
 * with internal whitespace collapsed, and case-insensitively.
 *
 * The comparison is on the instruction TEXT as parsed, not on the element it
 * resolves to: two differently worded targets that resolve to the same element
 * (`click Submit` and `click the primary button`) are different here, and both
 * can run.
 */
function sameAction(a: string, b: string): boolean {
  const pa = parseNLInstruction(a);
  const pb = parseNLInstruction(b);
  if (!pa || !pb)
    return collapseWhitespace(a).toLowerCase() === collapseWhitespace(b).toLowerCase();
  const target = (p: ParsedAction) => collapseWhitespace(p.targetDescription).toLowerCase();
  const modifiers = (p: ParsedAction) => [...(p.modifiers ?? [])].sort().join('+');
  // The parsed typed/selected value (an instruction string, not a DOM read).
  const { value: valueA } = pa;
  const { value: valueB } = pb;
  return (
    pa.action === pb.action &&
    target(pa) === target(pb) &&
    valueA === valueB &&
    modifiers(pa) === modifiers(pb) &&
    pa.scrollDirection === pb.scrollDirection &&
    (pa.waitCondition ?? '').toLowerCase() === (pb.waitCondition ?? '').toLowerCase() &&
    pa.assertionType === pb.assertionType
  );
}

/** Trimmed, internal whitespace collapsed to one space. */
function collapseWhitespace(text: string): string {
  return text.trim().split(/\s+/).join(' ');
}

/** Neither absent nor `null` (an optional field the payload actually set). */
function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/**
 * A failed click-by primitive as an envelope. A covered target's occluder rides
 * in `data`, since the envelope itself has no field for it.
 */
function clickRefused<T>(r: {
  error: string;
  code: string;
  occludedBy?: string;
  occludedPct?: number;
}): APIResponse<T> {
  if (r.occludedBy === undefined) return error(r.error, r.code);
  return error(r.error, r.code, { occludedBy: r.occludedBy, occludedPct: r.occludedPct });
}

/**
 * Create an error response.
 *
 * The optional `code` accepts historical loosely-typed internal strings;
 * it is mapped to a canonical `UiBridgeErrorCode` via the single-source
 * diagnostics mapper (plan Phase 1). Prose `message` is retained as the
 * dual-audience human field (goal #3).
 */
function error<T = unknown>(message: string, code?: string, data?: unknown): APIResponse<T> {
  return {
    success: false,
    error: message,
    code: mapInternalErrorCode(code, message),
    // A refusal's structured half (e.g. the oldest snapshot a diff door
    // retains), beside the prose `error`.
    ...(data !== undefined ? { data: data as T } : {}),
    timestamp: Date.now(),
  };
}

/**
 * A diff read's answer (`../ai/diff-reads.ts`) as the HTTP envelope: its data,
 * or its refusal under the code it names.
 */
function diffReadResponse<T>(result: DiffReadResult<T>): APIResponse<T> {
  return result.ok ? success(result.data) : error(result.error, result.code);
}

/**
 * A component capture as the HTTP envelope: the capture under `data`, or the
 * typed refusal (`componentCaptureRefusalEnvelope`: top-level `error` +
 * `reason`, the refusal body repeated under `data`, 404 / 422). A throw is a
 * `COMPONENT_CAPTURE_ERROR`, like every sibling read.
 */
function componentCaptureResponse(capture: () => ComponentCaptureResult): ComponentCaptureResponse {
  try {
    const result = capture();
    if (result.ok) return success(result.capture);
    return componentCaptureRefusalEnvelope(result.refusal.reason, result.message);
  } catch (err) {
    return error((err as Error).message, 'COMPONENT_CAPTURE_ERROR');
  }
}

/**
 * The answer every dev-control route (the media override, text visibility)
 * gives on a transport with no browser context:
 * `capability_unavailable_in_build`, typed, so a caller never reads a 2xx as
 * "applied".
 */
function devControlUnavailable(command: string): APIResponse<unknown> {
  return {
    success: false,
    error:
      `${command} rewrites the live DOM, which these direct (Node-side) handlers cannot ` +
      `reach. Use the relay handlers or the injected runtime (inject-cli).`,
    code: 'UB-CAPABILITY-UNAVAILABLE',
    data: { code: 'capability_unavailable_in_build', reason: 'no_browser_context' },
    timestamp: Date.now(),
  };
}

/**
 * The answer a page-only route (`PAGE_ONLY_HANDLERS`) gives from handlers
 * built in a runtime with no page — the same typed shape as
 * {@link devControlUnavailable}: nothing was attempted.
 */
function noPageRuntime(handler: string): APIResponse<unknown> {
  return {
    success: false,
    error:
      `${handler} reads or drives the live page, and these handlers were built in a ` +
      'runtime with none (server-side). Use the relay handlers or the in-tab bridge.',
    code: 'UB-CAPABILITY-UNAVAILABLE',
    data: { code: 'capability_unavailable_in_build', reason: 'no_browser_context' },
    timestamp: Date.now(),
  };
}

/**
 * What a capture-less direct read names as missing (`noCapture`'s `missing`).
 * The `!hasFullEventAPI` arms are ALSO taken when a legacy console-only capture
 * is installed, so they never say "no capture is installed".
 */
const CONSOLE_UNKNOWN = 'its console errors are UNKNOWN (not zero)';
const EVENTS_UNKNOWN = 'its browser events are UNKNOWN (not none)';
const NO_CAPTURE = 'No browser capture is installed';
const NO_CONSOLE_CAPTURE = 'No console capture is installed';
const NO_FULL_EVENT_CAPTURE = 'No full browser event capture is installed';
const NO_FEEDING_CAPTURE = 'No browser capture feeding error sessions and snapshots is installed';
const FEED_DISPLACED =
  'The browser capture these handlers were built on now feeds a later createHandlers instead of these';

/** Why these handlers cannot watch the page's requests, where they cannot. */
const REQUESTS_NOT_WATCHABLE = "This page's fetch or XMLHttpRequest cannot be replaced";

/** The envelope of {@link fromCapture}'s answer: its UNKNOWN is a failure. */
function answerFromCapture<T extends object>(
  capture: object,
  subject: string,
  found: readonly unknown[],
  data: T
): APIResponse<T> {
  const answer = fromCapture(capture, subject, found, data);
  return 'success' in answer && answer.success === false
    ? liftInnerFailure<T>(answer)
    : success(answer as T);
}

/**
 * Lift a failure a shared command RETURNED (the page's own answer) onto the
 * envelope, by the shared inner-failure rule the relay seam applies too: the
 * canonical `UB-*` code on the envelope, the command's answer verbatim under
 * `data` (raw `failureDetails.errorCode` included).
 */
function liftInnerFailure<T>(inner: unknown): APIResponse<T> {
  const { message, code } = describeInnerFailure(
    inner,
    'The command did not report success and supplied no error message.'
  );
  return {
    success: false,
    error: message,
    code: code as UiBridgeErrorCode,
    data: inner as T,
    timestamp: Date.now(),
  };
}

/**
 * The envelope for a history command's returned failure: the capability
 * statement is already the typed `UB-CAPABILITY-UNAVAILABLE` envelope
 * {@link noPageRuntime} shapes, and is answered as it is; a payload refusal is
 * lifted like any inner failure.
 */
function historyFailureResponse<T>(failure: HistoryCommandFailure): APIResponse<T> {
  if ('code' in failure) {
    return { ...failure, timestamp: Date.now() } as unknown as APIResponse<T>;
  }
  return liftInnerFailure(failure);
}

/** The page dispatcher's not-found answer for an element read, as a returned failure. */
function elementNotFound(id: string, message: string) {
  return {
    success: false as const,
    error: message,
    failureDetails: {
      errorCode: 'ELEMENT_NOT_FOUND',
      message,
      elementId: id,
      selectorsTried: [`registry:${id}`],
    },
  };
}

// `buildComponentNotFoundError` now lives in its own zero-dependency module
// (`./component-not-found`) so browser-side consumers (the relay command
// dispatcher, the injected runtime bundle) can import it without pulling the
// whole `server/handlers` graph into a browser bundle. Imported here for the
// internal 404 call sites and re-exported so existing
// `import { buildComponentNotFoundError } from '.../server/handlers'` call
// sites keep working.
export { buildComponentNotFoundError };

/**
 * The executor's own `failureDetails`, when an action result carries one with
 * a string `errorCode` — the typed half (`UB-UNSUPPORTED-ACTION`, …) and its
 * `context` bag (an unknown verb's `supportedActions` / `didYouMean`). The
 * `executeElementAction` failure arm keeps it rather than regenerating details
 * from the message text, which dropped both.
 */
function readExecutorFailureDetails(result: unknown): ActionFailureDetails | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const details = (result as { failureDetails?: unknown }).failureDetails;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
  const code = (details as { errorCode?: unknown }).errorCode;
  return typeof code === 'string' && code.length > 0
    ? (details as ActionFailureDetails)
    : undefined;
}

/**
 * Create structured failure details.
 *
 * Recovery suggestions come from the single generated diagnostics catalog
 * (plan D6) via getRecoverySuggestions(); the prior in-file switch + map are
 * deleted.
 */
function createFailureDetails(
  errorCode: UiBridgeErrorCode,
  message: string,
  options: {
    elementId?: string;
    selectorsTried?: string[];
    durationMs?: number;
    timeoutMs?: number;
  } = {}
): ActionFailureDetails {
  const retryableErrors: UiBridgeErrorCode[] = [
    'UB-ELEM-NOT-VISIBLE',
    'UB-ACTION-TIMEOUT',
    'UB-LOW-CONFIDENCE',
    'UB-NET-ERROR',
    'UB-STATE-NOT-REACHED',
  ];

  return {
    errorCode,
    message,
    elementId: options.elementId,
    selectorsTried: options.selectorsTried,
    suggestedActions: getRecoverySuggestions(errorCode),
    retryRecommended: retryableErrors.includes(errorCode),
    durationMs: options.durationMs,
    timeoutMs: options.timeoutMs,
  };
}

/**
 * Create server handlers for UI Bridge
 *
 * @param registry - The UI Bridge registry instance
 * @param rawActionExecutor - The action executor instance (wrapped once so every element action records its `action:*` events)
 * @param config - Optional configuration
 * @returns Handler implementations for all endpoints
 *
 * @example
 * ```ts
 * import { createHandlers } from '@qontinui/ui-bridge/server';
 * import { getGlobalRegistry, createActionExecutor } from '@qontinui/ui-bridge';
 *
 * const registry = getGlobalRegistry();
 * const executor = createActionExecutor(registry);
 * const handlers = createHandlers(registry, executor);
 *
 * // Use with Express
 * const router = createExpressRouter(handlers);
 *
 * // Use with standalone server
 * const server = new StandaloneServer(handlers);
 * ```
 */
// Module-level heartbeat tracking for health detection
let lastHeartbeatTimestamp = 0;

/**
 * Check if the app is responsive based on heartbeat freshness.
 */
export function isAppResponsive(): boolean {
  return lastHeartbeatTimestamp > 0 && Date.now() - lastHeartbeatTimestamp < 30_000;
}

/**
 * Get the last heartbeat timestamp.
 */
export function getLastHeartbeat(): number {
  return lastHeartbeatTimestamp;
}

// ---------------------------------------------------------------------------
// Phase 4.1 (plan 2026-05-03) — module-scoped headless tab tracking.
//
// Each createHandlers() call registers its own per-handler Set of tracked
// tabs. The single beforeExit listener walks every registered set and closes
// every tracked tab. An idempotent registration guard prevents duplicate
// listeners when createHandlers is called multiple times in the same
// process (e.g. tests).
//
// Caveat: there's no symmetric `destroy()` hook on the handlers object today,
// so cleanup relies on `process.on('beforeExit')`. If a host process exits
// abruptly (SIGKILL / hard crash), Playwright's child Chromium will be
// reaped by the OS; this listener only handles graceful exits.
// ---------------------------------------------------------------------------

const _headlessTabSets = new Set<Set<{ close: () => Promise<void> }>>();
let _headlessExitHookInstalled = false;

function isHeadlessSpawnEnvEnabled(): boolean {
  if (typeof process === 'undefined' || !process?.env) return false;
  const raw = process.env.ENABLE_HEADLESS_SPAWN;
  if (raw === undefined) return false;
  const v = raw.toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

function registerSpawnedHeadlessTabSet(set: Set<{ close: () => Promise<void> }>): void {
  _headlessTabSets.add(set);
  if (_headlessExitHookInstalled) return;
  if (typeof process === 'undefined' || typeof process.on !== 'function') return;
  _headlessExitHookInstalled = true;
  // Note: `beforeExit` doesn't fire on signal-driven termination (SIGINT /
  // SIGTERM) — host processes that need explicit signal handling should
  // wire their own teardown that calls `closeAllSpawnedHeadlessTabs()`.
  process.on('beforeExit', () => {
    void closeAllSpawnedHeadlessTabs();
  });
}

/**
 * Close every spawned headless tab tracked across all `createHandlers()`
 * instances. Exported so callers (e.g. CLI servers, integration tests) can
 * trigger the same teardown the `beforeExit` listener would, on signal
 * handlers or `server.stop()` paths where `beforeExit` won't fire.
 */
export async function closeAllSpawnedHeadlessTabs(): Promise<void> {
  const allTabs: Array<{ close: () => Promise<void> }> = [];
  for (const set of _headlessTabSets) {
    for (const t of set) allTabs.push(t);
    set.clear();
  }
  await Promise.allSettled(allTabs.map((t) => t.close()));
}

/**
 * Handlers that read or drive the live page and have no meaning without one;
 * in a server runtime `createHandlers` refuses them `UB-CAPABILITY-UNAVAILABLE`
 * (`no_browser_context`). `nextjs.node-construct.test.ts` sweeps every
 * route in a Node environment, so a page-only handler missing here fails it.
 */
const PAGE_ONLY_HANDLERS = [
  'pageRefresh',
  'pageGoBack',
  'pageGoForward',
  'getResponsiveSnapshots',
  'setViewportConstraints',
  'evaluateQuality',
  'saveBaseline',
  'getRoutes',
  'navigateByAdapter',
] as const satisfies readonly (keyof UIBridgeServerHandlers)[];

/**
 * The unsubscriber of the handlers' error feed on each capture — one feed per
 * capture, owned by the latest `createHandlers` built on it (see the feed
 * wiring in `createHandlers`). Weak, so a dropped capture is not kept alive.
 */
const handlerFeedByCapture = new WeakMap<object, () => void>();

export function createHandlers(
  registry: RegistryLike,
  rawActionExecutor: ActionExecutorLike,
  config: CreateHandlersConfig = {}
): UIBridgeServerHandlers {
  // Every element action this server runs — the route's, a batch step's, the
  // change tracker's, the NL executor's — goes through this ONE executor, so
  // each records its `action:*` events on the registry exactly once
  // (`../core/element-action-events.ts`).
  const actionExecutor = recordingActionExecutor(rawActionExecutor, registry);
  // Create AI module instances
  const searchEngine = new SearchEngine();
  const nlExecutor = new NLActionExecutor();
  const assertionExecutor = new AssertionExecutor();
  const snapshotManager = new SemanticSnapshotManager(contributionsOf(registry));
  // The `/ai/diff` door: `/ai/diff`, `/ai/snapshot` and the no-bookmark scoped
  // and structured diffs read its uncapped history (`../ai/semantic-diff-door.ts`).
  const diffDoor = createSemanticDiffDoor({
    takeControlSnapshot: () => registry.createSnapshot(),
    ...contributionsOf(registry),
  });

  // Intent registry (in-memory store for registered intents)
  const intentRegistry = new Map<string, Intent>();

  // Console/browser event capture
  const consoleCapture = config.consoleCapture ?? null;

  // Modal detector for modal-aware AI find scoping (kept; the registry
  // owns snapshot.modalStack enrichment via setEnrichers).
  const modalDetector = config.modalDetector ?? null;

  // Navigation adapter for app-agnostic page navigation: the slot the page's
  // own `getRoutes` / `navigateByAdapter` read (`../react/navigation-commands.ts`).
  const navigationSlots: NavigationSlots = { navigationAdapter: config.navigationAdapter };

  // Undo tracker for action recording (recordAction) and /control/undo
  // /control/redo. Snapshot's undoRedo is enriched by the registry.
  const undoTracker = config.undoTracker ?? null;

  // Spec store for /control/specs
  const specStore = config.specStore ?? getGlobalSpecStore();

  // Timeline buffer for action/error timeline
  const timelineBuffer = new TimelineBuffer(500);

  // Error session manager
  const errorSessionManager = new ErrorSessionManager();
  /** The sessions ended over a stopped capture: their counts stopped with it. */
  // The capture's stop count at each error session's start, and at its end.
  const sessionStops = new Map<string, { from: number; to?: number }>();
  const captureStops = (): number => (consoleCapture as { stopCount?: number })?.stopCount ?? 0;
  const endStopCount = (id: string): void => {
    const span = sessionStops.get(id);
    if (!span) return;
    // A capture that is stopped now, and does not count its stops, still marks
    // the session: -1 equals no count.
    span.to = isRecording(consoleCapture) ? captureStops() : -1;
  };
  // Whether the capture stopped at any time during the session, so that its
  // counts do not cover all of it, even where it has been installed again.
  const cutOff = (id: string): boolean => {
    const span = sessionStops.get(id);
    return span !== undefined && (span.to ?? captureStops()) !== span.from;
  };

  // Network request monitoring — create early so idle detector and chain tracker
  // can subscribe to events instead of independently patching fetch/XHR.
  // A server runtime (Node, a Next.js route handler — `createUIBridgeHandler`)
  // has no page to watch. Network monitoring and idle detection are then not
  // built at all, so their routes answer the typed *_DISABLED refusal naming
  // why, rather than an idle/empty reading that nothing observed — and the
  // server's own outbound fetches are never recorded.
  const pageRuntime = typeof document !== 'undefined';
  const noPageReason = pageRuntime ? '' : ': no page in this runtime (server-side handlers)';
  let networkTracker =
    pageRuntime && config.networkMonitoring !== false
      ? new NetworkRequestTracker(
          typeof config.networkMonitoring === 'object' ? config.networkMonitoring : undefined
        )
      : null;
  // A page whose `fetch` or `XMLHttpRequest` cannot be replaced still gets the
  // control API. What would watch its requests answers UNKNOWN there.
  let requestsUnwatchable = false;
  const cannotWatchRequests = (cause: unknown): void => {
    requestsUnwatchable = true;
    noteUnavailable("the control API cannot watch this page's requests:", cause);
  };
  try {
    networkTracker?.install();
  } catch (cause) {
    cannotWatchRequests(cause);
    networkTracker = null;
  }

  // Network chain tracker — uses the shared tracker when available to avoid
  // redundant fetch/XHR interception.
  const networkChainTracker = new NetworkChainTracker(
    networkTracker ? { tracker: networkTracker } : undefined
  );
  if (!requestsUnwatchable) {
    try {
      networkChainTracker.install();
    } catch (cause) {
      cannotWatchRequests(cause);
    }
  }

  // Error snapshot buffer — captures app state on significant errors
  const errorSnapshotBuffer = new ErrorSnapshotBuffer({
    capturePageState: () => {
      const snapshot = registry.createSnapshot();
      // Extract visible error text from elements with alert roles or error classes
      const visibleErrors: string[] = [];
      if (typeof document !== 'undefined') {
        // `role="alert"` by ARIA's token rule (`role="Alert"` too), not an
        // exact `[role="alert"]` match.
        const errorElements = queryByNonRoleOrRole(
          document,
          '.error, .toast-error, .error-message, [data-error]',
          ['alert']
        );
        errorElements.forEach((el) => {
          const htmlEl = el as HTMLElement;
          // §4.6: an error/alert element inside a redaction boundary must not
          // leak its text through the error-snapshot sweep.
          if (isContentRedacted(htmlEl)) return;
          // maxLen goes through readScrubbedText so the cut is code-point-safe
          // (a raw .slice here could split an emoji and break the JSON response).
          const text = readScrubbedText(htmlEl, undefined, { maxLen: 200 });
          if (text) visibleErrors.push(text);
        });
      }
      return {
        url: typeof window !== 'undefined' ? window.location.href : '',
        title: typeof document !== 'undefined' ? document.title : '',
        elementCount: snapshot.elements.length,
        visibleErrors,
      };
    },
    getRecentActions: () => {
      const history = (config.metrics?.getHistory() ?? registry.getActionHistory?.()) as
        Array<{ description?: string; action?: string; target?: string }> | undefined;
      return (history ?? [])
        .slice(-5)
        .map((a) => a.description ?? (a.action ? `${a.action} ${a.target}` : 'unknown action'));
    },
  });

  // Browser event stream for real-time WebSocket broadcasting
  const browserEventStream = new BrowserEventStream();

  // When onBrowserEvent is provided, create a default subscription so events
  // actually flow through the stream's filters to the callback. Without this,
  // processEvent() returns an empty Map and the callback is never invoked.
  if (config.onBrowserEvent) {
    browserEventStream.subscribe({
      minSeverity: 'warning',
      deduplicate: true,
    });
  }

  // Detect if the capture instance supports the full browser event API
  function hasFullEventAPI(
    cap: BrowserEventCaptureLike | ConsoleCapturelike | null
  ): cap is BrowserEventCaptureLike {
    return cap !== null && 'getSince' in cap && 'getRecent' in cap && 'getByType' in cap;
  }

  // Tier 3.3: broadcaster for BrowserEventCapture events so the change buffer
  // can subscribe without displacing the existing session/snapshot/streaming handlers.
  const browserEventListeners: Array<(event: AnyCapturedEvent) => void> = [];

  // Whether the capture CAN feed the error-session manager and the snapshot
  // buffer (it has `subscribe`). Decided once, here. The arms that read those
  // stores refuse on `feedLive` below — whether this instance's subscription
  // feeds them now — and this flag only picks the reason `feedMissing()`
  // gives: never fed, or displaced by a later `createHandlers` on the same
  // capture. No `setOnEvent` write (the provider writes that slot on mount and
  // unmount) displaces the subscription.
  const captureSubscribe: BrowserEventCaptureLike['subscribe'] =
    consoleCapture !== null &&
    'subscribe' in consoleCapture &&
    typeof (consoleCapture as { subscribe?: unknown }).subscribe === 'function'
      ? (consoleCapture as Required<Pick<BrowserEventCaptureLike, 'subscribe'>>).subscribe.bind(
          consoleCapture
        )
      : undefined;
  const captureFeedsErrorState = captureSubscribe !== undefined;
  // Live, not decided once: true while THIS instance's subscription feeds the
  // stores. A later `createHandlers` on the same capture takes the feed (below)
  // and flips it false, so this instance's reads refuse instead of answering
  // from stores nothing feeds any more.
  let feedLive = false;
  /**
   * Set when the capture can feed these handlers (it has `subscribe`). Run once
   * construction has finished: it subscribes, then takes the feed from any
   * earlier instance on the same capture.
   */
  let takeCaptureFeed: (() => void) | null = null;
  /** Why the stores are unfed: never subscribed, or displaced by a later instance. */
  const feedMissing = (): string => (captureFeedsErrorState ? FEED_DISPLACED : NO_FEEDING_CAPTURE);

  // Feed sessions, snapshots, and streaming from every captured event. The
  // handlers have no destroy hook, so nothing can unsubscribe them when they
  // are dropped. To keep a long-lived capture from accumulating one permanent
  // subscriber per `createHandlers` call (each keeping a stale handlers
  // instance fed), the LATEST handlers built on a capture own its feed: a new
  // `createHandlers` on the same capture unsubscribes the previous one's —
  // the same last-writer-wins the `setOnEvent` slot had, without letting any
  // other `setOnEvent` writer displace it.
  if (captureSubscribe && consoleCapture !== null) {
    const emitBrowserEvent = config.onBrowserEvent;

    // The feed itself. Nothing subscribes it until construction has finished
    // (`takeCaptureFeed`, run just before `return handlers`), so a throw
    // anywhere in construction leaves no subscription behind.
    const feed = (event: AnyCapturedEvent) => {
      // Feed error session manager
      errorSessionManager.recordEvent(event);

      // Feed error snapshot buffer
      errorSnapshotBuffer.processEvent(event);

      // Feed browser event stream (for WebSocket subscribers)
      const messages = browserEventStream.processEvent(event);
      if (emitBrowserEvent && messages.size > 0) {
        const { severity } = classifyEvent(event);
        const eventType: import('../core').BridgeEventType =
          severity === 'crash'
            ? 'browser:crash'
            : severity === 'error'
              ? 'browser:error'
              : 'browser:warning';

        emitBrowserEvent({
          type: eventType,
          timestamp: Date.now(),
          data: { event, severity },
        });
      }

      // Tier 3.3: broadcast to change-buffer subscribers
      for (const listener of browserEventListeners) {
        try {
          listener(event);
        } catch {
          /* ignore */
        }
      }
    };
    // Subscribe FIRST, then displace the earlier instance's feed: if this
    // capture's `subscribe` throws, the earlier instance keeps its feed and
    // its reads — only a subscription that actually took may displace it.
    takeCaptureFeed = () => {
      const unsubscribeFeed = captureSubscribe(feed);
      try {
        handlerFeedByCapture.get(consoleCapture)?.();
      } catch (err) {
        // The earlier feed could not be removed: do not take over a capture
        // two instances would then both claim. Drop our own subscription.
        unsubscribeFeed();
        throw err;
      }
      feedLive = true;
      handlerFeedByCapture.set(consoleCapture, () => {
        unsubscribeFeed();
        feedLive = false;
      });
    };
  }

  // Annotation store
  const annotationStore = config.annotationStore ?? getGlobalAnnotationStore();

  // Design review: loaded style guide (in-memory)
  let loadedStyleGuide: StyleGuideConfig | null = null;
  let savedBaseline: SnapshotBaseline | null = null;

  // Idle detection — pass the shared network tracker so the idle detector
  // subscribes to events instead of independently patching fetch/XHR.
  // There is none where the page's requests cannot be watched: a detector without
  // its network signal would call a busy page idle.
  const pageCanWatchRequests = (): boolean => {
    try {
      const probe = new NetworkRequestTracker();
      probe.install();
      probe.destroy();
      return true;
    } catch {
      return false;
    }
  };
  const createIdleDetector = (): CompositeIdleDetector | null => {
    if (!pageRuntime || config.idleDetection === false || requestsUnwatchable) return null;
    const idleConfig = typeof config.idleDetection === 'object' ? { ...config.idleDetection } : {};
    if (networkTracker) {
      idleConfig.network = { ...idleConfig.network, tracker: networkTracker };
    }
    try {
      return CompositeIdleDetector.create(idleConfig);
    } catch (cause) {
      // With `networkMonitoring: false` the detector's own network signal is the
      // first to find the page locked. Any other failure (an ignore pattern that
      // is no regular expression, say) is thrown as before.
      if (pageCanWatchRequests()) throw cause;
      cannotWatchRequests(cause);
      return null;
    }
  };
  const idleDetector = createIdleDetector();
  // The settle before a read waits on the DOM and nothing else, so such a page
  // settles as any other does.
  let domSettle: DOMSettlingDetector | null = null;
  if (requestsUnwatchable && config.idleDetection !== false) {
    const dom = typeof config.idleDetection === 'object' ? config.idleDetection.dom : undefined;
    if (dom?.enabled !== false) {
      try {
        domSettle = new DOMSettlingDetector({ settleMs: dom?.settleMs, root: dom?.root });
        domSettle.install();
      } catch (cause) {
        domSettle = null;
        noteUnavailable('the control API cannot watch this page settle:', cause);
      }
    }
  }

  // Signals a producer registered on the registry (a 3D scene's frame and
  // loading signal) join this detector, now and as they come and go, so the
  // idle routes and the executor's `waitAfter` wait on them too.
  // Never detached: the handlers have no teardown, and the detector lives as
  // long as they do, so the registry holds it for the handlers' life.
  if (idleDetector && registry.getIdleSignals && registry.onIdleSignalsChanged) {
    idleDetector.attachRegistrySignals(registry as IdleSignalSource);
  }

  // Wire idle detector events to the onIdleEvent callback
  if (idleDetector && config.onIdleEvent) {
    const emit = config.onIdleEvent;
    const mkEvent = (type: import('../core').BridgeEventType, data: unknown) => ({
      type,
      timestamp: Date.now(),
      data,
    });

    // Composite transitions → app:busy / app:idle
    idleDetector.onTransition((status) => {
      emit(mkEvent(status.idle ? 'app:idle' : 'app:busy', status));
    });

    // Per-signal transitions
    const networkSignal = idleDetector.getSignal('network') as
      import('../idle').NetworkIdleDetector | undefined;
    if (networkSignal) {
      networkSignal.onTransition((idle, status) => {
        emit(mkEvent(idle ? 'network:idle' : 'network:busy', status));
      });
      networkSignal.onRequestStart = (data) => {
        emit(mkEvent('network:requestStart', data));
      };
      networkSignal.onRequestEnd = (data) => {
        emit(mkEvent('network:requestEnd', data));
      };
    }

    const domSignal = idleDetector.getSignal('dom');
    if (domSignal) {
      domSignal.onTransition((idle, status) => {
        emit(mkEvent(idle ? 'dom:settled' : 'dom:mutating', status));
      });
    }

    const loadingSignal = idleDetector.getSignal('loading-indicators');
    if (loadingSignal) {
      loadingSignal.onTransition((idle, status) => {
        emit(mkEvent(idle ? 'loading:cleared' : 'loading:detected', status));
      });
    }

    const formMutationSignal = idleDetector.getSignal('form-mutation');
    if (formMutationSignal) {
      formMutationSignal.onTransition((idle, status) => {
        emit(mkEvent(idle ? 'form:settled' : 'form:mutating', status));
      });
    }
  }

  // Wire idle detector to action executor for waitAfter support
  const actionExecutorWithIdle = actionExecutor as {
    setIdleDetector?: (detector: typeof idleDetector) => void;
  };
  if (idleDetector && typeof actionExecutorWithIdle.setIdleDetector === 'function') {
    actionExecutorWithIdle.setIdleDetector(idleDetector);
  }

  /**
   * Why a wire request's wait cannot run as sent, or `undefined` to run it
   * (`control/wait-after.ts`). Checked before the executor runs anything, and
   * bound, as `waitOptions` is, to what the runner's command budget leaves a
   * wait. A server built without an idle detector (`idleDetection: false`)
   * reads only the request and its bound here: its executor may still hold a
   * detector of its own (`setIdleDetector`), so the executor answers for the
   * detector. The executor checks the wait again, unbound, for in-process
   * callers.
   */
  function wireWaitAfterRefusal(request: unknown): WaitAfterRefusal | undefined {
    const limits = { maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS };
    if (idleDetector) return waitAfterRefusal(request, idleDetector, limits);
    const reading = readWaitAfter(request, limits);
    return reading.ok ? undefined : reading.refusal;
  }

  /**
   * The answer to a component action whose wait this server cannot run as
   * sent ({@link wireWaitAfterRefusal}), or `undefined` to run it.
   */
  function componentWaitAfterRefused(
    id: string,
    request: unknown
  ): APIResponse<ComponentActionResponse> | undefined {
    const startTime = performance.now();
    const refusal = wireWaitAfterRefusal(request);
    if (!refusal) return undefined;
    return success(componentWaitAfterRefusalResponse(id, request, refusal, startTime));
  }

  /** The answer of a read of the page's requests where there is no tracker. */
  function noNetworkTracker<T>(): APIResponse<T> {
    return requestsUnwatchable
      ? liftInnerFailure<T>(
          noCapture('its requests are UNKNOWN (not none)', REQUESTS_NOT_WATCHABLE)
        )
      : error<T>(`Network monitoring is disabled${noPageReason}`, 'NETWORK_MONITORING_DISABLED');
  }

  /** The answer of an idle route where there is no idle detector. */
  function noIdleDetector<T>(): APIResponse<T> {
    return requestsUnwatchable && config.idleDetection !== false
      ? liftInnerFailure<T>(
          createInstrumentUnavailable(
            'IDLE_DETECTOR_UNAVAILABLE',
            `${REQUESTS_NOT_WATCHABLE}, so whether it is idle is UNKNOWN (not idle)`
          )
        )
      : error<T>(`Idle detection is disabled${noPageReason}`, 'IDLE_DISABLED');
  }

  async function awaitDOMSettled(timeout = 500): Promise<void> {
    const domSignal = idleDetector ? idleDetector.getSignal('dom') : domSettle;
    if (!domSignal || domSignal.isIdle()) return;
    try {
      await domSignal.waitForIdle({ timeout, minStableMs: 0 });
    } catch {
      // Timeout is non-fatal — return whatever is registered
    }
  }

  // Push-based change observation (allio-inspired)
  const changeObserver = new ChangeObserver({ bufferCapacity: 5000, batchIntervalMs: 16 });

  // Wire registry element events → ChangeObserver via public on() API
  const unsubscribes: Array<() => void> = [];
  if (registry.on) {
    const unsub1 = registry.on('element:registered', (event: BridgeEvent) => {
      const id = (event.data as { id?: string })?.id;
      if (id) changeObserver.onElementAdded(id);
    });
    if (unsub1) unsubscribes.push(unsub1);
    const unsub2 = registry.on('element:unregistered', (event: BridgeEvent) => {
      const id = (event.data as { id?: string })?.id;
      if (id) changeObserver.onElementRemoved(id);
    });
    if (unsub2) unsubscribes.push(unsub2);
    const unsub3 = registry.on('element:stateChanged', (event: BridgeEvent) => {
      const id =
        (event.data as { id?: string; elementId?: string })?.id ??
        (event.data as { elementId?: string })?.elementId;
      if (id) changeObserver.onElementModified(id);
    });
    if (unsub3) unsubscribes.push(unsub3);
  }

  // Wire ChangeObserver → SSEManager/WS broadcast via onChangeEvent callback
  if (config.onChangeEvent) {
    const emitChange = config.onChangeEvent;
    changeObserver.subscribe((domChange) => {
      emitChange({
        type: 'snapshot:changed',
        timestamp: domChange.timestamp,
        data: domChange,
      });
    });
  }

  // Change tracker
  const changeTracker = new ChangeTracker({
    snapshotManager,
    idleDetector,
    createControlSnapshot: () => registry.createSnapshot(),
    executeNLAction: async (instruction, options) => {
      refreshElements();
      return nlExecutor.execute({ ...options, instruction });
    },
    executeElementAction: async (elementId: string, request) => {
      return actionExecutor.executeAction(elementId, request);
    },
    refreshElements: () => refreshElements(),
    subscribeChanges: (callback) => {
      return changeObserver.subscribe((event) => {
        callback({ type: 'snapshot:changed', timestamp: event.timestamp });
      });
    },
    // DOM containment in a browser, string matching elsewhere — the rule every
    // door's tracker shares (`../ai/diff-reads.ts`).
    resolveScope: (scope: string): Set<string> | null =>
      registeredIdsInScope(
        scope,
        () => registry.getAllElements() as Array<{ id: string; element?: unknown }>
      ),

    // Tier 3.3: hook into BrowserEventCapture for console errors via the shared broadcaster
    // Offered only when the capture feeds the broadcaster (`subscribe`). Once a
    // later `createHandlers` takes this capture's feed, this broadcaster gets
    // no more events: silence on such a subscription is UNKNOWN, not "no
    // console events" (see `subscribeBrowserEvents` in change-tracker.ts).
    subscribeBrowserEvents: captureFeedsErrorState
      ? (callback) => {
          const listener = (event: AnyCapturedEvent) => {
            if (event.type === 'console') {
              callback({
                type: event.type,
                timestamp: event.timestamp,
                level: (event as import('../debug/browser-capture-types').ConsoleCapturedEvent)
                  .level,
                message: (event as import('../debug/browser-capture-types').ConsoleCapturedEvent)
                  .message,
                stack: (event as import('../debug/browser-capture-types').ConsoleCapturedEvent)
                  .stack,
              });
            }
          };
          browserEventListeners.push(listener);
          return () => {
            const idx = browserEventListeners.indexOf(listener);
            if (idx >= 0) browserEventListeners.splice(idx, 1);
          };
        }
      : undefined,

    // Tier 3.3: hook into NetworkRequestTracker for network requests
    subscribeNetworkEvents: networkTracker
      ? (callback) => {
          return networkTracker.onEvent((event) => {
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
            });
          });
        }
      : undefined,

    // The declared-state registry behind `useActiveStates`, so the
    // interaction timeline records state-entered / state-exited and can
    // answer `expectStates`.
    states: stateSourceFromRegistry(registry as unknown as StateRegistryLike),
  });

  // What the four diff reads beside `/ai/diff` read (`../ai/diff-reads.ts`).
  const diffReads: DiffReadDeps = {
    door: diffDoor,
    tracker: () => changeTracker,
    builtTracker: () => changeTracker,
    refresh: () => refreshElements(),
  };

  // -----------------------------------------------------------------------
  // Helper to get fresh elements and update AI modules.
  //
  // B0 — Use the same composition snapshot's `getControlSnapshot` builds
  // (registry → DOM-fallback) so the SearchEngine, NLActionExecutor, and
  // AssertionExecutor see exactly the elements the snapshot endpoint
  // returns. Earlier, `refreshElements()` was bare `registry.getAllElements()`
  // while `getControlSnapshot` had a DOM-fallback for the case where
  // `createSnapshot()` lagged behind. That left the AI modules blind during
  // hot navigation/auto-register settle while snapshot callers still
  // succeeded — a registry-vs-cache discrepancy that produced the
  // "snapshot has it, /ai/find doesn't" symptom this work targets.
  //
  // The merged set is built here and shared across all three consumers so
  // they cannot drift again. The consumers all accept the loose
  // `Array<DiscoveredElement | RegisteredElement>` shape, so feeding raw
  // RegisteredElement entries (preferred — they expose `.element` and
  // `.getState()`) or DOM-fallback DiscoveredElement entries works
  // uniformly.
  // -----------------------------------------------------------------------
  function refreshElements(): void {
    let elements: unknown[] = registry.getAllElements();
    if (elements.length === 0) {
      const domElements = scanDOMForInteractiveElements();
      if (domElements.length > 0) {
        elements = domElements;
      }
    }
    searchEngine.updateElements(elements as Array<DiscoveredElement | RegisteredElement>);
    nlExecutor.updateElements(elements as Array<DiscoveredElement | RegisteredElement>);
    nlExecutor.setActionExecutor(actionExecutor as unknown as ActionExecutor);
    assertionExecutor.updateElements(elements as Array<DiscoveredElement | AIDiscoveredElement>);
  }

  // Find filtering delegates to the canonical `applyCanonicalFindFilter`
  // (src/core/find-filter.ts) — shared with the React command handlers and
  // the relay handlers so the four historical copies cannot drift again.

  // Phase 1.1 (plan 2026-05-03) — enriched 404 message for component-detail
  // sites. Pulls a fresh snapshot so `available` and `byRoute` reflect the
  // moment of failure, not stale cache. Snapshot capture is wrapped because
  // a flaky enricher must not turn a 404 into a 500.
  function componentNotFoundMessage(id: string): string {
    let available: string[];
    let byRoute: Record<string, { count: number; ids: string[] }> | undefined;
    let currentRoute: string | undefined;
    try {
      const snapshot = registry.createSnapshot() as ControlSnapshot & {
        registration?: { byRoute?: Record<string, { count: number; ids: string[] }> };
        route?: string;
      };
      available = snapshot.components.map((c) => c.id);
      byRoute = snapshot.registration?.byRoute;
      currentRoute = snapshot.route;
    } catch {
      // Best-effort — if the snapshot probe explodes, fall back to a bare
      // available-components-only message rather than 500ing the request.
      try {
        available = (registry.getAllComponents() as Array<{ id: string }>).map((c) => c.id);
      } catch {
        available = [];
      }
    }
    return buildComponentNotFoundError(id, available, byRoute, currentRoute);
  }

  // ===========================================================================
  // Phase 4.1 (plan 2026-05-03) — Headless tab spawn lifecycle.
  //
  // Tracks every Chromium tab launched via /control/sdk/spawn-headless so we
  // can close them all on server shutdown. The handler stores a `close()`
  // thunk per tab; the registered `beforeExit` listener (idempotent across
  // every createHandlers call in a process) iterates the union of all
  // tracked sets.
  // ===========================================================================
  const headlessSpawnEnabled = config.enableHeadlessSpawn === true || isHeadlessSpawnEnvEnabled();
  const spawnedHeadlessTabs = new Set<{ close: () => Promise<void> }>();
  registerSpawnedHeadlessTabSet(spawnedHeadlessTabs);

  /**
   * `/control/find` — the canonical find handler. `/control/discover`
   * (deprecated) is the SAME function, so the two routes cannot diverge.
   * Filtering delegates to `applyCanonicalFindFilter` (src/core/find-filter.ts),
   * which is shared with the React command handlers and relay handlers.
   * `include_hidden` defaults to TRUE (no visibility filtering), preserving
   * the invariant that `find {interactive_only: false}` returns a superset
   * of the registry elements the snapshot returns.
   */
  const findHandler = async (request?: unknown): Promise<APIResponse<FindResponse>> => {
    try {
      const findRequest = request as FindRequest | undefined;
      if (!findRequest?.skipSettle) {
        await awaitDOMSettled(findRequest?.settleTimeout);
      }
      const registered = registry.findElements?.(findRequest) ?? registry.getAllElements();

      // Always apply the canonical filter — registry.findElements may not
      // handle all filter types. A missing/empty request is a no-op filter.
      // `registrySize` lets it refuse a media question an empty registry
      // cannot answer, instead of answering "no media".
      const filterCtx: CanonicalFindContext = {
        transport: 'server',
        registrySize: registry.getAllElements().length,
      };
      let elements: unknown[] = applyCanonicalFindFilter(
        registered as FindFilterableElement[],
        findRequest,
        filterCtx
      );
      // The live node behind each returned row, for the request-scoped
      // projection (`properties` / `attributes`) read below.
      // A geometry row's `element` is its host canvas, shared by every entity
      // of its scene: it has no node of its own, so it projects as
      // `projectElement(null, …)` — every requested name unmeasured.
      let nodes: unknown[] = elements.map((el) =>
        isGeometryElement(el as RegisteredElement)
          ? undefined
          : (el as FindFilterableElement).element
      );
      let projection: ElementProjectionRequest | undefined = filterCtx.projection;

      // DOM fallback: when registry returns 0 elements, scan the DOM directly.
      // The scan keeps each node until filtering is done, so `root` and
      // `selector` still evaluate against it. `include_hidden: false` reads
      // each row's own `state.visible` (the canonical verdict the scan already
      // computed), so the filter and the returned `state.visible` agree.
      // A find whose request can keep no DOM row skips it (`rowFamiliesFor`,
      // the rule the executor's pruning reads): a fallback row carries no
      // kind, no content category and no media category, so a find by
      // `entityKind`, or one scoped to media or content, would build every row
      // only to discard it.
      if (elements.length === 0 && rowFamiliesFor(findRequest).dom) {
        const domElements = scanDOMForInteractiveElementsWithRefs();
        if (domElements.length > 0) {
          const fallbackCtx: CanonicalFindContext = { transport: 'server' };
          const kept = applyCanonicalFindFilter(domElements, findRequest, fallbackCtx);
          nodes = kept.map((row) => row.element);
          elements = kept.map(({ element: _element, ...data }) => data);
          projection = fallbackCtx.projection;
        }
      }

      // The registry rows' state as the visibility filter read it (once).
      const stateOf = (row: unknown) => reportedState(filterCtx, row as object);
      const materialized = projection
        ? materializeElements(elements, stateOf).map((row, i) => ({
            ...row,
            projection: projectElement(liveElementOf(nodes[i]), projection),
          }))
        : materializeElements(elements, stateOf);
      return success({
        elements: materialized,
        // Folded over exactly the array being returned — see
        // `FindResponse.signature`. `mountEvidence` is the honest half: it
        // tells a driver folding this payload whether its own remount check
        // could see anything.
        signature: computeSnapshotSignature(materialized),
        timestamp: Date.now(),
        total: elements.length,
        durationMs: 0,
        // Rows a media-fact filter could not evaluate (the registry pass's —
        // the DOM fallback carries no media). See `FindResponse.unevaluated`.
        ...(filterCtx.unevaluated ? { unevaluated: filterCtx.unevaluated } : {}),
      }) as unknown as APIResponse<FindResponse>;
    } catch (err) {
      // A refused find is a TYPED failure (behaviour 8), never an empty page.
      if (isFindRefusalError(err)) return error(err.message, err.code);
      return error((err as Error).message, 'FIND_ERROR');
    }
  };

  /**
   * The deadline a batch gives its steps' waits, keyed by the context object
   * the batch hands each step's handler. A `WeakMap` over an object only the
   * batch creates, so no request, header or adapter can set it.
   */
  const batchStepDeadlines = new WeakMap<HandlerContext, number>();

  /**
   * The deadline for the wait after an action on a door that arrived at
   * `arrival` (`performance.now()`): the batch's own when `context` is one a
   * batch made for its step, else arrival plus `MAX_ACTION_WAIT_TIMEOUT_MS`.
   * The executor caps the wait at it (`control/wait-after.ts`), so the
   * handler's own run time counts against the runner's command budget.
   */
  function waitAfterDeadlineOf(arrival: number, context?: HandlerContext): number {
    const batchDeadline = context === undefined ? undefined : batchStepDeadlines.get(context);
    return batchDeadline ?? arrival + MAX_ACTION_WAIT_TIMEOUT_MS;
  }

  const handlers: UIBridgeServerHandlers = {
    // =========================================================================
    // Render Log Handlers
    // =========================================================================

    getRenderLog: async (query?: RenderLogQuery): Promise<APIResponse<RenderLogEntry[]>> => {
      try {
        const typed = typedQuery(query ?? {}, RENDER_LOG_QUERY_TYPES);
        if (!typed.ok) return error(typed.message, 'INVALID_REQUEST');
        if (config.renderLog) {
          const entries = await readRenderLog(config.renderLog, typed.query);
          return entries ? success(entries) : liftInnerFailure(noRenderLog());
        }
        if (!registry.getRenderLog) return liftInnerFailure(noRenderLog());
        return success(selectRenderLogEntries(registry.getRenderLog(), typed.query));
      } catch (err) {
        return error((err as Error).message, 'RENDER_LOG_ERROR');
      }
    },

    clearRenderLog: async (): Promise<APIResponse<void>> => {
      try {
        if (config.renderLog) {
          await config.renderLog.clear();
          return success(undefined);
        }
        if (!registry.clearRenderLog) {
          return liftInnerFailure(noRenderLog('it had nothing to clear'));
        }
        registry.clearRenderLog();
        return success(undefined);
      } catch (err) {
        return error((err as Error).message, 'RENDER_LOG_ERROR');
      }
    },

    captureSnapshot: async (): Promise<APIResponse<unknown>> => {
      try {
        if (config.renderLog) {
          await config.renderLog.captureSnapshot();
          return success({ captured: true, timestamp: Date.now() });
        }
        if (!registry.captureSnapshot) {
          return liftInnerFailure(noRenderLog('no snapshot was captured'));
        }
        return success(registry.captureSnapshot());
      } catch (err) {
        return error((err as Error).message, 'SNAPSHOT_ERROR');
      }
    },

    getRenderLogPath: async (): Promise<APIResponse<{ path: string }>> => {
      return success({ path: config.renderLogPath || '' });
    },

    // =========================================================================
    // Element Handlers
    // =========================================================================

    getElements: async (options?: {
      recency?: string;
      title?: string;
      aria_label?: string;
      text?: string;
      revealsAny?: string;
    }): Promise<APIResponse<ControlSnapshot['elements']>> => {
      try {
        const elements = registry.getAllElements();
        let materialized = materializeElements(elements);

        // Apply case-insensitive substring filters via the shared matcher
        // (uses the accessible-name fallback chain so callers see consistent
        // results across getElements / waitForElementByCondition / relay).
        if (options?.title || options?.aria_label || options?.text || options?.revealsAny) {
          materialized = materialized.filter((el) =>
            matchesElementSelector(el as unknown as MatchableElement, {
              title: options?.title,
              aria_label: options?.aria_label,
              text: options?.text,
              revealsAny: options?.revealsAny,
            })
          );
        }

        return success(materialized);
      } catch (err) {
        return error((err as Error).message, 'ELEMENTS_ERROR');
      }
    },

    rankElements: async (
      request?: ElementQuery
    ): Promise<
      APIResponse<
        Array<{
          id: string;
          score: number;
          reasons: string[];
          element: ControlSnapshot['elements'][0];
        }>
      >
    > => {
      try {
        const elements = registry.getAllElements();
        const materialized = materializeElements(elements) as ControlSnapshot['elements'];
        const matches = findElements(
          materialized as unknown as Parameters<typeof findElements>[0],
          request ?? {}
        );
        return success(
          matches.map((m) => ({
            id: m.id,
            score: m.score,
            reasons: m.reasons,
            element: m.element as unknown as ControlSnapshot['elements'][0],
          }))
        );
      } catch (err) {
        return error((err as Error).message, 'RANK_ELEMENTS_ERROR');
      }
    },

    listWindows: async (): Promise<APIResponse<RunnerWindowsList>> => {
      // Runner-only: enumerating Tauri webview windows is the qontinui-runner's
      // job. A plain React-app server context hosts no runner windows.
      return error<RunnerWindowsList>(
        'listWindows is runner-only — query the qontinui-runner directly (GET /control/runner-windows)',
        'NOT_IMPLEMENTED'
      );
    },

    getElement: async (id: string): Promise<APIResponse<ControlSnapshot['elements'][0]>> => {
      try {
        const element = registry.getElement(id);
        if (!element) {
          const failureDetails = createFailureDetails(
            'UB-ELEM-NOT-FOUND',
            `Element not found: ${id}`,
            {
              elementId: id,
              selectorsTried: [id],
            }
          );
          return {
            success: false,
            error: `Element not found: ${id}`,
            code: 'UB-ELEM-NOT-FOUND',
            data: { failureDetails } as unknown as ControlSnapshot['elements'][0],
            timestamp: Date.now(),
          };
        }
        return success(materializeElements([element])[0]);
      } catch (err) {
        return error((err as Error).message, 'ELEMENT_ERROR');
      }
    },

    /**
     * `GET /control/element/:id/state` — the element's canonical state, in the
     * shape the relay's `getElementState` command answers (`{ id, ...state }`
     * plus the legacy `isVisible` / `isEnabled` / `text` aliases), and — when
     * the query asks — the request-scoped projection (`properties` /
     * `attributes`, comma-separated). A malformed projection is refused
     * (`UB-VALIDATION-ERROR`) before anything is read.
     *
     * A registry entry exposes its state through `getState()`; a DOM-fallback
     * entry carries a built `state`. This handler used to read `.state` only,
     * so on a registry element it answered `success` with no data at all.
     *
     * The query follows the context (`RouteDefinition.queryAfterContext`),
     * which has nothing to scope in process.
     */
    getElementState: async (
      id: string,
      _context?: HandlerContext,
      query?: ElementStateQuery
    ): Promise<APIResponse<unknown>> => {
      try {
        let projection: ElementProjectionRequest | undefined;
        try {
          projection = parseProjectionRequest(query, 'query');
        } catch (err) {
          if (isProjectionRequestError(err)) {
            return error(`element state ${err.message}`, err.code);
          }
          throw err;
        }
        const element = registry.getElement(id) as
          | {
              state?: ElementState;
              getState?: () => ElementState;
              element?: unknown;
              geometry?: unknown;
            }
          | undefined;
        if (!element) {
          // The `document` sentinel names `<html>`, which has no registration:
          // its read answers the projection off it (core/page-sentinel.ts).
          const page = resolvePageSentinel(id, 'read');
          if (page) return success(pageSentinelState(id, page, projection));
          return error(`Element not found: ${id}`, 'NOT_FOUND');
        }
        const state = element.getState?.() ?? element.state;
        return success({
          id,
          ...state,
          isVisible: state?.visible,
          isEnabled: state?.enabled,
          text: state?.textContent,
          // A geometry element has no node of its own: nothing is projected
          // off its host canvas, so each requested name reads unmeasured.
          ...(projection
            ? {
                projection: projectElement(
                  isGeometryElement(element as RegisteredElement)
                    ? null
                    : liveElementOf(element.element),
                  projection
                ),
              }
            : {}),
        });
      } catch (err) {
        return error((err as Error).message, 'ELEMENT_STATE_ERROR');
      }
    },

    getElementReactState: async (id: string): Promise<APIResponse<unknown>> => {
      try {
        // The one projection the page serves too (`../control/extract-react-state.ts`),
        // and the page's not-found: a RETURNED `ELEMENT_NOT_FOUND` for no
        // registration or a gone DOM node, lifted by the shared inner-failure rule.
        const element = registry.getElement(id) as { element?: HTMLElement } | undefined;
        if (!element) {
          return liftInnerFailure(elementNotFound(id, `Element ${id} not found`));
        }
        // A geometry row's `element` is the host it is drawn in, not a node of
        // its own: an entity whose host has detached is gone with it.
        if (!element.element?.isConnected) {
          return liftInnerFailure(elementNotFound(id, `DOM element for ${id} not found`));
        }
        // A geometry element's host canvas fiber is the scene's, not the
        // entity's — the same answer the relay gives.
        if (isGeometryElement(element as RegisteredElement)) {
          return success(geometryNoReactInternals());
        }
        return success(extractReactState(element.element) ?? noReactInternals());
      } catch (err) {
        return error((err as Error).message, 'REACT_STATE_ERROR');
      }
    },

    getElementCapture: async (id: string, query?: ComponentCaptureQuery) =>
      componentCaptureResponse(() =>
        captureComponent(
          registry,
          { kind: 'element', id },
          { props: wantsCaptureProps(query?.props) }
        )
      ),

    /**
     * `POST /control/element/:id/action` — the ONE exported action seam every
     * transport lands on (HTTP adapters, the WebSocket handler, the window
     * scoper, the Next.js route).
     *
     * The request is typed as the whole {@link ControlActionRequest} and
     * **forwarded whole** to the executor. That is load-bearing, not
     * stylistic. This handler used to re-list the fields it forwarded
     * (`{ action, params, waitOptions }`), which meant every field added to
     * `ControlActionRequest` after that line was written was silently dropped
     * on the floor here — the caller's opt-in never reached the executor, the
     * executor did the default thing, and the response came back
     * `success: true` as if the option had been honoured. A dropped opt-in
     * that reports success is worse than an unimplemented one, because it is
     * believed. Do not reintroduce a field list. The one field it keeps back
     * is `captureAfter`, which this handler honours itself (the executor
     * refuses it, `control/request-field-handling.ts`).
     */
    executeElementAction: async (
      id: string,
      request: ControlActionRequest,
      context?: HandlerContext
    ) => {
      const startTime = Date.now();
      const waitAfterDeadline = waitAfterDeadlineOf(performance.now(), context);
      // `waitAfter` from the wire, checked as the executor checks it and bound
      // as `waitOptions` is (`wireWaitAfterRefusal`). Between the two wire
      // checks this keeps the executor's order: `waitAfter` is a request field,
      // so it is answered before `waitOptions`. Both run before the executor's
      // own checks (`params`, then the request-field table), so a request with
      // a defect in each is answered here for its wait first. On a server with
      // no idle detector of its own, only the wait's shape, modifiers and bound
      // are read here, and the executor answers for its target in its own order.
      const waitAfterRefused = wireWaitAfterRefusal(request);
      if (waitAfterRefused) {
        const message = waitAfterRefused.message;
        const refusal: ControlActionResponse = {
          success: false,
          error: message,
          failureDetails: {
            ...createFailureDetails('UB-VALIDATION-ERROR', message, {
              elementId: id,
              durationMs: Date.now() - startTime,
            }),
            context: { action: request?.action, fields: [waitAfterRefused.field] },
          },
          durationMs: Date.now() - startTime,
          timestamp: Date.now(),
          requestId: typeof request?.requestId === 'string' ? request.requestId : undefined,
        };
        const response: APIResponse<ControlActionResponse> = {
          success: false,
          error: message,
          code: 'UB-VALIDATION-ERROR',
          data: refusal,
          timestamp: Date.now(),
        };
        return response;
      }
      // `waitOptions` from the wire, checked as the relay checks it — bound to
      // what the runner's command budget leaves a wait — before the executor
      // runs. The executor checks its shape again, uncapped, for in-process
      // callers.
      const waitOptionsReading = readWaitOptions(request?.waitOptions, {
        maxTimeoutMs: MAX_ACTION_WAIT_TIMEOUT_MS,
      });
      if (!waitOptionsReading.ok) {
        const message = waitOptionsReading.message;
        const requestId = typeof request?.requestId === 'string' ? request.requestId : undefined;
        return {
          success: false,
          error: message,
          code: 'UB-VALIDATION-ERROR',
          data: {
            success: false,
            error: message,
            failureDetails: {
              ...createFailureDetails('UB-VALIDATION-ERROR', message, {
                elementId: id,
                durationMs: Date.now() - startTime,
              }),
              context: { action: request?.action, field: 'waitOptions' },
            },
            durationMs: Date.now() - startTime,
            timestamp: Date.now(),
            requestId,
          },
          timestamp: Date.now(),
        } as unknown as APIResponse<ControlActionResponse>;
      }
      try {
        // Settle before reading the registry — same pattern as
        // getControlSnapshot and the primary aiFind. Without this, a hard
        // navigation leaves the registry empty during the debounce-queue
        // commit window and the lookup fails with ELEMENT_NOT_FOUND even
        // though the DOM node exists.
        await awaitDOMSettled();
        // Pre-flight registry check.
        // A page sentinel ("document", "body", "window") on a scroll bypasses it:
        // the action executor resolves the sentinel through the same shared
        // resolver (core/page-sentinel.ts).
        const isPageScrollSentinel = request.action === 'scroll' && isPageSentinelId(id, 'scroll');
        let element = isPageScrollSentinel ? true : registry.getElement(id);

        // Auto-rediscover: if the element isn't in the registry, refresh the
        // search/NL modules and let the action executor's richer lookup chain
        // (findElementByIdentifier → CTR → discovery cache) take a crack at it
        // before we return ELEMENT_NOT_FOUND. This handles cases where the
        // registry was stale between discover() and executeAction() — e.g.
        // React re-rendered the tree and the client is still using an older
        // ID that maps to a DOM node with a matching data-testid/id attribute.
        if (!element && !isPageScrollSentinel) {
          refreshElements();
          element = registry.getElement(id);
        }

        // `captureAfter` is this route's to honour, not the executor's: the
        // diff is taken here, around the executor, which refuses the field.
        // It asks only when `true`, as every door reads it
        // (`control/request-field-handling.ts`).
        // A request without the key is forwarded as the very object it is; one
        // with it, as a copy of every other field (the rest spread keeps them all).
        const { captureAfter, ...withoutCapture } = request;
        const forwarded: ControlActionRequest =
          'captureAfter' in request ? withoutCapture : request;
        const wantCapture = captureAfter === true;
        // Capture pre-action element states for diffing if captureAfter is requested
        type ElementStateSnapshot = { id: string; state: Record<string, unknown> };
        let preActionStates: Map<string, ElementStateSnapshot> | undefined;
        if (wantCapture) {
          preActionStates = new Map();
          for (const rawEl of registry.getAllElements()) {
            const el = rawEl as { id: string; getState?: () => unknown };
            try {
              if (el.getState) {
                const state = el.getState();
                preActionStates.set(el.id, { id: el.id, state: state as Record<string, unknown> });
              }
            } catch {
              // Skip elements whose state can't be captured
            }
          }
        }

        // Forwarded whole but for `captureAfter` — see the doc comment on this
        // handler. The deadline is an in-process option, never a wire field.
        const result = await actionExecutor.executeAction(id, forwarded, { waitAfterDeadline });

        // Record successful action for undo correlation
        if (
          undoTracker &&
          result &&
          typeof result === 'object' &&
          'success' in result &&
          (result as { success: boolean }).success
        ) {
          // The params the executor ran with. A refused reading never gets
          // here: the executor refused the same request, so it did not succeed.
          const reading = elementActionParams(request);
          undoTracker.recordAction({
            id: `action-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            target: id,
            action: request.action,
            params: reading.ok ? reading.params : undefined,
          });
        }

        // If the action executor returned a failure, enhance with structured details
        if (result && typeof result === 'object' && 'success' in result && !result.success) {
          const actionResult = result as {
            success: boolean;
            error?: string;
            elementState?: unknown;
          };
          // Determine error code based on error message
          let errorCode: UiBridgeErrorCode = 'UB-UNKNOWN-ERROR';
          const errorMsg = actionResult.error?.toLowerCase() || '';

          if (errorMsg.includes('not found')) {
            errorCode = 'UB-ELEM-NOT-FOUND';
          } else if (errorMsg.includes('not visible') || errorMsg.includes('hidden')) {
            errorCode = 'UB-ELEM-NOT-VISIBLE';
          } else if (errorMsg.includes('disabled') || errorMsg.includes('not enabled')) {
            errorCode = 'UB-ELEM-NOT-ENABLED';
          } else if (errorMsg.includes('timeout')) {
            errorCode = 'UB-ACTION-TIMEOUT';
          } else if (errorMsg.includes('blocked')) {
            errorCode = 'UB-ELEM-BLOCKED';
          } else if (errorMsg.includes('interactable')) {
            errorCode = 'UB-ELEM-NOT-INTERACTABLE';
          }

          // The executor's OWN `failureDetails` wins over the message-sniffed
          // one: it carries the typed `errorCode` (`UB-UNSUPPORTED-ACTION`, …)
          // and the `context` bag — an unknown verb's `supportedActions` /
          // `didYouMean` live there. Regenerating it here used to leave the
          // hint only in prose on the HTTP transport.
          const executorDetails = readExecutorFailureDetails(actionResult);
          const failureDetails =
            executorDetails ??
            createFailureDetails(errorCode, actionResult.error || 'Action failed', {
              elementId: id,
              durationMs: Date.now() - startTime,
            });

          // An inner `success: false` must NOT surface as an outer success.
          // This used to be `success({...actionResult, failureDetails})`, i.e.
          // `{ success: true, data: { success: false, … } }` — HTTP 200, outer
          // success, failure buried one level down. Every consumer branches on
          // the envelope, so a refused action was reported as a completed one.
          // Same defect, same fix, as `relayCommand` in `relay-handlers.ts`:
          // the verdict flips, the payload is preserved verbatim under `data`.
          //
          // A handler's own `code` (`TERMINAL_EXITED`) is kept verbatim.
          const rawCode = (actionResult as unknown as { code?: unknown }).code;
          const preservedCode =
            typeof rawCode === 'string' && rawCode.length > 0
              ? (rawCode as UiBridgeErrorCode)
              : ((executorDetails?.errorCode as UiBridgeErrorCode | undefined) ?? errorCode);
          return {
            success: false,
            error: actionResult.error || 'Action failed',
            code: preservedCode,
            data: {
              ...actionResult,
              failureDetails,
            },
            timestamp: Date.now(),
          } as unknown as APIResponse<ControlActionResponse>;
        }

        // Compute changes diff when captureAfter was requested
        if (wantCapture && preActionStates && result && typeof result === 'object') {
          const postElements = registry.getAllElements() as Array<{
            id: string;
            getState?: () => unknown;
          }>;
          const postIds = new Set(postElements.map((el) => el.id));
          const preIds = new Set(preActionStates.keys());

          const appeared = [...postIds].filter((eid) => !preIds.has(eid));
          const disappeared = [...preIds].filter((eid) => !postIds.has(eid));
          const stateChanged: ElementFieldChange[] = [];

          // Compare state fields for elements that exist in both
          const compareFields = [
            'visible',
            'enabled',
            'focused',
            'value',
            'checked',
            'textContent',
          ] as const;
          for (const el of postElements) {
            const pre = preActionStates.get(el.id);
            if (!pre || !el.getState) continue;
            try {
              const postState = el.getState() as Record<string, unknown>;
              const preState = pre.state;
              for (const field of compareFields) {
                const before = preState[field];
                const after = postState[field];
                if (before !== after && (before !== undefined || after !== undefined)) {
                  stateChanged.push({ elementId: el.id, field, before, after });
                }
              }
            } catch {
              // Skip elements whose state can't be read
            }
          }

          const changes: ActionChanges = { appeared, disappeared, stateChanged };
          (result as Record<string, unknown>).changes = changes;
        }

        return success(result) as APIResponse<ControlActionResponse>;
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        const errorCode = codeOfThrown(err);

        const failureDetails = createFailureDetails(errorCode, errorMessage, {
          elementId: id,
          durationMs: Date.now() - startTime,
        });

        return {
          success: false,
          error: errorMessage,
          code: errorCode,
          data: {
            success: false,
            error: errorMessage,
            failureDetails,
            durationMs: Date.now() - startTime,
            timestamp: Date.now(),
          },
          timestamp: Date.now(),
        } as unknown as APIResponse<ControlActionResponse>;
      }
    },

    // Phase 2.1 (plan 2026-05-03) — POST /control/element/:id/expect.
    // Asserts an element predicate. Reuses `evaluateElementPredicate` +
    // `pollWaitForElement` so the predicate semantics stay aligned with
    // `/ai/wait-for-element`. The critical difference: this endpoint
    // returns HTTP 422 + `passed:false` on timeout (instead of 200 +
    // `found:false`) so callers can fail-fast on assertion violations
    // without inspecting the body.
    expectElement: async (
      id: string,
      request: ElementExpectRequest
    ): Promise<APIResponse<ElementExpectResponse>> => {
      const requestedState = request?.state;
      if (typeof requestedState !== 'string') {
        return error("expectElement: 'state' is required", 'VALIDATION_ERROR');
      }
      if (!WAIT_FOR_ELEMENT_STATES.includes(requestedState as WaitForElementState)) {
        return error(
          `expectElement: invalid state '${requestedState}', expected one of ${WAIT_FOR_ELEMENT_STATES.join('|')}`,
          'VALIDATION_ERROR'
        );
      }
      const timeoutMs = Math.min(
        Math.max(typeof request?.timeout === 'number' ? request.timeout : 5000, 0),
        30_000
      );
      const pollMs = Math.max(typeof request?.pollMs === 'number' ? request.pollMs : 100, 10);

      const takeSnapshot = (): ElementSnapshot => {
        try {
          const el = registry.getElement(id) as RegisteredElement | undefined;
          return snapshotFromRegisteredElement(el);
        } catch {
          return { registered: false, state: null };
        }
      };

      const outcome = await pollWaitForElement({
        takeSnapshot,
        predicate: requestedState as WaitForElementState,
        timeoutMs,
        pollMs,
      });

      const observedState = outcome.observed
        ? {
            registered: outcome.observed.registered,
            state: (outcome.observed.state as Record<string, unknown> | null) ?? null,
          }
        : null;

      if (outcome.found) {
        return success<ElementExpectResponse>({
          passed: true,
          observedState,
          durationMs: outcome.durationMs,
        });
      }

      // Critical semantic difference vs `/ai/wait-for-element`: surface the
      // assertion failure as HTTP 422 so callers can fail-fast on the status
      // code rather than parsing the body.
      const failureBody: APIResponse<ElementExpectResponse> = {
        success: true,
        data: {
          passed: false,
          observedState,
          durationMs: outcome.durationMs,
          ...(outcome.visibilityUnmeasured ? VISIBILITY_UNMEASURED_TIMEOUT : {}),
        },
        timestamp: Date.now(),
        httpStatus: 422,
      };
      return failureBody;
    },

    // =========================================================================
    // Component Handlers
    // =========================================================================

    getComponents: async (): Promise<
      APIResponse<{ components: ControlSnapshot['components'] }>
    > => {
      try {
        const components = registry.getAllComponents().map(annotateComponentWithInvocationPaths);
        // F2 (Direction B): `data` is `{components: [...]}` so the envelope
        // matches the runner's direct `/ui-bridge/control/components` route.
        return success({ components: components as ControlSnapshot['components'] });
      } catch (err) {
        return error((err as Error).message, 'COMPONENTS_ERROR');
      }
    },

    getComponent: async (id: string): Promise<APIResponse<ControlSnapshot['components'][0]>> => {
      try {
        const component = registry.getComponent(id);
        if (!component) {
          return error(componentNotFoundMessage(id), 'NOT_FOUND');
        }
        return success(
          annotateComponentWithInvocationPaths(component) as ControlSnapshot['components'][0]
        );
      } catch (err) {
        return error((err as Error).message, 'COMPONENT_ERROR');
      }
    },

    getComponentState: async (
      id: string
    ): Promise<
      APIResponse<{
        state: Record<string, unknown>;
        computed: Record<string, unknown>;
        timestamp: number;
      }>
    > => {
      try {
        // First check if the component exists
        const component = registry.getComponent(id);
        if (!component) {
          return error(componentNotFoundMessage(id), 'NOT_FOUND');
        }

        // Use registry's getComponentState if available
        if (registry.getComponentState) {
          const stateResponse = registry.getComponentState(id);
          if (!stateResponse) {
            return error(componentNotFoundMessage(id), 'NOT_FOUND');
          }
          return success(stateResponse);
        }

        // Fallback: component exists but doesn't expose state
        const comp = component as {
          getState?: () => Record<string, unknown>;
          getComputed?: () => Record<string, unknown>;
        };
        return success({
          state: comp.getState?.() ?? {},
          computed: comp.getComputed?.() ?? {},
          timestamp: Date.now(),
        });
      } catch (err) {
        return error((err as Error).message, 'COMPONENT_STATE_ERROR');
      }
    },

    getComponentCapture: async (id: string, query?: ComponentCaptureQuery) =>
      componentCaptureResponse(() =>
        captureComponent(
          registry,
          { kind: 'component', id },
          { props: wantsCaptureProps(query?.props) }
        )
      ),

    executeComponentAction: async (
      id: string,
      request: ComponentActionRequest,
      context?: HandlerContext
    ) => {
      const waitAfterDeadline = waitAfterDeadlineOf(performance.now(), context);
      const refused = componentWaitAfterRefused(id, request);
      if (refused) return refused;
      try {
        // The request whole, and the deadline as an in-process option. See
        // `ActionExecutorLike` above.
        const result = await actionExecutor.executeComponentAction(id, request, {
          waitAfterDeadline,
        });
        return success(result) as APIResponse<ComponentActionResponse>;
      } catch (err) {
        return error((err as Error).message, 'COMPONENT_ACTION_ERROR');
      }
    },

    // `POST /control/component/:id/action/:actionId`: the route's own handler,
    // whose parameters match its URL params (see `invokeComponentAction` in
    // `types.ts`). The body becomes the same request `executeComponentAction`
    // takes; routing fields never become params.
    invokeComponentAction: async (
      id: string,
      actionId: string,
      body?: Record<string, unknown>
    ): Promise<APIResponse<ComponentActionResponse>> => {
      const waitAfterDeadline = waitAfterDeadlineOf(performance.now());
      const { request } = componentActionInvocation(actionId, body);
      const refused = componentWaitAfterRefused(id, request);
      if (refused) return refused;
      try {
        const result = await actionExecutor.executeComponentAction(id, request, {
          waitAfterDeadline,
        });
        return success(result) as APIResponse<ComponentActionResponse>;
      } catch (err) {
        return error((err as Error).message, 'COMPONENT_ACTION_ERROR');
      }
    },

    // D3 Effect Calculus, Phase 6 — `POST
    // /control/component/:id/action/:actionId/predict`. Delegates to the
    // executor; this handler owns only the body normalization and the
    // envelope, because everything that decides the ANSWER (signature
    // resolution, the pre-snapshot, the lint) needs the registry and the
    // snapshot pipeline the executor already owns.
    predictComponentAction: async (
      id: string,
      actionId: string,
      request?: ComponentActionPredictRequest & Record<string, unknown>
    ) => {
      if (!actionExecutor.predictComponentAction) {
        // A wiring gap, said as one. See `ActionExecutorLike` for why this is
        // never smoothed into a `predicted: null` answer.
        return error(
          'This UI Bridge host does not support effect prediction: its action executor ' +
            'implements no `predictComponentAction`. This is NOT a statement about the ' +
            `action "${id}.${actionId}" — nothing was evaluated, so nothing here says it ` +
            'is safe to invoke.',
          // Canonical code, not an ad-hoc `PREDICT_UNSUPPORTED`: `error()`
          // runs every code through `mapInternalErrorCode`, and an unknown
          // one that does not end in `_ERROR` degrades to
          // `UB-UNKNOWN-ERROR` — which would report a KNOWN, precisely
          // diagnosed wiring gap as an unknown fault.
          'UB-UNSUPPORTED-ACTION'
        );
      }
      try {
        const result = await actionExecutor.predictComponentAction(
          id,
          actionId,
          normalizePredictBody(request)
        );
        return success(result) as APIResponse<ComponentActionPredictResponse>;
      } catch (err) {
        return error((err as Error).message, 'COMPONENT_ACTION_PREDICT_ERROR');
      }
    },

    // =========================================================================
    // Find/Discovery Handlers
    // =========================================================================

    find: findHandler,

    // Vision pipeline (Phase 2 of plan 2026-05-13) — direct-mode stubs.
    // Real implementations live in the runner; the SDK exposes the routes
    // for type-completeness and returns `RUNNER_REQUIRED` when mounted
    // without a runner backing, which the diagnostics mapper turns into
    // `UB-CAPABILITY-UNAVAILABLE` — this build does not serve the route; it
    // is not an action a guard rejected. The success payloads the runner
    // serves are typed in `../vision/wire` (see `UIBridgeServerHandlers`).
    visionCapture: async (_request?: VisionCaptureRequest) => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    visionAnnotate: async (_request?: VisionCaptureRequest) => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    visionDiff: async (_request?: Record<string, unknown>) => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    visionRaw: async (_request?: VisionRawRequest) => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    visionCacheStream: async (_sha256: string) => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    visionHealth: async () => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    // Phase 4 — text-bearing outputs.
    visionExtract: async (_request?: Record<string, unknown>) => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    visionDescribe: async (_request?: Record<string, unknown>) => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    // Phase 6 — analyzers + assertion DSL + baselines.
    visionAnalyze: async (_request?: Record<string, unknown>) => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    // Evaluated in the page by vision/dom-assertions.ts — the same function the
    // browser relay calls (react/commandHandlers.ts, `visionAssert`), so one
    // model answers whichever transport reaches the page. A malformed body is
    // UB-VALIDATION-ERROR; anything the page cannot measure is an `unknown`
    // result, not an error.
    visionAssert: async (
      request?: Record<string, unknown>
    ): Promise<APIResponse<VisionAssertResponse>> => {
      try {
        return success(evaluateVisionAssertions(registry, request));
      } catch (err) {
        return error(
          (err as Error).message,
          err instanceof VisionAssertRequestError ? err.code : 'VISION_ASSERT_ERROR'
        );
      }
    },

    visionBaseline: async (_request?: Record<string, unknown>) => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    visionBaselinesList: async () => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    visionMutationOccurred: async () => {
      return error('route is runner-direct, mount the runner', 'RUNNER_REQUIRED');
    },

    /**
     * @deprecated Use {@link find} instead. `discover` is a back-compat alias
     * that IS the find handler — same behavior, same error codes.
     * Will be removed in a future major version.
     */
    discover: findHandler,

    getControlSnapshot: async (request?: {
      targetTabId?: string;
      url?: string;
      skipSettle?: boolean | string;
      settleTimeout?: number | string;
      /**
       * Item 1: when true, filter `kind: "content"` entries out of the
       * snapshot's `elements` array. Default false — new semantic content
       * entries are returned by default so authors get richer snapshots
       * without changing any caller code. GET query params arrive as
       * strings, so accept `'true'` alongside a real boolean.
       */
      interactiveOnly?: boolean | string;
      /** snake_case alias for interactiveOnly (match find/discover). */
      interactive_only?: boolean | string;
      /**
       * Manual-test remediation 2026-05-10 (Item 2): when true, keep only
       * elements that report disabled by ANY signal in the snapshot's
       * `state`:
       *   - `state.disabled === true`
       *   - `state.ariaDisabled === "true"`
       *   - `state.enabled === false` (current SDK emits `enabled`, not
       *     `disabled` — keep the predicate broad so the filter is useful
       *     against today's snapshot shape).
       * Surfaced because validating the 0.3.7 disabled-state click
       * pre-check needed a way to find a disabled target without walking
       * the full snapshot. Other top-level snapshot metadata (route,
       * activeTab, registration, viewport, errorSummary, page, …) is
       * preserved unchanged. GET query params arrive as strings, so accept
       * `'true'` / `'1'` alongside the boolean.
       */
      withDisabledOnly?: boolean | string;
      /** snake_case alias for withDisabledOnly. */
      with_disabled_only?: boolean | string;
    }): Promise<APIResponse<ControlSnapshot>> => {
      try {
        // GET query params arrive as strings from standalone server
        const shouldSkip = request?.skipSettle === true || request?.skipSettle === 'true';
        if (!shouldSkip) {
          const timeout =
            typeof request?.settleTimeout === 'string'
              ? parseInt(request.settleTimeout, 10) || undefined
              : request?.settleTimeout;
          await awaitDOMSettled(timeout);
        }
        const snapshot = registry.createSnapshot();
        // Item 1: `?interactiveOnly=true` is an opt-in filter that drops
        // every `kind: "content"` entry — useful for legacy callers that
        // walk `elements` expecting actionable items. Default (absent or
        // `false`) keeps content entries in so new tests can assert on
        // card/badge text alongside interactive elements.
        const wantInteractiveOnly =
          request?.interactiveOnly === true ||
          request?.interactiveOnly === 'true' ||
          request?.interactive_only === true ||
          request?.interactive_only === 'true';
        if (wantInteractiveOnly) {
          snapshot.elements = snapshot.elements.filter(
            (e: unknown) => (e as { kind?: string }).kind !== 'content'
          );
        }

        // Fix snapshot/discover discrepancy: createSnapshot() sometimes returns
        // an empty elements[] field even when registry.getAllElements() has
        // entries (observed during rapid navigation when the snapshot's
        // internal serialization lags behind registration events). Fall back
        // to getAllElements() before the DOM scan so callers get a
        // registry-consistent view that matches discover()'s output.
        if (snapshot.elements.length === 0) {
          const registryElements = registry.getAllElements();
          if (registryElements.length > 0) {
            snapshot.elements = materializeElements(registryElements);
          }
        }

        // DOM fallback: when both the snapshot and registry have no elements,
        // populate from a live DOM scan. Route through materializeElements
        // (same as the find/discover handlers) so scanned entries carry the
        // computed state/identifier plus the synthesized canonical
        // registeredAt/mounted fields — a raw scan result would break the
        // canonical-superset contract on exactly the zero-registration case
        // the fallback exists for.
        if (snapshot.elements.length === 0) {
          const domElements = scanDOMForInteractiveElements();
          if (domElements.length > 0) {
            snapshot.elements = materializeElements(domElements as unknown[]);
          }
        }

        // Manual-test remediation 2026-05-10 (Item 2): apply the
        // `withDisabledOnly` filter AFTER the materialize/DOM-fallback chain
        // so registry-empty snapshots can still surface disabled DOM nodes.
        // Keeps elements that are disabled by ANY signal the SDK might
        // surface in `state`:
        //   - `state.disabled === true` (native DOM `disabled` property)
        //   - `state.ariaDisabled === true` (the `aria-disabled` attribute);
        //     the `'true'` STRING form is still matched for records produced
        //     by a pre-R8 SDK that passed the raw attribute through
        //   - `state.enabled === false` (the derived fold of the two).
        // Every current serializer emits all three, but a snapshot may have
        // been produced by an older SDK, so all three arms stay live.
        const wantDisabledOnly =
          request?.withDisabledOnly === true ||
          request?.withDisabledOnly === 'true' ||
          request?.withDisabledOnly === '1' ||
          request?.with_disabled_only === true ||
          request?.with_disabled_only === 'true' ||
          request?.with_disabled_only === '1';
        if (wantDisabledOnly) {
          snapshot.elements = snapshot.elements.filter((e: unknown) => {
            const s = (e as { state?: Record<string, unknown> }).state ?? {};
            return (
              s.disabled === true ||
              s.ariaDisabled === true ||
              s.ariaDisabled === 'true' ||
              s.enabled === false
            );
          });
        }

        // Enrich snapshot with error summary if capture is available
        // Not from a capture that has stopped: this summary is of the present.
        if (consoleCapture && isRecording(consoleCapture)) {
          const thirtySecondsAgo = Date.now() - 30_000;
          const recentErrors = consoleCapture.getConsoleSince(thirtySecondsAgo);
          const errorCount = recentErrors.filter(
            (e) => e.level === 'error' || e.level === 'unhandledrejection'
          ).length;
          const warningCount = recentErrors.filter((e) => e.level === 'warn').length;

          // Find most critical recent error
          const criticalError = recentErrors.find(
            (e) => e.level === 'error' || e.level === 'unhandledrejection'
          );

          // Detect framework error overlays (Next.js, Vite, React error boundary)
          const errorOverlays = hasFullEventAPI(consoleCapture)
            ? (consoleCapture.getFrameworkOverlays?.() ?? [])
            : [];
          const hasVisibleOverlay = errorOverlays.length > 0;

          snapshot.errorSummary = {
            errorCount,
            warningCount,
            mostRecentError: criticalError
              ? {
                  message: criticalError.message,
                  timestamp: criticalError.timestamp,
                  sourceLocation: extractSourceLocation(criticalError.stack),
                }
              : undefined,
            health: hasVisibleOverlay
              ? 'broken'
              : errorCount === 0
                ? 'healthy'
                : errorCount <= 2 && !recentErrors.some((e) => e.level === 'unhandledrejection')
                  ? 'degraded'
                  : 'broken',
            errorOverlays: hasVisibleOverlay ? errorOverlays : undefined,
          };
        }

        // Snapshot enrichment for the seven canonical tracker fields
        // (page, modalStack, toasts, relationships, dragDrop, undoRedo,
        // shortcuts) is now driven by `registry.createSnapshot()` itself —
        // any host that mounts `<UIBridgeProvider>` wires those trackers
        // through `registry.setEnrichers(...)` once at startup. The handler
        // config still accepts tracker fields for non-snapshot paths
        // (`recordAction`, `/control/undo`, `/control/redo`); see
        // CreateHandlersConfig JSDoc for the deprecation note.

        // Page-context fallback: handlers.ts can be used standalone (no React
        // provider, so no `navigationTracker` enricher was ever wired). When
        // the registry didn't populate `snapshot.page`, fill it in from
        // window.location so external HTTP consumers always get a baseline
        // page shape.
        if (!snapshot.page && typeof window !== 'undefined') {
          snapshot.page = {
            url: window.location.href,
            title: document.title,
            pathname: window.location.pathname,
            search: window.location.search,
            hash: window.location.hash,
            recentNavigations: [],
          };
        }

        // Enrich snapshot with viewport/scroll context
        if (typeof window !== 'undefined') {
          // Read the page's real scroll container: where `<body>` scrolls
          // itself the window never moves, so a window-only read would say
          // the page cannot scroll at all.
          snapshot.viewport = pageViewportContext();
        }

        return success(snapshot);
      } catch (err) {
        return error((err as Error).message, 'SNAPSHOT_ERROR');
      }
    },

    // =========================================================================
    // Workflow Handlers
    // =========================================================================

    getWorkflows: async (): Promise<APIResponse<ControlSnapshot['workflows']>> => {
      try {
        const workflows = registry.getAllWorkflows?.() ?? [];
        return success(workflows as ControlSnapshot['workflows']);
      } catch (err) {
        return error((err as Error).message, 'WORKFLOWS_ERROR');
      }
    },

    runWorkflow: async (id: string, request?: unknown) => {
      try {
        // Soft check — the runner has its own workflow database,
        // so a missing registry entry is not a blocker.
        const workflow = registry.getWorkflow?.(id);
        if (!workflow) {
          console.warn(
            `[handlers] Workflow "${id}" not in local registry — proxying to runner anyway`
          );
        }

        // Proxy to runner's unified workflow execution engine: every field its
        // run route reads (`RunUnifiedWorkflowRequest`), and none of the
        // adapters' routing keys (`tabId`, the caller's user id).
        const req = (request && typeof request === 'object' ? request : {}) as Record<
          string,
          unknown
        >;
        const answer = await callWorkflowRunner(
          `/unified-workflows/${encodeURIComponent(id)}/run`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              overrides: req.overrides,
              arguments: req.arguments,
              force_fresh_start: req.forceFreshStart ?? req.force_fresh_start ?? false,
              task_run_id: req.taskRunId ?? req.task_run_id,
              monitor_index: req.monitorIndex ?? req.monitor_index,
            }),
          }
        );
        if (!answer.ok) return error(answer.error, answer.code);
        const result = answer.body;
        if (result.success === false) {
          return error(
            result.error || `Runner answered success:false starting workflow ${id}`,
            'WORKFLOW_ERROR'
          );
        }

        const data = result.data || result;
        // The run has only started on the runner, so its verdict is read as a
        // RUNNING run's: failed if the start answer says so, else
        // unknown(not_reported) — never a pass taken from a start payload.
        // Its status agrees: `failed` beside a failed verdict, else `running`.
        const verdict = startedRunVerdict(data);
        return success({
          // The runner's id, or none: an invented id names no run, and a
          // poll by it would wait out its whole budget on nothing.
          runId: data.task_run_id || data.execution_id || '',
          workflowId: id,
          status: verdict.outcome === 'failed' ? ('failed' as const) : ('running' as const),
          ...verdict,
          startedAt: Date.now(),
          steps: [],
          totalSteps: 0,
        }) as APIResponse<WorkflowRunResponse>;
      } catch (err) {
        return error((err as Error).message, 'WORKFLOW_ERROR');
      }
    },

    getWorkflowStatus: async (runId: string) => {
      try {
        // Proxy to runner's task run status
        const answer = await callWorkflowRunner(`/task-runs/${encodeURIComponent(runId)}`);
        if (!answer.ok) return error(answer.error, answer.code);
        const result = answer.body;
        if (result.success === false) {
          return error(
            result.error || `Runner answered success:false for run ${runId}`,
            'WORKFLOW_STATUS_ERROR'
          );
        }

        const data = result.data || result;
        return success({
          runId,
          workflowId: data.workflow_id || data.workflowId || '',
          status: runnerRunStatus(data.status),
          steps: data.steps || [],
          totalSteps: data.total_steps || data.totalSteps || 0,
          currentStep: data.current_step || data.currentStep,
          startedAt: data.created_at ? new Date(data.created_at).getTime() : Date.now(),
          completedAt: data.completed_at ? new Date(data.completed_at).getTime() : undefined,
          durationMs: data.duration_ms || data.durationMs,
          ...runnerRunVerdict(data),
          error: data.error,
        }) as APIResponse<WorkflowRunResponse>;
      } catch (err) {
        return error((err as Error).message, 'WORKFLOW_STATUS_ERROR');
      }
    },

    // =========================================================================
    // Debug Handlers
    // =========================================================================

    getActionHistory: async (query?: {
      limit?: string | number;
    }): Promise<APIResponse<unknown[]>> => {
      try {
        const history: unknown[] | undefined = config.metrics
          ? config.metrics.getHistory()
          : registry.getActionHistory?.();
        if (!history) return liftInnerFailure(noActionHistory());
        const limit = Number(query?.limit) || 0;
        const limited = limit > 0 ? history.slice(-limit) : history;
        return success(limited);
      } catch (err) {
        return error((err as Error).message, 'ACTION_HISTORY_ERROR');
      }
    },

    // D3 Effect Calculus (Phase 2) — read-only recent predict-then-verify
    // cycles from the process-global effect store. Newest-first.
    getRecentEffects: async (options?: {
      limit?: number;
    }): Promise<APIResponse<EffectRecordEntry[]>> => {
      try {
        // The page's command (`../react/history-commands.ts`), `limit` coercion included.
        const answer = recentEffectsCommand(options ?? {});
        if (isHistoryCommandFailure(answer)) return historyFailureResponse(answer);
        return success(answer);
      } catch (err) {
        return error((err as Error).message, 'RECENT_EFFECTS_ERROR');
      }
    },

    getMetrics: async (): Promise<APIResponse<unknown>> => {
      try {
        const metrics = (config.metrics
          ? config.metrics.getMetrics()
          : registry.getMetrics?.()) ?? {
          elementCount: registry.getAllElements().length,
          componentCount: registry.getAllComponents().length,
        };
        return success(metrics);
      } catch (err) {
        return error((err as Error).message, 'METRICS_ERROR');
      }
    },

    highlightElement: async (id: string): Promise<APIResponse<void>> => {
      try {
        registry.highlightElement?.(id);
        return success(undefined);
      } catch (err) {
        return error((err as Error).message, 'HIGHLIGHT_ERROR');
      }
    },

    getElementTree: async (): Promise<APIResponse<unknown>> => {
      try {
        const tree = registry.getElementTree?.() ?? { root: null, elements: [] };
        return success(tree);
      } catch (err) {
        return error((err as Error).message, 'ELEMENT_TREE_ERROR');
      }
    },

    getConsoleErrors: async (params?: {
      since?: number;
      sinceId?: number;
      limit?: number;
      group?: boolean;
      groupBy?: 'fingerprint' | 'message' | 'source';
    }): Promise<
      APIResponse<
        | {
            errors: CapturedError[];
            count: number;
            nextSinceId?: number;
            droppedCount?: number;
            bufferedCount?: number;
          }
        | { groups: unknown[]; totalErrors: number; totalGroups: number }
      >
    > => {
      try {
        // Typed first: a string `limit` would flip `getConsoleRecent` to its
        // options-object overload (its answer then became `errors`), and a
        // string `sinceId` failed the `number` test and was ignored. A value
        // that does not parse is refused, naming the key.
        const typed = typedQuery(params ?? {}, CONSOLE_ERRORS_QUERY_TYPES);
        if (!typed.ok) return error(typed.message, 'INVALID_REQUEST');
        params = typed.query;

        // Flat and grouped alike: no capture means the errors are UNKNOWN —
        // the same failure the relay transport answers.
        if (!consoleCapture) {
          return liftInnerFailure(noCapture(CONSOLE_UNKNOWN, NO_CONSOLE_CAPTURE));
        }

        // Cursor path — `sinceId` takes precedence over the legacy `since`
        // timestamp filter. The cursor variant returns the richer
        // ConsoleRecentResponse shape, which we surface additively so
        // existing callers that ignore the new fields keep working.
        if (typeof params?.sinceId === 'number' || !params?.group) {
          const hasNewApi =
            consoleCapture &&
            typeof (consoleCapture as { getConsoleRecent?: unknown }).getConsoleRecent ===
              'function';

          if (
            typeof params?.sinceId === 'number' &&
            hasNewApi &&
            // The new signature accepts an options object — detect by trying it.
            // The legacy numeric signature just returns CapturedError[], which
            // we'd also detect via Array.isArray below.
            true
          ) {
            const response = (
              consoleCapture as unknown as {
                getConsoleRecent: (opts: { sinceId?: number; limit?: number }) => {
                  errors: CapturedError[];
                  nextSinceId: number;
                  droppedCount: number;
                  bufferedCount: number;
                };
              }
            ).getConsoleRecent({
              sinceId: params.sinceId,
              limit: params.limit,
            });
            if (response && !Array.isArray(response) && 'errors' in response) {
              if (!params?.group) {
                return answerFromCapture(consoleCapture, CONSOLE_UNKNOWN, response.errors, {
                  errors: response.errors,
                  count: response.errors.length,
                  nextSinceId: response.nextSinceId,
                  droppedCount: response.droppedCount,
                  bufferedCount: response.bufferedCount,
                });
              }
            }
          }
        }

        const errors = params?.since
          ? consoleCapture.getConsoleSince(params.since)
          : consoleCapture.getConsoleRecent(params?.limit ?? 50);

        if (!params?.group) {
          // Attempt to surface buffer stats additively. The new BrowserEventCapture
          // exposes these via a one-arg-object getConsoleRecent; fall back to the
          // legacy shape (no stats) when the capture source doesn't support it.
          let nextSinceId: number | undefined;
          let droppedCount: number | undefined;
          let bufferedCount: number | undefined;
          try {
            const maybe = (
              consoleCapture as unknown as {
                getConsoleRecent?: (opts: unknown) => unknown;
              }
            ).getConsoleRecent?.({
              sinceId: 0,
              limit: params?.limit ?? 50,
            });
            if (
              maybe &&
              typeof maybe === 'object' &&
              !Array.isArray(maybe) &&
              'errors' in (maybe as Record<string, unknown>)
            ) {
              const m = maybe as {
                nextSinceId?: number;
                droppedCount?: number;
                bufferedCount?: number;
              };
              nextSinceId = m.nextSinceId;
              droppedCount = m.droppedCount;
              bufferedCount = m.bufferedCount;
            }
          } catch {
            /* ignore — legacy capture shape */
          }

          return answerFromCapture(consoleCapture, CONSOLE_UNKNOWN, errors, {
            errors,
            count: errors.length,
            ...(nextSinceId !== undefined ? { nextSinceId } : {}),
            ...(droppedCount !== undefined ? { droppedCount } : {}),
            ...(bufferedCount !== undefined ? { bufferedCount } : {}),
          });
        }

        // Grouped mode: delegate to the relay/IPC which handles grouping
        // For direct (non-relay) mode, do grouping here
        const groupBy = params.groupBy ?? 'fingerprint';
        const { computeFingerprint: fp, extractSourceLocation: extractSrc } =
          await import('../debug/error-fingerprint');
        const { getEventStack: getStack } = await import('../debug/shared-utils');

        // Get raw events for grouping (consoleCapture may be full BrowserEventCapture)
        let rawEvents: AnyCapturedEvent[] = [];
        if (hasFullEventAPI(consoleCapture)) {
          rawEvents = (
            params.since
              ? consoleCapture.getSince(params.since)
              : consoleCapture.getRecent((params.limit ?? 50) * 10)
          ).filter((e: AnyCapturedEvent) => e.type === 'console' || e.type === 'hmr');
        }

        if (rawEvents.length === 0) {
          // Fallback: return errors as single-item groups
          const groups = errors.map((e) => ({
            fingerprint: `msg:${e.message}`,
            count: 1,
            firstSeen: e.timestamp,
            lastSeen: e.timestamp,
            level: e.level,
            message: e.message,
            source: undefined as string | undefined,
            sample: e,
          }));
          return answerFromCapture(consoleCapture, CONSOLE_UNKNOWN, errors, {
            groups,
            totalErrors: errors.length,
            totalGroups: groups.length,
          });
        }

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
        const order: string[] = [];

        for (const event of rawEvents) {
          let key: string;
          if (groupBy === 'message') {
            key = `msg:${(event as { message?: string }).message ?? ''}`;
          } else if (groupBy === 'source') {
            key = `src:${extractSrc(getStack(event)) ?? 'unknown'}`;
          } else {
            key = fp(event);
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
            const src = extractSrc(getStack(event));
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
            order.push(key);
          }
        }

        const groups = order.map((k) => groupMap.get(k)!);
        return answerFromCapture(consoleCapture, CONSOLE_UNKNOWN, rawEvents, {
          groups,
          totalErrors: rawEvents.length,
          totalGroups: groups.length,
        });
      } catch (err) {
        return error((err as Error).message, 'CONSOLE_ERRORS_ERROR');
      }
    },

    clearConsoleErrors: async (): Promise<APIResponse<{ cleared: boolean }>> => {
      try {
        if (!consoleCapture) {
          return success({ cleared: false });
        }
        consoleCapture.clear();
        return success({ cleared: true });
      } catch (err) {
        return error((err as Error).message, 'CONSOLE_CLEAR_ERROR');
      }
    },

    // =========================================================================
    // AI-Native Handlers
    // =========================================================================

    aiSearch: async (criteria: SearchCriteria): Promise<APIResponse<SearchResponse>> => {
      try {
        // Refresh elements before search
        refreshElements();
        // Support callers that pass { query: "..." } instead of structured SearchCriteria.
        // Map the query field to text so the search engine can match against it.
        const resolved: SearchCriteria = { ...criteria };
        if (!resolved.text && (criteria as { query?: string }).query) {
          resolved.text = (criteria as { query?: string }).query;
          if (resolved.fuzzy === undefined) {
            resolved.fuzzy = true;
          }
        }
        const response = searchEngine.search(resolved);
        return success(response);
      } catch (err) {
        return error((err as Error).message, 'AI_SEARCH_ERROR');
      }
    },

    aiFind: async (request: {
      query: string;
      context?: FindContext;
      confidenceThreshold?: number;
      /**
       * Skip the pre-read DOM-settle wait. Default false. The settle wait
       * matches what `/control/snapshot`, `/control/find`, and
       * `/control/discover` do before reading the registry — without it,
       * `aiFind` could read the registry mid-populate during hot navigation
       * or auto-register settle and see strictly fewer elements than the
       * snapshot endpoint, which is exactly the divergence symptom this
       * code path was previously producing.
       */
      skipSettle?: boolean;
      /** Optional override for the settle wait timeout in ms (default 500). */
      settleTimeout?: number;
      /**
       * If true, populate `FindResultNotFound.alternatives` with the closest
       * sub-threshold candidates so callers can diagnose why nothing
       * matched. Behind a flag because the diagnostic requires a relaxed
       * second search pass and inflates response size.
       */
      debug?: boolean;
      /**
       * B2 — strict literal-match mode. When `true`, only elements with a
       * case-insensitive exact match on id / labelText / ariaLabel /
       * textContent / title / placeholder / value / name are returned;
       * no fuzzy fallback. If no element matches literally, the response
       * is `found: false`. Default `false` keeps the fuzzy path.
       */
      strict?: boolean;
    }): Promise<APIResponse<FindResult>> => {
      try {
        // Wait for the DOM to quiesce before refreshing elements so we read
        // a stable registry — same pattern used by `find`, `discover`, and
        // `getControlSnapshot`. Without this, in-flight registrations from
        // a route change or first-paint settle aren't visible yet and the
        // search engine sees a smaller element set than the snapshot
        // endpoint observed moments later.
        if (!request.skipSettle) {
          await awaitDOMSettled(request.settleTimeout);
        }

        // Refresh elements before search
        refreshElements();

        // Build context, auto-detecting active modal if not provided
        const context: FindContext = { ...request.context };
        if (!context.activeModalId && modalDetector) {
          try {
            const modalStack = modalDetector.detect();
            if (modalStack.modals.length > 0) {
              const topModal = modalStack.modals[modalStack.modals.length - 1];
              context.activeModalId = topModal.id;
            }
          } catch {
            // Modal detection failed — proceed without modal context
          }
        }

        const result = find(request.query, searchEngine, {
          context,
          confidenceThreshold: request.confidenceThreshold,
          pickFirst: true,
          debug: request.debug === true,
          strict: request.strict === true,
        });

        return success(result);
      } catch (err) {
        return error((err as Error).message, 'AI_FIND_ERROR');
      }
    },

    aiExecute: async (request: NLActionRequest): Promise<APIResponse<NLActionResponse>> => {
      try {
        // Settle the DOM before reading elements, mirroring `aiFind`. The
        // withDiff path below feeds settle config to changeTracker, which
        // settles inside `executeWithDiff`; for the plain path here we
        // settle once up front so the search engine sees the same element
        // set as `/control/snapshot` and `/ai/find`.
        const reqExtra = request as NLActionRequest & {
          skipSettle?: boolean;
          settleTimeout?: number;
          settleMinStable?: number;
          scope?: string;
          withDiff?: boolean;
          summaryBudget?: number;
          analyzeStructured?: boolean;
          timeline?: boolean;
          timelineInterval?: number;
          expectStates?: string[];
          withinMs?: number;
        };
        if (!reqExtra.skipSettle && !reqExtra.withDiff) {
          await awaitDOMSettled(reqExtra.settleTimeout);
        }

        // Refresh elements before execution
        refreshElements();

        // If withDiff requested, use change tracker for integrated diffing
        if (reqExtra.withDiff) {
          const diffResult = await changeTracker.executeWithDiff({
            instruction: request.instruction,
            timeout: request.timeout,
            confidenceThreshold: request.confidenceThreshold,
            settleTimeout: reqExtra.settleTimeout,
            settleMinStable: reqExtra.settleMinStable,
            scope: reqExtra.scope,
            categorize: true,
            summaryBudget: reqExtra.summaryBudget,
            analyzeStructured: reqExtra.analyzeStructured,
            // The interaction timeline: default-on, `timeline: false` opts out.
            timeline: reqExtra.timeline,
            timelineInterval: reqExtra.timelineInterval,
            expectStates: reqExtra.expectStates,
            withinMs: reqExtra.withinMs,
          });

          // The NL action's response with the diff merged in — the same shape
          // the relay transport answers. The action's verdict is the
          // envelope's: a failed action is an OUTER failure (as
          // `executeWithDiff` reports it), with the merged result under `data`.
          const merged = mergeNLActionWithDiff(diffResult);
          if (!merged.actionSuccess) {
            const inner = describeInnerFailure(
              diffResult.actionResult,
              'The action did not report success and supplied no error message.'
            );
            return {
              success: false,
              error: inner.message,
              code: inner.code as UiBridgeErrorCode,
              data: merged,
              timestamp: Date.now(),
            };
          }
          return success(merged);
        }

        const result = await nlExecutor.execute(request);
        // The action's verdict is the envelope's, strictly (only a literal
        // `success: true` succeeded): a failed NL action is an OUTER failure,
        // the full response kept under `data` as diagnostic.
        if (result?.success !== true) {
          const inner = describeInnerFailure(
            result,
            'The action did not report success and supplied no error message.'
          );
          return {
            success: false,
            error: inner.message,
            code: inner.code as UiBridgeErrorCode,
            data: result,
            timestamp: Date.now(),
          };
        }
        return success(result);
      } catch (err) {
        if (err instanceof ChangeTrackerRequestError) return error(err.message, err.code);
        return error((err as Error).message, 'AI_EXECUTE_ERROR');
      }
    },

    aiAssert: async (
      request: AssertionRequest & { assertion?: string }
    ): Promise<APIResponse<AssertionResult>> => {
      try {
        // Support natural language assertions: {assertion: "a button exists"} →
        // {target, type}. A request that names nothing to check is refused
        // (UB-VALIDATION-ERROR) before anything waits or reads.
        const normalized = normalizeAssertion(request);
        // Same settle-then-read pattern as aiFind/aiExecute so mid-navigation
        // assertions don't observe a stale registry.
        const reqAny = request as unknown as { skipSettle?: boolean; settleTimeout?: number };
        if (!reqAny.skipSettle) {
          await awaitDOMSettled(reqAny.settleTimeout);
        }
        // Refresh elements before assertion
        refreshElements();
        const result = await assertionExecutor.assert(normalized);
        return success(result);
      } catch (err) {
        if (isAssertionRequestError(err)) return error(err.message, err.code);
        return error((err as Error).message, 'AI_ASSERT_ERROR');
      }
    },

    aiAssertBatch: async (
      request: BatchAssertionRequest & { assertions?: (AssertionRequest | string)[] }
    ): Promise<APIResponse<BatchAssertionResult>> => {
      try {
        // A malformed batch is refused (UB-VALIDATION-ERROR) before anything
        // waits or reads.
        const normalized = normalizeAssertionBatch(request);
        const reqAny = request as unknown as { skipSettle?: boolean; settleTimeout?: number };
        if (!reqAny.skipSettle) {
          await awaitDOMSettled(reqAny.settleTimeout);
        }
        // Refresh elements before batch assertion
        refreshElements();
        const result = await assertionExecutor.assertBatch(normalized);
        return success(result);
      } catch (err) {
        if (isAssertionRequestError(err)) return error(err.message, err.code);
        return error((err as Error).message, 'AI_ASSERT_BATCH_ERROR');
      }
    },

    getSemanticSnapshot: async (options?: {
      includeForms?: string | boolean;
    }): Promise<APIResponse<SemanticSnapshot>> => {
      try {
        const controlSnapshot = registry.createSnapshot();
        const wantForms = options?.includeForms === true || options?.includeForms === 'true';
        const formsResponse = wantForms
          ? discoverForms(registry.getAllElements() as FormDiscoveryElement[])
          : undefined;
        // The `/ai/diff` door records this control snapshot once, uncapped
        // (each element converted and each contributor read once), and answers
        // a capped copy under the record's id and timestamp, so a `since` read
        // from this answer names a snapshot the door holds.
        const snapshot = diffDoor.snapshotForAnswer(controlSnapshot, { formsResponse });

        // Enrich with network activity if network monitoring is enabled
        if (networkTracker) {
          const inFlight = networkTracker.getInFlight();
          const failures = networkTracker.getCompleted({ failuresOnly: true, limit: 10 });
          const now = Date.now();

          snapshot.networkActivity = {
            inFlightCount: inFlight.length,
            inFlightRequests: inFlight.map((e) => ({
              url: e.request.url,
              method: e.request.method,
              durationMs: now - e.request.startedAt,
            })),
            recentFailures: failures.map((e) => ({
              url: e.request.url,
              method: e.request.method,
              statusCode: e.response?.statusCode ?? 0,
              durationMs: e.response?.durationMs ?? 0,
              error: e.error,
            })),
            recentFailureCount: failures.length,
          };
        }

        return success(snapshot);
      } catch (err) {
        return error((err as Error).message, 'SEMANTIC_SNAPSHOT_ERROR');
      }
    },

    getSemanticDiff: async (query?: {
      since?: string | number;
    }): Promise<APIResponse<SemanticDiff | null>> => {
      try {
        // `since` reaches the door unchanged: only the door parses it.
        return success(diffDoor.diff(query?.since));
      } catch (err) {
        const refusal = semanticDiffRefusal(err);
        return error(refusal.error, refusal.code, refusal.data);
      }
    },

    getPageSummary: async (): Promise<APIResponse<string>> => {
      try {
        const snapshot = registry.createSnapshot();
        let elements = snapshot.elements.map((el) => ({
          ...el,
          description: el.label || el.id,
          aliases: [],
          suggestedActions: [],
          tagName: el.type,
          accessibleName: el.label,
          registered: true,
        })) as unknown as AIDiscoveredElement[];

        // DOM fallback: when registry has no elements, scan the DOM
        if (elements.length === 0) {
          const domElements = scanDOMForInteractiveElements();
          elements = domElements.map((el) => ({
            ...el,
            description: el.label || el.id,
            aliases: [],
            suggestedActions: el.actions.map((a: string) => ({ action: a })),
            accessibleName: el.label,
            registered: false,
          })) as unknown as AIDiscoveredElement[];
        }

        const summary = generatePageSummary(elements);
        return success(summary);
      } catch (err) {
        return error((err as Error).message, 'PAGE_SUMMARY_ERROR');
      }
    },

    getScreenAnalysis: async (): Promise<APIResponse<ScreenAnalysis>> => {
      try {
        return success(
          buildScreenAnalysis(registry.createSnapshot(), {
            inFlightRequests: networkTracker?.getInFlight().length,
          })
        );
      } catch (err) {
        return error((err as Error).message, 'SCREEN_ANALYSIS_ERROR');
      }
    },

    // =========================================================================
    // App-Agnostic Convenience Endpoints
    // =========================================================================

    // The bodies of clickByText / clickBySelector / typeInto / readValue /
    // findByText live in `./page-primitives` (browser-safe, zero-dependency)
    // and are shared verbatim with the React relay dispatcher
    // (`react/commandHandlers.ts`) so the §4.6 redaction gates — and every
    // other line — exist exactly once. This dispatcher supplies only its
    // side-effect adapters and wraps the neutral primitive result in
    // `success(...)` / `error(...)`. Its click adapter is the relay's:
    // `gatedPrimaryClick` (`control/gated-click.ts`), an element action's click
    // refusals and then the shared primary-click sequence at `position` (the
    // centre when unset), which owns its own `sdkDispatch` scopes.
    clickByText: async (request: {
      text: string;
      tag?: string;
      exact?: boolean;
      position?: { x: number; y: number };
    }): Promise<
      APIResponse<{ clicked: boolean; element?: unknown; actuation?: ActionActuation }>
    > => {
      try {
        const r = await clickByTextPrimitive(
          request.text,
          { tag: request.tag, exact: request.exact },
          (el) => gatedPrimaryClick(el, request.position)
        );
        return r.ok ? success(r.data) : clickRefused(r);
      } catch (err) {
        return error((err as Error).message, 'CLICK_BY_TEXT_ERROR');
      }
    },

    clickBySelector: async (request: {
      selector: string;
      index?: number;
      position?: { x: number; y: number };
    }): Promise<
      APIResponse<{ clicked: boolean; element?: unknown; actuation?: ActionActuation }>
    > => {
      try {
        const r = await clickBySelectorPrimitive(request.selector, request.index, (el) =>
          gatedPrimaryClick(el, request.position)
        );
        return r.ok ? success(r.data) : clickRefused(r);
      } catch (err) {
        return error((err as Error).message, 'CLICK_BY_SELECTOR_ERROR');
      }
    },

    typeInto: async (request: {
      selector?: string;
      label?: string;
      text: string;
      clear?: boolean;
    }): Promise<APIResponse<{ typed: boolean; element?: unknown }>> => {
      try {
        const r = typeIntoPrimitive(request, (el, text, clear) => {
          el.focus();
          if (clear) {
            if ('value' in el) {
              (el as HTMLInputElement).value = '';
            } else {
              el.textContent = '';
            }
          }
          if ('value' in el) {
            (el as HTMLInputElement).value += text;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          } else if (el.isContentEditable) {
            sdkDispatch(() => document.execCommand('insertText', false, text));
          }
        });
        return r.ok ? success(r.data) : error(r.error, r.code);
      } catch (err) {
        return error((err as Error).message, 'TYPE_INTO_ERROR');
      }
    },

    readValue: async (request: {
      selector: string;
      index?: number;
      all?: boolean;
    }): Promise<APIResponse<ReadValueResult>> => {
      try {
        const r = readValuePrimitive(request.selector, request.index, { all: request.all });
        return r.ok ? success(r.data) : error(r.error, r.code);
      } catch (err) {
        return error((err as Error).message, 'READ_VALUE_ERROR');
      }
    },

    // Document-scoped key dispatch — reaches global `document`/`window` keydown
    // listeners (Escape-to-close on dropdowns, modals, command palettes) that no
    // element-scoped `sendKeys` action can address.
    sendKeysToPage: async (request: {
      keys: unknown;
      target?: string;
      delay?: number;
    }): Promise<APIResponse<SendKeysToPageResult>> => {
      try {
        const r = await sendKeysToPagePrimitive(request);
        return r.ok ? success(r.data) : error(r.error, r.code);
      } catch (err) {
        return error((err as Error).message, 'SEND_KEYS_TO_PAGE_ERROR');
      }
    },

    findByText: async (request: {
      text: string;
      tag?: string;
      exact?: boolean;
    }): Promise<
      APIResponse<
        Array<{
          index: number;
          tag: string;
          text: string;
          rect: { x: number; y: number; width: number; height: number };
          disabled: boolean;
          visible: boolean;
        }>
      >
    > => {
      try {
        const r = findByTextPrimitive(request.text, { tag: request.tag, exact: request.exact });
        return r.ok ? success(r.data) : error(r.error, r.code);
      } catch (err) {
        return error((err as Error).message, 'FIND_BY_TEXT_ERROR');
      }
    },

    // =========================================================================
    // Diagnostics Endpoint
    // =========================================================================

    getDiagnostics: async (): Promise<APIResponse<SdkDiagnostics>> => {
      try {
        // The one builder the page serves too (`../core/sdk-diagnostics.ts`).
        return success(
          buildSdkDiagnostics({
            registeredElements: registry.getAllElements().length,
            hasConsoleCapture: isRecording(config.consoleCapture),
            hasNavigationTracker: !!config.navigationTracker,
            hasNavigationAdapter: !!config.navigationAdapter,
          })
        );
      } catch (err) {
        return error((err as Error).message, 'DIAGNOSTICS_ERROR');
      }
    },

    getDiagnosticsCatalog: async () => success(diagnosticCatalog()),

    getDiagnosticCode: async (code: string): Promise<APIResponse<DiagnosticCatalogEntry>> =>
      diagnosticCodeResponse(code),

    // =========================================================================
    // Navigation Adapter Endpoints
    // =========================================================================

    // The page's own two commands (`../react/navigation-commands.ts`): the
    // same route answer and the same URL gate. Both are page-only
    // (`PAGE_ONLY_HANDLERS`).
    getRoutes: async (): Promise<APIResponse<RoutesAnswer>> => {
      try {
        return success(getRoutesCommand(navigationSlots));
      } catch (err) {
        return error((err as Error).message, 'GET_ROUTES_ERROR');
      }
    },

    navigateByAdapter: async (request: { page: string }): Promise<APIResponse<NavigatedAnswer>> => {
      try {
        const answer = await navigateByAdapterCommand(request, navigationSlots, {
          base: window.location.href,
          pageNavigate: (url) => handlers.pageNavigate({ url }),
        });
        if (isNavigationFailure(answer)) return liftInnerFailure(answer);
        return success(answer);
      } catch (err) {
        return error((err as Error).message, 'NAVIGATE_ERROR');
      }
    },

    // =========================================================================
    // Change Tracking Handlers
    // =========================================================================

    executeWithDiff: async (
      request: ActionWithDiffRequest
    ): Promise<APIResponse<ActionDiffResult>> => {
      try {
        refreshElements();
        const result = await changeTracker.executeWithDiff(request);
        // The action's verdict is the response's verdict. `success(result)`
        // alone made the envelope say `success: true` for any action that
        // RETURNED, burying a failed one in `data.actionSuccess` — the same
        // double-wrap `executeElementAction` and `relayCommand` shed (see
        // `readRelayInnerFailure`). The full result stays under `data`: the
        // diff around a failed action is diagnostic, not noise.
        if (result.actionSuccess !== true) {
          const inner = describeInnerFailure(
            result.actionResult,
            'The action did not report success and supplied no error message.'
          );
          return {
            success: false,
            error: inner.message,
            code: inner.code as UiBridgeErrorCode,
            data: result,
            timestamp: Date.now(),
          };
        }
        return success(result);
      } catch (err) {
        if (err instanceof ChangeTrackerRequestError) return error(err.message, err.code);
        return error((err as Error).message, 'EXECUTE_WITH_DIFF_ERROR');
      }
    },

    waitForChange: async (request: {
      predicate: ChangePredicate;
      options?: WaitForChangeOptions;
    }): Promise<APIResponse<SemanticDiff>> => {
      try {
        refreshElements();
        const diff = await changeTracker.waitForChange(request.predicate, request.options);
        return success(diff);
      } catch (err) {
        return error((err as Error).message, 'WAIT_FOR_CHANGE_ERROR');
      }
    },

    // The four diff reads beside `/ai/diff` are `../ai/diff-reads.ts`'s, which
    // the relay's `executeCommand` calls too, so the two doors answer alike.
    categorizeLastDiff: async (): Promise<APIResponse<CategorizedDiff | null>> => {
      try {
        return diffReadResponse(categorizeLastDiffRead(diffReads));
      } catch (err) {
        return error((err as Error).message, 'CATEGORIZE_DIFF_ERROR');
      }
    },

    getScopedDiff: async (request: {
      scope: string;
      fromBookmark?: string;
    }): Promise<APIResponse<SemanticDiff | null>> => {
      try {
        return diffReadResponse(await scopedDiffRead(diffReads, request));
      } catch (err) {
        return error((err as Error).message, 'SCOPED_DIFF_ERROR');
      }
    },

    summarizeDiff: async (request: {
      budget: number;
      includeIds?: boolean;
      includeCategory?: boolean;
      fromBookmark?: string;
    }): Promise<APIResponse<{ summary: string }>> => {
      try {
        return diffReadResponse(await summarizeDiffRead(diffReads, request));
      } catch (err) {
        return error((err as Error).message, 'SUMMARIZE_DIFF_ERROR');
      }
    },

    analyzeStructuredChanges: async (request: {
      fromBookmark?: string;
    }): Promise<APIResponse<StructuredChangeAnalysis>> => {
      try {
        return diffReadResponse(
          await structuredChangesRead(diffReads, request, () =>
            snapshotManager.createSnapshot(registry.createSnapshot())
          )
        );
      } catch (err) {
        return error((err as Error).message, 'STRUCTURED_CHANGES_ERROR');
      }
    },

    // =========================================================================
    // Change Buffer Handlers
    // =========================================================================

    enableChangeBuffer: async (): Promise<APIResponse<{ enabled: boolean }>> => {
      try {
        await changeTracker.enableBuffer();
        return success({ enabled: true });
      } catch (err) {
        return error((err as Error).message, 'CHANGE_BUFFER_ERROR');
      }
    },

    disableChangeBuffer: async (): Promise<APIResponse<{ enabled: boolean }>> => {
      try {
        changeTracker.disableBuffer();
        return success({ enabled: false });
      } catch (err) {
        return error((err as Error).message, 'CHANGE_BUFFER_ERROR');
      }
    },

    drainChangeBuffer: async (): Promise<APIResponse<ChangeBufferDrainResult>> => {
      try {
        const result = changeTracker.drainBuffer();
        return success(result);
      } catch (err) {
        return error((err as Error).message, 'CHANGE_BUFFER_ERROR');
      }
    },

    getChangeBufferSize: async (): Promise<APIResponse<{ size: number; enabled: boolean }>> => {
      try {
        return success({
          size: changeTracker.getBufferSize(),
          enabled: changeTracker.isBufferEnabled(),
        });
      } catch (err) {
        return error((err as Error).message, 'CHANGE_BUFFER_ERROR');
      }
    },

    // =========================================================================
    // Snapshot Bookmark Handlers
    // =========================================================================

    saveBookmark: async (request: { name: string }): Promise<APIResponse<SnapshotBookmark>> => {
      try {
        if (!request.name) {
          return error('Bookmark name is required', 'VALIDATION_ERROR');
        }
        const bookmark = changeTracker.saveBookmark(request.name);
        return success(bookmark);
      } catch (err) {
        return error((err as Error).message, 'BOOKMARK_ERROR');
      }
    },

    getBookmark: async (name: string): Promise<APIResponse<SnapshotBookmark>> => {
      try {
        const bookmark = changeTracker.getBookmark(name);
        if (!bookmark) {
          return error(`Bookmark not found: ${name}`, 'NOT_FOUND');
        }
        return success(bookmark);
      } catch (err) {
        return error((err as Error).message, 'BOOKMARK_ERROR');
      }
    },

    deleteBookmark: async (name: string): Promise<APIResponse<{ deleted: boolean }>> => {
      try {
        const deleted = changeTracker.deleteBookmark(name);
        return success({ deleted });
      } catch (err) {
        return error((err as Error).message, 'BOOKMARK_ERROR');
      }
    },

    listBookmarks: async (): Promise<APIResponse<string[]>> => {
      try {
        return success(changeTracker.listBookmarks());
      } catch (err) {
        return error((err as Error).message, 'BOOKMARK_ERROR');
      }
    },

    diffFromBookmark: async (name: string): Promise<APIResponse<SemanticDiff | null>> => {
      try {
        const diff = changeTracker.diffFromBookmark(name);
        if (diff === null && !changeTracker.getBookmark(name)) {
          return error(`Bookmark not found: ${name}`, 'NOT_FOUND');
        }
        return success(diff);
      } catch (err) {
        return error((err as Error).message, 'BOOKMARK_ERROR');
      }
    },

    // =========================================================================
    // Semantic Search Handler (Embedding-based)
    // =========================================================================

    // =========================================================================
    // Page Navigation Handlers
    // =========================================================================

    pageRefresh: async (): Promise<APIResponse<PageNavigationResponse>> => {
      try {
        window.location.reload();
        return success({ success: true, url: window.location.href, timestamp: Date.now() });
      } catch (err) {
        return error((err as Error).message, 'PAGE_REFRESH_ERROR');
      }
    },

    pageNavigate: async (
      request: PageNavigateRequest
    ): Promise<APIResponse<PageNavigationResponse>> => {
      try {
        // A url that is only whitespace / control characters names nothing.
        if (typeof request.url !== 'string' || navigationPathForm(request.url) === '') {
          return error('URL is required', 'INVALID_REQUEST');
        }
        // F1: optional `mode` ("hard" | "soft"). Default: "hard" for back-compat.
        const rawMode = request.mode;
        if (rawMode !== undefined && rawMode !== 'hard' && rawMode !== 'soft') {
          return error(`invalid mode: "${rawMode}" (expected "hard" or "soft")`, 'INVALID_REQUEST');
        }
        const mode: 'hard' | 'soft' = rawMode ?? 'hard';

        // A bare name in hard mode is a TAB ID (the runner's
        // `activity-timeline`): served by the ui-bridge-navigate event and
        // never assigned. It is decided BEFORE the URL gate, which checks only
        // what will be assigned — on a tauri:// or file:// page the gate would
        // resolve the name against the page and refuse its scheme. Nothing is
        // assigned, so nothing reloads: `hard` (the reload witness) is false,
        // while `mode` stays the hard path that served it.
        if (mode === 'hard' && isBareRouteName(request.url)) {
          window.dispatchEvent(
            new CustomEvent('ui-bridge-navigate', {
              detail: { page: request.url, url: request.url },
            })
          );
          return success({
            success: true,
            url: request.url,
            hard: false,
            mode: 'hard',
            timestamp: Date.now(),
          });
        }

        // The one navigation URL gate (`../core/navigation-url.ts`), as the
        // page's `pageNavigate` and every `navigateByAdapter` ask it: one rule,
        // one code set (INVALID_URL_PROTOCOL / INVALID_URL_FORMAT →
        // UB-VALIDATION-ERROR), refused before anything navigates.
        const urlVerdict = checkNavigationUrl(request.url, window.location.href);
        if (!urlVerdict.ok) {
          return liftInnerFailure(navigationRefusal(urlVerdict.code, urlVerdict.message));
        }

        if (mode === 'soft') {
          // SPA-friendly navigation: pushState + synthetic popstate event so
          // React Router v6 picks up the change without a full reload. This
          // preserves injected test state (fetch patches, `window.__*` globals).
          // The same-origin path, re-checked (`softNavigationPath`): a URL on
          // another origin, or one whose path the parser collapses to
          // `//host/…`, is refused rather than pushed.
          const soft = softNavigationPath(request.url, window.location.href);
          if (!soft.ok) return liftInnerFailure(navigationRefusal(soft.code, soft.message));
          const pathname = soft.path;
          window.history.pushState(null, '', pathname);
          try {
            window.dispatchEvent(new PopStateEvent('popstate'));
          } catch {
            window.dispatchEvent(new Event('popstate'));
          }
          window.dispatchEvent(
            new CustomEvent('ui-bridge:navigate', { detail: { url: pathname, mode: 'soft' } })
          );
          return success({
            success: true,
            url: pathname,
            hard: false,
            mode: 'soft',
            timestamp: Date.now(),
          });
        }

        // Hard mode: legacy path.
        // Dispatch ui-bridge-navigate event for apps with tab-based navigation (e.g., runner)
        // This allows navigating by tab ID (e.g., "activity-timeline") in addition to URLs
        window.dispatchEvent(
          new CustomEvent('ui-bridge-navigate', {
            detail: { page: request.url, url: request.url },
          })
        );

        // Every gated target that is not a tab ID is assigned, in the
        // normalized form the gate checked: a path, an absolute http(s) URL,
        // or a relative reference (`?q=1`, `#h`, `./x`, `../x`, resolved by
        // the browser against this page). A bare name never reaches here: it
        // is a tab ID, answered (event only) before the gate.
        window.location.href = parserNormalized(request.url);
        return success({
          success: true,
          url: request.url,
          hard: true,
          mode: 'hard',
          timestamp: Date.now(),
        });
      } catch (err) {
        return error((err as Error).message, 'PAGE_NAVIGATE_ERROR');
      }
    },

    pageGoBack: async (): Promise<APIResponse<PageNavigationResponse>> => {
      try {
        window.history.back();
        return success({ success: true, url: window.location.href, timestamp: Date.now() });
      } catch (err) {
        return error((err as Error).message, 'PAGE_GO_BACK_ERROR');
      }
    },

    pageGoForward: async (): Promise<APIResponse<PageNavigationResponse>> => {
      try {
        window.history.forward();
        return success({ success: true, url: window.location.href, timestamp: Date.now() });
      } catch (err) {
        return error((err as Error).message, 'PAGE_GO_FORWARD_ERROR');
      }
    },

    // =========================================================================
    // Annotation Handlers
    //
    // REST API endpoints for managing element annotations:
    //   GET    /annotations           - List all annotations
    //   GET    /annotations/export    - Export all annotations as AnnotationConfig
    //   GET    /annotations/coverage  - Get annotation coverage statistics
    //   GET    /annotations/:id       - Get annotation for a specific element
    //   PUT    /annotations/:id       - Create or update an annotation
    //   DELETE /annotations/:id       - Delete an annotation
    //   POST   /annotations/import    - Import annotations from AnnotationConfig
    // =========================================================================

    getAnnotations: async (): Promise<APIResponse<Record<string, ElementAnnotation>>> => {
      try {
        return success(annotationStore.getAll());
      } catch (err) {
        return error((err as Error).message, 'ANNOTATIONS_ERROR');
      }
    },

    getAnnotation: async (id: string): Promise<APIResponse<ElementAnnotation>> => {
      try {
        const annotation = annotationStore.get(id);
        if (!annotation) {
          return error(`Annotation not found: ${id}`, 'NOT_FOUND');
        }
        return success(annotation);
      } catch (err) {
        return error((err as Error).message, 'ANNOTATION_ERROR');
      }
    },

    setAnnotation: async (
      id: string,
      annotation: ElementAnnotation
    ): Promise<APIResponse<ElementAnnotation>> => {
      try {
        annotationStore.set(id, annotation);
        return success(annotationStore.get(id)!);
      } catch (err) {
        return error((err as Error).message, 'ANNOTATION_SET_ERROR');
      }
    },

    deleteAnnotation: async (id: string): Promise<APIResponse<void>> => {
      try {
        const existed = annotationStore.delete(id);
        if (!existed) {
          return error(`Annotation not found: ${id}`, 'NOT_FOUND');
        }
        return success(undefined);
      } catch (err) {
        return error((err as Error).message, 'ANNOTATION_DELETE_ERROR');
      }
    },

    importAnnotations: async (
      config: AnnotationConfig
    ): Promise<APIResponse<{ count: number }>> => {
      try {
        const count = annotationStore.importConfig(config);
        return success({ count });
      } catch (err) {
        return error((err as Error).message, 'ANNOTATION_IMPORT_ERROR');
      }
    },

    exportAnnotations: async (): Promise<APIResponse<AnnotationConfig>> => {
      try {
        return success(annotationStore.exportConfig());
      } catch (err) {
        return error((err as Error).message, 'ANNOTATION_EXPORT_ERROR');
      }
    },

    getAnnotationCoverage: async (): Promise<APIResponse<AnnotationCoverage>> => {
      try {
        const allElements = registry.getAllElements() as Array<{ id: string }>;
        const allIds = allElements.map((el) => el.id);
        return success(annotationStore.getCoverage(allIds));
      } catch (err) {
        return error((err as Error).message, 'ANNOTATION_COVERAGE_ERROR');
      }
    },

    aiSemanticSearch: async (
      criteria: SemanticSearchCriteria
    ): Promise<APIResponse<SemanticSearchResponse>> => {
      try {
        // Refresh elements for search
        refreshElements();
        // The ONE semantic-search producer, shared with the relay's
        // `aiSemanticSearch` command — see `runSemanticSearch`.
        return success(runSemanticSearch(registry, criteria));
      } catch (err) {
        // A request with no string `query` is refused, typed.
        if (isSemanticSearchRequestError(err)) return error(err.message, err.code);
        return error((err as Error).message, 'AI_SEMANTIC_SEARCH_ERROR');
      }
    },

    // =========================================================================
    // State Management Handlers
    // =========================================================================

    getStates: async (): Promise<APIResponse<UIState[]>> => {
      try {
        const states = registry.getStates?.() ?? [];
        return success(states);
      } catch (err) {
        return error((err as Error).message, 'STATES_ERROR');
      }
    },

    getState: async (id: string): Promise<APIResponse<UIState>> => {
      try {
        const state = registry.getState?.(id);
        if (!state) {
          return error(`State not found: ${id}`, 'NOT_FOUND');
        }
        return success(state);
      } catch (err) {
        return error((err as Error).message, 'STATE_ERROR');
      }
    },

    getActiveStates: async (): Promise<APIResponse<UIState[]>> => {
      try {
        // An id resolves through `getState`; an id the registry cannot
        // resolve is dropped rather than answered as a half-built state.
        const states = (registry.getActiveStates?.() ?? []).flatMap((s) => {
          if (typeof s !== 'string') return [s];
          const state = registry.getState?.(s);
          return state ? [state] : [];
        });
        return success(states);
      } catch (err) {
        return error((err as Error).message, 'ACTIVE_STATES_ERROR');
      }
    },

    activateState: async (id: string): Promise<APIResponse<void>> => {
      try {
        if (!registry.activateState) {
          return error('State management not available', 'NOT_IMPLEMENTED');
        }
        registry.activateState(id);
        return success(undefined);
      } catch (err) {
        return error((err as Error).message, 'ACTIVATE_STATE_ERROR');
      }
    },

    deactivateState: async (id: string): Promise<APIResponse<void>> => {
      try {
        if (!registry.deactivateState) {
          return error('State management not available', 'NOT_IMPLEMENTED');
        }
        registry.deactivateState(id);
        return success(undefined);
      } catch (err) {
        return error((err as Error).message, 'DEACTIVATE_STATE_ERROR');
      }
    },

    getStateGroups: async (): Promise<APIResponse<UIStateGroup[]>> => {
      try {
        const groups = registry.getStateGroups?.() ?? [];
        return success(groups);
      } catch (err) {
        return error((err as Error).message, 'STATE_GROUPS_ERROR');
      }
    },

    activateStateGroup: async (id: string): Promise<APIResponse<void>> => {
      try {
        if (!registry.activateStateGroup) {
          return error('State group management not available', 'NOT_IMPLEMENTED');
        }
        registry.activateStateGroup(id);
        return success(undefined);
      } catch (err) {
        return error((err as Error).message, 'ACTIVATE_STATE_GROUP_ERROR');
      }
    },

    deactivateStateGroup: async (id: string): Promise<APIResponse<void>> => {
      try {
        if (!registry.deactivateStateGroup) {
          return error('State group management not available', 'NOT_IMPLEMENTED');
        }
        registry.deactivateStateGroup(id);
        return success(undefined);
      } catch (err) {
        return error((err as Error).message, 'DEACTIVATE_STATE_GROUP_ERROR');
      }
    },

    getTransitions: async (): Promise<APIResponse<UITransition[]>> => {
      try {
        const transitions = registry.getTransitions?.() ?? [];
        return success(transitions);
      } catch (err) {
        return error((err as Error).message, 'TRANSITIONS_ERROR');
      }
    },

    canExecuteTransition: async (
      id: string
    ): Promise<APIResponse<{ canExecute: boolean; reason?: string }>> => {
      try {
        if (!registry.canExecuteTransition) {
          return error('Transition management not available', 'NOT_IMPLEMENTED');
        }
        const result = registry.canExecuteTransition(id);
        return success(typeof result === 'boolean' ? { canExecute: result } : result);
      } catch (err) {
        return error((err as Error).message, 'CAN_EXECUTE_TRANSITION_ERROR');
      }
    },

    executeTransition: async (id: string): Promise<APIResponse<TransitionResult>> => {
      try {
        if (!registry.executeTransition) {
          return error('Transition execution not available', 'NOT_IMPLEMENTED');
        }
        const result = await registry.executeTransition(id);
        return success(result);
      } catch (err) {
        return error((err as Error).message, 'EXECUTE_TRANSITION_ERROR');
      }
    },

    findPath: async (request: { targetStates: string[] }): Promise<APIResponse<PathResult>> => {
      try {
        if (!registry.findPath) {
          return error('Pathfinding not available', 'NOT_IMPLEMENTED');
        }
        const result = registry.findPath(request.targetStates);
        return success(result);
      } catch (err) {
        return error((err as Error).message, 'FIND_PATH_ERROR');
      }
    },

    navigateTo: async (request: {
      targetStates: string[];
    }): Promise<APIResponse<NavigationResult>> => {
      try {
        if (!registry.navigateTo) {
          return error('Navigation not available', 'NOT_IMPLEMENTED');
        }
        const result = await registry.navigateTo(request.targetStates);
        return success(result);
      } catch (err) {
        return error((err as Error).message, 'NAVIGATE_TO_ERROR');
      }
    },

    getStateSnapshot: async (): Promise<APIResponse<StateSnapshot>> => {
      try {
        if (!registry.getStateSnapshot) {
          // Fallback: build from available data
          const snapshot: StateSnapshot = {
            timestamp: Date.now(),
            activeStates: (registry.getActiveStates?.() ?? []).map((s) =>
              typeof s === 'string' ? s : s.id
            ),
            states: registry.getStates?.() ?? [],
            groups: registry.getStateGroups?.() ?? [],
            transitions: registry.getTransitions?.() ?? [],
          };
          return success(snapshot);
        }
        return success(registry.getStateSnapshot());
      } catch (err) {
        return error((err as Error).message, 'STATE_SNAPSHOT_ERROR');
      }
    },

    // =========================================================================
    // Intent Handlers
    // =========================================================================

    executeIntent: async (request: {
      intentId: string;
      params?: Record<string, unknown>;
    }): Promise<APIResponse<IntentExecutionResult>> => {
      const startTime = Date.now();
      try {
        refreshElements();
        const intent = intentRegistry.get(request.intentId);
        if (!intent) {
          return error(`Intent not found: ${request.intentId}`, 'NOT_FOUND');
        }
        // Execute via NL executor using intent description as instruction
        const nlResponse = await nlExecutor.execute({
          instruction: intent.description,
          context: `Executing intent: ${intent.name}`,
        });
        return success({
          success: nlResponse.success,
          intentId: request.intentId,
          result: nlResponse,
          error: nlResponse.error,
          durationMs: Date.now() - startTime,
        });
      } catch (err) {
        return error((err as Error).message, 'EXECUTE_INTENT_ERROR');
      }
    },

    // `POST /control/intent/:name/execute`: the intent named in the URL. Like
    // `executeIntent`, this in-process arm runs the intent's description and
    // takes no params from the request.
    executeNamedIntent: async (
      name: string,
      _request?: { params?: Record<string, unknown> }
    ): Promise<APIResponse<IntentExecutionResult>> => {
      const startTime = Date.now();
      try {
        refreshElements();
        const intent = intentRegistry.get(name);
        if (!intent) {
          return error(`Intent not found: ${name}`, 'NOT_FOUND');
        }
        const nlResponse = await nlExecutor.execute({
          instruction: intent.description,
          context: `Executing intent: ${intent.name}`,
        });
        return success({
          success: nlResponse.success,
          intentId: name,
          result: nlResponse,
          error: nlResponse.error,
          durationMs: Date.now() - startTime,
        });
      } catch (err) {
        return error((err as Error).message, 'EXECUTE_INTENT_ERROR');
      }
    },

    findIntent: async (request: { query: string }): Promise<APIResponse<IntentSearchResponse>> => {
      try {
        const query = request.query.toLowerCase();
        const results: Array<{ intent: Intent; confidence: number }> = [];

        for (const intent of intentRegistry.values()) {
          let confidence = 0;
          const nameLower = intent.name.toLowerCase();
          const descLower = intent.description.toLowerCase();

          if (nameLower === query) {
            confidence = 1.0;
          } else if (nameLower.includes(query) || query.includes(nameLower)) {
            confidence = 0.8;
          } else if (descLower.includes(query)) {
            confidence = 0.6;
          } else if (intent.tags?.some((t) => t.toLowerCase().includes(query))) {
            confidence = 0.5;
          }

          if (confidence > 0) {
            results.push({ intent, confidence });
          }
        }

        results.sort((a, b) => b.confidence - a.confidence);
        return success({ intents: results });
      } catch (err) {
        return error((err as Error).message, 'FIND_INTENT_ERROR');
      }
    },

    listIntents: async (): Promise<APIResponse<Intent[]>> => {
      try {
        return success(Array.from(intentRegistry.values()));
      } catch (err) {
        return error((err as Error).message, 'LIST_INTENTS_ERROR');
      }
    },

    registerIntent: async (intent: Intent): Promise<APIResponse<Intent>> => {
      try {
        intentRegistry.set(intent.id, intent);
        return success(intent);
      } catch (err) {
        return error((err as Error).message, 'REGISTER_INTENT_ERROR');
      }
    },

    deleteIntent: async (name: string): Promise<APIResponse<{ deleted: boolean }>> => {
      try {
        // Search by name or id
        let found = false;
        for (const [id, intent] of intentRegistry.entries()) {
          if (intent.name === name || id === name) {
            intentRegistry.delete(id);
            found = true;
            break;
          }
        }
        return success({ deleted: found });
      } catch (err) {
        return error((err as Error).message, 'DELETE_INTENT_ERROR');
      }
    },

    executeIntentFromQuery: async (request: {
      query: string;
      params?: Record<string, unknown>;
    }): Promise<APIResponse<IntentExecutionResult>> => {
      const startTime = Date.now();
      try {
        refreshElements();
        // Find best matching intent
        const query = request.query.toLowerCase();
        let bestIntent: Intent | null = null;
        let bestConfidence = 0;

        for (const intent of intentRegistry.values()) {
          let confidence = 0;
          const nameLower = intent.name.toLowerCase();
          const descLower = intent.description.toLowerCase();

          if (nameLower === query) {
            confidence = 1.0;
          } else if (nameLower.includes(query) || query.includes(nameLower)) {
            confidence = 0.8;
          } else if (descLower.includes(query)) {
            confidence = 0.6;
          }

          if (confidence > bestConfidence) {
            bestConfidence = confidence;
            bestIntent = intent;
          }
        }

        if (!bestIntent) {
          return success({
            success: false,
            intentId: '',
            error: `No intent found matching query: ${request.query}`,
            durationMs: Date.now() - startTime,
          });
        }

        const nlResponse = await nlExecutor.execute({
          instruction: bestIntent.description,
          context: `Executing intent from query: ${request.query}`,
        });

        return success({
          success: nlResponse.success,
          intentId: bestIntent.id,
          result: nlResponse,
          error: nlResponse.error,
          durationMs: Date.now() - startTime,
        });
      } catch (err) {
        return error((err as Error).message, 'EXECUTE_INTENT_FROM_QUERY_ERROR');
      }
    },

    // =========================================================================
    // Recovery Handler
    // =========================================================================

    // Every arm states the verdict in `attemptSucceeded` — the field name the
    // runner's `/ai/recovery/attempt` reads (`ai_analyze.rs` `attempt_verdict`;
    // plan 2026-11-18-the-journey-ledger-never-records-an-unknown-action-
    // verdict-as-a-success-or-a-failure, D4). `true` arms answer envelope
    // `success: true` (200). Every other arm answers envelope `success: false`
    // with `data.attemptSucceeded: false`, mirroring the runner's 400
    // `RECOVERY_FAILED`. The runner's SDK twin
    // (`/ui-bridge/sdk/ai/recovery/attempt`) forwards a `success: true` body
    // verbatim, rebuilds every `success: false` body as `{success: false,
    // error}` (dropping `data`), and records its journey edge from the
    // top-level `success` alone — so a not-recovered attempt answered with
    // `success: true` would be recorded as a success.
    attemptRecovery: async (
      request: RecoveryAttemptRequest
    ): Promise<APIResponse<RecoveryAttemptResult>> => {
      const startTime = Date.now();
      // Declared outside the `try` so the fault arm reports the strategies
      // that already ran, and whether the original action was among them.
      const strategiesAttempted: string[] = [];
      let executions = 0;
      let ranOriginal = false;
      // The strategy that reported success, once one has: the fault arm must
      // not answer "nothing acted" for a throw while building its answer.
      let acted: { result: NLActionResponse; isOriginal: boolean } | undefined;
      // The last executed strategy's result, reported as `finalResult` on
      // every arm that ran one (the fault arm included).
      let lastResult: NLActionResponse | undefined;

      // The caller's payload is validated before anything reads it: a missing
      // `failure`, a non-array `suggestedActions` or a non-object suggestion
      // is the caller's fault and nothing acted, so it is a 400 refusal — not
      // a throw into the 500 "server failed" arm below.
      const payloadProblem = recoveryPayloadProblem(request);
      if (payloadProblem) {
        return recoveryNotSucceeded(
          {
            attemptSucceeded: false,
            strategiesAttempted: [],
            error: `Invalid recovery request: ${payloadProblem}`,
            durationMs: Date.now() - startTime,
          },
          'VALIDATION_ERROR',
          400
        );
      }

      try {
        // Item A (iter-4 manual-test remediation): operator-contract errors
        // MUST surface verbatim. `WRONG_TYPE_PARAM` / `MISSING_PARAM` are
        // emitted by `relay-handlers.executeElementAction` to enforce the
        // documented `type` action contract (`params.text`, not
        // `params.value`). If the caller pipes that failure into
        // `attemptRecovery`, the NL-based fallback below would otherwise
        // synthesize a fabricated command and, in observed cases, type the
        // literal string "text" into the field — silently turning a 400
        // operator bug into a successful-looking action. Short-circuit
        // recovery for these codes so the 400 propagates unchanged.
        const passthroughCodes = new Set(['WRONG_TYPE_PARAM', 'MISSING_PARAM']);
        if (passthroughCodes.has(request.failure?.errorCode)) {
          // Refused before any strategy ran: the caller's payload is wrong,
          // so this is a 400 validation refusal that did not act.
          return recoveryNotSucceeded(
            {
              attemptSucceeded: false,
              strategiesAttempted: [],
              error:
                `Operator-contract error (${request.failure.errorCode}) is not recoverable — ` +
                'fix the request payload at the call site. ' +
                (request.failure.message || ''),
              durationMs: Date.now() - startTime,
            },
            'VALIDATION_ERROR',
            400
          );
        }

        refreshElements();

        // Try recovery strategies based on the failure info.
        //
        // Order deterministically so a sync failure's catalog-rendered
        // `suggestedActions[]` (Phase 3 — canonical `RecoverySuggestion[]`,
        // no NL roundtrip) drives an executable command first: prefer
        // `retryable` entries that carry a `command`, highest `confidence`
        // first, then lower `priority` number, before falling back to
        // non-command / non-retryable advice. Stable for equal keys.
        const suggestions = [...(request.failure.suggestedActions ?? [])]
          .map((s, idx) => ({ s, idx }))
          .sort((a, b) => {
            const aExec = a.s.retryable && hasCommand(a.s) ? 1 : 0;
            const bExec = b.s.retryable && hasCommand(b.s) ? 1 : 0;
            if (aExec !== bExec) return bExec - aExec;
            const aConf = a.s.confidence ?? 0;
            const bConf = b.s.confidence ?? 0;
            if (aConf !== bConf) return bConf - aConf;
            const aPri = a.s.priority ?? Number.MAX_SAFE_INTEGER;
            const bPri = b.s.priority ?? Number.MAX_SAFE_INTEGER;
            if (aPri !== bPri) return aPri - bPri;
            return a.idx - b.idx;
          })
          .map((x) => x.s);

        // Two invariants bound what one attempt may do:
        //
        // - `maxRetries` is the ACTION BUDGET: the attempt performs at most
        //   `maxRetries` executions, the direct-instruction fallback included.
        // - The ORIGINAL instruction (`request.instruction`) runs AT MOST ONCE.
        //   A commandless suggestion, a suggestion whose command equals the
        //   instruction, and the fallback all run it. Once one has (even if it
        //   reported failure, because a failed action may have partly
        //   applied), every later one is skipped.
        //
        // `ranOriginal` is answered on every arm as `originalActionAttempted`.
        //
        // The guard is PER SERVER ATTEMPT. It does not count the client's own
        // earlier execution of the original, the failure that made the client
        // ask for recovery, because the server cannot see it. The request only
        // says what to recover from, not whether this instruction already ran.
        // So one original-instruction strategy, or the fallback, may replay the
        // original once after that client failure. That replay is the point of
        // the fallback. The client accounts for it: it never re-executes after
        // an attempt that ran the original, or might have.
        // What cut the attempt short, for the failure message: suggestions the
        // at-most-once guard skipped, and how far the budget let the loop get.
        let skippedAsOriginal = 0;
        let suggestionsConsidered = 0;
        for (let i = 0; i < suggestions.length && executions < request.maxRetries; i++) {
          suggestionsConsidered = i + 1;
          const suggestion = suggestions[i];
          const instruction = hasCommand(suggestion) ? suggestion.command : request.instruction;
          const isOriginal = sameAction(instruction, request.instruction);
          if (isOriginal && ranOriginal) {
            skippedAsOriginal += 1;
            continue;
          }

          strategiesAttempted.push(suggestion.suggestion || `strategy-${i}`);
          executions += 1;
          if (isOriginal) ranOriginal = true;
          // Only the executor call is inside the per-strategy try. The
          // success answer is built OUTSIDE it, so a throw while building it is
          // never swallowed as a pre-action strategy failure, and no further
          // strategy runs after one reported success.
          let result: NLActionResponse | undefined;
          try {
            result = await nlExecutor.execute({
              instruction,
              context: `Recovery attempt ${executions}: ${suggestion.suggestion}`,
            });
          } catch {
            // A strategy whose execute() THREW did not act. NLActionExecutor.execute
            // catches its own performAction (and scrollPage catches its own
            // scroll) and answers `success: false` with the action executor's own
            // code (UB-ACTION-FAILED when it named none), so a throw
            // that reaches here came from before any action ran (parsing,
            // validation, search). Continue to the next strategy.
            //
            // "Pre-action" holds in practice, not strictly: execute's own
            // catch around performAction builds its failure answer
            // (createFailureResponse), and a throw from THERE would come after
            // the action ran. That is why `ranOriginal` is set BEFORE the call:
            // a throw from an original-instruction strategy still counts as
            // the original having run, so the behaviour never depends on where
            // the throw came from.
            continue;
          }
          lastResult = result;
          if (result.success) {
            acted = { result, isOriginal };
            return success({
              attemptSucceeded: true,
              // The acting strategy ran the ORIGINAL action itself, so it has
              // already happened, and the caller must not perform it again.
              originalActionPerformed: isOriginal,
              originalActionAttempted: ranOriginal,
              strategiesAttempted,
              finalResult: result,
              durationMs: Date.now() - startTime,
            });
          }
        }

        // The direct-instruction fallback: only when the original has not run
        // in this attempt and budget remains.
        if (!ranOriginal && executions < request.maxRetries) {
          strategiesAttempted.push('direct-instruction');
          executions += 1;
          ranOriginal = true;
          let result: NLActionResponse | undefined;
          try {
            result = await nlExecutor.execute({
              instruction: request.instruction,
              context: 'Recovery: direct instruction attempt',
            });
          } catch {
            // Did not act, for the reason given at the strategy loop's catch:
            // a throw out of execute() is pre-action. Fall through to failure.
          }
          if (result) {
            lastResult = result;
            if (result.success) {
              acted = { result, isOriginal: true };
              return success({
                attemptSucceeded: true,
                // The direct-instruction fallback IS the original action.
                originalActionPerformed: true,
                originalActionAttempted: true,
                strategiesAttempted,
                finalResult: result,
                durationMs: Date.now() - startTime,
              });
            }
          }
        }

        // The attempt RAN and no strategy reported success: the runner's 400
        // `RECOVERY_FAILED` arm. `false` means exactly that, not "nothing
        // changed": performAction throws on an executeAction `success: false`,
        // which can follow a partly applied action (same wording as
        // `RecoveryAttemptResult.attemptSucceeded` in ai/types.ts).
        return recoveryNotSucceeded(
          {
            attemptSucceeded: false,
            originalActionAttempted: ranOriginal,
            strategiesAttempted,
            finalResult: lastResult,
            error: `RECOVERY_FAILED: ${recoveryFailureDetail({
              maxRetries: request.maxRetries,
              executions,
              untried: suggestions.length - suggestionsConsidered,
              fallbackSkippedForBudget: !ranOriginal,
              skippedAsOriginal,
            })}`,
            durationMs: Date.now() - startTime,
          },
          'RECOVERY_FAILED',
          400
        );
      } catch (err) {
        // Every executor call above is inside its own try, so a throw that
        // reaches here came from outside a strategy: refreshing the registry,
        // the bookkeeping between strategies, or building an answer. The fault
        // is the server's (the caller's payload was validated above), so it
        // is a 500.
        const message = err instanceof Error ? err.message : String(err);
        if (acted) {
          // A strategy HAD reported success, and the server failed while
          // building the success answer. The verdict is still stated as
          // true, with what acted, inside a failed envelope. A reader must
          // not take this 500 for "nothing acted"; the Python reader reads a
          // stated success inside a failed 5xx as UNKNOWN and never retries
          // on it.
          return {
            success: false,
            data: {
              attemptSucceeded: true,
              originalActionPerformed: acted.isOriginal,
              originalActionAttempted: ranOriginal,
              strategiesAttempted,
              finalResult: acted.result,
              error: message,
              durationMs: Date.now() - startTime,
            },
            error: message,
            code: mapInternalErrorCode('RECOVERY_ERROR', message),
            timestamp: Date.now(),
            httpStatus: 500,
          };
        }
        // No strategy reported success, so the verdict is `false`.
        return recoveryNotSucceeded(
          {
            attemptSucceeded: false,
            originalActionAttempted: ranOriginal,
            strategiesAttempted,
            finalResult: lastResult,
            error: message,
            durationMs: Date.now() - startTime,
          },
          'RECOVERY_ERROR',
          500
        );
      }
    },

    // =========================================================================
    // Cross-App Analysis Handlers
    // =========================================================================

    analyzePageData: async (): Promise<APIResponse<PageDataMap>> => {
      try {
        const controlSnapshot = registry.createSnapshot();
        const snapshot = snapshotManager.createSnapshot(controlSnapshot);
        const result = extractPageData(snapshot.elements);
        return success(result);
      } catch (err) {
        return error((err as Error).message, 'ANALYZE_DATA_ERROR');
      }
    },

    analyzePageRegions: async (): Promise<APIResponse<PageRegionMap>> => {
      try {
        const controlSnapshot = registry.createSnapshot();
        const snapshot = snapshotManager.createSnapshot(controlSnapshot);
        const result = segmentPageRegions(snapshot.elements);
        return success(result);
      } catch (err) {
        return error((err as Error).message, 'ANALYZE_REGIONS_ERROR');
      }
    },

    analyzeStructuredData: async (): Promise<APIResponse<StructuredDataExtraction>> => {
      try {
        const controlSnapshot = registry.createSnapshot();
        const snapshot = snapshotManager.createSnapshot(controlSnapshot);
        const result = extractStructuredData(snapshot.elements);
        return success(result);
      } catch (err) {
        return error((err as Error).message, 'ANALYZE_STRUCTURED_DATA_ERROR');
      }
    },

    crossAppCompare: async (request: {
      sourceSnapshot: SemanticSnapshot;
      targetSnapshot: SemanticSnapshot;
      sourceComponents?: ComponentInfo[];
      targetComponents?: ComponentInfo[];
    }): Promise<APIResponse<CrossAppComparisonReport>> => {
      try {
        const hasComponents = request.sourceComponents && request.targetComponents;
        const report = generateComparisonReport(
          request.sourceSnapshot,
          request.targetSnapshot,
          hasComponents
            ? {
                config: { includeComponents: true },
                sourceComponents: request.sourceComponents,
                targetComponents: request.targetComponents,
              }
            : undefined
        );
        return success(report);
      } catch (err) {
        return error((err as Error).message, 'CROSS_APP_COMPARE_ERROR');
      }
    },

    // =========================================================================
    // Performance Diagnostics Handlers
    // =========================================================================

    getPerformanceEntries: async (): Promise<APIResponse<unknown>> => {
      // Performance entries are browser-only; the SDK handler returns empty data.
      // The actual implementation lives in the browser transport (useUIBridgeTransport).
      return {
        success: true,
        data: { navigation: null, resources: [], paint: [] },
        timestamp: Date.now(),
      };
    },

    clearPerformanceEntries: async (): Promise<APIResponse<{ cleared: boolean }>> => {
      return { success: true, data: { cleared: true }, timestamp: Date.now() };
    },

    getBrowserEvents: async (params?: {
      type?: string;
      since?: number;
      limit?: number;
      severity?: string;
      deduplicate?: boolean;
    }): Promise<APIResponse<BrowserEventsResponse>> => {
      try {
        if (!hasFullEventAPI(consoleCapture)) {
          // Fallback: legacy ConsoleCapturelike only has console errors
          if (consoleCapture) {
            const errors = params?.since
              ? consoleCapture.getConsoleSince(params.since)
              : consoleCapture.getConsoleRecent(params?.limit ?? 50);
            return answerFromCapture(consoleCapture, EVENTS_UNKNOWN, errors, {
              events: errors,
              count: errors.length,
            });
          }
          return liftInnerFailure(noCapture(EVENTS_UNKNOWN, NO_CAPTURE));
        }

        // Full browser event API available
        let events: AnyCapturedEvent[];
        if (params?.type) {
          events = consoleCapture.getByType(params.type as BrowserEventType);
          if (params.since) {
            events = events.filter((e) => e.timestamp >= params.since!);
          }
        } else if (params?.since) {
          events = consoleCapture.getSince(params.since);
        } else {
          events = consoleCapture.getRecent(params?.limit ?? 100);
        }

        // Apply severity filter
        if (params?.severity) {
          events = filterBySeverity(events, params.severity as ErrorSeverity);
        }

        // Apply deduplication
        if (params?.deduplicate) {
          const grouped = deduplicateEvents(events);
          return answerFromCapture(consoleCapture, EVENTS_UNKNOWN, events, {
            events,
            count: events.length,
            deduplicated: grouped,
            uniqueCount: grouped.length,
          });
        }

        // Apply limit after filtering
        if (params?.limit && events.length > params.limit) {
          events = events.slice(-params.limit);
        }

        return answerFromCapture(consoleCapture, EVENTS_UNKNOWN, events, {
          events,
          count: events.length,
        });
      } catch (err) {
        return error((err as Error).message, 'BROWSER_EVENTS_ERROR');
      }
    },

    getTimeline: async (params?: {
      since?: number;
      limit?: number;
      minSeverity?: string;
    }): Promise<APIResponse<{ entries: TimelineEntry[]; count: number }>> => {
      try {
        if (!hasFullEventAPI(consoleCapture)) {
          return liftInnerFailure(
            noCapture('its event timeline is UNKNOWN (not empty)', NO_FULL_EVENT_CAPTURE)
          );
        }

        const entries = timelineBuffer.getTimeline(consoleCapture, {
          since: params?.since,
          limit: params?.limit,
          minSeverity: params?.minSeverity as ErrorSeverity | undefined,
        });

        return answerFromCapture(
          consoleCapture,
          'its event timeline is UNKNOWN (not empty)',
          entries,
          { entries, count: entries.length }
        );
      } catch (err) {
        return error((err as Error).message, 'TIMELINE_ERROR');
      }
    },

    // =========================================================================
    // Health Score Handler
    // =========================================================================

    getHealthReport: async (params?: { windowMs?: number }): Promise<APIResponse<HealthReport>> => {
      try {
        // No full capture: the health is UNKNOWN, never `healthy` / 100 (the
        // relay transport answers the same UB-OBS-PRODUCER-NOT-RUN).
        if (!hasFullEventAPI(consoleCapture)) {
          return liftInnerFailure(
            noCapture('its health is UNKNOWN (not healthy)', NO_FULL_EVENT_CAPTURE)
          );
        }

        const report = computeHealthReport(consoleCapture, {
          windowMs: params?.windowMs,
        });

        // Factor in visible framework error overlays — any visible overlay means broken
        if (hasFullEventAPI(consoleCapture)) {
          const overlays = consoleCapture.getFrameworkOverlays?.() ?? [];
          if (overlays.length > 0) {
            report.status = 'broken';
            report.score = Math.min(report.score, 10);
            const overlayNames = overlays.map((o) => o.framework).join(', ');
            report.summary = `Broken: ${overlayNames} error overlay visible. ${report.summary}`;
          }
        }

        // Never `healthy` from a capture that has stopped: nobody watches the page.
        return answerFromCapture(
          consoleCapture,
          'its health is UNKNOWN (not healthy)',
          report.status === 'healthy' ? [] : [report],
          report
        );
      } catch (err) {
        return error((err as Error).message, 'HEALTH_REPORT_ERROR');
      }
    },

    // =========================================================================
    // Network Chain Handlers
    // =========================================================================

    getNetworkChains: async (params?: {
      since?: number;
      limit?: number;
      failuresOnly?: boolean;
      url?: string;
    }): Promise<APIResponse<{ chains: NetworkChain[]; count: number }>> => {
      try {
        if (requestsUnwatchable) {
          return liftInnerFailure(
            noCapture('its network chains are UNKNOWN (not none)', REQUESTS_NOT_WATCHABLE)
          );
        }
        let chains: NetworkChain[];
        if (params?.failuresOnly) {
          chains = networkChainTracker.getFailures();
        } else if (params?.url) {
          chains = networkChainTracker.getByUrl(params.url);
        } else if (params?.since) {
          chains = networkChainTracker.getSince(params.since);
        } else {
          chains = networkChainTracker.getRecent(params?.limit ?? 50);
        }

        if (params?.since && !params?.failuresOnly && !params?.url) {
          // already filtered by since
        } else if (params?.since) {
          chains = chains.filter((c) => c.timestamp >= params.since!);
        }

        if (params?.limit && chains.length > params.limit) {
          chains = chains.slice(-params.limit);
        }

        // Correlate with recent console errors if capture available
        if (hasFullEventAPI(consoleCapture)) {
          const recentEvents = consoleCapture.getRecent(100);
          networkChainTracker.correlateErrors(recentEvents);
        }

        return success({ chains, count: chains.length });
      } catch (err) {
        return error((err as Error).message, 'NETWORK_CHAINS_ERROR');
      }
    },

    // =========================================================================
    // Error Session Handlers
    // =========================================================================

    startErrorSession: async (request: {
      label?: string;
    }): Promise<APIResponse<{ sessionId: string }>> => {
      try {
        // Refused, not started: a session nothing feeds would report "no errors".
        if (!feedLive) {
          return liftInnerFailure(
            noCapture(
              'its errors are UNKNOWN, and an error session cannot be started',
              feedMissing()
            )
          );
        }
        if (consoleCapture && !isRecording(consoleCapture)) {
          return liftInnerFailure(
            noCapture(
              'its errors are UNKNOWN, and an error session cannot be started',
              CAPTURE_STOPPED
            )
          );
        }
        const previous = errorSessionManager.getActive();
        if (previous) endStopCount(previous.id);
        const session = errorSessionManager.startSession(request?.label);
        sessionStops.set(session.id, { from: captureStops() });
        return success({ sessionId: session.id });
      } catch (err) {
        return error((err as Error).message, 'SESSION_ERROR');
      }
    },

    endErrorSession: async (): Promise<APIResponse<ErrorSessionSummary | null>> => {
      try {
        // Refused before the session state is touched.
        if (!feedLive) {
          return liftInnerFailure(
            noCapture("the error session's errors are UNKNOWN (not none)", feedMissing())
          );
        }
        const active = errorSessionManager.getActive()?.getSummary();
        const subject = "the error session's errors are UNKNOWN (not none)";
        const partial = active !== undefined && (cutOff(active.id) || !isRecording(consoleCapture));
        if (partial && active.totalEventCount === 0) {
          // Refused before a stopped capture's session is touched, as the relay
          // transport does. One that is recording again can never make up what
          // it missed, so it is ended.
          if (isRecording(consoleCapture)) {
            endStopCount(active.id);
            errorSessionManager.endSession();
          }
          return liftInnerFailure(noCapture(subject, CAPTURE_STOPPED));
        }
        if (active) endStopCount(active.id);
        const summary = errorSessionManager.endSession();
        if (!summary || !partial) return success(summary);
        return success({ ...summary, recording: false as const });
      } catch (err) {
        return error((err as Error).message, 'SESSION_ERROR');
      }
    },

    getErrorSessions: async (): Promise<APIResponse<ErrorSessionSummary[]>> => {
      try {
        // A displaced instance's sessions stopped counting at displacement, so
        // their summaries are not a measurement any more. Never fed: no session
        // could have started, and `[]` is honest.
        if (!feedLive && captureFeedsErrorState) {
          return liftInnerFailure(
            noCapture("its error sessions' counts are UNKNOWN (not final)", feedMissing())
          );
        }
        const sessions = errorSessionManager.getSessions();
        // A session that a stop cut off did not count all of its time and is left
        // out, as is one still open on a capture that is stopped now. Where
        // nothing is left to list, it is UNKNOWN.
        const stoppedNow = consoleCapture !== undefined && !isRecording(consoleCapture);
        const counted = sessions.filter(
          (session) => !cutOff(session.id) && !(stoppedNow && session.endedAt === undefined)
        );
        if (counted.length === 0 && sessions.length > 0) {
          return liftInnerFailure(
            noCapture("its error sessions' counts are UNKNOWN (not final)", CAPTURE_STOPPED)
          );
        }
        return success(counted);
      } catch (err) {
        return error((err as Error).message, 'SESSION_ERROR');
      }
    },

    captureErrorBaseline: async (request: {
      label: string;
    }): Promise<APIResponse<{ label: string; capturedAt: number; fingerprintCount: number }>> => {
      try {
        const label = request?.label;
        if (!label) {
          return error('Missing required "label" field in request body', 'VALIDATION_ERROR');
        }
        if (!hasFullEventAPI(consoleCapture)) {
          return error('Browser event capture not available', 'NO_CAPTURE');
        }
        // No baseline is stored: an unmeasured one would make every later error new.
        if (!isRecording(consoleCapture)) {
          return liftInnerFailure(
            noCapture('its baseline errors are UNKNOWN (not zero)', CAPTURE_STOPPED)
          );
        }
        const baseline = errorSessionManager.captureBaseline(label, consoleCapture);
        return success({
          label: baseline.label,
          capturedAt: baseline.capturedAt,
          fingerprintCount: baseline.fingerprints.size,
        });
      } catch (err) {
        return error((err as Error).message, 'BASELINE_ERROR');
      }
    },

    compareErrorBaseline: async (request: {
      label: string;
    }): Promise<APIResponse<BaselineComparison | null>> => {
      try {
        const label = request?.label;
        if (!label) {
          return error('Missing required "label" field in request body', 'VALIDATION_ERROR');
        }
        if (consoleCapture && !isRecording(consoleCapture)) {
          return liftInnerFailure(
            noCapture('its current errors are UNKNOWN (not zero)', CAPTURE_STOPPED)
          );
        }
        const active = errorSessionManager.getActive();
        if (active && cutOff(active.id)) {
          return liftInnerFailure(
            noCapture("the error session's errors are UNKNOWN (not zero)", CAPTURE_STOPPED)
          );
        }
        const comparison = errorSessionManager.compareToBaseline(
          label,
          hasFullEventAPI(consoleCapture) ? consoleCapture : undefined
        );
        if (comparison === null) {
          return error(`Baseline '${label}' not found`, 'NOT_FOUND');
        }
        return success(comparison);
      } catch (err) {
        return error((err as Error).message, 'BASELINE_ERROR');
      }
    },

    // =========================================================================
    // Error Snapshot Handlers
    // =========================================================================

    getErrorSnapshots: async (params?: {
      limit?: number;
    }): Promise<APIResponse<{ snapshots: ErrorSnapshot[]; count: number }>> => {
      try {
        const typed = typedQuery(params ?? {}, ERROR_SNAPSHOTS_QUERY_TYPES);
        if (!typed.ok) return error(typed.message, 'INVALID_REQUEST');
        params = typed.query;
        if (!feedLive) {
          return liftInnerFailure(
            noCapture('its error snapshots are UNKNOWN (not none)', feedMissing())
          );
        }
        const snapshots = errorSnapshotBuffer.getRecent(params?.limit ?? 10);
        const data = { snapshots, count: snapshots.length };
        if (!consoleCapture) return success(data);
        return answerFromCapture(
          consoleCapture,
          'its error snapshots are UNKNOWN (not none)',
          snapshots,
          data
        );
      } catch (err) {
        return error((err as Error).message, 'ERROR_SNAPSHOTS_ERROR');
      }
    },

    // =========================================================================
    // Composite Error Report (one-call summary)
    // =========================================================================

    getErrorReport: async (): Promise<
      APIResponse<{
        health: HealthReport;
        recentErrors: AnyCapturedEvent[];
        activeSession: ErrorSessionSummary | null;
        snapshots: ErrorSnapshot[];
      }>
    > => {
      try {
        // Refused as a WHOLE read (not per half): a report whose health and
        // errors are unmeasured is not a report, and the relay transport
        // refuses it the same way.
        if (!hasFullEventAPI(consoleCapture)) {
          return liftInnerFailure(
            noCapture('its error report is UNKNOWN (not healthy)', NO_FULL_EVENT_CAPTURE)
          );
        }
        // Its snapshots and active session come from stores only a feeding
        // capture fills; unfed they would read as an empty `[]` / `null`. Still
        // refused as a whole read, so the report is never half measured.
        if (!feedLive) {
          return liftInnerFailure(
            noCapture(
              "its error report's session and snapshots are UNKNOWN (not none)",
              feedMissing()
            )
          );
        }

        // Health report
        const health = computeHealthReport(consoleCapture);

        // Recent errors (last 30s, error severity or above)
        const recentErrors = filterBySeverity(
          consoleCapture.getSince(Date.now() - 30_000),
          'error'
        );

        // Active session summary
        // One that a stop cut off is marked, and one that shows nothing for its
        // trouble makes the report UNKNOWN: it would read as "no errors".
        let activeSession: (ErrorSessionSummary & { recording?: false }) | null =
          errorSessionManager.getActive()?.getSummary() ?? null;
        if (activeSession && cutOff(activeSession.id)) {
          if (activeSession.totalEventCount === 0) {
            return liftInnerFailure(
              noCapture('its error report is UNKNOWN (not healthy)', CAPTURE_STOPPED)
            );
          }
          activeSession = { ...activeSession, recording: false };
        }

        // Recent error snapshots
        const snapshots = errorSnapshotBuffer.getRecent(5);

        return answerFromCapture(
          consoleCapture,
          'its error report is UNKNOWN (not healthy)',
          health.status === 'healthy' ? [] : [health],
          { health, recentErrors, activeSession, snapshots }
        );
      } catch (err) {
        return error((err as Error).message, 'ERROR_REPORT_ERROR');
      }
    },

    // =========================================================================
    // Design Review Handlers
    // =========================================================================

    // The design-inspection routes run through specs/design-request.ts, which
    // the browser relay calls too — one model whichever transport answers.
    getElementStyles: async (id: string): Promise<APIResponse<ElementStylesResponse>> => {
      try {
        const source = registry.getElement(id) as unknown as RegistryElementView | undefined;
        return success(elementStylesOf(id, source ?? undefined));
      } catch (err) {
        return error((err as Error).message, designFailureCode(err, 'DESIGN_STYLES_ERROR'));
      }
    },

    getElementStateStyles: async (
      id: string,
      request: { states?: InteractionStateName[] | null }
    ): Promise<APIResponse<{ elementId: string; stateStyles: StateStyles[] }>> => {
      try {
        // An unknown state name would come back as the default styles under
        // that name, which reads like a measurement: refuse it instead.
        const invalid = invalidStatesMessage(request?.states);
        if (invalid) return error(invalid, 'VALIDATION_ERROR');
        const rawElement = registry.getElement(id);
        if (!rawElement) {
          return error(`Element not found: ${id}`, 'ELEMENT_NOT_FOUND');
        }
        // A geometry element has no CSS interaction states: forcing `:hover`
        // on its host would read the canvas's styles as the entity's.
        if (isGeometryElement(rawElement as RegisteredElement)) {
          return error(geometryNoNodeMessage(id), 'NO_DOM_REFERENCE');
        }
        const el = rawElement as unknown as RegistryElementView;
        if (!el.element || !(el.element instanceof HTMLElement)) {
          return error('Element does not have a DOM reference', 'NO_DOM_REFERENCE');
        }
        const stateStyles = await captureStateVariations(el.element, request?.states ?? undefined);
        return success({ elementId: id, stateStyles });
      } catch (err) {
        return error((err as Error).message, 'DESIGN_STATE_STYLES_ERROR');
      }
    },

    getDesignSnapshot: async (
      request?: DesignSnapshotRequest
    ): Promise<APIResponse<DesignSnapshotResponse>> => {
      try {
        const elements = registry.getAllElements() as unknown as RegistryElementView[];
        return success(designSnapshotOf(elements, request));
      } catch (err) {
        return error((err as Error).message, designFailureCode(err, 'DESIGN_SNAPSHOT_ERROR'));
      }
    },

    getResponsiveSnapshots: async (
      request: ResponsiveSnapshotsRequest
    ): Promise<APIResponse<ResponsiveSnapshotsResponse>> => {
      try {
        // Read inside the root-width lock, once the capture's turn comes.
        const elements = () => registry.getAllElements() as unknown as RegistryElementView[];
        return success(await responsiveSnapshotsOf(elements, request));
      } catch (err) {
        return error((err as Error).message, designFailureCode(err, 'RESPONSIVE_SNAPSHOT_ERROR'));
      }
    },

    setViewportConstraints: async (
      request: Parameters<UIBridgeServerHandlers['setViewportConstraints']>[0]
    ): Promise<APIResponse<ViewportConstraintsResponse>> => {
      try {
        return success(await viewportConstraintsOf(request));
      } catch (err) {
        return error((err as Error).message, designFailureCode(err, 'VIEWPORT_CONSTRAINTS_ERROR'));
      }
    },

    runDesignAudit: async (
      request?: DesignAuditRequest
    ): Promise<APIResponse<DesignAuditResponse>> => {
      try {
        const elements = registry.getAllElements() as unknown as RegistryElementView[];
        return success(designAuditOf(elements, request, loadedStyleGuide));
      } catch (err) {
        return error((err as Error).message, designFailureCode(err, 'DESIGN_AUDIT_ERROR'));
      }
    },

    loadStyleGuide: async (request: {
      guide: StyleGuideConfig;
    }): Promise<APIResponse<{ loaded: boolean }>> => {
      try {
        loadedStyleGuide = request.guide;
        return success({ loaded: true });
      } catch (err) {
        return error((err as Error).message, 'LOAD_STYLE_GUIDE_ERROR');
      }
    },

    getStyleGuide: async (): Promise<APIResponse<StyleGuideConfig | null>> => {
      return success(loadedStyleGuide);
    },

    clearStyleGuide: async (): Promise<APIResponse<{ cleared: boolean }>> => {
      loadedStyleGuide = null;
      return success({ cleared: true });
    },

    // Style inference runs through specs/style-inference-request.ts, which the
    // browser relay calls too — one model whichever transport answers.
    inferStyleGuide: async (request) => {
      try {
        const elements = registry.getAllElements() as unknown as RegistryElementView[];
        return success(inferRegisteredStyleGuide(elements, request));
      } catch (err) {
        return error(
          (err as Error).message,
          styleInferenceFailureCode(err, 'STYLE_INFERENCE_ERROR')
        );
      }
    },

    diffDesignTokens: async (request) => {
      try {
        const elements = registry.getAllElements() as unknown as RegistryElementView[];
        return success(diffRegisteredDesignTokens(elements, request, loadedStyleGuide));
      } catch (err) {
        return error((err as Error).message, styleInferenceFailureCode(err, 'TOKEN_DRIFT_ERROR'));
      }
    },

    // Design compare and style fingerprint run through
    // specs/design-compare-request.ts, which the browser relay calls too.
    compareDesigns: async (request) => {
      try {
        const elements = registry.getAllElements() as unknown as RegistryElementView[];
        return success(compareRegisteredDesigns(elements, request));
      } catch (err) {
        return error((err as Error).message, designCompareFailureCode(err, 'DESIGN_COMPARE_ERROR'));
      }
    },

    styleFingerprint: async (request) => {
      try {
        const elements = registry.getAllElements() as unknown as RegistryElementView[];
        return success(fingerprintRegistered(elements, request));
      } catch (err) {
        return error(
          (err as Error).message,
          designCompareFailureCode(err, 'STYLE_FINGERPRINT_ERROR')
        );
      }
    },

    // Quality evaluation endpoints

    // The /design/evaluate family runs through specs/quality-request.ts, which
    // the browser relay calls too — one model whichever transport answers.
    evaluateQuality: async (
      request?: EvaluateRequest
    ): Promise<APIResponse<QualityEvaluationReport>> => {
      try {
        const elements = registry.getAllElements() as unknown as RegistryElementView[];
        return success(evaluateRegisteredQuality(elements, request, loadedStyleGuide));
      } catch (err) {
        return error((err as Error).message, qualityFailureCode(err, 'QUALITY_EVALUATION_ERROR'));
      }
    },

    getQualityContexts: async (): Promise<
      APIResponse<Array<{ name: string; description: string }>>
    > => {
      return success(listContexts());
    },

    saveBaseline: async (
      request?: QualityBaselineRequest
    ): Promise<APIResponse<{ saved: boolean; elementCount: number }>> => {
      try {
        const elements = registry.getAllElements() as unknown as RegistryElementView[];
        savedBaseline = captureQualityBaseline(elements, request);
        return success({ saved: true, elementCount: savedBaseline.elements.length });
      } catch (err) {
        return error((err as Error).message, qualityFailureCode(err, 'SAVE_BASELINE_ERROR'));
      }
    },

    diffBaseline: async (
      request?: QualityDiffRequest
    ): Promise<APIResponse<SnapshotDiffReport>> => {
      try {
        if (!savedBaseline) {
          return error('No baseline saved. Call saveBaseline first.', 'NO_BASELINE');
        }
        const elements = registry.getAllElements() as unknown as RegistryElementView[];
        return success(diffQualityBaseline(savedBaseline, elements, request));
      } catch (err) {
        return error((err as Error).message, qualityFailureCode(err, 'DIFF_BASELINE_ERROR'));
      }
    },

    // =========================================================================
    // Form State Awareness Handlers
    // =========================================================================

    getForms: async (): Promise<APIResponse<FormsResponse>> => {
      try {
        refreshElements();
        const elements = registry.getAllElements() as FormDiscoveryElement[];
        return success<FormsResponse>(discoverForms(elements));
      } catch (err) {
        return error((err as Error).message, 'FORMS_ERROR');
      }
    },

    fillForm: async (request: FillFormRequest): Promise<APIResponse<FillResult>> => {
      try {
        if (!request?.fields || Object.keys(request.fields).length === 0) {
          return error('Request must include a non-empty "fields" map', 'VALIDATION_ERROR');
        }
        if (actionExecutor.fillForm) {
          const result = await actionExecutor.fillForm(request);
          return success<FillResult>(result);
        }
        return error('fillForm is not supported by the current action executor', 'UNSUPPORTED');
      } catch (err) {
        return error((err as Error).message, 'FILL_FORM_ERROR');
      }
    },

    snapshotForms: async (): Promise<APIResponse<FormSnapshot>> => {
      try {
        const snapshot = captureFormSnapshot();
        return success<FormSnapshot>(snapshot);
      } catch (err) {
        return error((err as Error).message, 'FORM_SNAPSHOT_ERROR');
      }
    },

    diffForms: async (request: {
      before: FormSnapshot;
      after: FormSnapshot;
    }): Promise<APIResponse<FormDiff>> => {
      try {
        if (!request.before || !request.after) {
          return error('Both "before" and "after" snapshots are required', 'INVALID_REQUEST');
        }
        const diff = diffFormSnapshots(request.before, request.after);
        return success<FormDiff>(diff);
      } catch (err) {
        return error((err as Error).message, 'FORM_DIFF_ERROR');
      }
    },

    // =========================================================================
    // Clipboard Handlers
    // =========================================================================

    getClipboard: async (): Promise<APIResponse<{ text: string | null; formats: string[] }>> => {
      try {
        if (typeof navigator === 'undefined' || !navigator.clipboard) {
          return error('Clipboard API not available in this environment', 'CLIPBOARD_UNAVAILABLE');
        }

        try {
          const perm = await navigator.permissions.query({
            name: 'clipboard-read' as PermissionName,
          });
          if (perm.state === 'denied') {
            return error('Clipboard read permission denied', 'CLIPBOARD_PERMISSION_DENIED');
          }
        } catch {
          // Permissions API may not support clipboard-read query in all browsers
        }

        const text = await navigator.clipboard.readText();
        const formats: string[] = ['text/plain'];

        return success({ text, formats });
      } catch (err) {
        return error((err as Error).message, 'CLIPBOARD_READ_ERROR');
      }
    },

    setClipboard: async (request: {
      text: string;
      html?: string;
    }): Promise<APIResponse<{ written: boolean; formats: string[] }>> => {
      try {
        if (typeof navigator === 'undefined' || !navigator.clipboard) {
          return error('Clipboard API not available in this environment', 'CLIPBOARD_UNAVAILABLE');
        }

        if (!request?.text && !request?.html) {
          return error('Request must include "text" or "html"', 'VALIDATION_ERROR');
        }

        const formats: string[] = [];

        if (request.html) {
          const items = [
            new ClipboardItem({
              'text/html': new Blob([request.html], { type: 'text/html' }),
              'text/plain': new Blob([request.text || ''], { type: 'text/plain' }),
            }),
          ];
          await navigator.clipboard.write(items);
          formats.push('text/html', 'text/plain');
        } else {
          await navigator.clipboard.writeText(request.text);
          formats.push('text/plain');
        }

        return success({ written: true, formats });
      } catch (err) {
        return error((err as Error).message, 'CLIPBOARD_WRITE_ERROR');
      }
    },

    // =========================================================================
    // Network Request Monitoring Handlers
    // =========================================================================

    getNetworkRequests: async (params) => {
      if (!networkTracker) return noNetworkTracker();
      const filter: NetworkRequestFilter = {};
      if (params?.status) filter.status = params.status as NetworkRequestStatus;
      if (params?.method) filter.method = params.method;
      if (params?.urlPattern) filter.urlPattern = params.urlPattern;
      if (params?.failuresOnly) filter.failuresOnly = params.failuresOnly;
      if (params?.since) filter.since = params.since;
      if (params?.limit) filter.limit = params.limit;

      const requests = networkTracker.getAll(filter);
      const inFlight = networkTracker.getInFlight();
      return {
        success: true,
        data: { requests, count: requests.length, inFlightCount: inFlight.length },
        timestamp: Date.now(),
      };
    },

    getNetworkRequestsInFlight: async () => {
      if (!networkTracker) return noNetworkTracker();
      const requests = networkTracker.getInFlight();
      return {
        success: true,
        data: { requests, count: requests.length },
        timestamp: Date.now(),
      };
    },

    waitForNetworkRequest: async (request) => {
      if (!networkTracker) return noNetworkTracker();
      try {
        const result = await networkTracker.waitForRequest(request);
        return {
          success: true,
          data: result,
          timestamp: Date.now(),
        };
      } catch (err) {
        return error((err as Error).message, 'NETWORK_WAIT_ERROR');
      }
    },

    getNetworkRequest: async (id) => {
      if (!networkTracker) return noNetworkTracker();
      const entry = networkTracker.getById(id);
      if (!entry) {
        return {
          success: false,
          error: `Request not found: ${id}`,
          code: mapInternalErrorCode('NOT_FOUND'),
          timestamp: Date.now(),
        };
      }
      return {
        success: true,
        data: entry,
        timestamp: Date.now(),
      };
    },

    // =========================================================================
    // Idle Detection Handlers
    // =========================================================================

    getIdleStatus: async () => {
      if (!idleDetector) {
        return noIdleDetector();
      }
      return success(idleDetector.getStatus());
    },

    getIdleSignalStatus: async (signal: string) => {
      if (!idleDetector) {
        return noIdleDetector();
      }
      const status = idleDetector.getSignalStatus(signal);
      if (!status) {
        return error(
          `Signal not found: ${signal}. Available: ${idleDetector.getSignalNames().join(', ')}`,
          'SIGNAL_NOT_FOUND'
        );
      }
      return success(status);
    },

    waitForIdle: async (request?: {
      timeout?: number;
      minStableMs?: number;
      exclude?: string[];
    }) => {
      if (!idleDetector) {
        return noIdleDetector();
      }
      try {
        const status = await idleDetector.waitForIdle({
          timeout: request?.timeout,
          minStableMs: request?.minStableMs,
          exclude: request?.exclude,
        });
        return success(status);
      } catch (err) {
        return error((err as Error).message, 'IDLE_TIMEOUT');
      }
    },

    waitForSignalIdle: async (
      signal: string,
      request?: { timeout?: number; minStableMs?: number }
    ) => {
      if (!idleDetector) {
        return noIdleDetector();
      }
      try {
        const status = await idleDetector.waitForSignal(signal, {
          timeout: request?.timeout,
          minStableMs: request?.minStableMs,
        });
        return success(status);
      } catch (err) {
        return error((err as Error).message, 'IDLE_TIMEOUT');
      }
    },

    waitForTargets: async (request: {
      targets: Array<string | { indicator: string }>;
      timeout?: number;
      minStableMs?: number;
    }) => {
      if (!idleDetector) {
        return noIdleDetector();
      }
      try {
        const results = await idleDetector.waitFor(request.targets, {
          timeout: request.timeout,
          minStableMs: request.minStableMs,
        });
        return success(results);
      } catch (err) {
        return error((err as Error).message, 'IDLE_TIMEOUT');
      }
    },

    // Undo/redo awareness endpoints
    getUndoState: async () => {
      if (!undoTracker) {
        return error('Undo tracking is not available', 'UNDO_UNAVAILABLE');
      }
      try {
        const state = undoTracker.getState();
        return success(state);
      } catch (err) {
        return error((err as Error).message, 'UNDO_ERROR');
      }
    },

    executeUndo: async () => {
      if (!undoTracker) {
        return error('Undo tracking is not available', 'UNDO_UNAVAILABLE');
      }
      try {
        const executed = undoTracker.executeUndo();
        return success({ executed });
      } catch (err) {
        return error((err as Error).message, 'UNDO_ERROR');
      }
    },

    executeRedo: async () => {
      if (!undoTracker) {
        return error('Undo tracking is not available', 'UNDO_UNAVAILABLE');
      }
      try {
        const executed = undoTracker.executeRedo();
        return success({ executed });
      } catch (err) {
        return error((err as Error).message, 'UNDO_ERROR');
      }
    },

    // =========================================================================
    // State Summary (Phase 1.3, plan 2026-05-03)
    // =========================================================================

    getStateSummary: async (): Promise<APIResponse<StateSummary>> => {
      try {
        const snapshot = registry.createSnapshot() as ControlSnapshot & {
          route?: string;
          activeTab?: string;
        };
        // Layout-positioned + visible: same predicate the AI/find ranking
        // uses to mean "the user can actually see it right now". Avoids
        // false positives from `display:none` slots that still register.
        const visibleElementCount = snapshot.elements.reduce((acc, el) => {
          const state = el.state as Partial<typeof el.state> | undefined;
          const rect = state?.rect;
          const hasLayout = !!rect && (rect.width > 0 || rect.height > 0);
          const isVisible = state?.visible !== false && !isVisibilityUnmeasured(state);
          return acc + (hasLayout && isVisible ? 1 : 0);
        }, 0);
        const visibilityUnmeasuredCount = countLaidOutUnmeasured(snapshot.elements);

        const modalOpen = (snapshot.modalStack?.count ?? 0) > 0;

        // Three-state: an unmeasured buffer answers `null` plus its reason,
        // never a default `false` ("no errors" from a read nobody made).
        let hasErrors: boolean | null = null;
        let hasErrorsUnmeasuredReason: string | null = null;
        if (!consoleCapture) {
          hasErrorsUnmeasuredReason = noCapture(
            'its console errors are UNKNOWN (not zero)',
            NO_CONSOLE_CAPTURE
          ).error;
        } else {
          try {
            const recent: unknown = consoleCapture.getConsoleRecent(1);
            if (Array.isArray(recent) && recent.length === 0 && !isRecording(consoleCapture)) {
              hasErrorsUnmeasuredReason = noCapture(CONSOLE_UNKNOWN, CAPTURE_STOPPED).error;
            } else if (Array.isArray(recent)) {
              hasErrors = recent.length > 0;
            } else {
              hasErrorsUnmeasuredReason = `getConsoleRecent returned ${
                recent === null ? 'null' : typeof recent
              }, not an array, so its console errors are UNKNOWN (not zero)`;
            }
          } catch (err) {
            hasErrorsUnmeasuredReason = `getConsoleRecent threw (${
              err instanceof Error ? err.message : String(err)
            }), so its console errors are UNKNOWN (not zero)`;
          }
        }

        const idleSignals = idleDetector ? idleDetector.getStatus() : null;

        return success({
          visibleElementCount,
          visibilityUnmeasuredCount,
          modalOpen,
          hasErrors,
          hasErrorsUnmeasuredReason,
          idleSignals,
          registeredComponents: snapshot.components.length,
          route: snapshot.route ?? null,
          activeTab: snapshot.activeTab ?? null,
        });
      } catch (err) {
        return error((err as Error).message, 'STATE_SUMMARY_ERROR');
      }
    },

    // =========================================================================
    // Page Health Diagnostics
    // =========================================================================

    /**
     * `/control/page-health` — port of the runner's page-health analyzer
     * (qontinui-runner src-tauri/src/mcp/ui_bridge/screenshots.rs::
     * ui_bridge_page_health_handler) running over the SDK-side snapshot.
     *
     * Answers with an `Observation<PageHealthValue>` (producer
     * `sdk/page-health`). "Could not look" is an ANSWER, not a transport
     * error: a snapshot with no `elements` array, an empty registry, or a
     * thrown snapshot/analyzer is `success: true` carrying
     * `status: "unknown"` with a typed `unknown.code` — never a CRITICAL
     * report over zero elements, and never an `error(...)`.
     */
    pageHealth: async () => success(diagnoseSnapshotPageHealth(() => registry.createSnapshot())),

    /**
     * `/control/visibility` — WHAT IS COVERING WHAT, page-wide.
     *
     * `pageHealth` and `discover` both report per-element visibility, but
     * neither answers the question an operator or an autonomous tester
     * actually asks after a layout regression: "is any floating widget
     * hiding something?". Answering it needs the DIRECTED relation —
     * occluder -> occluded.
     *
     * The sweep itself lives in `./visibility-report`, shared with the relay
     * twin in `relay-handlers.ts` so the two surfaces cannot drift. This
     * handler's only job is to supply the LIVE inputs: element state read
     * straight off the registry, and the tracked modal stack. Read that
     * module for which occlusion arm this is and why it is the only one.
     *
     * `minRatio` filters hairline overlaps (default 0.02). `includeExpected`
     * (default false) drops occlusions whose occluder is a tracked modal.
     */
    visibility: async (params?: {
      minRatio?: number;
      includeExpected?: boolean;
      recency?: string;
    }) => {
      try {
        const all = registry.getAllElements() as Array<{
          id: string;
          label?: string;
          element?: unknown;
          getState: () => {
            occludedBy?: string;
            occludedPct?: number;
            clippedPct?: number;
            clipScrollable?: boolean;
            textContent?: string;
            visibilityReason?: string;
          };
        }>;

        return success(
          buildVisibilityReport({
            elements: all.map((el) => {
              const state = el.getState();
              return {
                id: el.id,
                // §4.6: the registry row's label is raw (scrubbed only on
                // serialization) and the report echoes it in `occlusions[]`.
                // Any element node, of this realm or another (`nodeType`).
                label: scrubContent(
                  el.label,
                  isDomElement(el.element) ? (el.element as HTMLElement) : null
                ),
                occludedBy: state?.occludedBy,
                occludedPct: state?.occludedPct,
                clippedPct: state?.clippedPct,
                clipScrollable: state?.clipScrollable,
                textContent: state?.textContent,
                visibilityReason: state?.visibilityReason,
              };
            }),
            modalContext: registry.getModalContext?.(),
            minRatio: params?.minRatio,
            includeExpected: params?.includeExpected,
          })
        );
      } catch (err) {
        return error((err as Error).message, 'VISIBILITY_ERROR');
      }
    },

    // =========================================================================
    // API Discovery
    // =========================================================================

    getCapabilities: async (): Promise<APIResponse<CapabilitiesResponse>> => {
      return {
        success: true,
        data: {
          version: '0.3.0',
          categories: {
            elements: {
              description: 'Discover, inspect, and interact with UI elements',
              endpoints: [
                {
                  method: 'GET',
                  path: '/control/elements',
                  description: 'List all registered elements',
                },
                {
                  method: 'GET',
                  path: '/control/element/:id',
                  description: 'Get element details by ID',
                },
                {
                  method: 'GET',
                  path: '/control/element/:id/state',
                  description: 'Get element state',
                },
                {
                  method: 'GET',
                  path: '/control/element/:id/react-state',
                  description: 'Get React props and fiber state for element',
                },
                {
                  method: 'GET',
                  path: '/control/element/:id/capture',
                  description: 'Structural capture (matches_isolated_render) rooted at the element',
                },
                {
                  method: 'POST',
                  path: '/control/element/:id/action',
                  description: 'Execute action on element',
                },
                {
                  method: 'POST',
                  path: '/control/batch-execute',
                  description:
                    'Execute an ordered batch of action, componentAction, wait and snapshot steps',
                },
              ],
            },
            components: {
              description: 'Inspect and interact with UI components',
              endpoints: [
                {
                  method: 'GET',
                  path: '/control/components',
                  description: 'List all registered components',
                },
                {
                  method: 'GET',
                  path: '/control/component/:id',
                  description: 'Get component details by ID',
                },
                {
                  method: 'GET',
                  path: '/control/component/:id/state',
                  description: 'Get component state',
                },
                {
                  method: 'GET',
                  path: '/control/component/:id/capture',
                  description: 'Structural capture (matches_isolated_render) of the component',
                },
                {
                  method: 'POST',
                  path: '/control/component/:id/action/:actionId',
                  description: 'Execute action on component',
                },
              ],
            },
            discovery: {
              description: 'Find elements and capture page snapshots',
              endpoints: [
                {
                  method: 'POST',
                  path: '/control/find',
                  description: 'Find elements matching criteria',
                },
                {
                  method: 'POST',
                  path: '/control/discover',
                  description: 'Discover elements (deprecated, use /control/find)',
                },
                {
                  method: 'GET',
                  path: '/control/snapshot',
                  description: 'Capture full control snapshot',
                },
                { method: 'GET', path: '/control/workflows', description: 'List all workflows' },
                {
                  method: 'POST',
                  path: '/control/workflow/:id/run',
                  description: 'Run a workflow',
                },
                {
                  method: 'GET',
                  path: '/control/workflow/:runId/status',
                  description: 'Get workflow run status',
                },
              ],
            },
            navigation: {
              description: 'Page navigation controls',
              endpoints: [
                {
                  method: 'POST',
                  path: '/control/page/refresh',
                  description: 'Refresh current page',
                },
                { method: 'POST', path: '/control/page/navigate', description: 'Navigate to URL' },
                { method: 'POST', path: '/control/page/back', description: 'Navigate back' },
                { method: 'POST', path: '/control/page/forward', description: 'Navigate forward' },
              ],
            },
            ai: {
              description: 'AI-native search, execution, assertions, and semantic analysis',
              endpoints: [
                {
                  method: 'POST',
                  path: '/ai/search',
                  description: 'Search elements using natural language',
                },
                {
                  method: 'POST',
                  path: '/ai/find',
                  description: 'Find element by natural language query',
                },
                {
                  method: 'POST',
                  path: '/ai/execute',
                  description: 'Execute action via natural language',
                },
                { method: 'POST', path: '/ai/assert', description: 'Assert UI condition' },
                {
                  method: 'POST',
                  path: '/ai/assert/batch',
                  description: 'Assert multiple UI conditions',
                },
                {
                  method: 'GET',
                  path: '/ai/snapshot',
                  description: 'Get semantic snapshot of current page',
                },
                {
                  method: 'GET',
                  path: '/ai/diff',
                  description:
                    'Get semantic diff since last snapshot, or since `?since=`: a snapshotId, or a timestamp in ms (the newest retained snapshot at or before it); a since naming none of the 10 retained snapshots is refused UB-VALIDATION-ERROR',
                },
                {
                  method: 'GET',
                  path: '/ai/summary',
                  description: 'Get natural language page summary',
                },
                {
                  method: 'GET',
                  path: '/ai/analyze',
                  description:
                    'Get everything actionable about the screen in one answer: grouped elements, forms, modals, errors, toasts and loading state',
                },
                {
                  method: 'POST',
                  path: '/ai/semantic-search',
                  description: 'Search using semantic embeddings',
                },
              ],
            },
            change_tracking: {
              description: 'Track, diff, and analyze UI changes',
              endpoints: [
                {
                  method: 'POST',
                  path: '/ai/execute-with-diff',
                  description: 'Execute action and capture diff',
                },
                {
                  method: 'POST',
                  path: '/ai/wait-for-change',
                  description: 'Wait for UI change matching predicate',
                },
                {
                  method: 'GET',
                  path: '/ai/categorize-last-diff',
                  description: 'Categorize the last diff',
                },
                {
                  method: 'POST',
                  path: '/ai/scoped-diff',
                  description: 'Get diff scoped to element/region',
                },
                {
                  method: 'POST',
                  path: '/ai/summarize-diff',
                  description: 'Summarize diff within token budget',
                },
                {
                  method: 'POST',
                  path: '/ai/structured-changes',
                  description: 'Analyze structured changes (tables, lists)',
                },
                {
                  method: 'POST',
                  path: '/ai/change-buffer/enable',
                  description: 'Enable change buffer',
                },
                {
                  method: 'POST',
                  path: '/ai/change-buffer/disable',
                  description: 'Disable change buffer',
                },
                {
                  method: 'POST',
                  path: '/ai/change-buffer/drain',
                  description: 'Drain buffered changes',
                },
                {
                  method: 'GET',
                  path: '/ai/change-buffer/size',
                  description: 'Get change buffer size',
                },
                { method: 'POST', path: '/ai/bookmarks', description: 'Save snapshot bookmark' },
                { method: 'GET', path: '/ai/bookmarks', description: 'List all bookmarks' },
                { method: 'GET', path: '/ai/bookmark/:name', description: 'Get bookmark by name' },
                { method: 'DELETE', path: '/ai/bookmark/:name', description: 'Delete bookmark' },
                {
                  method: 'GET',
                  path: '/ai/bookmark/:name/diff',
                  description: 'Get diff from bookmark',
                },
              ],
            },
            idle_detection: {
              description: 'Detect and wait for UI idle states',
              endpoints: [
                {
                  method: 'GET',
                  path: '/control/idle-status',
                  description: 'Get composite idle status',
                },
                {
                  method: 'POST',
                  path: '/control/wait-for-idle',
                  description: 'Wait for UI to become idle',
                },
                {
                  method: 'POST',
                  path: '/control/wait-for-targets',
                  description: 'Wait for specific idle targets',
                },
                {
                  method: 'GET',
                  path: '/control/idle-status/:signal',
                  description: 'Get idle status for specific signal',
                },
                {
                  method: 'POST',
                  path: '/control/wait-for-idle/:signal',
                  description: 'Wait for specific signal to become idle',
                },
              ],
            },
            network: {
              description: 'Monitor network requests',
              endpoints: [
                {
                  method: 'GET',
                  path: '/control/network-requests',
                  description: 'List network requests',
                },
                {
                  method: 'GET',
                  path: '/control/network-requests/in-flight',
                  description: 'List in-flight requests',
                },
                {
                  method: 'POST',
                  path: '/control/network-requests/wait',
                  description: 'Wait for network request matching criteria',
                },
                {
                  method: 'GET',
                  path: '/control/network-request/:id',
                  description: 'Get network request details',
                },
                {
                  method: 'GET',
                  path: '/control/network-chains',
                  description: 'Get network request chains',
                },
              ],
            },
            forms: {
              description: 'Form state inspection, filling, and diffing',
              endpoints: [
                { method: 'GET', path: '/control/forms', description: 'Get all form states' },
                { method: 'POST', path: '/control/fill', description: 'Fill form fields' },
                {
                  method: 'POST',
                  path: '/control/forms/snapshot',
                  description: 'Capture form snapshot',
                },
                {
                  method: 'POST',
                  path: '/control/forms/diff',
                  description: 'Diff two form snapshots',
                },
              ],
            },
            design: {
              description: 'Design review, style auditing, and quality evaluation',
              endpoints: [
                {
                  method: 'GET',
                  path: '/design/element/:id/styles',
                  description: 'Get element computed styles',
                },
                {
                  method: 'POST',
                  path: '/design/element/:id/state-styles',
                  description: 'Get element styles across interaction states',
                },
                {
                  method: 'POST',
                  path: '/design/snapshot',
                  description: 'Capture design snapshot',
                },
                {
                  method: 'POST',
                  path: '/design/responsive',
                  description:
                    'Capture design snapshots at constrained root widths (method ' +
                    "'document-width-constraint': @media width queries do not re-evaluate)",
                },
                {
                  method: 'POST',
                  path: '/design/audit',
                  description:
                    "Audit against the provided or loaded style guide (mode 'style-guide'), " +
                    "else built-in heuristics (mode 'heuristic')",
                },
                {
                  method: 'POST',
                  path: '/design/style-guide/load',
                  description: 'Load style guide configuration',
                },
                {
                  method: 'GET',
                  path: '/design/style-guide',
                  description: 'Get current style guide',
                },
                { method: 'DELETE', path: '/design/style-guide', description: 'Clear style guide' },
                {
                  method: 'POST',
                  path: '/design/style-guide/infer',
                  description: 'Infer a draft style guide and token inventory from computed styles',
                },
                {
                  method: 'POST',
                  path: '/design/tokens/drift',
                  description: 'Report drift between computed styles and declared design tokens',
                },
                {
                  method: 'POST',
                  path: '/design/compare',
                  description:
                    'Compare a target page with a reference, dimension by dimension (no total)',
                },
                {
                  method: 'POST',
                  path: '/design/style-fingerprint',
                  description: 'A per-component style vector, and its distance to another',
                },
                { method: 'POST', path: '/design/evaluate', description: 'Evaluate UI quality' },
                {
                  method: 'GET',
                  path: '/design/evaluate/contexts',
                  description: 'List quality evaluation contexts',
                },
                {
                  method: 'POST',
                  path: '/design/evaluate/baseline',
                  description: 'Save quality baseline',
                },
                {
                  method: 'POST',
                  path: '/design/evaluate/diff',
                  description: 'Diff against quality baseline',
                },
              ],
            },
            debug: {
              description: 'Debugging tools, diagnostics, and error tracking',
              endpoints: [
                { method: 'GET', path: '/debug/action-history', description: 'Get action history' },
                { method: 'GET', path: '/debug/metrics', description: 'Get bridge metrics' },
                {
                  method: 'POST',
                  path: '/debug/highlight/:id',
                  description: 'Highlight element in UI',
                },
                {
                  method: 'GET',
                  path: '/debug/element-tree',
                  description: 'Get element tree structure',
                },
                {
                  method: 'GET',
                  path: '/debug/element-history/:id',
                  description: 'Get element event history',
                },
                {
                  method: 'GET',
                  path: '/control/console-errors',
                  description: 'Get captured console errors',
                  queryParams: {
                    since: 'number (epoch ms) — filter errors after this timestamp',
                    sinceId:
                      'number — monotonic cursor id; return entries with id > sinceId (takes precedence over since)',
                    limit: 'number (default 50, max 500) — max errors to return',
                    group: 'boolean (default false) — group errors by fingerprint',
                    groupBy:
                      "'fingerprint' | 'message' | 'source' (default 'fingerprint') — grouping strategy",
                  },
                },
                {
                  method: 'POST',
                  path: '/control/console-errors/clear',
                  description: 'Clear captured console errors',
                },
                {
                  method: 'GET',
                  path: '/control/performance-entries',
                  description: 'Get performance entries',
                },
                {
                  method: 'POST',
                  path: '/control/performance-entries/clear',
                  description: 'Clear performance entries',
                },
                {
                  method: 'GET',
                  path: '/control/browser-events',
                  description: 'Get captured browser events',
                },
                { method: 'GET', path: '/control/timeline', description: 'Get error timeline' },
                { method: 'GET', path: '/control/health', description: 'Get health score report' },
                {
                  method: 'POST',
                  path: '/control/error-sessions/start',
                  description: 'Start error tracking session',
                },
                {
                  method: 'POST',
                  path: '/control/error-sessions/end',
                  description: 'End error tracking session',
                },
                {
                  method: 'GET',
                  path: '/control/error-sessions',
                  description: 'List error sessions',
                },
                {
                  method: 'POST',
                  path: '/control/error-baselines/capture',
                  description: 'Capture error baseline',
                },
                {
                  method: 'POST',
                  path: '/control/error-baselines/compare',
                  description: 'Compare against error baseline',
                },
                {
                  method: 'GET',
                  path: '/control/error-snapshots',
                  description: 'Get auto-captured error snapshots',
                },
                {
                  method: 'GET',
                  path: '/control/error-report',
                  description: 'Get composite error report',
                },
                { method: 'GET', path: '/render-log', description: 'Get render log entries' },
                {
                  method: 'GET',
                  path: '/control/render-log',
                  description: 'Get render log entries (alias)',
                },
                { method: 'DELETE', path: '/render-log', description: 'Clear render log' },
                {
                  method: 'POST',
                  path: '/render-log/snapshot',
                  description: 'Capture render snapshot',
                },
                {
                  method: 'GET',
                  path: '/render-log/path',
                  description: 'Get render log file path',
                },
              ],
            },
            events: {
              description: 'Real-time event streaming via SSE and browser event capture',
              endpoints: [
                {
                  method: 'GET',
                  path: '/control/events/stream',
                  description: 'SSE stream of bridge events',
                },
                {
                  method: 'GET',
                  path: '/control/changes/stream',
                  description: 'SSE stream of UI changes',
                },
                {
                  method: 'GET',
                  path: '/control/changes/since',
                  description: 'Get changes since timestamp',
                },
                {
                  method: 'GET',
                  path: '/control/browser-events',
                  description: 'Get captured browser events',
                },
              ],
            },
            annotations: {
              description: 'Element annotation CRUD, import/export, and coverage',
              endpoints: [
                { method: 'GET', path: '/annotations', description: 'Get all annotations' },
                {
                  method: 'GET',
                  path: '/annotations/:id',
                  description: 'Get annotation by element ID',
                },
                {
                  method: 'PUT',
                  path: '/annotations/:id',
                  description: 'Set annotation for element',
                },
                { method: 'DELETE', path: '/annotations/:id', description: 'Delete annotation' },
                {
                  method: 'POST',
                  path: '/annotations/import',
                  description: 'Import annotations from config',
                },
                {
                  method: 'GET',
                  path: '/annotations/export',
                  description: 'Export all annotations',
                },
                {
                  method: 'GET',
                  path: '/annotations/coverage',
                  description: 'Get annotation coverage report',
                },
              ],
            },
            state_management: {
              description: 'UI state machines, transitions, and navigation',
              endpoints: [
                { method: 'GET', path: '/control/states', description: 'List all states' },
                { method: 'GET', path: '/control/states/active', description: 'Get active states' },
                {
                  method: 'GET',
                  path: '/control/states/snapshot',
                  description: 'Get state snapshot',
                },
                {
                  method: 'POST',
                  path: '/control/states/find-path',
                  description: 'Find path to target states',
                },
                {
                  method: 'POST',
                  path: '/control/states/navigate',
                  description: 'Navigate to target states',
                },
                { method: 'GET', path: '/control/state/:id', description: 'Get state by ID' },
                {
                  method: 'POST',
                  path: '/control/state/:id/activate',
                  description: 'Activate state',
                },
                {
                  method: 'POST',
                  path: '/control/state/:id/deactivate',
                  description: 'Deactivate state',
                },
                { method: 'GET', path: '/control/state-groups', description: 'List state groups' },
                {
                  method: 'POST',
                  path: '/control/state-group/:id/activate',
                  description: 'Activate state group',
                },
                {
                  method: 'POST',
                  path: '/control/state-group/:id/deactivate',
                  description: 'Deactivate state group',
                },
                {
                  method: 'GET',
                  path: '/control/transitions',
                  description: 'List all transitions',
                },
                {
                  method: 'GET',
                  path: '/control/transition/:id/can-execute',
                  description: 'Check if transition can execute',
                },
                {
                  method: 'POST',
                  path: '/control/transition/:id/execute',
                  description: 'Execute transition',
                },
              ],
            },
            clipboard: {
              description: 'Read and write clipboard contents',
              endpoints: [
                {
                  method: 'GET',
                  path: '/control/clipboard',
                  description: 'Read clipboard contents',
                },
                { method: 'POST', path: '/control/clipboard', description: 'Write to clipboard' },
              ],
            },
            undo_redo: {
              description: 'Undo/redo state inspection and execution',
              endpoints: [
                { method: 'GET', path: '/control/undo-state', description: 'Get undo/redo state' },
                { method: 'POST', path: '/control/undo', description: 'Execute undo' },
                { method: 'POST', path: '/control/redo', description: 'Execute redo' },
              ],
            },
            recovery: {
              description: 'Error recovery attempts',
              endpoints: [
                {
                  method: 'POST',
                  path: '/ai/recovery/attempt',
                  description: 'Attempt error recovery',
                },
              ],
            },
            intents: {
              description: 'Intent-based action discovery and execution',
              endpoints: [
                { method: 'GET', path: '/ai/intents', description: 'List available intents' },
                {
                  method: 'POST',
                  path: '/ai/intents/execute',
                  description: 'Execute intent by ID',
                },
                {
                  method: 'POST',
                  path: '/ai/intents/find',
                  description: 'Find intent matching query',
                },
                {
                  method: 'POST',
                  path: '/ai/intents/register',
                  description: 'Register new intent',
                },
                {
                  method: 'POST',
                  path: '/ai/intents/execute-from-query',
                  description: 'Find and execute intent from query',
                },
              ],
            },
            specs: {
              description: 'Loaded spec configurations for runner discovery',
              endpoints: [
                { method: 'GET', path: '/control/specs', description: 'List all loaded specs' },
              ],
            },
            analysis: {
              description: 'Cross-app page analysis and structured data extraction',
              endpoints: [
                {
                  method: 'GET',
                  path: '/ai/analyze/data',
                  description: 'Analyze page data',
                },
                {
                  method: 'GET',
                  path: '/ai/analyze/regions',
                  description: 'Analyze page regions',
                },
                {
                  method: 'GET',
                  path: '/ai/analyze/structured-data',
                  description: 'Analyze structured data on page',
                },
                {
                  method: 'POST',
                  path: '/ai/analyze/cross-app-compare',
                  description: 'Compare data across apps',
                },
              ],
            },
            diagnostics: {
              description: 'Page-level health and occlusion diagnostics',
              endpoints: [
                {
                  method: 'POST',
                  path: '/control/page-health',
                  description:
                    'Diagnose empty content areas, broken layout, and stuck loading states',
                },
                {
                  method: 'POST',
                  path: '/control/visibility',
                  description: 'Occlusion sweep — which elements are covering which',
                },
              ],
            },
            system: {
              description: 'System and lifecycle endpoints',
              endpoints: [
                {
                  method: 'POST',
                  path: '/heartbeat',
                  description: 'Send heartbeat to keep connection alive',
                },
                {
                  method: 'GET',
                  path: '/capabilities',
                  description: 'Get API capabilities and endpoint listing',
                },
              ],
            },
          },
        },
        timestamp: Date.now(),
      };
    },

    // =========================================================================
    // Specs
    // =========================================================================

    getSpecs: async (): Promise<APIResponse<Record<string, unknown>>> => {
      const allSpecs = specStore.getAll();
      const result: Record<string, unknown> = {};
      for (const [specId, config] of allSpecs) {
        result[specId] = config;
      }
      return {
        success: true,
        data: result,
        timestamp: Date.now(),
      };
    },

    receiveHeartbeat: async (): Promise<APIResponse<{ received: boolean }>> => {
      // Track heartbeat timestamp for health detection
      lastHeartbeatTimestamp = Date.now();
      return {
        success: true,
        data: { received: true },
        timestamp: Date.now(),
      };
    },

    getElementHistory: async (
      elementId: string,
      options?: ElementHistoryOptions
    ): Promise<APIResponse<ElementLogEntry[]>> => {
      try {
        // The page's command (`../react/history-commands.ts`): a registry that
        // keeps no history answers `UB-CAPABILITY-UNAVAILABLE`, never `[]`.
        const answer = elementHistoryCommand({ elementId, options }, registry);
        if (isHistoryCommandFailure(answer)) return historyFailureResponse(answer);
        return success(answer);
      } catch (err) {
        return error((err as Error).message, 'ELEMENT_HISTORY_ERROR');
      }
    },

    // =========================================================================
    // Media Discovery & Analysis — removed in Phase 2 of the UI Bridge Vision
    // Pipeline (2026-05-13). See `visionCapture`/`visionAnnotate`/`visionDiff`/
    // `visionRaw`/`visionCacheStream`/`visionHealth` above. Those routes are
    // runner-direct; this file only carries SDK stubs.
    // =========================================================================

    getChangesSince: async (_params) => {
      // Direct handlers don't maintain a change event buffer — use relay-handlers
      return success({ events: [], count: 0 });
    },

    pageEvaluate: async (_request) => {
      return error('pageEvaluate requires browser context — use relay-handlers', 'NOT_IMPLEMENTED');
    },

    pageScroll: async (_request) => {
      return error('pageScroll requires browser context — use relay-handlers', 'NOT_IMPLEMENTED');
    },

    // The asset override rewrites the live DOM, which this Node-side handler
    // set has no handle on. A typed capability statement, never a silent
    // success: the relay handlers and the injected runtime serve it.
    mediaOverride: async (_request) => devControlUnavailable('mediaOverride'),
    mediaOverrideRestore: async (_request) => devControlUnavailable('mediaOverrideRestore'),
    mediaOverrideList: async () => devControlUnavailable('mediaOverrideList'),
    textVisibility: async (_request) => devControlUnavailable('textVisibility'),

    clipboardWrite: async (_request) => {
      return error(
        'clipboardWrite requires browser context — use relay-handlers',
        'NOT_IMPLEMENTED'
      );
    },

    clipboardRead: async () => {
      return error(
        'clipboardRead requires browser context — use relay-handlers',
        'NOT_IMPLEMENTED'
      );
    },

    // =========================================================================
    // Tier 3.1 — Registry-based wait-for-element with structured conditions
    // =========================================================================

    waitForElementByCondition: async (
      request: WaitForElementByConditionRequest
    ): Promise<APIResponse<WaitForElementByConditionResponse>> => {
      const { selector = {}, condition = 'present', text_match } = request;

      // Cap timeout between 100 ms and 60 s; default 5 s.
      const timeoutMs = Math.min(
        Math.max(typeof request.timeout_ms === 'number' ? request.timeout_ms : 5000, 100),
        60_000
      );

      const start = Date.now();
      const POLL_MS = 100;

      /**
       * Filter elements from the registry by the selector criteria.
       * All provided selector fields must match (case-insensitive substring).
       *
       * Field fallback logic mirrors the relay-handlers getElements filter so that
       * the same element found by GET /control/elements?title=X is also matched here:
       *   - selector.id        → exact match on el.id
       *   - selector.title     → el.title OR el.ariaLabel OR el.label (accessible name chain)
       *   - selector.aria_label → el.ariaLabel OR el.label
       *   - selector.text      → el.label OR el.id (same as relay)
       */
      function matchesSelector(el: Record<string, unknown>): boolean {
        // Type selector falls back to tagName here (live DOM) since elements
        // may have either field; the shared helper only checks `type`.
        if (selector.type) {
          const elType = (typeof el.type === 'string' ? el.type : '').toLowerCase();
          const elTag = (typeof el.tagName === 'string' ? el.tagName : '').toLowerCase();
          if (!selectorTypeMatches(selector.type, elType, elTag)) return false;
        }
        // Delegate id/title/aria_label/text to the shared matcher so this stays
        // in lockstep with getElements / relay-handlers.
        return matchesElementSelector(el as unknown as MatchableElement, {
          id: selector.id,
          title: selector.title,
          aria_label: selector.aria_label,
          text: selector.text,
        });
      }

      // Whether any row the current poll judged for `visible` reads
      // unmeasured: a timeout then answers UNKNOWN, not "never visible".
      let visibleReadUnmeasured = false;

      /**
       * Evaluate the condition against a matched element.
       * Returns true when the condition is satisfied.
       */
      function checkCondition(
        el: Record<string, unknown>,
        domEl: HTMLElement | null,
        geometry?: GeometryRegisteredElement
      ): boolean {
        switch (condition) {
          case 'present':
            return true;

          case 'visible': {
            // The canonical verdict (`core/element-state`) read LIVE whenever
            // there is a node: the materialized row's `state` comes from
            // `getState()`, which carries the registry's post-action overlay
            // (a frozen `visible` after `type`), and a wait must observe the
            // field change (`control/action-executor.ts`'s note on
            // `getElementState`). The row's own `state.visible` only when
            // there is no live node.
            const read = domEl
              ? readElementVisibility(domEl)
              : (el.state as { visible?: unknown; visibilityReason?: string } | undefined);
            visibleReadUnmeasured ||= isVisibilityUnmeasured(read);
            return read?.visible === true;
          }

          case 'clickable': {
            // "The next click would not be refused" by THIS arm's click path,
            // the HTTP executor: its visibility pre-check
            // (`getClickVisibilityReason`), NOT the visibility verdict (a
            // below-the-fold or opacity:0 control is clicked), plus the
            // interaction blockers.
            // The node the executor's click would act on: its own resolution
            // chain (a connected registry node, else by identifier, CTR or its
            // discovery cache) run as a read-only PROBE, since this wait polls
            // and must not self-heal the CTR as an acting resolution does
            // (neither one prunes the discovery cache). A detached registry
            // node whose id now resolves to a replacement is judged on the
            // replacement. A host executor
            // without `probeActionTarget` falls back to the registry node
            // while it is connected. Not clickable only when the probe finds
            // nothing (beside a pre-0.25.0 target registry it finds nothing there).
            // A geometry element is clicked through its own `click` custom
            // action or its pointer reader (`geometryElementArm`, the dispatch
            // the executor runs): clickable exactly when that arm would
            // dispatch. The arm's `beforeDispatch` is not called, so a poll
            // marks nothing (a scene stays idle).
            if (geometry) return geometryElementArm(geometry, 'click').ok;
            const id = typeof el.id === 'string' ? el.id : undefined;
            const target = actionExecutor.probeActionTarget
              ? id !== undefined
                ? actionExecutor.probeActionTarget(id)
                : null
              : domEl?.isConnected
                ? domEl
                : null;
            if (!target) return false;
            if (getClickVisibilityReason(target) !== null) return false;
            // Same predicate as `ElementState.enabled` and the click-path
            // pre-check, so "clickable" means the next click is not refused.
            return !isInteractionBlocked(readInteractionBlockers(target));
          }

          case 'text-matches': {
            if (!text_match) return true; // degenerate — no needle means always match
            const needle = text_match.toLowerCase();
            const label = (typeof el.label === 'string' ? el.label : '').toLowerCase();
            const ariaLabel = (typeof el.ariaLabel === 'string' ? el.ariaLabel : '').toLowerCase();
            const title = (typeof el.title === 'string' ? el.title : '').toLowerCase();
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
      }

      return new Promise<APIResponse<WaitForElementByConditionResponse>>((resolve) => {
        let done = false;

        const poll = () => {
          if (done) return;
          const waited_ms = Date.now() - start;
          visibleReadUnmeasured = false;

          try {
            const raw = registry.getAllElements() as Record<string, unknown>[];
            const materialized = materializeElements(raw) as unknown as Array<
              Record<string, unknown>
            >;

            for (const el of materialized) {
              if (!matchesSelector(el)) continue;

              // Try to obtain the live DOM element for visibility/clickable checks.
              // A geometry row has no node of its own: its host canvas is
              // never read, so `visible` and `text-matches` decide from the
              // row (its reading-backed `state`, its registered label).
              const rawEl = raw.find((r) => r.id === el.id) as
                { element?: HTMLElement } | undefined;
              const geometry = isGeometryElement(rawEl as RegisteredElement | undefined)
                ? (rawEl as GeometryRegisteredElement)
                : undefined;
              const domEl: HTMLElement | null = geometry ? null : (rawEl?.element ?? null);

              if (checkCondition(el, domEl, geometry)) {
                done = true;
                resolve(
                  success<WaitForElementByConditionResponse>({
                    matched: true,
                    element: el,
                    waited_ms,
                  })
                );
                return;
              }
            }
          } catch {
            // Registry read errors are non-fatal; keep polling.
          }

          if (waited_ms >= timeoutMs) {
            done = true;
            resolve(
              // 408-style: matched=false, no element, waited_ms reflects the timeout
              success<WaitForElementByConditionResponse>({
                matched: false,
                waited_ms,
                ...(visibleReadUnmeasured ? VISIBILITY_UNMEASURED_TIMEOUT : {}),
              })
            );
            return;
          }

          setTimeout(poll, POLL_MS);
        };

        poll();
      });
    },

    // =========================================================================
    // Testing-friendliness — wait-for-route-change + wait-for-element
    // =========================================================================

    waitForRouteChange: async (
      request?: WaitForRouteChangeRequest
    ): Promise<
      APIResponse<
        | WaitForRouteChangeResponse
        | { reason: 'timeout'; lastKnownRoute?: string; elapsedMs: number }
      >
    > => {
      const req = request ?? {};
      const matchMode = req.matchMode ?? 'exact';

      // Validate + build the `toRoute` matcher once up front. Invalid regex
      // surfaces as a 400-equivalent API error — callers shouldn't block on
      // requests the server can't satisfy.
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
            return error(`Invalid regex toRoute: ${(err as Error).message}`, 'VALIDATION_ERROR');
          }
          toMatcher = (c) => re.test(c);
        }
      }

      const fromMatcher =
        typeof req.fromRoute === 'string' && req.fromRoute.length > 0
          ? (candidate: string) => candidate === req.fromRoute
          : null;

      // Clamp timeout to [100, 60000]; default 5000.
      const timeoutMs = Math.min(
        Math.max(typeof req.timeoutMs === 'number' ? req.timeoutMs : 5000, 100),
        60_000
      );

      const started = Date.now();

      const matchEntry = (entry: { from: string; to: string }): boolean => {
        if (fromMatcher && !fromMatcher(entry.from)) return false;
        if (toMatcher && !toMatcher(entry.to)) return false;
        return true;
      };

      // Race mitigation: scan the always-on ring buffer for an entry that
      // landed within the configured lookback window (= timeoutMs). If we
      // find one, resolve immediately with `elapsedMs: 0` so callers that
      // ran an action *before* calling this endpoint don't hang.
      const lookbackFrom = started - timeoutMs;
      const recent = changeTracker.getRecentRouteChanges(lookbackFrom);
      for (const entry of recent) {
        if (matchEntry(entry)) {
          return success<WaitForRouteChangeResponse>({
            from: entry.from,
            to: entry.to,
            elapsedMs: 0,
          });
        }
      }

      return new Promise<
        APIResponse<
          | WaitForRouteChangeResponse
          | { reason: 'timeout'; lastKnownRoute?: string; elapsedMs: number }
        >
      >((resolve) => {
        let settled = false;
        let unsubscribe: (() => void) | null = null;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const done = (
          value: APIResponse<
            | WaitForRouteChangeResponse
            | { reason: 'timeout'; lastKnownRoute?: string; elapsedMs: number }
          >
        ) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          unsubscribe?.();
          resolve(value);
        };

        unsubscribe = changeTracker.subscribeRouteChange((evt) => {
          if (!matchEntry(evt)) return;
          done(
            success<WaitForRouteChangeResponse>({
              from: evt.from,
              to: evt.to,
              elapsedMs: Date.now() - started,
            })
          );
        });

        timer = setTimeout(() => {
          const history = changeTracker.getRecentRouteChanges();
          const lastKnownRoute = history.length > 0 ? history[history.length - 1].to : undefined;
          done(
            success<{ reason: 'timeout'; lastKnownRoute?: string; elapsedMs: number }>({
              reason: 'timeout',
              lastKnownRoute,
              elapsedMs: Date.now() - started,
            })
          );
        }, timeoutMs);
      });
    },

    waitForElementRegistered: async (
      request: WaitForElementRequest
    ): Promise<APIResponse<WaitForElementSuccessResponse | WaitForElementTimeoutResponse>> => {
      const predicate = request?.predicate ?? {};
      if (!predicateNamesAField(predicate)) {
        // An EMPTY predicate constrains nothing, so every registered element
        // would match and the wait would return the FIRST one immediately —
        // the same false success a selector-only predicate produced before
        // its arm existed. Refuse it rather than answer with an arbitrary
        // element.
        return error(EMPTY_WAIT_PREDICATE_MESSAGE, 'INVALID_REQUEST');
      }
      const requirement = request?.requirement ?? 'registered';
      const pollMs = Math.min(
        Math.max(typeof request?.pollMs === 'number' ? request.pollMs : 100, 50),
        1000
      );
      const timeoutMs = Math.min(
        Math.max(typeof request?.timeoutMs === 'number' ? request.timeoutMs : 5000, 100),
        60_000
      );

      const labelNeedle =
        typeof predicate.label === 'string' && predicate.label.length > 0
          ? predicate.label.toLowerCase()
          : null;

      function predicateMatches(el: Record<string, unknown>, domEl: HTMLElement | null): boolean {
        if (typeof predicate.id === 'string' && predicate.id.length > 0) {
          if (el.id !== predicate.id) return false;
        }
        if (labelNeedle) {
          const label = typeof el.label === 'string' ? el.label.toLowerCase() : '';
          const ariaLabel = typeof el.ariaLabel === 'string' ? el.ariaLabel.toLowerCase() : '';
          const accessible =
            typeof (el.state as { accessibleName?: string } | undefined)?.accessibleName ===
            'string'
              ? (el.state as { accessibleName: string }).accessibleName.toLowerCase()
              : '';
          if (
            !label.includes(labelNeedle) &&
            !ariaLabel.includes(labelNeedle) &&
            !accessible.includes(labelNeedle)
          ) {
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
      }

      function requirementMet(el: Record<string, unknown>, domEl: HTMLElement | null): boolean {
        if (requirement === 'registered') return true;

        const state = el.state as
          | {
              visible?: boolean;
              rect?: { width?: number; height?: number };
            }
          | undefined;

        if (requirement === 'visible') {
          // LIVE whenever there is a node: a materialized row's `state` comes
          // from `getState()`, which carries the registry's post-action
          // overlay, and a wait must observe the field change. The row's own
          // `state.visible` only when there is no live node.
          if (domEl) return readElementVisibility(domEl).visible;
          return state?.visible === true;
        }

        if (requirement === 'has-layout') {
          const w = state?.rect?.width ?? 0;
          const h = state?.rect?.height ?? 0;
          if (w > 0 && h > 0) return true;
          if (domEl) {
            const rect = domEl.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          }
          return false;
        }

        return true;
      }

      const started = Date.now();

      /**
       * One poll pass. Returns the matched element/dom-el pair (if any) or
       * null. Scans the in-memory registry first, then falls back to
       * `document.querySelector` when `predicate.selector` is present and
       * the registry didn't produce a match.
       */
      function attempt(): {
        element: Record<string, unknown>;
        domEl: HTMLElement | null;
      } | null {
        try {
          const raw = registry.getAllElements() as Record<string, unknown>[];
          const materialized = materializeElements(raw) as unknown as Array<
            Record<string, unknown>
          >;

          for (const el of materialized) {
            const rawEl = raw.find((r) => r.id === el.id) as { element?: HTMLElement } | undefined;
            // A geometry row has no node of its own (its `element` is the host
            // canvas its scene shares): its testId and selector match nothing,
            // and `visible` / `has-layout` decide from its reading-backed state.
            const domEl: HTMLElement | null = isGeometryRow(rawEl)
              ? null
              : (rawEl?.element ?? null);
            if (!predicateMatches(el, domEl)) continue;
            if (!requirementMet(el, domEl)) continue;
            return { element: el, domEl };
          }
        } catch {
          // Registry errors are non-fatal; keep polling.
        }

        // DOM-selector fallback — only kicks in when the caller provided
        // one and the registry couldn't satisfy the predicate. Lets tests
        // wait on elements that aren't registered with the SDK
        // (third-party widgets, unmounted portals, etc.).
        if (
          typeof predicate.selector === 'string' &&
          predicate.selector.length > 0 &&
          typeof document !== 'undefined'
        ) {
          try {
            const domEl = document.querySelector(predicate.selector) as HTMLElement | null;
            if (domEl) {
              // The requirement first, against the live node alone (no row
              // `state`, so visibility and layout read the DOM) — as the relay
              // path does — so a node that does not yet meet it costs no row
              // build on every poll.
              if (!requirementMet({}, domEl)) return null;
              // The row this wait REPORTS: built by the canonical materializer,
              // so it carries `role` and the §4.6 scrub like every other row.
              return { element: materializeSelectorMatch(domEl, predicate.selector), domEl };
            }
          } catch {
            // Invalid selector — treat as no match.
          }
        }

        return null;
      }

      // Fast path — check before scheduling any timers.
      const first = attempt();
      if (first) {
        return success<WaitForElementSuccessResponse>({
          element: first.element as WaitForElementSuccessResponse['element'],
          elapsedMs: Date.now() - started,
        });
      }

      return new Promise<
        APIResponse<WaitForElementSuccessResponse | WaitForElementTimeoutResponse>
      >((resolve) => {
        let done = false;
        let lastPartial: Record<string, unknown> | undefined;

        const poll = () => {
          if (done) return;
          const elapsed = Date.now() - started;

          const match = attempt();
          if (match) {
            done = true;
            resolve(
              success<WaitForElementSuccessResponse>({
                element: match.element as WaitForElementSuccessResponse['element'],
                elapsedMs: Date.now() - started,
              })
            );
            return;
          }

          // Track a "closest match" — an element that matched the predicate
          // but failed the requirement (visibility/layout). Helps callers
          // debug why their wait timed out.
          const matches: Record<string, unknown>[] = [];
          if (requirement !== 'registered') {
            try {
              const raw = registry.getAllElements() as Record<string, unknown>[];
              const materialized = materializeElements(raw) as unknown as Array<
                Record<string, unknown>
              >;
              for (const el of materialized) {
                const rawEl = raw.find((r) => r.id === el.id) as
                  { element?: HTMLElement } | undefined;
                const domEl: HTMLElement | null = isGeometryRow(rawEl)
                  ? null
                  : (rawEl?.element ?? null);
                if (predicateMatches(el, domEl)) matches.push(el);
              }
            } catch {
              /* ignore */
            }
          }
          lastPartial = matches[0] ?? lastPartial;

          if (elapsed >= timeoutMs) {
            done = true;
            resolve(
              success<WaitForElementTimeoutResponse>({
                ...visibleWaitTimeoutReason(requirement, matches),
                elapsedMs: elapsed,
                closestMatch: lastPartial,
              })
            );
            return;
          }

          setTimeout(poll, pollMs);
        };

        setTimeout(poll, pollMs);
      });
    },

    // =========================================================================
    // Phase 4.1 (plan 2026-05-03) — POST /control/sdk/spawn-headless.
    //
    // Wraps `@qontinui/ui-bridge-headless`'s in-process `launchHeadlessTab`
    // so callers can spin up a real Chromium tab without a manual browser.
    // Gated behind `enableHeadlessSpawn` (off by default) and dynamic-imports
    // the optional peer so non-headless consumers pay zero cost.
    //
    // HTTP semantics:
    //   - 503 (gate disabled or optional peer absent)
    //   - 400 (validation: missing/non-string url, bad scheme)
    //   - 200 (tab launched; `uiBridgeRegistered` may still be false)
    // =========================================================================

    spawnHeadless: async (
      request: SpawnHeadlessRequest
    ): Promise<APIResponse<SpawnHeadlessResponse>> => {
      // Gate first — gives the caller a clear "not enabled" message instead
      // of a misleading validation failure when the route is disabled.
      if (!headlessSpawnEnabled) {
        return {
          success: false,
          error:
            'Headless spawn is not enabled. ' +
            'Set ENABLE_HEADLESS_SPAWN=1 (or pass enableHeadlessSpawn: true ' +
            'to createHandlers) to enable.',
          code: mapInternalErrorCode('HEADLESS_SPAWN_DISABLED'),
          timestamp: Date.now(),
          httpStatus: 503,
        };
      }

      // Validation. Both checks must come before the dynamic import so
      // bad input doesn't trigger a Chromium download attempt.
      const url = typeof request?.url === 'string' ? request.url.trim() : '';
      if (!url) {
        return {
          success: false,
          error: 'url is required',
          code: mapInternalErrorCode('VALIDATION_ERROR'),
          timestamp: Date.now(),
          httpStatus: 400,
        };
      }
      if (!/^https?:\/\//i.test(url)) {
        return {
          success: false,
          error: 'url must start with http:// or https://',
          code: mapInternalErrorCode('VALIDATION_ERROR'),
          timestamp: Date.now(),
          httpStatus: 400,
        };
      }

      const timeoutMs = Math.min(
        Math.max(typeof request?.timeoutMs === 'number' ? request.timeoutMs : 30_000, 0),
        60_000
      );
      const keepAliveSecs = Math.max(
        typeof request?.keepAliveSecs === 'number' ? request.keepAliveSecs : 300,
        0
      );
      const headless = request?.headless !== false;
      const viewportWidth =
        typeof request?.viewport?.width === 'number' && request.viewport.width > 0
          ? request.viewport.width
          : 1280;
      const viewportHeight =
        typeof request?.viewport?.height === 'number' && request.viewport.height > 0
          ? request.viewport.height
          : 720;

      // Dynamic import keeps the optional peer truly optional. If the
      // package isn't installed (or fails to load — e.g. Playwright's
      // browser binaries weren't fetched), surface 503 with the
      // underlying error so operators know exactly what's missing.
      // The dynamic import's specifier resolves to the real peer when it's
      // built, and to the ambient fallback in `headless-peer-ambient.d.ts`
      // when it isn't (keeping the .d.ts rollup self-contained). The result
      // is cast to the local structural `HeadlessLauncherModule` either way,
      // so the engine never depends on the peer's real exported types.
      let launcher: HeadlessLauncherModule;
      try {
        launcher =
          (await import('@qontinui/ui-bridge-headless')) as unknown as HeadlessLauncherModule;
      } catch (importErr) {
        return {
          success: false,
          error:
            `@qontinui/ui-bridge-headless is not installed. ` +
            `Install it as a peer dependency to enable headless spawn. ` +
            `(import error: ${(importErr as Error).message})`,
          code: mapInternalErrorCode('HEADLESS_PEER_MISSING'),
          timestamp: Date.now(),
          httpStatus: 503,
        };
      }

      try {
        const tab = await launcher.launchHeadlessTab({
          url,
          headless,
          waitForUiBridgeMs: timeoutMs,
          viewportWidth,
          viewportHeight,
        });

        // Track the tab for shutdown cleanup, and arm the keep-alive timer.
        const entry = { close: tab.close };
        spawnedHeadlessTabs.add(entry);
        if (keepAliveSecs > 0) {
          const timer = setTimeout(() => {
            void tab.close().catch(() => {
              /* best-effort */
            });
            spawnedHeadlessTabs.delete(entry);
          }, keepAliveSecs * 1000);
          // Don't keep the host process alive purely on this timer.
          if (typeof timer.unref === 'function') timer.unref();
        }

        return success<SpawnHeadlessResponse>({
          spawned: true,
          tabId: tab.tabId,
          uiBridgeRegistered: tab.uiBridgeRegistered,
          finalUrl: tab.finalUrl,
        });
      } catch (launchErr) {
        return {
          success: false,
          error: (launchErr as Error).message ?? 'Headless launch failed',
          code: mapInternalErrorCode('HEADLESS_LAUNCH_FAILED'),
          timestamp: Date.now(),
          httpStatus: 500,
        };
      }
    },

    // =========================================================================
    // Tier 3.2 — Mixed action/componentAction/wait/snapshot batch execution
    // =========================================================================

    controlBatch: async (
      request: ControlBatchRequest
    ): Promise<APIResponse<ControlBatchResponse>> => {
      // The one batch contract (`../control/control-batch.ts`), run over this
      // transport's own `executeElementAction` handler (settle, rediscovery,
      // undo recording and failure enrichment included), its
      // `executeComponentAction` handler (the action executor whole: effect
      // class, dev-controls refusal and effect verification) and the
      // registry's snapshot. A failed or skipped step makes
      // the BATCH a failure, with the full batch answer kept under `data`; it
      // used to be returned as `success({ results, completed, total })`
      // whatever its steps did.
      //
      // A component action goes through the whole-request handler, not
      // `invokeComponentAction`: the step's body was already read by that
      // route's own reader (`componentActionInvocation`), and a second read of
      // the request it made would merge its `action` key into `params`.
      //
      // A step's answer is the action's own response: the envelope's `data`
      // (the enriched failure carries `failureDetails` there), or the envelope
      // itself when it carries none — and the envelope itself whenever it
      // FAILED but its `data` does not say so (a catch-arm `error(…)` with
      // partial data), so the step's verdict is never read off a `data` that
      // cannot carry one.
      const stepAnswer = (answer: APIResponse<unknown>): unknown => {
        const { data } = answer;
        const dataSaysFailed =
          data !== null &&
          typeof data === 'object' &&
          (data as { success?: unknown }).success === false;
        if (answer.success === false && !dataSaysFailed) return answer;
        return data !== undefined ? data : answer;
      };
      // Every step's wait shares the batch's one deadline: its arrival plus the
      // bound this door already applies to the batch's planned waits
      // (`MAX_BATCH_TOTAL_WAIT_MS`), never a fresh one per step. It reaches the
      // step's handler through a context object only this batch holds.
      const stepContext: HandlerContext = {};
      batchStepDeadlines.set(stepContext, performance.now() + MAX_BATCH_TOTAL_WAIT_MS);
      const batch = await runControlBatch(readControlBatchRequest(request), {
        runAction: async ({ id, request: actionRequest }) =>
          stepAnswer(
            await handlers.executeElementAction(
              id,
              actionRequest as ControlActionRequest,
              stepContext
            )
          ),
        runComponentAction: async ({ componentId, request: componentRequest }) =>
          stepAnswer(
            await handlers.executeComponentAction(componentId, componentRequest, stepContext)
          ),
        snapshot: () => registry.createSnapshot(),
        now: () => performance.now(),
      });
      if (batch.success) return success(batch);
      return {
        success: false,
        error: batch.error,
        code: batch.code as UiBridgeErrorCode,
        data: batch,
        timestamp: Date.now(),
      } as APIResponse<ControlBatchResponse>;
    },
  };

  if (!pageRuntime) {
    // These read or drive the live page itself (history, viewport, layout,
    // computed styles, the router's links) and have nothing to fall back on
    // without one. Refuse them typed — nothing was attempted — instead of a
    // `ReferenceError` surfacing as UB-UNKNOWN-ERROR.
    for (const name of PAGE_ONLY_HANDLERS) {
      (handlers as unknown as Record<string, unknown>)[name] = async () => noPageRuntime(name);
    }
  }
  takeCaptureFeed?.();
  return handlers;
}

/**
 * Create partial handlers for AI-specific functionality only
 *
 * Use this when you want to add AI endpoints to an existing handler setup.
 */
export function createAIHandlers(
  registry: RegistryLike,
  rawActionExecutor: ActionExecutorLike
): Pick<
  UIBridgeServerHandlers,
  | 'aiSearch'
  | 'aiFind'
  | 'aiExecute'
  | 'aiAssert'
  | 'aiAssertBatch'
  | 'getSemanticSnapshot'
  | 'getSemanticDiff'
  | 'getPageSummary'
  | 'getScreenAnalysis'
> {
  // As `createHandlers`: one recording executor (`../core/element-action-events.ts`).
  const actionExecutor = recordingActionExecutor(rawActionExecutor, registry);
  const searchEngine = new SearchEngine();
  const nlExecutor = new NLActionExecutor();
  const assertionExecutor = new AssertionExecutor();
  // As `createHandlers`: the `/ai/diff` door (`../ai/semantic-diff-door.ts`).
  const diffDoor = createSemanticDiffDoor({
    takeControlSnapshot: () => registry.createSnapshot(),
    ...contributionsOf(registry),
  });

  // B0 — Match the registry-then-DOM-fallback composition the snapshot
  // endpoint uses, so the SearchEngine and friends never see a strictly
  // smaller element set than `/control/snapshot`. See the longer comment on
  // the primary `refreshElements` definition above.
  function refreshElements(): void {
    let elements: unknown[] = registry.getAllElements();
    if (elements.length === 0) {
      const domElements = scanDOMForInteractiveElements();
      if (domElements.length > 0) {
        elements = domElements;
      }
    }
    searchEngine.updateElements(elements as Array<DiscoveredElement | RegisteredElement>);
    nlExecutor.updateElements(elements as Array<DiscoveredElement | RegisteredElement>);
    nlExecutor.setActionExecutor(actionExecutor as unknown as ActionExecutor);
    assertionExecutor.updateElements(elements as Array<DiscoveredElement | AIDiscoveredElement>);
  }

  return {
    aiSearch: async (criteria: SearchCriteria): Promise<APIResponse<SearchResponse>> => {
      try {
        refreshElements();
        // Support callers that pass { query: "..." } instead of structured SearchCriteria.
        const resolved: SearchCriteria = { ...criteria };
        if (!resolved.text && (criteria as { query?: string }).query) {
          resolved.text = (criteria as { query?: string }).query;
          if (resolved.fuzzy === undefined) {
            resolved.fuzzy = true;
          }
        }
        const response = searchEngine.search(resolved);
        return { success: true, data: response, timestamp: Date.now() };
      } catch (err) {
        return {
          success: false,
          error: (err as Error).message,
          code: mapInternalErrorCode('AI_SEARCH_ERROR', (err as Error).message),
          timestamp: Date.now(),
        };
      }
    },

    aiFind: async (request: {
      query: string;
      context?: FindContext;
      confidenceThreshold?: number;
      debug?: boolean;
      /** B2 — strict literal-match mode (see find() / SearchCriteria.strict). */
      strict?: boolean;
    }): Promise<APIResponse<FindResult>> => {
      try {
        refreshElements();
        const result = find(request.query, searchEngine, {
          context: request.context,
          confidenceThreshold: request.confidenceThreshold,
          pickFirst: true,
          debug: request.debug === true,
          strict: request.strict === true,
        });
        return { success: true, data: result, timestamp: Date.now() };
      } catch (err) {
        return {
          success: false,
          error: (err as Error).message,
          code: mapInternalErrorCode('AI_FIND_ERROR', (err as Error).message),
          timestamp: Date.now(),
        };
      }
    },

    aiExecute: async (request: NLActionRequest): Promise<APIResponse<NLActionResponse>> => {
      try {
        refreshElements();
        const response = await nlExecutor.execute(request);
        return { success: true, data: response, timestamp: Date.now() };
      } catch (err) {
        return {
          success: false,
          error: (err as Error).message,
          code: mapInternalErrorCode('AI_EXECUTE_ERROR', (err as Error).message),
          timestamp: Date.now(),
        };
      }
    },

    aiAssert: async (
      request: AssertionRequest & { assertion?: string }
    ): Promise<APIResponse<AssertionResult>> => {
      try {
        const normalized = normalizeAssertion(request);
        refreshElements();
        const result = await assertionExecutor.assert(normalized);
        return { success: true, data: result, timestamp: Date.now() };
      } catch (err) {
        return {
          success: false,
          error: (err as Error).message,
          code: mapInternalErrorCode(
            isAssertionRequestError(err) ? err.code : 'AI_ASSERT_ERROR',
            (err as Error).message
          ),
          timestamp: Date.now(),
        };
      }
    },

    aiAssertBatch: async (
      request: BatchAssertionRequest & { assertions?: (AssertionRequest | string)[] }
    ): Promise<APIResponse<BatchAssertionResult>> => {
      try {
        const normalized = normalizeAssertionBatch(request);
        refreshElements();
        const result = await assertionExecutor.assertBatch(normalized);
        return { success: true, data: result, timestamp: Date.now() };
      } catch (err) {
        return {
          success: false,
          error: (err as Error).message,
          code: mapInternalErrorCode(
            isAssertionRequestError(err) ? err.code : 'AI_ASSERT_BATCH_ERROR',
            (err as Error).message
          ),
          timestamp: Date.now(),
        };
      }
    },

    getSemanticSnapshot: async (options?: {
      includeForms?: string | boolean;
    }): Promise<APIResponse<SemanticSnapshot>> => {
      try {
        const controlSnapshot = registry.createSnapshot();
        const wantForms = options?.includeForms === true || options?.includeForms === 'true';
        const formsResponse = wantForms
          ? discoverForms(registry.getAllElements() as FormDiscoveryElement[])
          : undefined;
        // Recorded once into the `/ai/diff` door, answered as a capped copy
        // under the record's id and timestamp.
        const snapshot = diffDoor.snapshotForAnswer(controlSnapshot, { formsResponse });
        return { success: true, data: snapshot, timestamp: Date.now() };
      } catch (err) {
        return {
          success: false,
          error: (err as Error).message,
          code: mapInternalErrorCode('SEMANTIC_SNAPSHOT_ERROR', (err as Error).message),
          timestamp: Date.now(),
        };
      }
    },

    getSemanticDiff: async (query?: {
      since?: string | number;
    }): Promise<APIResponse<SemanticDiff | null>> => {
      try {
        return { success: true, data: diffDoor.diff(query?.since), timestamp: Date.now() };
      } catch (err) {
        const refusal = semanticDiffRefusal(err);
        return error(refusal.error, refusal.code, refusal.data);
      }
    },

    getPageSummary: async (): Promise<APIResponse<string>> => {
      try {
        const snapshot = registry.createSnapshot();
        // Convert snapshot elements to AI elements format for summary
        const elements = snapshot.elements.map((el) => ({
          ...el,
          description: el.label || el.id,
          aliases: [],
          suggestedActions: [],
          tagName: el.type,
          accessibleName: el.label,
          registered: true,
        })) as unknown as AIDiscoveredElement[];
        const summary = generatePageSummary(elements);
        return { success: true, data: summary, timestamp: Date.now() };
      } catch (err) {
        return {
          success: false,
          error: (err as Error).message,
          code: mapInternalErrorCode('PAGE_SUMMARY_ERROR', (err as Error).message),
          timestamp: Date.now(),
        };
      }
    },

    getScreenAnalysis: async (): Promise<APIResponse<ScreenAnalysis>> => {
      try {
        return success(buildScreenAnalysis(registry.createSnapshot()));
      } catch (err) {
        return error((err as Error).message, 'SCREEN_ANALYSIS_ERROR');
      }
    },
  };
}
