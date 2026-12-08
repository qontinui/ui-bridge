/**
 * Action wait — the ONE implementation of an element action's `waitOptions`.
 *
 * Both element-action doors import it: the HTTP executor
 * (`DefaultActionExecutor.executeAction`) and the React relay's
 * `executeElementAction` case (`../react/commandHandlers.ts`), which never
 * calls the executor. A second copy in the relay would drift from this one,
 * and that drift is how the relay came to drop `waitOptions` altogether (plan
 * `2026-12-08-the-ui-bridge-relay-drops-the-wait-an-element-action-asks-for`).
 *
 * An action's `visible` condition means "the action would accept it": the
 * dispatch gate's own question, not the strict `ElementState.visible`. An
 * off-screen target is scrolled into view by the action and an `opacity: 0`
 * file input still takes input, so a wait reading the strict verdict would
 * time out on a target the action itself succeeds on.
 */

import { getElementState, isRenderedForAction } from '../core/element-state';
import type { GeometryRegisteredElement } from '../core/geometry-element';
import type { SnapshotFreshness } from '../core/snapshot-signature';
import type { ElementState, WaitOptions } from '../core/types';
import { buildActionFailureDetails } from '../diagnostics';
import type { ControlActionResponse, WaitResult } from './types';

/** An element action's target: a DOM node, or a geometry element (a 3D entity drawn in a canvas). */
export type ActionTarget = HTMLElement | GeometryRegisteredElement;

/**
 * Default wait options
 */
