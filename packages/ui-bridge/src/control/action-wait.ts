/**
 * Action wait — the ONE implementation of an element action's `waitOptions`,
 * and the pre-dispatch gate predicates it waits on.
 *
 * Both element-action doors import it: the HTTP executor
 * (`DefaultActionExecutor.executeAction`) and the React relay's
 * `executeElementAction` case (`../react/commandHandlers.ts`), which never
 * calls the executor. A second copy in the relay would drift from this one,
 * and that drift is how the relay came to drop `waitOptions` altogether (plan
 * `2026-12-08-the-ui-bridge-relay-drops-the-wait-an-element-action-asks-for`).
 *
 * In an element action's wait, `visible` and `enabled` mean "the action would
 * accept it": each door's own pre-dispatch gate, not the strict
 * `ElementState.visible` / `ElementState.enabled`. An off-screen target is
 * scrolled into view by the action, an `opacity: 0` file input still takes
 * input, and a `hoverClick` waives `pointer-events: none`, so a wait on the
 * strict reading would time out on a target the action itself succeeds on.
 * `visible` also waits out an overlay (`visibilityReason: 'occluded'`), as a
 * modal scrim is waited out. There are two exceptions: `unhover`, which waives
 * occlusion outright (it releases the page's one forced hover whatever element
 * it names), and a target that declares `pointer-events: none` ITSELF (its
 * parent does not), under an action whose gate tolerates it: the hit-test skips
 * such a node, so its `occluded` reading is an artefact. A `none` INHERITED
 * from an ancestor is read as a modal's (Radix sets it on `<body>`) and is
 * waited out, so a control whose `none` comes from a hover-gated wrapper that
 * is not also `opacity: 0` still waits on the hit-test reading. A `state: {
 * visible | enabled }` condition still reads the strict `ElementState` field,
 * and a plain `waitFor` keeps the strict reading throughout.
 *
 * Each door passes its gate as the {@link ActionGate} of
 * {@link waitForActionTarget}; what each one waits on is stated there.
 */

import {
  getElementState,
  isRenderedForAction,
  isVisibilityUnmeasured,
} from '../core/element-state';
import { isInteractionBlocked, readInteractionBlockers } from '../core/a11y';
import { isGeometryPointerVerb, type GeometryRegisteredElement } from '../core/geometry-element';
import type { SnapshotFreshness } from '../core/snapshot-signature';
import type { ElementState, WaitOptions } from '../core/types';
import { composedAncestry } from '../core/composed-tree';
import { measureReachability, type ReachabilityReading } from '../core/reachability';
import { buildActionFailureDetails } from '../diagnostics';
import { checkArm, clickTargetArm, toggleArm } from './element-arms';
import { DEFAULT_SETTLE_TIMEOUT_MS, settleAfter } from './forced-hover';
import { scrollerViewport, userScrollableAxes } from './page-scroll-container';
import { clientPointOf } from './pointer-input';
import { sleep } from './sleep';
import type { ControlActionResponse, MouseAction, WaitResult } from './types';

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
 * jsdom landmine. Occlusion is not one of its reasons: it needs a hit-test,
 * which can read a cover that is still animating away, so it is measured by
 * the separate, settling gate {@link refuseWhenBlocked}, which both doors
 * await after this one and which refuses as `UB-ELEM-BLOCKED`.
 * Precedence: hidden > no-layout > off-screen.
 */
export function getClickVisibilityReason(
  element: HTMLElement | SVGElement
): VisibilityReason | null {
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
  element: HTMLElement | SVGElement,
  action: string
): VisibilityReason | null {
  if (CLICK_LIKE_ACTIONS.has(action)) return getClickVisibilityReason(element);
  return isRenderedForAction(element) ? null : 'hidden';
}

/**
 * Click-time disabled signals — the per-signal envelope `getClickRefusal`
 * (below) surfaces on `ElementDisabledError` so callers can disambiguate WHICH
 * signal refused the click. It only RESHAPES `core/a11y`'s
 * `readInteractionBlockers`; the verdict itself is `isInteractionBlocked`, the
 * same fold the `ElementState` readers publish as `state.enabled` — a second,
 * click-only copy is precisely how the reader and the actor drifted apart
 * before (a `pointer-events: none` control read `enabled: true` and then had
 * its click refused).
 */
export interface ClickDisabledSignals {
  disabled: true;
  ariaDisabled: boolean;
  nativeDisabled: boolean;
  pointerEvents: string;
}

/**
 * Click-like actions for which a base-state `pointer-events: none` is NOT a
 * blocking signal. `hoverClick` exists specifically to drive a control whose
 * `pointer-events` are gated behind a CSS `:hover`/`group-hover` rule
 * (e.g. the runner's `ZoneHoverActions` toolbar buttons). The gate runs on the
 * UN-hovered reading, before `hoverClick` forces the hover (`forced-hover.ts`)
 * that flips such a control to `pointer-events: auto`, so refusing it there
 * would defeat its purpose. The waiver is also the safety net for a hover rule
 * the forced hover cannot reach (a cross-origin sheet): the click is dispatched
 * on the element (`pointer-input.ts`), and a dispatched event reaches its target
 * whatever its `pointer-events`, as a native `element.click()` did. A genuine
 * `aria-disabled`/native `disabled` still blocks it — only the pointer-events
 * discriminator is waived.
 */
