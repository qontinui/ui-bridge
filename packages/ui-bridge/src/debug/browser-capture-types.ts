/**
 * Browser Event Capture Types
 *
 * Discriminated union of all browser-side events captured for debugging.
 */

// ---------------------------------------------------------------------------
// Event type discriminator
// ---------------------------------------------------------------------------

export type BrowserEventType =
  | 'console'
  | 'network'
  | 'react-error'
  | 'navigation'
  | 'long-task'
  | 'long-animation-frame'
  | 'resource-error'
  | 'resource-status'
  | 'web-vital'
  | 'memory'
  | 'ws-disconnection'
  | 'hmr'
  | 'freeze'
  | 'dom-metrics';

// ---------------------------------------------------------------------------
// Base interface (all events share these fields)
// ---------------------------------------------------------------------------

export interface BrowserCapturedEvent {
  type: BrowserEventType;
  timestamp: number;
  url: string;
}

// ---------------------------------------------------------------------------
// Per-type event interfaces
// ---------------------------------------------------------------------------

export interface ConsoleCapturedEvent extends BrowserCapturedEvent {
  type: 'console';
  level: 'error' | 'warn' | 'debug' | 'log' | 'info' | 'unhandledrejection';
  message: string;
  stack?: string;
}

export interface NetworkCapturedEvent extends BrowserCapturedEvent {
  type: 'network';
  method: string;
  requestUrl: string;
  status?: number;
  statusText?: string;
  durationMs: number;
  kind: 'http-error' | 'network-error' | 'timeout' | 'cors' | 'abort';
  errorMessage?: string;
}

export interface ReactErrorCapturedEvent extends BrowserCapturedEvent {
  type: 'react-error';
  message: string;
  stack?: string;
  componentStack?: string;
}

export interface NavigationCapturedEvent extends BrowserCapturedEvent {
  type: 'navigation';
  from: string;
  to: string;
  trigger: 'pushState' | 'replaceState' | 'popstate';
}

export interface LongTaskCapturedEvent extends BrowserCapturedEvent {
  type: 'long-task';
  durationMs: number;
}

export interface ResourceErrorCapturedEvent extends BrowserCapturedEvent {
  type: 'resource-error';
  resourceUrl: string;
  tagName: string;
}

/**
 * Fields shared by every `resource-status` event. The base `url` is the page
 * the event was observed on, redacted to origin + path (no query, no
 * fragment) — for a `fromPreviousDocument` event, the page of the document
 * that drew the failure, not the current one.
 */
interface ResourceStatusEventBase extends BrowserCapturedEvent {
  type: 'resource-status';
  /**
   * Observed by the previous same-tab document and carried across its
   * navigation through `sessionStorage` (dropped when older than 5 minutes).
   * Scored one severity step lower than this document's own events. Absent on
   * events observed by this document.
   */
  fromPreviousDocument?: true;
}

/**
 * A resource (or the document itself) that answered `>= 400`, or whose status
 * the browser did not report. Read from Resource Timing with
 * `buffered: true`, so it includes requests made before the capture was
 * installed and requests the `network` capture ignores (`/api/ui-bridge/*`).
 */
export interface ResourceStatusEntryEvent extends ResourceStatusEventBase {
  kind: 'status';
  /** Origin + pathname of the resource. The query is never reported. */
  resourceUrl: string;
  /** Whether the resource URL carried a query string. */
  hasQuery: boolean;
  /** What initiated the fetch (`fetch`, `xmlhttprequest`, `script`, `navigation`, …). */
  initiatorType: string;
  /**
   * The HTTP status, or `null` when the browser reported none: `0` (reported
   * for some cross-origin responses) or missing (an engine that does not
   * report `responseStatus`). `null` is UNKNOWN — never a success.
   */
  responseStatus: number | null;
  /** `performance.now()`-clock start of the fetch, in the observing document's clock. */
  startTime: number;
  /** `performance.now()`-clock end of the response, in the observing document's clock. */
  responseEnd: number;
  /**
   * Stable identity of this failure: a per-document nonce plus a sequence
   * number. A carried copy (`fromPreviousDocument`) keeps the id of the event
   * its own document emitted, so COUNT DISTINCT `failureId`s — not events —
   * when a consumer may see both documents.
   */
  failureId: string;
  /**
   * Set when the live event was suppressed because that capture already
   * reported the same failure: on a carried copy (`fromPreviousDocument`), and
   * on the copy replayed to a capture that joined later (a remount). Such an
   * event is listed and streamed; excluded from scoring (health score, error
   * impact) only for same-document replays; a carried copy is scored, since
   * the reporting capture's event did not survive the navigation. Stream
   * consumers that also see the reporting capture dedupe on `reportedLiveAs`.
   */
  reportedLiveAs?: 'network' | 'resource-error';
}

