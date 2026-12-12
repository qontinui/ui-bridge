/**
 * UI Bridge Native Server Types
 *
 * Types for the embedded HTTP server.
 */

import type {
  NativeUIBridgeConfig,
  NativeActionResponse,
  NativeFindResponse,
  NativeBridgeSnapshot,
} from '../core/types';
import type { ComponentActionResponse, PageNavigationResponse } from '../control/types';
import type { ElementDesignData, StateStyles, ResponsiveSnapshot } from '../design/design-types';
import type { PageHealthObservation } from './page-health';
import type { NativeDesignAuditResponse } from './design-audit-native';
import type { PairingStore } from './pairing';
import type { AssertionOutcome, OutcomeCounts } from '../observation/outcome';
import type { UnknownCode } from '../observation/observation';

/**
 * Navigation provider for React Native apps.
 *
 * Apps supply this to enable programmatic navigation via the UI Bridge
 * (e.g., `control/page/navigate` and `control/page/back`).
 * For Expo Router: pass `router.push` and `router.back`.
 */
export interface NavigationProvider {
  navigate: (url: string) => void;
  back?: () => void;
  /** Replace current route (no back-stack entry). For Expo Router: router.replace */
  replace?: (url: string) => void;
  /** Refresh the current route. For Expo Router: router.replace(currentPath) */
  refresh?: () => void;
}

/**
 * The element bound a request's `limit` applies, reported with the same four
 * fields the web transports' `designSnapshotOf` reports for its cut:
 * `totalElements` selected, `returned`, the `limit`, and whether it
 * `truncated` the selection. It is a SUBSET of web's report: native carries
 * none of web's `missingElement*` / `unreadable*` fields, and with no `limit`
 * native applies no default bound, so nothing is cut and nothing is reported.
 */
export interface ElementBoundReport {
  totalElements: number;
  returned: number;
  limit: number;
  truncated: boolean;
}

/**
 * Screenshot provider for React Native apps.
 *
 * Apps supply this to enable screen capture via the UI Bridge
 * (`control/screenshot`). For react-native-view-shot: pass a function
 * that calls `captureRef` on the root view and returns base64 PNG data.
 */
export interface ScreenshotProvider {
  /** Capture the current screen and return base64-encoded PNG data (no data: prefix). */
  capture: () => Promise<{ base64: string; width: number; height: number }>;
}

/** Device keep-awake capability, injected by the host app (expo-keep-awake is mobile-only). */
export interface KeepAwakeProvider {
  request(source: string, durationMs?: number): void;
  release(source: string): void;
}

/**
 * Route provider for React Native apps.
 *
 * Apps supply this to expose the current navigation route in UI Bridge snapshots.
 * For Expo Router: render a RouteTracker component inside the router context that
 * calls `usePathname()` / `useSegments()` and writes the result to a module-level ref.
 */
export interface RouteProvider {
  /** Return the current route path (e.g. "/(tabs)/runs"), or null if unknown. */
  getCurrentRoute: () => string | null;
  /** Return the current route segments (e.g. ["(tabs)", "runs"]), if available. */
  getSegments?: () => string[];
  /**
   * Optionally return the currently-active tab id for the snapshot's
   * `activeTab` field. Only needed when the visible pane is decoupled from the
   * router; Expo Router apps can omit it and let the registry derive the value
   * from `getSegments()`.
   */
  getActiveTab?: () => string | null | undefined;
  /**
   * Subscribe to route changes. Required so the UI Bridge can clear stale
   * layouts on route changes with zero lag.
   *
   * Implementers must invoke `listener` synchronously whenever the route
   * changes, passing the new route (or null if unknown). The returned function
   * must unsubscribe the listener.
   *
   * For Expo Router: wrap your RouteTracker component in a module-level
   * listener set and call each listener from within the tracker's effect.
   */
  subscribe: (listener: (route: string | null) => void) => () => void;
}

/**
 * Server configuration
 */