const POINTER_EVENTS_TOLERANT_ACTIONS = new Set<string>(['hoverClick']);

/**
 * The built-in verbs a natively `disabled` control still takes: none of them
 * changes the control's value or state or activates it. Browsers apply
 * `:hover` and deliver `mouseover` to a disabled control (so hovering one to
 * read its "why disabled" tooltip works), and scrolling or blurring touches
 * nothing the `disabled` attribute guards.
 */
const NATIVE_DISABLED_TOLERANT_ACTIONS = new Set<string>([
  'hover',
  'unhover',
  'scroll',
  'scrollIntoView',
  'blur',
]);

/**
 * Whether a natively `disabled` control refuses `action` — the ONE verdict
 * both dispatchers apply (`assertActionable` here, the relay's gate in
 * `react/commandHandlers.ts` `executeElementAction`). Every mutating verb is
 * refused: the text and value verbs, `select`, `submit`, `reset`, `drag`,
 * `focus`, the click-like actions, and every custom action (`custom`: the
 * element's own registration handles `action`, whatever its name), since a
 * handler's effect is unknown. Only {@link NATIVE_DISABLED_TOLERANT_ACTIONS}
 * pass.
 */
export function refusedWhenNativelyDisabled(action: string, custom: boolean): boolean {
  return custom || !NATIVE_DISABLED_TOLERANT_ACTIONS.has(action);
}

/**
 * The click-like refusal verdict, shared by BOTH dispatch paths — the HTTP
 * action executor below and the React IPC relay (`react/commandHandlers.ts`).
 *
 * Returns `null` when `action` is not click-like or nothing blocks it;
 * otherwise the per-signal envelope plus the human-readable reasons. The fold
 * is `core/a11y`'s `isInteractionBlocked`, with the pointer-events waiver for
 * `POINTER_EVENTS_TOLERANT_ACTIONS` passed as its option — so the executor,
 * the relay and `ElementState.enabled` answer from one predicate. Before this
 * lived here the relay refused native `disabled` only, and a relay `click` on
 * an `aria-disabled` / `pointer-events: none` control reported success while
 * the executor path (and the element's own `enabled: false`) refused it.
 */
export function getClickRefusal(
  element: HTMLElement | SVGElement,
  action: string
): { signals: ClickDisabledSignals; reasons: string[] } | null {
  if (!CLICK_LIKE_ACTIONS.has(action)) return null;
  const blockers = readInteractionBlockers(element);
  const ignorePointerEvents = POINTER_EVENTS_TOLERANT_ACTIONS.has(action);
  if (!isInteractionBlocked(blockers, { ignorePointerEvents })) return null;
  // A waived signal is not a reason: fold the waiver into the struct once, so
  // the verdict above and the reasons below cannot disagree.
  const signals = ignorePointerEvents ? { ...blockers, pointerEventsNone: false } : blockers;
  const reasons: string[] = [];
  if (signals.ariaDisabled) reasons.push('aria-disabled=true');
  if (signals.disabled) reasons.push('natively disabled');
  if (signals.pointerEventsNone) reasons.push('pointer-events:none');
  return {
    signals: {
      disabled: true,
      ariaDisabled: blockers.ariaDisabled,
      nativeDisabled: blockers.disabled,
      pointerEvents: blockers.pointerEvents,
    },
    reasons,
  };
}

/**
 * How long a cover that has finished animating may still be in the page: an app
 * that unmounts it after `animationend` does so in a later task.
 */
const UNMOUNT_GRACE_MS = 150;
const UNMOUNT_POLL_MS = 25;

/** A target measured covered: what covers it, and how much of it. */
export type BlockedReading = Extract<ReachabilityReading, { verdict: 'blocked' }>;

/** The actions a press on the control's label performs as well: it passes on one plain `click`. */
export const LABEL_PRESS_ACTIONS = new Set(['click', 'check', 'uncheck', 'toggle']);

/** The client point `params.position` aims at on `target`, or `undefined` when the caller aimed at none. */
function aimedPoint(
  target: HTMLElement | SVGElement,
  params: Record<string, unknown> | undefined
): { x: number; y: number } | undefined {
  const position = (params as MouseAction | undefined)?.position;
  if (!Number.isFinite(position?.x) && !Number.isFinite(position?.y)) return undefined;
  const { clientX, clientY } = clientPointOf(target, { position });
  return { x: clientX, y: clientY };
}

/**
 * Whether a user's pointer could reach `target` now, at `params.position` alone
 * when the caller aimed (the point the click is dispatched at), else over its
 * box, or its labels for an `action` a press on a label performs as well.
 */
export function readReachability(
  target: HTMLElement | SVGElement,
  params: Record<string, unknown> | undefined,
  action: string
): ReachabilityReading {
  return measureReachability(target, {
    point: aimedPoint(target, params),
    viaLabel: LABEL_PRESS_ACTIONS.has(action),
  });
}

