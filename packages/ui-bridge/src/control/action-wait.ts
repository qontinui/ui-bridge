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
 * nothing covers it": the door's own pre-dispatch visibility gate plus
 * occlusion, not the strict `ElementState.visible`. An off-screen target is
 * scrolled into view by the action and an `opacity: 0` file input still takes
 * input, so a wait on the strict verdict would time out on a target the action
 * itself succeeds on; a target under an overlay (`visibilityReason:
 * 'occluded'`) is waited on until the overlay goes, as a modal scrim is. A
 * plain `waitFor` keeps the strict verdict.
 *
 * Each door waits on exactly the gate it then applies, passed in as the
 * `renderGate` of {@link waitForActionTarget}:
 *
 * - the HTTP executor: {@link actionVisibilityReason} — for a click-like
 *   action {@link getClickVisibilityReason} (the render check plus an inline
 *   zero size and an inline -9999px offset), for every other action the render
 *   check `isRenderedForAction` alone;
 * - the React relay: `isRenderedForAction`, for every action.
 *
 * A geometry element is gated on its reading on both doors: only
 * `visibilityReason: 'hidden'` is not rendered (`geometryElementArm`).
 */

import { getElementState, isRenderedForAction } from '../core/element-state';
import type { GeometryRegisteredElement } from '../core/geometry-element';
import type { SnapshotFreshness } from '../core/snapshot-signature';
import type { ElementState, WaitOptions } from '../core/types';
import { buildActionFailureDetails } from '../diagnostics';
import type { ControlActionResponse, WaitResult } from './types';

/**
 * Click-like actions that should be blocked when the target is disabled.
 * Includes `toggle`/`check`/`uncheck` because they call into click handlers
 * underneath in many component libraries.
 */
export const CLICK_LIKE_ACTIONS = new Set<string>([
  'click',
  'hoverClick',
  'doubleClick',
  'rightClick',
  'middleClick',
  'check',
  'uncheck',
  'toggle',
]);

/**
 * Why a click-like action's visibility pre-check refused the element.
 * Maps 1:1 onto `ActionFailureDetails.visibilityReason`.
 */
export type VisibilityReason = 'hidden' | 'off-screen' | 'occluded' | 'no-layout' | 'unmeasured';

/**
 * Inspect a click-like target for the "visible enough to interact" signals.
 * Returns `null` when the element is interactable; otherwise the specific
 * `VisibilityReason`.
 *
 * It first applies the shared render check (`isRenderedForAction`,
 * `core/element-state`: connected, no `display: none` on the node or a
 * flat-tree ancestor, slotted where its parent hosts an open shadow root, not
 * `visibility: hidden` or `collapse`; the node's own computed style included),
 * answering `hidden` when that fails. It then adds two inline-style reads the
 * shared check does not make: an explicit zero inline `width`/`height`
 * (`no-layout`), and an inline `position: absolute|fixed` with a `left`/`top`
 * at or beyond -9999px (`off-screen`). It is exported
 * because the server wait-for-element `clickable` condition mirrors this
 * executor's click path with it.
 *
 * Detection is **signal-driven, not measurement-driven**: it keys off
 * environment-independent CSS facts rather than `getBoundingClientRect()`
 * geometry. jsdom (the
 * test environment) returns an all-zero rect *and* a zero viewport for every
 * element regardless of CSS, so any rect/viewport heuristic would
 * false-positive on every element. Real browsers honour the CSS facts used
 * here, so the check is meaningful in production without being a no-op or a
 * jsdom landmine. Occlusion (`occluded`) needs an `elementFromPoint`
 * hit-test that is unreliable mid-animation and is intentionally not probed
 * here; it remains a valid discriminator populated by other paths.
 * Precedence: hidden > no-layout > off-screen.
 */
export function getClickVisibilityReason(element: HTMLElement): VisibilityReason | null {
  // Not rendered at all: disconnected, `display: none` on a flat-tree
  // ancestor (or itself), unslotted, or `visibility: hidden` / `collapse` —
  // the SAME check the relay dispatch gate and the relay `clickable`
  // condition apply (`core/element-state` `isRenderedForAction`, which judges
  // an <option> by its own style and its <optgroup>, then by its <select>),
  // so both arms refuse a click inside a `display: none` subtree and both
  // accept an option in a closed dropdown.
  if (!isRenderedForAction(element)) return 'hidden';

  // A zero-size box is `no-layout` — but ONLY when the environment actually
  // computes layout. jsdom returns an all-zero rect for every element
  // regardless of CSS, so a bare `width===0` test would false-positive
  // universally. Gate on an explicit, environment-independent zero-size CSS
  // declaration instead of the measured rect.
  const w = element.style.width;
  const h = element.style.height;
  if (w === '0px' || w === '0' || h === '0px' || h === '0') {
    return 'no-layout';
  }

  // Explicit off-screen positioning via inline style (a common "visually
  // hide" technique, e.g. left:-9999px). Only inspects the inline style so
  // it is deterministic and environment-independent.
  const inline = element.style;
  const offsetLeft = parseFloat(inline.left || '');
  const offsetTop = parseFloat(inline.top || '');
  if (
    (inline.position === 'absolute' || inline.position === 'fixed') &&
    ((Number.isFinite(offsetLeft) && offsetLeft <= -9999) ||
      (Number.isFinite(offsetTop) && offsetTop <= -9999))
  ) {
    return 'off-screen';
  }

  return null;
}