/** This webview cannot observe Resource Timing: every status is UNKNOWN. */
export interface ResourceStatusObserverUnavailableEvent extends ResourceStatusEventBase {
  kind: 'observer-unavailable';
  observerUnavailable: true;
}

/**
 * At install the Resource Timing buffer held at or above the default buffer
 * size (250) entries, so failures from before install may be missing: the
 * pre-install window is UNKNOWN. A page that changed its buffer size cannot be
 * judged this way. A buffer that fills after install is not reported — the
 * live observer still receives every entry.
 */
export interface ResourceStatusBufferFullEvent extends ResourceStatusEventBase {
  kind: 'buffer-full';
  bufferFull: true;
  /** `performance.getEntriesByType('resource').length` when the fullness was observed. */
  resourceEntryCount: number;
}

/**
 * The per-document budget for `responseStatus: null` events was spent; later
 * unknown statuses on this document are not reported one by one.
 */
export interface ResourceStatusUnknownCappedEvent extends ResourceStatusEventBase {
  kind: 'unknown-status-capped';
  unknownStatusCapped: true;
  /** The budget that was spent. */
  budget: number;
}

/**
 * The replay to an owner that joined late (a remounted provider's new capture,
 * or a second install while armed) is missing events: the document keeps only
 * its last 100 to replay, and earlier ones this owner never received were
 * dropped. Delivered to that owner only, before the replay; never carried
 * across a navigation.
 */
export interface ResourceStatusReplayTruncatedEvent extends ResourceStatusEventBase {
  kind: 'replay-truncated';
  replayTruncated: true;
  /** How many earlier events this owner never received and the replay could not deliver. */
  droppedCount: number;
}

export type ResourceStatusCapturedEvent =
  | ResourceStatusEntryEvent
  | ResourceStatusObserverUnavailableEvent
  | ResourceStatusBufferFullEvent
  | ResourceStatusUnknownCappedEvent
  | ResourceStatusReplayTruncatedEvent;

export interface WebVitalCapturedEvent extends BrowserCapturedEvent {
  type: 'web-vital';
  metric: 'LCP' | 'CLS' | 'INP';
  value: number;
}