/**
 * Bring a covered `target` (the aimed point, else its centre) to the middle of
 * the scrollers a user can move and read it again: a user scrolls a control out
 * from under a sticky header or a fixed footer. By hand rather than
 * `scrollIntoView`, which also moves `overflow: hidden` boxes no user can scroll
 * and the pages embedding this one. When it is still covered the scroll offsets
 * are put back, so a refusal leaves the page where it was.
 */
function readScrolledClear(
  target: HTMLElement | SVGElement,
  params: Record<string, unknown> | undefined,
  action: string,
  covered: BlockedReading
): ReachabilityReading {
  const moved: Array<readonly [Element, number, number]> = [];
  for (const scroller of composedAncestry(target).slice(1)) {
    const axes = userScrollableAxes(scroller);
    if (!axes.x && !axes.y) continue;
    const { scrollLeft, scrollTop } = scroller;
    const view = scrollerViewport(scroller);
    const box = target.getBoundingClientRect();
    const point = aimedPoint(target, params) ?? {
      x: box.left + box.width / 2,
      y: box.top + box.height / 2,
    };
    // `instant`: a page's `scroll-behavior: smooth` would leave it mid-scroll here.
    scroller.scrollBy?.({
      left: axes.x ? point.x - (view.left + view.width / 2) : 0,
      top: axes.y ? point.y - (view.top + view.height / 2) : 0,
      behavior: 'instant',
    });
    if (scroller.scrollLeft !== scrollLeft || scroller.scrollTop !== scrollTop) {
      moved.push([scroller, scrollLeft, scrollTop]);
    }
  }
  if (moved.length === 0) return covered;
  const reading = readReachability(target, params, action);
  // `unknown` dispatches here as it does unscrolled: a target in a shadow root or
  // inside a frame reads so once nothing measured covers it.
  if (reading.verdict === 'reachable' || reading.verdict === 'unknown') return reading;
  for (const [scroller, left, top] of moved) {
    scroller.scrollTo({ left, top, behavior: 'instant' });
  }
  return covered;
}

/**
 * {@link readReachability}, with a `blocked` reading given every chance a user
 * has: a cover may be a dialog still fading out, so the running animations are
 * awaited (bounded) and the app is given {@link UNMOUNT_GRACE_MS} to remove what
 * faded, and a target still covered is scrolled clear
 * ({@link readScrolledClear}). Any other first reading is returned
 * synchronously, so a click nothing covers yields no turn between its gates and
 * its dispatch. A promise means time passed: the caller re-runs its other gates.
 */
export function measureSettledReachability(
  target: HTMLElement | SVGElement,
  params: Record<string, unknown> | undefined,
  action: string
): ReachabilityReading | Promise<ReachabilityReading> {
  const first = readReachability(target, params, action);
  if (first.verdict !== 'blocked') return first;
  return settleCovered(target, params, action);
}

async function settleCovered(
  target: HTMLElement | SVGElement,
  params: Record<string, unknown> | undefined,
  action: string
): Promise<ReachabilityReading> {
  await settleAfter(document, new Set(), DEFAULT_SETTLE_TIMEOUT_MS);
  let reading = readReachability(target, params, action);
  for (let waited = 0; reading.verdict === 'blocked' && waited < UNMOUNT_GRACE_MS; ) {
    await sleep(UNMOUNT_POLL_MS);
    waited += UNMOUNT_POLL_MS;
    reading = readReachability(target, params, action);
  }
  return reading.verdict === 'blocked'
    ? readScrolledClear(target, params, action, reading)
    : reading;
}

/**
 * The node a click-like `action` acts on: a `<details>` is clicked through its
 * `<summary>`. `null` when the verb has no arm for the element, whose typed
 * element-kind refusal takes precedence over any cover.
 */
function pressedNode(
  element: HTMLElement | SVGElement,
  action: string,
  custom: boolean
): HTMLElement | SVGElement | null {
  if (action === 'check' || action === 'uncheck' || action === 'toggle') {
    const arm = action === 'toggle' ? toggleArm(element) : checkArm(element, action === 'check');
    return arm.ok || custom ? element : null;
  }
  // The other buttons are pressed on the element itself.
  if (action === 'rightClick' || action === 'middleClick') return element;
  const arm = clickTargetArm(element);
  if (arm.ok) return arm.target;
  return custom ? element : null;
}

/** `params.dispatchMode: 'programmatic'`: the caller asks for a scripted dispatch, not a user's press. */
export function isProgrammaticDispatch(params: Record<string, unknown> | undefined): boolean {
  return params?.dispatchMode === 'programmatic';
}

/**
 * The covered-target refusal, shared by BOTH dispatch paths and applied after
 * {@link getClickRefusal}: the reading that refuses a click-like `action`, or
 * `null` to dispatch. It answers `null` synchronously unless the first reading
 * is `blocked`; a caller awaits only a promise, so an action that is not
 * refused still runs in the turn its gates ran in, and re-runs those gates when
 * a promise answered `null`: the target can be removed or disabled while a cover
 * is waited out. Only a target MEASURED covered is refused; a point the
 * hit-test cannot judge, a clipped target and an off-screen one all dispatch
 * (`core/reachability.ts`).
 *
 * `custom` is whether the element's own registration handles `action`: the
 * refusal runs before custom-action precedence, as {@link getClickRefusal}
 * does. `hoverClick` is not measured here: at rest a hover-revealed control is
 * `pointer-events: none`, so each door measures it after its forced hover.
 */
