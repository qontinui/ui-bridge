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
  type ElementBbox,
  type NativeElementType,
  type NativeStandardAction,
  type NativeCustomAction,
  type RegisteredNativeElement,
  type RegisteredNativeComponent,
  type NativeComponentAction,
  type NativeActionRequest,
  type NativeActionResponse,
  type NativeBridgeSnapshot,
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
  setGlobalRegistry,
  getGlobalRegistry,
  resetGlobalRegistry,
  type RegisterElementOptions,
  type RegisterComponentOptions,
  type UpdateComponentMetaOptions,
  type NativeRegistryConfig,
} from './core/registry';

// Action declarations: effect annotation, param validation, cancellation
// (plan `2026-08-20-ui-bridge-action-declaration-shape`, Phases 2-4).
//
// These were reachable only from the `./native/core` subpath, because this file uses an explicit export list and was never updated.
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
  STANDARD_ACTION_EFFECTS,
  standardActionEffect,
} from './core/action-effect';

export {
  validateActionParams,
  formatParamValidationFailure,
  DEFAULT_PARAM_VALIDATION_MODE,
  getDefaultParamValidationMode,
  setDefaultParamValidationMode,
  resetDefaultParamValidationMode,
} from '../core/param-schema';
export type {
  ParamSchemaKeyword,
  ParamSchemaIssue,
  ParamValidationResult,
  ParamValidationMode,
} from '../core/param-schema';
// The ONE param gate every custom-action door calls (plan
// 2026-12-06-game-bridge-followups-scene-adapter, Phase 3).
export { gateActionParams, ParamGateRefusalError } from '../core/param-gate';
export type { ParamGateSubject, ParamGateVerdict, ParamGateRefusal } from '../core/param-gate';

export {
  runAbortable,
  inertAbortSignal,
  normalizeActionTimeoutMs,
  MAX_ACTION_TIMEOUT_MS,
} from '../core/abortable';
export type {
  AbortReason,
  AbortableOutcome,
  RunAbortableOptions,
  TimeoutNormalization,
} from '../core/abortable';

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
  type UseUIElementOptionsPressNeedingForbidden,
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
  type SwipeActionParams,
  type PressActionParams,
} from './control/types';

export { DefaultNativeActionExecutor, createNativeActionExecutor } from './control/action-executor';

// Debug exports
export { UIBridgeInspector, type UIBridgeInspectorProps } from './debug/inspector';
