/**
 * UI Bridge Server Types
 *
 * Shared types for server adapters.
 */

import type { WaitForElementTimeoutResponse } from '../core/visible-wait-timeout';
import type { UIBridgeConfig, ElementHistoryOptions } from '../core';
import type { DiagnosticCatalogEntry, UiBridgeErrorCode } from '../diagnostics';
import type {
  ControlActionRequest,
  ControlActionResponse,
  ComponentActionRequest,
  ComponentActionResponse,
  FindRequest,
  FindResponse,
  ControlSnapshot,
  WorkflowRunRequest,
  WorkflowRunResponse,
  PageNavigateRequest,
  PageNavigationResponse,
  FillFormRequest,
  EffectRecordEntry,
  ComponentActionPredictRequest,
  ComponentActionPredictResponse,
} from '../control';
import type { ActionActuation, ElementState, FillResult } from '../core/types';
import type { ControlBatchRequest, ControlBatchResponse } from '../control/control-batch';
import type { ElementProjection } from '../core/element-projection';
import type { SdkDiagnostics } from '../core/sdk-diagnostics';
import {
  BROWSER_EVENTS_QUERY_TYPES,
  CONSOLE_ERRORS_QUERY_TYPES,
  ERROR_SNAPSHOTS_QUERY_TYPES,
  EVENT_WINDOW_QUERY_TYPES,
  NETWORK_QUERY_TYPES,
  RENDER_LOG_QUERY_TYPES,
  type QueryTypes,
} from '../core/query-values';
import type { NavigatedAnswer, RoutesAnswer } from '../react/navigation-commands';
import type {
  ComponentCapture,
  ComponentCaptureRefusal,
  ComponentCaptureRefusalReason,
} from '../control/component-capture';
import type { PageHealthObservation } from './page-health';
import type {
  VisionAnalyzeResponse,
  VisionAssertResponse,
  VisionBaselineCreateResponse,
  VisionBaselineListResponse,
  VisionCacheStreamResponse,
  VisionCaptureRequest,
  VisionCaptureResponse,
  VisionDescribeResponse,
  VisionDiffResponse,
  VisionExtractResponse,
  VisionHealthResponse,
  VisionMutationOccurredResponse,
  VisionRawRequest,
  VisionRawResponse,
} from '../vision/wire';
import type { RenderLogEntry, RenderLogEntryType } from '../render-log';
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
  SemanticDiff,
  SemanticSearchCriteria,
  SemanticSearchResponse,
  Intent,
  IntentSearchResponse,
  IntentExecutionResult,
  RecoveryAttemptRequest,
  RecoveryAttemptResult,
  PageDataMap,
  PageRegionMap,
  StructuredDataExtraction,
  CrossAppComparisonReport,
  ComponentInfo,
  ActionWithDiffRequest,
  ActionDiffResult,
  ChangePredicate,
  WaitForChangeOptions,
  CategorizedDiff,
  BufferEntry,
  ChangeBufferDrainResult,
  SnapshotBookmark,
  FormsResponse,
  StructuredChangeAnalysis,
  FormSnapshot,
  FormDiff,
  FindResult,
  FindContext,
  ScreenAnalysis,
} from '../ai';
import type { InteractionStateName, StateStyles } from '../core/types';
import type { StyleGuideConfig } from '../specs/style-types';
import type {
  DesignAuditRequest,
  DesignAuditResponse,
  DesignSnapshotRequest,
  ElementStylesResponse,
  DesignSnapshotResponse,
  ResponsiveSnapshotsRequest,
  ResponsiveSnapshotsResponse,
  ViewportConstraintsResponse,
} from '../specs/design-request';
import type { StyleInferenceResponse, TokenDriftResponse } from '../specs/style-inference-request';
import type { DesignCompareResponse, StyleFingerprintResponse } from '../specs/design-compare-body';
import type {
  QualityEvaluationReport,
  SnapshotDiffReport,
  EvaluateRequest,
} from '../specs/quality-types';
import type {
  UIState,
  UIStateGroup,
  UITransition,
  PathResult,
  TransitionResult,
  NavigationResult,
  StateSnapshot,
} from '../core';
import type { ElementAnnotation, AnnotationConfig, AnnotationCoverage } from '../annotations';
import type { CapturedError, AnyCapturedEvent } from '../debug/browser-capture-types';
import type { FingerprintedEvent } from '../debug/error-fingerprint';
import type { TimelineEntry } from '../debug/error-timeline';
import type { HealthReport } from '../debug/health-score';
import type { ErrorSessionSummary, BaselineComparison } from '../debug/error-session';
import type { NetworkChain } from '../debug/network-chain';
import type { ErrorSnapshot } from '../debug/error-snapshot';
import type { CompositeIdleStatus, SignalStatus } from '../idle';
import type { NetworkRequestEntry, WaitForRequestOptions, WaitForRequestResult } from '../network';
import type { UndoRedoState } from '../undo';

/**
 * Server configuration
 */
export interface UIBridgeServerConfig extends UIBridgeConfig {
  /** Base path for API routes */
  basePath?: string;
  /** Enable CORS */
  cors?: boolean | CORSOptions;
  /** Authentication middleware */
  authenticate?: (req: unknown) => boolean | Promise<boolean>;
  /** Rate limiting */
  rateLimit?: RateLimitOptions;
}

/**
 * CORS options
 */
export interface CORSOptions {
  /** Allowed origins */
  origin?: string | string[] | boolean;
  /** Allowed methods */
  methods?: string[];
  /** Allowed headers */
  headers?: string[];
  /** Expose headers */
  exposeHeaders?: string[];
  /** Allow credentials */
  credentials?: boolean;
  /** Max age for preflight cache */
  maxAge?: number;
}

/**
 * Rate limit options
 */
export interface RateLimitOptions {
  /** Time window in milliseconds */
  windowMs?: number;
  /** Max requests per window */
  max?: number;
  /** Message when rate limited */
  message?: string;
}

/**
 * What a read of the browser capture answers with. A capture that has stopped marks it
 * `recording: false`: what it holds is not the present.
 */
type FromCapture<T> = T & { recording?: false };

/**
 * API response wrapper
 */
export interface APIResponse<T = unknown> {
  /** Whether the request succeeded */
  success: boolean;
  /** Response data */
  data?: T;
  /** Error message if failed (human-readable, dual-audience — plan goal #3) */
  error?: string;
  /**
   * Stable machine-readable diagnostic code. Populated on every
   * `success: false` response (plan Phase 1 — required on failure;
   * optional at the type level only because successful responses omit it).
   * Always a canonical `UiBridgeErrorCode` (mapped from internal/legacy
   * codes via the diagnostics `mapInternalErrorCode`).
   */
  code?: UiBridgeErrorCode;
  /** Request timestamp */
  timestamp: number;
  /** Response metadata (staleness, diagnostics) */
  _meta?: {
    stale?: boolean;
    staleSinceMs?: number;
    cacheAgeMs?: number;
    fallback?: boolean;
    reason?: string;
    /**
     * The tab whose answer `data` is (over the relay: the control and
     * semantic snapshot routes, and the `/ai/*` diff reads, whose answer is
     * one tab's diff history): the pinned tab, the primary, or the tab a
     * failover settled on. Absent when the relay could not name one, which a
     * reader holds as UNKNOWN — never as the tab it asked for.
     */
    answeredBy?: string;
    /**
     * What a tab posted with a refusal the relay reads as NO live answer (its
     * SDK has no case for the action), when `data` holds a read's default
     * instead (`relayWithFallback`).
     */
    tabFailure?: unknown;
  };
  /** Recovery suggestions for error responses */
  suggestions?: string[];
  /**
   * Optional HTTP status code hint. When set, the framework adapter
   * (Express / Next.js) will use this code instead of the default 200.
   * Used by endpoints that need 4xx semantics on logical failure (e.g.
   * Phase 2.1 `/control/element/:id/expect` returns 422 when the asserted
   * predicate doesn't hold). Stripped from the JSON body before send so
   * external consumers see the same envelope shape.
   */
  httpStatus?: number;
}

/**
 * Render log query parameters
 */
/**
 * One runner-owned webview window, as returned by `listWindows()`
 * (`GET /control/runner-windows`). The wire shape mirrors the runner's
 * `ui_bridge_list_runner_windows_handler` exactly — no field remapping.
 */
export interface RunnerWindow {
  /** The window's Tauri label — the value to pass as `windowLabel`. */
  label: string;
  /** `'main'` for the runner's primary window, `'secondary'` for a pop-out. */
  kind: 'main' | 'secondary';
  /** The window's title, or `null` if unavailable. */
  title: string | null;
}

/**
 * Response payload of `listWindows()` (`GET /control/runner-windows`).
 */
export interface RunnerWindowsList {
  /** Number of windows returned. */
  count: number;
  /** The runner process's own webview windows, sorted by `label`. */
  windows: RunnerWindow[];
}

/**
 * Request body for `POST /control/page/evaluate` (`pageEvaluate`).
 *
 * The body is forwarded verbatim to the runner, so any additional fields are
 * preserved (index signature); the two known fields are typed for
 * discoverability.
 */
export interface PageEvaluateRequest {
  /** JavaScript expression to evaluate in the target window. */
  expression: string;
  /**
   * Target a runner pop-out window discoverable via `listWindows()`;
   * omit → the main window. The runner reads this from the request body
   * (`EvaluateQuery.window_label`) or the `?windowLabel=` query, **query
   * wins** (`resolve_evaluate_window`); unknown labels yield a structured
   * error naming the missing window.
   */
  windowLabel?: string;
  /** Forward-compatible: extra fields are forwarded to the runner verbatim. */
  [key: string]: unknown;
}

/**
 * The per-tab routing keys the relay reads off a request's query or body
 * (`RELAY_ROUTING_KEYS` / `extractTabRouting` in `relay-handlers.ts`): the tab
 * to dispatch to, under either spelling. The adapters splice the pin they read
 * from `?tabId=` / `?targetTabId=` or the `X-UI-Bridge-Tab-Id` header into the
 * query or body of a route that takes one, and an in-process caller may set it
 * directly. When both are set, `targetTabId` wins. The relay's third routing
 * key, the reserved caller identity, is deliberately absent: request data
 * never carries it (`reserved-caller.ts`).
 */
export interface RelayTabRouting {
  /** Pin the request to this tab (the public spelling). */
  tabId?: string;
  /** Pin the request to this tab (the relay's internal spelling). */
  targetTabId?: string;
}

export interface RenderLogQuery extends RelayTabRouting {
  /** Filter by entry type */
  type?: RenderLogEntryType;
  /** Filter entries since timestamp */
  since?: number;
  /** Filter entries until timestamp */
  until?: number;
  /** Limit number of results */
  limit?: number;
}

/**
 * Browser events response — returned by GET /control/browser-events
 */
export interface BrowserEventsResponse {
  /** Raw events (filtered by params) */
  events: AnyCapturedEvent[] | CapturedError[];
  /** Total count of returned events */
  count: number;
  /** Deduplicated event groups (only when deduplicate=true) */
  deduplicated?: FingerprintedEvent[];
  /** Number of unique fingerprints (only when deduplicate=true) */
  uniqueCount?: number;
}

/**
 * Phase 2.1 (plan 2026-05-03) — body for POST /control/element/:id/expect.
 * Reuses the closed `WaitForElementState` enum from the SDK runtime so the
 * predicate evaluator is shared with `/ai/wait-for-element`. The critical
 * semantic difference: this endpoint **fails the request** with HTTP 422
 * when the predicate doesn't hold within `timeout`, instead of returning
 * 200 + `found:false`.
 */
export interface ElementExpectRequest {
  /** Predicate to assert. Closed enum mirroring WaitForElementState. */
  state:
    | 'present'
    | 'visible'
    | 'enabled'
    | 'disabled'
    | 'value-not-empty'
    | 'value-empty'
    | 'checked'
    | 'unchecked'
    | 'absent';
  /** Timeout in ms. Default 5000, capped at 30000. */
  timeout?: number;
  /** Poll interval in ms. Default 100, minimum 10. */
  pollMs?: number;
}

/**
 * Response from POST /control/element/:id/expect. `passed:true` rides on
 * HTTP 200; `passed:false` rides on HTTP 422 (set via `APIResponse.httpStatus`).
 */
export interface ElementExpectResponse {
  /** Whether the predicate held within the timeout window. */
  passed: boolean;
  /**
   * Element snapshot at the moment the predicate flipped true (on pass) or
   * the most recent registered snapshot before timeout (on fail). `null`
   * when the element was never registered during the wait.
   */
  observedState: {
    registered: boolean;
    state: Record<string, unknown> | null;
  } | null;
  /** Wall-clock duration of the wait in ms. */
  durationMs: number;
  /**
   * Set when `passed` is false because the element's visibility could not be
   * measured, for a `visible` or `absent` expectation: whether it holds is not
   * known, and `passed: false` does not say it failed.
   */
  reason?: 'unmeasured';
  /** The unknown's code, beside `reason: 'unmeasured'`. */
  code?: 'hit_test_unmeasurable';
}

/**
 * Phase 1.3 (plan 2026-05-03) — flat machine-readable digest of "is the
 * page in a sensible state right now?". Synthesized from the live snapshot,
 * console-errors buffer, and idle detector so the caller spends one round-
 * trip instead of four. Distinct from the NL `/ai/page-summary` digest.
 *
 * On the relay, a success's snapshot-derived fields (`visibleElementCount`,
 * `modalOpen`, `registeredComponents`, `route`, `activeTab`) were measured by
 * a tab, but may be stale — see `_meta.stale` / `_meta.cacheAgeMs`. An
 * unpinned summary whose caller cache no tab ever filled reads the tab first,
 * and refuses when none answers.
 */