export function refuseWhenBlocked(
  element: HTMLElement | SVGElement,
  action: string,
  params: Record<string, unknown> | undefined,
  custom: boolean
): Promise<BlockedReading | null> | null {
  if (!CLICK_LIKE_ACTIONS.has(action) || action === 'hoverClick') return null;
  if (isProgrammaticDispatch(params)) return null;
  const target = pressedNode(element, action, custom);
  return target && refusalOf(measureSettledReachability(target, params, action));
}

/**
 * {@link refuseWhenBlocked} for `select` on a combobox `trigger`, which opens by
 * a press. Its label is no stand-in: a trigger that opens on `pointerdown`
 * ignores the bare `click` a label passes on.
 */
export function refuseCoveredTrigger(
  trigger: HTMLElement | SVGElement,
  params: Record<string, unknown> | undefined
): Promise<BlockedReading | null> | null {
  if (isProgrammaticDispatch(params)) return null;
  return refusalOf(measureSettledReachability(trigger, params, 'select'));
}

function refusalOf(
  reading: ReachabilityReading | Promise<ReachabilityReading>
): Promise<BlockedReading | null> | null {
  // Only a first reading of `blocked` is a promise.
  if (!(reading instanceof Promise)) return null;
  return reading.then((settled) => (settled.verdict === 'blocked' ? settled : null));
}

/** The refusal's message, one wording for every door. */
export function blockedMessage(action: string, reading: BlockedReading): string {
  return (
    `element is blocked by "${reading.occludedBy}", which covers it where the pointer would ` +
    `land; ${action} was not dispatched`
  );
}

/**
 * Whether both doors' disabled refusals let `action` through on `element`:
 * {@link getClickRefusal} for a click-like action (with `hoverClick`'s
 * `pointer-events` waiver), else a native `disabled` refusal for a verb
 * {@link refusedWhenNativelyDisabled} names (`custom`: the element's own
 * registration handles `action`). `unhover` is never refused. This is the
 * verdict the executor's `assertActionable` and the relay's gate each reach.
 */
export function actionAcceptsAsEnabled(
  element: HTMLElement | SVGElement,
  action: string,
  custom: boolean
): boolean {
  if (action === 'unhover') return true;
  if (CLICK_LIKE_ACTIONS.has(action)) return getClickRefusal(element, action) === null;
  return !(
    refusedWhenNativelyDisabled(action, custom) && readInteractionBlockers(element).disabled
  );
}

/** An element action's target: a DOM node, or a geometry element (a 3D entity drawn in a canvas). */
export type ActionTarget = HTMLElement | SVGElement | GeometryRegisteredElement;

/**
 * A door's own pre-dispatch gate for one action: what its `visible` and
 * `enabled` wait conditions wait on. `rendered` / `enabled` judge a DOM node;
 * a geometry element is judged by its arm (`geometryElementArm`) for `action`.
 */
export interface ActionGate {
  /** The action the door will dispatch, and its params. */
  readonly action: string;
  readonly params?: Record<string, unknown>;
  /** The registration that owns the node right now handles `action`. */
  custom(element: HTMLElement | SVGElement): boolean;
  /** The door's visibility gate accepts the node. */
  rendered(element: HTMLElement | SVGElement): boolean;
  /** The door's disabled refusals let the action through on the node. */
  enabled(element: HTMLElement | SVGElement): boolean;
}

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
 * `options` over {@link DEFAULT_WAIT_OPTIONS}, field by field: an absent or
 * `undefined` field takes its default, and so does a `timeout` that is not a
 * finite number or an `interval` that is not a finite number above 0 — so a
 * wait always has a deadline it reaches.
 */
export function resolveWaitOptions(options: WaitOptions): Required<WaitOptions> {
  const finite = (n: number | undefined): n is number =>
    typeof n === 'number' && Number.isFinite(n);
  return {
    visible: options.visible ?? DEFAULT_WAIT_OPTIONS.visible,
    enabled: options.enabled ?? DEFAULT_WAIT_OPTIONS.enabled,
    focused: options.focused ?? DEFAULT_WAIT_OPTIONS.focused,
    state: options.state ?? DEFAULT_WAIT_OPTIONS.state,
    timeout: finite(options.timeout) ? options.timeout : DEFAULT_WAIT_OPTIONS.timeout,
    interval:
      finite(options.interval) && options.interval > 0
        ? options.interval
        : DEFAULT_WAIT_OPTIONS.interval,
  };
}

export { sleep };

/**
 * Whether an action target is a geometry element (a 3D entity drawn in a
 * canvas) rather than a DOM node.
 */
export function isGeometryTarget(target: ActionTarget): target is GeometryRegisteredElement {
  return typeof (target as Partial<GeometryRegisteredElement>).geometry === 'function';
}

