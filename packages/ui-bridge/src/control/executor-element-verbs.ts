/**
 * Action executor — the element verbs
 *
 * Every DOM verb the executor dispatches on a resolved element (`performAction`
 * and the `perform*` arms behind it), a geometry element's dispatch, and the
 * state a failure response reports. Moved out of `DefaultActionExecutor`
 * unchanged (plan `2026-12-14-game-bridge-residue-followups`, Phase 11a); the
 * functions that read executor state take an {@link ExecutorContext}.
 */

import { findScrollContainer } from './page-scroll-container';
import { scrollIntoViewVerified, noScrollIntoViewMessage, settleScroll } from './scroll-visibility';
// The ONE `ElementState` reader — the same one behind every registry snapshot
// entry. This file used to carry a private copy whose `visible` was
// occlusion-blind and counted `opacity: 0` as visible, so an action response
// or a wait could contradict the snapshot taken a moment earlier (plan
// `2026-11-08-ui-bridge-element-state-has-two-readers-and-no-aria-busy`, D1).
// It reads the LIVE element, not the registry's action overlay: a wait must
// observe fields change, and the overlay freezes the ones an action wrote.
import { getElementState } from '../core/element-state';
// The ONE element-action wait, shared with the React relay's
// `executeElementAction` (plan
// `2026-12-08-the-ui-bridge-relay-drops-the-wait-an-element-action-asks-for`).
import {
  isProgrammaticDispatch,
  measureSettledReachability,
  readReachability,
  refuseCoveredTrigger,
  refuseWhenBlocked,
  sleep,
} from './action-wait';
import { isGeometryElement, type GeometryRegisteredElement } from '../core/geometry-element';
import { focusAndReadBack } from '../core/composed-tree';
import type {
  ElementState,
  StandardAction,
  GeometryPointerVerb,
  RegisteredElement,
} from '../core/types';
import { selectNativeOptions } from './native-select';
import { findScrollToElement } from './scroll-to-element';
import { autocompleteSelect, comboboxSelect } from './combobox-select';
import { findElementByIdentifier } from '../core/element-identifier';
// Phase 3: the executor races every action handler against its abort signal,
// so a handler that ignores the signal is still abandonable at the caller.
// `normalizeActionTimeoutMs` is the wire-boundary guard: `timeoutMs` arrives
// from an HTTP/WS body, so it is validated and clamped here — the one place
// every transport funnels through — rather than reaching `setTimeout` raw.
import { inertAbortSignal } from '../core/abortable';
// Shared key grammar — the ONE copy, also behind the document-scoped
// `sendKeysToPage` page primitive. Keeping a private copy here is how the two
// key paths would drift.
import {
  NON_PRINTABLE_KEYS,
  buildKeyboardEventInit,
  normalizeKeyDescriptors,
} from '../core/key-events';
import { performDragSequence } from './drag-sequence';
import { performSetFiles as applySetFiles } from './set-files';
import { typeTextRequiredMessage } from './type-text-message';
import { readTypeDelay } from './type-delay';
import { UnknownActionError } from './actionVocabulary';
import type {
  ControlActionResponse,
  TypeAction,
  SendKeysAction,
  SelectAction,
  ScrollAction,
  MouseAction,
  DragAction,
  SetFilesResult,
  ScrollIntoViewAction,
} from './types';
import {
  forcePseudoState,
  releaseForcedPseudoState,
  revealSourceOf,
  type ForcedPseudoElementSource,
} from './forced-hover';
import {
  dispatchHoverEnterChain,
  dispatchMiddleClick,
  dispatchRightClick,
  primaryClick,
} from './pointer-input';
// The ONE inferrer and verb table (plan
// `2026-11-09-an-elements-advertised-verbs-depend-on-which-path-found-it`).
import { inferActions, inferElementType, textEntryControl } from '../core/element-kind';
import {
  checkArm,
  clearArm,
  clickTargetArm,
  focusArm,
  formOwnerArm,
  selectArm,
  setValueArm,
  textEntryArm,
  toggleArm,
  typeArm,
  geometryDropTargetRefusal,
  geometryElementArm,
} from './element-arms';
import { ActuationRecorder } from './actuation';
import {
  unknownActionHintFor,
  ForcedHoverResult,
  forcedHoverTiming,
  appliedBeforeFailure,
  requestFormSubmit,
  ElementDisabledError,
  ElementNotVisibleError,
  ElementBlockedError,
  assertActionable,
  ActionValidationError,
  ElementKindRefusalError,
  GeometryPointerRefusalError,
  assertParamsPassGate,
  NoScrollEffectError,
  FocusNotTakenError,
  applyKeyToTextField,
  SELECT_VALUE_REQUIRED_MESSAGE,
  SET_VALUE_REQUIRED_MESSAGE,
  SEND_KEYS_KEYS_REQUIRED_MESSAGE,
} from './executor-support';
import type { ExecutorContext } from './executor-context';

