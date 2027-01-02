/**
 * UI Bridge Native Server Handlers
 *
 * Request handlers for the HTTP API endpoints.
 */

import {
  type NativeUIBridgeRegistry,
  computeInViewport,
  computeVisibility,
  extractHandlerNames,
  matchesCurrentRoute,
  projectBbox,
} from '../core/registry';
import { projectVisionFields } from '../core/vision-fields';
import { foldOutcomes, type AssertionOutcome } from '../observation/outcome';
import { isUnknownCode, type UnknownCode } from '../observation/observation';
import type { NativeElementType, NativeLayout, NativeModalInfo, WorkflowStep } from '../core/types';
import type {
  ControlActionRequest,
  ControlActionResponse,
  NativeActionExecutor,
} from '../control/types';
import type {
  APIResponse,
  ConsoleErrorsResponse,
  DismissModalResponse,
  FillFormFieldInput,
  FillFormFieldResult,
  FillFormResponse,
  HandlerContext,
  NativeServerHandlers,
  NetworkRequestsResponse,
  PushModalRequest,
  PushModalResponse,
  TapAtResponse,
} from './types';
import { createDesignHandlers } from './design-handlers';
import type { ConsoleErrorBuffer, NetworkRequestBuffer } from './observability';
import { diagnosePageHealth, pageHealthUnknown, type PageHealthElement } from './page-health';
import { serializeElementCustomActions } from '../core/element-actions';

/**
 * SDK version string, injected at build time by tsup's `define` and at
 * test time by vitest's `define` (both source from this package's
 * `package.json` `version` field). Surfaced on the `/health` endpoint's
 * `data.uiBridge.version` so external automation agents can fingerprint
 * which on-device SDK build a runner is consuming without parsing the
 * bundle. Mirrors the web SDK's `__SDK_VERSION__` convention in
 * `@qontinui/ui-bridge` (see UIBridgeProviderInit.ts / tsup.config.ts).
 */
declare const __SDK_VERSION__: string;

/**
 * Registry-based text/label match used by the app-agnostic interaction
 * handlers (clickByText / typeInto / findByText). Mirrors the priority order
 * the `find` handler applies to a `query`: label first, then identifier
 * fields (testId / accessibilityLabel / treePath / uiId), then registered
 * handler names. Returns matches sorted by best-priority, then registry
 * insertion order (stable). `visibleOnly` filters to currently-visible
 * elements before scoring.
 *
 * Native has no DOM, so there is no `query` field on `NativeFindRequest`
 * (the executor only filters by type/testId/accessibilityLabel pattern);
 * this helper provides the same free-text matching the `find` handler does
 * for its `query` param, shared so the interaction handlers stay aligned.
 */
function matchElementsByText(
  registry: NativeUIBridgeRegistry,
  text: string,
  opts?: { visibleOnly?: boolean }
): Array<{ id: string; type: NativeElementType; label?: string }> {
  const needle = text.toLowerCase();
  const contains = (v: unknown): boolean =>
    typeof v === 'string' && v.toLowerCase().includes(needle);

  let all = registry.getAllElements();
  if (opts?.visibleOnly) {
    all = all.filter((e) => e.getState().visible);
  }

  const scored: Array<{
    rank: number;
    element: { id: string; type: NativeElementType; label?: string };
  }> = [];

  for (const e of all) {
    let rank = Number.POSITIVE_INFINITY;
    if (contains(e.label)) rank = Math.min(rank, 0);
    const ident = e.getIdentifier();
    if (ident) {
      if (contains(ident.testId)) rank = Math.min(rank, 1);
      if (contains(ident.accessibilityLabel)) rank = Math.min(rank, 1);
      if (contains(ident.treePath)) rank = Math.min(rank, 1);
      if (contains(ident.uiId)) rank = Math.min(rank, 1);
    }
    if (rank === Number.POSITIVE_INFINITY) {
      const handlers = extractHandlerNames(e.props);
      if (handlers.some((h) => h.toLowerCase().includes(needle))) rank = 2;
    }
    if (rank !== Number.POSITIVE_INFINITY) {
      scored.push({ rank, element: { id: e.id, type: e.type, label: e.label } });
    }
  }

  scored.sort((a, b) => a.rank - b.rank);
  return scored.map((s) => s.element);
}

/**
 * Resolve the element's runtime state for the single-element read endpoints,
 * guaranteeing `state.value` is populated for controlled inputs.
 *
 * Why this exists: `setValue`/`type`/`clear` write the new value into
 * `state.value` via `registry.updateElementState`, and `/control/snapshot`
 * reads it straight back. But a controlled `<TextInput value={x} />` carries
 * its value on `props.value` too, and there are windows where `state.value`
 * has not yet been mirrored from the prop (registration before the first
 * `updateElementProps`, or a host that wires `onChangeText` without threading
 * `value` into `useUIElement`). In those windows `GET /control/element/:id`
 * returned `value: undefined` while the snapshot — which benefits from the
 * registry's prop→state mirror on the same element — showed the real value.
 *
 * The fallback keeps the single-element read path consistent with the
 * snapshot: when `state.value` is absent for an input that has a string
 * `props.value`, surface the prop value. Never overwrites an explicit
 * `state.value` (which an action or `onChangeText` set), and only applies to
 * `type: 'input'` so non-inputs that happen to carry a `value` prop are
 * untouched (mirrors the gating in `registry.updateElementProps`).
 */
function resolveElementState(
  element: NonNullable<ReturnType<NativeUIBridgeRegistry['getElement']>>
): ReturnType<NonNullable<ReturnType<NativeUIBridgeRegistry['getElement']>>['getState']> {
  const state = element.getState();
  if (
    element.type === 'input' &&
    state.value === undefined &&
    typeof element.props?.value === 'string'
  ) {
    return { ...state, value: element.props.value as string };
  }
  return state;
}

/**
 * Result of executing a single workflow step. Its verdict is three-state, as
 * the SDK engine's: `passed` (the step ran and held), `failed` (it ran and did
 * not hold), or `unknown` with `code` saying why it could not decide — an
 * assert with no expectation (`no_expectation`), an assert over an empty
 * registry (`producer_not_run`), a step type this build does not execute
 * (`capability_unavailable_in_build`), or a step an earlier failure left
 * unrun (`not_attempted_by_policy`).
 */
interface WorkflowStepResult {
  stepId: string;
  type: string;
  /**
   * The step's verdict. Absent only on a step that checks nothing (a `log`
   * step), which says `inVerdict: false` instead and is left out of the
   * run's fold.
   */
  outcome?: AssertionOutcome;
  /** `false` on a step that checks nothing and so carries no `outcome`. */
  inVerdict?: false;
  /** Present iff `outcome === 'unknown'`. */
  code?: UnknownCode;
  /** Present iff `outcome === 'unknown'`: the human-readable why. */
  unknownDetail?: string;
  result?: unknown;
  error?: string;
  durationMs: number;
}

/**
 * The verdict a `custom` step's handler RESOLVED — the SDK engine's
 * `customStepVerdict` (`@qontinui/ui-bridge` `control/workflow-engine.ts`),
 * copied because native takes no runtime import from the SDK; keep the two
 * in step. `{ success: false }` or `outcome: 'failed'` is a failure;
 * `outcome: 'unknown'` is unknown with its `code` (`not_reported` when that
 * is not an `UnknownCode`); any other `outcome` value is
 * `unknown(not_reported)`; anything else is a pass — the handler ran and did
 * not object.
 */
