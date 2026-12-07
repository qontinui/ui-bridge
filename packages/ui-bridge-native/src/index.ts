/**
 * UI Bridge Native
 *
 * UI Bridge framework for React Native applications.
 * Enables AI-driven UI automation and testing for mobile apps.
 *
 * @packageDocumentation
 */

// Core exports
export {
  // Native-specific types
  type NativeElementIdentifier,
  type NativeElementState,
  type NativeLayout,
  type NativeElementType,
  type NativeStandardAction,
  type NativeCustomAction,
  type RegisteredNativeElement,
  type RegisteredNativeComponent,
  type NativeComponentAction,
  type NativeActionRequest,
  type NativeActionResponse,
  type NativeBridgeSnapshot,
  type NativeRegistrationCoverage,
  type NativeModalInfo,
  type NativeSnapshotModalContext,
  type NativeCapturedToast,
  type NativeSnapshotToastContext,
  type NativeSnapshotUndoContext,
  type NativeSnapshotEnrichers,
  type NativeSnapshotEnricher,
  type NativeUIBridgeFeatures,
  type NativeUIBridgeConfig,
  type NativeFindRequest,
  type NativeFindResponse,
  type DiscoveredNativeElement,
  type NativeElementRef,
  // Common types (same interface as ui-bridge)
  type Workflow,
  type WorkflowStep,
  type WorkflowStepType,
  type WaitOptions,
  type BridgeEvent,
  type BridgeEventType,
  type BridgeEventListener,
  type ActionHandler,
  type ActionHandlerOptions,
  type CustomAction,
  type ComponentAction,
  // The safety-annotation vocabulary (Phase 4). Without it a consumer cannot
  // even name the type its `effect` field holds.
  type IREffect,
  // Route awareness: the snapshot's `page.route` (see useRouteAwareness).
  type RouteInfo,
  type NativeSnapshotPageContext,
} from './core/types';

export {
  NativeUIBridgeRegistry,
  extractHandlerNames,
  setGlobalRegistry,
  getGlobalRegistry,
  resetGlobalRegistry,
  // The visibility projection (qontinui/ui-bridge#175). `visibility` and
  // `visibilityReason` are on every snapshot element, and the registry's
  // `setViewportProvider` / `getViewportRect` / `getClipRectFor` are public
  // methods a non-React host must call to arm the clipping at all. Without
  // these a root-importing consumer cannot name the union it is reading, and
  // cannot reproduce the verdict for an element it holds. Reachable from the
  // `./core` subpath since it landed, and from the package root only now —
  // this file uses an explicit export list and was not updated, which is the
  // defect `public-surface.remediation.test.ts` exists to catch.
  computeVisibility,
  // `ElementMedia.in_viewport`'s source: stricter than `computeVisibility`,
  // it answers `undefined` rather than "on screen" when the clip is unknown.
  computeInViewport,
  pageRectOf,
  intersectRects,
  isEmptyRect,
  type NativePageRect,
  type NativeVisibility,
  type NativeVisibilityReason,
  type RegisterElementOptions,
  type RegisterComponentOptions,
  // The partial-update counterpart. Without it a consumer can call
  // `registry.updateComponentMeta(...)` but cannot name the type of the bag it
  // passes — the same gap `RegisterComponentOptions` would leave if it were
  // unexported.
  type UpdateComponentMetaOptions,
  type NativeRegistryConfig,
} from './core/registry';

export {
  projectVisionFields,
  projectMedia,
  resolveObjectFit,
  resolveImageSource,
  isHiddenFromAccessibility,
  resolveImageLabel,
  deriveInteractable,
  deriveText,
  roleForType,
  parseColorToRgb,
  parseFontSizePx,
  type VisionRgb,
  type VisionElementFields,
  type VisionMedia,
  type VisionObjectFit,
} from './core/vision-fields';

// Action declarations: effect annotation, param validation, cancellation
// (plan `2026-08-20-ui-bridge-action-declaration-shape`, Phases 2-4).
//
// These were reachable only from the `./core` subpath, because this file uses an explicit export list and was never updated.
// A consumer holding the root import could not resolve a declared `effect`,
// arm param enforcement, or race a handler — i.e. three shipped features with
// no route to the caller, which is the exact defect class that plan exists to
// remove.
export {
  // NOTE: the NATIVE verb table. `resolveActionEffect` here resolves a native
  // verb (`press`, `swipe`, …); the web table is exported beside it under its
  // own name for callers that need the DOM verbs.
  NATIVE_STANDARD_ACTION_EFFECTS,
  nativeStandardActionEffect,
  resolveActionEffect,
} from './core/action-effect';