/**
 * Dispatch `action` on a geometry element through {@link geometryElementArm}:
 * its own custom action runs its handler; a pointer verb on an entity with a
 * `pointerTarget` reader runs this door's own DOM verb on the host canvas at
 * the reader's point (`params.position`, the caller's other params kept),
 * and `onPointer` receives that point for the response; a reader refusal is
 * {@link GeometryPointerRefusalError}; any other built-in verb is the typed
 * element-kind refusal; a custom action on an entity whose reading says
 * `hidden` is refused as not visible. The preconditions come from the
 * reading, never the host.
 */
export async function performGeometryAction(
  ctx: ExecutorContext,
  entry: GeometryRegisteredElement,
  action: string,
  params: Record<string, unknown> | undefined,
  onPointer: (target: NonNullable<ControlActionResponse['pointerTarget']>) => void,
  onActuation: (actuation: ActuationRecorder) => void
): Promise<unknown> {
  const arm = geometryElementArm(entry, action);
  if (!arm.ok) {
    if (arm.refusal === 'not-rendered') {
      throw new ElementNotVisibleError(arm.message, arm.visibilityReason);
    }
    if (arm.refusal === 'disabled') throw new ElementDisabledError(arm.message, null);
    if (arm.refusal === 'geometry-pointer') throw new GeometryPointerRefusalError(arm);
    throw new ElementKindRefusalError(arm);
  }
  if ('pointer' in arm) {
    const { host, position, target, beforeDispatch } = arm.pointer;
    onPointer(target);
    const actuation = ActuationRecorder.forGeometryPointer(
      action as GeometryPointerVerb,
      params,
      target.detail
    );
    // A hover's enter events are sent even when its hook throws; a press's are not.
    if (action === 'hover' || action === 'hoverClick') onActuation(actuation);
    // The reader's `beforeDispatch` runs immediately before each dispatched
    // event group (the hover chain, every press and release), after any
    // frame the hover's settle or a click's hold waited: a scene's
    // pending-frame mark then always precedes the frame that follows the
    // dispatch.
    return performPointerVerb(
      ctx,
      host,
      action as GeometryPointerVerb,
      { ...params, position },
      {
        beforeDispatch: () => {
          beforeDispatch?.();
          onActuation(actuation);
        },
      }
    );
  }
  assertParamsPassGate(arm, action, params, entry.id);
  onActuation(ActuationRecorder.forHandlerWithoutBox('geometry-entity'));
  return arm.handler(params, { signal: inertAbortSignal() });
}

/**
 * The state a failure response reports for `elementId`: a geometry
 * element's reading, else the live state of the node the id resolves to.
 */
export function failureStateOf(ctx: ExecutorContext, elementId: string): ElementState | undefined {
  const reg = ctx.registry.getElement(elementId);
  if (isGeometryElement(reg)) return reg.getState();
  const el = reg?.element ?? findElementByIdentifier(elementId);
  return el ? getElementState(el) : undefined;
}

/**
 * Perform an action on an element
 *
 * `registered` is the id-resolved registration from `executeAction`. It is
 * threaded down so custom-action precedence (below) is decided on the
 * resolved element's OWN registration rather than on a global name check.
 * `onActuation` receives the action's actuation record once the gates pass.
 */