export interface StateSummary {
  /** Count of snapshot elements that are both layout-positioned and visible. */
  visibleElementCount: number;
  /**
   * Count of layout-positioned snapshot elements whose visibility was not
   * measured (`visibilityReason: 'unmeasured'`). They are not in
   * `visibleElementCount`, and they are not known to be hidden.
   */
  visibilityUnmeasuredCount: number;
  /** True when the snapshot's `modalStack` has at least one entry. */
  modalOpen: boolean;
  /**
   * True when the console buffer read has at least one entry, false when it
   * was read and is empty. `null` when it was not measured (no console
   * capture, the read failed, the tab did not answer, nothing cached);
   * `hasErrorsUnmeasuredReason` says why. Never a default `false`.
   *
   * What "read" means differs by transport. Direct: the capture's own buffer,
   * read now — any console or hmr entry the capture keeps at its configured
   * levels counts (warnings included, not only errors). Relay, pinned (`tabId`):
   * that tab's `getConsoleErrors`, read now. Relay, unpinned: the caller's
   * last cached ungrouped `getConsoleErrors` read, of unstated age and with
   * whatever tab and filter that read used — not a fresh measurement.
   */
  hasErrors: boolean | null;
  /**
   * Why `hasErrors` is `null` — `null` iff `hasErrors !== null`. A capture-less
   * page answers the same `CAPTURE_UNAVAILABLE: …` text its console-errors
   * read refuses with.
   */
  hasErrorsUnmeasuredReason: string | null;
  /**
   * Pass-through of the idle detector's composite status, or `null` when
   * idle detection is disabled. Lets callers gate work on idle without
   * issuing a separate `/control/idle-status` round-trip.
   */
  idleSignals: CompositeIdleStatus | null;
  /** Number of components currently registered. */
  registeredComponents: number;
  /** Current page route, or `null` when undeterminable. */
  route: string | null;
  /** Currently active tab id (for tab-based apps), or `null` when not provided. */
  activeTab: string | null;
}

/**
 * Phase 4.1 (plan 2026-05-03) — body for POST /control/sdk/spawn-headless.
 *
 * Wraps the already-shipped `@qontinui/ui-bridge-headless` package's
 * `launchHeadlessTab` so callers can spin up a real Chromium tab for testing
 * without manually opening a browser. The endpoint is gated behind the
 * `enableHeadlessSpawn` config flag (or `ENABLE_HEADLESS_SPAWN=1`); disabled
 * by default because it pulls in Playwright + Chromium at runtime.
 */
export interface SpawnHeadlessRequest {
  /** Target URL the headless tab should navigate to. Must start with http:// or https://. */
  url: string;
  /**
   * Max time (ms) to wait for the headless client to register a tab over UI Bridge.
   * Default 30000, capped at 60000.
   */
  timeoutMs?: number;
  /**
   * Auto-close timer (seconds). Tracked spawned tabs are also closed on
   * server shutdown. Default 300.
   */
  keepAliveSecs?: number;
  /**
   * Run Chromium without a visible window. Default `true` — the whole point
   * of this endpoint is "no manual browser".
   */
  headless?: boolean;
  /** Viewport size override. Default 1280x720. */
  viewport?: { width: number; height: number };
}

/**
 * Phase 4.1 — response from POST /control/sdk/spawn-headless.
 */
export interface SpawnHeadlessResponse {
  /** True when the tab was launched (regardless of UI Bridge registration). */
  spawned: boolean;
  /** Tab id assigned by the relay when registration succeeded; `null` otherwise. */
  tabId: string | null;
  /** True when the relay reported the tab as connected before timeout. */
  uiBridgeRegistered: boolean;
  /** URL the page actually ended up at after navigation. */
  finalUrl: string;
}

/**
 * Query of `GET /control/element/:id/state`: the request-scoped projection.
 *
 * Over HTTP each list is a comma-separated string
 * (`?properties=border-top-color,--color-accent&attributes=lang,aria-label`); a
 * repeated key and an in-process caller's array are read the same way. The
 * names, the allow-list, the bounds and what each read answers are those of
 * `POST /control/find`'s `properties` / `attributes` — see
 * `core/element-projection.ts`. A malformed list is refused
 * (`UB-VALIDATION-ERROR`) before anything is read.
 */
export interface ElementStateQuery {
  /** CSS property names (standard, camel-cased, or custom `--name`) whose computed values to read. */
  properties?: string | string[];
  /** Attribute names to read: `lang`, `dir`, `id`, `role`, `title`, `alt`, `href`, `aria-*`. */
  attributes?: string | string[];
  /** Per-tab routing, as on every queried route. */
  tabId?: string;
}

/**
 * Response of `GET /control/element/:id/state`: the element's canonical
 * {@link ElementState} with its id, the legacy `isVisible` / `isEnabled` /
 * `text` aliases, and the projection when the query asked for one.
 */
export type ElementStateResponse = Partial<ElementState> & {
  id: string;
  /** @deprecated read `visible`. */
  isVisible?: boolean;
  /** @deprecated read `enabled`. */
  isEnabled?: boolean;
  /** @deprecated read `textContent`. */
  text?: string;
  /** The requested `properties` / `attributes`, read off the live element. */
  projection?: ElementProjection;
};

/**
 * Query of `GET /control/{component,element}/:id/capture`. `props=true`
 * opts in to reading the owning component's (fail-closed scrubbed) props;
 * absent or anything else answers `props: null` without reading them.
 */
export interface ComponentCaptureQuery extends RelayTabRouting {
  props?: string | boolean;
}

/**
 * The answer of `GET /control/{component,element}/:id/capture`: the capture
 * under `data`, or a typed refusal carrying `reason` at the top level beside
 * `error: 'component_capture_refused'` (contract body
 * `{ error: "component_capture_refused", reason }`).
 */
export type ComponentCaptureResponse = APIResponse<ComponentCapture | ComponentCaptureRefusal> & {
  reason?: ComponentCaptureRefusalReason;
};

/**
 * Per-user tab scoping context (§4.2) — threaded as the final positional
 * argument of every relay-dispatching handler.
 *
 * The Next.js adapter populates `callerUserId` from the trusted
 * `X-Caller-User-Id` request header (set by the consumer's auth gate from
 * the authenticated identity — NEVER from a browser-supplied value). The
 * relay-handlers layer lifts `callerUserId` into `ownerCheck.userId` on the
 * downstream `relay.queueCommand` call so the relay refuses to dispatch
 * the command to a tab owned by a different user.
 *
 * The reason this is a dedicated final-arg `context` object instead of a
 * field in the request body / query: many handlers (e.g. `captureSnapshot`,
 * `clearRenderLog`, `getElementReactState(id)`) have zero-arg or args-without-bag
 * signatures, so there is no body/query for the adapter to splice
 * `__callerUserId` into. Without this explicit channel, those handlers
 * would bypass per-user scoping entirely and silently dispatch to whichever
 * tab happened to be `primaryTabId` — including tabs owned by other users.
 */
export interface HandlerContext {
  /**
   * Authenticated caller's user id, as supplied by the consumer's auth gate
   * via the `X-Caller-User-Id` header. When present, the relay restricts
   * dispatch to tabs owned by this user. When absent, the call is treated
   * as a trusted admin / server-side call and the unfiltered primary-tab
   * fallback applies.
   */
  callerUserId?: string;
  /**
   * The tab the request is pinned to, as the adapter read it from `?tabId=`
   * (or `?targetTabId=`) or the `X-UI-Bridge-Tab-Id` header. The adapter
   * also splices it into the body or query when the route takes one, but
   * most handlers take neither — `getStateSummary(context)`,
   * `getComponent(id, context)` — so this is the one channel that reaches
   * every handler. A pin in the request payload itself takes precedence.
   * When present, the command goes to this tab only (an unreachable tab is
   * its routing or timeout error, never another tab), and no answer is
   * served from a cache filled by another tab.
   */
  targetTabId?: string;
}

/**
 * Server handler interface
 *
 * Implementations provide these handlers for different frameworks.
 *
 * Per-user tab scoping (§4.2): handlers that dispatch to a browser tab
 * accept an optional final `context?: HandlerContext` parameter. The
 * Next.js / Express adapters thread the authenticated caller's user id
 * through that parameter so the relay can enforce per-user dispatch
 * boundaries.
 */
export interface UIBridgeServerHandlers {
  // Render log endpoints
  getRenderLog: (
    query?: RenderLogQuery,
    context?: HandlerContext
  ) => Promise<APIResponse<RenderLogEntry[]>>;
  clearRenderLog: (context?: HandlerContext) => Promise<APIResponse<void>>;
  captureSnapshot: (context?: HandlerContext) => Promise<APIResponse<unknown>>;
  getRenderLogPath: () => Promise<APIResponse<{ path: string }>>;