export {
  validateActionParams,
  formatParamValidationFailure,
  DEFAULT_PARAM_VALIDATION_MODE,
  getDefaultParamValidationMode,
  setDefaultParamValidationMode,
  resetDefaultParamValidationMode,
} from './core/param-schema';
export type {
  ParamSchemaKeyword,
  ParamSchemaIssue,
  ParamValidationResult,
  ParamValidationMode,
} from './core/param-schema';
// The ONE param gate every custom-action door calls (plan
// 2026-12-06-game-bridge-followups-scene-adapter, Phase 3).
export { gateActionParams, ParamGateRefusalError } from './core/param-gate';
export type { ParamGateSubject, ParamGateVerdict, ParamGateRefusal } from './core/param-gate';

export {
  runAbortable,
  inertAbortSignal,
  normalizeActionTimeoutMs,
  MAX_ACTION_TIMEOUT_MS,
} from './core/abortable';
export type {
  AbortReason,
  AbortableOutcome,
  RunAbortableOptions,
  TimeoutNormalization,
} from './core/abortable';

export {
  createNativeElementIdentifier,
  findElementByIdentifier,
  findAllByPattern,
  buildTreePath,
  parseTreePath,
  matchesIdentifier,
} from './core/element-identifier';

// React exports
export {
  UIBridgeNativeProvider,
  useUIBridgeNative,
  useUIBridgeNativeOptional,
  useUIBridgeNativeRequired,
  type UIBridgeNativeContextValue,
  type UIBridgeNativeProviderProps,
} from './react/UIBridgeNativeProvider';

export {
  useUIElement,
  useUIElementWithProps,
  type UseUIElementOptions,
  type UseUIElementOptionsBase,
  type UseUIElementOptionsHandlersRequired,
  type UseUIElementOptionsHandlersOptional,
  type UseUIElementWithPropsOptions,
  type UseUIElementReturn,
  type UseUIElementWithPropsReturn,
  type UIBridgeProps,
  type PressHandler,
  type PressNeedingNativeElementType,
} from './react/useUIElement';

export {
  useUIComponent,
  useUIComponentAction,
  type ComponentActionDef,
  type UseUIComponentOptions,
  type UseUIComponentReturn,
} from './react/useUIComponent';

export {
  useUIBridge,
  useUIBridgeRequired,
  type UseUIBridgeReturn,
  type ComponentActionRequest,
  type ComponentActionResponse,
} from './react/useUIBridge';

export { useUIBridgeModal, type UseUIBridgeModalOptions } from './react/useUIBridgeModal';

// Route awareness — report the router's route TEMPLATE as `page.route`, plus
// the per-router helpers that derive one without leaking user input.
export { useRouteAwareness, type UseRouteAwarenessOptions } from './react/useRouteAwareness';
export {
  expoRouterPattern,
  expoRouterRouteStack,
  reactNavigationPattern,
  isExpoRouterUnmatched,
  type NavigationStateLike,
  type ReactNavigationPatternOptions,
} from './react/routePattern';

export {
  useUIBridgeToast,
  useToastRecorder,
  type UseUIBridgeToastOptions,
  type ToastRecorderInput,
} from './react/useUIBridgeToast';

// IR annotation wrappers — runtime-no-op render-children-only components.
// Build-time IR extractor (in @qontinui/ui-bridge-auto) reads these JSX tags
// to derive the page IR. Their props mirror the IR schema; the runtime
// implementation just renders children, so wrapping any subtree in <State>
// or <TransitionTo> never changes UI behavior.
export {
  State,
  TransitionTo,
  type StateProps,
  type TransitionToProps,
  type StateAnnotationRequiredElement,
} from './react/StateAnnotation';

// Tracker classes (modal/toast/undo) — usually consumed via hooks but exported
// so non-React contexts (e.g. unit tests, custom enrichers) can instantiate them.
export { ModalDetector } from './modal/modal-detector';
export type { ModalPushInput } from './modal/modal-detector';
export { ToastCapture } from './toast/toast-capture';
export type { ToastRecordInput, ToastCaptureConfig } from './toast/toast-capture';
export { UndoTracker } from './undo';
export type { ActionRecord, DeclaredUndoState, UndoTrackerConfig } from './undo';