export async function performAction(
  ctx: ExecutorContext,
  element: HTMLElement | SVGElement,
  action: string,
  params: Record<string, unknown> | undefined,
  registered: RegisteredElement | null | undefined,
  target: { pageSentinel?: boolean },
  onActuation: (actuation: ActuationRecorder) => void
): Promise<unknown> {
  // The pre-dispatch gate — the FIRST thing every element action meets,
  // ahead of custom-action precedence, the hover verbs and the built-in
  // switch, exactly where the relay's gate sits (`react/commandHandlers.ts`
  // `executeElementAction`). Every action on an element is gated EXCEPT:
  //
  // - `unhover`: it releases the page's single forced hover whichever
  //   element it names, and that element is often the one the release just
  //   hid again.
  // - a `scroll` on a page sentinel (`document` / `body` / `window`, resolved
  //   to `<html>` by `resolveActionTarget`): it scrolls the page, not an
  //   element — the relay's `pageScrollTarget` skip.
  //
  // Without this gate a `focus`, `type`, `setValue` or custom action on a
  // node inside a `display: none` subtree, or a `type` into a natively
  // disabled input, reported `success: true` while doing nothing.
  const owner = registered ?? ctx.registry.findByDOMElement(element);
  const customAction = owner?.customActions?.[action];
  if (action !== 'unhover' && !(action === 'scroll' && target.pageSentinel)) {
    assertActionable(element, action, customAction !== undefined);
    const covered = refuseWhenBlocked(element, action, params, customAction !== undefined);
    if (covered) {
      const blocked = await covered;
      if (blocked) throw new ElementBlockedError(action, blocked);
      assertActionable(element, action, customAction !== undefined);
    }
  }

  const actuation = ActuationRecorder.forElement(
    element,
    action,
    params,
    customAction !== undefined
  );
  onActuation(actuation);

  // Custom-action precedence — a registered handler wins over a same-named
  // built-in.
  //
  // THE DEFECT this closes: the custom-action lookup used to live ONLY in the
  // `default:` arm of the built-in switch below, so any `customActions` entry
  // whose name collides with an entry in `SUPPORTED_ACTIONS` was unreachable.
  // The runner's terminal pane registers `sendKeys`, which is also a built-in
  // verb: `performAction` dispatched the SDK's DOM key synthesis, the
  // registered handler never ran, and the call still reported
  // `success: true` — a silent ghost write whose bytes never reached the pty
  // (and which robbed the handler of its chance to return `TERMINAL_EXITED`
  // for a dead terminal).
  //
  // Precedence is decided on THIS element's own registration, never on a
  // global name check: an element that does not register `sendKeys` still
  // gets the built-in. Prefer the id-resolved registration threaded down from
  // `executeAction`; fall back to a DOM lookup for elements resolved by
  // identifier / CTR / discovery cache rather than by registry id. (`owner`
  // and `customAction` are read above, before the gate, which refuses a
  // custom action on a natively disabled control whatever its name.)
  if (customAction) {
    // A handler throw propagates to `executeAction`'s outer catch, which
    // preserves the handler's typed `code` via `readHandlerErrorEnvelope`.
    //
    // The options bag is ALWAYS supplied, exactly as the `default:` arm below
    // supplies it — `ActionHandlerOptions` promises it, and a handler written
    // the documented way (`(params, { signal }) => …`) throws on `undefined`.
    // An element action carries no cancellation source, so the signal is
    // inert; see `inertAbortSignal`. This seam MUST keep passing it: it now
    // shadows the `default:` arm for every registered custom action, so
    // dropping the bag here would silently re-open the defect that arm fixed.
    assertParamsPassGate(customAction, action, params, owner?.id ?? element.id);
    return customAction.handler(params, { signal: inertAbortSignal() });
  }

  // `unhover` releases the real CSS `:hover` state `hover` forced
  // (`forced-hover.ts`).
  if (action === 'unhover') {
    const released = await releaseForcedPseudoState('explicit');
    const out: ForcedHoverResult = { forcedHover: { released } };
    return out;
  }

  // There is deliberately no implicit parent-hover before an action: a
  // hover-revealed control is driven by an explicit `hover` (or
  // `hoverClick`), which forces the real CSS state instead of guessing at
  // a parent.
  switch (action as StandardAction) {
    // The pointer verbs: one path, shared with a geometry element's pointer
    // arm (`performGeometryAction`).
    case 'click':
    case 'doubleClick':
    case 'rightClick':
    case 'middleClick':
    case 'hover':
    case 'hoverClick':
      return performPointerVerb(ctx, element, action as GeometryPointerVerb, params, {
        actuation,
      });
    case 'type':
      return performType(element, params as unknown as TypeAction);
    case 'sendKeys':
      return performSendKeys(element, params as unknown as SendKeysAction, actuation);
    case 'clear':
      return performClear(element);
    case 'select':
      return performSelect(element, params, actuation);
    case 'focus':
      return performFocus(element);
    case 'blur':
      return performBlur(element);
    case 'scroll':
      return performScroll(element, params as ScrollAction);
    case 'scrollIntoView': {
      const scrollParams = params as ScrollIntoViewAction | undefined;
      // Measured against the element's scroll containers, not the window
      // alone: an element clipped by an inner `overflow:auto` box is not
      // "already visible". After the native call the outcome is re-read, and
      // a call that moved nothing and revealed nothing is a failure.
      const r = await scrollIntoViewVerified(element, {
        smooth: !!scrollParams?.smooth,
        block: scrollParams?.block || 'center',
        inline: scrollParams?.inline || 'nearest',
      });
      if (!r.alreadyVisible && !r.scrolled) {
        throw new NoScrollEffectError(noScrollIntoViewMessage());
      }
      return { alreadyVisible: r.alreadyVisible, scrolled: r.scrolled, visible: r.visible };
    }
    case 'check':
      return performCheck(element, true);
    case 'uncheck':
      return performCheck(element, false);
    case 'toggle':
      return performToggle(element);
    case 'drag':
      return performDrag(ctx, element, params as unknown as DragAction, actuation);
    case 'setValue':
      return performSetValue(element, params);
    case 'autocomplete':
      return performAutocomplete(
        element,
        params as unknown as import('./types').AutocompleteAction
      );
    case 'submit':
      return performSubmit(element);
    case 'reset':
      return performReset(element);
    case 'setFiles':
      return performSetFiles(element, params);
    default: {
      // Check for custom actions
      const registered = ctx.registry.findByDOMElement(element);
      if (registered?.customActions?.[action]) {
        assertParamsPassGate(registered.customActions[action], action, params, registered.id);
        onActuation(ActuationRecorder.forElement(element, action, params, true));
        // The options bag is ALWAYS supplied — `ActionHandlerOptions`
        // promises it, and a handler written the documented way
        // (`(params, { signal }) => …`) throws on `undefined`. An element
        // action carries no cancellation source, so the signal is inert;
        // see `inertAbortSignal`.
        return registered.customActions[action].handler(params, {
          signal: inertAbortSignal(),
        });
      }
      const hint = unknownActionHintFor(
        action,
        owner?.id,
        owner,
        owner?.actions ?? inferActions(inferElementType(element), element),
        owner?.type ?? inferElementType(element)
      );
      throw new UnknownActionError(hint);
    }
  }
}