export interface NativeServerConfig extends NativeUIBridgeConfig {
  /** Enable CORS */
  cors?: boolean;
  /** Allowed origins for CORS */
  allowedOrigins?: string[];
  /**
   * Enable test-only HTTP endpoints (currently `control/modal/push` and
   * `control/modal/dismiss/:id`) so external runners can drive registry
   * state. Default `false`; the React provider mirrors
   * `features.testHooks` into this slot.
   */
  testHooks?: boolean;
  /**
   * Enable the read-only observability capture (console.error/warn +
   * fetch/XHR ring buffers backing `GET /control/console-errors` and
   * `GET /sdk/network-requests`). When omitted, falls back to the
   * `testHooks` value so existing consumers are unchanged; set explicitly
   * to decouple release-build capture from the testHooks-gated control
   * surface. The React provider mirrors `features.observability` into
   * this slot.
   */
  observability?: boolean;
  /**
   * Viewport getter for `POST /control/page-health`.
   *
   * Injected by `UIBridgeNativeProvider` from `Dimensions.get('window')`.
   * Lives at config-injection level because importing react-native from
   * `handlers.ts` (or even `require('react-native')` with try/catch) crashed
   * the host RN app in 0.6.3/0.6.4: Metro/Hermes raised
   * `unknownModuleError` past every local try/catch and tore down the JS
   * thread (blank screen, React tree destroyed). The provider already has
   * a live import of `react-native`, so it's the safe injection point.
   *
   * When absent: `page-health` uses `body.viewport`; with neither, it answers
   * `status: "unknown"`, `unknown.code: "input_missing"` — an unknown screen
   * size is never reported as a blank screen.
   */
  viewportProvider?: () => { width: number; height: number };
  /**
   * Where the pairing token lives, and the app's secure random source. Without
   * one, every non-loopback caller answers `401 PAIRING_UNCONFIGURED`. See
   * `./pairing.ts`.
   */
  pairingStore?: PairingStore;
  /**
   * Admit non-loopback HTTP callers with no signature. For samples and fixtures
   * on a trusted network: anything that can reach the port can drive the app, but
   * a web page cannot, and a WebSocket upgrade stays loopback-only regardless.
   */
  allowUnauthenticatedNetwork?: boolean;
  /**
   * The device's stable id, the one mDNS publishes. Open health and the pair
   * response return it, because the runner keys its tokens by it. Pairing
   * answers `503 PAIRING_UNAVAILABLE` until one is known.
   */
  deviceId?: string;
}

/**
 * Route definition
 */
export interface RouteDefinition {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  description: string;
  /**
   * True when the route is mounted only if the server config sets
   * `testHooks`. A production build (the default, `testHooks: false`) does not
   * serve it at all — `routeRequest` and `buildRoutesPayload` both drop it, so
   * the honest answer there is a bare 404 with no `Allow`.
   *
   * This field exists because the table is a static constant with no config to
   * consult, so it published the gated routes unconditionally and the only
   * signal was the free-text `(testHooks)` in `description` — which a consumer
   * code-generating a client from this table cannot read. It would call
   * `POST /ui-bridge/control/keep-awake` against a release build, get a bare
   * 404, and have no way to tell it from a typo. `route-table-parity.test.ts`
   * asserts this flag against the flag-off route set, so a fourth gated route —
   * or one of these three accidentally un-gated — cannot change the production
   * surface with the tests still green.
   */
  requiresTestHooks?: boolean;
}

/**
 * Every HTTP route this package serves.
 *
 * This is the contract an external consumer reads off the package root
 * (`src/index.ts` exports it) to learn what `@qontinui/ui-bridge-native`
 * answers. It is a SECOND declaration of a surface whose single source of
 * truth is `WS_ROUTES` in `./http-server.ts`, which is what `routeRequest`
 * iterates and what `/ui-bridge/_routes` publishes at runtime. Nothing in this
 * package reads the constant below, so nothing made the two agree.
 *
 * They had stopped agreeing. Measured 2026-08-31 against `_routes` with
 * `testHooks: true`: the router served **56** method+path pairs and this table
 * published **36** — every entry here was reachable, but twenty routes the
 * package serves were absent, among them `control/tap`, `control/screenshot`,
 * `ai/find`, the five `control/page/*` interaction endpoints (`click-by-text`,
 * `click-by-selector`, `type-into`, `read-value`, `find-by-text`), the four
 * `design/evaluate*` endpoints and the two discovery endpoints (`_help`,
 * `_routes`) a consumer would use to find the rest. The twenty were added and
 * `route-table-parity.test.ts` now asserts SET EQUALITY with `_routes` in both
 * directions, so neither declaration can move without the other.
 *
 * KEEP IN SYNC with `WS_ROUTES`. That comment used to be the whole mechanism;
 * it is now a pointer to the test that enforces it.
 *
 * The sibling surface (`@qontinui/ui-bridge/native`) used to export a constant
 * of the same name over a smaller route set. From `@qontinui/ui-bridge` 0.41.0
 * it publishes no server at all, so this table is the only native route
 * declaration (plan
 * `2026-11-02-ui-bridge-native-entry-serves-an-ungated-network-port`).
 *
 * Multi-verb routes appear once PER VERB, because `RouteDefinition.method` is
 * singular — `control/discover`, `control/page-health` and `control/screenshot`
 * each take GET and POST, and `design/style-guide` takes GET and DELETE.
 */