/**
 * A geometry element's state while a wait polls it. One unregistered during the
 * wait is no longer drawn, so it reads not visible, whatever its reader still
 * answers: a reader that has lost its entity answers nothing at all.
 */
export function geometryStateNow(entry: GeometryRegisteredElement): ElementState {
  const state = entry.getState();
  return entry.mounted === false
    ? { ...state, visible: false, visibilityReason: 'no-layout' }
    : state;
}

/**
 * An action target's state: a geometry element's reading, else the node's
 * live state. Never a geometry element's host node read in its place.
 */
export function actionTargetState(target: ActionTarget): ElementState {
  return isGeometryTarget(target) ? target.getState() : getElementState(target);
}

/** How a wait reads its `visible` and `enabled` conditions from a polled state. */
interface ConditionReaders {
  visible(state: ElementState): boolean;
  enabled(state: ElementState): boolean;
}

/** The strict readings: the state's own `visible` and `enabled` (a plain `waitFor`). */
const STRICT_READERS: ConditionReaders = {
  visible: (state) => state.visible,
  enabled: (state) => state.enabled,
};

/**
 * Wait for element conditions: poll `readState` until every condition in
 * `options` holds or the timeout passes. The reader is the target's own: a
 * node's live state, or a geometry element's reading — never a host node's
 * in its place.
 *
 * It always polls once, so `timeout: 0` checks once and does not wait; the
 * last poll is taken at the deadline and counts. Options resolve through
 * {@link resolveWaitOptions}, so the loop always ends.
 *
 * A poll whose reader answers `null` found no target. It meets no conditions,
 * whatever they are, and the wait goes on to the same deadline; a wait that
 * runs out there reports the last state it did read, and says the element was
 * gone.
 *
 * `readers` answer the `visible` and `enabled` conditions from the polled
 * state; they default to the strict `ElementState` fields (a plain `waitFor`).
 * An action's wait passes its door's gate instead — see
 * {@link waitForActionTarget}.
 */
export async function waitForState(
  readState: () => ElementState | null,
  options: WaitOptions,
  readers: ConditionReaders = STRICT_READERS
): Promise<WaitResult> {
  const opts = resolveWaitOptions(options);
  const startTime = performance.now();
  const deadline = startTime + opts.timeout;
  let lastState: ElementState | undefined;

  // `performance.now()` throughout: the loop guard must share the time base
  // `deadline` uses. Comparing epoch-millis `Date.now()` (~10¹²) against a
  // page-relative deadline (~10⁵) once short-circuited every wait — see the
  // action-executor wait-precondition regression test.
  for (;;) {
    const state = readState();
    if (state) lastState = state;
    if (state && conditionsMet(state, opts, readers)) {
      return { met: true, waitedMs: performance.now() - startTime, state };
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      return {
        met: false,
        waitedMs: performance.now() - startTime,
        state: lastState,
        error:
          `Timeout waiting for conditions after ${opts.timeout}ms` +
          (state ? '' : ' (the element left the page and did not come back)'),
        ...(state && waitsOnlyOnUnmeasuredVisibility(state, opts, readers)
          ? { visibilityUnmeasured: true as const }
          : {}),
      };
    }
    // Never sleep past the deadline: the poll there is the last one.
    await sleep(Math.min(opts.interval, remaining));
  }
}

function conditionsMet(
  state: ElementState,
  opts: Required<WaitOptions>,
  readers: ConditionReaders
): boolean {
  if (opts.visible && !readers.visible(state)) return false;
  if (opts.enabled && !readers.enabled(state)) return false;
  if (opts.focused && !state.focused) return false;
  // Custom state conditions read the strict state, whatever the readers. An
  // unmeasured `visible: false` is unknown, so it does not meet a wait for
  // `visible: false`.
  for (const [key, value] of Object.entries(opts.state)) {
    if (state[key as keyof ElementState] !== value) return false;
    if (key === 'visible' && isVisibilityUnmeasured(state)) return false;
  }
  return true;
}

/**
 * Whether an unmeasured visibility is the ONLY thing between this state and a
 * `state: { visible: true }` wait: every other awaited condition holds.
 */
function waitsOnlyOnUnmeasuredVisibility(
  state: ElementState,
  opts: Required<WaitOptions>,
  readers: ConditionReaders
): boolean {
  if (opts.state.visible !== true || !isVisibilityUnmeasured(state)) return false;
  const { visible: _awaited, ...others } = opts.state;
  return conditionsMet(state, { ...opts, state: others }, readers);
}