// Control exports
export {
  type ControlActionRequest,
  type ControlActionResponse,
  type ComponentActionRequest as ControlComponentActionRequest,
  type ComponentActionResponse as ControlComponentActionResponse,
  type WaitResult,
  type NativeActionExecutor,
  type ActionExecutionOptions,
  type TypeActionParams,
  type ScrollActionParams,
  type ScrollIntoViewActionParams,
  type SwipeActionParams,
  type PressActionParams,
} from './control/types';

export {
  DefaultNativeActionExecutor,
  createNativeActionExecutor,
  NativeActionError,
} from './control/action-executor';

// Server exports
export {
  type NativeServerConfig,
  type RouteDefinition,
  type APIResponse,
  type HandlerContext,
  type HandlerFunction,
  type NativeServerHandlers,
  type ElementBoundReport,
  type NavigationProvider,
  type ScreenshotProvider,
  type KeepAwakeProvider,
  type RouteProvider,
  type FillFormFieldInput,
  type FillFormFieldResult,
  type FillFormRequest,
  type FillFormResponse,
  UI_BRIDGE_NATIVE_ROUTES,
} from './server/types';

export { createServerHandlers } from './server/handlers';

export {
  NativeUIBridgeServer,
  createNativeServer,
  // The envelope-code → HTTP-status mapping `handleRequest` uses. Exported
  // because a consumer implementing `ServerAdapter` for their chosen RN HTTP
  // library needs the same mapping to answer consistently. This package is the
  // only native surface with a server: `@qontinui/ui-bridge/native` publishes
  // none from 0.41.0 (plan
  // `2026-11-02-ui-bridge-native-entry-serves-an-ungated-network-port`).
  httpStatusForResponse,
  type HTTPRequest,
  type HTTPResponse,
  // What `preflightNetworkRequest` takes: the header block, before any body is read.
  type NetworkRequestHead,
  type RequestHandler,
  type ServerAdapter,
  type WebSocketServerAdapter,
  type WebSocketUpgradeDecision,
} from './server/http-server';

export {
  PairingError,
  PAIRING_STORE_IDENTITY,
  PAIRING_SUSPENDED_MESSAGE,
  PAIRING_STORE_CHANGED_MESSAGE,
  PAIRING_TOKEN_UNUSABLE_MESSAGE,
  UI_BRIDGE_AUTH_HEADER,
  SIGNATURE_WINDOW_MS,
  PAIRING_CODE_TTL_MS,
  PAIRING_CODE_MAX_ATTEMPTS,
  SIGNED_BODY_MAX_CHARS,
  SIGNED_METHOD_MAX_CHARS,
  SIGNED_TARGET_MAX_CHARS,
  SIGNATURE_BACKOFF_BASE_MS,
  SIGNATURE_BACKOFF_MAX_MS,
  SIGNATURE_BACKOFF_PEERS_MAX,
  canonicalSignatureInput,
  signUIBridgeRequest,
  isLoopbackAddress,
  isLoopbackHost,
  type PairingStore,
  type PairingState,
  type PairingDisarmReason,
  type PairingErrorCode,
  type ArmedPairingCode,
} from './server/pairing';

export { buildUpgradeResponse, computeAcceptKey } from './server/ws-protocol';
export { bindWithRetry, isAddrInUseError } from './server/bind-retry';
export type { BindWithRetryOptions } from './server/bind-retry';
export { WebSocketConnection } from './server/ws-connection';
export type { WebSocketMessageHandler } from './server/ws-connection';
export { WebSocketEventBridge } from './server/ws-event-bridge';
export type {
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcEvent,
  JsonRpcBatchRequest,
  JsonRpcBatchResponse,
} from './server/ws-types';

// Design exports
export {
  type ExtendedComputedStyles,
  type StyleDiff,
  type StateStyles,
  type ElementDesignData,
  type PseudoElementStyles,
  type ResponsiveSnapshot,
  type FlattenedNativeStyle,
  type NativeStateStyles,
  type NativeInteractionStateName,
} from './design/design-types';

export {
  mapNativeStyleToExtended,
  getNativeElementDesignData,
  captureNativeStateVariations,
  captureNativeResponsiveSnapshot,
} from './design/design-inspector-native';

export { createDesignHandlers, type NativeDesignHandlers } from './server/design-handlers';
export type {
  DesignAuditCoreModule,
  NativeDesignAuditResponse,
  NativeStyleGuideDesignAuditReport,
  NativeHeuristicDesignAuditReport,
  NativeHeuristicCoverage,
} from './server/design-audit-native';

// Debug exports
export { UIBridgeInspector, type UIBridgeInspectorProps } from './debug/inspector';

// Transport exports (cloud relay + mDNS announcer)
export * from './transport';