export const UI_BRIDGE_NATIVE_ROUTES: Record<string, RouteDefinition> = {
  // Discovery / introspection — the two endpoints an agent hits first to learn
  // the rest of this table without reading docs. Special-cased in
  // `routeRequest` rather than living in `WS_ROUTES`, and appended by
  // `buildRoutesPayload` so `_routes` describes itself.
  HELP: {
    method: 'GET',
    path: '/ui-bridge/_help',
    description: 'Route index + action reference + tips (rich discovery payload)',
  },
  ROUTES: {
    method: 'GET',
    path: '/ui-bridge/_routes',
    description: 'Minimal {method, path} route list, matching the runner /_routes shape',
  },

  // Control - Elements
  GET_ELEMENTS: {
    method: 'GET',
    path: '/ui-bridge/control/elements',
    description: 'List all registered elements',
  },
  GET_ELEMENTS_FLAT: {
    method: 'GET',
    path: '/ui-bridge/elements',
    description: 'List all registered elements (flat alias matching the runner path)',
  },
  GET_ELEMENT: {
    method: 'GET',
    path: '/ui-bridge/control/element/:id',
    description: 'Get element details',
  },
  GET_ELEMENT_STATE: {
    method: 'GET',
    path: '/ui-bridge/control/element/:id/state',
    description: 'Get element state',
  },
  EXECUTE_ACTION: {
    method: 'POST',
    path: '/ui-bridge/control/element/:id/action',
    description: 'Execute action on element',
  },

  // Control - Components
  GET_COMPONENTS: {
    method: 'GET',
    path: '/ui-bridge/control/components',
    description: 'List all registered components',
  },
  GET_COMPONENT: {
    method: 'GET',
    path: '/ui-bridge/control/component/:id',
    description: 'Get component details',
  },
  EXECUTE_COMPONENT_ACTION: {
    method: 'POST',
    path: '/ui-bridge/control/component/:id/action/:actionId',
    description: 'Execute component action',
  },

  // Discovery
  FIND: {
    method: 'POST',
    path: '/ui-bridge/control/find',
    description: 'Find elements matching criteria',
  },
  AI_FIND: {
    method: 'POST',
    path: '/ui-bridge/ai/find',
    description: 'Find elements matching criteria (runner-parity alias for /control/find)',
  },
  GET_SNAPSHOT: {
    method: 'GET',
    path: '/ui-bridge/control/snapshot',
    description: 'Get full bridge snapshot',
  },
  DISCOVER: {
    method: 'GET',
    path: '/ui-bridge/control/discover',
    description: 'Discover elements (alias for snapshot; web/runner parity)',
  },
  DISCOVER_POST: {
    method: 'POST',
    path: '/ui-bridge/control/discover',
    description: 'Discover elements over POST (same handler as the GET form; web/runner parity)',
  },
  PAGE_HEALTH: {
    method: 'POST',
    path: '/ui-bridge/control/page-health',
    description:
      'Holistic page health diagnostic: spatial coverage, layout regions, text signals, interactive readiness, anomalies + ASCII heatmap',
  },
  PAGE_HEALTH_GET: {
    method: 'GET',
    path: '/ui-bridge/control/page-health',
    description: 'Page health diagnostic over GET, for ad-hoc curls with no body',
  },

  // Screenshots — GET and POST both accepted so a curl works either way.
  //
  // Both keys carry an explicit verb suffix. The pre-existing multi-verb pairs
  // do not agree on what an UNSUFFIXED key means — `DISCOVER` is the GET and
  // `PAGE_HEALTH` is the POST — so a consumer reading `ROUTES.<NAME>.method`
  // off a bare name gets opposite verbs from equally unmarked keys. Those two
  // names are load-bearing for existing consumers and are left alone; new
  // multi-verb entries name their verb rather than entrenching the ambiguity.
  SCREENSHOT_GET: {
    method: 'GET',
    path: '/ui-bridge/control/screenshot',
    description: 'PNG screenshot of the current screen',
  },
  SCREENSHOT_POST: {
    method: 'POST',
    path: '/ui-bridge/control/screenshot',
    description: 'PNG screenshot of the current screen (POST form)',
  },

  // Coordinate-based interaction
  CONTROL_TAP: {
    method: 'POST',
    path: '/ui-bridge/control/tap',
    description:
      'Synthesize a press at screen coords by matching registered element layout rects: body { x, y, action? }',
  },

  // App-agnostic interaction parity with the web/runner surface. The
  // selector-based pair has no RN analog and answers NOT_SUPPORTED (501).
  PAGE_CLICK_BY_TEXT: {
    method: 'POST',
    path: '/ui-bridge/control/page/click-by-text',
    description: 'Press the first element matching free text: body { text, visibleOnly? }',
  },
  PAGE_CLICK_BY_SELECTOR: {
    method: 'POST',
    path: '/ui-bridge/control/page/click-by-selector',
    description: 'Selector-based press (web-only; mobile returns NOT_SUPPORTED)',
  },
  PAGE_TYPE_INTO: {
    method: 'POST',
    path: '/ui-bridge/control/page/type-into',
    description: 'Type into the input matching a label: body { label, text, clear?, visibleOnly? }',
  },
  PAGE_READ_VALUE: {
    method: 'POST',
    path: '/ui-bridge/control/page/read-value',
    description: 'Selector-based value read (web-only; mobile returns NOT_SUPPORTED)',
  },
  PAGE_FIND_BY_TEXT: {
    method: 'POST',
    path: '/ui-bridge/control/page/find-by-text',
    description: 'List elements matching free text without pressing: body { text, visibleOnly? }',
  },

  // Meta
  META_METHODS: {
    method: 'GET',
    path: '/ui-bridge/meta/methods',
    description: 'List every handler name (legacy introspection; prefer /_routes)',
  },

  // Workflows
  GET_WORKFLOWS: {
    method: 'GET',
    path: '/ui-bridge/control/workflows',
    description: 'List all workflows',
  },
  RUN_WORKFLOW: {
    method: 'POST',
    path: '/ui-bridge/control/workflow/:id/run',
    description: 'Run a workflow',
  },

  // Page Navigation
  PAGE_REFRESH: {
    method: 'POST',
    path: '/ui-bridge/control/page/refresh',
    description: 'Refresh the current page',
  },
  PAGE_NAVIGATE: {
    method: 'POST',
    path: '/ui-bridge/control/page/navigate',
    description: 'Navigate to a URL',
  },
  PAGE_REPLACE: {
    method: 'POST',
    path: '/ui-bridge/control/page/replace',
    description: 'Replace current route without adding to back stack',
  },
  PAGE_GO_BACK: {
    method: 'POST',
    path: '/ui-bridge/control/page/back',
    description: 'Go back in navigation history',
  },
  PAGE_GO_FORWARD: {
    method: 'POST',
    path: '/ui-bridge/control/page/forward',
    description: 'Go forward in navigation history',
  },

  // Design Review
  DESIGN_ELEMENT_STYLES: {
    method: 'GET',
    path: '/ui-bridge/design/element/:id/styles',
    description: 'Get computed styles for an element',
  },
  DESIGN_ELEMENT_STATE_STYLES: {
    method: 'POST',
    path: '/ui-bridge/design/element/:id/state-styles',
    description: 'Get state-specific styles for an element',
  },
  DESIGN_SNAPSHOT: {
    method: 'POST',
    path: '/ui-bridge/design/snapshot',
    description: 'Get design data for all or selected elements',
  },
  DESIGN_RESPONSIVE: {
    method: 'POST',
    path: '/ui-bridge/design/responsive',
    description: 'Get responsive snapshots (current device only on native)',
  },
  DESIGN_AUDIT: {
    method: 'POST',
    path: '/ui-bridge/design/audit',
    description:
      'Audit elements against the requested or loaded style guide, else run the built-in heuristics',
  },
  DESIGN_STYLE_GUIDE_LOAD: {
    method: 'POST',
    path: '/ui-bridge/design/style-guide/load',
    description: 'Load a style guide for audit',
  },
  DESIGN_STYLE_GUIDE_GET: {
    method: 'GET',
    path: '/ui-bridge/design/style-guide',
    description: 'Get currently loaded style guide',
  },
  DESIGN_STYLE_GUIDE_CLEAR: {
    method: 'DELETE',
    path: '/ui-bridge/design/style-guide',
    description: 'Clear loaded style guide',
  },
  DESIGN_STYLE_GUIDE_INFER: {
    method: 'POST',
    path: '/ui-bridge/design/style-guide/infer',
    description: 'Infer a draft style guide and token inventory from element styles',
  },
  DESIGN_TOKENS_DRIFT: {
    method: 'POST',
    path: '/ui-bridge/design/tokens/drift',
    description: 'Report drift between element styles and declared design tokens',
  },
  DESIGN_COMPARE: {
    method: 'POST',
    path: '/ui-bridge/design/compare',
    description: 'Compare a target page with a reference, dimension by dimension (no total)',
  },
  DESIGN_STYLE_FINGERPRINT: {
    method: 'POST',
    path: '/ui-bridge/design/style-fingerprint',
    description: 'A per-component style vector, and its distance to another',
  },

  // Quality Evaluation
  DESIGN_EVALUATE: {
    method: 'POST',
    path: '/ui-bridge/design/evaluate',
    description: 'Score the current UI against a quality context',
  },
  DESIGN_EVALUATE_CONTEXTS: {
    method: 'GET',
    path: '/ui-bridge/design/evaluate/contexts',
    description: 'List available quality evaluation contexts',
  },
  DESIGN_EVALUATE_BASELINE: {
    method: 'POST',
    path: '/ui-bridge/design/evaluate/baseline',
    description: 'Save a quality baseline snapshot',
  },
  DESIGN_EVALUATE_DIFF: {
    method: 'POST',
    path: '/ui-bridge/design/evaluate/diff',
    description: 'Diff the current UI against a saved baseline',
  },

  // AI helpers
  AI_FILL_FORM: {
    method: 'POST',
    path: '/ui-bridge/ai/fill-form',
    description: 'Fill multiple input elements in a single call',
  },

  // AI helpers (NOT_SUPPORTED stubs) — these endpoints exist on the runner-side
  // UI Bridge surface but have no analog on mobile React Native. The mobile
  // bridge registers explicit stubs so callers get a structured NOT_SUPPORTED
  // envelope instead of a confusing HTTP 404. The mobile bridge's snapshot +
  // `/control/find` already cover what an operator would reach for these for.
  AI_FORMS: {
    method: 'GET',
    path: '/ui-bridge/ai/forms',
    description: 'Discover forms (runner-only; mobile returns NOT_SUPPORTED)',
  },
  AI_IDLE_STATUS: {
    method: 'GET',
    path: '/ui-bridge/ai/idle-status',
    description: 'Get page-idle signal (runner-only; mobile returns NOT_SUPPORTED)',
  },
  AI_CHANGE_BUFFER_ENABLE: {
    method: 'POST',
    path: '/ui-bridge/ai/change-buffer/enable',
    description: 'Enable DOM change buffer (runner-only; mobile returns NOT_SUPPORTED)',
  },
  AI_WAIT_FOR_ELEMENT: {
    method: 'POST',
    path: '/ui-bridge/ai/wait-for-element',
    description:
      'Wait for element predicate via HTTP (runner-only; mobile returns NOT_SUPPORTED — use WS waitForElement instead)',
  },

  // Test hooks — drive ModalDetector state and the screen lock from outside
  // the React tree (gated by `features.testHooks`). Mirrors `pushModal` /
  // `dismissModal` calls that components normally make in-process.
  //
  // These are LISTED unconditionally — this table is a static constant with no
  // config to consult — but each carries `requiresTestHooks: true`, which is
  // the machine-readable form of the `(testHooks)` in its description. With the
  // flag off `routeRequest` and `buildRoutesPayload` both drop them and the
  // route answers a bare 404. `route-table-parity.test.ts` compares the whole
  // table against `_routes` at `testHooks: true`, and the flagged subset
  // against `_routes` at `testHooks: false`, so both surfaces are pinned.
  PUSH_MODAL: {
    method: 'POST',
    path: '/ui-bridge/control/modal/push',
    description: 'Push a modal onto the modal stack (testHooks)',
    requiresTestHooks: true,
  },
  DISMISS_MODAL: {
    method: 'POST',
    path: '/ui-bridge/control/modal/dismiss/:id',
    description: 'Dismiss a modal by id (testHooks)',
    requiresTestHooks: true,
  },
  KEEP_AWAKE: {
    method: 'POST',
    path: '/ui-bridge/control/keep-awake',
    description:
      'Keep the device screen awake via the injected keepAwakeProvider: body { enabled, durationMs? } (testHooks)',
    requiresTestHooks: true,
  },

  // Observability — last-N ring buffers (always mounted; `installed:false`
  // when the console/network patches are off, i.e. no testHooks).
  CONSOLE_ERRORS: {
    method: 'GET',
    path: '/ui-bridge/control/console-errors',
    description: 'Last-N captured console.error/console.warn entries',
  },
  NETWORK_REQUESTS: {
    method: 'GET',
    path: '/ui-bridge/sdk/network-requests',
    description: 'Last-N captured fetch/XHR requests with status + duration',
  },

  // Health
  HEALTH: {
    method: 'GET',
    path: '/ui-bridge/health',
    description: 'Health check',
  },

  // Device pairing
  PAIR: {
    method: 'POST',
    path: '/ui-bridge/pair',
    description:
      'Get the pairing token: loopback with no code, otherwise body { code }. Direct HTTP only',
  },
};