/**
 * An element action's wait on its resolved target.
 *
 * For a DOM node, each condition waits on the calling door's own `gate` for
 * this action, so the wait never passes a target that door then refuses, nor
 * waits on one it would accept:
 *
 * - `visible`: `gate.rendered(node)`, and no cover the action waits out
 *   ({@link waitsOnCover}). The one target it waits on that the door may still
 *   accept is a covered one the door would scroll clear, since a poll never
 *   scrolls. The HTTP executor's gate is
 *   {@link actionVisibilityReason} — for a click-like action
 *   {@link getClickVisibilityReason} (the render check plus an inline zero
 *   size and an inline -9999px offset), for any other action the render check
 *   `isRenderedForAction` alone. The relay's gate is `isRenderedForAction`.
 *   Both gates accept anything for `unhover`, which neither door refuses for
 *   visibility, and its wait does not wait on occlusion either: it releases
 *   the page's single forced hover whatever element it names.
 * - `enabled`: `gate.enabled(node)` — on both doors
 *   {@link actionAcceptsAsEnabled}: the click refusal (with `hoverClick`'s
 *   `pointer-events` waiver) for a click-like action, native `disabled` for a
 *   verb that refuses it, nothing for `unhover`.
 *
 * For a geometry element both doors dispatch through `geometryElementArm`,
 * and the wait follows that arm for `gate.action` over the polled reading —
 * see {@link geometryWaitReaders}.
 *
 * `focused` and `state` read the polled `ElementState` as they are.
 *
 * A DOM target is resolved again on every poll with the door's own `resolve`,
 * because a React remount replaces the node under an id: the wait goes on with
 * the new node, to the deadline it started with. The answer's `target` is the
 * node the last poll read, and the door dispatches to THAT one, with the
 * registration that owns it now. When `resolve` finds nothing:
 *
 * - and the last node is still in the document, the wait stays on it (an older
 *   page's target registry has no read-only probe, so `resolve` can miss a node
 *   the door itself found);
 * - otherwise the poll found no target, and meets no conditions. `unhover` is
 *   exempt: it releases the page's single forced hover whatever element it
 *   names, an unmounted one included.
 *
 * A geometry target is never resolved again: the wait is on the entity the door
 * resolved, never on another one registered under its id meanwhile. An entity
 * unregistered during the wait never meets the `visible` condition again.
 */
export async function waitForActionTarget(
  target: ActionTarget,
  options: WaitOptions,
  gate: ActionGate,
  resolve: () => HTMLElement | SVGElement | null
): Promise<WaitResult & { target: ActionTarget }> {
  if (isGeometryTarget(target)) {
    const waited = await waitForState(
      () => geometryStateNow(target),
      options,
      geometryWaitReaders(target, gate.action)
    );
    return { ...waited, target };
  }
  let node = target;
  const waited = await waitForState(
    () => {
      const found = resolve();
      if (found?.isConnected) node = found;
      else if (!node.isConnected && gate.action !== 'unhover') return null;
      return getElementState(node);
    },
    options,
    {
      visible: (state) => !waitsOnCover(node, state, gate) && gate.rendered(node),
      enabled: () => gate.enabled(node),
    }
  );
  return { ...waited, target: node };
}

/**
 * Whether the wait holds `gate.action` back for something over `element`. A
 * click-like action waits on the reading its covered-target refusal takes; every
 * other verb, and `hoverClick`, which is measured only once hovered, waits on
 * the polled `'occluded'` unless {@link occlusionWaived}. A programmatic
 * dispatch waits on neither.
 */
function waitsOnCover(
  element: HTMLElement | SVGElement,
  state: ElementState,
  gate: ActionGate
): boolean {
  const { action, params } = gate;
  if (isProgrammaticDispatch(params)) return false;
  if (CLICK_LIKE_ACTIONS.has(action) && action !== 'hoverClick') {
    const node = pressedNode(element, action, gate.custom(element));
    return node !== null && readReachability(node, params, action).verdict === 'blocked';
  }
  return state.visibilityReason === 'occluded' && !occlusionWaived(element, action);
}

/**
 * Whether an `'occluded'` reading is no reason to wait for `action` on
 * `element`:
 *
 * - `unhover`: it releases the page's single forced hover whatever element it
 *   names, so nothing over that element matters to it;
 * - a target whose `pointer-events: none` is its own
 *   ({@link ownsPointerEventsNone}, not inherited from a modal's `<body>`), under an action whose
 *   gate does not refuse `pointer-events: none` — every action but the
 *   click-like ones, plus {@link POINTER_EVENTS_TOLERANT_ACTIONS}
 *   (`hoverClick`). This is {@link actionAcceptsAsEnabled} on both doors: only
 *   {@link getClickRefusal} reads the signal. The occlusion hit-test
 *   (`document.elementFromPoint`) skips such a node, so it reads `'occluded'`
 *   by whatever lies beneath it, while the action is dispatched on the element
 *   itself.
 */
function occlusionWaived(element: HTMLElement | SVGElement, action: string): boolean {
  if (action === 'unhover') return true;
  const gateIgnoresPointerEvents =
    !CLICK_LIKE_ACTIONS.has(action) || POINTER_EVENTS_TOLERANT_ACTIONS.has(action);
  return gateIgnoresPointerEvents && ownsPointerEventsNone(element);
}

/**
 * Whether `element`'s effective `pointer-events: none` is its OWN, declared on
 * the element itself (a hover-gated control), and not inherited from an
 * ancestor. An open modal sets `pointer-events: none` on `<body>` (Radix
 * `DismissableLayer`), and every background target then inherits it while its
 * scrim really does cover them. Waiving occlusion there would let the wait
 * pass at once under a real overlay. Read as: the element's computed value is
 * `none`, and its parent's is not.
 */
