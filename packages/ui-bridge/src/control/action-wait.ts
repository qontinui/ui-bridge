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
 * An action's `visible` condition means "the action would accept it and
 * nothing covers it": the dispatch gate's own question plus occlusion, not the
 * strict `ElementState.visible`. An off-screen target is scrolled into view by
 * the action and an `opacity: 0` file input still takes input, so a wait on
 * the strict verdict would time out on a target the action itself succeeds
 * on; a target under an overlay (`visibilityReason: 'occluded'`) is waited on
 * until the overlay goes, as a modal scrim is. A plain `waitFor` keeps the
 * strict verdict.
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
 * An action wait's `visible` condition, over the state just polled: the
 * action's own gate would accept the target as rendered, and nothing covers
 * it. For a DOM node the gate is `isRenderedForAction` (the gate both
 * element-action doors apply before dispatch); for a geometry element it is
 * its reading — `visibilityReason: 'hidden'` is what `geometryElementArm`
 * refuses as `not-rendered`. Either way `visibilityReason: 'occluded'` fails
 * it. Off-screen, `opacity: 0`, clipped and unmeasured targets pass, as they
 * pass the gate.
 */
function actionAcceptsAsVisible(target: ActionTarget, state: ElementState): boolean {
  if (state.visibilityReason === 'occluded') return false;
  return isGeometryTarget(target)
    ? state.visibilityReason !== 'hidden'
    : isRenderedForAction(target);
}

/**
 * Wait for element conditions: poll `readState` until every condition in
 * `options` holds or the timeout passes. The reader is the target's own: a
 * node's live state, or a geometry element's reading — never a host node's
 * in its place.
 *
 * It always polls once, so `timeout: 0` checks once and does not wait; the
 * last poll is taken at the deadline and counts.
 *
 * `readVisible` answers the `visible` condition from the polled state; it
 * defaults to the state's own `visible` (the strict verdict, which a plain
 * `waitFor` asks about). An action's wait passes its own reading instead —
 * see {@link waitForActionTarget}.
 */
export async function waitForState(
  readState: () => ElementState,
  options: WaitOptions,
  readVisible: (state: ElementState) => boolean = (state) => state.visible
): Promise<WaitResult> {
  const opts = { ...DEFAULT_WAIT_OPTIONS, ...options };
  const startTime = performance.now();
  const deadline = startTime + opts.timeout;

  // `performance.now()` throughout: the loop guard must share the time base
  // `deadline` uses. Comparing epoch-millis `Date.now()` (~10¹²) against a
  // page-relative deadline (~10⁵) once short-circuited every wait — see the
  // action-executor wait-precondition regression test.
  for (;;) {
    const state = readState();
    if (conditionsMet(state, opts, readVisible)) {
      return { met: true, waitedMs: performance.now() - startTime, state };
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      return {
        met: false,
        waitedMs: performance.now() - startTime,
        state,
        error: `Timeout waiting for conditions after ${opts.timeout}ms`,
      };
    }
    // Never sleep past the deadline: the poll there is the last one.
    await sleep(Math.min(opts.interval, remaining));
  }
}

function conditionsMet(
  state: ElementState,
  opts: Required<WaitOptions>,
  readVisible: (state: ElementState) => boolean
): boolean {
  if (opts.visible && !readVisible(state)) return false;
  if (opts.enabled && !state.enabled) return false;
  if (opts.focused && !state.focused) return false;
  // Custom state conditions
  for (const [key, value] of Object.entries(opts.state ?? {})) {
    if (state[key as keyof ElementState] !== value) return false;
  }
  return true;
}

/**
 * An element action's wait on its resolved target, with `visible` read as
 * "the action would accept it and nothing covers it" (module docstring).
 */
export function waitForActionTarget(
  target: ActionTarget,
  options: WaitOptions
): Promise<WaitResult> {
  return waitForState(
    () => actionTargetState(target),
    options,
    (state) => actionAcceptsAsVisible(target, state)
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

/**
 * The longest `waitOptions.timeout` a relayed request may ask for. The runner
 * gives a WebSocket command 30 s (qontinui-runner `command_relay.rs`), so a
 * longer wait would come back as a transport timeout rather than as this
 * wait's `UB-ACTION-TIMEOUT`.
 */
export const MAX_RELAYED_WAIT_TIMEOUT_MS = 30000;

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
 * `timeout` is a finite number from 0 to {@link MAX_RELAYED_WAIT_TIMEOUT_MS},
 * whose `interval` is a finite number above 0, whose `visible` / `enabled` /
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
  const { timeout, interval } = value as { timeout?: number; interval?: number };
  if (timeout !== undefined && (timeout < 0 || timeout > MAX_RELAYED_WAIT_TIMEOUT_MS)) {
    return {
      ok: false,
      message: `waitOptions.timeout must be between 0 and ${MAX_RELAYED_WAIT_TIMEOUT_MS} ms`,
    };
  }
  if (interval !== undefined && interval <= 0) {
    return { ok: false, message: 'waitOptions.interval must be greater than 0' };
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