export interface MemoryCapturedEvent extends BrowserCapturedEvent {
  type: 'memory';
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

export interface WsDisconnectionCapturedEvent extends BrowserCapturedEvent {
  type: 'ws-disconnection';
  previousState: string;
  newState: string;
  reconnectAttempt?: number;
}

export interface HmrCapturedEvent extends BrowserCapturedEvent {
  type: 'hmr';
  level: 'error' | 'warning';
  message: string;
  /** Source file that caused the error, if available */
  moduleName?: string;
  /** Source location (line:col), if available */
  loc?: string;
}

export interface FreezeCapturedEvent extends BrowserCapturedEvent {
  type: 'freeze';
  gapMs: number;
  expectedMs: number;
}

export interface DomMetricsCapturedEvent extends BrowserCapturedEvent {
  type: 'dom-metrics';
  nodeCount: number;
  listenerCount?: number;
}

export interface LoafScriptAttribution {
  invoker: string;
  sourceURL: string;
  sourceFunctionName: string;
  sourceCharPosition: number;
  duration: number;
}

export interface LoafCapturedEvent extends BrowserCapturedEvent {
  type: 'long-animation-frame';
  durationMs: number;
  blockingDurationMs: number;
  scripts: LoafScriptAttribution[];
}

// ---------------------------------------------------------------------------
// Union type
// ---------------------------------------------------------------------------

export type AnyCapturedEvent =
  | ConsoleCapturedEvent
  | NetworkCapturedEvent
  | ReactErrorCapturedEvent
  | NavigationCapturedEvent
  | LongTaskCapturedEvent
  | LoafCapturedEvent
  | ResourceErrorCapturedEvent
  | ResourceStatusCapturedEvent
  | WebVitalCapturedEvent
  | MemoryCapturedEvent
  | WsDisconnectionCapturedEvent
  | HmrCapturedEvent
  | FreezeCapturedEvent
  | DomMetricsCapturedEvent;

// ---------------------------------------------------------------------------
// Callback
// ---------------------------------------------------------------------------

export type OnBrowserEventCallback = (event: AnyCapturedEvent) => void;

// ---------------------------------------------------------------------------
// Backward-compat alias: CapturedError
// ActionExecutor uses this in ControlActionResponse.consoleErrors
// ---------------------------------------------------------------------------

export interface CapturedError {
  timestamp: number;
  level: 'error' | 'warn' | 'debug' | 'log' | 'info' | 'unhandledrejection';
  message: string;
  stack?: string;
}

/**
 * @deprecated Use OnBrowserEventCallback instead
 */
export type OnCaptureCallback = (entry: CapturedError) => void;

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface BrowserCaptureConfig {
  /** Capture console.error/warn + unhandled rejections. Default: true */
  console?: boolean;
  /**
   * Console levels to capture. Defaults to ['error', 'warn'] (matches
   * pre-0.5 SDK behavior). 'unhandledrejection' is always captured unless
   * explicitly excluded by passing a set without it.
   * Set ['error','warn','debug','info','log'] to capture all levels;
   * use the server-side `?level=` query to filter on read instead of
   * dropping at capture time.
   */
  consoleLevels?: Array<'error' | 'warn' | 'debug' | 'info' | 'log' | 'unhandledrejection'>;
  /**
   * Drop a console call whose arguments match (e.g. the SDK's own
   * `[UIBridge]` diagnostics). The call still reaches the real console.
   */
  consoleIgnore?: (args: unknown[]) => boolean;
  /** Capture failed fetch requests (4xx/5xx/network errors). Default: true */
  network?: boolean;
  /** Capture History API navigation. Default: true */
  navigation?: boolean;
  /** Capture PerformanceObserver long tasks. Default: true */
  longTasks?: boolean;
  /** Capture Long Animation Frames (LoAF) with script attribution. Default: true */
  longAnimationFrames?: boolean;
  /** Capture failed resource loads (img/script/link). Default: true */
  resourceErrors?: boolean;
  /**
   * Capture resource and document responses `>= 400` (or with an unreported
   * status) from Resource Timing, including those made before install and in
   * the previous same-tab document. Default: true
   */
  resourceStatus?: boolean;
  /** Capture WebSocket disconnection events. Default: true */
  wsDisconnections?: boolean;
  /** Capture Next.js HMR compilation errors/warnings via EventSource. Default: true */
  hmr?: boolean;
  /** Detect framework error overlays (Next.js, Vite, React error boundary). Default: true */
  frameworkOverlays?: boolean;
  /** Capture Web Vitals (LCP, CLS). Default: false (opt-in) */
  webVitals?: boolean;
  /** Capture Chrome memory snapshots. Default: false (opt-in) */
  memory?: boolean;

  /** Advanced: network capture options */
  networkOptions?: {
    /** URL patterns to ignore (substrings). Defaults to dev-debug/ui-bridge endpoints. */
    ignorePatterns?: string[];
    /** Also ignore a request whose URL this predicate matches (in addition to the patterns). */
    ignore?: (url: string) => boolean;
  };
  /** Advanced: memory polling interval in ms. Default: 30000 */
  memoryIntervalMs?: number;
  /** Capture UI freeze detection (main thread stalls). Default: false (opt-in) */
  freezeDetector?: boolean;
  /** Freeze detection: threshold in ms to consider a freeze. Default: 3000 */
  freezeThresholdMs?: number;
  /** Freeze detection: check interval in ms. Default: 200 */
  freezeIntervalMs?: number;
  /** Capture DOM node count metrics. Default: false (opt-in) */
  domMetrics?: boolean;
  /** DOM metrics: polling interval in ms. Default: 10000 */
  domMetricsIntervalMs?: number;
  /** Maximum buffer size. Default: 200 */
  maxEntries?: number;
}

export const DEFAULT_CAPTURE_CONFIG: Required<
  Pick<
    BrowserCaptureConfig,
    | 'console'
    | 'network'
    | 'navigation'
    | 'longTasks'
    | 'longAnimationFrames'
    | 'resourceErrors'
    | 'resourceStatus'
    | 'wsDisconnections'
    | 'hmr'
    | 'frameworkOverlays'
    | 'webVitals'
    | 'memory'
    | 'memoryIntervalMs'
    | 'freezeDetector'
    | 'freezeThresholdMs'
    | 'freezeIntervalMs'
    | 'domMetrics'
    | 'domMetricsIntervalMs'
    | 'maxEntries'
  >
> = {
  console: true,
  network: true,
  navigation: true,
  longTasks: true,
  longAnimationFrames: true,
  resourceErrors: true,
  resourceStatus: true,
  wsDisconnections: true,
  hmr: true,
  frameworkOverlays: true,
  webVitals: false,
  memory: false,
  memoryIntervalMs: 30000,
  freezeDetector: false,
  freezeThresholdMs: 3000,
  freezeIntervalMs: 200,
  domMetrics: false,
  domMetricsIntervalMs: 10000,
  maxEntries: 200,
};
