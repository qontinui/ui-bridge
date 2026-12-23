/**
 * The pointer input the SDK synthesizes: ONE positioned primary-click sequence
 * for every click, the secondary- and middle-button clicks, and the JS half of
 * a hover. `DefaultActionExecutor` (`action-executor.ts`), the React relay
 * (`react/commandHandlers.ts`), the combobox trigger (`combobox-select.ts`)
 * and the standalone server's `clickByText` / `clickBySelector`
 * (`server/handlers.ts`, through {@link primaryClickSyncAt}) all call it,
 * so a click lands the same way through each of those doors. Some callers
 * keep a native `element.click()` on purpose, because each activates a control
 * rather than performing a pointer gesture: the `check`, `uncheck` and
 * `toggle` arms of `control/element-arms.ts`, and the option pick of
 * `control/combobox-select.ts` (its trigger is clicked through this module,
 * its option is not).
 *
 * ## The click
 *
 * pointerdown, mousedown, pointerup, mouseup, then a DISPATCHED `click`, all at
 * one client point: the element's border-box top-left plus `position`, or the
 * element's centre when `position` is unset. The `click` bubbles, so React's
 * root listener runs `onClick` for it, and it runs activation behaviour as any
 * untrusted click does (form submit, checkbox toggle, label forwarding,
 * `<details>` through its `<summary>`).
 *
 * The press focuses as a browser does: right after `mousedown`, and only when
 * no `mousedown` handler called `preventDefault` (a combobox option that
 * prevents it keeps focus in its input), the nearest focusable inclusive
 * ancestor of the target takes focus ({@link focusablePressTarget}). A
 * cancelled `pointerdown` suppresses the compatibility `mousedown` and
 * `mouseup` (the pointer events and the `click` are still sent), so it moves no
 * focus either. A press on a target with no focusable ancestor moves no focus.
 *
 * There is deliberately no native `element.click()`: the event it fires carries
 * clientX/clientY 0, so a canvas that raycasts from the event's point (React
 * Three Fiber) hit its top-left corner rather than the point aimed at, and the
 * action still answered success. And there is no anchor fallback: the
 * dispatched click already bubbles through an enclosing `<a>`, so a second
 * `anchor.click()` activated it twice.
 *
 * Every event of every verb carries the request's `modifiers` as `ctrlKey`,
 * `shiftKey`, `altKey` and `metaKey` (all false when none are given): a ctrl-,
 * shift- or meta-click is how a page multi-selects, range-selects or opens a
 * link in a new tab. They are set in the one event-construction helper per
 * event kind, from the point every event of the action shares.
 *
 * `detail` is the click count, as on trusted input. `buttons` carries the
 * primary bit while the button is down and is 0 from the release on. Every
 * pointer event carries {@link MOUSE_POINTER_ID}. `clickCount` repeats the
 * press and release (`detail` 1..n, with a `dblclick` after the second click,
 * where a browser sends it), and `holdDuration` is the time between a press and
 * its release. One action holds the button for at most
 * {@link MAX_HOLD_DURATION_MS} in total: with `clickCount` n, each press holds
 * at most `floor(MAX_HOLD_DURATION_MS / n)`.
 *
 * ## The sdkDispatch boundary
 *
 * Passive capture tells the SDK's events from a human's by the synchronous
 * `sdkDispatch` scope (`core/sdk-dispatch.ts`), and code after an `await` runs
 * outside it. So the functions that dispatch are synchronous and run only
 * inside the scope: {@link dispatchPrimaryPress}, {@link dispatchPrimaryRelease},
 * {@link dispatchPrimaryButtonUp} and {@link dispatchPrimaryClick}, named in
 * the ratchet's
 * `SCOPED_ONLY_FUNCTIONS` (`core/sdk-dispatch.scan.test.ts`), which checks it.
 * The two entries own the scopes:
 *
 * - {@link primaryClickSync}: one click, no hold, in ONE scope. It returns
 *   `void` with the whole sequence delivered, for a caller that must itself
 *   return `void`: {@link primaryClickSyncAt}, the `clickByText` /
 *   `clickBySelector` adapter of both the relay and the standalone server.
 * - {@link primaryClick}: any `clickCount` and `holdDuration`. Every press and
 *   every release is its own scope, and the hold is awaited BETWEEN them, never
 *   inside one. Callers await it.
 *
 * Positions are CSS px from the element's border-box top-left, the same origin
 * as the drag offsets (`drag-sequence.ts`). The `offsetX` / `offsetY` a canvas
 * library raycasts from are measured from the PADDING edge, so the two agree
 * only when the element has no border; on a bordered element they differ by
 * the border width (`clientLeft` / `clientTop`).
 *
 * Plan: 2026-12-06-ui-bridge-positioned-click-never-reaches-a-canvas-handler
 */

