/**
 * Native Action Executor
 *
 * Executes actions on registered native elements and components.
 * In React Native, we execute actions by calling prop handlers directly
 * (onPress, onChangeText, etc.) rather than simulating DOM events.
 */

import type { NativeUIBridgeRegistry } from '../core/registry';
import type {
  NativeStandardAction,
  NativeFindRequest,
  NativeFindResponse,
  DiscoveredNativeElement,
  WaitOptions,
} from '../core/types';
import { findElementByIdentifier } from '../core/element-identifier';
// Phase 3 (plan 2026-08-20-ui-bridge-action-declaration-shape). The ONE
// implementation, shared with the web executor. `src/core/abortable.ts` has no
// imports and touches no DOM API — only `AbortController`/`setTimeout`, both
// present in React Native — so this intra-package edge is safe for the RN
// bundle and is what keeps the abandonment semantics from drifting between the
// two channels.
import { runAbortable, normalizeActionTimeoutMs, inertAbortSignal } from '../../core/abortable';
// Phase 2 (same plan). Same reasoning as `runAbortable` above: the ONE
// validator implementation, shared with the web executor, so the documented
// subset cannot drift between the two channels. `core/param-schema.ts` has no
// imports and touches no DOM API.
import { getDefaultParamValidationMode } from '../../core/param-schema';
// Plan 2026-12-06-game-bridge-followups-scene-adapter, Phase 3: the ONE gate
// every custom-action door calls. `core/param-gate.ts` imports only
// `param-schema.ts`, so the same reasoning holds.
import { gateActionParams, ParamGateRefusalError } from '../../core/param-gate';
// Plan 2026-10-22-runner-ui-bridge-makes-an-agent-guess-its-own-vocabulary,
// Phase 8. Same reasoning as above: `control/actionVocabulary.ts` has no
// imports and touches no DOM API, so the ONE "did you mean" table is shared.
import { describeUnknownAction, UnknownActionError } from '../../control/actionVocabulary';
import type {
  ControlActionRequest,
  ControlActionResponse,
  ComponentActionRequest,
  ComponentActionResponse,
  ComponentActionInvokeOptions,
  WaitResult,
  NativeActionExecutor,
  TypeActionParams,
  ScrollActionParams,
  SwipeActionParams,
  PressActionParams,
} from './types';

/**
 * Every verb `performAction`'s switch implements — the element's accepted
 * list when it advertises none (keep in step with `NativeStandardAction` and
 * the switch below).
 */
const NATIVE_STANDARD_ACTIONS: readonly NativeStandardAction[] = [
  'press',
  'longPress',
  'doubleTap',
  'type',
  'clear',
  'focus',
  'blur',
  'scroll',
  'swipe',
  'toggle',
];

/**
 * Default wait options
 */
const DEFAULT_WAIT_OPTIONS: Required<WaitOptions> = {
  visible: true,
  enabled: true,
  focused: false,
  state: {},
  timeout: 10000,
  interval: 100,
};

/**
 * Sleep for a duration
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Default native action executor implementation
 */
export class DefaultNativeActionExecutor implements NativeActionExecutor {
  constructor(private registry: NativeUIBridgeRegistry) {}