function customStepVerdict(
  result: unknown
):
  | { outcome: 'failed'; error: string }
  | { outcome: 'unknown'; code: UnknownCode; detail: string }
  | null {
  if (typeof result !== 'object' || result === null) return null;
  const r = result as { success?: unknown; outcome?: unknown; code?: unknown; error?: unknown };
  const error = typeof r.error === 'string' && r.error ? r.error : undefined;
  if (r.success === false || r.outcome === 'failed') {
    return {
      outcome: 'failed',
      error:
        error ??
        (r.success === false
          ? 'Custom handler returned failure'
          : 'Custom handler returned outcome failed'),
    };
  }
  if (r.outcome === 'unknown') {
    return {
      outcome: 'unknown',
      code: isUnknownCode(r.code) ? r.code : 'not_reported',
      detail: error ?? 'Custom handler returned outcome unknown',
    };
  }
  // A verdict the engine cannot read is not a handler that "did not object".
  if (r.outcome !== undefined && r.outcome !== 'passed') {
    return {
      outcome: 'unknown',
      code: 'not_reported',
      detail: `Custom handler returned an unrecognised outcome: ${JSON.stringify(r.outcome) ?? String(r.outcome)}`,
    };
  }
  return null;
}

/**
 * Execute a single workflow step using the registry and executor
 */