import { readInteractionBlockers } from '../core/a11y';
import { focusable } from '../core/element-kind';
import { sdkDispatch } from '../core/sdk-dispatch';
import type { KeyModifiers } from '../core/key-events';
import type { MouseAction } from './types';

/**
 * The `pointerId` of every PointerEvent the SDK builds. Chromium's mouse
 * pointer is id 1 and always active: `setPointerCapture` accepts 1 and throws
 * `NotFoundError` for 0, 2 and 99 (the plan's probe E0), and R3F's drag pattern
 * and three's `OrbitControls` call it on pointerdown. Firefox and WebKit are
 * unmeasured.
 */
export const MOUSE_POINTER_ID = 1;

/**
 * The `pressure` of a pointer event while a mouse button is held: 0.5, as
 * Chromium and Firefox report (Safari reports 0 for a held mouse button
 * regardless). With the constructor's default 0, a synthesized `pointerdown`
 * (width 1, height 1, `detail` 0, pointerType mouse) is exactly what React
 * Aria's `isVirtualPointerEvent` reads as a screen reader's virtual press on
 * Android (react-aria 3.54, `private/utils/isVirtualEvent`), so `usePress`
 * would take it for one. A mouse release reports 0.
 */
export const DOWN_PRESSURE = 0.5;

/** The most clicks one action dispatches; a larger `clickCount` is held to it. */
export const MAX_CLICK_COUNT = 10;

/**
 * The longest one action holds the button, in ms, summed over all its clicks:
 * a longer `holdDuration` is held to it, and with `clickCount` n each press
 * holds at most `floor(MAX_HOLD_DURATION_MS / n)` ({@link perPressHoldMs}).
 */
export const MAX_HOLD_DURATION_MS = 10_000;

/**
 * A viewport point, in CSS px, with the modifier keys held at it. The modifiers
 * ride on the point so that the one event-construction helper per event kind
 * ({@link createMouseEvent}, {@link createPointerEvent}) sets them on EVERY
 * event a verb dispatches and no verb can miss one.
 */
interface ClientPoint {
  readonly clientX: number;
  readonly clientY: number;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

/** Which button an event is about, and which buttons are held once it has happened. */
interface ButtonState {
  /** `MouseEvent.button`: 0 primary, 1 auxiliary, 2 secondary; -1 when no button changed (a pointer move). */
  readonly button: number;
  /** `MouseEvent.buttons`: the bitmask held after the event (1 primary, 2 secondary, 4 auxiliary). */
  readonly buttons: number;
  /**
   * `PointerEvent.pressure`: {@link DOWN_PRESSURE} while a button is held, as a
   * real mouse reports, else the constructor's 0.
   */
  readonly pressure?: number;
}

/** A mouse event's button state plus its click count (`UIEvent.detail`). */
interface MouseState extends ButtonState {
  readonly detail?: number;
}

/**
 * A mouse event at `point`. Private to this module and called here only
 * directly, with a literal type: the ratchet checks both.
 *
 * No `view`. Measured on jsdom 23.2.0 (2026-12-07): plain jsdom accepts as
 * `view` its own window, its `document.defaultView`, and even another JSDOM
 * instance's window, and refuses an object that is not a jsdom Window (Node's
 * `globalThis`) with "member view is not of type Window". But under vitest's
 * jsdom environment, where the unit tests run, `window`, `document.defaultView`
 * and `globalThis` are all the Node global that vitest copied jsdom's members
 * onto, and passing any of them throws that error, so every click would fail
 * there. The plan's real-Chromium run fired React's `onClick` on a dispatched
 * click built without `view`, and the plan's Phase 2 Chromium smoke is the
 * standing proof.
 */
function createMouseEvent(type: string, point: ClientPoint, state: MouseState): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: state.button,
    buttons: state.buttons,
    detail: state.detail ?? 0,
    clientX: point.clientX,
    clientY: point.clientY,
    ctrlKey: point.ctrlKey,
    shiftKey: point.shiftKey,
    altKey: point.altKey,
    metaKey: point.metaKey,
  });
}