  // Control endpoints
  getElements: (
    options?: RelayTabRouting & {
      recency?: string;
      /** Case-insensitive substring filter on the element's title DOM attribute */
      title?: string;
      /** Case-insensitive substring filter on the element's aria-label DOM attribute */
      aria_label?: string;
      /** Case-insensitive substring filter on the element's visible text / label */
      text?: string;
      /**
       * Phase 3.2 (plan 2026-05-03) — return only elements whose `reveals`
       * array contains an entry that matches this query. Bi-directional glob
       * match: query may be a concrete id matching a `*`-glob entry, or a
       * `*`-glob matching concrete entries.
       */
      revealsAny?: string;
      /**
       * Target a runner pop-out window discoverable via `listWindows()`;
       * omit → the main window. Serialized as the `?windowLabel=` query
       * parameter (the runner reads it from the query on `GET
       * /control/elements`); unknown labels yield a structured error naming
       * the missing window.
       */
      windowLabel?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<ControlSnapshot['elements']>>;
  /**
   * Enumerate the runner process's OWN webview windows — the main window plus
   * any pop-out terminal windows — so callers can discover valid `windowLabel`
   * targets before issuing a window-scoped command. Maps to
   * `GET /control/runner-windows`.
   *
   * **Runner-only.** This is answered by the qontinui-runner, which owns the
   * Tauri webviews. Non-runner server contexts (a plain React-app server, the
   * relay's browser-tab path) host no runner windows and return a
   * `NOT_IMPLEMENTED` error — discover windows via direct HTTP to the runner.
   * Distinct from `/control/windows`, which enumerates OS desktop windows.
   */
  listWindows: (context?: HandlerContext) => Promise<APIResponse<RunnerWindowsList>>;
  getElement: (
    id: string,
    options?: RelayTabRouting & { recency?: string },
    context?: HandlerContext
  ) => Promise<APIResponse<ControlSnapshot['elements'][0]>>;
  /**
   * `GET /control/element/:id/state`. `query` carries the request-scoped
   * projection ({@link ElementStateQuery}); the answer is an
   * {@link ElementStateResponse}. The query comes AFTER the context, which
   * held the second slot first: an `(id, context)` caller keeps its per-user
   * scoping (`RouteDefinition.queryAfterContext`).
   *
   * 0.47.0 shipped this as `(id, query?, context?)`. A JavaScript caller
   * written against 0.47.0 that passes its query second now has the two read
   * the other way round, and nothing fails: the projection it asked for is
   * not read, the query's `tabId` no longer pins the tab, and its
   * `callerUserId` no longer scopes the call, which a relay then dispatches
   * as a trusted caller's (§4.2). Swap the two arguments. A TypeScript caller
   * gets a compile error instead: the two types share no key
   * (`server/element-state-argument-order.test-d.ts`).
   */
  getElementState: (
    id: string,
    context?: HandlerContext,
    query?: ElementStateQuery
  ) => Promise<APIResponse<unknown>>;
  getElementReactState: (id: string, context?: HandlerContext) => Promise<APIResponse<unknown>>;
  /**
   * `GET /control/element/:id/capture` — the element's structural
   * {@link ComponentCapture}. Refusal: `success:false`,
   * `error: 'component_capture_refused'` and `reason` at the top level, the
   * refusal body repeated under `data` (404 `not_found`, 422
   * `no_mounted_elements`).
   */
  getElementCapture: (
    id: string,
    query?: ComponentCaptureQuery,
    context?: HandlerContext
  ) => Promise<ComponentCaptureResponse>;
  executeElementAction: (
    id: string,
    request: ControlActionRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<ControlActionResponse>>;
  /**
   * Rank snapshot elements by natural-language query against the
   * structured disambiguation metadata (variant, position, color,
   * contextPath, label, type). Returns scored matches.
   *
   * Free-text input is tokenised and matched token-bag style; structured
   * filters (type, origin, visibleOnly, contextPathContains) act as hard
   * filters. See `@qontinui/ui-bridge/core` `findElements` for the
   * scoring model.
   */
  rankElements: (
    request: RelayTabRouting & {
      text?: string;
      type?: string;
      variant?: string;
      position?: string;
      color?: string;
      contextPathContains?: string;
      origin?: 'hook' | 'auto';
      visibleOnly?: boolean;
      limit?: number;
      minScore?: number;
    },
    context?: HandlerContext
  ) => Promise<
    APIResponse<
      Array<{
        id: string;
        score: number;
        reasons: string[];
        element: ControlSnapshot['elements'][0];
      }>
    >
  >;

  // Component endpoints
  // F2 (Direction B): `data` is `{components: [...]}` so the envelope matches
  // the runner's direct `/ui-bridge/control/components` route and aligns with
  // every other rich endpoint convention (object-shaped `data`).
  getComponents: (
    options?: RelayTabRouting & {
      recency?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<{ components: ControlSnapshot['components'] }>>;
  getComponent: (
    id: string,
    options?: RelayTabRouting & { recency?: string },
    context?: HandlerContext
  ) => Promise<APIResponse<ControlSnapshot['components'][0]>>;
  getComponentState: (
    id: string,
    context?: HandlerContext
  ) => Promise<
    APIResponse<{
      state: Record<string, unknown>;
      computed: Record<string, unknown>;
      timestamp: number;
    }>
  >;
  /**
   * `GET /control/component/:id/capture` — the component's structural
   * {@link ComponentCapture}, rooted at the nearest common DOM ancestor of its
   * mounted `elementIds`. Refusals as {@link UIBridgeServerHandlers.getElementCapture}.
   */
  getComponentCapture: (
    id: string,
    query?: ComponentCaptureQuery,
    context?: HandlerContext
  ) => Promise<ComponentCaptureResponse>;
  executeComponentAction: (
    id: string,
    request: ComponentActionRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<ComponentActionResponse>>;
  /**
   * `POST /control/component/:id/action/:actionId` — the HTTP binding of
   * `executeComponentAction`. Its parameter list matches the route
   * (`params: ['id','actionId']`, then the body, then the context), so the
   * adapters hand it exactly what its signature names. The body may be the
   * wrapped `{ params: {...} }` shape or the flat shape the action's
   * `paramSchema` advertises. The request fields (the keys of
   * `COMPONENT_ACTION_REQUEST_FIELDS` in `component-action-invocation.ts`,
   * other than `action` and `params`) are hoisted onto the request, never
   * merged into params.
   */
  invokeComponentAction: (
    id: string,
    actionId: string,
    request?: Record<string, unknown>,
    context?: HandlerContext
  ) => Promise<APIResponse<ComponentActionResponse>>;
  /**
   * `POST /control/component/:id/action/:actionId/predict` — ask the effect
   * twin what invoking the action WOULD do, without invoking it (Phase 6 of
   * plan `2026-09-04-effect-calculus-joins-the-component-action-registry`).
   *
   * **The parameter list is `(id, actionId, request, context)` — four
   * positional args, not the three `executeComponentAction` takes**, and that
   * is deliberate. Both adapters push each `params` entry in declaration order
   * before the body (`server/express.ts` `createRouteHandler`,
   * `server/nextjs.ts` `handleRequest`), so a route declaring
   * `params: ['id','actionId']` hands a four-arg handler exactly the arguments
   * its signature names — the same alignment `invokeComponentAction` has.
   */
  predictComponentAction: (
    id: string,
    actionId: string,
    request?: ComponentActionPredictRequest & Record<string, unknown>,
    context?: HandlerContext
  ) => Promise<APIResponse<ComponentActionPredictResponse>>;

  // Find endpoints
  find: (
    request?: FindRequest & { recency?: string },
    context?: HandlerContext
  ) => Promise<APIResponse<FindResponse>>;
  /**
   * @deprecated Use find() instead
   */
  discover: (
    request?: FindRequest & { recency?: string },
    context?: HandlerContext
  ) => Promise<APIResponse<FindResponse>>;
  getControlSnapshot: (
    request?: RelayTabRouting & {
      url?: string;
      skipSettle?: boolean | string;
      settleTimeout?: number | string;
      recency?: string;
      /**
       * Item 1 filter: when `true`, drop elements with `kind: "content"`
       * (semantic `data-ui-bridge-content` entries) from the response.
       * Default `false` — include everything.
       */
      interactiveOnly?: boolean | string;
      /** snake_case alias for `interactiveOnly`. */
      interactive_only?: boolean | string;
      /**
       * Manual-test remediation 2026-05-10 (Item 2) filter: when `true`,
       * keep only elements that report disabled by any of these signals in
       * the snapshot's `state`: `disabled === true`, `ariaDisabled === true`
       * (or the pre-R8 `"true"` string), or `enabled === false`. Default `false` —
       * include everything. All other snapshot metadata (route, activeTab,
       * registration, viewport, errorSummary) is preserved unchanged.
       */
      withDisabledOnly?: boolean | string;
      /** snake_case alias for `withDisabledOnly`. */
      with_disabled_only?: boolean | string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<ControlSnapshot>>;

  // Vision pipeline endpoints — runner-direct; SDK stubs only. The SDK stubs
  // answer `RUNNER_REQUIRED` (→ `UB-CAPABILITY-UNAVAILABLE`); the success
  // payloads typed here are what the runner serves (see `../vision/wire`).
  visionCapture: (
    request?: VisionCaptureRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<VisionCaptureResponse>>;
  visionAnnotate: (
    request?: VisionCaptureRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<VisionCaptureResponse>>;
  visionDiff: (
    request?: Record<string, unknown>,
    context?: HandlerContext
  ) => Promise<APIResponse<VisionDiffResponse>>;
  visionRaw: (
    request?: VisionRawRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<VisionRawResponse>>;
  visionCacheStream: (
    sha256: string,
    context?: HandlerContext
  ) => Promise<APIResponse<VisionCacheStreamResponse>>;
  visionHealth: (context?: HandlerContext) => Promise<APIResponse<VisionHealthResponse>>;
  // Phase 4 — text-bearing outputs.
  visionExtract: (
    request?: Record<string, unknown>,
    context?: HandlerContext
  ) => Promise<APIResponse<VisionExtractResponse>>;
  visionDescribe: (
    request?: Record<string, unknown>,
    context?: HandlerContext
  ) => Promise<APIResponse<VisionDescribeResponse>>;
  // Phase 6 — analyzers + assertion DSL + baselines + frontend mutation signal.
  visionAnalyze: (
    request?: Record<string, unknown>,
    context?: HandlerContext
  ) => Promise<APIResponse<VisionAnalyzeResponse>>;
  visionAssert: (
    request?: Record<string, unknown>,
    context?: HandlerContext
  ) => Promise<APIResponse<VisionAssertResponse>>;
  visionBaseline: (
    request?: Record<string, unknown>,
    context?: HandlerContext
  ) => Promise<APIResponse<VisionBaselineCreateResponse>>;
  visionBaselinesList: (
    context?: HandlerContext
  ) => Promise<APIResponse<VisionBaselineListResponse>>;
  visionMutationOccurred: (
    context?: HandlerContext
  ) => Promise<APIResponse<VisionMutationOccurredResponse>>;

  // Workflow endpoints
  getWorkflows: (
    options?: RelayTabRouting & {
      recency?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<ControlSnapshot['workflows']>>;
  runWorkflow: (
    id: string,
    request?: WorkflowRunRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<WorkflowRunResponse>>;
  getWorkflowStatus: (
    runId: string,
    context?: HandlerContext
  ) => Promise<APIResponse<WorkflowRunResponse>>;

  // Debug endpoints
  getActionHistory: (
    query?: { limit?: string | number },
    context?: HandlerContext
  ) => Promise<APIResponse<unknown[]>>;
  // D3 Effect Calculus (Phase 2) — read-only recent predict-then-verify
  // cycles from the process-global effect store. Newest-first; `limit` caps
  // the slice (omitted = all retained, default ring-buffer cap 100).
  getRecentEffects: (
    options?: { limit?: number },
    context?: HandlerContext
  ) => Promise<APIResponse<EffectRecordEntry[]>>;
  getMetrics: (context?: HandlerContext) => Promise<APIResponse<unknown>>;
  highlightElement: (id: string, context?: HandlerContext) => Promise<APIResponse<void>>;
  getElementTree: (context?: HandlerContext) => Promise<APIResponse<unknown>>;
  getConsoleErrors: (
    params?: RelayTabRouting & {
      since?: number;
      /**
       * Monotonic id cursor — return only entries with `id > sinceId`.
       * Paired with `nextSinceId` in the ungrouped response for pagination.
       * Takes precedence over the legacy `since` timestamp filter when both
       * are provided.
       */
      sinceId?: number;
      limit?: number;
      group?: boolean;
      groupBy?: 'fingerprint' | 'message' | 'source';
    },
    context?: HandlerContext
  ) => Promise<
    APIResponse<
      FromCapture<
        | {
            errors: CapturedError[];
            count: number;
            /** Cursor for the next call — last returned entry's id, or `sinceId` if empty. */
            nextSinceId?: number;
            /** Lifetime total of entries evicted from the underlying buffer. */
            droppedCount?: number;
            /** Current buffer size (not filtered by level/since). */
            bufferedCount?: number;
          }
        | { groups: unknown[]; totalErrors: number; totalGroups: number }
      >
    >
  >;
  clearConsoleErrors: (context?: HandlerContext) => Promise<APIResponse<{ cleared: boolean }>>;

  // AI-native endpoints
  aiSearch: (
    criteria: SearchCriteria,
    context?: HandlerContext
  ) => Promise<APIResponse<SearchResponse>>;
  aiFind: (
    request: {
      query: string;
      context?: FindContext;
      confidenceThreshold?: number;
      /**
       * B2 — strict literal-match mode. When `true`, returns only elements
       * with a case-insensitive exact match against id / labelText /
       * ariaLabel / textContent / title / placeholder / value / name; no
       * fuzzy fallback. Default `false` keeps fuzzy behaviour.
       */
      strict?: boolean;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<FindResult>>;
  aiExecute: (
    request: NLActionRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<NLActionResponse>>;
  aiAssert: (
    request: AssertionRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<AssertionResult>>;
  aiAssertBatch: (
    request: BatchAssertionRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<BatchAssertionResult>>;
  getSemanticSnapshot: (
    options?: RelayTabRouting & {
      includeForms?: string | boolean;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<SemanticSnapshot>>;
  getSemanticDiff: (
    query?: { since?: string | number },
    context?: HandlerContext
  ) => Promise<APIResponse<SemanticDiff | null>>;
  getPageSummary: (context?: HandlerContext) => Promise<APIResponse<string>>;
  getScreenAnalysis: (context?: HandlerContext) => Promise<APIResponse<ScreenAnalysis>>;

  // Change tracking endpoints
  executeWithDiff: (
    request: ActionWithDiffRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<ActionDiffResult>>;
  waitForChange: (
    request: {
      predicate: ChangePredicate;
      options?: WaitForChangeOptions;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<SemanticDiff>>;
  categorizeLastDiff: (context?: HandlerContext) => Promise<APIResponse<CategorizedDiff | null>>;
  getScopedDiff: (
    request: {
      scope: string;
      fromBookmark?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<SemanticDiff | null>>;
  // Budget-aware diff summary
  summarizeDiff: (
    request: {
      budget: number;
      includeIds?: boolean;
      includeCategory?: boolean;
      fromBookmark?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<{ summary: string }>>;
  // Structured change analysis (table/list-aware)
  analyzeStructuredChanges: (
    request: {
      fromBookmark?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<StructuredChangeAnalysis>>;

  // Change buffer endpoints
  enableChangeBuffer: (context?: HandlerContext) => Promise<APIResponse<{ enabled: boolean }>>;
  disableChangeBuffer: (context?: HandlerContext) => Promise<APIResponse<{ enabled: boolean }>>;
  drainChangeBuffer: (context?: HandlerContext) => Promise<APIResponse<ChangeBufferDrainResult>>;
  getChangeBufferSize: (
    context?: HandlerContext
  ) => Promise<APIResponse<{ size: number; enabled: boolean }>>;

  // Snapshot bookmark endpoints
  saveBookmark: (
    request: { name: string },
    context?: HandlerContext
  ) => Promise<APIResponse<SnapshotBookmark>>;
  getBookmark: (name: string, context?: HandlerContext) => Promise<APIResponse<SnapshotBookmark>>;
  deleteBookmark: (
    name: string,
    context?: HandlerContext
  ) => Promise<APIResponse<{ deleted: boolean }>>;
  listBookmarks: (context?: HandlerContext) => Promise<APIResponse<string[]>>;
  diffFromBookmark: (
    name: string,
    context?: HandlerContext
  ) => Promise<APIResponse<SemanticDiff | null>>;

  // Semantic search (embedding-based)
  aiSemanticSearch: (
    criteria: SemanticSearchCriteria,
    context?: HandlerContext
  ) => Promise<APIResponse<SemanticSearchResponse>>;

  // State management endpoints
  getStates: (context?: HandlerContext) => Promise<APIResponse<UIState[]>>;
  getState: (id: string, context?: HandlerContext) => Promise<APIResponse<UIState>>;
  getActiveStates: (context?: HandlerContext) => Promise<APIResponse<UIState[]>>;
  activateState: (id: string, context?: HandlerContext) => Promise<APIResponse<void>>;
  deactivateState: (id: string, context?: HandlerContext) => Promise<APIResponse<void>>;
  getStateGroups: (context?: HandlerContext) => Promise<APIResponse<UIStateGroup[]>>;
  activateStateGroup: (id: string, context?: HandlerContext) => Promise<APIResponse<void>>;
  deactivateStateGroup: (id: string, context?: HandlerContext) => Promise<APIResponse<void>>;
  getTransitions: (context?: HandlerContext) => Promise<APIResponse<UITransition[]>>;
  canExecuteTransition: (
    id: string,
    context?: HandlerContext
  ) => Promise<APIResponse<{ canExecute: boolean; reason?: string }>>;
  executeTransition: (
    id: string,
    context?: HandlerContext
  ) => Promise<APIResponse<TransitionResult>>;
  findPath: (
    request: { targetStates: string[] },
    context?: HandlerContext
  ) => Promise<APIResponse<PathResult>>;
  navigateTo: (
    request: { targetStates: string[] },
    context?: HandlerContext
  ) => Promise<APIResponse<NavigationResult>>;
  getStateSnapshot: (context?: HandlerContext) => Promise<APIResponse<StateSnapshot>>;

  // Intent endpoints
  executeIntent: (
    request: {
      intentId: string;
      params?: Record<string, unknown>;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<IntentExecutionResult>>;
  /** `POST /control/intent/:name/execute` — `executeIntent` with the intent named in the URL. */
  executeNamedIntent: (
    name: string,
    request?: { params?: Record<string, unknown> },
    context?: HandlerContext
  ) => Promise<APIResponse<IntentExecutionResult>>;
  findIntent: (
    request: { query: string },
    context?: HandlerContext
  ) => Promise<APIResponse<IntentSearchResponse>>;
  listIntents: (context?: HandlerContext) => Promise<APIResponse<Intent[]>>;
  registerIntent: (intent: Intent, context?: HandlerContext) => Promise<APIResponse<Intent>>;
  executeIntentFromQuery: (
    request: {
      query: string;
      params?: Record<string, unknown>;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<IntentExecutionResult>>;
  deleteIntent: (
    name: string,
    context?: HandlerContext
  ) => Promise<APIResponse<{ deleted: boolean }>>;

  // Recovery endpoints
  attemptRecovery: (
    request: RecoveryAttemptRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<RecoveryAttemptResult>>;

  // Cross-app analysis endpoints
  analyzePageData: (context?: HandlerContext) => Promise<APIResponse<PageDataMap>>;
  analyzePageRegions: (context?: HandlerContext) => Promise<APIResponse<PageRegionMap>>;
  analyzeStructuredData: (
    context?: HandlerContext
  ) => Promise<APIResponse<StructuredDataExtraction>>;
  crossAppCompare: (
    request: {
      sourceSnapshot: SemanticSnapshot;
      targetSnapshot: SemanticSnapshot;
      sourceComponents?: ComponentInfo[];
      targetComponents?: ComponentInfo[];
    },
    context?: HandlerContext
  ) => Promise<APIResponse<CrossAppComparisonReport>>;

  // Page navigation endpoints
  pageRefresh: (context?: HandlerContext) => Promise<APIResponse<PageNavigationResponse>>;
  pageNavigate: (
    request: PageNavigateRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<PageNavigationResponse>>;
  pageGoBack: (context?: HandlerContext) => Promise<APIResponse<PageNavigationResponse>>;
  pageGoForward: (context?: HandlerContext) => Promise<APIResponse<PageNavigationResponse>>;
  pageEvaluate: (
    request: PageEvaluateRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<unknown>>;
  pageScroll: (request: unknown, context?: HandlerContext) => Promise<APIResponse<unknown>>;

  // In-situ asset override — dev control (see `control/media-override.ts`)
  /** POST /control/media/override — swap one image slot's source in place. */
  mediaOverride: (request: unknown, context?: HandlerContext) => Promise<APIResponse<unknown>>;
  /** DELETE /control/media/override — restore one override (`overrideId`) or all, verified. */
  mediaOverrideRestore: (
    request: unknown,
    context?: HandlerContext
  ) => Promise<APIResponse<unknown>>;
  /** GET /control/media/override — the overrides still active. */
  mediaOverrideList: (context?: HandlerContext) => Promise<APIResponse<unknown>>;
  /**
   * POST /control/text-visibility — hide every glyph (`{hidden: true, ttlMs?}`)
   * or restore exactly (`{hidden: false}`). Dev control (see
   * `control/text-visibility.ts`).
   */
  textVisibility: (request: unknown, context?: HandlerContext) => Promise<APIResponse<unknown>>;

  // Clipboard endpoints (browser gesture-based)
  clipboardWrite: (request: unknown, context?: HandlerContext) => Promise<APIResponse<unknown>>;
  clipboardRead: (context?: HandlerContext) => Promise<APIResponse<unknown>>;

  // Annotation endpoints
  getAnnotations: (
    context?: HandlerContext
  ) => Promise<APIResponse<Record<string, ElementAnnotation>>>;
  getAnnotation: (id: string, context?: HandlerContext) => Promise<APIResponse<ElementAnnotation>>;
  setAnnotation: (
    id: string,
    annotation: ElementAnnotation,
    context?: HandlerContext
  ) => Promise<APIResponse<ElementAnnotation>>;
  deleteAnnotation: (id: string, context?: HandlerContext) => Promise<APIResponse<void>>;
  importAnnotations: (
    config: AnnotationConfig,
    context?: HandlerContext
  ) => Promise<APIResponse<{ count: number }>>;
  exportAnnotations: (context?: HandlerContext) => Promise<APIResponse<AnnotationConfig>>;
  getAnnotationCoverage: (context?: HandlerContext) => Promise<APIResponse<AnnotationCoverage>>;

  // Performance diagnostics endpoints
  getPerformanceEntries: (context?: HandlerContext) => Promise<APIResponse<unknown>>;
  clearPerformanceEntries: (context?: HandlerContext) => Promise<APIResponse<{ cleared: boolean }>>;
  getBrowserEvents: (
    params?: {
      type?: string;
      since?: number;
      limit?: number;
      severity?: string;
      deduplicate?: boolean;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<FromCapture<BrowserEventsResponse>>>;
  getTimeline: (
    params?: {
      since?: number;
      limit?: number;
      minSeverity?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<FromCapture<{ entries: TimelineEntry[]; count: number }>>>;

  // Health score endpoint
  getHealthReport: (
    params?: { windowMs?: number },
    context?: HandlerContext
  ) => Promise<APIResponse<FromCapture<HealthReport>>>;

  // Network chain endpoints
  getNetworkChains: (
    params?: {
      since?: number;
      limit?: number;
      failuresOnly?: boolean;
      url?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<FromCapture<{ chains: NetworkChain[]; count: number }>>>;

  // Error session endpoints
  startErrorSession: (
    request: { label?: string },
    context?: HandlerContext
  ) => Promise<APIResponse<{ sessionId: string }>>;
  endErrorSession: (
    context?: HandlerContext
  ) => Promise<APIResponse<FromCapture<ErrorSessionSummary> | null>>;
  getErrorSessions: (context?: HandlerContext) => Promise<APIResponse<ErrorSessionSummary[]>>;
  captureErrorBaseline: (
    request: { label: string },
    context?: HandlerContext
  ) => Promise<APIResponse<{ label: string; capturedAt: number; fingerprintCount: number }>>;
  compareErrorBaseline: (
    request: { label: string },
    context?: HandlerContext
  ) => Promise<APIResponse<BaselineComparison | null>>;

  // Error snapshots (auto-captured on significant errors)
  getErrorSnapshots: (
    params?: {
      limit?: number;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<FromCapture<{ snapshots: ErrorSnapshot[]; count: number }>>>;

  // Composite error report (health + recent errors + session in one call)
  getErrorReport: (context?: HandlerContext) => Promise<
    APIResponse<
      FromCapture<{
        health: HealthReport;
        recentErrors: AnyCapturedEvent[];
        activeSession: ErrorSessionSummary | null;
        snapshots: ErrorSnapshot[];
      }>
    >
  >;

  // Design review endpoints
  getElementStyles: (
    id: string,
    context?: HandlerContext
  ) => Promise<APIResponse<ElementStylesResponse>>;
  getElementStateStyles: (
    id: string,
    /**
     * `states` omitted or `null` reads the door's default set. A name that is
     * not an interaction state is refused with `UB-VALIDATION-ERROR` on every
     * door (see `ai/interaction-states.ts`), never answered with the default
     * styles under that name.
     */
    request: { states?: InteractionStateName[] | null },
    context?: HandlerContext
  ) => Promise<APIResponse<{ elementId: string; stateStyles: StateStyles[] }>>;
  getDesignSnapshot: (
    request?: DesignSnapshotRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<DesignSnapshotResponse>>;
  getResponsiveSnapshots: (
    request: ResponsiveSnapshotsRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<ResponsiveSnapshotsResponse>>;
  setViewportConstraints: (
    /** `budgetMs`: how long to wait for the root-width lock (see `core/root-width-lock`). */
    request: { width?: number; restore?: boolean; budgetMs?: number },
    context?: HandlerContext
  ) => Promise<APIResponse<ViewportConstraintsResponse>>;
  runDesignAudit: (
    request?: DesignAuditRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<DesignAuditResponse>>;
  loadStyleGuide: (
    request: {
      guide: StyleGuideConfig;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<{ loaded: boolean }>>;
  getStyleGuide: (context?: HandlerContext) => Promise<APIResponse<StyleGuideConfig | null>>;
  clearStyleGuide: (context?: HandlerContext) => Promise<APIResponse<{ cleared: boolean }>>;
  /**
   * `POST /design/style-guide/infer` — a draft `StyleGuideConfig` and a ranked,
   * capped token inventory derived from the page's computed styles. The body is
   * validated in `specs/style-inference-request.ts`, which both transports call.
   */
  inferStyleGuide: (
    request?: unknown,
    context?: HandlerContext
  ) => Promise<APIResponse<StyleInferenceResponse>>;
  /**
   * `POST /design/tokens/drift` — computed values vs a declared token set
   * (`tokens`, `customProperties`, `pageCustomPropertyPrefix`, else the loaded
   * style guide's tokens).
   */
  diffDesignTokens: (
    request?: unknown,
    context?: HandlerContext
  ) => Promise<APIResponse<TokenDriftResponse>>;
  /**
   * `POST /design/compare` — per-dimension differences between a target page
   * and a reference (each a stored snapshot or a live capture); no total. The
   * body is validated in `specs/design-compare-body.ts`, which both
   * transports and ui-bridge-native call.
   */
  compareDesigns: (
    request?: unknown,
    context?: HandlerContext
  ) => Promise<APIResponse<DesignCompareResponse>>;
  /**
   * `POST /design/style-fingerprint` — a per-component style vector of one
   * side, and with `against` the per-component distance; never summed.
   */
  styleFingerprint: (
    request?: unknown,
    context?: HandlerContext
  ) => Promise<APIResponse<StyleFingerprintResponse>>;

  // Quality evaluation endpoints
  evaluateQuality: (
    request?: EvaluateRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<QualityEvaluationReport>>;
  getQualityContexts: (
    context?: HandlerContext
  ) => Promise<APIResponse<Array<{ name: string; description: string }>>>;
  saveBaseline: (
    request?: {
      label?: string;
      elementIds?: string[];
    },
    context?: HandlerContext
  ) => Promise<APIResponse<{ saved: boolean; elementCount: number }>>;
  diffBaseline: (
    request?: { elementIds?: string[] },
    context?: HandlerContext
  ) => Promise<APIResponse<SnapshotDiffReport>>;

  // Form state awareness endpoints
  getForms: (context?: HandlerContext) => Promise<APIResponse<FormsResponse>>;
  fillForm: (
    request: FillFormRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<FillResult>>;
  snapshotForms: (context?: HandlerContext) => Promise<APIResponse<FormSnapshot>>;
  diffForms: (
    request: {
      before: FormSnapshot;
      after: FormSnapshot;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<FormDiff>>;

  // Clipboard endpoints
  getClipboard: (
    context?: HandlerContext
  ) => Promise<APIResponse<{ text: string | null; formats: string[] }>>;
  setClipboard: (
    request: {
      text: string;
      html?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<{ written: boolean; formats: string[] }>>;

  // Network request monitoring endpoints
  getNetworkRequests: (
    params?: {
      status?: string;
      method?: string;
      urlPattern?: string;
      failuresOnly?: boolean;
      since?: number;
      limit?: number;
    },
    context?: HandlerContext
  ) => Promise<
    APIResponse<{ requests: NetworkRequestEntry[]; count: number; inFlightCount: number }>
  >;

  getNetworkRequestsInFlight: (
    context?: HandlerContext
  ) => Promise<APIResponse<{ requests: NetworkRequestEntry[]; count: number }>>;

  waitForNetworkRequest: (
    request: WaitForRequestOptions,
    context?: HandlerContext
  ) => Promise<APIResponse<WaitForRequestResult>>;

  getNetworkRequest: (
    id: string,
    context?: HandlerContext
  ) => Promise<APIResponse<NetworkRequestEntry>>;

  // Idle detection endpoints
  getIdleStatus: (context?: HandlerContext) => Promise<APIResponse<CompositeIdleStatus>>;
  getIdleSignalStatus: (
    signal: string,
    context?: HandlerContext
  ) => Promise<APIResponse<SignalStatus>>;
  waitForIdle: (
    request?: {
      timeout?: number;
      minStableMs?: number;
      exclude?: string[];
    },
    context?: HandlerContext
  ) => Promise<APIResponse<CompositeIdleStatus>>;
  waitForSignalIdle: (
    signal: string,
    request?: { timeout?: number; minStableMs?: number },
    context?: HandlerContext
  ) => Promise<APIResponse<SignalStatus>>;
  waitForTargets: (
    request: {
      targets: Array<string | { indicator: string }>;
      timeout?: number;
      minStableMs?: number;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<Record<string, SignalStatus>>>;

  // Undo/redo awareness endpoints
  getUndoState: (context?: HandlerContext) => Promise<APIResponse<UndoRedoState>>;
  executeUndo: (context?: HandlerContext) => Promise<APIResponse<{ executed: boolean }>>;
  executeRedo: (context?: HandlerContext) => Promise<APIResponse<{ executed: boolean }>>;

  // Phase 1.3 (plan 2026-05-03) — flat machine-readable digest of "is the
  // page in a sensible state right now?" so callers don't have to fan out
  // five round-trips (snapshot + console-errors + idle-status + …) just to
  // pre-flight an interaction. Distinct from `/ai/page-summary` which
  // returns NL prose for human consumption.
  getStateSummary: (context?: HandlerContext) => Promise<APIResponse<StateSummary>>;

  // Phase 2.1 (plan 2026-05-03) — assert an element predicate.
  // Returns 200 + passed:true on success, 422 + passed:false on timeout
  // (set via APIResponse.httpStatus). Shares predicate evaluation with
  // `/ai/wait-for-element` so semantics stay aligned.
  expectElement: (
    id: string,
    request: ElementExpectRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<ElementExpectResponse>>;

  // Phase 4.1 (plan 2026-05-03) — spawn a real Chromium tab via
  // `@qontinui/ui-bridge-headless` so callers can drive the web bridge
  // without manually opening a browser. Gated behind `enableHeadlessSpawn`
  // (off by default); returns 503 when disabled or when the optional peer
  // dependency isn't installed; 400 on bad input.
  spawnHeadless: (
    request: SpawnHeadlessRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<SpawnHeadlessResponse>>;

  // Page health diagnostics — runs the same spatial-coverage / layout /
  // text-signal heuristics as the runner's `/control/page-health` analyzer
  // (qontinui-runner src-tauri/src/mcp/ui_bridge/screenshots.rs) but
  // server-side over the current snapshot. Pure data-over-elements; no
  // browser context required beyond a relayed snapshot.
  pageHealth: (context?: HandlerContext) => Promise<APIResponse<PageHealthObservation>>;

  // Occlusion sweep — WHAT IS COVERING WHAT, page-wide and directed.
  // `pageHealth` and `discover` both report per-element visibility, but
  // neither answers "is a floating widget hiding something?", which needs
  // the occluder -> occluded relation rather than a per-element boolean.
  visibility: (
    params?: RelayTabRouting & {
      minRatio?: number;
      includeExpected?: boolean;
      /** Relay only: how fresh the underlying snapshot must be. */
      recency?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<VisibilityReport>>;

  // API discovery
  getCapabilities: () => Promise<APIResponse<CapabilitiesResponse>>;

  // Specs endpoint — serves all loaded specs for runner discovery
  getSpecs: (context?: HandlerContext) => Promise<APIResponse<Record<string, unknown>>>;

  // Heartbeat (app health detection)
  receiveHeartbeat: () => Promise<APIResponse<{ received: boolean }>>;

  // Element event log
  getElementHistory: (
    elementId: string,
    options?: ElementHistoryOptions,
    context?: HandlerContext
  ) => Promise<APIResponse<unknown[]>>;

  // Screenshot endpoints — removed in Phase 2 of the UI Bridge Vision
  // Pipeline (2026-05-13). The `/control/screenshot`,
  // `/control/annotated-screenshot`, `/control/element-screenshot`,
  // `/control/capture-element-images`, `/control/get-element-images` and
  // `/control/diagnose-stuck-screen` routes are superseded by
  // `/vision/{capture,annotate,diff,raw,cache,health}` declared above
  // (handlers prefixed `vision*`). The runner answers those routes directly;
  // the SDK keeps stubs for type-completeness. The media discovery and
  // analysis routes removed in the same phase have no successor: image facts
  // arrive on `find`'s media rows.

  /**
   * The change buffer's entries recorded at or after `since`, the newest `limit`
   * of them (default 100), left in the buffer; `omitted` counts the older ones
   * `limit` left out. Refused while the buffer is not enabled.
   */
  getChangesSince: (
    params?: {
      since?: number;
      limit?: number;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<{ events: BufferEntry[]; count: number; omitted: number }>>;

  /** Tear down internal subscriptions and observers to prevent resource leaks. */
  destroy?: () => void;

  /**
   * Tier 3.1 — Wait for an element matching a structured selector to satisfy
   * a given condition (present / visible / clickable / text-matches).
   *
   * Implemented via registry polling so it works with both DOM and native elements.
   */
  waitForElementByCondition: (
    request: WaitForElementByConditionRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<WaitForElementByConditionResponse>>;

  /**
   * Testing-friendliness — Wait for an SPA route change with optional
   * from/to matching. Returns a timeout shape (reason: 'timeout') when no
   * matching navigation occurs before `timeoutMs`.
   */
  waitForRouteChange: (
    request?: WaitForRouteChangeRequest,
    context?: HandlerContext
  ) => Promise<
    APIResponse<
      WaitForRouteChangeResponse | { reason: 'timeout'; lastKnownRoute?: string; elapsedMs: number }
    >
  >;

  /**
   * Testing-friendliness — Wait for an element matching `predicate` to be
   * registered (or visible / have layout, per `requirement`). Polls the
   * in-memory registry; falls back to `document.querySelector` when
   * `predicate.selector` is given.
   */
  waitForElementRegistered: (
    request: WaitForElementRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<WaitForElementSuccessResponse | WaitForElementTimeoutResponse>>;

  /**
   * Tier 3.2 — Execute a heterogeneous sequence of element actions, component
   * actions, waits, and snapshots in one round-trip
   * (`../control/control-batch.ts`). A batch with a failed or skipped step
   * answers `success: false`, its full {@link ControlBatchResponse} kept under
   * `data`.
   */
  controlBatch: (
    request: ControlBatchRequest,
    context?: HandlerContext
  ) => Promise<APIResponse<ControlBatchResponse>>;

  // App-agnostic convenience endpoints
  clickByText: (
    request: {
      text: string;
      tag?: string;
      exact?: boolean;
      /**
       * Where to click, in CSS px from the matched element's border-box
       * top-left; its centre when unset (the verb table's `position`).
       */
      position?: { x: number; y: number };
      /** Target a runner pop-out window discoverable via `listWindows()`; omit → main window. Read from the body. */
      windowLabel?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<{ clicked: boolean; element?: unknown; actuation?: ActionActuation }>>;

  clickBySelector: (
    request: {
      selector: string;
      index?: number;
      /**
       * Where to click, in CSS px from the matched element's border-box
       * top-left; its centre when unset (the verb table's `position`).
       */
      position?: { x: number; y: number };
      /** Target a runner pop-out window discoverable via `listWindows()`; omit → main window. Read from the body. */
      windowLabel?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<{ clicked: boolean; element?: unknown; actuation?: ActionActuation }>>;

  typeInto: (
    request: {
      selector?: string;
      label?: string;
      text: string;
      clear?: boolean;
      /** Target a runner pop-out window discoverable via `listWindows()`; omit → main window. Read from the body. */
      windowLabel?: string;
    },
    context?: HandlerContext
  ) => Promise<APIResponse<{ typed: boolean; element?: unknown }>>;

  readValue: (
    request: {
      selector: string;
      index?: number;
      /**
       * Return EVERY matching element's value in `values[]` instead of just the
       * addressed one. Mutually exclusive with `index` — passing both is a
       * 400, never a silent pick. (Was accepted and silently dropped before.)
       */
      all?: boolean;
      /** Target a runner pop-out window discoverable via `listWindows()`; omit → main window. Read from the body. */
      windowLabel?: string;
    },
    context?: HandlerContext
  ) => Promise<
    APIResponse<{
      value: string | null;
      length: number;
      /** Matches for the selector, reported whether or not `all` was set. */
      totalMatches: number;
      /** Every match, in document order. Present iff `all: true`. */
      values?: Array<{ index: number; value: string | null; length: number }>;
    }>
  >;

  /**
   * Dispatch a key sequence at the DOCUMENT level rather than at an element.
   *
   * The element-scoped `sendKeys` action only reaches elements that advertise
   * it, so behavior implemented as a global `document.addEventListener(
   * 'keydown', …)` — Escape-to-close on dropdowns/modals/command palettes —
   * was unreachable and could regress silently.
   */
  sendKeysToPage: (
    request: {
      /**
       * `"Escape"` / `"ctrl+Enter"` (ONE key), an array of such strings, or the
       * explicit `[{ key, modifiers? }]` descriptor form. A bare string is never
       * re-read as a character sequence — use `typeInto` to type text.
       */
      keys: string | string[] | Array<{ key: string; modifiers?: Record<string, boolean> }>;
      /** Dispatch node. Default `document`. An unknown value is a 400, not a fallback. */
      target?: 'document' | 'body' | 'window' | 'activeElement';
      /** Milliseconds between keys. */
      delay?: number;
      /** Target a runner pop-out window discoverable via `listWindows()`; omit → main window. Read from the body. */
      windowLabel?: string;
    },
    context?: HandlerContext
  ) => Promise<
    APIResponse<{
      dispatched: number;
      target: string;
      keys: string[];
      outcomes: Array<{ key: string; defaultPrevented: boolean }>;
    }>
  >;

  findByText: (
    request: { text: string; tag?: string; exact?: boolean; windowLabel?: string },
    context?: HandlerContext
  ) => Promise<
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
  >;

  // Diagnostics endpoint
  getDiagnostics: (context?: HandlerContext) => Promise<APIResponse<SdkDiagnostics>>;
  // The error-code catalog. It ships with the SDK, so every handler set
  // answers it itself, with no page involved.
  getDiagnosticsCatalog: (
    context?: HandlerContext
  ) => Promise<APIResponse<{ codes: DiagnosticCatalogEntry[]; count: number }>>;
  getDiagnosticCode: (
    code: string,
    context?: HandlerContext
  ) => Promise<APIResponse<DiagnosticCatalogEntry>>;

  // Navigation adapter endpoints (`../react/navigation-commands.ts`)
  getRoutes: (context?: HandlerContext) => Promise<APIResponse<RoutesAnswer>>;
  navigateByAdapter: (
    request: { page: string },
    context?: HandlerContext
  ) => Promise<APIResponse<NavigatedAnswer>>;
}

/**
 * Push-based DOM change event.
 *
 * Batched subtree-change events emitted by the ChangeObserver and relayed
 * through the CommandRelay. Inspired by folk-js/allio's SubtreeChanged event.
 */
export interface DOMChangeEvent {
  type: 'subtreeChanged';
  timestamp: number;
  added: string[];
  removed: string[];
  modified: string[];
}

/**
 * Endpoint description for API discovery
 */
export interface EndpointInfo {
  method: string;
  path: string;
  description: string;
  queryParams?: Record<string, string>;
}

/**
 * Category of related endpoints
 */
export interface EndpointCategory {
  description: string;
  endpoints: EndpointInfo[];
}

/**
 * Response from the /capabilities endpoint
 */
export interface CapabilitiesResponse {
  version: string;
  categories: Record<string, EndpointCategory>;
}

/**
 * Selector criteria for waitForElementByCondition.
 * All provided fields are ANDed together (case-insensitive substring match).
 */
export interface ElementConditionSelector {
  /** Match by element id (exact or substring) */
  id?: string;
  /** Match by title attribute (substring) */
  title?: string;
  /** Match by aria-label attribute (substring) */
  aria_label?: string;
  /** Match by visible text / label (substring) */
  text?: string;
  /** Match by element type (e.g. "button", "input") */
  type?: string;
}

/**
 * Request body for POST /ai/wait-for-element (Tier 3.1)
 */
export interface WaitForElementByConditionRequest {
  /** Selector criteria — all provided fields must match */
  selector: ElementConditionSelector;
  /** Max wait in ms (default 5000, capped at 60000) */
  timeout_ms?: number;
  /** Condition to check on each poll */
  condition?: 'present' | 'visible' | 'clickable' | 'text-matches';
  /** Substring to match when condition is "text-matches" (case-insensitive) */
  text_match?: string;
}

/**
 * Response body for POST /ai/wait-for-element (Tier 3.1)
 */
export interface WaitForElementByConditionResponse {
  /** Whether the condition was satisfied before timeout */
  matched: boolean;
  /** The matched element (present when matched is true) */
  element?: unknown;
  /** How long we actually waited in ms */
  waited_ms: number;
  /**
   * Set when a `visible` wait timed out and some row its selector matched on
   * the last poll could not be measured: whether it is visible is not known.
   * Absent on any other timeout.
   */
  reason?: 'unmeasured';
  /** The unknown's code, beside `reason: 'unmeasured'`. */
  code?: 'hit_test_unmeasurable';
}

/**
 * Request body for POST /ai/wait-for-route-change.
 *
 * Blocks until the SPA route changes. Optionally filters by the prior
 * route (`fromRoute`) and/or the new route (`toRoute` with `matchMode`).
 * When a matching route change happened between the request arriving and
 * the subscription being set, the handler resolves immediately with
 * `elapsedMs: 0` by scanning the always-on recent-route-change buffer.
 */
export interface WaitForRouteChangeRequest {
  /** Only fire when the prior route equals this exact string. */
  fromRoute?: string;
  /** Only fire when the new route matches this (per `matchMode`). */
  toRoute?: string;
  /** How to compare `toRoute` against the new route. Default: `"exact"`. */
  matchMode?: 'exact' | 'prefix' | 'regex';
  /** Max wait in ms. Default 5000, clamped to [100, 60000]. */
  timeoutMs?: number;
}

/**
 * Response body for POST /ai/wait-for-route-change (success case).
 */
export interface WaitForRouteChangeResponse {
  from: string;
  to: string;
  elapsedMs: number;
}

/**
 * Selector predicate for POST /ai/wait-for-element.
 *
 * The id / label / testId fields provided are ANDed (see `selector` for how it
 * combines). At least one field must hold non-whitespace text: an empty
 * predicate is refused with `UB-VALIDATION-ERROR` (by the server handler, and
 * by the relay before any tab is consulted; the browser dispatcher itself
 * throws) rather than answered with whichever element registered first.
 */
export interface WaitForElementPredicate {
  /** Match by element id (exact). */
  id?: string;
  /** Match by label / accessible name (case-insensitive substring). */
  label?: string;
  /** Match by data-testid attribute (exact). */
  testId?: string;
  /**
   * CSS selector. Alone, it must match a registered element's own node
   * (never an arbitrary registered element), and otherwise falls back to
   * document.querySelector for an element that is not in the registry.
   * Beside id / label / testId it is only that fallback lookup. An invalid
   * selector matches nothing, so the wait times out.
   */
  selector?: string;
}

/**
 * Request body for POST /ai/wait-for-element.
 *
 * Polls the in-memory registry for an element matching `predicate`. When
 * `selector` is supplied, falls back to `document.querySelector` once per
 * poll so the wait also covers elements that aren't SDK-registered.
 */
export interface WaitForElementRequest {
  predicate: WaitForElementPredicate;
  /**
   * Additional requirement on the matched element.
   * - `"registered"` (default): element exists in the registry.
   * - `"visible"`: element exists AND is visible per snapshot rules.
   * - `"has-layout"`: element exists AND `layout.width > 0 && layout.height > 0`.
   */
  requirement?: 'registered' | 'visible' | 'has-layout';
  /** Poll interval in ms. Default 100, clamped to [50, 1000]. */
  pollMs?: number;
  /** Max wait in ms. Default 5000, clamped to [100, 60000]. */
  timeoutMs?: number;
}

/**
 * Response body for POST /ai/wait-for-element (success case).
 */
export interface WaitForElementSuccessResponse {
  element: {
    id: string;
    label?: string;
    type?: string;
    [key: string]: unknown;
  };
  elapsedMs: number;
}

// The `controlBatch` contract (`POST /control/batch-execute`) has ONE
// definition, shared by the in-page dispatcher and the in-process handler.
export type {
  ControlBatchActionStep,
  ControlBatchComponentActionStep,
  ControlBatchRequest,
  ControlBatchResponse,
  ControlBatchSnapshotStep,
  ControlBatchStep,
  ControlBatchStepResult,
  ControlBatchWaitStep,
} from '../control/control-batch';
/**
 * Route definition.
 *
 * The HTTP adapters (`server/nextjs.ts`, `server/express.ts`,
 * `server/standalone.ts`) call the handler POSITIONALLY:
 *
 *   handler(...urlParams, payload?, context)
 *
 * where `payload` is the parsed body (when `bodyRequired`) or the query object
 * (when `queryRequired`), and `context` is the `HandlerContext` carrying the
 * caller identity the consumer's auth gate verified (`X-Caller-User-Id`). The
 * flags must therefore match the handler's own parameter list exactly: a
 * missing flag lets the context slide into the request slot (the relay then
 * loses its per-user ownership check and dispatches to the primary tab), and a
 * stray one puts caller-controlled data in the context slot. The ratchet in
 * `server/route-argument-alignment.test.ts` derives both from
 * `UIBridgeServerHandlers` and fails on any mismatch.
 */
export interface RouteDefinition {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  path: string;
  handler: string; // Key in UIBridgeServerHandlers
  params?: readonly string[]; // URL params to extract, in handler-argument order
  /** The handler takes the request body as its argument after the URL params. */
  bodyRequired?: boolean;
  /**
   * GET only: the handler takes the query object (possibly empty) as its
   * argument after the URL params. Without it the adapters pass no query at
   * all, so a query string can never reach the context slot.
   */
  queryRequired?: boolean;
  /**
   * With `queryRequired`: the handler takes the context BEFORE the query,
   * `(...urlParams, context, query)`. For a handler whose context slot
   * predates its query, so that an existing `(id, context)` caller keeps its
   * meaning: `getElementState(id, context?, query?)`.
   */
  queryAfterContext?: boolean;
  /**
   * With `queryRequired`: the query keys this route's handler reads as a
   * number or a boolean, and as which (`../core/query-values.ts`). A query
   * value is a string on the wire, so every adapter reads these keys typed
   * before the handler runs (`typedRouteQuery` in `reserved-caller.ts`), and
   * answers 400 `INVALID_REQUEST`, naming the key, for a value that does not
   * parse. Declared per route, not per key name: `/ai/diff` reads `since` as
   * a snapshot id, where the capture reads below read it as a timestamp.
   */
  queryTypes?: QueryTypes;
}

/**
 * All UI Bridge routes
 */
export const UI_BRIDGE_ROUTES: RouteDefinition[] = [
  // Render log
  {
    method: 'GET',
    path: '/render-log',
    handler: 'getRenderLog',
    queryRequired: true,
    queryTypes: RENDER_LOG_QUERY_TYPES,
  },
  {
    method: 'GET',
    path: '/control/render-log',
    handler: 'getRenderLog',
    queryRequired: true,
    queryTypes: RENDER_LOG_QUERY_TYPES,
  }, // Alias under /control/
  { method: 'DELETE', path: '/render-log', handler: 'clearRenderLog' },
  { method: 'POST', path: '/render-log/snapshot', handler: 'captureSnapshot' },
  { method: 'GET', path: '/render-log/path', handler: 'getRenderLogPath' },

  // Control - Elements
  { method: 'GET', path: '/control/elements', handler: 'getElements', queryRequired: true },
  // Discover the runner process's own webview windows (main + pop-outs) so
  // callers can resolve a `windowLabel` target. Runner-owned; promoted out of
  // the runner_only_baseline allow-list once the SDK declared it here (plan
  // 2026-06-07-multi-window-sdk-automation, Phase 2).
  { method: 'GET', path: '/control/runner-windows', handler: 'listWindows' },
  {
    method: 'GET',
    path: '/control/element/:id',
    handler: 'getElement',
    params: ['id'],
    queryRequired: true,
  },
  {
    method: 'GET',
    path: '/control/element/:id/state',
    handler: 'getElementState',
    params: ['id'],
    queryRequired: true,
    queryAfterContext: true,
  },
  {
    method: 'GET',
    path: '/control/element/:id/react-state',
    handler: 'getElementReactState',
    params: ['id'],
  },
  // Structural capture for the `matches_isolated_render` vision assertion
  // (plan 2026-11-13-ui-bridge-matches-isolated-render-assertion, Phase 2).
  // Answers a `ComponentCapture` (control/component-capture.ts).
  {
    method: 'GET',
    path: '/control/element/:id/capture',
    handler: 'getElementCapture',
    params: ['id'],
    queryRequired: true,
  },
  {
    method: 'POST',
    path: '/control/element/:id/action',
    handler: 'executeElementAction',
    params: ['id'],
    bodyRequired: true,
  },
  // Phase 2.1 (plan 2026-05-03) — assert an element predicate. Returns
  // 200 + passed:true on success, 422 + passed:false on timeout.
  {
    method: 'POST',
    path: '/control/element/:id/expect',
    handler: 'expectElement',
    params: ['id'],
    bodyRequired: true,
  },
  // Phase 4.1 (plan 2026-05-03) — spawn a real Chromium tab via
  // `@qontinui/ui-bridge-headless`. Gated behind `enableHeadlessSpawn`
  // / `ENABLE_HEADLESS_SPAWN=1`; returns 503 when disabled or the
  // optional peer dependency is absent.
  {
    method: 'POST',
    path: '/control/sdk/spawn-headless',
    handler: 'spawnHeadless',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/control/elements/rank',
    handler: 'rankElements',
    bodyRequired: true,
  },

  // Control - Components
  { method: 'GET', path: '/control/components', handler: 'getComponents', queryRequired: true },
  {
    method: 'GET',
    path: '/control/component/:id',
    handler: 'getComponent',
    params: ['id'],
    queryRequired: true,
  },
  {
    method: 'GET',
    path: '/control/component/:id/state',
    handler: 'getComponentState',
    params: ['id'],
  },
  // Structural capture for `matches_isolated_render`: rooted at the nearest
  // common DOM ancestor of the component's mounted `elementIds`. A component
  // with none mounted is a typed `component_capture_refused` refusal.
  {
    method: 'GET',
    path: '/control/component/:id/capture',
    handler: 'getComponentCapture',
    params: ['id'],
    queryRequired: true,
  },
  {
    method: 'POST',
    path: '/control/component/:id/action/:actionId',
    handler: 'invokeComponentAction',
    params: ['id', 'actionId'],
    bodyRequired: true,
  },
  // D3 Effect Calculus (Phase 6 of plan
  // `2026-09-04-effect-calculus-joins-the-component-action-registry`) — ask
  // the twin what this action WOULD do, without invoking it. Deliberately the
  // invocation path plus a `/predict` tail rather than a route of its own, so
  // it inherits the `:actionId` template already published on every component
  // (`core/registry.ts` `actionInvocationPath`, `server/handlers.ts`
  // `annotateComponentWithInvocationPaths`): a caller that can build the
  // invocation URL can build this one by appending eight characters.
  //
  // POST, not GET, for two reasons that both matter: the prediction is a
  // function of the params the caller intends to invoke WITH (a signature may
  // predict different deltas per param bag), and a param bag does not belong
  // in a query string. `bodyRequired` is what makes every adapter actually
  // PASS that body — without it the Express/Next.js adapters treat a POST as
  // a context-only handler and the params are silently unreachable over HTTP
  // while still working in unit tests (the bug `/control/visibility` records
  // just above).
  {
    method: 'POST',
    path: '/control/component/:id/action/:actionId/predict',
    handler: 'predictComponentAction',
    params: ['id', 'actionId'],
    bodyRequired: true,
  },

  // Find (formerly Discovery)
  { method: 'POST', path: '/control/find', handler: 'find', bodyRequired: true },
  {
    method: 'POST',
    path: '/control/discover',
    handler: 'discover',
    bodyRequired: true,
  }, // @deprecated Use /control/find
  { method: 'GET', path: '/control/snapshot', handler: 'getControlSnapshot', queryRequired: true },
  // Phase 1.3 (plan 2026-05-03) — flat digest synthesized from snapshot +
  // console-errors + idle-status. One call instead of five.
  { method: 'GET', path: '/control/state-summary', handler: 'getStateSummary' },

  // Page health diagnostics — runs the spatial-coverage / layout / text-
  // signal heuristics defined in `./page-health.ts` and answers an
  // `Observation<PageHealthValue>` (producer `sdk/page-health`). The report
  // inside `value` has the runner's `/control/page-health` shape so the
  // page-health skill (.claude/skills/page-health/SKILL.md) reads the same
  // payload regardless of transport. POST (matches runner) — body reserved
  // for future per-check toggles (currently ignored).
  { method: 'POST', path: '/control/page-health', handler: 'pageHealth' },

  // Occlusion sweep. POST so the filter knobs (`minRatio`,
  // `includeExpected`) ride in a body rather than a query string, matching
  // page-health's shape.
  // `bodyRequired` is what makes the adapter PASS the body. Without it the
  // Next.js/express adapters treat a POST as a context-only handler and
  // invoke `visibility()` with no arguments, so every knob below —
  // `minRatio`, `includeExpected`, `recency` — is silently unreachable
  // over HTTP while remaining fully functional in unit tests.
  { method: 'POST', path: '/control/visibility', handler: 'visibility', bodyRequired: true },

  // Workflows
  { method: 'GET', path: '/control/workflows', handler: 'getWorkflows', queryRequired: true },
  {
    method: 'POST',
    path: '/control/workflow/:id/run',
    handler: 'runWorkflow',
    params: ['id'],
    bodyRequired: true,
  },
  {
    method: 'GET',
    path: '/control/workflow/:runId/status',
    handler: 'getWorkflowStatus',
    params: ['runId'],
  },

  // Element event log
  {
    method: 'GET',
    path: '/debug/element-history/:id',
    handler: 'getElementHistory',
    params: ['id'],
    queryRequired: true,
  },

  // Debug
  {
    method: 'GET',
    path: '/debug/action-history',
    handler: 'getActionHistory',
    queryRequired: true,
  },
  // D3 Effect Calculus (Phase 2) — read-only recent predict-then-verify cycles.
  { method: 'GET', path: '/effects/recent', handler: 'getRecentEffects', queryRequired: true },
  { method: 'GET', path: '/debug/metrics', handler: 'getMetrics' },
  { method: 'POST', path: '/debug/highlight/:id', handler: 'highlightElement', params: ['id'] },
  { method: 'GET', path: '/debug/element-tree', handler: 'getElementTree' },
  {
    method: 'GET',
    path: '/control/console-errors',
    handler: 'getConsoleErrors',
    queryRequired: true,
    queryTypes: CONSOLE_ERRORS_QUERY_TYPES,
  },
  { method: 'POST', path: '/control/console-errors/clear', handler: 'clearConsoleErrors' },

  // AI-native endpoints
  { method: 'POST', path: '/ai/search', handler: 'aiSearch', bodyRequired: true },
  { method: 'POST', path: '/ai/find', handler: 'aiFind', bodyRequired: true },
  { method: 'POST', path: '/ai/execute', handler: 'aiExecute', bodyRequired: true },
  { method: 'POST', path: '/ai/assert', handler: 'aiAssert', bodyRequired: true },
  { method: 'POST', path: '/ai/assert/batch', handler: 'aiAssertBatch', bodyRequired: true },
  { method: 'GET', path: '/ai/snapshot', handler: 'getSemanticSnapshot', queryRequired: true },
  { method: 'GET', path: '/ai/diff', handler: 'getSemanticDiff', queryRequired: true },
  { method: 'GET', path: '/ai/summary', handler: 'getPageSummary' },
  { method: 'GET', path: '/ai/analyze', handler: 'getScreenAnalysis' },
  { method: 'POST', path: '/ai/semantic-search', handler: 'aiSemanticSearch', bodyRequired: true },

  // Change tracking
  {
    method: 'POST',
    path: '/ai/execute-with-diff',
    handler: 'executeWithDiff',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/ai/wait-for-change',
    handler: 'waitForChange',
    bodyRequired: true,
  },
  { method: 'GET', path: '/ai/categorize-last-diff', handler: 'categorizeLastDiff' },
  { method: 'POST', path: '/ai/scoped-diff', handler: 'getScopedDiff', bodyRequired: true },
  {
    method: 'POST',
    path: '/ai/summarize-diff',
    handler: 'summarizeDiff',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/ai/structured-changes',
    handler: 'analyzeStructuredChanges',
    bodyRequired: true,
  },

  // Change buffer
  { method: 'POST', path: '/ai/change-buffer/enable', handler: 'enableChangeBuffer' },
  { method: 'POST', path: '/ai/change-buffer/disable', handler: 'disableChangeBuffer' },
  { method: 'POST', path: '/ai/change-buffer/drain', handler: 'drainChangeBuffer' },
  { method: 'GET', path: '/ai/change-buffer/size', handler: 'getChangeBufferSize' },

  // Snapshot bookmarks (static routes before parameterized).
  //
  // The list/save endpoints use the plural `/ai/bookmarks` while the
  // per-resource endpoints historically used the singular `/ai/bookmark/:name`.
  // The plural variants are aliased to the same handlers so callers reading
  // the canonical reference (which uses plural throughout) don't hit 404s
  // when paths drift in their head.
  { method: 'POST', path: '/ai/bookmarks', handler: 'saveBookmark', bodyRequired: true },
  { method: 'GET', path: '/ai/bookmarks', handler: 'listBookmarks' },
  { method: 'GET', path: '/ai/bookmark/:name', handler: 'getBookmark', params: ['name'] },
  { method: 'GET', path: '/ai/bookmarks/:name', handler: 'getBookmark', params: ['name'] },
  {
    method: 'DELETE',
    path: '/ai/bookmark/:name',
    handler: 'deleteBookmark',
    params: ['name'],
  },
  {
    method: 'DELETE',
    path: '/ai/bookmarks/:name',
    handler: 'deleteBookmark',
    params: ['name'],
  },
  {
    method: 'GET',
    path: '/ai/bookmark/:name/diff',
    handler: 'diffFromBookmark',
    params: ['name'],
  },
  {
    method: 'GET',
    path: '/ai/bookmarks/:name/diff',
    handler: 'diffFromBookmark',
    params: ['name'],
  },

  // State management (static routes before parameterized)
  { method: 'GET', path: '/control/states', handler: 'getStates' },
  { method: 'GET', path: '/control/states/active', handler: 'getActiveStates' },
  { method: 'GET', path: '/control/states/snapshot', handler: 'getStateSnapshot' },
  { method: 'POST', path: '/control/states/find-path', handler: 'findPath', bodyRequired: true },
  { method: 'POST', path: '/control/states/navigate', handler: 'navigateTo', bodyRequired: true },
  { method: 'GET', path: '/control/state/:id', handler: 'getState', params: ['id'] },
  { method: 'POST', path: '/control/state/:id/activate', handler: 'activateState', params: ['id'] },
  {
    method: 'POST',
    path: '/control/state/:id/deactivate',
    handler: 'deactivateState',
    params: ['id'],
  },
  { method: 'GET', path: '/control/state-groups', handler: 'getStateGroups' },
  {
    method: 'POST',
    path: '/control/state-group/:id/activate',
    handler: 'activateStateGroup',
    params: ['id'],
  },
  {
    method: 'POST',
    path: '/control/state-group/:id/deactivate',
    handler: 'deactivateStateGroup',
    params: ['id'],
  },
  { method: 'GET', path: '/control/transitions', handler: 'getTransitions' },
  {
    method: 'GET',
    path: '/control/transition/:id/can-execute',
    handler: 'canExecuteTransition',
    params: ['id'],
  },
  {
    method: 'POST',
    path: '/control/transition/:id/execute',
    handler: 'executeTransition',
    params: ['id'],
  },

  // Intent endpoints
  { method: 'GET', path: '/ai/intents', handler: 'listIntents' },
  { method: 'POST', path: '/ai/intents/execute', handler: 'executeIntent', bodyRequired: true },
  { method: 'POST', path: '/ai/intents/find', handler: 'findIntent', bodyRequired: true },
  { method: 'POST', path: '/ai/intents/register', handler: 'registerIntent', bodyRequired: true },
  {
    method: 'POST',
    path: '/ai/intents/execute-from-query',
    handler: 'executeIntentFromQuery',
    bodyRequired: true,
  },

  // Recovery endpoints
  {
    method: 'POST',
    path: '/ai/recovery/attempt',
    handler: 'attemptRecovery',
    bodyRequired: true,
  },

  // Cross-app analysis endpoints
  { method: 'GET', path: '/ai/analyze/data', handler: 'analyzePageData' },
  { method: 'GET', path: '/ai/analyze/regions', handler: 'analyzePageRegions' },
  { method: 'GET', path: '/ai/analyze/structured-data', handler: 'analyzeStructuredData' },
  {
    method: 'POST',
    path: '/ai/analyze/cross-app-compare',
    handler: 'crossAppCompare',
    bodyRequired: true,
  },

  // Page navigation
  { method: 'POST', path: '/control/page/refresh', handler: 'pageRefresh' },
  { method: 'POST', path: '/control/page/navigate', handler: 'pageNavigate', bodyRequired: true },
  { method: 'POST', path: '/control/page/back', handler: 'pageGoBack' },
  { method: 'POST', path: '/control/page/forward', handler: 'pageGoForward' },
  { method: 'POST', path: '/control/page/evaluate', handler: 'pageEvaluate', bodyRequired: true },
  { method: 'POST', path: '/control/page/scroll', handler: 'pageScroll', bodyRequired: true },

  // In-situ asset override (plan 2026-10-13-image-generation-and-visual-judgment,
  // Phase 18). A DEV CONTROL: it answers only in a realm that opted in
  // (`core/dev-controls.ts` — the injected runtime, or an app passing
  // `features.devControls` on a dev build), and `capability_unavailable_in_build`
  // everywhere else. GET lists what is still overridden, so a caller can prove
  // the page ended restored.
  { method: 'GET', path: '/control/media/override', handler: 'mediaOverrideList' },
  {
    method: 'POST',
    path: '/control/media/override',
    handler: 'mediaOverride',
    bodyRequired: true,
  },
  {
    method: 'DELETE',
    path: '/control/media/override',
    handler: 'mediaOverrideRestore',
    bodyRequired: true,
  },
  // Text visibility (same plan, Phase 16): frame B of a text-over-image
  // measurement is captured with every glyph transparent. A DEV CONTROL under
  // the same gate; `{hidden: false}` restores exactly, and a TTL restores by
  // itself if the caller dies between the two frames.
  {
    method: 'POST',
    path: '/control/text-visibility',
    handler: 'textVisibility',
    bodyRequired: true,
  },

  // Clipboard (relay to browser for gesture-based access)
  {
    method: 'POST',
    path: '/control/clipboard/write',
    handler: 'clipboardWrite',
    bodyRequired: true,
  },
  { method: 'GET', path: '/control/clipboard/read', handler: 'clipboardRead' },

  // Annotations (static routes before parameterized)
  { method: 'GET', path: '/annotations', handler: 'getAnnotations' },
  { method: 'GET', path: '/annotations/export', handler: 'exportAnnotations' },
  { method: 'GET', path: '/annotations/coverage', handler: 'getAnnotationCoverage' },
  { method: 'POST', path: '/annotations/import', handler: 'importAnnotations', bodyRequired: true },
  { method: 'GET', path: '/annotations/:id', handler: 'getAnnotation', params: ['id'] },
  {
    method: 'PUT',
    path: '/annotations/:id',
    handler: 'setAnnotation',
    params: ['id'],
    bodyRequired: true,
  },
  { method: 'DELETE', path: '/annotations/:id', handler: 'deleteAnnotation', params: ['id'] },

  // Performance diagnostics
  { method: 'GET', path: '/control/performance-entries', handler: 'getPerformanceEntries' },
  {
    method: 'POST',
    path: '/control/performance-entries/clear',
    handler: 'clearPerformanceEntries',
  },
  {
    method: 'GET',
    path: '/control/browser-events',
    handler: 'getBrowserEvents',
    queryRequired: true,
    queryTypes: BROWSER_EVENTS_QUERY_TYPES,
  },
  {
    method: 'GET',
    path: '/control/timeline',
    handler: 'getTimeline',
    queryRequired: true,
    queryTypes: EVENT_WINDOW_QUERY_TYPES,
  },
  { method: 'GET', path: '/control/health', handler: 'getHealthReport', queryRequired: true },
  {
    method: 'GET',
    path: '/control/network-chains',
    handler: 'getNetworkChains',
    queryRequired: true,
    queryTypes: NETWORK_QUERY_TYPES,
  },
  {
    method: 'POST',
    path: '/control/error-sessions/start',
    handler: 'startErrorSession',
    bodyRequired: true,
  },
  { method: 'POST', path: '/control/error-sessions/end', handler: 'endErrorSession' },
  { method: 'GET', path: '/control/error-sessions', handler: 'getErrorSessions' },
  {
    method: 'POST',
    path: '/control/error-baselines/capture',
    handler: 'captureErrorBaseline',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/control/error-baselines/compare',
    handler: 'compareErrorBaseline',
    bodyRequired: true,
  },
  {
    method: 'GET',
    path: '/control/error-snapshots',
    handler: 'getErrorSnapshots',
    queryRequired: true,
    queryTypes: ERROR_SNAPSHOTS_QUERY_TYPES,
  },
  { method: 'GET', path: '/control/error-report', handler: 'getErrorReport' },

  // Design review
  {
    method: 'GET',
    path: '/design/element/:id/styles',
    handler: 'getElementStyles',
    params: ['id'],
  },
  {
    method: 'POST',
    path: '/design/element/:id/state-styles',
    handler: 'getElementStateStyles',
    params: ['id'],
    bodyRequired: true,
  },
  { method: 'POST', path: '/design/snapshot', handler: 'getDesignSnapshot', bodyRequired: true },
  {
    method: 'POST',
    path: '/design/responsive',
    handler: 'getResponsiveSnapshots',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/control/viewport-constraints',
    handler: 'setViewportConstraints',
    bodyRequired: true,
  },
  { method: 'POST', path: '/design/audit', handler: 'runDesignAudit', bodyRequired: true },
  {
    method: 'POST',
    path: '/design/style-guide/load',
    handler: 'loadStyleGuide',
    bodyRequired: true,
  },
  { method: 'GET', path: '/design/style-guide', handler: 'getStyleGuide' },
  { method: 'DELETE', path: '/design/style-guide', handler: 'clearStyleGuide' },
  {
    method: 'POST',
    path: '/design/style-guide/infer',
    handler: 'inferStyleGuide',
    bodyRequired: true,
  },
  { method: 'POST', path: '/design/tokens/drift', handler: 'diffDesignTokens', bodyRequired: true },
  { method: 'POST', path: '/design/compare', handler: 'compareDesigns', bodyRequired: true },
  {
    method: 'POST',
    path: '/design/style-fingerprint',
    handler: 'styleFingerprint',
    bodyRequired: true,
  },

  // Quality evaluation
  { method: 'POST', path: '/design/evaluate', handler: 'evaluateQuality', bodyRequired: true },
  { method: 'GET', path: '/design/evaluate/contexts', handler: 'getQualityContexts' },
  {
    method: 'POST',
    path: '/design/evaluate/baseline',
    handler: 'saveBaseline',
    bodyRequired: true,
  },
  { method: 'POST', path: '/design/evaluate/diff', handler: 'diffBaseline', bodyRequired: true },

  // Form state awareness
  { method: 'GET', path: '/control/forms', handler: 'getForms' },
  { method: 'POST', path: '/control/fill', handler: 'fillForm', bodyRequired: true },
  { method: 'POST', path: '/control/forms/snapshot', handler: 'snapshotForms' },
  {
    method: 'POST',
    path: '/control/forms/diff',
    handler: 'diffForms',
    bodyRequired: true,
  },

  // Clipboard
  { method: 'GET', path: '/control/clipboard', handler: 'getClipboard' },
  { method: 'POST', path: '/control/clipboard', handler: 'setClipboard', bodyRequired: true },

  // Network request monitoring (static routes before parameterized)
  {
    method: 'GET',
    path: '/control/network-requests',
    handler: 'getNetworkRequests',
    queryRequired: true,
    // `status` is not typed here: the direct transport reads it as a
    // lifecycle name (`failed`, `in-flight`, …), the in-page relay sink as an
    // HTTP status code, which that sink types itself.
    queryTypes: NETWORK_QUERY_TYPES,
  },
  {
    method: 'GET',
    path: '/control/network-requests/in-flight',
    handler: 'getNetworkRequestsInFlight',
  },
  {
    method: 'POST',
    path: '/control/network-requests/wait',
    handler: 'waitForNetworkRequest',
    bodyRequired: true,
  },
  {
    method: 'GET',
    path: '/control/network-request/:id',
    handler: 'getNetworkRequest',
    params: ['id'],
  },

  // Idle detection (static routes before parameterized).
  //
  // `/ai/idle-status` is a **byte-identical alias** of `/control/idle-status`
  // — same handler key, same payload. The `/control/*` form is canonical
  // (matches the `/control/*` family convention) and the `/ai/*` alias
  // exists so semantic-search / AI consumers can reach idle state under
  // the namespace they already query. Mirrors the runner's
  // `add_dual!(router, get, "idle-status", …)` registration at
  // `qontinui-runner/src-tauri/src/mcp/ui_bridge/errors.rs::routes`. See
  // `docs-site/docs/api/runner-features.md` for the canonicalisation rule.
  { method: 'GET', path: '/control/idle-status', handler: 'getIdleStatus' },
  { method: 'GET', path: '/ai/idle-status', handler: 'getIdleStatus' },
  { method: 'POST', path: '/control/wait-for-idle', handler: 'waitForIdle', bodyRequired: true },
  {
    method: 'POST',
    path: '/control/wait-for-targets',
    handler: 'waitForTargets',
    bodyRequired: true,
  },
  {
    method: 'GET',
    path: '/control/idle-status/:signal',
    handler: 'getIdleSignalStatus',
    params: ['signal'],
  },
  {
    method: 'POST',
    path: '/control/wait-for-idle/:signal',
    handler: 'waitForSignalIdle',
    params: ['signal'],
    bodyRequired: true,
  },

  // Undo/redo awareness
  { method: 'GET', path: '/control/undo-state', handler: 'getUndoState' },
  { method: 'POST', path: '/control/undo', handler: 'executeUndo' },
  { method: 'POST', path: '/control/redo', handler: 'executeRedo' },

  // API discovery
  { method: 'GET', path: '/capabilities', handler: 'getCapabilities' },

  // Specs
  { method: 'GET', path: '/control/specs', handler: 'getSpecs' },

  // Heartbeat
  { method: 'POST', path: '/heartbeat', handler: 'receiveHeartbeat' },

  // Vision pipeline (Phase 2, plan 2026-05-13). Replaces the legacy
  // `/control/{screenshot,annotated-screenshot,element-screenshot,
  // capture-element-images,get-element-images,diagnose-stuck-screen}`
  // routes. The runner answers these directly; the SDK exposes stubs that
  // return `runner_required` so the route table stays the single source of
  // truth.
  { method: 'POST', path: '/vision/capture', handler: 'visionCapture', bodyRequired: true },
  { method: 'POST', path: '/vision/annotate', handler: 'visionAnnotate', bodyRequired: true },
  { method: 'POST', path: '/vision/diff', handler: 'visionDiff', bodyRequired: true },
  { method: 'POST', path: '/vision/raw', handler: 'visionRaw', bodyRequired: true },
  // Phase 4 — text-bearing outputs (OCR + VLM caption).
  { method: 'POST', path: '/vision/extract', handler: 'visionExtract', bodyRequired: true },
  { method: 'POST', path: '/vision/describe', handler: 'visionDescribe', bodyRequired: true },
  // Phase 6 — declarative analyzers + assertion DSL.
  { method: 'POST', path: '/vision/analyze', handler: 'visionAnalyze', bodyRequired: true },
  { method: 'POST', path: '/vision/assert', handler: 'visionAssert', bodyRequired: true },
  { method: 'POST', path: '/vision/baseline', handler: 'visionBaseline', bodyRequired: true },
  { method: 'GET', path: '/vision/baselines', handler: 'visionBaselinesList' },
  // Frontend → runner mutation signal (Phase 6).
  {
    method: 'POST',
    path: '/vision/mutation-occurred',
    handler: 'visionMutationOccurred',
  },
  {
    method: 'GET',
    path: '/vision/cache/:sha256',
    handler: 'visionCacheStream',
    params: ['sha256'],
  },
  { method: 'GET', path: '/vision/health', handler: 'visionHealth' },

  // Change observation
  {
    method: 'GET',
    path: '/control/changes/since',
    handler: 'getChangesSince',
    queryRequired: true,
    queryTypes: EVENT_WINDOW_QUERY_TYPES,
  },

  // ── Route aliases ──────────────────────────────────────────────────
  // These map commonly expected paths to existing handlers.

  // Design review aliases under /control/ (static before parameterized)
  {
    method: 'POST',
    path: '/control/design/snapshot',
    handler: 'getDesignSnapshot',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/control/design/responsive',
    handler: 'getResponsiveSnapshots',
    bodyRequired: true,
  },
  { method: 'POST', path: '/control/design/audit', handler: 'runDesignAudit', bodyRequired: true },
  {
    method: 'GET',
    path: '/control/design/element/:id/styles',
    handler: 'getElementStyles',
    params: ['id'],
  },
  {
    method: 'POST',
    path: '/control/design/element/:id/state-styles',
    handler: 'getElementStateStyles',
    params: ['id'],
    bodyRequired: true,
  },

  // Annotation aliases under /control/ (static before parameterized)
  { method: 'GET', path: '/control/annotations', handler: 'getAnnotations' },
  {
    method: 'POST',
    path: '/control/annotation/:id',
    handler: 'setAnnotation',
    params: ['id'],
    bodyRequired: true,
  },
  { method: 'GET', path: '/control/annotations/export', handler: 'exportAnnotations' },
  { method: 'GET', path: '/control/annotations/coverage', handler: 'getAnnotationCoverage' },
  {
    method: 'POST',
    path: '/control/annotations/import',
    handler: 'importAnnotations',
    bodyRequired: true,
  },
  { method: 'GET', path: '/control/annotation/:id', handler: 'getAnnotation', params: ['id'] },
  {
    method: 'PUT',
    path: '/control/annotation/:id',
    handler: 'setAnnotation',
    params: ['id'],
    bodyRequired: true,
  },
  {
    method: 'DELETE',
    path: '/control/annotation/:id',
    handler: 'deleteAnnotation',
    params: ['id'],
  },

  // History/metrics aliases under /control/
  {
    method: 'GET',
    path: '/control/action-history',
    handler: 'getActionHistory',
    queryRequired: true,
  },
  { method: 'GET', path: '/control/history', handler: 'getActionHistory', queryRequired: true },
  { method: 'GET', path: '/control/metrics', handler: 'getMetrics' },
  { method: 'GET', path: '/control/interaction-metrics', handler: 'getMetrics' },
  {
    method: 'GET',
    path: '/control/element/:id/history',
    handler: 'getElementHistory',
    params: ['id'],
    queryRequired: true,
  },

  // Intent aliases under /control/ (static before parameterized)
  { method: 'GET', path: '/control/intents', handler: 'listIntents' },
  { method: 'POST', path: '/control/intents', handler: 'registerIntent', bodyRequired: true },
  {
    method: 'POST',
    path: '/control/intent/:name/execute',
    handler: 'executeNamedIntent',
    params: ['name'],
    bodyRequired: true,
  },
  { method: 'DELETE', path: '/control/intent/:name', handler: 'deleteIntent', params: ['name'] },

  // AI assert-batch alias (hyphenated form)
  { method: 'POST', path: '/ai/assert-batch', handler: 'aiAssertBatch', bodyRequired: true },

  // App-agnostic convenience endpoints
  {
    method: 'POST',
    path: '/control/page/click-by-text',
    handler: 'clickByText',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/control/page/click-by-selector',
    handler: 'clickBySelector',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/control/page/type-into',
    handler: 'typeInto',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/control/page/read-value',
    handler: 'readValue',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/control/page/find-by-text',
    handler: 'findByText',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/control/page/send-keys',
    handler: 'sendKeysToPage',
    bodyRequired: true,
  },

  // Tier 3.1 — registry-based element condition polling
  {
    method: 'POST',
    path: '/ai/wait-for-element-condition',
    handler: 'waitForElementByCondition',
    bodyRequired: true,
  },

  // Testing-friendliness — route-change wait
  {
    method: 'POST',
    path: '/ai/wait-for-route-change',
    handler: 'waitForRouteChange',
    bodyRequired: true,
  },
  {
    method: 'POST',
    path: '/ai/wait-for-element',
    handler: 'waitForElementRegistered',
    bodyRequired: true,
  },

  // Tier 3.2 — mixed action/componentAction/wait/snapshot batch
  {
    method: 'POST',
    path: '/control/batch-execute',
    handler: 'controlBatch',
    bodyRequired: true,
  },

  // Diagnostics
  { method: 'GET', path: '/diagnostics', handler: 'getDiagnostics' },
  // The literal `/diagnostics/catalog` stays before `/diagnostics/:code`.
  { method: 'GET', path: '/diagnostics/catalog', handler: 'getDiagnosticsCatalog' },
  {
    method: 'GET',
    path: '/diagnostics/:code',
    handler: 'getDiagnosticCode',
    params: ['code'],
  },

  // Navigation adapter
  { method: 'GET', path: '/control/page/routes', handler: 'getRoutes' },
  {
    method: 'POST',
    path: '/control/page/navigate-to',
    handler: 'navigateByAdapter',
    bodyRequired: true,
  },
];

/**
 * Canonical app-agnostic interaction relay command actions.
 *
 * These are the cross-platform "convenience" interactions (click/type/read)
 * that the server relays verbatim over the SDK command channel (SSE for web,
 * WebSocket for the runner). The *action string* here is shared by two sites:
 *
 *   1. `relay-handlers.ts` — `relayCommand('<action>', request)` queues it for
 *      the connected browser tab.
 *   2. `react/commandHandlers.ts` — the in-page `executeCommand` switch MUST
 *      have a matching `case '<action>'`, otherwise the browser answers
 *      `default: throw new Error('Unknown command action')` and the runner
 *      silently falls back to its own Tauri webview (masking the failure).
 *
 * The drift guard (`relay-handlers.contract.test.ts`) pins these six as both
 * relayed and served. It does not stop at this list: it extracts EVERY action
 * the SDK relays to a browser — from the TypeScript AST of each `queueCommand`
 * call and of the wrappers that forward to one (`relayCommand`,
 * `relayWithFallback`) — and fails on any that `executeCommand` does not
 * serve, with no exception list. So every new relayed action needs its
 * browser case, listed here or not; list an app-agnostic interaction here when it should stay pinned as
 * both relayed and served.
 */
export const INTERACTION_RELAY_COMMAND_ACTIONS = [
  'clickByText',
  'clickBySelector',
  'typeInto',
  'readValue',
  'findByText',
  'sendKeysToPage',
] as const;

/**
 * Union of the canonical interaction relay command action strings.
 */
export type InteractionRelayCommandAction = (typeof INTERACTION_RELAY_COMMAND_ACTIONS)[number];

/**
 * WebSocket message types
 */
export type WebSocketMessageType =
  | 'subscribe'
  | 'unsubscribe'
  | 'event'
  | 'snapshot'
  | 'action'
  | 'error';

/**
 * WebSocket message
 */
export interface WebSocketMessage<T = unknown> {
  type: WebSocketMessageType;
  channel?: string;
  data?: T;
  error?: string;
  timestamp: number;
}

/**
 * One element painting over another, as reported by `/control/visibility`.
 *
 * The relation is DIRECTED: `occludedBy` is on top, `element` is hidden.
 * That direction is the whole value — "these two boxes intersect" does not
 * tell you which one the user can actually read.
 */
export interface VisibilityOcclusionEntry {
  /** Registry id of the element being covered. */
  element: string;
  label?: string;
  /** The covered element's text, when it has any. */
  text?: string;
  /** Registry id (or DOM descriptor) of the element on top. */
  occludedBy: string;
  /** Fraction of the covered element's area that is hidden, 0..1. */
  ratio: number;
  /**
   * True when the occluder is a tracked modal/dropdown — expected, not a bug.
   *
   * Resolved against the snapshot's `modalStack` (the `modalDetector`
   * enricher). Only identity-bearing matches count — the occluder registered
   * under the modal's own id, or an unregistered occluder whose DOM id is the
   * modal's. Class and bare-tag descriptors are not identities and never
   * match, because an entry marked expected is dropped from the default
   * response and a loose rule would hide real regressions.
   *
   * Always `false` when the report's `expectedOverlayDetection` is
   * `unavailable`: no modal stack means nothing could be classified, which is
   * not the same as nothing being an expected overlay.
   */
  isExpectedOverlay: boolean;
  /** True when the covered element has text. Ranks above blank occlusions. */
  hidesText: boolean;
  /**
   * Which probe found it. Always `hit-test` from this package — the
   * geometric z-order model lives in ui-bridge-auto, which depends on this
   * one, so importing it here would make the two mutually dependent. The
   * field is kept as a union because a consumer merging results from both
   * sides needs to say which is which.
   */
  source: 'geometry' | 'hit-test';
}

/**
 * One element an ancestor's `overflow` cuts off, as reported by
 * `/control/visibility`.
 *
 * Kept OUT of `occlusions`: nothing paints over a clipped element, so there is
 * no occluder to name, and it never affects `verdict` or `hidesText`. A
 * scrolled-away sidebar item and the tail of a `truncate`d label are both
 * clipped; `scrollReachable` is what separates them.
 */
export interface VisibilityClippedEntry {
  /** Registry id of the clipped element. */
  element: string;
  label?: string;
  /** The clipped element's text, when it has any. */
  text?: string;
  /** Fraction of the element's sampled points that are clipped away, 0..1. */
  ratio: number;
  /**
   * True when every ancestor that clipped it can scroll (`auto`/`scroll` on
   * the clipped axis) — the user reaches it by scrolling. False for an
   * `overflow: hidden`/`clip` cut the user cannot reveal. "User" is literal:
   * script and a `scrollIntoView` action can still reveal a `hidden` cut (a
   * carousel item), so `false` is not "unreachable by an agent".
   *
   * A bound, not a proof: `true` can over-report. Content cut on the side
   * BEFORE a scroller's scroll origin (above or left of it, or right of /
   * below it on a reversed axis) reads `true` although no scroll reveals it.
   */
  scrollReachable: boolean;
}

/** An element the sweep could not judge: its visibility was not measured. */
export interface VisibilityUnmeasuredEntry {
  /** Registry id of the element. */
  element: string;
  label?: string;
}

export interface VisibilityReport {
  /** Elements another element paints over. Covering only — never clipping. */
  occlusions: VisibilityOcclusionEntry[];
  /**
   * Elements an ancestor's overflow cuts off, worst first, filtered by
   * `minRatio` like `occlusions`. The count is its length. Informational: a
   * page whose only findings are here still reads `clear`.
   */
  clipped: VisibilityClippedEntry[];
  /**
   * Elements whose visibility was not measured, in registry order. Whether
   * anything covers them is UNKNOWN. Always present.
   */
  unmeasured: VisibilityUnmeasuredEntry[];
  elementCount: number;
  minRatio: number;
  /** Echo of the request's `includeExpected` (default `false`). */
  includeExpected: boolean;
  /**
   * Whether expected-overlay classification could run at all.
   *
   * `modal-stack` — a `modalDetector` enricher is registered and its tracked
   * modals were used to classify every occluder.
   *
   * `unavailable` — no modal stack, so nothing was classified: every
   * `isExpectedOverlay` is `false` and `includeExpected` filtered nothing.
   * This is UNKNOWN, not "no expected overlays" — the same
   * absence-is-not-zero distinction `unknown_empty_registry` draws for an
   * empty registry.
   */
  expectedOverlayDetection: 'modal-stack' | 'unavailable';
  /**
   * How many occlusions were dropped as expected overlays.
   *
   * Always `0` when `includeExpected` is true or detection is `unavailable`.
   * Without it a filtered list is indistinguishable from a clean one.
   */
  expectedOverlaysFiltered: number;
  /**
   * `unknown_empty_registry` exists so an empty `occlusions` list from a
   * registry with no elements cannot be read as "nothing is covered".
   * `unknown_unmeasured` does the same when no occlusion was found but
   * `unmeasured` is not empty.
   */
  verdict: 'clear' | 'occlusions_found' | 'unknown_unmeasured' | 'unknown_empty_registry';
}