/**
 * The visibility verdict the HTTP executor's pre-dispatch gate
 * (`assertActionable`) reaches for `action` on `element`: `null` when it
 * accepts it.
 */
export function actionVisibilityReason(
  element: HTMLElement,
  action: string
): VisibilityReason | null {
  if (CLICK_LIKE_ACTIONS.has(action)) return getClickVisibilityReason(element);
  return isRenderedForAction(element) ? null : 'hidden';
}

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
 * An action wait's `visible` condition, over the state just polled: the door's
 * gate would accept the target, and nothing covers it. For a DOM node the gate
 * is the door's `renderGate`; for a geometry element it is its reading —
 * `visibilityReason: 'hidden'` is what `geometryElementArm` refuses as
 * `not-rendered`. Either way `visibilityReason: 'occluded'` fails it.
 */
function actionAcceptsAsVisible(
  target: ActionTarget,
  state: ElementState,
  renderGate: (element: HTMLElement) => boolean
): boolean {
  if (state.visibilityReason === 'occluded') return false;
  return isGeometryTarget(target) ? state.visibilityReason !== 'hidden' : renderGate(target);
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
 * `renderGate` is the calling door's own pre-dispatch visibility gate for this
 * action on a DOM node, so the wait never passes a target that gate then
 * refuses, nor waits on one it would accept.
 */
export function waitForActionTarget(
  target: ActionTarget,
  options: WaitOptions,
  renderGate: (element: HTMLElement) => boolean
): Promise<WaitResult> {
  return waitForState(
    () => actionTargetState(target),
    options,
    (state) => actionAcceptsAsVisible(target, state, renderGate)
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
  // Describe the awaited condition for the discriminator + template — the one
  // the wait actually ran, defaults included: `{ state: {...} }` alone still
  // waits on the defaulted `visible` and `enabled`.
  const opts = { ...DEFAULT_WAIT_OPTIONS, ...waitOptions };
  const conds: string[] = [];
  if (opts.visible) conds.push('visible');
  if (opts.enabled) conds.push('enabled');
  if (opts.focused) conds.push('focused');
  for (const [k, v] of Object.entries(opts.state ?? {})) {
    conds.push(`${k}=${String(v)}`);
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
      timeoutMs: opts.timeout,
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
 * The longest `waitOptions.timeout` an element action may ask for, on either
 * door. The runner gives a relayed command 30 s in all (qontinui-runner
 * `command_relay.rs`), and that budget also covers the settle, the action and
 * the transport, so the wait's bound stays a full second inside it: a wait
 * running to this bound still answers its own `UB-ACTION-TIMEOUT` rather than
 * a transport timeout.
 */
export const MAX_ACTION_WAIT_TIMEOUT_MS = 29000;

/** A request's `waitOptions`, read off the wire: absent, well-formed, or refused with why. */
export type WaitOptionsReading =
  | { readonly ok: true; readonly waitOptions: WaitOptions | undefined }
  | { readonly ok: false; readonly message: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Check a request's `waitOptions` as it arrived on the wire, before it reaches
 * {@link waitForActionTarget}. Both doors run it — the relay, whose request
 * fields are untyped (`ElementActionRequest`), and the HTTP executor, whose
 * `waitOptions` arrives from a wire body — so the two accept the same values
 * and neither passes an unchecked one into the wait. Absent (`undefined`) is no wait. Otherwise it is a plain object whose
 * `timeout` is a finite number from 0 to {@link MAX_ACTION_WAIT_TIMEOUT_MS},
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
  if (timeout !== undefined && (timeout < 0 || timeout > MAX_ACTION_WAIT_TIMEOUT_MS)) {
    return {
      ok: false,
      message: `waitOptions.timeout must be between 0 and ${MAX_ACTION_WAIT_TIMEOUT_MS} ms`,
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