async function executeWorkflowStep(
  step: WorkflowStep,
  registry: NativeUIBridgeRegistry,
  executor: NativeActionExecutor
): Promise<WorkflowStepResult> {
  const startTime = Date.now();

  try {
    switch (step.type) {
      case 'element-action': {
        if (!step.target || !step.action) {
          return {
            stepId: step.id,
            type: step.type,
            outcome: 'failed',
            error: 'element-action step requires target and action',
            durationMs: Date.now() - startTime,
          };
        }

        const response = await executor.executeAction(step.target, {
          action: step.action,
          params: step.params,
          waitOptions: step.waitOptions,
        });

        return {
          stepId: step.id,
          type: step.type,
          outcome: response.success ? 'passed' : 'failed',
          result: response.result,
          error: response.error,
          durationMs: Date.now() - startTime,
        };
      }

      case 'component-action': {
        if (!step.target || !step.action) {
          return {
            stepId: step.id,
            type: step.type,
            outcome: 'failed',
            error: 'component-action step requires target and action',
            durationMs: Date.now() - startTime,
          };
        }

        const response = await executor.executeComponentAction(step.target, {
          action: step.action,
          params: step.params,
        });

        return {
          stepId: step.id,
          type: step.type,
          outcome: response.success ? 'passed' : 'failed',
          result: response.result,
          error: response.error,
          durationMs: Date.now() - startTime,
        };
      }

      case 'wait': {
        if (!step.target) {
          return {
            stepId: step.id,
            type: step.type,
            outcome: 'failed',
            error: 'wait step requires target element id',
            durationMs: Date.now() - startTime,
          };
        }

        const waitResult = await executor.waitForElement(
          step.target,
          step.waitOptions || { visible: true, timeout: 10000, interval: 100 }
        );

        return {
          stepId: step.id,
          type: step.type,
          outcome: waitResult.met ? 'passed' : 'failed',
          result: waitResult.state,
          error: waitResult.error,
          durationMs: Date.now() - startTime,
        };
      }

      case 'assert': {
        if (!step.target) {
          return {
            stepId: step.id,
            type: step.type,
            outcome: 'failed',
            error: 'assert step requires target element id',
            durationMs: Date.now() - startTime,
          };
        }

        // An assert with NO `params` is a malformed step and fails, as in the
        // SDK engine (an absent `expectedState`); one with EMPTY `params` is
        // well-formed but has nothing to compare: `unknown(no_expectation)`,
        // never a pass.
        if (!step.params) {
          return {
            stepId: step.id,
            type: step.type,
            outcome: 'failed',
            error: 'assert step requires params (the expected state)',
            durationMs: Date.now() - startTime,
          };
        }
        const expectations = Object.entries(step.params);
        if (expectations.length === 0) {
          return {
            stepId: step.id,
            type: step.type,
            outcome: 'unknown',
            code: 'no_expectation',
            unknownDetail: `assert step on ${step.target} has empty params: there is nothing to judge`,
            durationMs: Date.now() - startTime,
          };
        }

        // Nothing registered: the assert could not look, so a missing target
        // is not a failure. A target missing from a POPULATED registry is.
        if (registry.getAllElements().length === 0) {
          return {
            stepId: step.id,
            type: step.type,
            outcome: 'unknown',
            code: 'producer_not_run',
            unknownDetail: `assert step on ${step.target} ran over an empty element registry`,
            durationMs: Date.now() - startTime,
          };
        }

        const element = registry.getElement(step.target);
        if (!element) {
          return {
            stepId: step.id,
            type: step.type,
            outcome: 'failed',
            error: `Element not found: ${step.target}`,
            durationMs: Date.now() - startTime,
          };
        }

        const state = element.getState();
        const stateRecord = state as unknown as Record<string, unknown>;
        const mismatches: string[] = [];

        for (const [key, value] of expectations) {
          const actual = stateRecord[key];
          const isEqual =
            typeof value === 'object' && value !== null
              ? JSON.stringify(actual) === JSON.stringify(value)
              : actual === value;
          if (!isEqual) {
            mismatches.push(
              `${key}: expected ${JSON.stringify(value)}, got ${JSON.stringify(actual)}`
            );
          }
        }

        return {
          stepId: step.id,
          type: step.type,
          outcome: mismatches.length === 0 ? 'passed' : 'failed',
          result: { state, mismatches },
          error: mismatches.length > 0 ? `Assertion failed: ${mismatches.join('; ')}` : undefined,
          durationMs: Date.now() - startTime,
        };
      }

      case 'custom': {
        if (!step.handler) {
          return {
            stepId: step.id,
            type: step.type,
            outcome: 'failed',
            error: 'custom step requires a handler function',
            durationMs: Date.now() - startTime,
          };
        }

        const result = await step.handler();
        // The handler's own verdict, when it resolved one (`customStepVerdict`).
        const verdict = customStepVerdict(result);
        if (verdict?.outcome === 'failed') {
          return {
            stepId: step.id,
            type: step.type,
            outcome: 'failed',
            result,
            error: verdict.error,
            durationMs: Date.now() - startTime,
          };
        }
        if (verdict?.outcome === 'unknown') {
          return {
            stepId: step.id,
            type: step.type,
            outcome: 'unknown',
            code: verdict.code,
            unknownDetail: verdict.detail,
            result,
            durationMs: Date.now() - startTime,
          };
        }
        return {
          stepId: step.id,
          type: step.type,
          outcome: 'passed',
          result,
          durationMs: Date.now() - startTime,
        };
      }

      case 'log': {
        const message = step.params?.message ?? step.params?.text ?? `[workflow] step ${step.id}`;
        console.log(`[ui-bridge-native] workflow log: ${message}`);

        // A log step checks nothing: it records no verdict at all.
        return {
          stepId: step.id,
          type: step.type,
          inVerdict: false,
          result: { message },
          durationMs: Date.now() - startTime,
        };
      }

      case 'navigate':
      case 'branch':
      case 'loop':
      case 'extract':
        // Not executed by this build: the step could not be decided, so it is
        // `unknown` and folded into the run — not a spec author's "no
        // opinion" skip, and never a pass.
        return {
          stepId: step.id,
          type: step.type,
          outcome: 'unknown',
          code: 'capability_unavailable_in_build',
          unknownDetail: `Step type "${step.type}" is not yet supported in native workflow execution`,
          durationMs: Date.now() - startTime,
        };

      default:
        return {
          stepId: step.id,
          type: step.type,
          outcome: 'failed',
          error: `Unknown step type: ${step.type}`,
          durationMs: Date.now() - startTime,
        };
    }
  } catch (err) {
    return {
      stepId: step.id,
      type: step.type,
      outcome: 'failed',
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - startTime,
    };
  }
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
 * Create an error response
 */
function error<T = unknown>(message: string, code?: string): APIResponse<T> {
  return {
    success: false,
    error: message,
    code,
    timestamp: Date.now(),
  };
}

/** The request fields that shape a wait after an action. */
const WAIT_AFTER_FIELDS = ['waitAfter', 'waitAfterTimeout', 'waitAfterMinStable'] as const;

/**
 * The refusal of a request that asks for a wait after its action, naming the
 * wait fields it sent; `undefined` when it asks for none.
 *
 * `@qontinui/ui-bridge` waits after an element or component action when the
 * request sends `waitAfter`, and a door with no idle detector refuses it by
 * name (`control/wait-after.ts` there). This package has no idle detector, so
 * it refuses every `waitAfter` that asks: anything but `undefined` or `null`.
 * `waitAfterTimeout` and `waitAfterMinStable` only shape that wait, so they
 * ask for nothing on their own and are named only beside such a `waitAfter`.
 */
function unhonouredWaitAfter(request: unknown): string | undefined {
  if (request === null || typeof request !== 'object') return undefined;
  const fields = request as Record<string, unknown>;
  if (fields.waitAfter === undefined || fields.waitAfter === null) return undefined;
  const sent = WAIT_AFTER_FIELDS.filter(
    (field) => fields[field] !== undefined && fields[field] !== null
  );
  const plural = sent.length > 1;
  return `This React Native bridge cannot honour the request field${plural ? 's' : ''} ${sent.map((field) => `'${field}'`).join(', ')}: it has no idle detector to wait with after an action. Send the request without ${plural ? 'them' : 'it'}.`;
}

/**
 * Create server handlers
 */
export function createServerHandlers(
  registry: NativeUIBridgeRegistry,
  executor: NativeActionExecutor,
  config?: {
    appInfo?: { appId: string; appName: string; appType: string; framework?: string };
    /** Optional console-error ring buffer powering `GET /control/console-errors`. */
    consoleErrorBuffer?: ConsoleErrorBuffer;
    /** Optional network-request ring buffer powering `GET /sdk/network-requests`. */
    networkRequestBuffer?: NetworkRequestBuffer;
    /**
     * Optional viewport getter for `POST /control/page-health`. Injected by
     * `UIBridgeNativeProvider` from `Dimensions.get('window')`. Kept out of
     * `handlers.ts` so this file has no `react-native` dep at all — the
     * `require('react-native')` pattern crashed the host in 0.6.3/0.6.4
     * (Metro/Hermes can't statically resolve the require even with a
     * `try/catch`; the `unknownModuleError` escapes and tears down the JS
     * thread). When absent (e.g. tests, or a custom host that doesn't pass
     * one), `getPageHealth` falls back to `body.viewport` then `{0,0}`.
     */
    viewportProvider?: () => { width: number; height: number };
  }
): NativeServerHandlers {
  // Pipe the injected viewportProvider through to the design handlers so
  // they share the same react-native-free dependency-injection pattern as
  // `getPageHealth`. Without this, `design-handlers.ts` falls back to
  // `require('react-native')` inside `getScreenDimensions()` — which is the
  // identical Metro/Hermes `unknownModuleError` latent crash that 0.6.3/0.6.4
  // shipped on the page-health endpoint. See the `viewportProvider` doc
  // comment on this config and `feedback_metro_require_gotcha.md`.
  const designHandlers = createDesignHandlers(registry, config?.viewportProvider);

  return {
    // Elements
    getElements: async (ctx: HandlerContext) => {
      // Measure-on-read: refresh every mounted-visible element's geometry
      // from its live ref before serving stored layouts. Without this, the
      // registry serves mount-time coordinates that go stale on scroll /
      // recycle / re-render (RN never re-fires onLayout on pure translation).
      // Bounded by refreshMeasurements' internal timeout; never throws.
      await registry.refreshMeasurements();

      const visibleOnly =
        ctx.query?.visibleOnly === 'true' ||
        (ctx.body as Record<string, unknown>)?.visibleOnly === true;
      const forRoute = (ctx.query?.route || (ctx.body as Record<string, unknown>)?.route) as
        | string
        | undefined;

      // visibleOnly uses the looser mounted-visible filter so callers don't
      // miss elements whose first `onLayout` hasn't fired yet. Each element
      // carries a `visibility` field (`"visible"` / `"likely-visible"`) so
      // agents can branch on measured vs unmeasured downstream.
      let allElements = visibleOnly
        ? registry.getMountedVisibleElements()
        : registry.getAllElements();

      // Filter by specific route. Uses the same loose `matchesCurrentRoute`
      // semantics as `createSnapshot` so app-root chrome (tabs, persistent
      // headers) registered with `registrationRoute: null` survives the
      // filter alongside elements explicitly tagged for `forRoute`. See
      // `matchesCurrentRoute` in core/registry.ts for the contract.
      if (forRoute) {
        allElements = allElements.filter((e) => matchesCurrentRoute(e.registrationRoute, forRoute));
      }

      // Read once for the whole response, for the same reason `createSnapshot`
      // does: per-element reads cost a `Dimensions.get` each and let a rotation
      // split one response across two clip regions.
      const viewport = registry.getViewportRect();

      const elements = allElements.map((e) => {
        const handlers = extractHandlerNames(e.props);
        const state = e.getState();
        const identifier = e.getIdentifier();
        // Same helpers `createSnapshot` uses — this used to be a hand-copied
        // duplicate of the predicate, which is how the two surfaces could
        // disagree about what "visible" means.
        const clip = registry.getClipRectFor(e, viewport);
        const { visibility, visibilityReason } = computeVisibility(state, clip);
        const bbox = projectBbox(state, visibility, registry.getPixelRatio());
        const vision = projectVisionFields({
          type: e.type,
          label: e.label,
          // Real handler names (onPress/...), NOT inferred actions which
          // synthesize press/click onto every element. See projectVisionFields.
          handlerNames: handlers,
          state,
          flatStyle: e.flatStyle,
          props: e.props,
          accessibilityLabel: identifier.accessibilityLabel,
          inViewport: computeInViewport(state, clip),
        });
        return {
          id: e.id,
          type: e.type,
          label: e.label,
          identifier,
          state,
          actions: e.actions,
          customActions: serializeElementCustomActions(e.customActions),
          registeredHandlers: handlers.length > 0 ? handlers : undefined,
          registrationRoute: e.registrationRoute,
          visibility,
          ...(visibilityReason ? { visibilityReason } : {}),
          ...(bbox ? { bbox } : {}),
          ...vision,
        };
      });

      return success({ elements });
    },

    getElement: async (ctx: HandlerContext) => {
      const { id } = ctx.params;
      const element = registry.getElement(id);

      if (!element) {
        return error(`Element not found: ${id}`, 'ELEMENT_NOT_FOUND');
      }

      const handlers = extractHandlerNames(element.props);

      return success({
        element: {
          id: element.id,
          type: element.type,
          label: element.label,
          identifier: element.getIdentifier(),
          state: resolveElementState(element),
          actions: element.actions,
          customActions: serializeElementCustomActions(element.customActions),
          registeredHandlers: handlers.length > 0 ? handlers : undefined,
          registrationRoute: element.registrationRoute,
        },
      });
    },

    getElementState: async (ctx: HandlerContext) => {
      const { id } = ctx.params;
      const element = registry.getElement(id);

      if (!element) {
        return error(`Element not found: ${id}`, 'ELEMENT_NOT_FOUND');
      }

      return success({ state: resolveElementState(element) });
    },

    executeAction: async (ctx: HandlerContext) => {
      // Accept BOTH action-envelope shapes so the mobile server matches the
      // runner/web SDK contract:
      //   1. Flat HTTP body — `POST /control/element/:id/action` with
      //      `{ action, params, waitOptions }` (the documented HTTP shape).
      //   2. Relay/WS nested envelope — the runner SDK dispatches element
      //      actions as `relayCommand('executeElementAction', { id, request })`
      //      where `request = { action, params, waitOptions }` (see
      //      `ui-bridge/src/react/commandHandlers.ts` `executeElementAction`).
      //      Over the WS/JSON-RPC and cloud-relay transports the whole `params`
      //      object becomes `ctx.body`, so the action lives at `body.request`,
      //      NOT `body.action`. Without this unwrap a runner-driven
      //      `{ action: 'press' }` was rejected with "Action is required".
      const rawBody = (ctx.body ?? {}) as Partial<ControlActionRequest> & {
        id?: string;
        request?: Partial<ControlActionRequest>;
      };

      // The nested `request` envelope wins when present (relay/WS path);
      // otherwise read the flat fields (direct HTTP path).
      const envelope =
        rawBody.request && typeof rawBody.request === 'object' ? rawBody.request : rawBody;

      // Element id comes from the path param (`/control/element/:id/action`),
      // falling back to `body.id` for the relay `{ id, request }` envelope.
      const id = ctx.params.id ?? rawBody.id ?? '';

      if (!envelope?.action) {
        return error('Action is required', 'INVALID_REQUEST');
      }

      // A wait after the action this bridge cannot run is refused by name
      // before the action runs, never forwarded for the executor to drop.
      const waitAfterRefused = unhonouredWaitAfter(envelope);
      if (waitAfterRefused) {
        return error(waitAfterRefused, 'NOT_SUPPORTED');
      }

      // Forwarded WHOLE, not field-by-field. Re-listing the fields is how the
      // web seam silently dropped every request option added after the list
      // was written — the caller opted in, the executor never heard about it,
      // and the response still came back `success: true`.
      const response = await executor.executeAction(id, envelope as ControlActionRequest);

      if (!response.success) {
        // An action that failed with a code of its own (`NOT_SUPPORTED` from
        // `scrollIntoView`) keeps it — mapped to 501 by `http-server.ts` — so
        // "this element cannot do that" is not reported as a retryable 400.
        //
        // The executor's own response rides under `data`, as on the web
        // handlers (`@qontinui/ui-bridge` `server/handlers.ts`): an unknown
        // verb's `didYouMean` lives there, and dropping it left the suggestion
        // only in the prose `error` for a mobile HTTP/WS caller.
        return {
          ...error<ControlActionResponse>(
            response.error || 'Action failed',
            response.code ?? 'ACTION_FAILED'
          ),
          data: response,
        };
      }

      return success(response);
    },

    // Components
    getComponents: async () => {
      const components = registry.getAllComponents().map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        // Phase 4 (plan 2026-08-20-ui-bridge-action-declaration-shape):
        // carry the safety annotation onto the native wire too — a walker
        // driving a React Native app needs the same `destructive` exclusion
        // the web channel gets.
        actions: c.actions.map((a) => ({ id: a.id, label: a.label, effect: a.effect })),
        elementIds: c.elementIds,
      }));

      return success({ components });
    },

    getComponent: async (ctx: HandlerContext) => {
      const { id } = ctx.params;
      const component = registry.getComponent(id);

      if (!component) {
        return error(`Component not found: ${id}`, 'COMPONENT_NOT_FOUND');
      }

      return success({
        component: {
          id: component.id,
          name: component.name,
          description: component.description,
          actions: component.actions.map((a) => ({
            id: a.id,
            label: a.label,
            description: a.description,
            // Phase 4 — see the listing twin above.
            effect: a.effect,
          })),
          elementIds: component.elementIds,
        },
      });
    },

    executeComponentAction: async (ctx: HandlerContext) => {
      const { id, actionId } = ctx.params;
      // `timeoutMs` is read from the body, not dropped: an HTTP caller cannot
      // hand over an `AbortSignal`, so this is its ONLY way to call off a hung
      // handler. The executor validates and clamps it
      // (`normalizeActionTimeoutMs`) before it can reach a timer.
      // `requestId` is forwarded too (string only): the executor echoes it on
      // every response it builds, and dropping it here left an HTTP caller
      // unable to correlate. This package's executor does no effect
      // verification, so `verifyEffect` has nothing to reach.
      const body = ctx.body as {
        params?: Record<string, unknown>;
        timeoutMs?: number;
        requestId?: unknown;
      };

      // A wait after the action this bridge cannot run is refused by name
      // before the action runs, not dropped with the other unread fields.
      const waitAfterRefused = unhonouredWaitAfter(body);
      if (waitAfterRefused) {
        return error(waitAfterRefused, 'NOT_SUPPORTED');
      }

      const response = await executor.executeComponentAction(id, {
        action: actionId,
        params: body?.params,
        timeoutMs: body?.timeoutMs,
        requestId: typeof body?.requestId === 'string' ? body.requestId : undefined,
      });

      if (!response.success) {
        return error(response.error || 'Action failed', 'ACTION_FAILED');
      }

      return success(response);
    },

    // Discovery
    //
    // Native parity with the runner's `POST /ui-bridge/ai/find`. The runner
    // matches a free-text `query` against label > text > value > aria-label >
    // placeholder > name. We replicate that here against the native registry's
    // analogues:
    //   1. `label` (the registered display label)
    //   2. identifier fields: `testId`, `accessibilityLabel`, `treePath`, `uiId`
    //   3. registered handler names (e.g. `onPress`, `onChangeText`)
    //
    // Match is case-insensitive substring. Empty/missing query falls back to
    // the structured filters (types/visibleOnly/etc.) so callers that don't
    // pass `query` still get the legacy behaviour. Once we've narrowed by
    // query the response is shaped through the executor's NativeFindResponse
    // envelope so the wire format stays stable.
    find: async (ctx: HandlerContext) => {
      const body = ctx.body as {
        query?: string;
        types?: NativeElementType[];
        testIdPattern?: string;
        accessibilityLabelPattern?: string;
        visibleOnly?: boolean;
        limit?: number;
      };

      const response = await executor.find({
        types: body?.types,
        testIdPattern: body?.testIdPattern,
        accessibilityLabelPattern: body?.accessibilityLabelPattern,
        visibleOnly: body?.visibleOnly,
        // When `query` is supplied we apply our own limit *after* ranking so
        // the highest-priority matches survive the cap; defer slicing to us
        // by widening here.
        limit: body?.query && body.query.length > 0 ? undefined : body?.limit,
      });

      const rawQuery = typeof body?.query === 'string' ? body.query.trim() : '';
      if (rawQuery.length === 0) {
        return success(response);
      }

      const needle = rawQuery.toLowerCase();
      const containsNeedle = (value: unknown): boolean =>
        typeof value === 'string' && value.toLowerCase().includes(needle);

      // Score each discovered element by best-priority field match. Lower
      // priorityRank wins; ties keep registry insertion order (stable sort).
      const scored: Array<{ priorityRank: number; element: (typeof response.elements)[number] }> =
        [];

      for (const el of response.elements) {
        let priorityRank = Number.POSITIVE_INFINITY;

        // 1. label
        if (containsNeedle(el.label)) {
          priorityRank = Math.min(priorityRank, 0);
        }

        // 2. identifier fields
        const ident = el.identifier;
        if (ident) {
          if (containsNeedle(ident.testId)) priorityRank = Math.min(priorityRank, 1);
          if (containsNeedle(ident.accessibilityLabel)) priorityRank = Math.min(priorityRank, 1);
          if (containsNeedle(ident.treePath)) priorityRank = Math.min(priorityRank, 1);
          if (containsNeedle(ident.uiId)) priorityRank = Math.min(priorityRank, 1);
        }

        // 3. registered handler names — pull from the registry since the
        // discovered envelope doesn't include props.
        if (priorityRank === Number.POSITIVE_INFINITY) {
          const registered = registry.getElement(el.id);
          const handlers = extractHandlerNames(registered?.props);
          if (handlers.some((h) => h.toLowerCase().includes(needle))) {
            priorityRank = 2;
          }
        }

        if (priorityRank !== Number.POSITIVE_INFINITY) {
          scored.push({ priorityRank, element: el });
        }
      }

      scored.sort((a, b) => a.priorityRank - b.priorityRank);

      const limit = body?.limit && body.limit > 0 ? body.limit : undefined;
      const filtered = limit ? scored.slice(0, limit) : scored;

      return success({
        ...response,
        elements: filtered.map((s) => s.element),
        total: filtered.length,
      });
    },

    getSnapshot: async (ctx: HandlerContext) => {
      // Measure-on-snapshot: re-measure geometry at read time so snapshot
      // `bbox` values reflect where elements ARE, not where they mounted.
      // Critical for virtualized lists (FlashList) whose cells move without
      // re-firing onLayout. `createSnapshot` itself stays sync; the refresh
      // is bounded by an internal timeout and never throws.
      await registry.refreshMeasurements();

      const visibleOnly =
        ctx.query?.visibleOnly === 'true' ||
        (ctx.body as Record<string, unknown>)?.visibleOnly === true;
      const currentRouteOnly =
        ctx.query?.currentRouteOnly === 'true' ||
        (ctx.body as Record<string, unknown>)?.currentRouteOnly === true;
      // Pass `undefined` (not `null`) for routeInfo so `createSnapshot`
      // falls back to a registry-registered route provider if one exists —
      // without that fallback, the cloud-relay / bare-server path would
      // emit `currentRoute: null` even when a `RouteTracker` was wired.
      const snapshot = registry.createSnapshot(undefined, { visibleOnly, currentRouteOnly });
      return success(snapshot);
    },

    getPageHealth: async (ctx: HandlerContext) => {
      // Answers `Observation<PageHealthValue>` (producer
      // `sdk-native/page-health`). "Could not look" is an ANSWER carried as
      // `status: "unknown"` + a typed code on a success response — never a
      // CRITICAL report over nothing.
      //
      // Viewport resolution priority:
      //   1. Explicit body.viewport — for offline analysis, replaying a
      //      snapshot from a different device, or any caller that wants to
      //      override the device's reported viewport.
      //   2. `config.viewportProvider()` — injected by
      //      `UIBridgeNativeProvider` from `Dimensions.get('window')`.
      //   3. Neither → `null`, which the producer answers as
      //      `unknown{input_missing}`. (This used to fall back to `{0,0}`,
      //      which rendered an unknown screen size as a blank screen.)
      //
      // The injection indirection exists because importing react-native
      // from this file (or `require('react-native')` with try/catch) both
      // crash the host RN app — see the [[viewportProvider]] doc comment
      // in `NativeServerConfig` and the project memory entry
      // `feedback_metro_require_gotcha.md`.
      const bodyViewport = (ctx.body as { viewport?: { width: number; height: number } })?.viewport;
      let viewport: { width: number; height: number } | null;
      try {
        viewport = bodyViewport ?? config?.viewportProvider?.() ?? null;
      } catch {
        viewport = null;
      }

      const observedAt = Date.now();
      let elements: PageHealthElement[];
      let registeredComponents: number | null;
      try {
        elements = registry.getAllElements().map((e) => ({
          type: e.type,
          state: e.getState(),
          props: e.props,
        }));
        registeredComponents = registry.getAllComponents().length;
      } catch (err) {
        return success(
          pageHealthUnknown(
            'producer_failed',
            `could not read the registry: ${err instanceof Error ? err.message : String(err)}`
          )
        );
      }

      return success(diagnosePageHealth({ elements, registeredComponents, viewport, observedAt }));
    },

    // Workflows
    getWorkflows: async () => {
      const workflows = registry.getAllWorkflows().map((w) => ({
        id: w.id,
        name: w.name,
        description: w.description,
        stepCount: w.steps.length,
      }));

      return success({ workflows });
    },

    runWorkflow: async (ctx: HandlerContext) => {
      const { id } = ctx.params;
      const workflow = registry.getWorkflow(id);

      if (!workflow) {
        return error(`Workflow not found: ${id}`, 'WORKFLOW_NOT_FOUND');
      }

      const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const startTime = Date.now();
      const stepResults: WorkflowStepResult[] = [];
      let status: 'completed' | 'failed' = 'completed';

      registry.emit('workflow:started', {
        runId,
        workflowId: id,
        workflowName: workflow.name,
        totalSteps: workflow.steps.length,
      });

      // A FAILED step stops the run; an `unknown` one (no expectation, an
      // empty registry, a step this build does not execute) does not — an
      // unknown is not a failure. Steps a failure leaves unrun are recorded
      // as `unknown(not_attempted_by_policy)`.
      for (let i = 0; i < workflow.steps.length; i++) {
        const step = workflow.steps[i];
        const stepResult = await executeWorkflowStep(step, registry, executor);
        stepResults.push(stepResult);

        if (stepResult.outcome !== 'failed') {
          // A step that ran without failing — `passed` or `unknown`; the
          // event says which, so a listener never reads an unknown as done.
          // A `log` step checks nothing and is left out of the run's fold, so
          // its event carries no `outcome` and says `inVerdict: false` — a
          // listener tallying outcomes counts exactly what the run counts.
          registry.emit('workflow:stepCompleted', {
            runId,
            workflowId: id,
            ...(stepResult.inVerdict === false
              ? { inVerdict: false }
              : {
                  outcome: stepResult.outcome,
                  ...(stepResult.code ? { code: stepResult.code } : {}),
                }),
            step: stepResult,
          });
          continue;
        }

        status = 'failed';
        registry.emit('workflow:failed', {
          runId,
          workflowId: id,
          failedStep: stepResult,
          completedSteps: stepResults.length - 1,
          totalSteps: workflow.steps.length,
        });
        for (const unrun of workflow.steps.slice(i + 1)) {
          stepResults.push({
            stepId: unrun.id,
            type: unrun.type,
            outcome: 'unknown',
            code: 'not_attempted_by_policy',
            unknownDetail: `Step ${unrun.id} was not attempted: step ${step.id} failed`,
            durationMs: 0,
          });
        }
        break;
      }

      // The run's verdict is the fold of its steps' verdicts: a run with no
      // steps is `unknown(no_results)`, an `unknown` step makes it `unknown`
      // unless a step failed. `status` is the run's lifecycle only.
      // A `log` step checks nothing, so it is not evidence either way: it is
      // left out of the fold (and of `outcomeCounts`), and a run of only log
      // steps folds nothing — `unknown(no_results)`, never a pass.
      const { outcome, outcomeCounts, unknownCodes } = foldOutcomes(
        stepResults.flatMap((r) => (r.outcome ? [{ outcome: r.outcome, code: r.code }] : []))
      );

      if (status === 'completed') {
        // `completed` is the lifecycle; the event carries the verdict too, so
        // an empty or undecided run is not read as a pass.
        registry.emit('workflow:completed', {
          runId,
          workflowId: id,
          outcome,
          outcomeCounts,
          unknownCodes,
          steps: stepResults,
          totalDurationMs: Date.now() - startTime,
        });
      }

      return success({
        runId,
        status,
        outcome,
        outcomeCounts,
        unknownCodes,
        steps: stepResults,
        totalSteps: workflow.steps.length,
        durationMs: Date.now() - startTime,
      });
    },

    // Page Navigation (stubs — React Native apps should override with their navigation provider)
    pageRefresh: async () => {
      return error('Page refresh not supported on native platform', 'NOT_SUPPORTED');
    },

    pageNavigate: async () => {
      return error('Page navigation not supported on native platform', 'NOT_SUPPORTED');
    },

    pageReplace: async () => {
      return error('Page replace not supported on native platform', 'NOT_SUPPORTED');
    },

    pageGoBack: async () => {
      return error('Page go back not supported on native platform', 'NOT_SUPPORTED');
    },

    pageGoForward: async () => {
      return error('Page go forward not supported on native platform', 'NOT_SUPPORTED');
    },

    // Screenshot (stub — apps should override with their screen capture library)
    getScreenshot: async () => {
      return error(
        'Screenshot not supported. Provide a screenshotProvider to UIBridgeNativeProvider.',
        'NOT_SUPPORTED'
      );
    },

    // Keep-awake (stub — apps should override via setKeepAwakeProvider, which
    // the provider wires when a keepAwakeProvider prop is supplied)
    keepAwake: async () => {
      return error(
        'keep-awake not configured. Provide a keepAwakeProvider to UIBridgeNativeProvider.',
        'NOT_SUPPORTED'
      );
    },

    // AI helpers — runner-only endpoints that have no React Native analog.
    //
    // The mobile bridge mounts explicit NOT_SUPPORTED stubs at the runner's
    // cheatsheet paths so callers (and the /manual-test skill in particular)
    // get a structured envelope explaining the gap rather than a bare
    // "no such route". These answer **HTTP 501** — `httpStatusForResponse` in
    // server/http-server.ts maps NOT_SUPPORTED → 501, so the status line and
    // the envelope agree; an unmounted path answers 404 instead. Each error
    // message names an in-tree mobile replacement so operators aren't left
    // guessing what to use instead.
    // The real pairing route lives in the server's network entry, ahead of this
    // table, because only that entry knows the socket peer. This answer is what
    // JSON-RPC over a WebSocket and the cloud relay get, so neither can mint a
    // token or spend a code attempt.
    pair: async () => {
      return error<never>(
        'Pairing is served only on a direct HTTP connection to the device, ' +
          'not over JSON-RPC or the cloud relay.',
        'NOT_SUPPORTED'
      );
    },

    aiForms: async () => {
      return error<never>(
        'ai/forms (form discovery) is runner-only; mobile React Native has no DOM to walk. ' +
          'Use GET /ui-bridge/control/snapshot and filter for type === "input" instead.',
        'NOT_SUPPORTED'
      );
    },

    aiIdleStatus: async () => {
      return error<never>(
        'ai/idle-status (page-idle signal) is runner-only; mobile React Native has no DOM-mutation / network-idle signals. ' +
          'Use the registry event stream (WS subscribe to "element:registered"/"element:stateChanged") or poll /control/snapshot for stability.',
        'NOT_SUPPORTED'
      );
    },

    aiChangeBufferEnable: async () => {
      return error<never>(
        'ai/change-buffer (DOM mutation diff buffer) is runner-only; mobile React Native has no DOM. ' +
          'Use the WS event bridge (subscribe to "element:registered"/"element:unregistered"/"element:stateChanged") for change notifications.',
        'NOT_SUPPORTED'
      );
    },

    aiWaitForElement: async () => {
      return error<never>(
        'POST /ai/wait-for-element is runner-only on mobile. ' +
          'Use the WS "waitForElement" JSON-RPC method or "waitForCondition" instead — same semantics, no HTTP polling overhead.',
        'NOT_SUPPORTED'
      );
    },

    // Meta / Introspection (stub — server constructor overrides with real route table)
    getMethods: async () => {
      return error('Methods introspection not configured', 'NOT_SUPPORTED');
    },

    // AI helpers
    //
    // Mobile-side parity with the runner's `POST /ui-bridge/ai/fill-form`.
    // Each entry in `fields` is dispatched through the existing executor as a
    // `type` action with `clear: true` so the input value is replaced
    // atomically (the closest native equivalent to the web bridge's
    // "setValue" semantics — there is no `setValue` action on native).
    //
    // Failures do not short-circuit: every field is attempted, and the
    // response carries per-field success/error plus aggregate counts.
    fillForm: async (ctx: HandlerContext): Promise<APIResponse<FillFormResponse>> => {
      const body = ctx.body as { fields?: unknown } | undefined;
      const rawFields = body?.fields;

      if (!Array.isArray(rawFields)) {
        return error('Request body must include "fields" array', 'INVALID_REQUEST');
      }

      const results: FillFormFieldResult[] = [];

      for (let i = 0; i < rawFields.length; i++) {
        const field = rawFields[i] as Partial<FillFormFieldInput> | null | undefined;

        // Validate per-field shape; record the failure but keep going so the
        // caller gets a complete picture of what worked and what didn't.
        if (!field || typeof field !== 'object') {
          results.push({
            elementId: '',
            success: false,
            error: `fields[${i}] must be an object with "elementId" and "value"`,
          });
          continue;
        }

        const { elementId, value } = field;

        if (typeof elementId !== 'string' || elementId.length === 0) {
          results.push({
            elementId: typeof elementId === 'string' ? elementId : '',
            success: false,
            error: `fields[${i}] is missing a non-empty "elementId"`,
          });
          continue;
        }

        if (typeof value !== 'string') {
          results.push({
            elementId,
            success: false,
            error: `fields[${i}] is missing a string "value"`,
          });
          continue;
        }

        try {
          const response = await executor.executeAction(elementId, {
            action: 'type',
            params: { text: value, clear: true },
          });

          if (response.success) {
            results.push({ elementId, success: true });
          } else {
            results.push({
              elementId,
              success: false,
              error: response.error ?? 'Action failed',
            });
          }
        } catch (err) {
          // executor.executeAction normally captures errors itself, but a
          // bespoke executor implementation may still throw — surface that.
          results.push({
            elementId,
            success: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      const succeededCount = results.filter((r) => r.success).length;
      const failedCount = results.length - succeededCount;

      return success({ results, succeededCount, failedCount });
    },

    // ========================================================================
    // App-agnostic interaction parity (cross-platform `/control/page/*`)
    //
    // Mirrors the web/runner convenience endpoints so the SAME contract drives
    // mobile. Text/label interactions compose `executor.find` (registry-based
    // discovery) + `executor.executeAction` (press/type). Selector-only
    // variants have no React-Native analog and return NOT_SUPPORTED — the
    // mobile bridge's snapshot + `/control/find` (testID / accessibilityLabel)
    // cover what a selector would on web.
    // ========================================================================

    clickByText: async (
      ctx: HandlerContext
    ): Promise<APIResponse<{ clicked: boolean; element?: unknown }>> => {
      const body = ctx.body as { text?: string; visibleOnly?: boolean } | undefined;
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!text) {
        return error('text is required and must not be empty', 'INVALID_REQUEST');
      }
      const match = matchElementsByText(registry, text, { visibleOnly: body?.visibleOnly })[0];
      if (!match) {
        return error(`No element found with text "${text}"`, 'ELEMENT_NOT_FOUND');
      }
      const response = await executor.executeAction(match.id, { action: 'press' });
      if (!response.success) {
        return error(response.error || 'Press failed', 'ACTION_FAILED');
      }
      return success({
        clicked: true,
        element: { id: match.id, type: match.type, label: match.label },
      });
    },

    clickBySelector: async (): Promise<APIResponse<never>> => {
      return error(
        'clickBySelector is not supported on native platform — React Native has no CSS-selector DOM. Use clickByText, or /control/find with testIdPattern/accessibilityLabelPattern then /control/element/:id/action.',
        'NOT_SUPPORTED'
      );
    },

    typeInto: async (
      ctx: HandlerContext
    ): Promise<APIResponse<{ typed: boolean; element?: unknown }>> => {
      const body = ctx.body as
        | { label?: string; text?: string; clear?: boolean; visibleOnly?: boolean }
        | undefined;
      const label = typeof body?.label === 'string' ? body.label.trim() : '';
      if (!label) {
        return error(
          'label is required on native (selector-based typeInto is web-only)',
          'INVALID_REQUEST'
        );
      }
      const text = typeof body?.text === 'string' ? body.text : '';
      const match = matchElementsByText(registry, label, { visibleOnly: body?.visibleOnly })[0];
      if (!match) {
        return error(`No input found for label "${label}"`, 'ELEMENT_NOT_FOUND');
      }
      const response = await executor.executeAction(match.id, {
        action: 'type',
        params: { text, clear: body?.clear === true },
      });
      if (!response.success) {
        return error(response.error || 'Type failed', 'ACTION_FAILED');
      }
      return success({
        typed: true,
        element: { id: match.id, type: match.type, label: match.label },
      });
    },

    readValue: async (): Promise<APIResponse<never>> => {
      return error(
        'readValue is not supported on native platform — React Native has no CSS-selector DOM. Use /control/element/:id/state to read an element value.',
        'NOT_SUPPORTED'
      );
    },

    findByText: async (
      ctx: HandlerContext
    ): Promise<APIResponse<Array<{ index: number; id: string; type: string; label?: string }>>> => {
      const body = ctx.body as { text?: string; visibleOnly?: boolean } | undefined;
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!text) {
        return error('text is required and must not be empty', 'INVALID_REQUEST');
      }
      const matches = matchElementsByText(registry, text, { visibleOnly: body?.visibleOnly });
      return success(
        matches.map((el, index) => ({
          index,
          id: el.id,
          type: el.type,
          label: el.label,
        }))
      );
    },

    // Coord-based tap
    //
    // Synthesizes a press at the given screen coordinates by scanning the
    // registered elements' layout rects for a containing match. We prefer the
    // *topmost* match (smallest area = innermost child) since native UIs
    // generally render parents before children, and the user's tap should
    // logically hit the leaf-most interactive element.
    //
    // Coords are interpreted in the absolute (screen) space published by
    // `measureInWindow`; we compare against `pageX/pageY` when available and
    // fall back to the layout's relative `x/y` so this works in test fixtures
    // that don't measure (the fallback only matches single-rooted screens but
    // is good enough for the unit suite).
    tapAt: async (ctx: HandlerContext): Promise<APIResponse<TapAtResponse>> => {
      // Measure-on-read: refresh stored geometry before hit-testing, so taps
      // land on elements' CURRENT rects (post-scroll/recycle), not their
      // mount-time positions. Bounded by an internal timeout; never throws.
      await registry.refreshMeasurements();

      const body = ctx.body as
        | Partial<{
            x: number;
            y: number;
            action: 'press' | 'longPress' | 'doubleTap';
          }>
        | undefined;

      const x = body?.x;
      const y = body?.y;

      if (typeof x !== 'number' || !Number.isFinite(x)) {
        return error<TapAtResponse>('"x" must be a finite number', 'INVALID_REQUEST');
      }
      if (typeof y !== 'number' || !Number.isFinite(y)) {
        return error<TapAtResponse>('"y" must be a finite number', 'INVALID_REQUEST');
      }

      const action = body?.action ?? 'press';
      const allowedActions: ReadonlyArray<TapAtResponse['action']> = [
        'press',
        'longPress',
        'doubleTap',
      ];
      if (!allowedActions.includes(action)) {
        return error<TapAtResponse>(
          `"action" must be one of: ${allowedActions.join(', ')}`,
          'INVALID_REQUEST'
        );
      }

      // Collect all candidates whose layout rect contains (x, y). Prefer
      // pageX/pageY (absolute coords) when both are populated; fall back to
      // the relative x/y otherwise.
      type Candidate = {
        elementId: string;
        layout: NativeLayout;
        area: number;
      };
      const candidates: Candidate[] = [];

      for (const el of registry.getAllElements()) {
        const state = el.getState();
        const layout = state?.layout;
        if (!layout) continue;
        if (
          typeof layout.width !== 'number' ||
          typeof layout.height !== 'number' ||
          layout.width <= 0 ||
          layout.height <= 0
        ) {
          continue;
        }

        const hasPage =
          typeof layout.pageX === 'number' &&
          typeof layout.pageY === 'number' &&
          Number.isFinite(layout.pageX) &&
          Number.isFinite(layout.pageY);

        const left = hasPage ? layout.pageX : layout.x;
        const top = hasPage ? layout.pageY : layout.y;

        if (x >= left && x <= left + layout.width && y >= top && y <= top + layout.height) {
          candidates.push({
            elementId: el.id,
            layout,
            area: layout.width * layout.height,
          });
        }
      }

      if (candidates.length === 0) {
        return error<TapAtResponse>(
          `No element registered at (${x}, ${y})`,
          'no_element_at_coords'
        );
      }

      // Topmost = smallest area. Stable sort preserves registration order for
      // ties, so a parent and a same-size child won't flip non-deterministically.
      candidates.sort((a, b) => a.area - b.area);
      const target = candidates[0];

      const response = await executor.executeAction(target.elementId, { action });
      if (!response.success) {
        return error<TapAtResponse>(response.error || 'Action failed', 'ACTION_FAILED');
      }

      return success<TapAtResponse>({
        elementId: target.elementId,
        action,
        layout: {
          x: target.layout.x,
          y: target.layout.y,
          width: target.layout.width,
          height: target.layout.height,
          pageX: target.layout.pageX,
          pageY: target.layout.pageY,
        },
      });
    },

    // Observability — console error / network request ring buffers.
    //
    // The buffers are owned by NativeUIBridgeServer and patched onto the
    // globals on `start()` (gated behind `features.testHooks`). When no
    // buffer is provided (no testHooks, or a stripped-down server fixture),
    // these handlers gracefully return empty arrays so callers can probe
    // without 500ing.
    getConsoleErrors: async (ctx: HandlerContext): Promise<APIResponse<ConsoleErrorsResponse>> => {
      const buf = config?.consoleErrorBuffer;
      const since = ctx.query?.since !== undefined ? Number(ctx.query.since) : undefined;
      const limit = ctx.query?.limit !== undefined ? Number(ctx.query.limit) : undefined;

      if (!buf) {
        return success<ConsoleErrorsResponse>({
          entries: [],
          count: 0,
          bufferSize: 0,
          installed: false,
        });
      }

      const entries = buf.entries({
        since: typeof since === 'number' && Number.isFinite(since) ? since : undefined,
        limit: typeof limit === 'number' && Number.isFinite(limit) ? limit : undefined,
      });

      return success<ConsoleErrorsResponse>({
        entries,
        count: entries.length,
        bufferSize: buf.size(),
        installed: buf.isInstalled(),
      });
    },

    getNetworkRequests: async (
      ctx: HandlerContext
    ): Promise<APIResponse<NetworkRequestsResponse>> => {
      const buf = config?.networkRequestBuffer;
      const since = ctx.query?.since !== undefined ? Number(ctx.query.since) : undefined;
      const limit = ctx.query?.limit !== undefined ? Number(ctx.query.limit) : undefined;

      if (!buf) {
        return success<NetworkRequestsResponse>({
          entries: [],
          count: 0,
          bufferSize: 0,
          installed: false,
        });
      }

      const entries = buf.entries({
        since: typeof since === 'number' && Number.isFinite(since) ? since : undefined,
        limit: typeof limit === 'number' && Number.isFinite(limit) ? limit : undefined,
      });

      return success<NetworkRequestsResponse>({
        entries,
        count: entries.length,
        bufferSize: buf.size(),
        installed: buf.isInstalled(),
      });
    },

    // Test hooks — modal stack manipulation
    //
    // These two endpoints exist so external automation runners can drive
    // ModalDetector state via HTTP, mirroring the in-tree `pushModal` /
    // `dismissModal` calls that components normally make. They're gated by
    // `features.testHooks` at the route layer (see http-server.ts); the
    // handlers themselves still defend against a missing modalDetector
    // because the bare server path used by CloudRelayClient may run before
    // enrichers are wired.
    pushModal: async (ctx: HandlerContext): Promise<APIResponse<PushModalResponse>> => {
      const detector = registry.getEnrichers().modalDetector;
      if (!detector) {
        return error<PushModalResponse>('modal detector not registered', 'ENRICHER_UNAVAILABLE');
      }

      const body = ctx.body as Partial<PushModalRequest> | undefined;
      const id = body?.id;
      if (typeof id !== 'string' || id.length === 0) {
        return error<PushModalResponse>('pushModal requires a non-empty "id"', 'INVALID_REQUEST');
      }

      const allowedTypes = ['modal', 'sheet', 'drawer', 'popover', 'alertdialog', 'dialog'];
      const requestedType = body?.type;
      if (
        requestedType !== undefined &&
        (typeof requestedType !== 'string' || !allowedTypes.includes(requestedType))
      ) {
        return error<PushModalResponse>(
          `pushModal "type" must be one of: ${allowedTypes.join(', ')}`,
          'INVALID_REQUEST'
        );
      }

      detector.pushModal({
        id,
        title: body?.title,
        // requestedType is narrowed by the allowedTypes guard above; the cast
        // converts the validated string to the NativeModalInfo['type'] union.
        type: requestedType as NativeModalInfo['type'] | undefined,
        blocking: body?.blocking,
        dismissible: body?.dismissible,
      });

      // Pull the canonicalised entry back out so the response reflects what's
      // actually in the stack (defaults applied, detectedAt populated).
      const stored = detector.getActive().find((m) => m.id === id);
      return success<PushModalResponse>({
        pushed: true,
        id,
        title: stored?.title,
        type: stored?.type,
        blocking: stored?.blocking,
        dismissible: stored?.dismissible,
        pushedAt: stored?.detectedAt ?? Date.now(),
      });
    },

    dismissModal: async (ctx: HandlerContext): Promise<APIResponse<DismissModalResponse>> => {
      const detector = registry.getEnrichers().modalDetector;
      if (!detector) {
        return error<DismissModalResponse>('modal detector not registered', 'ENRICHER_UNAVAILABLE');
      }

      const { id } = ctx.params;
      if (typeof id !== 'string' || id.length === 0) {
        return error<DismissModalResponse>(
          'dismissModal requires a modal id in the path',
          'INVALID_REQUEST'
        );
      }

      // The slot type allows `dismissModal` to return either `boolean` (the
      // canonical ModalDetector class) or `void` (legacy/duck-typed impls).
      // Probe via `getActive()` first so the result is consistent regardless
      // of the implementation's return signal.
      const wasPresent = detector.getActive().some((m) => m.id === id);
      if (!wasPresent) {
        return error<DismissModalResponse>(`modal not found: ${id}`, 'MODAL_NOT_FOUND');
      }

      detector.dismissModal(id);
      return success<DismissModalResponse>({ dismissed: id });
    },

    // Design Review
    ...designHandlers,

    // Health
    health: async () => {
      const stats = registry.getStats();
      const registration = registry.getRegistrationCoverage();
      const response: Record<string, unknown> = {
        status: 'healthy',
        timestamp: Date.now(),
        ...stats,
        registration,
      };

      if (config?.appInfo) {
        response.uiBridge = {
          version: __SDK_VERSION__,
          ...config.appInfo,
          capabilities: ['elements', 'components', 'actions', 'design'],
          elementCount: stats.elements,
          componentCount: stats.components,
        };
      }

      return success(response);
    },
  };
}