/**
 * The six pointer verbs on `element`, at `params.position` (its centre when
 * unset): `hoverClick` and `hover` force the CSS `:hover` state
 * (`forced-hover.ts`) and send the hover chain; the clicks run the shared
 * sequences of `pointer-input.ts`. A DOM element's `performAction` and a
 * geometry element's pointer arm both dispatch through here.
 * `beforeDispatch` (a geometry reader's) runs immediately before each
 * dispatched event group: the hover's enter chain, each press and each
 * release of a click (after the click arm accepts the target and after any
 * hold), the right and middle clicks' single group. `actuation` (a DOM
 * element's dispatch) takes the reading of a `hoverClick`'s target once the
 * hover has revealed it, and a target covered then is refused; a geometry reader
 * hit-tests and refuses for itself.
 */
async function performPointerVerb(
  ctx: ExecutorContext,
  element: HTMLElement | SVGElement,
  action: GeometryPointerVerb,
  params?: Record<string, unknown>,
  hooks: { beforeDispatch?: () => void; actuation?: ActuationRecorder } = {}
): Promise<unknown> {
  const { beforeDispatch } = hooks;
  switch (action) {
    // `hoverClick` is a SDK-native composite action (hover-reveal → click).
    case 'hoverClick':
      return performHoverClick(ctx, element, params, hooks);
    case 'hover':
      return performForcedHover(ctx, element, params, beforeDispatch);
    case 'click':
      return performClick(element, params as MouseAction, beforeDispatch);
    case 'doubleClick':
      return performDoubleClick(element, params as MouseAction, beforeDispatch);
    case 'rightClick':
      beforeDispatch?.();
      return performRightClick(element, params as MouseAction);
    case 'middleClick':
      beforeDispatch?.();
      return performMiddleClick(element, params as MouseAction);
  }
}

/**
 * `beforeGroup` (a geometry reader's `beforeDispatch`) runs after the click
 * arm accepts the target, immediately before each press and each release.
 */
async function performClick(
  clicked: HTMLElement | SVGElement,
  options?: MouseAction,
  beforeGroup?: () => void
): Promise<void> {
  // A `<details>` toggles only through its `<summary>`.
  const clickArm = clickTargetArm(clicked);
  if (!clickArm.ok) throw new ElementKindRefusalError(clickArm);
  // The shared primary-click sequence (`pointer-input.ts`), at
  // `options.position` or the centre: pointer events first, so Radix-style
  // pointer-only handlers (`<Tabs.Trigger>`, `<Switch>`) see them, then a
  // dispatched click at the same point. That click bubbles, so React 19's
  // root listener runs `onClick` for it (only a NON-bubbling dispatched click
  // misses React), it runs activation behaviour, and it bubbles through an
  // enclosing `<a href>`, which therefore needs no second click of its own.
  await primaryClick(clickArm.target, options, { beforeGroup });
}

/**
 * The registry, as the forced-hover module reads it for `revealed`: its
 * elements, and its discovery rescan, so a control the hover reveals is
 * registered and reported (`appeared: true`) with an id a `click` accepts.
 * Shared by `hover` and `hoverClick`, and carried into a re-applied hold.
 */
function revealSource(ctx: ExecutorContext): ForcedPseudoElementSource {
  return revealSourceOf(ctx.registry);
}

/**
 * `hover`: force the target's real CSS `:hover` state — and its ancestors',
 * so a `group-hover:` rule keyed on a `.group` ancestor fires — through
 * `forced-hover.ts`, and send the enter events to the target and its nearest
 * hoverable ancestor for JS-driven reveals, then the pointer move a canvas
 * library acts on, all at `params.position` on the target (its centre when
 * unset; `pointer-input.ts`). The hover is HELD until
 * `unhover`, the next `hover`/`hoverClick`, the completion of a dispatched
 * write-class action, or its TTL (`holdMs`, default 30 s, ceiling 300 s), so
 * a following `click` on a revealed control is not refused.
 *
 * LIMIT: app JS that reads `el.matches(':hover')` still sees `false`.
 */
async function performForcedHover(
  ctx: ExecutorContext,
  element: HTMLElement | SVGElement,
  params?: Record<string, unknown>,
  beforeDispatch?: () => void
): Promise<ForcedHoverResult> {
  const aim = params as MouseAction | undefined;
  const applied = await forcePseudoState(element, 'hover', {
    ...forcedHoverTiming(params),
    registry: revealSource(ctx),
    afterMark: () => {
      // A throwing hook never skips the enter chain: `afterMark`'s caller
      // swallows a throw, so the hover would report success with nothing sent.
      try {
        beforeDispatch?.();
      } finally {
        dispatchHoverEnterChain(element, aim);
      }
    },
  });
  return { forcedHover: { applied } };
}