/**
 * Request body for `POST /ai/fill-form`.
 *
 * The mobile native bridge has no `setValue` action — text inputs are driven
 * via the `type` action (which calls `onChangeText`). The fillForm handler
 * dispatches each field as `executor.executeAction(elementId, { action: 'type',
 * params: { text: value, clear: true } })` so existing values are atomically
 * replaced (matching the web bridge's "setValue" semantics).
 *
 * Shape mirrors the runner's `POST /ui-bridge/ai/fill-form` documented in
 * docs-site/api/runner-features.md (array-of-pairs form), so callers can use
 * the same JSON across mobile and web/runner without special-casing.
 */
export interface FillFormFieldInput {
  /** Target element id (registered id, testID, accessibilityLabel, etc.) */
  elementId: string;
  /** Text value to write into the input. */
  value: string;
}

export interface FillFormRequest {
  fields: FillFormFieldInput[];
}

/**
 * Per-field outcome returned by `POST /ai/fill-form`.
 */
export interface FillFormFieldResult {
  /** Element id from the request, echoed back. */
  elementId: string;
  /** Whether `executor.executeAction` reported success for this field. */
  success: boolean;
  /** Error message when `success === false`. Omitted on success. */
  error?: string;
}

/**
 * Response payload returned in `APIResponse.data` for `POST /ai/fill-form`.
 */