export const DEFAULT_WAIT_OPTIONS: Required<WaitOptions> = {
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
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Whether an action target is a geometry element (a 3D entity drawn in a
 * canvas) rather than a DOM node.
 */
export function isGeometryTarget(target: ActionTarget): target is GeometryRegisteredElement {
  return typeof (target as Partial<GeometryRegisteredElement>).geometry === 'function';
}

/**
 * An action target's state: a geometry element's reading, else the node's
 * live state. Never a geometry element's host node read in its place.
 */
export function actionTargetState(target: ActionTarget): ElementState {
  return isGeometryTarget(target) ? target.getState() : getElementState(target);
}

/**
 * Whether the action's own gate would accept the target as rendered: for a DOM
 * node `isRenderedForAction` (the gate both element-action doors apply before
 * dispatch); for a geometry element its reading's own rendered answer — only
 * `visibilityReason: 'hidden'` is not rendered, the reading `geometryElementArm`
 * refuses as `not-rendered`. Occluded, off-screen and unmeasured entities pass,
 * as they pass that gate.
 */
function isRenderedForActionTarget(target: ActionTarget): boolean {
  return isGeometryTarget(target)
    ? target.getState().visibilityReason !== 'hidden'
    : isRenderedForAction(target);
}

/**
 * Wait for element conditions: poll `readState` until every condition in
 * `options` holds or the timeout passes. The reader is the target's own: a
 * node's live state, or a geometry element's reading — never a host node's
 * in its place.
 *
 * `readVisible` answers the `visible` condition; it defaults to the state's
 * own `visible` (the strict verdict, which a plain `waitFor` asks about). An
 * action's wait passes the action gate's reading instead — see
 * {@link waitForActionTarget}.
 */
export async function waitForState(
  readState: () => ElementState,
  options: WaitOptions,
  readVisible: (state: ElementState) => boolean = (state) => state.visible
): Promise<WaitResult> {
  const opts = { ...DEFAULT_WAIT_OPTIONS, ...options };
  const startTime = performance.now();
  const deadline = startTime + opts.timeout;

  // Use performance.now() for the loop guard to match the time base used
  // for `deadline`. Using Date.now() here would compare epoch-millis
  // (~10¹²) against a page-relative number (~10⁵), making the condition
  // immediately false and short-circuiting the wait — see action-executor
  // wait-precondition regression test.
  while (performance.now() < deadline) {
    const state = readState();

    // Check conditions
    let allMet = true;

    if (opts.visible && !readVisible(state)) allMet = false;
    if (opts.enabled && !state.enabled) allMet = false;
    if (opts.focused && !state.focused) allMet = false;

    // Check custom state conditions
    if (opts.state) {
      for (const [key, value] of Object.entries(opts.state)) {
        if (state[key as keyof ElementState] !== value) {
          allMet = false;
          break;
        }
      }
    }

    if (allMet) {
      return {
        met: true,
        waitedMs: performance.now() - startTime,
        state,
      };
    }

    await sleep(opts.interval);
  }

  return {
    met: false,
    waitedMs: performance.now() - startTime,
    state: readState(),
    error: `Timeout waiting for conditions after ${opts.timeout}ms`,
  };
}

/**
 * An element action's wait on its resolved target, with `visible` read as the
 * action gate reads it (module docstring).
 */
export function waitForActionTarget(
  target: ActionTarget,
  options: WaitOptions
): Promise<WaitResult> {
  return waitForState(
    () => actionTargetState(target),
    options,
    () => isRenderedForActionTarget(target)
  );
}

/**
 * The `UB-ACTION-TIMEOUT` failure an element action answers when its wait ran
 * out: the awaited condition, the time waited and the state the last poll read
 * (so a caller sees WHY, e.g. `visibilityReason: 'occluded'`). Nothing was
 * dispatched. One shape whichever door ran the action.
 */
export function buildActionWaitTimeoutFailure(
  elementId: string,
  waitOptions: WaitOptions,
  waitResult: WaitResult,
  startTime: number,
  snapshotFreshness: SnapshotFreshness | undefined,
  requestId: string | undefined
): ControlActionResponse {
  const message = waitResult.error || 'Wait condition not met';
  // Describe the awaited condition for the discriminator + template.
  const conds: string[] = [];
  if (waitOptions.visible) conds.push('visible');
  if (waitOptions.enabled) conds.push('enabled');
  if (waitOptions.focused) conds.push('focused');
  if (waitOptions.state) {
    for (const [k, v] of Object.entries(waitOptions.state)) {
      conds.push(`${k}=${String(v)}`);
    }
  }
  const waitCondition = conds.length > 0 ? conds.join(', ') : 'element condition';
  const roundedWait = Math.round(waitResult.waitedMs);
  return {
    success: false,
    error: message,
    elementState: waitResult.state,
    failureDetails: buildActionFailureDetails('UB-ACTION-TIMEOUT', message, {
      elementId,
      waitCondition,
      waitTimedOutAfterMs: roundedWait,
      timeoutType: 'computation',
      timeoutMs: waitOptions.timeout,
      durationMs: performance.now() - startTime,
      renderContext: {
        waitDurationMs: roundedWait,
        waitCondition,
      },
    }),
    snapshotFreshness,
    durationMs: performance.now() - startTime,
    timestamp: Date.now(),
    requestId,
    waitDurationMs: waitResult.waitedMs,
  };
}

/** A request's `waitOptions`, read off the wire: absent, well-formed, or refused with why. */
export type WaitOptionsReading =
  | { readonly ok: true; readonly waitOptions: WaitOptions | undefined }
  | { readonly ok: false; readonly message: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Check a request's `waitOptions` as it arrived on the wire, before it reaches
 * {@link waitForActionTarget}: a door whose request fields are untyped (the
 * relay's `ElementActionRequest`) must not pass an unchecked value into the
 * wait. Absent (`undefined`) is no wait. Otherwise it is a plain object whose
 * `timeout` / `interval` are finite numbers, whose `visible` / `enabled` /
 * `focused` are booleans, and whose `state` is a plain object, each when present.
 */
export function readWaitOptions(value: unknown): WaitOptionsReading {
  if (value === undefined) return { ok: true, waitOptions: undefined };
  if (!isPlainObject(value)) {
    return { ok: false, message: 'waitOptions must be an object' };
  }
  for (const key of ['timeout', 'interval'] as const) {
    const field = value[key];
    if (field !== undefined && (typeof field !== 'number' || !Number.isFinite(field))) {
      return { ok: false, message: `waitOptions.${key} must be a finite number` };
    }
  }
  for (const key of ['visible', 'enabled', 'focused'] as const) {
    const field = value[key];
    if (field !== undefined && typeof field !== 'boolean') {
      return { ok: false, message: `waitOptions.${key} must be a boolean` };
    }
  }
  if (value.state !== undefined && !isPlainObject(value.state)) {
    return { ok: false, message: 'waitOptions.state must be an object' };
  }
  return { ok: true, waitOptions: value as WaitOptions };
}