/**
 * Hover-reveal click: a single-dispatch composite that drives a control
 * whose interactivity is gated behind a CSS `:hover` / Tailwind
 * `group-hover` rule.
 *
 * Many toolbars keep their buttons `pointer-events: none` (and often
 * `opacity: 0`) in the rest state and only flip them to
 * `pointer-events: auto` when a `.group` ancestor is hovered — the runner's
 * `ZoneHoverActions` (maximize / export / close / "send terminal to a
 * window") is the canonical example.
 *
 * `performHoverClick`:
 *   1. Forces the real CSS `:hover` state on the target and its ancestors
 *      (`forced-hover.ts`: every `:hover` selector rewritten in place to `:is(:hover,[attr])`),
 *      so `group-hover:opacity-100 group-hover:pointer-events-auto` actually
 *      apply, and sends the enter events and the pointer move for JS-driven
 *      reveals. Synthetic events alone never set `:hover`; that is why this
 *      step exists.
 *   2. Waits (bounded) for the transitions the hover started to finish.
 *   3. Clicks, as `click` does.
 * The hover and the click are at the same point: `params.position` on the
 * target, or its centre when unset. On a `<details>` the hover's events and
 * the click both land on its `<summary>`, with `position` measured from it;
 * `:hover` is still forced on the `<details>` and its ancestors.
 *
 * `hoverClick` is write-class, so the forced hover is released when it
 * completes (`releaseAfter` in `executeAction`); the response carries the
 * apply and the verified release under `forcedHover`. When the hover rule
 * lives in a sheet the page cannot read (cross-origin), the control may stay
 * `pointer-events: none`; the click still lands because it is dispatched on
 * the element, which a dispatched event reaches whatever its
 * `pointer-events`, and the pointer-events gate is waived for `hoverClick`.
 */
async function performHoverClick(
  ctx: ExecutorContext,
  element: HTMLElement | SVGElement,
  params?: Record<string, unknown>,
  hooks: { beforeDispatch?: () => void; actuation?: ActuationRecorder } = {}
): Promise<ForcedHoverResult> {
  const { beforeDispatch } = hooks;
  const options = params as MouseAction | undefined;
  // The click arm before the hover: a `<details>` with no `<summary>` is
  // refused before anything on the page changes (`performClick` re-takes the
  // arm, which is idempotent).
  const clickArm = clickTargetArm(element);
  if (!clickArm.ok) throw new ElementKindRefusalError(clickArm);
  const applied = await forcePseudoState(element, 'hover', {
    ...forcedHoverTiming(params),
    registry: revealSource(ctx),
    afterMark: () => {
      try {
        beforeDispatch?.();
      } finally {
        dispatchHoverEnterChain(clickArm.target, options);
      }
    },
  });
  try {
    if (hooks.actuation) {
      const programmatic = isProgrammaticDispatch(params);
      const reading = programmatic
        ? readReachability(clickArm.target, params, 'hoverClick')
        : await measureSettledReachability(clickArm.target, params, 'hoverClick');
      hooks.actuation.measured(reading);
      if (!programmatic && reading.verdict === 'blocked') {
        throw new ElementBlockedError('hoverClick', reading);
      }
      // The hover's settle waited: the target can have gone or been disabled.
      assertActionable(element, 'hoverClick', false);
    }
    // After the hover's settle, which may have waited frames, the click
    // runs the hook before each of its own groups.
    await performClick(element, options, beforeDispatch);
  } catch (error) {
    // The hover WAS applied; the failure response must say so (see
    // `forcedHoverOnFailure`), exactly as the relay's does.
    if (error instanceof Error) appliedBeforeFailure.set(error, applied);
    throw error;
  }
  return { forcedHover: { applied } };
}

/** Two clicks (`detail` 1, then 2) and the `dblclick` after the second, at one point. */
function performDoubleClick(
  element: HTMLElement | SVGElement,
  options?: MouseAction,
  beforeGroup?: () => void
): Promise<void> {
  return performClick(element, { ...options, clickCount: 2 }, beforeGroup);
}

function performRightClick(element: HTMLElement | SVGElement, options?: MouseAction): void {
  dispatchRightClick(element, options);
}

function performMiddleClick(element: HTMLElement | SVGElement, options?: MouseAction): void {
  dispatchMiddleClick(element, options);
}