export interface FillFormResponse {
  results: FillFormFieldResult[];
  succeededCount: number;
  failedCount: number;
}

/**
 * Request body for `POST /control/tap` — synthesize a press at given screen
 * coordinates by searching registered elements whose layout rect contains the
 * point.
 *
 * The handler picks the topmost (smallest-area) match — usually the innermost
 * child — then dispatches the requested action via the standard executor.
 * `action` defaults to `'press'`.
 */
export interface TapAtRequest {
  x: number;
  y: number;
  action?: 'press' | 'longPress' | 'doubleTap';
}

/**
 * Response payload returned in `APIResponse.data` for `POST /control/tap`.
 */
export interface TapAtResponse {
  /** Element id whose rect contained the tap coords. */
  elementId: string;
  /** Action that was dispatched. */
  action: 'press' | 'longPress' | 'doubleTap';
  /** The element's layout rect at dispatch time (best-effort). */
  layout: {
    x: number;
    y: number;
    width: number;
    height: number;
    pageX?: number;
    pageY?: number;
  } | null;
}

/**
 * Single console error/warn entry captured by the observability ring buffer.
 * Returned by `GET /control/console-errors`.
 */
export interface ConsoleErrorEntry {
  /** ms since epoch when the entry was captured. */
  timestamp: number;
  /** `'error'` or `'warn'`. */
  level: 'error' | 'warn';
  /** Joined message string (matches what console would have printed). */
  message: string;
  /** Captured stack trace if any of the args was an Error. */
  stack?: string;
}