  /**
   * Execute an action on an element
   */
  async executeAction(
    elementId: string,
    request: ControlActionRequest
  ): Promise<ControlActionResponse> {
    const startTime = Date.now();
    let waitDurationMs = 0;

    try {
      // Find the element
      let registered = this.registry.getElement(elementId);

      // If not in registry, try by identifier
      if (!registered) {
        registered = findElementByIdentifier(elementId) ?? undefined;
      }

      if (!registered) {
        return {
          success: false,
          error: `Element not found: ${elementId}`,
          durationMs: Date.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }

      // Wait for conditions if specified
      if (request.waitOptions) {
        const waitResult = await this.waitForElementInternal(registered.id, request.waitOptions);
        waitDurationMs = waitResult.waitedMs;
        if (!waitResult.met) {
          return {
            success: false,
            error: waitResult.error || 'Wait condition not met',
            durationMs: Date.now() - startTime,
            timestamp: Date.now(),
            requestId: request.requestId,
            waitDurationMs,
          };
        }
      }

      // Execute the action
      const result = await this.performAction(registered, request.action, request.params);

      return {
        success: true,
        elementState: registered.getState(),
        result,
        durationMs: Date.now() - startTime,
        timestamp: Date.now(),
        requestId: request.requestId,
        waitDurationMs,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        // A param-gate refusal answers its own code: nothing was dispatched.
        ...(error instanceof ParamGateRefusalError ? { code: error.refusal.errorCode } : {}),
        ...(error instanceof UnknownActionError
          ? {
              code: error.code,
              ...(error.didYouMean !== undefined ? { didYouMean: error.didYouMean } : {}),
            }
          : {}),
        stack: error instanceof Error ? error.stack : undefined,
        durationMs: Date.now() - startTime,
        timestamp: Date.now(),
        requestId: request.requestId,
        waitDurationMs,
      };
    }
  }

  /**
   * Perform an action on an element
   */
  private async performAction(
    element: ReturnType<NativeUIBridgeRegistry['getElement']>,
    action: NativeStandardAction | string,
    params?: Record<string, unknown>
  ): Promise<unknown> {
    if (!element) {
      throw new Error('Element not found');
    }

    const props = element.props || {};

    // Check for custom action first
    if (element.customActions && action in element.customActions) {
      // The options bag is ALWAYS supplied — `ActionHandlerOptions` promises
      // it, and a handler written the documented way (`(params, { signal }) =>
      // …`) throws on `undefined`. An element action carries no cancellation
      // source, so the signal is inert; see `inertAbortSignal`.
      const custom = element.customActions[action];
      // The action's published `paramSchema` is validated first, in the
      // process-wide mode — the ONE gate every custom-action door calls.
      const gate = gateActionParams(custom.paramSchema, params, getDefaultParamValidationMode(), {
        action,
        ownerKind: 'element',
        ownerId: element.id,
        logTag: '[ui-bridge-native]',
      });
      if (!gate.ok) throw new ParamGateRefusalError(gate);
      return custom.handler(params, { signal: inertAbortSignal() });
    }

    // Execute standard actions
    switch (action) {
      case 'press':
        return this.performPress(props, params as PressActionParams | undefined);

      case 'longPress':
        return this.performLongPress(props, params as PressActionParams | undefined);

      case 'doubleTap':
        return this.performDoubleTap(props);

      case 'type':
        return this.performType(element, props, params as unknown as TypeActionParams);

      case 'clear':
        return this.performClear(element, props);

      case 'focus':
        return this.performFocus(element);

      case 'blur':
        return this.performBlur(element);

      case 'scroll':
        return this.performScroll(props, params as ScrollActionParams | undefined);

      case 'swipe':
        return this.performSwipe(props, params as unknown as SwipeActionParams);

      case 'toggle':
        return this.performToggle(props);

      default: {
        const custom = Object.keys(element.customActions ?? {});
        const own = [...(element.actions ?? []), ...custom];
        throw new UnknownActionError(
          describeUnknownAction(action, {
            elementId: element.id,
            accepted: own.length > 0 ? own : [...NATIVE_STANDARD_ACTIONS, ...custom],
          })
        );
      }
    }
  }

  /**
   * Perform press action
   */
  private async performPress(
    props: Record<string, unknown>,
    params?: PressActionParams
  ): Promise<void> {
    // Try different press handlers in order of preference
    const handlers = ['onPress', 'onPressIn', 'onResponderRelease'];

    for (const handler of handlers) {
      if (typeof props[handler] === 'function') {
        // Create a synthetic event object
        const event = this.createPressEvent(params);
        (props[handler] as (event: unknown) => void)(event);
        return;
      }
    }

    throw new Error('No press handler found on element');
  }

  /**
   * Perform long press action
   */
  private async performLongPress(
    props: Record<string, unknown>,
    params?: PressActionParams
  ): Promise<void> {
    if (typeof props.onLongPress === 'function') {
      const event = this.createPressEvent(params);
      (props.onLongPress as (event: unknown) => void)(event);
      return;
    }

    throw new Error('No long press handler found on element');
  }

  /**
   * Perform double tap action
   */
  private async performDoubleTap(props: Record<string, unknown>): Promise<void> {
    // First try dedicated double tap handler
    if (typeof props.onDoubleTap === 'function') {
      (props.onDoubleTap as () => void)();
      return;
    }

    // Fall back to calling press twice
    if (typeof props.onPress === 'function') {
      const event = this.createPressEvent();
      (props.onPress as (event: unknown) => void)(event);
      await sleep(50);
      (props.onPress as (event: unknown) => void)(event);
      return;
    }

    throw new Error('No press handler found for double tap');
  }

  /**
   * Perform type action
   */
  private async performType(
    element: ReturnType<NativeUIBridgeRegistry['getElement']>,
    props: Record<string, unknown>,
    params: TypeActionParams
  ): Promise<void> {
    if (!params?.text) {
      throw new Error('Type action requires text parameter');
    }

    // Clear first if requested
    if (params.clearFirst) {
      await this.performClear(element, props);
    }

    // Type character by character if delay specified
    if (params.delay && params.delay > 0) {
      const currentValue = (element?.getState().value || '') as string;
      for (const char of params.text) {
        const newValue = currentValue + char;
        if (typeof props.onChangeText === 'function') {
          (props.onChangeText as (text: string) => void)(newValue);
        }
        await sleep(params.delay);
      }
    } else {
      // Type all at once
      if (typeof props.onChangeText === 'function') {
        (props.onChangeText as (text: string) => void)(params.text);
      } else if (typeof props.onChange === 'function') {
        (props.onChange as (event: { nativeEvent: { text: string } }) => void)({
          nativeEvent: { text: params.text },
        });
      } else {
        throw new Error('No text change handler found on element');
      }
    }

    // Update element state
    if (element) {
      this.registry.updateElementState(element.id, { value: params.text });
    }
  }

  /**
   * Perform clear action
   */
  private async performClear(
    element: ReturnType<NativeUIBridgeRegistry['getElement']>,
    props: Record<string, unknown>
  ): Promise<void> {
    if (typeof props.onChangeText === 'function') {
      (props.onChangeText as (text: string) => void)('');
    } else if (typeof props.onChange === 'function') {
      (props.onChange as (event: { nativeEvent: { text: string } }) => void)({
        nativeEvent: { text: '' },
      });
    }

    // Update element state
    if (element) {
      this.registry.updateElementState(element.id, { value: '' });
    }
  }

  /**
   * Perform focus action
   */
  private async performFocus(
    element: ReturnType<NativeUIBridgeRegistry['getElement']>
  ): Promise<void> {
    if (element?.ref.current && 'focus' in element.ref.current) {
      (element.ref.current as { focus: () => void }).focus();
    }

    // Update element state
    if (element) {
      this.registry.updateElementState(element.id, { focused: true });
    }
  }

  /**
   * Perform blur action
   */
  private async performBlur(
    element: ReturnType<NativeUIBridgeRegistry['getElement']>
  ): Promise<void> {
    if (element?.ref.current && 'blur' in element.ref.current) {
      (element.ref.current as { blur: () => void }).blur();
    }

    // Update element state
    if (element) {
      this.registry.updateElementState(element.id, { focused: false });
    }
  }

  /**
   * Perform scroll action
   */
  private async performScroll(
    props: Record<string, unknown>,
    params?: ScrollActionParams
  ): Promise<void> {
    if (typeof props.onScroll === 'function') {
      const event = {
        nativeEvent: {
          contentOffset: params?.offset || { x: 0, y: 0 },
        },
      };
      (props.onScroll as (event: unknown) => void)(event);
    }
  }

  /**
   * Perform swipe action
   */
  private async performSwipe(
    props: Record<string, unknown>,
    params: SwipeActionParams
  ): Promise<void> {
    if (!params?.direction) {
      throw new Error('Swipe action requires direction parameter');
    }

    // Try dedicated swipe handlers
    const handlerMap: Record<string, string> = {
      left: 'onSwipeLeft',
      right: 'onSwipeRight',
      up: 'onSwipeUp',
      down: 'onSwipeDown',
    };

    const handler = handlerMap[params.direction];
    if (handler && typeof props[handler] === 'function') {
      (props[handler] as () => void)();
      return;
    }

    // Fall back to generic swipe handler
    if (typeof props.onSwipe === 'function') {
      (props.onSwipe as (direction: string) => void)(params.direction);
    }
  }

  /**
   * Perform toggle action
   */
  private async performToggle(props: Record<string, unknown>): Promise<void> {
    // For Switch components
    if (typeof props.onValueChange === 'function') {
      const currentValue = props.value as boolean;
      (props.onValueChange as (value: boolean) => void)(!currentValue);
      return;
    }

    // Fall back to press
    if (typeof props.onPress === 'function') {
      (props.onPress as () => void)();
      return;
    }

    throw new Error('No toggle handler found on element');
  }

  /**
   * Create a synthetic press event
   */
  private createPressEvent(params?: PressActionParams): object {
    return {
      nativeEvent: {
        locationX: params?.position?.x ?? 0,
        locationY: params?.position?.y ?? 0,
        timestamp: Date.now(),
      },
      persist: () => {},
    };
  }

  /**
   * Execute a component action
   */
  async executeComponentAction(
    componentId: string,
    request: ComponentActionRequest,
    options: ComponentActionInvokeOptions = {}
  ): Promise<ComponentActionResponse> {
    const startTime = Date.now();

    try {
      const component = this.registry.getComponent(componentId);

      if (!component) {
        return {
          success: false,
          error: `Component not found: ${componentId}`,
          durationMs: Date.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }

      // Find the action
      const action = component.actions.find((a) => a.id === request.action);

      if (!action) {
        return {
          success: false,
          error: `Action not found: ${request.action}`,
          durationMs: Date.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }

      // `timeoutMs` is WIRE data — the HTTP entry point forwards it verbatim
      // from a JSON body — so it is validated and clamped here, before it can
      // reach a timer. See `normalizeActionTimeoutMs` for the policy (0
      // abandons on the next tick; negative / NaN / non-numeric are refused;
      // anything above 24h is clamped, because past 2^31-1 `setTimeout` wraps
      // negative and fires immediately).
      const timeout = normalizeActionTimeoutMs(request.timeoutMs);
      if (!timeout.ok) {
        return {
          success: false,
          error: `Action "${request.action}" on component "${componentId}" was rejected: ${timeout.reason}.`,
          durationMs: Date.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }
      const timeoutMs = timeout.timeoutMs;

      // Phase 2: `paramSchema` is published to agents, so it has to mean
      // something. Validate BEFORE the handler runs — a rejection after a
      // side-effect is not a rejection. Prose `error` plus the gate's `code`
      // rather than structured `failureDetails` — this tree's response type
      // has no such field. See `ComponentActionInvokeOptions.paramValidation`.
      const gate = gateActionParams(
        action.paramSchema,
        request.params,
        options.paramValidation ?? getDefaultParamValidationMode(),
        {
          action: request.action,
          ownerKind: 'component',
          ownerId: componentId,
          logTag: '[ui-bridge-native]',
        }
      );
      if (!gate.ok) {
        return {
          success: false,
          error: gate.message,
          durationMs: Date.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }

      // The handler is *given* a signal (cooperative cancellation) and is
      // *raced* against it (enforced abandonment) — a handler that ignores its
      // signal must still be abandonable at the caller. Phase 3 of plan
      // 2026-08-20-ui-bridge-action-declaration-shape.
      const outcome = await runAbortable((signal) => action.handler(request.params, { signal }), {
        signal: options.signal,
        timeoutMs,
      });

      if (outcome.aborted) {
        // NOTE: this tree's `ComponentActionResponse` has no `failureDetails`
        // field and this package ships no diagnostics module, so the
        // cancellation surfaces as a prose `error` rather than through
        // `buildActionFailureDetails('UB-ACTION-FAILED', ...)` the way the web
        // seam does. Giving the native channel structured failure details is a
        // separate change, not Phase 3.
        return {
          success: false,
          error:
            outcome.reason === 'timeout'
              ? `Action "${request.action}" on component "${componentId}" was abandoned after its ${timeoutMs}ms timeout elapsed.`
              : `Action "${request.action}" on component "${componentId}" was cancelled by the caller's abort signal.`,
          durationMs: Date.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }

      return {
        success: true,
        result: outcome.result,
        durationMs: Date.now() - startTime,
        timestamp: Date.now(),
        requestId: request.requestId,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        durationMs: Date.now() - startTime,
        timestamp: Date.now(),
        requestId: request.requestId,
      };
    }
  }

  /**
   * Find elements
   */
  async find(request: NativeFindRequest): Promise<NativeFindResponse> {
    const startTime = Date.now();

    const allElements = this.registry.getAllElements();
    let filtered = allElements;

    // Filter by type
    if (request.types && request.types.length > 0) {
      filtered = filtered.filter((e) => request.types!.includes(e.type));
    }

    // Filter by testID pattern
    if (request.testIdPattern) {
      const regex = new RegExp(request.testIdPattern.replace(/\*/g, '.*').replace(/\?/g, '.'));
      filtered = filtered.filter((e) => {
        const identifier = e.getIdentifier();
        return identifier.testId && regex.test(identifier.testId);
      });
    }

    // Filter by accessibility label pattern
    if (request.accessibilityLabelPattern) {
      const regex = new RegExp(
        request.accessibilityLabelPattern.replace(/\*/g, '.*').replace(/\?/g, '.')
      );
      filtered = filtered.filter((e) => {
        const identifier = e.getIdentifier();
        return identifier.accessibilityLabel && regex.test(identifier.accessibilityLabel);
      });
    }

    // Filter by visibility
    if (request.visibleOnly) {
      filtered = filtered.filter((e) => e.getState().visible);
    }

    // Apply limit
    if (request.limit && request.limit > 0) {
      filtered = filtered.slice(0, request.limit);
    }

    // Map to discovered elements
    const elements: DiscoveredNativeElement[] = filtered.map((e) => ({
      id: e.id,
      type: e.type,
      identifier: e.getIdentifier(),
      state: e.getState(),
      actions: e.actions,
      label: e.label,
    }));

    return {
      elements,
      total: elements.length,
      durationMs: Date.now() - startTime,
      timestamp: Date.now(),
    };
  }

  /**
   * Wait for element conditions
   */
  async waitForElement(elementId: string, options: WaitOptions): Promise<WaitResult> {
    return this.waitForElementInternal(elementId, options);
  }

  /**
   * Internal wait implementation
   */
  private async waitForElementInternal(
    elementId: string,
    options: WaitOptions
  ): Promise<WaitResult> {
    const opts = { ...DEFAULT_WAIT_OPTIONS, ...options };
    const startTime = Date.now();

    while (Date.now() - startTime < opts.timeout) {
      const element = this.registry.getElement(elementId);

      if (!element) {
        await sleep(opts.interval);
        continue;
      }

      const state = element.getState();

      // Check conditions
      let conditionsMet = true;

      if (opts.visible && !state.visible) {
        conditionsMet = false;
      }

      if (opts.enabled && !state.enabled) {
        conditionsMet = false;
      }

      if (opts.focused && !state.focused) {
        conditionsMet = false;
      }

      // Check custom state conditions
      if (opts.state && Object.keys(opts.state).length > 0) {
        const stateRecord = state as unknown as Record<string, unknown>;
        for (const [key, value] of Object.entries(opts.state)) {
          if (stateRecord[key] !== value) {
            conditionsMet = false;
            break;
          }
        }
      }

      if (conditionsMet) {
        return {
          met: true,
          waitedMs: Date.now() - startTime,
          state,
        };
      }

      await sleep(opts.interval);
    }

    return {
      met: false,
      waitedMs: Date.now() - startTime,
      error: `Timeout waiting for conditions on element: ${elementId}`,
    };
  }
}

/**
 * Create a native action executor
 */
export function createNativeActionExecutor(registry: NativeUIBridgeRegistry): NativeActionExecutor {
  return new DefaultNativeActionExecutor(registry);
}