/**
 * A pointer event at `point`, from the mouse: {@link MOUSE_POINTER_ID}, primary,
 * `detail` 0. Pointer-only handlers (Radix triggers, R3F) listen for these
 * rather than the mouse events. Where there is no `PointerEvent` constructor
 * (jsdom) it is a `MouseEvent` of the same type, so a listener keyed on the type
 * still fires. Private, like {@link createMouseEvent}.
 */
function createPointerEvent(type: string, point: ClientPoint, state: ButtonState): Event {
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: state.button,
    buttons: state.buttons,
    clientX: point.clientX,
    clientY: point.clientY,
    ctrlKey: point.ctrlKey,
    shiftKey: point.shiftKey,
    altKey: point.altKey,
    metaKey: point.metaKey,
  };
  if (typeof PointerEvent === 'function') {
    return new PointerEvent(type, {
      ...init,
      pointerId: MOUSE_POINTER_ID,
      pointerType: 'mouse',
      isPrimary: true,
      ...(state.pressure === undefined ? {} : { pressure: state.pressure }),
    });
  }
  return new MouseEvent(type, init);
}

/** `value` when it is a finite number, else `fallback`. */
function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** What a pointer verb reads from its params: where to aim and which modifier keys to hold. */
export type PointerAim = Pick<MouseAction, 'position' | 'modifiers'>;

/**
 * A modifier flag as dispatched: held only when it is exactly `true`, so an
 * absent flag, `false` and a non-boolean from a loosely typed request are all
 * "not held".
 */
function held(modifiers: KeyModifiers | undefined, key: keyof KeyModifiers): boolean {
  return modifiers?.[key] === true;
}

/**
 * The client point an action aims at: the element's border-box top-left plus
 * `position`, or its centre when `position` is unset, carrying `modifiers`.
 * Each axis falls back to the centre on its own when its coordinate is not a
 * finite number.
 */
export function clientPointOf(element: Element, aim: PointerAim | undefined): ClientPoint {
  const rect = element.getBoundingClientRect();
  const modifiers = aim?.modifiers;
  return {
    clientX: rect.left + finiteOr(aim?.position?.x, rect.width / 2),
    clientY: rect.top + finiteOr(aim?.position?.y, rect.height / 2),
    ctrlKey: held(modifiers, 'ctrl'),
    shiftKey: held(modifiers, 'shift'),
    altKey: held(modifiers, 'alt'),
    metaKey: held(modifiers, 'meta'),
  };
}

/** `clickCount` as dispatched: a whole number from 1 to {@link MAX_CLICK_COUNT}; 1 when absent or not finite. */
function clickCountOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  const count = Math.round(value);
  return count < 1 ? 1 : Math.min(count, MAX_CLICK_COUNT);
}

/** `holdDuration` as held, in whole ms up to {@link MAX_HOLD_DURATION_MS}; 0 (no hold) unless a positive finite number. */
function holdDurationOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.round(value), MAX_HOLD_DURATION_MS);
}

/**
 * How long each press of one action holds, in whole ms: `holdDuration` as
 * {@link holdDurationOf} reads it, but at most
 * `floor(MAX_HOLD_DURATION_MS / clicks)`, so the action's TOTAL hold never
 * exceeds {@link MAX_HOLD_DURATION_MS} (10 clicks of 10000 ms would otherwise
 * hold for 100 s). `clicks` is the count {@link primaryClick} dispatches.
 */