/**
 * Response payload for `GET /control/console-errors`.
 */
export interface ConsoleErrorsResponse {
  entries: ConsoleErrorEntry[];
  /** Number of entries returned (post `since`/`limit` filtering). */
  count: number;
  /** Total entries currently held in the ring buffer (pre-filter). */
  bufferSize: number;
  /**
   * Whether the console capture patch is actively installed. `false` means
   * the endpoint is mounted and schema-valid but not observing — typically
   * because `features.testHooks` is off (production builds don't patch
   * `console.error`/`console.warn`). When `false`, `entries` is always empty.
   */
  installed: boolean;
}

/**
 * Single network request entry captured by the observability ring buffer.
 * Returned by `GET /sdk/network-requests`.
 */
export interface NetworkRequestEntry {
  /** ms since epoch at request start. */
  timestamp: number;
  /** HTTP method (uppercased). */
  method: string;
  /** Resolved request URL. */
  url: string;
  /** HTTP status code, or 0 if the request errored before a response. */
  status: number;
  /** Wall-clock duration in ms from start to settlement. */
  durationMs: number;
  /** Whether the request settled with a 2xx response. */
  ok: boolean;
  /** Error message when the request rejected before a response. */
  error?: string;
}

/**
 * Response payload for `GET /sdk/network-requests`.
 */