function ownsPointerEventsNone(element: HTMLElement | SVGElement): boolean {
  if (!readInteractionBlockers(element).pointerEventsNone) return false;
  const parent = element.parentElement;
  return parent === null || !readInteractionBlockers(parent).pointerEventsNone;
}

/**
 * A geometry element's `visible` / `enabled` wait readers, arm by arm as
 * `geometryElementArm` (`./element-arms.ts`) decides `action` — read from the
 * polled reading, so each poll reads the entity once:
 *
 * - its own custom action: refused `not-rendered` on `visibilityReason:
 *   'hidden'` and `disabled` on `enabled: false`, so `visible` waits for it to
 *   be neither hidden nor covered (`'occluded'`), `enabled` for `enabled`;
 * - a pointer verb with no such custom action: refused `disabled` on
 *   `enabled: false`; with a `pointerTarget` reader, refused when that reader
 *   answers no point — its visibility is the reader's answer, whatever the
 *   reading says (`visible` asks the reader, as the `clickable` wait does; the
 *   reader's `beforeDispatch` stays the door's to call); with no reader it is
 *   the element-kind refusal, which no wait changes;
 * - any other verb: the element-kind refusal — nothing to wait for.
 *
 * An entry unregistered during the wait never reads `visible`, on any arm.
 */
function geometryWaitReaders(entry: GeometryRegisteredElement, action: string): ConditionReaders {
  if (entry.customActions?.[action]) {
    return {
      visible: (state) =>
        entry.mounted !== false &&
        state.visibilityReason !== 'hidden' &&
        state.visibilityReason !== 'occluded',
      enabled: (state) => state.enabled !== false,
    };
  }
  if (isGeometryPointerVerb(action)) {
    const reader = entry.pointerTarget;
    return {
      visible: () => entry.mounted !== false && (reader ? reader(action).ok : true),
      enabled: (state) => state.enabled !== false,
    };
  }
  return { visible: () => entry.mounted !== false, enabled: () => true };
}

/**
 * The failure an element action answers when its wait ran out:
 * `UB-ACTION-TIMEOUT`, or `UB-OBS-HIT-TEST-UNMEASURABLE` when all it still
 * waited on was a visibility that could not be measured
 * (`WaitResult.visibilityUnmeasured`), which waiting longer does not answer.
 * It carries the awaited condition, the time waited and the state the last poll read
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
  const opts = resolveWaitOptions(waitOptions);
  const conds: string[] = [];
  if (opts.visible) conds.push('visible');
  if (opts.enabled) conds.push('enabled');
  if (opts.focused) conds.push('focused');
  for (const [k, v] of Object.entries(opts.state)) {
    conds.push(`${k}=${String(v)}`);
  }
  const waitCondition = conds.length > 0 ? conds.join(', ') : 'element condition';
  const roundedWait = Math.round(waitResult.waitedMs);
  const failureCode = waitResult.visibilityUnmeasured
    ? 'UB-OBS-HIT-TEST-UNMEASURABLE'
    : 'UB-ACTION-TIMEOUT';
  return {
    success: false,
    error: message,
    elementState: waitResult.state,
    failureDetails: buildActionFailureDetails(failureCode, message, {
      elementId,
      visibilityReason: waitResult.visibilityUnmeasured ? 'unmeasured' : undefined,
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
 * The longest `waitOptions.timeout` a request arriving over the WIRE may ask
 * for: the relay and the HTTP routes pass it to {@link readWaitOptions}. The
 * runner gives a relayed command 30 s in all (qontinui-runner
 * `src-tauri/src/mcp/command_relay.rs`), and that budget also covers the
 * settle, the action and the transport, so the wait's bound stays a full second
 * inside it: a wait running to this bound still answers its own
 * `UB-ACTION-TIMEOUT` rather than a transport timeout.
 *
 * It is also the per-REQUEST bound on the wait after an action (`waitAfter`,
 * `./wait-after.ts`) at those doors: each records when the request arrived and
 * passes `waitAfterDeadline` (that time plus this bound) to the executor, which
 * caps the wait at what is left of it, so a slow action or a long `waitOptions`
 * wait leaves the wait after it less time, down to none (`budget_exhausted`).
 * A batch's steps share the batch's own deadline. The `waitOptions` wait
 * itself is still bound per wait.
 *
 * The cap applies at those two doors only. `DefaultActionExecutor.executeAction`
 * reads `waitOptions` uncapped, so a door that calls it directly is not
 * capped. One such door is the runner's own-webview door: qontinui-runner
 * `src/hooks/ui-bridge-events` `useControlEvents` `execute_action` calls
 * `bridge.executeAction`, under the runner's 10 s `ui_bridge_ipc` budget. A
 * wait longer than that budget there ends in the IPC timeout, not in its own
 * `UB-ACTION-TIMEOUT`. That gap predates this cap and is recorded as a
 * follow-up.
 *
 * A second recorded gap: the standalone server package
 * (`packages/ui-bridge-server`, `src/handlers.ts` `executeElementAction`)
 * forwards `waitOptions` to the executor unread. Nothing caps it there and no
 * wire check runs. Its element and component routes forward `waitAfterTimeout`
 * the same way (`./wait-after.ts`), so the executor reads it unbound there too,
 * and they pass no `waitAfterDeadline` (they do hand the executor's
 * `idleWaitOutcome` back, as they hand back the whole answer).
 * That package imports `@qontinui/ui-bridge` only through its built subpath
 * exports, under the dependency range in its `package.json`, and no published
 * `@qontinui/ui-bridge/control` exports {@link readWaitOptions} or the
 * wait-after readers. So applying them there needs them exported first. The
 * release that ships the export can carry the change that applies them: a
 * changeset naming both packages raises that package's dependency floor to
 * the release (`.changeset/README.md`, co-release floors).
 */