export function perPressHoldMs(holdDuration: unknown, clicks: number): number {
  return Math.min(holdDurationOf(holdDuration), Math.floor(MAX_HOLD_DURATION_MS / clicks));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The nearest focusable inclusive ancestor of `element`: what a browser focuses
 * on a press (the target itself when it is focusable). A disabled control is
 * skipped, as a browser skips it. `null` when there is none. Climbs out of
 * shadow roots through their hosts.
 */
export function focusablePressTarget(element: Element): HTMLElement | SVGElement | null {
  let current: Element | null = element;
  while (current) {
    if (focusable(current) && !current.matches(':disabled')) return current as HTMLElement;
    const parent: Element | null = current.parentElement;
    current = parent ?? (current.getRootNode() as Partial<ShadowRoot>).host ?? null;
  }
  return null;
}

/**
 * The press: the primary button goes down at `point`. `detail` is this click's
 * number. Returns whether the compatibility mouse events follow: false when a
 * `pointerdown` handler called `preventDefault`, which suppresses `mousedown`
 * (and the `mouseup` of {@link dispatchPrimaryRelease}) and so the focus that
 * follows an un-prevented `mousedown`. Runs only inside `sdkDispatch`
 * (SCOPED_ONLY_FUNCTIONS): the focus it moves can fire a trusted `blur` /
 * `change` on the previously focused field, and that is the SDK's doing, not a
 * human's (core/sdk-dispatch.ts).
 */
function dispatchPrimaryPress(element: Element, point: ClientPoint, detail: number): boolean {
  const pointerdown = createPointerEvent('pointerdown', point, {
    button: 0,
    buttons: 1,
    pressure: DOWN_PRESSURE,
  });
  element.dispatchEvent(pointerdown);
  if (pointerdown.defaultPrevented) return false;
  const mousedown = createMouseEvent('mousedown', point, { button: 0, buttons: 1, detail });
  element.dispatchEvent(mousedown);
  if (!mousedown.defaultPrevented) {
    try {
      focusablePressTarget(element)?.focus();
    } catch {
      /* focus can throw on a detached node — the press still happened */
    }
  }
  return true;
}

/**
 * The release at `point`, the `click` it completes and, after the second click,
 * the `dblclick` a browser sends there. No button is held from here on. The
 * compatibility `mouseup` is sent only when {@link dispatchPrimaryPress} sent
 * its `mousedown` (`mouseCompat`). Runs only inside `sdkDispatch`
 * (SCOPED_ONLY_FUNCTIONS): the dispatched `click` runs activation behaviour,
 * and its trusted consequences (a checkbox's `change`, a form's `submit`) are
 * the SDK's.
 */
function dispatchPrimaryRelease(
  element: Element,
  point: ClientPoint,
  detail: number,
  mouseCompat: boolean
): void {
  const released = { button: 0, buttons: 0, detail };
  element.dispatchEvent(createPointerEvent('pointerup', point, released));
  if (mouseCompat) element.dispatchEvent(createMouseEvent('mouseup', point, released));
  element.dispatchEvent(createMouseEvent('click', point, released));
  if (detail === 2) element.dispatchEvent(createMouseEvent('dblclick', point, released));
}

/**
 * Only the button-up pair of a release at `point` (`pointerup`, `mouseup`,
 * `buttons: 0`), with no `click` and no `dblclick`: what an aborted click
 * sends so a press it sent is not left down, without activating anything.
 * The `mouseup` goes only when the press sent its `mousedown` (`mouseCompat`).
 * Runs only inside `sdkDispatch` (SCOPED_ONLY_FUNCTIONS), as the release does.
 */
function dispatchPrimaryButtonUp(
  element: Element,
  point: ClientPoint,
  detail: number,
  mouseCompat: boolean
): void {
  const released = { button: 0, buttons: 0, detail };
  element.dispatchEvent(createPointerEvent('pointerup', point, released));
  if (mouseCompat) element.dispatchEvent(createMouseEvent('mouseup', point, released));
}

/** One click with no hold: the press and the release, back to back. Runs only inside `sdkDispatch`. */
function dispatchPrimaryClick(element: Element, point: ClientPoint): void {
  const mouseCompat = dispatchPrimaryPress(element, point, 1);
  dispatchPrimaryRelease(element, point, 1, mouseCompat);
}

/**
 * ONE primary click at `aim.position` (the centre when unset) holding
 * `aim.modifiers`, with no hold, in one `sdkDispatch` scope. When it returns,
 * every event of the sequence has been dispatched. For a caller that must
 * return `void`; every other caller uses {@link primaryClick}.
 */
export function primaryClickSync(element: Element, aim?: PointerAim): void {
  const point = clientPointOf(element, aim);
  sdkDispatch(() => dispatchPrimaryClick(element, point));
}

/**
 * {@link primaryClickSync} at `position` (the centre when unset): the one
 * synchronous, `void` click the relay's and the standalone server's
 * `clickByText` / `clickBySelector` pass the page primitives as their
 * `doClick` adapter (`server/page-primitives.ts`). The press focuses the
 * target as every other click does (right after `mousedown`), so a caller adds
 * no focus and no `sdkDispatch` scope of its own.
 */
export function primaryClickSyncAt(element: Element, position?: MouseAction['position']): void {
  primaryClickSync(element, { position });
}

/**
 * The primary click `options` describe, at `options.position` (the centre when
 * unset): `clickCount` press-and-release pairs, each press held for
 * `holdDuration` ms, bounded so the whole action holds at most
 * {@link MAX_HOLD_DURATION_MS} ({@link perPressHoldMs}). Each press and each
 * release is its own `sdkDispatch` scope, and the hold is awaited between
 * them, never inside one. Resolves once
 * the last release has been dispatched. `options.modifiers` are held for every
 * event of every click. Which button is pressed is the verb's: this is the
 * primary click; `rightClick` and `middleClick` are verbs of their own.
 */
export async function primaryClick(
  element: Element,
  options?: MouseAction,
  hooks?: PrimaryClickHooks
): Promise<void> {
  const point = clientPointOf(element, options);
  const clicks = clickCountOf(options?.clickCount);
  const holdMs = perPressHoldMs(options?.holdDuration, clicks);
  // Only a target that was on the page when the action began can leave it: a
  // node that was never connected (an off-document canvas a scene renders
  // into) is clicked as before.
  const wasConnected = element.isConnected;
  const detached = (): boolean => wasConnected && !element.isConnected;
  for (let detail = 1; detail <= clicks; detail++) {
    // A target a handler detached stops the action: the clicks that follow
    // would land on a node no longer on the page and still report success.
    if (detail > 1 && detached()) throw new DetachedClickTargetError(detail - 1, clicks);
    // A throw here stops the click before this press: nothing is left down.
    hooks?.beforeGroup?.();
    const mouseCompat = sdkDispatch(() => dispatchPrimaryPress(element, point, detail));
    if (holdMs > 0) {
      await sleep(holdMs);
      if (detached()) throw new DetachedClickTargetError(detail - 1, clicks);
    }
    // A press that went out is never left down. When the hook throws here,
    // only the button-up pair is sent (no `click`, no `dblclick`: the action
    // fails, so nothing may have activated), and the throw propagates, so no
    // further press is sent.
    try {
      hooks?.beforeGroup?.();
    } catch (error) {
      sdkDispatch(() => dispatchPrimaryButtonUp(element, point, detail, mouseCompat));
      throw error;
    }
    sdkDispatch(() => dispatchPrimaryRelease(element, point, detail, mouseCompat));
  }
}

/**
 * A click's target left the page between its clicks, or during a held press,
 * so the rest of the action was not dispatched. `dispatched` is how many
 * complete clicks (press and release) landed before that.
 */
export class DetachedClickTargetError extends Error {
  constructor(
    readonly dispatched: number,
    readonly requested: number
  ) {
    super(
      `the click target was removed from the page after ${dispatched} of ${requested} ` +
        `click${requested === 1 ? '' : 's'} (target_detached)`
    );
    this.name = 'DetachedClickTargetError';
  }
}

/** Optional hooks into {@link primaryClick}'s dispatch. */
export interface PrimaryClickHooks {
  /**
   * Called immediately before each dispatched group: every press, and every
   * release (the group that carries `click`, and `dblclick` after the last),
   * so after any hold the press waited. A throw before a press stops the
   * click with that press unsent. A throw before a release sends only that
   * release's button-up pair (`pointerup`, `mouseup`; no `click`, no
   * `dblclick`, so nothing activates and a press is never left down) and
   * then stops the click: no later press is sent, and `primaryClick` rejects
   * with the hook's error.
   */
  beforeGroup?: () => void;
}

/**
 * Secondary-button click at `options.position` (the centre when unset): the
 * pointer pair around the mouse pair, so pointer-only handlers fire first, then
 * `contextmenu`. No `click`, so no activation behaviour and no scope needed.
 */
export function dispatchRightClick(element: Element, options?: MouseAction): void {
  const point = clientPointOf(element, options);
  const down = { button: 2, buttons: 2, pressure: DOWN_PRESSURE };
  const up = { button: 2, buttons: 0 };
  element.dispatchEvent(createPointerEvent('pointerdown', point, down));
  element.dispatchEvent(createMouseEvent('mousedown', point, down));
  element.dispatchEvent(createPointerEvent('pointerup', point, up));
  element.dispatchEvent(createMouseEvent('mouseup', point, up));
  element.dispatchEvent(createMouseEvent('contextmenu', point, up));
}

/**
 * Middle-button click at `options.position` (the centre when unset). Browsers
 * fire `auxclick`, not `click`, for a non-primary button, which is what React's
 * `onAuxClick` listens for.
 */
export function dispatchMiddleClick(element: Element, options?: MouseAction): void {
  const point = clientPointOf(element, options);
  const down = { button: 1, buttons: 4, pressure: DOWN_PRESSURE };
  const up = { button: 1, buttons: 0 };
  element.dispatchEvent(createPointerEvent('pointerdown', point, down));
  element.dispatchEvent(createMouseEvent('mousedown', point, down));
  element.dispatchEvent(createPointerEvent('pointerup', point, up));
  element.dispatchEvent(createMouseEvent('mouseup', point, up));
  element.dispatchEvent(createMouseEvent('auxclick', point, up));
}

/** How far {@link findHoverableAncestor} climbs. */
const MAX_HOVER_ANCESTOR_DEPTH = 12;

/**
 * The nearest hover-revealing ancestor of a control, so a hover sends it the
 * enter events too. In priority order:
 *   1. the nearest ancestor carrying the Tailwind `group` marker class
 *      (`group`, `group/<name>`) — `group-hover:` utilities are scoped to it,
 *      the runner's `ZoneHoverActions` pattern;
 *   2. else the nearest ancestor whose own computed style is
 *      `pointer-events: none` (a hover-gated container that re-enables itself
 *      on `:hover`), the non-Tailwind equivalent.
 * Climbs at most {@link MAX_HOVER_ANCESTOR_DEPTH} levels; `null` when none is
 * found (the target alone is then hovered).
 */
function findHoverableAncestor(element: Element): HTMLElement | SVGElement | null {
  let pointerNoneCandidate: HTMLElement | SVGElement | null = null;
  let current = element.parentElement;
  let depth = 0;

  while (current && depth < MAX_HOVER_ANCESTOR_DEPTH) {
    for (const token of current.classList) {
      if (token === 'group' || token.startsWith('group/')) {
        return current;
      }
    }
    // `readInteractionBlockers` guards a throwing `getComputedStyle` itself
    // (an unreadable value is never treated as `none`).
    if (!pointerNoneCandidate && readInteractionBlockers(current).pointerEventsNone) {
      pointerNoneCandidate = current;
    }
    current = current.parentElement;
    depth += 1;
  }

  return pointerNoneCandidate;
}

/**
 * The boundary events of a pointer entering `element` at `point`: pointer
 * events alongside their mouse twins, so `onPointerEnter` and `onMouseEnter`
 * handlers both react. `over` bubbles (a listener on any ancestor sees it once,
 * from `element`), `enter` does not (it is sent to each element entered). They
 * never set the CSS `:hover` flag; `forced-hover.ts` does that half. The
 * pointer events carry `button` -1 (no button changed state), as Chromium
 * sends them; the mouse events carry 0.
 */
function dispatchHoverEnter(element: Element, point: ClientPoint, over: boolean): void {
  const pointerNone = { button: -1, buttons: 0 };
  const mouseNone = { button: 0, buttons: 0 };
  if (over) {
    element.dispatchEvent(createPointerEvent('pointerover', point, pointerNone));
    element.dispatchEvent(createMouseEvent('mouseover', point, mouseNone));
  }
  element.dispatchEvent(createPointerEvent('pointerenter', point, pointerNone));
  element.dispatchEvent(createMouseEvent('mouseenter', point, mouseNone));
}

/**
 * The JS half of a hover at `aim.position` on `element` (its centre when unset),
 * holding `aim.modifiers`:
 * the boundary events on its nearest hoverable ancestor, then on the element —
 * the order a pointer entering produces — and then `pointermove` and
 * `mousemove` on the element, the move that caused them, which is what a
 * canvas library (R3F's pointer-move handlers) acts on. ONE point serves the
 * ancestor and the element alike: a pointer is in one place.
 */
export function dispatchHoverEnterChain(element: Element, aim?: PointerAim): void {
  const point = clientPointOf(element, aim);
  const ancestor = findHoverableAncestor(element);
  if (ancestor && ancestor !== element) {
    // `enter` only: the target's bubbling `over` reaches the ancestor, so it
    // sees `over` once, as a pointer entering produces.
    dispatchHoverEnter(ancestor, point, false);
  }
  dispatchHoverEnter(element, point, true);
  element.dispatchEvent(createPointerEvent('pointermove', point, { button: -1, buttons: 0 }));
  element.dispatchEvent(createMouseEvent('mousemove', point, { button: 0, buttons: 0 }));
}