export interface NetworkRequestsResponse {
  entries: NetworkRequestEntry[];
  count: number;
  bufferSize: number;
  /**
   * Whether the network capture patch is actively installed. `false` means
   * the endpoint is mounted and schema-valid but not observing — typically
   * because `features.testHooks` is off (production builds don't patch
   * `fetch`/`XMLHttpRequest`). When `false`, `entries` is always empty.
   */
  installed: boolean;
}

/**
 * Request body for `POST /control/modal/push`.
 *
 * Mirrors `ModalDetector.pushModal`'s `ModalPushInput` shape; `metadata` is
 * a free-form object the test runner can stash for later assertions but is
 * not currently surfaced in the snapshot.
 */
export interface PushModalRequest {
  id: string;
  title?: string;
  type?: string;
  blocking?: boolean;
  dismissible?: boolean;
  metadata?: Record<string, unknown>;
}

/**
 * Response payload for `POST /control/modal/push`.
 */
export interface PushModalResponse {
  pushed: boolean;
  id: string;
  title?: string;
  type?: string;
  blocking?: boolean;
  dismissible?: boolean;
  pushedAt: number;
}

/**
 * Response payload for `POST /control/modal/dismiss/:id`.
 */
export interface DismissModalResponse {
  dismissed: string;
}

/**
 * API response wrapper
 */
export interface APIResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
  timestamp: number;
}

/**
 * Handler context
 */
export interface HandlerContext {
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
}

/**
 * Handler function type
 */
export type HandlerFunction<T = unknown> = (context: HandlerContext) => Promise<APIResponse<T>>;

/**
 * Server handlers interface
 */
export interface NativeServerHandlers {
  // Elements
  getElements: HandlerFunction<{ elements: unknown[] }>;
  getElement: HandlerFunction<{ element: unknown }>;
  getElementState: HandlerFunction<{ state: unknown }>;
  executeAction: HandlerFunction<NativeActionResponse>;

  // Components
  getComponents: HandlerFunction<{ components: unknown[] }>;
  getComponent: HandlerFunction<{ component: unknown }>;
  executeComponentAction: HandlerFunction<ComponentActionResponse>;

  // Discovery
  find: HandlerFunction<NativeFindResponse>;
  getSnapshot: HandlerFunction<NativeBridgeSnapshot>;
  // Page health — structured diagnostic over the snapshot's elements +
  // device viewport, as an `Observation<PageHealthValue>`. The value shape
  // mirrors the runner/web analyzer so the `page-health` skill is
  // platform-neutral.
  getPageHealth: HandlerFunction<PageHealthObservation>;

  // Workflows
  getWorkflows: HandlerFunction<{ workflows: unknown[] }>;
  /**
   * Run a registered workflow. `status` is the run's lifecycle; `outcome` is
   * its three-state verdict, the fold (`foldOutcomes`) of its steps'
   * verdicts — a run with no steps is `unknown` with
   * `unknownCodes: ['no_results']`, never a pass.
   */
  runWorkflow: HandlerFunction<{
    runId: string;
    status: string;
    outcome: AssertionOutcome;
    outcomeCounts: OutcomeCounts;
    unknownCodes: UnknownCode[];
    steps: Array<{
      stepId: string;
      type: string;
      /** Absent only on a step that checks nothing (a `log` step: `inVerdict: false`). */
      outcome?: AssertionOutcome;
      inVerdict?: false;
      code?: UnknownCode;
      unknownDetail?: string;
      result?: unknown;
      error?: string;
      durationMs: number;
    }>;
    totalSteps: number;
    durationMs: number;
  }>;

