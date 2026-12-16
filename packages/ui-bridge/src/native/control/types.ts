/**
 * UI Bridge Native Control Types
 *
 * Types for action execution and control operations.
 */

import type {
  NativeActionRequest,
  NativeActionResponse,
  NativeFindRequest,
  NativeFindResponse,
  NativeElementState,
  WaitOptions,
} from '../core/types';
// Phase 2 (plan 2026-08-20-ui-bridge-action-declaration-shape). Same-package
// edge to the ONE validator implementation — see `native/control/action-executor.ts`.
import type { ParamValidationMode } from '../../core/param-schema';

/**
 * Extended action request with control-specific options
 */
export interface ControlActionRequest extends NativeActionRequest {
  /** Request ID for correlation */
  requestId?: string;
  /** Capture snapshot after action */
  captureAfter?: boolean;
  /** Retry options */
  retryOptions?: {
    maxRetries?: number;
    retryDelay?: number;
  };
}

/**
 * Extended action response with control-specific data
 */
export interface ControlActionResponse extends NativeActionResponse {
  /** Request ID for correlation */
  requestId?: string;
  /** `UNKNOWN_ACTION` when the element does not implement the requested verb. */
  code?: string;
  /** On an `UNKNOWN_ACTION` refusal, the verb the caller most likely meant. */
  didYouMean?: string;
  /** Retry count */
  retryCount?: number;
}

/**
 * Component action request
 */
export interface ComponentActionRequest {
  /** Action to execute */
  action: string;
  /** Action parameters */
  params?: Record<string, unknown>;
  /** Request ID for correlation */
  requestId?: string;
  /**
   * Abandon the action if it has not produced a result within this many
   * milliseconds (plan `2026-08-20-ui-bridge-action-declaration-shape`,
   * Phase 3). Omitted = no timeout.
   *
   * The wire-reachable half of cancellation: an `AbortSignal` cannot be
   * JSON-serialized, so an HTTP caller has no other way to call off a hung
   * handler. In-process callers should prefer the `{ signal }` option bag on
   * `executeComponentAction`; whichever fires first wins.
   *
   * Abandonment does not depend on the handler observing its signal — the
   * executor races the handler promise.
   *
   * **Validated and clamped at the executor**, so no wire caller reaches a
   * timer unchecked: `0` abandons on the next tick; a negative, `NaN`,
   * infinite or non-numeric value is REFUSED (the response is `success: false`
   * naming `timeoutMs`); anything above 24h is clamped, because past 2^31-1
   * `setTimeout` wraps negative and fires immediately. See
   * `core/abortable.ts` `normalizeActionTimeoutMs`.
   */
  timeoutMs?: number;
}

/**
 * Per-invocation options for `NativeActionExecutor.executeComponentAction`.
 *
 * In-process only — nothing here survives JSON serialization, which is why the
 * wire-reachable timeout lives on {@link ComponentActionRequest} instead.
 *
 * Mirrors `src/control/types.ts` `ComponentActionInvokeOptions`.
 */
export interface ComponentActionInvokeOptions {
  /**
   * Cancellation signal owned by the caller. Aborting it abandons the
   * invocation whether or not the handler observes the signal it is given.
   */
  signal?: AbortSignal;
  /**
   * What to do when `params` violate the action's declared `paramSchema`
   * (Phase 2). Omitted = `getDefaultParamValidationMode()`, which starts at
   * `'warn'`. Deliberately NOT on {@link ComponentActionRequest}: enforcement
   * is a deployment's policy, not the validated caller's to switch off.
   *
   * NOTE: this tree's {@link ComponentActionResponse} carries no
   * `failureDetails`, so an enforced rejection surfaces as a prose `error`
   * naming each offending param — the same limitation Phase 3's cancellation
   * path hit here. Giving the native channel structured failure details is a
   * separate change.
   */
  paramValidation?: ParamValidationMode;
}

/**
 * Component action response
 */
export interface ComponentActionResponse {
  /** Whether the action succeeded */
  success: boolean;
  /** Result of the action */
  result?: unknown;
  /** Error message if failed */
  error?: string;
  /** Stack trace if failed */
  stack?: string;
  /** Duration in milliseconds */
  durationMs: number;
  /** Timestamp */
  timestamp: number;
  /** Request ID for correlation */
  requestId?: string;
}

/**
 * Wait result
 */
export interface WaitResult {
  /** Whether conditions were met */
  met: boolean;
  /** Time spent waiting in milliseconds */
  waitedMs: number;
  /** Final element state */
  state?: NativeElementState;
  /** Error message if failed */
  error?: string;
}

/**
 * Native action executor interface
 */
export interface NativeActionExecutor {
  /**
   * Execute an action on an element
   */
  executeAction(elementId: string, request: ControlActionRequest): Promise<ControlActionResponse>;

  /**
   * Execute a component action
   */
  executeComponentAction(
    componentId: string,
    request: ComponentActionRequest,
    options?: ComponentActionInvokeOptions
  ): Promise<ComponentActionResponse>;

  /**
   * Find elements
   */
  find(request: NativeFindRequest): Promise<NativeFindResponse>;

  /**
   * Wait for element conditions
   */
  waitForElement(elementId: string, options: WaitOptions): Promise<WaitResult>;
}

/**
 * Page navigation request
 */
export interface PageNavigateRequest {
  /** URL to navigate to */
  url: string;
  /**
   * Optional navigation mode (F1), as the web SDK reads it: `"hard"` does a
   * full reload even when a navigate-handler is registered; `"soft"` uses
   * `history.pushState` + synthetic events; omitted is a registered
   * navigate-handler's client-side push (answered `mode: "soft"`,
   * `hard: false`), else a full reload. Native platforms return
   * `NOT_SUPPORTED` regardless of mode.
   */
  mode?: 'hard' | 'soft';
  /** Legacy pre-F1 flag (see `mode`). */
  hard?: boolean;
}

/**
 * Page navigation response
 */
export interface PageNavigationResponse {
  /** Whether the navigation succeeded */
  success: boolean;
  /** Current URL after navigation */
  url?: string;
  /** Whether a full reload was used — the only reload witness (F1). */
  hard?: boolean;
  /** The path taken, `"hard"` or `"soft"` (F1); see `hard` for a reload. */
  mode?: 'hard' | 'soft';
  /** Timestamp */
  timestamp: number;
}

/**
 * Action execution options
 */
export interface ActionExecutionOptions {
  /** Timeout in milliseconds */
  timeout?: number;
  /** Whether to wait for element to be ready */
  waitForReady?: boolean;
  /** Custom wait conditions */
  waitOptions?: WaitOptions;
}

/**
 * Type action params
 */
export interface TypeActionParams {
  /** Text to type */
  text: string;
  /** Typing delay between characters (ms) */
  delay?: number;
  /** Clear existing text first */
  clearFirst?: boolean;
}

/**
 * Scroll action params
 */
export interface ScrollActionParams {
  /** Scroll offset */
  offset?: { x: number; y: number };
  /** Scroll to specific position */
  position?: { x: number; y: number };
  /** Animate the scroll */
  animated?: boolean;
}

/**
 * Swipe action params
 */
export interface SwipeActionParams {
  /** Swipe direction */
  direction: 'up' | 'down' | 'left' | 'right';
  /** Swipe distance (in points) */
  distance?: number;
  /** Swipe duration (ms) */
  duration?: number;
}

/**
 * Press action params
 */
export interface PressActionParams {
  /** Position relative to element */
  position?: { x: number; y: number };
  /** Press duration (ms) for long press */
  duration?: number;
}