async function performType(element: HTMLElement | SVGElement, options?: TypeAction): Promise<void> {
  const arm = typeArm(element);
  if (!arm.ok) throw new ElementKindRefusalError(arm);

  // Validate that the caller provided the required `text` parameter.
  // Without this guard, a missing/misspelled key (e.g. callers sending
  // `value` instead of `text` because that's what `select`/`setValue` use)
  // produces a silent no-op: `options?.text || ''` was the empty string,
  // the loop typed zero characters, and the action returned success — an
  // invisible failure mode that costs minutes to diagnose. Throw a
  // descriptive error instead so misuse surfaces immediately. The React
  // relay refuses with the same message.
  if (typeof options?.text !== 'string') {
    throw new ActionValidationError(typeTextRequiredMessage(options));
  }

  // The arm routes through the single shared value-mutation helper, so the
  // full focus → input → onChange → change lifecycle is emitted on every
  // executor surface: appended to a text field (after emptying it under
  // `clear`), or written whole into a date, time or colour input.
  // A `delay` it could not wait with, or whose waits add up past an
  // action's budget, is refused before anything is written, on both doors.
  // A date, time or colour input is written whole and never reads `delay`,
  // so it is not checked there.
  const delay = arm.writesWhole
    ? ({ ok: true, delayMs: 0 } as const)
    : readTypeDelay(options.delay, options.text);
  if (!delay.ok) throw new ActionValidationError(delay.message);
  await arm.apply(options.text, { clearFirst: options.clear === true, delayMs: delay.delayMs });
}

/**
 * Dispatch real KeyboardEvent sequences on an element.
 *
 * For each key descriptor, fires keydown → keypress → keyup (keypress is
 * skipped for non-printable keys like Enter, Escape, Arrow*, etc.).
 * This is the correct way to interact with elements that consume raw
 * keyboard events (xterm.js terminals, CodeMirror, Monaco, canvas games).
 */
async function performSendKeys(
  element: HTMLElement | SVGElement,
  options: SendKeysAction | undefined,
  actuation: ActuationRecorder
): Promise<void> {
  // Validate that the caller provided a non-empty `keys` array, and no
  // `text`. The previous `if (!options?.keys?.length) return;` returned
  // silent success when the caller forgot the array (or sent it as
  // `value: "Enter"` — a common mistake), making the misuse undebuggable.
  // A `text` beside the array was ignored; the React relay refuses the same
  // requests with the same message.
  if (
    !Array.isArray(options?.keys) ||
    options.keys.length === 0 ||
    (options as { text?: unknown }).text != null
  ) {
    throw new ActionValidationError(SEND_KEYS_KEYS_REQUIRED_MESSAGE);
  }

  // Normalize through the ONE shared key grammar (`core/key-events`), the
  // same one behind the document-scoped `sendKeysToPage` primitive. A bare
  // string element (`"Enter"`, `"ctrl+a"`) is shorthand for a descriptor,
  // and any other malformed element is an ERROR. The loop used to
  // destructure `{ key }` and `continue` past anything without one, so
  // `keys: ["Enter"]` dispatched nothing and still reported success.
  // Normalizing up front also means a bad element fails the whole action
  // before any key is dispatched, never half-way through the sequence.
  const normalized = normalizeKeyDescriptors(options.keys);
  if (!normalized.ok) {
    throw new ActionValidationError(`sendKeys: ${normalized.error}`);
  }

  element.focus();
  actuation.focused(element);
  const delay = options.delay || 0;
  // A key edits the VALUE of a text field only. The value of a checkbox, a
  // file, a colour or a button <input> is not text a key edits: writing into
  // it corrupted it, or threw. Every element still receives the key events,
  // which is what `sendKeys` is for on a canvas or a terminal pane.
  const field = textEntryControl(element);

  for (const { key, modifiers } of normalized.keys) {
    const mods = modifiers || {};
    // The event init comes from the ONE shared builder so this path carries
    // the legacy `keyCode`/`which`/`charCode` fields too — without them an
    // app handler reading `e.keyCode` sees 0 and silently no-ops. The
    // dispatch LOOP stays local because it interleaves input-value mutation
    // between the events.
    element.dispatchEvent(
      new KeyboardEvent('keydown', buildKeyboardEventInit(key, mods, 'keydown'))
    );

    // Fire keypress for printable characters only (no modifiers except shift)
    const unmodified = !mods.ctrl && !mods.alt && !mods.meta;
    if (key.length === 1 && !NON_PRINTABLE_KEYS.has(key) && unmodified) {
      element.dispatchEvent(
        new KeyboardEvent('keypress', buildKeyboardEventInit(key, mods, 'keypress'))
      );
    }
    // The key's edit to a text field's value (keypress alone doesn't update
    // .value), made by the one helper the React relay's sendKeys calls too.
    if (field) applyKeyToTextField(field, key, mods);

    element.dispatchEvent(new KeyboardEvent('keyup', buildKeyboardEventInit(key, mods, 'keyup')));

    if (delay > 0) {
      await sleep(delay);
    }
  }
}

function performClear(element: HTMLElement | SVGElement): void {
  // Not a silent success on an element with no value to clear: that is a
  // status signal that observes nothing.
  const arm = clearArm(element);
  if (!arm.ok) throw new ElementKindRefusalError(arm);
  arm.apply();
}