export const MAX_ACTION_WAIT_TIMEOUT_MS = 29000;

/**
 * The shortest `waitOptions.interval` a wire request may ask for. A shorter
 * poll spins the page's main thread for the length of the wait (each poll
 * reads layout and runs a hit-test) and observes nothing a 10 ms poll misses.
 */
export const MIN_WIRE_WAIT_INTERVAL_MS = 10;

/** The fields a `waitOptions` may carry (`WaitOptions`). */
const WAIT_OPTION_KEYS: ReadonlySet<string> = new Set([
  'timeout',
  'interval',
  'visible',
  'enabled',
  'focused',
  'state',
]);

/** A request's `waitOptions`, read off the wire: absent, well-formed, or refused with why. */
export type WaitOptionsReading =
  | { readonly ok: true; readonly waitOptions: WaitOptions | undefined }
  | { readonly ok: false; readonly message: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Check a request's `waitOptions` before it reaches {@link waitForActionTarget},
 * so neither door passes an unchecked value into the wait: the relay, whose
 * request fields are untyped (`ElementActionRequest`), the HTTP routes, and
 * the executor itself, whose `waitOptions` may come from any caller.
 *
 * Absent — `undefined` or `null` — is no wait: the runner's control route
 * sends `"waitOptions": null` for every action without one
 * (`qontinui-runner` `src-tauri/src/mcp/ui_bridge/action_wire.rs`), as base's
 * truthiness check read it. Otherwise it is a plain object; a field set to
 * `undefined` or `null` counts as absent and is dropped (its default applies). When present, `timeout` is a
 * finite number at or above 0 (and at most `maxTimeoutMs` when the caller
 * passes one — the wire doors pass {@link MAX_ACTION_WAIT_TIMEOUT_MS}),
 * `interval` a finite number above 0, `visible` / `enabled` / `focused`
 * booleans, and `state` a plain object.
 *
 * At the wire (`maxTimeoutMs` passed) it is stricter, naming the field it
 * refuses. A key that is not a wait option is refused, null or not: a
 * misspelled `timout` would otherwise wait the default 10 s instead of what
 * was asked. An `interval` below {@link MIN_WIRE_WAIT_INTERVAL_MS} is also
 * refused.
 */
export function readWaitOptions(
  value: unknown,
  limits: { readonly maxTimeoutMs?: number } = {}
): WaitOptionsReading {
  if (value === undefined || value === null) return { ok: true, waitOptions: undefined };
  if (!isPlainObject(value)) {
    return { ok: false, message: 'waitOptions must be an object' };
  }
  const { maxTimeoutMs } = limits;
  const wire = maxTimeoutMs !== undefined;
  if (wire) {
    const unknown = Object.keys(value).find((key) => !WAIT_OPTION_KEYS.has(key));
    if (unknown !== undefined) {
      return {
        ok: false,
        message: `waitOptions.${unknown} is not a wait option (expected ${[...WAIT_OPTION_KEYS].join(', ')})`,
      };
    }
  }
  const fields = Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined && field !== null)
  );
  for (const key of ['timeout', 'interval'] as const) {
    const field = fields[key];
    if (field !== undefined && (typeof field !== 'number' || !Number.isFinite(field))) {
      return { ok: false, message: `waitOptions.${key} must be a finite number` };
    }
  }
  const { timeout, interval } = fields as { timeout?: number; interval?: number };
  if (timeout !== undefined && timeout < 0) {
    return { ok: false, message: 'waitOptions.timeout must be at least 0 ms' };
  }
  if (timeout !== undefined && maxTimeoutMs !== undefined && timeout > maxTimeoutMs) {
    return { ok: false, message: `waitOptions.timeout must be at most ${maxTimeoutMs} ms` };
  }
  if (interval !== undefined && interval <= 0) {
    return { ok: false, message: 'waitOptions.interval must be greater than 0' };
  }
  if (wire && interval !== undefined && interval < MIN_WIRE_WAIT_INTERVAL_MS) {
    return {
      ok: false,
      message: `waitOptions.interval must be at least ${MIN_WIRE_WAIT_INTERVAL_MS} ms`,
    };
  }
  for (const key of ['visible', 'enabled', 'focused'] as const) {
    const field = fields[key];
    if (field !== undefined && typeof field !== 'boolean') {
      return { ok: false, message: `waitOptions.${key} must be a boolean` };
    }
  }
  if (fields.state !== undefined && !isPlainObject(fields.state)) {
    return { ok: false, message: 'waitOptions.state must be an object' };
  }
  return { ok: true, waitOptions: fields as WaitOptions };
}
