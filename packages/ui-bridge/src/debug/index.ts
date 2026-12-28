/**
 * UI Bridge Debug Module
 *
 * DevTools, inspection, metrics, and browser event capture utilities.
 */

// Inspector
export {
  Inspector,
  InspectorOverlay,
  InfoPanel,
  useInspector,
  type InspectorState,
  type ElementInfo,
  type InspectorOverlayProps,
  type InfoPanelProps,
  type UseInspectorOptions,
  type InspectorProps,
} from './inspector';

// Browser Event Capture (replaces ConsoleCapture)
export { BrowserEventCapture } from './browser-capture';
export {
  type BrowserEventType,
  type BrowserCapturedEvent,
  type ConsoleCapturedEvent,
  type NetworkCapturedEvent,
  type ReactErrorCapturedEvent,
  type NavigationCapturedEvent,
  type LongTaskCapturedEvent,
  type ResourceErrorCapturedEvent,
  type ResourceStatusCapturedEvent,
  type ResourceStatusEntryEvent,
  type ResourceStatusObserverUnavailableEvent,
  type ResourceStatusBufferFullEvent,
  type ResourceStatusUnknownCappedEvent,
  type WebVitalCapturedEvent,
  type MemoryCapturedEvent,
  type WsDisconnectionCapturedEvent,
  type HmrCapturedEvent,
  type FreezeCapturedEvent,
  type DomMetricsCapturedEvent,
  type AnyCapturedEvent,
  type OnBrowserEventCallback,
  type BrowserCaptureConfig,
  // Backward-compat exports
  type CapturedError,
  type OnCaptureCallback,
  DEFAULT_CAPTURE_CONFIG,
} from './browser-capture-types';

// Framework Error Overlay Detection
export {
  getActiveOverlays,
  installFrameworkOverlayCapture,
  type DetectedErrorOverlay,
} from './captures/framework-overlays';

// Error Fingerprinting & Deduplication
export {
  computeFingerprint,
  deduplicateEvents,
  extractSourceLocation,
  type FingerprintedEvent,
} from './error-fingerprint';

// Error Severity Classification
export {
  classifyEvent,
  classifyEvents,
  filterBySeverity,
  SEVERITY_RANK,
  DEFAULT_NOISE_PATTERNS,
  type ErrorSeverity,
  type ClassifiedEvent,
} from './error-severity';

// Error Timeline & Error Diff
export {
  TimelineBuffer,
  type BrowserEventCaptureLike,
  type ClassifiedBrowserEvent,
  type TimelineEntryType,
  type ActionTimelineEntry,
  type BrowserEventTimelineEntry,
  type TimelineEntry,
  type ErrorDiff,
  type TimelineQueryOptions,
} from './error-timeline';

// Error Sessions & Baselines
export {
  ErrorSession,
  ErrorSessionManager,
  type ErrorBaseline,
  type BaselineComparison,
  type ErrorSessionSummary,
} from './error-session';

// Health Score
export {
  computeHealthReport,
  computeHealthScore,
  computeHealthStatus,
  type HealthStatus,
  type HealthReport,
  type HealthScoreConfig,
} from './health-score';

// Network Chain Tracking (request-response-error correlation)
export {
  NetworkChainTracker,
  type NetworkRequest,
  type NetworkResponse,
  type NetworkChain,
  type CorrelatedError,
  type NetworkChainConfig,
} from './network-chain';

// Error Snapshots (auto-captured on significant errors)
export {
  ErrorSnapshotBuffer,
  extractMessage,
  type ErrorSnapshot,
  type ErrorSnapshotAction,
  type ErrorSnapshotPageState,
  type ErrorSnapshotConfig,
} from './error-snapshot';

// The error reads both transports answer, and the page's state on its capture
export {
  attachErrorSnapshots,
  errorStateOf,
  errorPageState,
  computePageHealth,
  healthAnswer,
  snapshotsAnswer,
  errorReportAnswer,
  TrackedErrorSessions,
  type AttachErrorSnapshotsOptions,
  type CaptureErrorState,
  type ErrorReadCapture,
  type ErrorReport,
} from './error-state';

// The page's own error reads, over a capture: what its error commands answer
// The page's error commands. Pass each the page's one capture: a second live
// capture reads as a replaced one.
export {
  pageHealthReport,
  pageErrorSnapshots,
  pageErrorReport,
  pageStartErrorSession,
  pageEndErrorSession,
  pageErrorSessions,
  pageCaptureBaseline,
  pageCompareBaseline,
} from './page-error-reads';
export type {
  InstrumentUnavailable,
  InstrumentUnavailableCode,
} from '../core/instrument-unavailable';

// WebSocket Real-Time Streaming (transport-agnostic)
export {
  BrowserEventStream,
  type BrowserEventStreamMessage,
  type StreamSubscription,
  type StreamConfig,
} from './ws-streaming';

// Error Impact Assessment (UI state diffing)
export {
  ErrorImpactAssessor,
  type ErrorImpact,
  type UIConsequences,
  type UIStateSnapshot,
  type ErrorImpactConfig,
} from './error-impact';

// Memory Trend Analysis
export { MemoryTrendAnalyzer, type MemoryTrendResult } from './memory-trend';

// Shared utilities
export { getEventStack } from './shared-utils';

// Element Event Log
export { ElementEventLog, type ElementEventLogConfig } from './element-event-log';

// Metrics
export {
  MetricsCollector,
  createMetricsCollector,
  formatDuration,
  formatPercentage,
  type ActionHistoryEntry,
  type PerformanceMetrics,
  type MetricsCollectorOptions,
} from './metrics';
export type { MetricsSource } from './metrics-source';

// Click Highlight (TuriX-CUA inspired visual click feedback)
export {
  showClickHighlight,
  showElementHighlight,
  HIGHLIGHT_COLORS,
  type ClickHighlightOptions,
} from './click-highlight';