async function performSelect(
  element: HTMLElement | SVGElement,
  params: Record<string, unknown> | undefined,
  actuation: ActuationRecorder
): Promise<void> {
  const options = params as SelectAction | undefined;
  const arm = selectArm(element);
  if (!arm.ok) throw new ElementKindRefusalError(arm);

  // Validate that the caller provided a `value`. Without this guard, a
  // missing or misspelled key produces `[undefined]` below, the loop
  // matches no <option>, and the action returns success with the select
  // unchanged — an invisible failure mode.
  if (options?.value === undefined || options.value === null) {
    throw new ActionValidationError(SELECT_VALUE_REQUIRED_MESSAGE);
  }

  // Handle Radix/headless combobox elements (render as <button> with
  // role="combobox"). Shared with the React relay path so the two cannot
  // disagree about the same element — see `control/combobox-select.ts`.
  if (arm.arm === 'combobox') {
    // Opening it is a click on the trigger, so a covered trigger is refused.
    const covered = refuseCoveredTrigger(element, params);
    if (covered) {
      const blocked = await covered;
      if (blocked) throw new ElementBlockedError('select', blocked);
      assertActionable(element, 'select', false);
      actuation.remeasure();
    }
    const outcome = await comboboxSelect(element, options);
    if (!outcome.ok) {
      // A dead end is a typed failure, never a resolved promise the caller
      // reports as success.
      throw new Error(outcome.message);
    }
    return;
  }
  // The native arm the React relay runs too (`./native-select`): `value`,
  // `byLabel` and `additive` read one way, and a value no option matches is
  // refused before anything changes.
  const outcome = selectNativeOptions(arm.control, options);
  if (!outcome.ok) throw new ActionValidationError(outcome.message);
}

/**
 * Handle autocomplete inputs: type search text, wait for suggestions, then
 * click the matching suggestion — the one implementation both dispatchers
 * share (`combobox-select.ts` `autocompleteSelect`).
 */
async function performAutocomplete(
  element: HTMLElement | SVGElement,
  options?: import('./types').AutocompleteAction
): Promise<void> {
  const arm = textEntryArm(element, 'autocomplete');
  if (!arm.ok) throw new ElementKindRefusalError(arm);
  if (!options?.searchText) {
    throw new ActionValidationError('Autocomplete action requires searchText parameter');
  }
  const outcome = await autocompleteSelect(arm.control, options);
  if (!outcome.ok) throw new Error(outcome.message);
}

function performFocus(element: HTMLElement | SVGElement): void {
  const arm = focusArm(element);
  if (!arm.ok) throw new ElementKindRefusalError(arm);
  // Read back: a browser silently ignores `focus()` on a node that cannot
  // take it (not rendered, inert). Reporting success then is a false green.
  // No synthetic `focus` event follows: a real `focus()` already fires
  // focus/focusin, and a second, bubbling one would run the page's handlers
  // twice on this arm and once on the relay's.
  if (!focusAndReadBack(element)) throw new FocusNotTakenError();
}

function performBlur(element: HTMLElement | SVGElement): void {
  // A real `blur()` fires blur/focusout itself, exactly as the relay's does.
  element.blur();
}

async function performScroll(
  element: HTMLElement | SVGElement,
  options?: ScrollAction
): Promise<{
  scrollInfo: {
    before: { scrollTop: number; scrollLeft: number };
    after: { scrollTop: number; scrollLeft: number };
    changed: boolean;
  };
}> {
  const scrollTarget = findScrollContainer(element);
  const isSmooth = !!options?.smooth;

  // Capture pre-scroll state
  const before = { scrollTop: scrollTarget.scrollTop, scrollLeft: scrollTarget.scrollLeft };
  // `toElement`: the target is now (or already was) visible in its scroll context.
  let revealed = false;

  if (options?.toElement) {
    const lookup = findScrollToElement(options.toElement);
    if (!lookup.ok) throw new ActionValidationError(lookup.message);
    const r = await scrollIntoViewVerified(lookup.target, { smooth: isSmooth, block: 'start' });
    revealed = r.alreadyVisible || r.scrolled;
  } else if (options?.position) {
    scrollTarget.scrollTo({
      left: options.position.x,
      top: options.position.y,
      behavior: isSmooth ? 'smooth' : 'auto',
    });
  } else if (options?.deltaY !== undefined || options?.deltaX !== undefined) {
    // deltaY/deltaX use wheel-event semantics: positive = down/right, negative = up/left.
    const dx = options.deltaX ?? 0;
    const dy = options.deltaY ?? 0;
    scrollTarget.scrollBy({ left: dx, top: dy, behavior: isSmooth ? 'smooth' : 'auto' });
  } else {
    const amount = options?.amount || 100;
    const direction = options?.direction || 'down';

    switch (direction) {
      case 'up':
        scrollTarget.scrollBy({ top: -amount, behavior: isSmooth ? 'smooth' : 'auto' });
        break;
      case 'down':
        scrollTarget.scrollBy({ top: amount, behavior: isSmooth ? 'smooth' : 'auto' });
        break;
      case 'left':
        scrollTarget.scrollBy({ left: -amount, behavior: isSmooth ? 'smooth' : 'auto' });
        break;
      case 'right':
        scrollTarget.scrollBy({ left: amount, behavior: isSmooth ? 'smooth' : 'auto' });
        break;
    }
  }

  // Wait for the position to settle: bounded, and on `setTimeout`, so it
  // answers in a backgrounded tab, where `requestAnimationFrame` never fires.
  // The React relay settles with the same function.
  await settleScroll(() => `${scrollTarget.scrollTop}:${scrollTarget.scrollLeft}`, isSmooth);

  // Capture post-scroll state
  const after = { scrollTop: scrollTarget.scrollTop, scrollLeft: scrollTarget.scrollLeft };
  const changed = before.scrollTop !== after.scrollTop || before.scrollLeft !== after.scrollLeft;
  const scrollInfo = { before, after, changed };

  // Nothing moved (not scrollable, or already at the boundary): not a success.
  if (!changed && !revealed) {
    throw new NoScrollEffectError(
      'scroll had no effect: the scroll position did not change (the target is not scrollable ' +
        'in that direction, or is already at its boundary)',
      scrollInfo
    );
  }
  return { scrollInfo };
}