  // Page Navigation
  pageRefresh: HandlerFunction<PageNavigationResponse>;
  pageNavigate: HandlerFunction<PageNavigationResponse>;
  pageReplace: HandlerFunction<PageNavigationResponse>;
  pageGoBack: HandlerFunction<PageNavigationResponse>;
  pageGoForward: HandlerFunction<PageNavigationResponse>;

  // Screenshot
  getScreenshot: HandlerFunction<{ screenshot: string; width: number; height: number }>;

  // Design Review
  getElementStyles: HandlerFunction<ElementDesignData>;
  getElementStateStyles: HandlerFunction<{ elementId: string; stateStyles: StateStyles[] }>;
  getDesignSnapshot: HandlerFunction<
    { elements: ElementDesignData[]; timestamp: number } & Partial<ElementBoundReport>
  >;
  getResponsiveSnapshots: HandlerFunction<Array<ResponsiveSnapshot & Partial<ElementBoundReport>>>;
  runDesignAudit: HandlerFunction<NativeDesignAuditResponse>;
  loadStyleGuide: HandlerFunction<{ loaded: boolean }>;
  getStyleGuide: HandlerFunction<unknown>;
  clearStyleGuide: HandlerFunction<{ cleared: boolean }>;
  inferStyleGuide: HandlerFunction<unknown>;
  diffDesignTokens: HandlerFunction<unknown>;
  compareDesigns: HandlerFunction<unknown>;
  styleFingerprint: HandlerFunction<unknown>;

  // Quality Evaluation
  evaluateQuality: HandlerFunction<unknown>;
  getQualityContexts: HandlerFunction<Array<{ name: string; description: string }>>;
  saveBaseline: HandlerFunction<{ saved: boolean; elementCount: number }>;
  diffBaseline: HandlerFunction<unknown>;

  // Meta / Introspection
  getMethods: HandlerFunction<{
    methods: Array<{ method: string; httpMethods?: string[]; description?: string }>;
  }>;

  // AI helpers
  fillForm: HandlerFunction<FillFormResponse>;

  // App-agnostic interaction parity — cross-platform contract shared with the
  // web/runner bridge (`/control/page/*`). Text/label-based interactions
  // compose find + executeAction over the registry; selector-only variants
  // return NOT_SUPPORTED on native (no DOM).
  clickByText: HandlerFunction<{ clicked: boolean; element?: unknown }>;
  clickBySelector: HandlerFunction<never>;
  typeInto: HandlerFunction<{ typed: boolean; element?: unknown }>;
  readValue: HandlerFunction<never>;
  findByText: HandlerFunction<Array<{ index: number; id: string; type: string; label?: string }>>;

  // AI helpers — NOT_SUPPORTED stubs (runner-only endpoints; see route table).
  // These return `error(..., 'NOT_SUPPORTED')` and exist so the mobile bridge
  // never 404s on cheatsheet endpoints that work on the runner.
  aiForms: HandlerFunction<never>;
  aiIdleStatus: HandlerFunction<never>;
  aiChangeBufferEnable: HandlerFunction<never>;
  aiWaitForElement: HandlerFunction<never>;

  // Coord-based tap — synthesizes a press at the given screen coords by
  // searching registered elements whose layout rect contains the point.
  tapAt: HandlerFunction<TapAtResponse>;

  // Observability — last-N ring buffers for console + network. Both are
  // gated behind `features.testHooks` at the route layer; the handlers
  // themselves return empty buffers when the buffers aren't installed.
  getConsoleErrors: HandlerFunction<ConsoleErrorsResponse>;
  getNetworkRequests: HandlerFunction<NetworkRequestsResponse>;

  // Test hooks — modal stack manipulation
  pushModal: HandlerFunction<PushModalResponse>;
  dismissModal: HandlerFunction<DismissModalResponse>;

  // Test hooks — device keep-awake (screen stays on for the duration)
  keepAwake: HandlerFunction<{ enabled: boolean; durationMs: number | null }>;

  // Health
  health: HandlerFunction<Record<string, unknown>>;

  // Device pairing — always NOT_SUPPORTED here. The real route is in the
  // server's network entry, which is the only place that knows the socket peer.
  pair: HandlerFunction<never>;
}