function performCheck(element: HTMLElement | SVGElement, checked: boolean): void {
  // Not a silent success on an element with no checked state: that is a
  // status signal that observes nothing.
  const arm = checkArm(element, checked);
  if (!arm.ok) throw new ElementKindRefusalError(arm);
  arm.apply();
}

function performToggle(element: HTMLElement | SVGElement): void {
  // Its checkbox, details/summary, dialog, aria-expanded and switch arms
  // (`./element-arms`). An element with none is refused, not clicked: a
  // generic click reported success over whatever the click did or did not do.
  const arm = toggleArm(element);
  if (!arm.ok) throw new ElementKindRefusalError(arm);
  arm.apply();
}

function performSetValue(
  element: HTMLElement | SVGElement,
  params?: Record<string, unknown>
): void {
  // An element with no value to set used to fall through to a silent
  // success; a file <input> threw the browser's own error. Both are the
  // typed refusal now, matching the relay.
  const arm = setValueArm(element);
  if (!arm.ok) throw new ElementKindRefusalError(arm);
  const value = params?.value as string | null | undefined;
  // `null` is no value: written, it became `''`.
  if (value === undefined || value === null) {
    throw new ActionValidationError(SET_VALUE_REQUIRED_MESSAGE);
  }
  arm.apply(value);
}

function performSubmit(element: HTMLElement | SVGElement): void {
  const arm = formOwnerArm(element, 'submit');
  if (!arm.ok) throw new ElementKindRefusalError(arm);
  // `requestSubmit()` fires the one cancelable `submit` event itself, so a
  // handler's `preventDefault` is honoured. A hand-dispatched `submit`
  // before it made every handler run twice.
  const refused = requestFormSubmit(arm.form, element);
  if (refused) throw new ActionValidationError(refused);
}

function performReset(element: HTMLElement | SVGElement): void {
  const arm = formOwnerArm(element, 'reset');
  if (!arm.ok) throw new ElementKindRefusalError(arm);
  // `reset()` fires the `reset` event itself; dispatching another made every
  // handler run twice.
  arm.form.reset();
}

/**
 * `setFiles`: the files' bytes, set on a file `<input>` or dropped on the
 * element (`./set-files`). Its `{ mode, files, … }` is the action's `result`.
 */
function performSetFiles(
  element: HTMLElement | SVGElement,
  params?: Record<string, unknown>
): SetFilesResult {
  const outcome = applySetFiles(element, params);
  if (!outcome.ok) throw new ActionValidationError(outcome.message);
  return outcome.result;
}

async function performDrag(
  ctx: ExecutorContext,
  sourceElement: HTMLElement | SVGElement,
  options: DragAction | undefined,
  actuation: ActuationRecorder
): Promise<{ warning?: string }> {
  const outcome = await performDragSequence(
    sourceElement,
    options,
    (t) => resolveTargetElement(ctx, t),
    actuation.remeasure
  );
  if (!outcome.ok) throw new ActionValidationError(outcome.message);
  return { warning: outcome.warning };
}

/**
 * Resolve a drag target element from a target descriptor.
 */
function resolveTargetElement(
  ctx: ExecutorContext,
  target: NonNullable<DragAction['target']>
): HTMLElement | SVGElement | null {
  if (target.elementId) {
    const registered = ctx.registry.getElement(target.elementId);
    // A geometry element has no node to drop onto: its `element` is the
    // host canvas, so a drop there would land on the canvas's centre. The
    // target resolves before any event is dispatched, so this refuses the
    // drag outright.
    if (isGeometryElement(registered)) {
      throw new ElementKindRefusalError(geometryDropTargetRefusal(target.elementId));
    }
    if (registered?.element) return registered.element;
    // Fall back to DOM lookup by identifier
    return findElementByIdentifier(target.elementId);
  }
  if (target.selector) {
    return document.querySelector<HTMLElement>(target.selector);
  }
  return null;
}
