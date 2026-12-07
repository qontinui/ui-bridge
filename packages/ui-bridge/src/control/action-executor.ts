/**
 * Action Executor
 *
 * Executes actions on registered elements and components.
 *
 * Every DOM action this executor performs is dispatched to its own `perform*`
 * methods (and the `control/` helpers they call). `@qontinui/ui-bridge-auto`
 * has its own `performAction` for that package's direct consumers; this
 * executor never hands an action to it.
 */

import { BUILT_IN_ACTION_VERBS } from '../core/action-verbs';
import { pageScrollContainer } from './page-scroll-container';
import {
  NO_SCROLL_EFFECT,
  scrollIntoViewVerified,
  noScrollIntoViewMessage,
} from './scroll-visibility';
import type { UIBridgeRegistry } from '../core/registry';
import { serializeRegisteredElement, serializeRegisteredComponent } from '../core/registry';
import { withSiblingIndexPass } from '../core/sibling-index';
import { serializeElementCustomActions } from '../core/element-actions';
// The ONE `ElementState` reader — the same one behind every registry snapshot
// entry. This file used to carry a private copy whose `visible` was
// occlusion-blind and counted `opacity: 0` as visible, so an action response
// or a wait could contradict the snapshot taken a moment earlier (plan
// `2026-11-08-ui-bridge-element-state-has-two-readers-and-no-aria-busy`, D1).
// It reads the LIVE element, not the registry's action overlay: a wait must
// observe fields change, and the overlay freezes the ones an action wrote.
import { getElementState, isRenderedForAction } from '../core/element-state';
import {
  GEOMETRY_TAG_NAME,
  geometryEntityKindField,
  geometryName,
  isGeometryElement,
  type GeometryRegisteredElement,
} from '../core/geometry-element';
import { focusAndReadBack } from '../core/composed-tree';
import type {
  WaitOptions,
  ElementState,
  StandardAction,
  ActionBrowserEvent,
  ActionErrorDiff,
  FillResult,
  FillFieldResult,
  RegisteredElement,
} from '../core/types';
import type { CapturedError, AnyCapturedEvent } from '../debug/browser-capture-types';
import type { BrowserEventCapture } from '../debug/browser-capture';
import { classifyEvent, filterBySeverity } from '../debug/error-severity';
import { computeFingerprint, extractSourceLocation } from '../debug/error-fingerprint';
import { fillSingleField } from './fill-form';
import { readLiveValue } from './value-mutation';
import { autocompleteSelect, comboboxSelect } from './combobox-select';
import {
  canonicalLabelFromName,
  readAriaLabelAttr,
  readTitleAttr,
  isInteractionBlocked,
  readInteractionBlockers,
  hasExplicitAriaRole,
} from '../core/a11y';
import {
  INTERACTIVE_CORE_ROLES,
  INTERACTIVE_NON_ROLE_SELECTOR,
  queryByNonRoleOrRole,
} from '../core/interactive';
import { ErrorImpactAssessor, type UIStateSnapshot } from '../debug/error-impact';
import type { CompositeIdleDetector } from '../idle/composite-idle';
import { findElementByIdentifier } from '../core/element-identifier';
// Phase 1/2 of plan `2026-08-20-ui-bridge-snapshot-identity-and-selector-candidates`:
// the snapshot-identity fold — used here to PARSE a caller-cited id, to compare
// it against the registry's cheap live mount fold, and to stamp `find()`'s own
// payload so an off-process driver folding it can tell whether its comparison
// could see a remount at all.
import {
  computeSnapshotSignature,
  evaluateSnapshotFreshness,
  supersededSnapshotMessage,
  type SnapshotFreshness,
} from '../core/snapshot-signature';
// Phase 3: the ONE ordinal vocabulary both element-resolution chains report in.
import {
  buildElementResolution,
  scoreResolution,
  type ElementResolution,
  type ElementResolutionCandidate,
  type ElementResolutionStrategy,
} from '../core/resolution-score';
import { classString } from '../core/class-name';
// Phase 3: the executor races every action handler against its abort signal,
// so a handler that ignores the signal is still abandonable at the caller.
// `normalizeActionTimeoutMs` is the wire-boundary guard: `timeoutMs` arrives
// from an HTTP/WS body, so it is validated and clamped here — the one place
// every transport funnels through — rather than reaching `setTimeout` raw.
import { runAbortable, normalizeActionTimeoutMs, inertAbortSignal } from '../core/abortable';
import { ComponentActionUnavailableError } from '../core/component-action-unavailable';
// Phase 2: the executor validates action params against the action's published
// `paramSchema` before the handler runs. See `core/param-schema.ts` for the
// documented subset and for why `warn` is the default mode.
import { getDefaultParamValidationMode } from '../core/param-schema';
// Plan 2026-12-06-game-bridge-followups-scene-adapter, Phase 3: the ONE gate,
// called at every door that dispatches a custom action.
import { gateActionParams, ParamGateRefusalError, type ParamGateRefusal } from '../core/param-gate';
// Shared key grammar — the ONE copy, also behind the document-scoped
// `sendKeysToPage` page primitive. Keeping a private copy here is how the two
// key paths would drift.
import {
  NON_PRINTABLE_KEYS,
  buildKeyboardEventInit,
  normalizeKeyDescriptors,
} from '../core/key-events';
import {
  verdictFromState,
  verdictOf,
  scrubContent,
  scrubReactProps,
  scrubMediaMetadata,
  isContentRedacted,
  readScrubbedText,
  isValueRedacted,
  verdictFailClosed,
  type RedactionVerdict,
} from '../core/redaction';
import {
  currentFiber,
  hostFiberOf,
  hostElementsUnder,
  owningComponentFiber,
  type FiberLike,
} from './react-fiber';
import { safeSerialize } from './extract-react-state';
import { getGlobalCtr } from '../ctr/registry';
import { buildActionFailureDetails } from '../diagnostics';
import { EffectVerifier } from './effect-verifier';
import type { EffectVerifierDeps } from './effect-verifier';
import { getGlobalEffectStore } from './effect-store';
import {
  createDefaultSignatureRegistry,
  normalizeDeclaredComponentSignature,
} from './effect-signatures';
import { describeSignatureDisagreement } from './effect-authoring';
import {
  buildComponentActionPrediction,
  unresolvedComponentActionPrediction,
} from './effect-predict';
import type {
  ComponentActionPrediction,
  ComponentActionPredictRequest,
  ComponentActionPredictResponse,
} from './effect-predict';
import { createSnapshotManager } from '../ai/semantic-snapshot';
import type { SemanticSnapshotManager } from '../ai/semantic-snapshot';
import type { SemanticSnapshot } from '../ai/types';
import type { ComponentSignatureArms, SignatureLookup } from './effect-signatures';
import { performDragSequence } from './drag-sequence';
import {
  describeUnknownAction,
  unknownActionContext,
  UnknownActionError,
  type UnknownActionHint,
} from './actionVocabulary';
import type { ActionParams, EffectSignature, EffectVerification } from './effect-types';
import type {
  ControlActionRequest,
  ControlActionResponse,
  ComponentActionRequest,
  ComponentActionResponse,
  ComponentActionInvokeOptions,
  WaitResult,
  FindRequest,
  FindResponse,
  DiscoveredElement,
  ControlSnapshot,
  ActionExecutor,
  TypeAction,
  SendKeysAction,
  SelectAction,
  ScrollAction,
  MouseAction,
  DragAction,
  ScrollIntoViewAction,
  FillFormRequest,
  ServerBatchOperation,
  ServerBatchOptions,
  ServerBatchResponse,
  ControlBatchStep,
  ControlBatchResponse,
} from './types';
import { applyCanonicalFindFilter, type CanonicalFindContext } from '../core/find-filter';
import { projectElement } from '../core/element-projection';
import { resolvePageSentinel } from '../core/page-sentinel';
import { mediaFactsOf } from '../core/media-observation';
import {
  forcePseudoState,
  releaseAfter,
  releaseForcedPseudoState,
  revealSourceOf,
  type ForcedHoverActionReport,
  type ForcedPseudoElementSource,
  type ForcedPseudoReport,
} from './forced-hover';
import { sdkDispatch } from '../core/sdk-dispatch';
// The ONE inferrer and verb table (plan
// `2026-11-09-an-elements-advertised-verbs-depend-on-which-path-found-it`).
import {
  inferActions,
  inferElementType,
  isTypedWithKeys,
  textEntryControl,
} from '../core/element-kind';
import {
  ELEMENT_KIND_REFUSAL,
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
  type ElementKindRefusal,
  geometryDropTargetRefusal,
  geometryElementArm,
} from './element-arms';

/**
 * What `find()`'s DOM scan matches when the caller passes no `selector`: the
 * elements a user can operate — {@link INTERACTIVE_NON_ROLE_SELECTOR} or an
 * explicit role in {@link INTERACTIVE_CORE_ROLES} (ARIA's token rule, any
 * case). Registry elements outside this set (content, media, a
 * `[data-ui-bridge-id]` div) join the candidate set separately.
 */
function executorScan(root: ParentNode): HTMLElement[] {
  return queryByNonRoleOrRole(
    root,
    INTERACTIVE_NON_ROLE_SELECTOR,
    INTERACTIVE_CORE_ROLES
  ) as HTMLElement[];
}

/** A `find()` row plus the node the canonical filter's DOM predicates read. */
type ExecutorFindCandidate = DiscoveredElement & {
  element: HTMLElement;
  /**
   * A geometry element's reader, carried so the canonical filter knows
   * `element` is only the host it is drawn in (no text, role, test id or
   * selector match is read off it). Stripped before the row is returned.
   */
  geometry?: RegisteredElement['geometry'];
};

/**
 * Set of supported built-in action names for early validation.
 */
const SUPPORTED_ACTIONS: ReadonlySet<string> = BUILT_IN_ACTION_VERBS;

/**
 * Unknown-action refusal for one element: lists the element's own verbs
 * (advertised `actions` + custom actions; the built-in list when it advertises
 * none, which is then genuinely what it accepts) and a "did you mean" drawn
 * only from that list — see `./actionVocabulary`.
 */
function unknownActionHintFor(
  action: unknown,
  elementId: string | undefined,
  registered: RegisteredElement | undefined,
  advertised: readonly string[] = registered?.actions ?? [],
  kind: string | undefined = registered?.type
): UnknownActionHint {
  const custom = Object.keys(registered?.customActions ?? {});
  const own = [...advertised, ...custom];
  return describeUnknownAction(action, {
    elementId,
    accepted: own.length > 0 ? own : [...SUPPORTED_ACTIONS, ...custom],
    // D4: the suggestion orders by element KIND — a text box is typed with
    // `sendKeys`, though it advertises no `type`.
    keyboardEntry: isTypedWithKeys(kind),
  });
}

/**
 * The request's `requestId` when it is a string, otherwise `undefined`.
 *
 * `requestId` is wire data, and every response echoes it, on success and on
 * failure alike. The transports in front of the executor hand it on unchecked,
 * so the executor, the one place every transport passes through, is where a
 * non-string one is dropped instead of echoed back. `request` itself may be
 * missing: a batch step with no action object arrives as `undefined`.
 */
function validRequestId(request: { requestId?: unknown } | undefined): string | undefined {
  return typeof request?.requestId === 'string' ? request.requestId : undefined;
}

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
 * The folded "anything blocks interaction" predicate, for the interactability
 * pre-checks. `ElementState` carries the signals UNFOLDED (`disabled` /
 * `ariaDisabled`, plus the computed `pointerEvents` under `computedStyles`);
 * this is the one place that still wants the OR. It is exactly
 * `!ElementState.enabled` because both derive from `isInteractionBlocked`.
 */
function isDisabled(element: HTMLElement): boolean {
  return isInteractionBlocked(readInteractionBlockers(element));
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
interface ClickDisabledSignals {
  disabled: true;
  ariaDisabled: boolean;
  nativeDisabled: boolean;
  pointerEvents: string;
}

/**
 * Click-like actions that should be blocked when the target is disabled.
 * Includes `toggle`/`check`/`uncheck` because they call into click handlers
 * underneath in many component libraries.
 */
const CLICK_LIKE_ACTIONS = new Set<string>([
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
 * Click-like actions for which a base-state `pointer-events: none` is NOT a
 * blocking signal. `hoverClick` exists specifically to drive a control whose
 * `pointer-events` are gated behind a CSS `:hover`/`group-hover` rule
 * (e.g. the runner's `ZoneHoverActions` toolbar buttons). The gate runs on the
 * UN-hovered reading, before `hoverClick` forces the hover (`forced-hover.ts`)
 * that flips such a control to `pointer-events: auto`, so refusing it there
 * would defeat its purpose. The waiver is also the safety net for a hover rule
 * the forced hover cannot reach (a cross-origin sheet): the click is a native
 * `element.click()`, which a synthetic dispatch delivers regardless of
 * `pointer-events`. A genuine `aria-disabled`/native `disabled` still blocks
 * it — only the pointer-events discriminator is waived.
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

/** What `hover`, `hoverClick` and `unhover` return from dispatch, before it is lifted to `forcedHover`. */
interface ForcedHoverResult {
  forcedHover: ForcedHoverActionReport;
}

const FORCED_HOVER_ACTIONS = new Set<string>(['hover', 'hoverClick', 'unhover']);

/**
 * The caller's `holdMs` / `settleTimeoutMs` for `hover` and `hoverClick`.
 * Exported so the relay path reads them exactly as the executor does.
 */
export function forcedHoverTiming(params: unknown): {
  holdMs?: number;
  settleTimeoutMs?: number;
} {
  const p = (params ?? {}) as { holdMs?: unknown; settleTimeoutMs?: unknown };
  return {
    holdMs: typeof p.holdMs === 'number' ? p.holdMs : undefined,
    settleTimeoutMs: typeof p.settleTimeoutMs === 'number' ? p.settleTimeoutMs : undefined,
  };
}

/**
 * The forced hover a `hoverClick` applied before its click threw, keyed by the
 * thrown error. A side table rather than a property on the error, so nothing
 * leaks into the handler-error envelope that copies an error's own fields.
 */
const appliedBeforeFailure = new WeakMap<Error, ForcedPseudoReport>();

/** The `forcedHover` field of a failure response: what was applied and/or released. */
function forcedHoverOnFailure(
  error: unknown,
  released: ForcedHoverActionReport['released']
): { forcedHover?: ForcedHoverActionReport } {
  const applied = error instanceof Error ? appliedBeforeFailure.get(error) : undefined;
  if (!applied && !released) return {};
  return {
    forcedHover: {
      ...(applied ? { applied } : {}),
      ...(released ? { released } : {}),
    },
  };
}

function isForcedHoverResult(action: string, result: unknown): result is ForcedHoverResult {
  return (
    FORCED_HOVER_ACTIONS.has(action) &&
    typeof result === 'object' &&
    result !== null &&
    'forcedHover' in result
  );
}

/**
 * Secondary-button click: the pointer pair around the mouse pair (so
 * pointer-only handlers fire first), then `contextmenu`. Exported so the React
 * IPC relay dispatches the same sequence as the HTTP executor.
 */
export function dispatchRightClick(element: HTMLElement, options?: MouseAction): void {
  const opts = { ...options, button: 'right' as const };
  element.dispatchEvent(createPointerEvent('pointerdown', element, opts));
  element.dispatchEvent(createMouseEvent('mousedown', element, opts));
  element.dispatchEvent(createPointerEvent('pointerup', element, opts));
  element.dispatchEvent(createMouseEvent('mouseup', element, opts));
  element.dispatchEvent(createMouseEvent('contextmenu', element, opts));
}

/**
 * Middle-button click. Browsers fire `auxclick` (not `click`) for a
 * non-primary button, which is what React's `onAuxClick` listens for. Exported
 * for the React IPC relay, as `dispatchRightClick`.
 */
export function dispatchMiddleClick(element: HTMLElement, options?: MouseAction): void {
  const opts = { ...options, button: 'middle' as const };
  element.dispatchEvent(createPointerEvent('pointerdown', element, opts));
  element.dispatchEvent(createMouseEvent('mousedown', element, opts));
  element.dispatchEvent(createPointerEvent('pointerup', element, opts));
  element.dispatchEvent(createMouseEvent('mouseup', element, opts));
  element.dispatchEvent(createMouseEvent('auxclick', element, opts));
}

type ValidatableControl = HTMLElement & { validity: ValidityState; name?: string };

/**
 * Submit `form` as a user would, shared by the HTTP executor and the React IPC
 * relay. Returns `null` when the submit was dispatched, otherwise why not.
 *
 * `requestSubmit()` runs constraint validation first and, on an invalid form,
 * fires no `submit` event and reports nothing — so without an explicit check a
 * submit on a form with an empty `required` field would report success with
 * nothing submitted. The check is skipped exactly where the browser skips it:
 * a `novalidate` form (react-hook-form's default — the app validates itself)
 * or a `formnovalidate` submitter. `checkValidity()` fires `invalid` events on
 * the failing controls, as the browser's own submit-time validation does.
 *
 * When `target` is one of the form's own submit controls it is passed as the
 * submitter, so `event.submitter` and the button's `name`/`value` in the form
 * data match a real click.
 */
export function requestFormSubmit(form: HTMLFormElement, target: HTMLElement): string | null {
  const submitter =
    ((target instanceof HTMLButtonElement && target.type === 'submit') ||
      (target instanceof HTMLInputElement &&
        (target.type === 'submit' || target.type === 'image'))) &&
    target.form === form
      ? target
      : null;
  const skipValidation = form.noValidate || (submitter?.formNoValidate ?? false);
  if (!skipValidation && !form.checkValidity()) {
    const invalid = Array.from(form.elements)
      .filter(
        (el): el is ValidatableControl =>
          'validity' in el && !(el as ValidatableControl).validity.valid
      )
      .map((el) => el.name || el.id || el.tagName.toLowerCase());
    return `form failed constraint validation (${invalid.join(', ') || 'unnamed field'}); submit was not dispatched`;
  }
  // The browser fires the TRUSTED `submit` synchronously inside
  // requestSubmit — it is the SDK's, not a human's (core/sdk-dispatch.ts).
  sdkDispatch(() => {
    if (submitter) form.requestSubmit(submitter);
    else form.requestSubmit();
  });
  return null;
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
  element: HTMLElement,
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
 * Error subclass used to carry structured disabled-state details out through
 * the throw → catch path in `executeAction` without changing every other
 * error site. The catch block reads `.elementState` off the error and
 * forwards it onto the response when present.
 */
class ElementDisabledError extends Error {
  readonly elementState: ClickDisabledSignals | null;
  /**
   * `null` for a geometry element its app marks disabled
   * (`geometryElementArm`'s `disabled` refusal): it has no DOM signals, so no
   * `disabledReason` is named and the context says `entityDisabled`.
   */
  constructor(message: string, elementState: ClickDisabledSignals | null) {
    super(message);
    this.name = 'ElementDisabledError';
    this.elementState = elementState;
  }
}

/**
 * Why a click-like action's visibility pre-check refused the element.
 * Maps 1:1 onto `ActionFailureDetails.visibilityReason`.
 */
type VisibilityReason = 'hidden' | 'off-screen' | 'occluded' | 'no-layout' | 'unmeasured';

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
 * Error subclass carrying the visibility discriminator out through the
 * throw → catch path in `executeAction`, mirroring `ElementDisabledError`.
 */
class ElementNotVisibleError extends Error {
  readonly visibilityReason: VisibilityReason;
  constructor(message: string, visibilityReason: VisibilityReason) {
    super(message);
    this.name = 'ElementNotVisibleError';
    this.visibilityReason = visibilityReason;
  }
}

/**
 * The pre-dispatch refusals `performAction` applies to every gated action —
 * the same verdicts, in the same order, as the relay's gate
 * (`react/commandHandlers.ts` `executeElementAction`):
 *
 * 1. Not rendered (`isRenderedForAction`) → `UB-ELEM-NOT-VISIBLE`. A
 *    click-like action reads `getClickVisibilityReason`, which runs that same
 *    render check and adds its click-only inline zero-size (`no-layout`) and
 *    -9999px (`off-screen`) reads; every other action runs the render check
 *    alone. One render check either way.
 * 2. A click-like action: `getClickRefusal` (native `disabled`,
 *    `aria-disabled`, effective `pointer-events: none` — waived for
 *    `hoverClick`).
 * 3. Every other action: native `disabled` only, and only for a verb
 *    {@link refusedWhenNativelyDisabled} names (a mutating one, or a custom
 *    action — `custom`). A hover-revealed `pointer-events: none` target must
 *    still be focusable, typeable, etc., and `aria-disabled` is an
 *    announcement, not a block.
 *
 * Both refusals are classed not-dispatched by `executeAction`, so a held
 * forced hover survives them.
 */
function assertActionable(element: HTMLElement, action: string, custom: boolean): void {
  const clickLike = CLICK_LIKE_ACTIONS.has(action);
  const visibilityReason: VisibilityReason | null = clickLike
    ? getClickVisibilityReason(element)
    : isRenderedForAction(element)
      ? null
      : 'hidden';
  if (visibilityReason) {
    throw new ElementNotVisibleError(
      `element is not visible (${visibilityReason}); ${action} was not dispatched`,
      visibilityReason
    );
  }
  if (clickLike) {
    const refusal = getClickRefusal(element, action);
    if (refusal) {
      throw new ElementDisabledError(
        `element is disabled (${refusal.reasons.join(', ')}); ${action} was not dispatched`,
        refusal.signals
      );
    }
    return;
  }
  if (!refusedWhenNativelyDisabled(action, custom)) return;
  const blockers = readInteractionBlockers(element);
  if (blockers.disabled) {
    throw new ElementDisabledError(
      `element is disabled (natively disabled); ${action} was not dispatched`,
      {
        disabled: true,
        ariaDisabled: blockers.ariaDisabled,
        nativeDisabled: true,
        pointerEvents: blockers.pointerEvents,
      }
    );
  }
}

/**
 * The action was refused by its own argument/target validation BEFORE it
 * touched the page: a verb the element has no arm for (the
 * {@link ElementKindRefusalError} subclass), malformed `sendKeys`, a missing
 * `value`, a `submit` the form's constraint validation refused, an unknown
 * verb. A plain `Error` subclass, so the failure response stays
 * `UB-ACTION-FAILED` with the same message; the type exists so `releaseAfter`
 * can tell "did not dispatch" from "dispatched and failed", and keep a held
 * forced hover for the retry instead of releasing it.
 */
export class ActionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActionValidationError';
  }
}

/**
 * The typed element-kind refusal: a built-in verb has no arm for this element
 * (`./element-arms`). `executeAction` reports it as `UB-ACTION-FAILED` with
 * `failureDetails.context.refusal: 'element-kind'` — the marker that tells
 * "this element does not take this verb" apart from a dispatched failure,
 * whatever the message says. The relay's refusal carries the same marker.
 */
export class ElementKindRefusalError extends ActionValidationError {
  readonly refusal = ELEMENT_KIND_REFUSAL;

  constructor(refusal: ElementKindRefusal) {
    super(refusal.message);
    this.name = 'ElementKindRefusalError';
  }
}

/**
 * The element doors' param gate: validate `params` against the custom
 * action's published `paramSchema` in the process-wide mode
 * (`getDefaultParamValidationMode()`; an element action carries no per-call
 * options), and throw {@link ParamGateRefusalError} when it refuses. The
 * outer catch in `executeAction` maps it to its `errorCode`; nothing was
 * dispatched.
 */
function assertParamsPassGate(
  custom: { paramSchema?: Record<string, unknown> },
  action: string,
  params: unknown,
  ownerId: string
): void {
  const gate = gateActionParams(custom.paramSchema, params, getDefaultParamValidationMode(), {
    action,
    ownerKind: 'element',
    ownerId,
  });
  if (!gate.ok) throw new ParamGateRefusalError(gate);
}

/**
 * The `failureDetails` of a param-gate refusal (`core/param-gate.ts`), shared
 * by the component path and the element paths so the two answer one shape:
 * `UB-ACTION-REJECTED` with `invalidParams`, or `UB-VALIDATION-ERROR` naming
 * the schema fault.
 */
function paramGateFailureDetails(
  refusal: ParamGateRefusal,
  ownerId: string,
  action: string,
  startTime: number
) {
  if (refusal.errorCode === 'UB-ACTION-REJECTED') {
    return buildActionFailureDetails('UB-ACTION-REJECTED', refusal.message, {
      elementId: ownerId,
      context: { action, invalidParams: refusal.invalidParams },
      invalidParams: refusal.invalidParams,
      durationMs: performance.now() - startTime,
    });
  }
  return buildActionFailureDetails('UB-VALIDATION-ERROR', refusal.message, {
    elementId: ownerId,
    context: { action, paramSchemaFault: refusal.paramSchemaFault },
    durationMs: performance.now() - startTime,
  });
}

/**
 * A scroll action that provably moved nothing: nothing scrolled and, for
 * `scrollIntoView`, the element is still not visible. Carries `code`
 * (`NO_SCROLL_EFFECT`), which {@link readHandlerErrorEnvelope} hoists onto the
 * failure response; `scrollInfo` rides in `failureDetails.context`.
 */
export class NoScrollEffectError extends ActionValidationError {
  readonly code = NO_SCROLL_EFFECT;
  readonly scrollInfo?: unknown;

  constructor(message: string, scrollInfo?: unknown) {
    super(message);
    this.name = 'NoScrollEffectError';
    this.scrollInfo = scrollInfo;
  }
}

/**
 * A `focus` whose `element.focus()` ran but left focus outside the element
 * (`core/composed-tree` `focusAndReadBack`). `executeAction` reports it as
 * `UB-ACTION-FAILED` with `failureDetails.context.reason: 'focus_not_taken'`,
 * the relay's `focus` failure carries the same reason. It is deliberately NOT
 * an `ActionValidationError`: `focus()` was dispatched, so it is not a refusal.
 */
export class FocusNotTakenError extends Error {
  readonly reason = 'focus_not_taken';

  constructor() {
    super('focus did not land on the element (focus_not_taken)');
    this.name = 'FocusNotTakenError';
  }
}

/**
 * `Error` own-properties that carry no handler-domain meaning and must never
 * be copied into the failure context. `message`/`stack` already have dedicated
 * response fields; `name`/`cause` are plumbing.
 */
const RESERVED_ERROR_FIELDS = new Set(['name', 'message', 'stack', 'cause']);

/**
 * The typed payload a custom-action handler attached to the error it threw.
 */
export interface HandlerErrorEnvelope {
  /** The handler's own machine-readable code, propagated verbatim. */
  code: string;
  /** Every other own enumerable property the handler attached. */
  fields: Record<string, unknown>;
}

/**
 * Read a typed handler-error envelope off a thrown value.
 *
 * THE DEFECT this closes: throwing is the only way a custom-action handler can
 * make `executeAction` report `success: false` (a resolved handler is a success
 * no matter what it resolved WITH), so handlers encode the machine-readable
 * reason on the thrown `Error` — `Object.assign(err, { code, terminalId,
 * exitCode })`. The outer catch used to keep `error.message` and nothing else,
 * so a dead-terminal write minted as `TERMINAL_EXITED` reached the caller as a
 * bare `UB-ACTION-FAILED` and the only remaining signal was prose.
 *
 * Returns `undefined` unless the value carries a non-empty **string** `code`,
 * which keeps ordinary `Error`s (and `DOMException`, whose `code` is a number)
 * on the historical generic shape.
 *
 * Exported because the RELAY/injected dispatch path
 * (`react/commandHandlers.ts` → `case 'executeElementAction'`) is a wholly
 * separate implementation that also invokes custom-action handlers. Two copies
 * of "how do I read a handler's typed throw?" would drift, and a driver cannot
 * pattern-match a code whose survival depends on which transport it reached.
 */
export function readHandlerErrorEnvelope(error: unknown): HandlerErrorEnvelope | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== 'string' || code.length === 0) return undefined;

  const fields: Record<string, unknown> = {};
  for (const key of Object.keys(error as Record<string, unknown>)) {
    if (key === 'code' || RESERVED_ERROR_FIELDS.has(key)) continue;
    fields[key] = (error as Record<string, unknown>)[key];
  }
  return { code, fields };
}

/**
 * Where a key edits a text field: its selection, or — for an input type with
 * no selection API (email, number), whose `selectionStart` reads `null` and
 * throws when set — the end of its value.
 */
interface FieldCaret {
  start: number;
  end: number;
  /** The field has a selection API, so the caret can be moved after the edit. */
  settable: boolean;
}

function caretOf(field: HTMLInputElement | HTMLTextAreaElement): FieldCaret {
  const start = field.selectionStart;
  const end = field.selectionEnd;
  if (start === null || end === null) {
    const atEnd = field.value.length;
    return { start: atEnd, end: atEnd, settable: false };
  }
  return { start, end, settable: true };
}

function placeCaret(
  field: HTMLInputElement | HTMLTextAreaElement,
  at: number,
  caret: FieldCaret
): void {
  if (caret.settable) field.selectionStart = field.selectionEnd = at;
}

/**
 * Whether an action target is a geometry element (a 3D entity drawn in a
 * canvas) rather than a DOM node.
 */
function isGeometryTarget(
  target: HTMLElement | GeometryRegisteredElement
): target is GeometryRegisteredElement {
  return typeof (target as Partial<GeometryRegisteredElement>).geometry === 'function';
}

/**
 * An action target's state: a geometry element's reading, else the node's
 * live state. Never a geometry element's host node read in its place.
 */
function actionTargetState(target: HTMLElement | GeometryRegisteredElement): ElementState {
  return isGeometryTarget(target) ? target.getState() : getElementState(target);
}

/**
 * Sleep for a duration
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Create a mouse event relative to an element's bounding rect
 */
function createMouseEvent(type: string, element: HTMLElement, options?: MouseAction): MouseEvent {
  const rect = element.getBoundingClientRect();
  const x = options?.position?.x ?? rect.width / 2;
  const y = options?.position?.y ?? rect.height / 2;

  // NOTE: do NOT pass `view: window` here. Newer jsdom versions (>=23) reject
  // a cross-realm `window` reference on the MouseEvent constructor with
  // "member view is not of type Window", silently failing the dispatch chain.
  // Real browsers don't need `view` for click delivery — this was a latent
  // bug masked by tests that didn't assert `success` on click responses.
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: options?.button === 'right' ? 2 : options?.button === 'middle' ? 1 : 0,
    clientX: rect.left + x,
    clientY: rect.top + y,
  });
}

/**
 * Create a pointer event relative to an element's bounding rect.
 *
 * Mirrors `createMouseEvent` so the dispatch path stays symmetric. Used for the
 * Radix-style pointer-only handler fallback: components like
 * `<Tabs.Trigger>` listen for `pointerdown`/`pointerup` rather than
 * `mousedown`/`mouseup` + `click`, and a click sequence without pointer events
 * silently no-ops on them.
 *
 * In environments without a global `PointerEvent` constructor (older jsdom
 * versions), falls back to a `MouseEvent` of the same type — pointer-only
 * handlers won't fire there, but neither will they crash, which preserves the
 * existing test surface.
 */
function createPointerEvent(type: string, element: HTMLElement, options?: MouseAction): Event {
  const rect = element.getBoundingClientRect();
  const x = options?.position?.x ?? rect.width / 2;
  const y = options?.position?.y ?? rect.height / 2;
  const button = options?.button === 'right' ? 2 : options?.button === 'middle' ? 1 : 0;
  // `buttons` mask: 1=primary, 2=right, 4=middle. For "down" events the
  // pressed button is set; for "up" events it's cleared. We mirror Playwright
  // and keep it simple: down = button mask, up/other = 0.
  const downBit = button === 2 ? 2 : button === 1 ? 4 : 1;
  const buttons = type === 'pointerdown' ? downBit : 0;

  if (typeof PointerEvent === 'function') {
    // NOTE: do NOT pass `view: window` here. jsdom's PointerEvent constructor
    // is stricter than its MouseEvent counterpart and rejects the cross-realm
    // `window` reference with "member view is not of type Window". Native
    // browsers don't need it for the event to dispatch correctly.
    return new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      button,
      buttons,
      clientX: rect.left + x,
      clientY: rect.top + y,
      pointerType: 'mouse',
      isPrimary: true,
    });
  }
  // Fallback: synthesize as a MouseEvent so environments without
  // PointerEvent at least don't throw. Radix-style pointer handlers won't
  // fire here, but the chain remains idempotent.
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button,
    clientX: rect.left + x,
    clientY: rect.top + y,
  });
}

/**
 * Resolve the nearest hover-revealing ancestor of a control so a `hoverClick`
 * can activate the CSS rule that flips the control interactive.
 *
 * Strategy, in priority order:
 *   1. The nearest ancestor that carries the Tailwind `group` marker class
 *      (`group`, `group/<name>`) — `group-hover:` utilities are scoped to it.
 *      This is exactly the `ZoneHoverActions` pattern.
 *   2. Otherwise the nearest ancestor whose own computed style declares
 *      `pointer-events: none` (a hover-gated container that re-enables itself
 *      on `:hover`), which is the non-Tailwind equivalent.
 *
 * Walks at most `MAX_HOVER_ANCESTOR_DEPTH` levels so a deeply-nested control
 * never triggers an unbounded climb. Returns `null` when no hoverable
 * container is found (the target is then hovered directly, which still
 * activates a `:hover` rule on the element itself).
 */
const MAX_HOVER_ANCESTOR_DEPTH = 12;

export function findHoverableAncestor(element: HTMLElement): HTMLElement | null {
  let pointerNoneCandidate: HTMLElement | null = null;
  let current = element.parentElement;
  let depth = 0;

  while (current && depth < MAX_HOVER_ANCESTOR_DEPTH) {
    // Tailwind `group` / `group/<name>` marker — the highest-signal match.
    const cls = current.classList;
    for (const token of cls) {
      if (token === 'group' || token.startsWith('group/')) {
        return current;
      }
    }

    // Remember the first pointer-events:none ancestor as a fallback.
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
 * Fire the hover-enter event quartet on a single element. Pointer events are
 * dispatched alongside their mouse counterparts so both pointer-only
 * (`onPointerEnter`) and mouse-only (`onMouseEnter`) JS handlers react.
 * `pointerenter`/`mouseenter` do not bubble; `pointerover`/`mouseover` do —
 * dispatching both covers handlers attached either way. These events never
 * set the CSS `:hover` flag; `forced-hover.ts` does that half.
 *
 * Exported so the React IPC command-handler path
 * (`react/commandHandlers.ts`) reuses the exact hover synthesis the HTTP
 * action-executor path uses for `hover`/`hoverClick`, instead of duplicating it.
 */
export function dispatchHoverEnter(element: HTMLElement): void {
  element.dispatchEvent(createPointerEvent('pointerover', element));
  element.dispatchEvent(createMouseEvent('mouseover', element));
  element.dispatchEvent(createPointerEvent('pointerenter', element));
  element.dispatchEvent(createMouseEvent('mouseenter', element));
}

/**
 * The JS half of a hover: enter events on the nearest hoverable ancestor, then
 * on the target — the natural pointer-enter order. Exported so the relay path
 * (`react/commandHandlers.ts`) sends exactly what the executor sends.
 */
export function dispatchHoverEnterChain(element: HTMLElement): void {
  const ancestor = findHoverableAncestor(element);
  if (ancestor && ancestor !== element) {
    dispatchHoverEnter(ancestor);
  }
  dispatchHoverEnter(element);
}

/**
 * Resolve after the next animation frame so a hover-driven style/layout
 * recomputation is applied before the subsequent action. Falls back to a 0ms
 * timeout where `requestAnimationFrame` is unavailable (jsdom / SSR).
 */
export function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * Actions that mutate the element's user-visible state (input value, checked,
 * selected option, etc.). After one of these runs we push every state field
 * that could plausibly have changed into the registry overlay so reads after
 * the action match what the user would see.
 */
const MUTATION_ACTIONS = new Set<string>([
  'type',
  'sendKeys',
  'clear',
  'setValue',
  'select',
  'check',
  'uncheck',
  'toggle',
  'submit',
  'reset',
  'autocomplete',
]);

/**
 * Actions that only change focus/hover state without mutating values. After
 * these we refresh the focus-related fields but explicitly NOT `value` or
 * `checked`, so a prior `type` overlay isn't clobbered by a subsequent
 * `focus`.
 */
const STATE_ACTIONS = new Set<string>(['focus', 'blur']);

/**
 * Decide which subset of the freshly-computed post-action `ElementState`
 * should be pushed into the registry overlay for an action. Returns
 * `undefined` for actions that should not refresh anything (click, hover,
 * scroll, drag — these don't have a deterministic post-action state slot
 * the registry needs to cache; live DOM reads stay authoritative).
 */
function pickRefreshFields(action: string, state: ElementState): Partial<ElementState> | undefined {
  if (MUTATION_ACTIONS.has(action)) {
    // Full overlay — every field the action could have written.
    const updates: Partial<ElementState> = {
      visible: state.visible,
      enabled: state.enabled,
      focused: state.focused,
    };
    if (state.value !== undefined) updates.value = state.value;
    if (state.checked !== undefined) updates.checked = state.checked;
    if (state.selectedOptions !== undefined) updates.selectedOptions = state.selectedOptions;
    if (state.availableOptions !== undefined) updates.availableOptions = state.availableOptions;
    if (state.textContent !== undefined) updates.textContent = state.textContent;
    if (state.ariaChecked !== undefined) updates.ariaChecked = state.ariaChecked;
    if (state.ariaPressed !== undefined) updates.ariaPressed = state.ariaPressed;
    if (state.ariaExpanded !== undefined) updates.ariaExpanded = state.ariaExpanded;
    if (state.ariaSelected !== undefined) updates.ariaSelected = state.ariaSelected;
    if (state.validationState !== undefined) updates.validationState = state.validationState;
    return updates;
  }
  if (STATE_ACTIONS.has(action)) {
    // Focus-only refresh — explicitly skip value/checked so we don't blow
    // away a prior mutation overlay.
    return { focused: state.focused };
  }
  return undefined;
}

/**
 * Default action executor implementation
 */
export class DefaultActionExecutor implements ActionExecutor {
  private idleDetector?: CompositeIdleDetector;
  private impactAssessor?: ErrorImpactAssessor;
  /**
   * Cache of DOM elements found during discover/find that aren't in the
   * registry.  Keyed by the deterministic ID returned to the caller so that
   * a subsequent executeAction(id, …) can resolve the same element.
   * Cleared at the start of each find() call so stale references don't
   * accumulate.
   */
  private discoveryCache = new Map<string, HTMLElement>();
  private maxDiscoveryCacheSize: number;

  // ---- D3 effect calculus (opt-in; default off = zero hot-path cost) ----
  /** When true, actions with a resolvable signature run a predict-then-verify
   *  cycle and attach `effectVerification` to the response. Off by default so
   *  existing action behaviour is byte-identical. */
  private effectVerificationEnabled: boolean;
  /** Signature registry resolving an EffectSignature per (action, element). */
  private signatureRegistry: SignatureLookup;
  /** Lazily built — only constructed when verification first runs. */
  private effectVerifier?: EffectVerifier;
  /** The verifier's clock and settle, when injected (tests); else real time. */
  private effectTiming?: Pick<EffectVerifierDeps, 'now' | 'settle'>;
  /** Lazily built — converts a ControlSnapshot into a SemanticSnapshot. */
  private snapshotManager?: SemanticSnapshotManager;

  constructor(
    private registry: UIBridgeRegistry,
    private consoleCapture?: BrowserEventCapture,
    options?: {
      maxDiscoveryCacheSize?: number;
      /** Enable D3 effect-calculus verification (default false). */
      enableEffectVerification?: boolean;
      /** Override the signature registry (default: the Phase 1 defaults). */
      signatureRegistry?: SignatureLookup;
      /**
       * Override the effect verifier's clock and settle (default: `Date.now`
       * and a real `sleep`). A seam so a test can drive a slow action through
       * `executeAction` on a pinned clock; the snapshot capture stays the
       * executor's own.
       *
       * @internal Test seam only — not part of the public API.
       */
      effectTiming?: Pick<EffectVerifierDeps, 'now' | 'settle'>;
    }
  ) {
    this.effectTiming = options?.effectTiming;
    this.maxDiscoveryCacheSize = options?.maxDiscoveryCacheSize ?? 500;
    this.effectVerificationEnabled = options?.enableEffectVerification ?? false;
    this.signatureRegistry =
      options?.signatureRegistry ??
      // Phase 5: give the default registry a component-action arm by telling
      // it where declared signatures live. Injected as a closure rather than
      // by importing the registry, so `control/effect-signatures` keeps
      // depending on `core`'s TYPES and never on a live registry instance.
      createDefaultSignatureRegistry({
        declaredComponentSignature: (componentId, actionId) =>
          this.registry.getComponent(componentId)?.actions.find((a) => a.id === actionId)
            ?.signature,
      });
    // Initialize impact assessor if we're in a browser environment
    if (typeof document !== 'undefined') {
      this.impactAssessor = new ErrorImpactAssessor({
        captureUIState: () => this.captureUIStateSnapshot(),
      });
    }
  }

  /**
   * Toggle D3 effect-calculus verification at runtime. When enabled, any action
   * whose `(action, element)` resolves an {@link EffectSignature} runs a
   * predict-then-verify cycle and returns `effectVerification` on its response.
   */
  setEffectVerificationEnabled(enabled: boolean): void {
    this.effectVerificationEnabled = enabled;
  }

  /**
   * Lazily build the {@link EffectVerifier}. Its snapshot dependency reuses the
   * executor's existing `getSnapshot()` (ControlSnapshot) and the semantic
   * snapshot manager — no parallel capture pipeline. Capture is whole-page;
   * scope is applied by `computeVerification`, not at capture.
   */
  private getEffectVerifier(): EffectVerifier {
    if (!this.effectVerifier) {
      this.effectVerifier = new EffectVerifier({
        captureSnapshot: () => this.captureSemanticSnapshot(),
        settle: this.effectTiming?.settle ?? ((ms: number) => sleep(ms)),
        now: this.effectTiming?.now,
      });
    }
    return this.effectVerifier;
  }

  /**
   * Capture the semantic snapshot the calculus predicts and verifies against.
   *
   * Extracted from {@link getEffectVerifier}'s dependency bag (Phase 6) so the
   * predict route captures through the SAME path verification does. A second
   * capture pipeline would mean a prediction made against a differently shaped
   * world than the one it is later checked against — the difference would then
   * surface as a bogus verification outcome and be blamed on the signature.
   *
   * Read-only: `getSnapshot()` re-derives labels off the live DOM and reads the
   * registry; nothing here mutates registry state, opens a settle window or
   * touches the effect store.
   *
   * Whole-page: scope is applied by `computeVerification`, not at capture.
   */
  private async captureSemanticSnapshot(): Promise<SemanticSnapshot> {
    const control = await this.getSnapshot();
    // Uncapped: the snapshot's 500-element default is a display limit, and an
    // element past it would be invisible to the containment check.
    if (!this.snapshotManager) {
      this.snapshotManager = createSnapshotManager({ maxElements: Infinity });
    }
    return this.snapshotManager.createSnapshot(control);
  }

  /**
   * Set the idle detector for waitAfter support on actions.
   */
  setIdleDetector(detector: CompositeIdleDetector): void {
    this.idleDetector = detector;
  }

  /**
   * Evict oldest entries from the discovery cache when it exceeds the size limit.
   * Map iterates in insertion order, so the first entries are the oldest.
   */
  private evictDiscoveryCache(): void {
    if (this.discoveryCache.size <= this.maxDiscoveryCacheSize) return;
    const excess = this.discoveryCache.size - this.maxDiscoveryCacheSize;
    const iter = this.discoveryCache.keys();
    for (let i = 0; i < excess; i++) {
      const key = iter.next().value;
      if (key !== undefined) this.discoveryCache.delete(key);
    }
  }

  /**
   * Capture a lightweight UI state snapshot for error impact assessment.
   */
  private captureUIStateSnapshot(): UIStateSnapshot {
    const allElements = this.registry.getAllElements() as Array<{
      id: string;
      element?: HTMLElement;
    }>;

    const elementIds = new Set<string>();
    const disabledIds = new Set<string>();
    const errorBoundaryElements = new Set<string>();

    for (const el of allElements) {
      elementIds.add(el.id);
      // A geometry element's `element` is its shared host: the host's
      // disabled / alert state is not the entity's.
      if (el.element && !isGeometryElement(el as RegisteredElement)) {
        if (isDisabled(el.element)) {
          disabledIds.add(el.id);
        }
        // Detect error boundary fallback patterns
        if (
          hasExplicitAriaRole(el.element, 'alert') ||
          el.element.dataset.errorBoundary !== undefined ||
          el.element.classList.contains('error-boundary')
        ) {
          errorBoundaryElements.add(el.id);
        }
      }
    }

    return {
      elementIds,
      disabledIds,
      errorBoundaryElements,
      url: typeof window !== 'undefined' ? window.location.href : '',
      timestamp: Date.now(),
    };
  }

  /**
   * Decide whether a caller-cited snapshot id still describes this UI.
   *
   * A thin adapter over {@link evaluateSnapshotFreshness}, which holds the
   * whole rulebook — the two cheap arms, the three-valued verdict, and why
   * "cannot judge" must never render as "fresh". The evaluation is shared
   * rather than reimplemented because this SDK has a SECOND action path (the
   * injected/relay `executeElementAction` in `react/commandHandlers.ts`, a
   * separate DOM implementation that never touches this executor), and a
   * freshness gate that answers differently depending on which transport the
   * caller reached is worse than one that does not exist.
   */
  private checkSnapshotFreshness(citedSnapshotId: string): SnapshotFreshness {
    return evaluateSnapshotFreshness(citedSnapshotId, {
      liveMountFold: this.registry.computeLiveMountFold?.(),
      lastSnapshotIdentity: this.registry.getLastSnapshotIdentity?.(),
    });
  }

  /**
   * The live node an unregistered id names, in `executeAction`'s resolution
   * order past the registry: the DOM by identifier, then the discovery cache
   * (a `find()` / `discover()` row). `executeAction` tries the CTR between the
   * two; this skips it, because the unknown-verb gate that calls it lets a CTR
   * id carrying a verb through untouched, and resolving one here would
   * self-heal its selectors (`resolveInDOM`) for a refusal. `undefined` when
   * neither holds a connected node.
   */
  private resolveUnregisteredNode(elementId: string): HTMLElement | undefined {
    const byIdentifier = findElementByIdentifier(elementId);
    if (byIdentifier) return byIdentifier;
    const cached = this.discoveryCache.get(elementId);
    return cached?.isConnected ? cached : undefined;
  }

  /**
   * The node an element action on `elementId` would act on, resolved by the
   * SAME chain {@link executeAction} uses — a connected registry node, else a
   * node found by identifier, else the Central Target Registry, else this
   * executor's discovery cache, else (for `scroll`) a page sentinel — but as a
   * read-only PROBE: the CTR is walked with `probeInDOM` (no selector
   * promote/demote, no resolution cache or timestamp writes, no
   * `ctr:resolution-*` events) and a stale discovery-cache entry is left in
   * place. `null` when nothing resolves.
   *
   * For a caller asking "would the next click land" (the server
   * wait-for-element `clickable` condition, polled every 100 ms), which must
   * not change the state it observes the way an acting resolution does.
   */
  probeActionTarget(elementId: string): HTMLElement | null {
    return this.resolveActionTarget(elementId, { probe: true });
  }

  /**
   * The shared resolution chain behind {@link executeAction} (acting: the CTR
   * self-heals and a stale discovery-cache entry is dropped) and
   * {@link probeActionTarget} (`probe: true`: nothing is mutated or emitted).
   * `onHit` is called for each strategy that produced a node (the first is the
   * one returned); with `wantAlternates` every later arm is probed too, for the
   * response's resolution alternates.
   */
  private resolveActionTarget(
    elementId: string,
    options: {
      wantAlternates?: boolean;
      action?: string;
      onHit?: (strategy: ElementResolutionStrategy) => void;
      probe?: boolean;
    } = {}
  ): HTMLElement | null {
    const wantAlternates = options.wantAlternates === true;
    const probe = options.probe === true;
    const recordHit = (strategy: ElementResolutionStrategy): void => options.onHit?.(strategy);
    let element: HTMLElement | null = null;

    const registered = this.registry.getElement(elementId);
    // A geometry element has no node to act on: its `element` is the host
    // canvas every entity of its scene shares, so resolving to it would act
    // on the canvas. The chain stops with no node (the later arms could only
    // find some OTHER node under this id); `executeAction` dispatches a
    // geometry element through its own arm instead.
    if (isGeometryElement(registered)) return null;
    // Verify element is still in the live DOM (React re-renders can detach elements)
    if (registered?.element && registered.element.isConnected) {
      element = registered.element;
      recordHit('registry-id');
    }

    // If not registered or detached, try to find by identifier
    if (!element || wantAlternates) {
      const byIdentifier = findElementByIdentifier(elementId);
      if (byIdentifier) {
        element = element ?? byIdentifier;
        recordHit('element-identifier');
      }
    }

    // Try CTR (Central Target Registry) — resolves logical names to DOM
    // elements via self-healing selector fallback chains.
    //
    // The alternates probe deliberately goes through `probeInDOM` instead:
    // `resolveInDOM` self-heals (promotes/demotes selectors, writes the cache,
    // emits resolution events), which is right when the caller is about to act
    // on the result and wrong for a diagnostic probe.
    if (!element) {
      const ctr = getGlobalCtr();
      if (ctr.has(elementId)) {
        if (probe) {
          const probed = ctr.probeInDOM(elementId);
          if (probed) {
            element = probed;
            recordHit('ctr-selector');
          }
        } else {
          const result = ctr.resolveInDOM(elementId);
          if (result.resolved && result.element) {
            element = result.element;
            recordHit('ctr-selector');
          }
        }
      }
    } else if (wantAlternates) {
      const ctr = getGlobalCtr();
      if (ctr.has(elementId) && ctr.probeInDOM(elementId)) {
        recordHit('ctr-selector');
      }
    }

    // If still not found, check the discovery cache (elements found via
    // find()/discover() that weren't in the registry)
    const cached = this.discoveryCache.get(elementId);
    if (cached && cached.isConnected) {
      if (element === null || wantAlternates) {
        element = element ?? cached;
        recordHit('discovery-cache');
      }
    } else if (cached && element === null && !probe) {
      // Clean up stale entry (an acting resolution only; a probe mutates nothing)
      this.discoveryCache.delete(elementId);
    }

    // Resolve page-level sentinel IDs for scroll actions: "document", "body"
    // and "window" name the page scroll container directly, without a
    // registered element — only when nothing above resolved the id, the
    // precedence every sentinel site applies (core/page-sentinel.ts).
    if (!element && options.action === 'scroll') {
      const page = resolvePageSentinel(elementId, 'scroll');
      if (page) {
        element = page;
        recordHit('page-sentinel');
      }
    }
    return element;
  }

  /**
   * Execute an action on an element
   */
  async executeAction(
    elementId: string,
    request: ControlActionRequest
  ): Promise<ControlActionResponse> {
    const startTime = performance.now();
    let waitDurationMs = 0;
    // Declared out here so the failure arm can report it as well: a click that
    // threw on a `weak` semantic-path match is precisely when the caller wants
    // to know the match was weak.
    let elementResolution: ElementResolution | undefined;
    // A held forced hover released by this action's dispatch — reported on the
    // failure response too, not only on success.
    let heldRelease: ForcedHoverActionReport['released'];
    // Echoed on every response below. See `validRequestId`.
    const requestId = validRequestId(request);

    // Validate action name early — check built-in actions first. `request` is
    // wire input: a batch step with no `action` object reaches here as
    // `undefined`, and must be refused like any unknown verb, not crash the batch.
    const wireAction: unknown = (request as ControlActionRequest | undefined)?.action;
    const hasVerb = typeof wireAction === 'string';
    const actionName = hasVerb ? wireAction : '';
    if (!SUPPORTED_ACTIONS.has(actionName)) {
      // Check if it could be a custom action (we'll verify on the element later).
      // Skip this check for CTR logical names since the element isn't resolved yet.
      const registered = this.registry.getElement(elementId);
      const isCtrTarget = !registered && getGlobalCtr().has(elementId);
      // A CTR target may go on to resolve, but only with a verb to run on it.
      const ctrPassesThrough = isCtrTarget && hasVerb;
      // An id the registry does not hold may still name a node `find()` /
      // `discover()` scanned (the discovery cache) or one the DOM resolves —
      // and that node may itself be registered under ANOTHER id. Its own
      // registration decides, as it does once `performAction` resolves it:
      // its declared verbs and custom actions, not a re-inference.
      const scanned =
        registered || ctrPassesThrough ? undefined : this.resolveUnregisteredNode(elementId);
      const scannedOwner = scanned ? this.registry.findByDOMElement(scanned) : undefined;
      const owner = registered ?? scannedOwner;
      if (!owner?.customActions?.[actionName] && !ctrPassesThrough) {
        // The refusal lists THAT node's verbs — its registration's, else as its
        // scanned row advertised them — not the global list, which suggested
        // `sendKeys` for `press` on a scanned button.
        const hint = unknownActionHintFor(
          hasVerb ? actionName : wireAction,
          registered?.id ?? (scanned ? elementId : undefined),
          owner,
          owner?.actions ?? (scanned ? inferActions(inferElementType(scanned), scanned) : []),
          owner?.type ?? (scanned ? inferElementType(scanned) : undefined)
        );
        const message = hint.message;
        return {
          success: false,
          error: message,
          failureDetails: buildActionFailureDetails('UB-UNSUPPORTED-ACTION', message, {
            elementId,
            context: { action: actionName, ...unknownActionContext(hint) },
            durationMs: performance.now() - startTime,
          }),
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
          requestId,
        };
      }
    }

    // Opt-in stale-snapshot precondition. Runs BEFORE anything is resolved or
    // executed, because the question it answers is about the caller's
    // reasoning, not about the target: an element that resolves perfectly well
    // can still be the wrong element. Omitting `fromSnapshotId` skips this
    // entirely and preserves the pre-plan behaviour exactly.
    let snapshotFreshness: SnapshotFreshness | undefined;
    if (request.fromSnapshotId !== undefined) {
      const freshness = this.checkSnapshotFreshness(request.fromSnapshotId);
      // Reported on EVERY response that opted in, not just the refusals. A
      // caller that asked for a freshness check and got `success: true` needs
      // to see whether the check actually ran — see `checkSnapshotFreshness`.
      snapshotFreshness = freshness;
      if (freshness.verdict === 'superseded') {
        const message = supersededSnapshotMessage(freshness, elementId);
        const details = buildActionFailureDetails('UB-STALE-ELEMENT', message, {
          elementId,
          staleReason: 'snapshot-superseded',
          context: {
            citedSnapshotId: request.fromSnapshotId,
            supersededBy: freshness.supersededBy,
            currentSnapshotId: this.registry.getLastSnapshotIdentity?.()?.snapshotId,
          },
          durationMs: performance.now() - startTime,
        });
        // The shared `UB-STALE-ELEMENT` catalog entry recommends re-FINDING the
        // element. That is the right advice for the other three staleReasons
        // (`unmounted`/`rerendered`/`detached` all mean the element is gone) and
        // the WRONG advice here — re-finding the same id would succeed and click
        // the wrong thing. So the re-snapshot recovery is prepended at this emit
        // site rather than bolted onto a catalog entry three other reasons share.
        details.suggestedActions = [
          {
            suggestion: 'Take a fresh snapshot and re-resolve the target from it',
            command: 'snapshot',
            confidence: 0.95,
            retryable: true,
            priority: 0,
          },
          ...details.suggestedActions,
        ];
        return {
          success: false,
          error: message,
          failureDetails: details,
          snapshotFreshness: freshness,
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
          requestId,
        };
      }
    }

    try {
      // Find the element. Every arm records WHICH strategy produced it, so the
      // response can say what the match is worth — an exact registry hit and a
      // discovery-cache node used to be indistinguishable to the caller. See
      // `core/resolution-score.ts`; the scores are ordinal class labels, not
      // calibrated probabilities.
      const wantAlternates = request.includeResolutionAlternates === true;
      const hits: ElementResolutionCandidate[] = [];
      // The registration (connected or not) still feeds the action itself and
      // the effect signature below.
      const registered = this.registry.getElement(elementId);
      // Set when the id resolved as a page sentinel ("document" / "body" /
      // "window" → `<html>`): a `scroll` on it is exempt from the dispatch
      // gate in `performAction`. That arm runs only when nothing else
      // resolved the id, so it is always the arm that produced `element`.
      let pageSentinel = false;
      // A geometry element (a 3D entity drawn in a canvas) is its own target:
      // resolved by registry id to ITSELF, never to the host node it shares.
      // `resolveActionTarget` answers no node for one, so the registry-id hit
      // below is its only resolution. Its state comes from its reading and
      // only its custom actions dispatch (`performGeometryAction`).
      const geometry = isGeometryElement(registered) ? registered : undefined;
      const element = this.resolveActionTarget(elementId, {
        wantAlternates,
        action: request.action,
        onHit: (strategy) => {
          if (strategy === 'page-sentinel') pageSentinel = true;
          hits.push(scoreResolution(strategy, elementId));
        },
      });
      if (geometry) hits.push(scoreResolution('registry-id', elementId));
      const target: HTMLElement | GeometryRegisteredElement | null = geometry ?? element;

      // First hit wins, exactly as before — `hits[0]` is the arm that actually
      // produced `element`. Later entries exist only when the caller asked for
      // alternates.
      elementResolution = hits[0]
        ? buildElementResolution(hits[0], wantAlternates ? hits.slice(1) : undefined)
        : undefined;

      if (!target) {
        // Build diagnostic hint for AI consumers
        const wasRegistered = this.registry.getElement(elementId);
        const wasInCache = this.discoveryCache.has(elementId);
        let hint: string;
        // When the element *was* known to us but is gone, this is a stale
        // reference rather than a never-existed miss — report it as
        // UB-STALE-ELEMENT with the matching `staleReason` discriminator so
        // the runner can re-find instead of re-describing.
        let errorCode: import('../diagnostics').UiBridgeErrorCode = 'UB-ELEM-NOT-FOUND';
        let staleReason: 'unmounted' | 'rerendered' | 'detached' | undefined;
        if (wasRegistered && !wasRegistered.element?.isConnected) {
          hint = `Element '${elementId}' was registered but is no longer in the DOM (component may have unmounted). Try re-discovering with find() or navigate to the page containing this element.`;
          errorCode = 'UB-STALE-ELEMENT';
          staleReason = 'unmounted';
        } else if (wasInCache) {
          hint = `Element '${elementId}' was previously discovered but its DOM node was detached. Run find() again to get a fresh reference.`;
          errorCode = 'UB-STALE-ELEMENT';
          staleReason = 'detached';
        } else {
          hint = `Element '${elementId}' was never registered or discovered. Check the ID is correct, ensure the page containing it is mounted, or use find()/discover() to locate it first.`;
        }
        const message = `Element not found: ${elementId}. ${hint}`;
        return {
          success: false,
          error: message,
          failureDetails: buildActionFailureDetails(errorCode, message, {
            elementId,
            staleReason,
            durationMs: performance.now() - startTime,
          }),
          snapshotFreshness,
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
          requestId,
        };
      }

      // Wait for conditions if specified
      if (request.waitOptions) {
        const waitResult = await this.waitForState(
          () => actionTargetState(target),
          request.waitOptions
        );
        waitDurationMs = waitResult.waitedMs;
        if (!waitResult.met) {
          const message = waitResult.error || 'Wait condition not met';
          // Describe the awaited condition for the discriminator + template.
          const wo = request.waitOptions;
          const conds: string[] = [];
          if (wo.visible) conds.push('visible');
          if (wo.enabled) conds.push('enabled');
          if (wo.focused) conds.push('focused');
          if (wo.state) {
            for (const [k, v] of Object.entries(wo.state)) {
              conds.push(`${k}=${String(v)}`);
            }
          }
          const waitCondition = conds.length > 0 ? conds.join(', ') : 'element condition';
          const roundedWait = Math.round(waitDurationMs);
          return {
            success: false,
            error: message,
            // The state the last poll read — the canonical reading, so a caller
            // sees WHY the wait failed (`visibilityReason: 'occluded'`, …)
            // rather than only that it did.
            elementState: waitResult.state,
            failureDetails: buildActionFailureDetails('UB-ACTION-TIMEOUT', message, {
              elementId,
              waitCondition,
              waitTimedOutAfterMs: roundedWait,
              timeoutType: 'computation',
              timeoutMs: wo.timeout,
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
            waitDurationMs,
          };
        }
      }

      // Capture browser events snapshot BEFORE the action (for diff)
      const actionStartTime = Date.now();
      const eventsBefore = this.consoleCapture ? this.consoleCapture.getRecent(100) : [];
      const fingerprintsBefore = new Set(eventsBefore.map(computeFingerprint));

      // Capture UI state before action for impact assessment
      this.impactAssessor?.captureBeforeState();

      // Execute the action.
      // For drag, accept params from either request.params or the request root (flat format).
      // Other actions already use flat params at the root, so drag should be consistent.
      let actionParams = request.params;
      if (request.action === 'drag') {
        const req = request as unknown as Record<string, unknown>;
        const dragRootFields: Record<string, unknown> = {};
        for (const key of [
          'targetPosition',
          'target',
          'targetOffset',
          'sourceOffset',
          'steps',
          'holdDelay',
          'releaseDelay',
          'html5',
        ]) {
          if (req[key] !== undefined) {
            dragRootFields[key] = req[key];
          }
        }
        if (Object.keys(dragRootFields).length > 0) {
          actionParams = { ...dragRootFields, ...request.params };
        }
      }
      // D3 effect calculus: when enabled AND a signature resolves for this
      // (action, element), wrap the execution in a predict-then-verify cycle.
      // Default-off and signature-gated, so the common path is unchanged. The
      // verifier never throws on a bad prediction (the outcome is data); only a
      // genuine action failure propagates to the catch below.
      let result: unknown;
      let effectVerification: EffectVerification | undefined;
      let forcedHover: ForcedHoverActionReport | undefined;
      // Set the moment dispatch is actually entered: an effect verifier that
      // throws in its own pre-observation never reached the page, and must not
      // release a held hover.
      let reachedDispatch = false;
      const dispatch = (): Promise<unknown> => {
        reachedDispatch = true;
        return isGeometryTarget(target)
          ? this.performGeometryAction(target, request.action, actionParams)
          : this.performAction(target, request.action, actionParams, registered, {
              pageSentinel,
            });
      };
      // Verify when the executor-wide flag is on OR the caller opted in for this
      // single request via `verifyEffect: true`. The per-request override lets a
      // consumer (e.g. the runner's `effect_check` step) request a verified
      // outcome without flipping a server-wide switch.
      const wantEffectVerification =
        this.effectVerificationEnabled || request.verifyEffect === true;
      const signature = wantEffectVerification
        ? this.signatureRegistry.resolve(
            request.action,
            { id: elementId, reveals: registered?.reveals },
            actionParams as Record<string, unknown> | undefined
          )
        : undefined;
      // A write-class action that reached dispatch releases a held forced
      // hover once it — and, when one runs, the effect verifier's
      // post-observation — has finished (sub-decision 6 of plan
      // 2026-10-22-ui-bridge-hover-forces-the-css-hover-state): `hover` header
      // → `click` revealed button succeeds, then the page is back at rest.
      // Releasing inside the verifier's window would let the un-hover show up
      // as an effect of the click. Everything that returned above (resolution,
      // freshness, wait) never dispatched, and a click/visibility REFUSAL thrown
      // by the gate in `performAction` did not dispatch either — both keep the
      // hold, because the runner retries exactly those.
      await releaseAfter(
        request.action,
        async () => {
          if (signature) {
            const effectParams: ActionParams = {
              action: request.action,
              elementId,
              params: actionParams as Record<string, unknown> | undefined,
              requestId,
            };
            const verified = await this.getEffectVerifier().verifyAction(
              effectParams,
              signature,
              dispatch
            );
            result = verified.result;
            effectVerification = verified.verification;
            // Phase 2: record the verified cycle into the process-global effect
            // store so the read-only `GET /effects/recent` endpoint can surface it.
            getGlobalEffectStore().record({
              requestId,
              action: request.action,
              elementId,
              outcome: effectVerification.outcome,
              cause: effectVerification.cause,
              verification: effectVerification,
              timestamp: Date.now(),
            });
          } else {
            result = await dispatch();
          }
        },
        {
          onRelease: (report) => {
            heldRelease = report;
          },
          dispatched: () => reachedDispatch,
          notDispatched: (err) =>
            err instanceof ElementDisabledError ||
            err instanceof ElementNotVisibleError ||
            err instanceof ActionValidationError ||
            // A param-gate refusal: the handler never ran.
            err instanceof ParamGateRefusalError ||
            // An unknown verb is refused, not dispatched. Defensive today:
            // only a write-class verb releases, and every write-class verb
            // has a `performAction` arm, so none reaches this throw.
            err instanceof UnknownActionError,
        }
      );
      // `hover` / `hoverClick` / `unhover` return their forced-hover report as
      // the dispatch result; it is lifted to the response's own field.
      if (isForcedHoverResult(request.action, result)) {
        forcedHover = { ...result.forcedHover };
        result = undefined;
      }
      if (heldRelease) forcedHover = { ...forcedHover, released: heldRelease };

      // Visual click feedback — show a brief highlight at the action location
      // for observability during automation (TuriX-CUA inspired pattern)
      try {
        const { showElementHighlight, HIGHLIGHT_COLORS } = await import('../debug/click-highlight');
        const highlightAction = request.action as keyof typeof HIGHLIGHT_COLORS;
        const color = HIGHLIGHT_COLORS[highlightAction] ?? HIGHLIGHT_COLORS.click;
        // A geometry element has no node to outline; its host is not it.
        if (!isGeometryTarget(target)) showElementHighlight(target, { color, duration: 600 });
      } catch {
        // Non-fatal — highlight is purely visual feedback
      }

      // Brief wait to catch immediate async errors (promise rejections from click handlers)
      let consoleErrors: CapturedError[] | undefined;
      let browserEvents: ActionBrowserEvent[] | undefined;
      let errorDiff: ActionErrorDiff | undefined;
      let errorImpact: import('../debug/error-impact').ErrorImpact | undefined;
      if (this.consoleCapture) {
        await sleep(50);

        // Legacy: console errors only (backward compat)
        const errors = this.consoleCapture.getConsoleSince(actionStartTime);
        if (errors.length > 0) consoleErrors = errors;

        // Enhanced: all browser events since action, enriched
        const allEventsSince = this.consoleCapture.getSince(actionStartTime);
        if (allEventsSince.length > 0) {
          // Filter out noise, enrich with severity/fingerprint/source
          const significantEvents = filterBySeverity(allEventsSince, 'warning');
          if (significantEvents.length > 0) {
            browserEvents = enrichEvents(significantEvents);
          }
        }

        // Compute error diff: what changed because of this action
        const eventsAfter = this.consoleCapture.getRecent(100);
        errorDiff = computeActionErrorDiff(fingerprintsBefore, eventsBefore, eventsAfter);

        // Assess error impact on UI state if significant errors occurred
        if (this.impactAssessor && errorDiff && errorDiff.newErrors.length > 0) {
          // Use the most significant new error for impact assessment
          const topNewError = errorDiff.newErrors[0];
          errorImpact = this.impactAssessor.assessImpact(topNewError.event);
        }
      }

      // Wait for idle after action if requested
      let idleWaitMs: number | undefined;
      if (request.waitAfter && this.idleDetector) {
        const idleWaitStart = performance.now();
        const waitTimeout = request.waitAfterTimeout ?? 10000;
        const waitMinStable = request.waitAfterMinStable ?? 300;

        try {
          await this.waitAfterAction(request.waitAfter, waitTimeout, waitMinStable);
        } catch {
          // Idle wait timeout is non-fatal — the action itself succeeded
        }
        idleWaitMs = performance.now() - idleWaitStart;
      }

      const elementState = actionTargetState(target);

      // B1+M2: Push the freshly-computed post-action state into the registry
      // so subsequent `/control/element/:id` and `/control/snapshot` reads
      // reflect the mutation (input value, checked, focus, ...) even when
      // React detaches/re-creates the DOM node between the action and the
      // next read. Only refreshes if `elementId` resolves to a registered
      // entry — find()/discover()-cached IDs won't have one and that's fine.
      try {
        // Never for a geometry element: its state is read live from its
        // reader, and an overlay pinned from this read would mask the next.
        const refreshUpdates = geometry ? null : pickRefreshFields(request.action, elementState);
        if (refreshUpdates && this.registry.refreshElement) {
          this.registry.refreshElement(elementId, refreshUpdates);
        }
      } catch {
        // Refresh is best-effort observability — never let it sink an
        // otherwise-successful action.
      }

      return {
        success: true,
        elementState,
        result,
        consoleErrors,
        browserEvents,
        errorDiff,
        errorImpact,
        effectVerification,
        elementResolution,
        snapshotFreshness,
        ...(forcedHover ? { forcedHover } : {}),
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId,
        waitDurationMs,
        idleWaitMs,
      };
    } catch (error) {
      // For the disabled-state pre-check, surface the live element snapshot
      // alongside the error so callers can see why the click was refused
      // without having to issue a follow-up `/element/:id` read. The
      // `getElementState` snapshot already exposes `enabled` and
      // `computedStyles.pointerEvents`, so no separate field is needed.
      let elementState: ElementState | undefined;
      const message = error instanceof Error ? error.message : String(error);
      // A custom-action handler's typed throw carries its own machine-readable
      // code (+ any fields it attached). Preserve it instead of flattening to
      // the message — see `readHandlerErrorEnvelope`.
      const handlerError = readHandlerErrorEnvelope(error);
      let failureDetails;
      if (error instanceof ElementDisabledError) {
        try {
          elementState = this.failureStateOf(elementId);
        } catch {
          // Best-effort — never let snapshot failure mask the original error.
        }
        // Precedence: native > aria > pointer-none (a native `disabled`
        // property is the strongest, most actionable signal).
        const sig = error.elementState;
        if (sig === null) {
          // A geometry element its app marks disabled: no DOM signal to name.
          failureDetails = buildActionFailureDetails('UB-ELEM-DISABLED', message, {
            elementId,
            context: { entityDisabled: true },
            durationMs: performance.now() - startTime,
          });
        } else {
          const disabledReason: 'native' | 'aria' | 'pointer-none' = sig.nativeDisabled
            ? 'native'
            : sig.ariaDisabled
              ? 'aria'
              : 'pointer-none';
          failureDetails = buildActionFailureDetails('UB-ELEM-DISABLED', message, {
            elementId,
            disabledReason,
            context: {
              ariaDisabled: sig.ariaDisabled,
              nativeDisabled: sig.nativeDisabled,
              pointerEvents: sig.pointerEvents,
            },
            durationMs: performance.now() - startTime,
          });
        }
      } else if (error instanceof ElementNotVisibleError) {
        try {
          elementState = this.failureStateOf(elementId);
        } catch {
          // Best-effort snapshot — never mask the original error.
        }
        failureDetails = buildActionFailureDetails('UB-ELEM-NOT-VISIBLE', message, {
          elementId,
          visibilityReason: error.visibilityReason,
          durationMs: performance.now() - startTime,
        });
      } else if (error instanceof NoScrollEffectError) {
        // Same envelope as the relay: `errorCode` is NO_SCROLL_EFFECT (not in the
        // generated `UiBridgeErrorCode` catalog, hence the widening) and
        // `scrollInfo` rides in `context`. The top-level `code` is hoisted below.
        const base = buildActionFailureDetails('UB-ACTION-FAILED', message, {
          elementId,
          context: { action: request.action, scrollInfo: error.scrollInfo },
          durationMs: performance.now() - startTime,
        });
        failureDetails = { ...base, errorCode: NO_SCROLL_EFFECT } as unknown as typeof base;
      } else if (error instanceof FocusNotTakenError) {
        // A dispatched failure, keyed on `context.reason` — the catalog code is
        // unchanged, so the runner's closed mapping needs nothing new.
        failureDetails = buildActionFailureDetails('UB-ACTION-FAILED', message, {
          elementId,
          context: { action: 'focus', reason: error.reason },
          durationMs: performance.now() - startTime,
        });
      } else if (error instanceof ParamGateRefusalError) {
        // Refused by the action's own published `paramSchema` before its
        // handler ran — the component path's codes, on the element door.
        failureDetails = paramGateFailureDetails(
          error.refusal,
          elementId,
          request.action,
          startTime
        );
      } else if (error instanceof ElementKindRefusalError) {
        // The marker survives the flattening to `UB-ACTION-FAILED`: a caller
        // keys on `context.refusal`, never on the message.
        failureDetails = buildActionFailureDetails('UB-ACTION-FAILED', message, {
          elementId,
          context: { action: request.action, refusal: error.refusal },
          durationMs: performance.now() - startTime,
        });
      } else {
        // An unknown verb raised inside dispatch reports the same errorCode as
        // the early gate (`UB-UNSUPPORTED-ACTION`), not a generic failure.
        const errorCode =
          error instanceof UnknownActionError ? 'UB-UNSUPPORTED-ACTION' : 'UB-ACTION-FAILED';
        failureDetails = buildActionFailureDetails(errorCode, message, {
          elementId,
          // The canonical `errorCode` stays `UB-ACTION-FAILED` (except an
          // `UnknownActionError`, which is `UB-UNSUPPORTED-ACTION` like the
          // early gate) — the handler's vocabulary is not the SDK taxonomy. Its `code` and the fields it
          // attached ride in `context`, which is exactly the untyped bag the
          // other failure paths already use for their discriminators.
          context: handlerError
            ? { action: request.action, code: handlerError.code, ...handlerError.fields }
            : { action: request.action },
          durationMs: performance.now() - startTime,
        });
      }
      return {
        success: false,
        error: message,
        // Hoisted so callers can match on `code` without walking
        // `failureDetails.context` — and so the runner's `data.code` read
        // (mcp/ui_bridge/elements.rs) sees the handler's code rather than
        // nothing. A param-gate refusal hoists its own code, as both native
        // executors do. Omitted entirely for untyped errors.
        ...(handlerError ? { code: handlerError.code } : {}),
        ...(error instanceof ParamGateRefusalError ? { code: error.refusal.errorCode } : {}),
        failureDetails,
        stack: error instanceof Error ? error.stack : undefined,
        elementState,
        elementResolution,
        snapshotFreshness,
        ...forcedHoverOnFailure(error, heldRelease),
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId,
        waitDurationMs,
      };
    }
  }

  /**
   * Resolve both arms of a component action's effect signature, or `undefined`
   * when this call is not verifying at all (Phase 5).
   *
   * **The switch is the executor-wide one, reused.** `enableEffectVerification`
   * / `setEffectVerificationEnabled` govern the element path and this one
   * together; a second flag would let the two paths disagree about whether
   * verification is on, which is the bug this deliberately does not have.
   *
   * On top of that shared switch there are two component-only arms, and they
   * are here because a component action can carry something an element action
   * cannot — an author-declared signature:
   *
   *   - A declared `ComponentAction.signature` turns verification on for that
   *     action by itself. The alternative is a capability that ships dark: an
   *     author writes down what their action predicts, and nothing checks it
   *     until an operator flips a server-wide switch they may not know exists.
   *     A prediction nobody verifies is not a prediction
   *     [policy: capability-ships-enabled].
   *   - `verifyEffect: false` turns it back off for one call. Verification
   *     costs two extra snapshots plus a settle window, so the caller paying
   *     that cost gets to decline it. The per-request opt-in is the COST
   *     control; the signature-resolves gate is the safeguard.
   *
   * Returns `undefined` when nothing resolves. Nothing is predicted for an
   * action nobody described — no fabricated prediction, ever.
   */
  private resolveComponentEffectArms(
    componentId: string,
    action: { id: string; signature?: EffectSignature },
    request: ComponentActionRequest
  ): ComponentSignatureArms | undefined {
    // Explicit per-request opt-out wins over everything, including the
    // executor-wide flag — it is the cost control.
    if (request.verifyEffect === false) return undefined;

    const declaredHere = normalizeDeclaredComponentSignature(
      action.signature,
      componentId,
      action.id
    );
    const wanted =
      this.effectVerificationEnabled || request.verifyEffect === true || declaredHere !== undefined;
    if (!wanted) return undefined;

    // `componentSignatureArms` normalizes the declared signature again. That
    // repetition is deliberate: the GATE has to know whether a declaration
    // exists before deciding to resolve at all, and the resolver has to fill
    // the declared arm in for a caller-supplied registry that does not know
    // where declarations live. `normalizeDeclaredComponentSignature` is pure
    // and allocation-light, and threading a precomputed value through would
    // couple the ungated resolver to this gate's control flow.
    return this.componentSignatureArms(componentId, action, request.params);
  }

  /**
   * Resolve both arms of a component action's signature, UNGATED (Phase 6).
   *
   * Split out of {@link resolveComponentEffectArms} because the two callers ask
   * different questions. That one asks *"should this invocation also verify?"*
   * and is rightly gated on the executor-wide switch plus `verifyEffect`. The
   * predict route asks *"what does the twin say?"*, which IS the request — a
   * verification switch is not its cost control, and gating it there would make
   * `/predict` answer `unclassified` for an action that has a perfectly good
   * signature, which is the exact "null reads as harmless" failure Phase 6
   * exists to prevent.
   *
   * Returns `undefined` when nothing resolves. No fabricated prediction, ever.
   */
  private componentSignatureArms(
    componentId: string,
    action: { id: string; signature?: EffectSignature },
    params?: Record<string, unknown>
  ): ComponentSignatureArms | undefined {
    const declaredHere = normalizeDeclaredComponentSignature(
      action.signature,
      componentId,
      action.id
    );

    const resolved: ComponentSignatureArms = this.signatureRegistry.resolveComponentSignatureArms
      ? this.signatureRegistry.resolveComponentSignatureArms(componentId, action.id, params)
      : {
          signature: this.signatureRegistry.resolveComponentSignature(
            componentId,
            action.id,
            params
          ),
        };

    // A caller-supplied `signatureRegistry` need not know where declared
    // signatures live; the one on the action in hand is authoritative either
    // way, so fill it in rather than losing it.
    const declared = resolved.declared ?? declaredHere;
    const inferred = resolved.inferred;
    const signature = declared ?? resolved.signature ?? inferred;
    if (!signature) return undefined;
    return { signature, declared, inferred };
  }

  /**
   * Query the twin before acting — `POST
   * /control/component/:id/action/:actionId/predict` (Phase 6 of plan
   * `2026-09-04-effect-calculus-joins-the-component-action-registry`).
   *
   * Resolves the action's signature, captures a pre-snapshot, runs
   * `predicts(params, omegaPre)` and returns the answer. **The handler is
   * never invoked.** The precedent is `composeSignatures`
   * (`./effect-composition`), documented as *"composes predictions only; it
   * captures NOTHING"*; this is the same discipline for one action.
   *
   * State-neutrality is structural, not promised:
   *   - the handler is not referenced anywhere in this method;
   *   - no settle window is opened (`ActionWindowRegistry` is untouched), so
   *     concurrent background observations are not attributed to a call that
   *     did nothing;
   *   - nothing is written to the effect store — a store entry is a record of a
   *     predict-then-VERIFY cycle, and no verification happened here;
   *   - the only capture is the read-only semantic snapshot the prediction is
   *     computed against, taken through the same path verification uses.
   *
   * The three answers it can give are distinguished by
   * {@link ComponentActionPrediction.status}, never by an absent field —
   * `'unclassified'` (nobody described this action) is a SUCCESSFUL answer and
   * must not be read as "harmless"
   * [policy: unknown-must-not-render-as-a-default].
   */
  async predictComponentAction(
    componentId: string,
    actionId: string,
    request: ComponentActionPredictRequest = {}
  ): Promise<ComponentActionPredictResponse> {
    const startTime = performance.now();
    // Echoed on every answer below. See `validRequestId`.
    const requestId = validRequestId(request);
    const ok = (prediction: ComponentActionPrediction): ComponentActionPredictResponse => ({
      ...prediction,
      success: true,
      durationMs: performance.now() - startTime,
    });
    const fail = (
      prediction: ComponentActionPrediction,
      error: string,
      code: string
    ): ComponentActionPredictResponse => ({
      ...prediction,
      success: false,
      error,
      code,
      durationMs: performance.now() - startTime,
    });

    const component = this.registry.getComponent(componentId);
    if (!component) {
      const message = `Component "${componentId}" not found. Components are only available when their page is active.`;
      return fail(
        unresolvedComponentActionPrediction(componentId, actionId, message, requestId),
        message,
        'COMPONENT_NOT_FOUND'
      );
    }

    const action = component.actions.find((a) => a.id === actionId);
    if (!action) {
      const available = component.actions.map((a) => a.id).join(', ');
      const message = `Action "${actionId}" not found on component "${componentId}". Available actions: ${available}`;
      return fail(
        unresolvedComponentActionPrediction(componentId, actionId, message, requestId),
        message,
        'ACTION_NOT_FOUND'
      );
    }

    const arms = this.componentSignatureArms(componentId, action, request.params);

    // No signature → no capture. Capturing a snapshot only to throw it away is
    // pure cost, and a `predictedAgainstSnapshotAt` on an answer that predicted
    // nothing would imply a prediction was attempted against it.
    if (!arms) {
      return ok(
        buildComponentActionPrediction({
          componentId,
          actionId,
          effect: action.effect,
          params: request.params,
          requestId,
        })
      );
    }

    let pre: SemanticSnapshot;
    try {
      pre = await this.captureSemanticSnapshot();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const message = `Could not capture a pre-snapshot to predict "${componentId}.${actionId}" against (${detail}).`;
      // NOT reported as `unclassified`: a signature DID resolve, and reporting
      // a capture failure as "nobody described this action" would blame the
      // author for an infrastructure fault and hide the real one.
      return fail(
        unresolvedComponentActionPrediction(componentId, actionId, message, requestId),
        message,
        'SNAPSHOT_CAPTURE_FAILED'
      );
    }

    try {
      return ok(
        buildComponentActionPrediction({
          componentId,
          actionId,
          effect: action.effect,
          arms,
          params: request.params,
          requestId,
          pre,
        })
      );
    } catch (err) {
      // The author's own `predicts` closure threw. That is an authoring bug in
      // the signature, and it is reported as one — never smoothed into a `null`
      // prediction, which would be indistinguishable from "no signature".
      const detail = err instanceof Error ? err.message : String(err);
      const message = `The effect signature for "${componentId}.${actionId}" threw while predicting: ${detail}`;
      return fail(
        unresolvedComponentActionPrediction(componentId, actionId, message, requestId),
        message,
        'SIGNATURE_PREDICT_FAILED'
      );
    }
  }

  /**
   * Execute an action on a component
   */
  async executeComponentAction(
    componentId: string,
    wireRequest: ComponentActionRequest,
    options: ComponentActionInvokeOptions = {}
  ): Promise<ComponentActionResponse> {
    const startTime = performance.now();
    // `requestId` is WIRE data, and every response below echoes it. The relay
    // listener hands the request on whole, and the HTTP and WebSocket hops hand
    // on the listed request fields unchecked, so this is where a non-string one
    // is caught (see `validRequestId`). `timeoutMs` and `verifyEffect` are
    // checked where they are read.
    const request: ComponentActionRequest = {
      ...wireRequest,
      requestId: validRequestId(wireRequest),
    };

    try {
      const component = this.registry.getComponent(componentId);
      if (!component) {
        const message = `Component "${componentId}" not found. Components are only available when their page is active.`;
        return {
          success: false,
          error: message,
          failureDetails: buildActionFailureDetails('UB-ELEM-NOT-FOUND', message, {
            elementId: componentId,
            durationMs: performance.now() - startTime,
          }),
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }

      const action = component.actions.find((a) => a.id === request.action);
      if (!action) {
        const message = `Action not found: ${request.action}`;
        return {
          success: false,
          error: message,
          failureDetails: buildActionFailureDetails('UB-UNSUPPORTED-ACTION', message, {
            elementId: componentId,
            context: { action: request.action },
            durationMs: performance.now() - startTime,
          }),
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }

      // `timeoutMs` is WIRE data — every HTTP/WS entry point forwards it
      // verbatim from a JSON body — so it is validated and clamped here,
      // before it can reach a timer. See `normalizeActionTimeoutMs` for the
      // full policy (0 abandons on the next tick; negative / NaN / non-numeric
      // are refused; anything above 24h is clamped, because past 2^31-1
      // `setTimeout` wraps negative and fires immediately).
      const timeout = normalizeActionTimeoutMs(request.timeoutMs);
      if (!timeout.ok) {
        const message = `Action "${request.action}" on component "${componentId}" was rejected: ${timeout.reason}.`;
        return {
          success: false,
          error: message,
          failureDetails: buildActionFailureDetails('UB-VALIDATION-ERROR', message, {
            elementId: componentId,
            context: { action: request.action, timeoutMs: request.timeoutMs },
            durationMs: performance.now() - startTime,
          }),
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }
      const timeoutMs = timeout.timeoutMs;

      // Phase 2: `paramSchema` is published to agents, so it has to mean
      // something. Validate BEFORE the handler runs — a rejection after a
      // side-effect is not a rejection. The ONE gate every custom-action door
      // calls (`core/param-gate.ts`).
      const gate = gateActionParams(
        action.paramSchema,
        request.params,
        options.paramValidation ?? getDefaultParamValidationMode(),
        { action: request.action, ownerKind: 'component', ownerId: componentId }
      );
      if (!gate.ok) {
        return {
          success: false,
          error: gate.message,
          failureDetails: paramGateFailureDetails(gate, componentId, request.action, startTime),
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }

      // D3 effect calculus, Phase 5: resolve the component action's signature
      // and, when one resolves, wrap the handler in a predict-then-verify
      // cycle. Structurally the same block as the element path above; the
      // difference is only how the signature is found, because a component
      // action's id is free-form and the element verb switch cannot classify
      // it. The verifier never throws on a bad prediction (the outcome is
      // data); a genuine handler failure still propagates to the catch below.
      const arms = this.resolveComponentEffectArms(componentId, action, request);
      const signature = arms?.signature;
      // The second arm, evaluated against the SAME pre-snapshot so a reported
      // difference is the arms disagreeing rather than the world moving.
      const otherArm =
        arms?.declared !== undefined && arms.inferred !== undefined && signature === arms.declared
          ? arms.inferred
          : undefined;

      // The handler is *given* a signal (cooperative cancellation) and is
      // *raced* against it (enforced abandonment) — a handler that ignores its
      // signal must still be abandonable at the caller. Phase 3 of plan
      // 2026-08-20-ui-bridge-action-declaration-shape.
      const runHandler = () =>
        runAbortable((signal) => action.handler(request.params, { signal }), {
          signal: options.signal,
          timeoutMs,
        });

      let outcome: Awaited<ReturnType<typeof runHandler>>;
      let effectVerification: EffectVerification | undefined;
      if (signature) {
        const effectParams: ActionParams = {
          // A component action has no element, so `elementId` stays absent.
          // The settle-window band is picked from this action name exactly as
          // it is for an element action.
          action: request.action,
          params: request.params,
          requestId: request.requestId,
        };
        const verified = await this.getEffectVerifier().verifyAction(
          effectParams,
          signature,
          runHandler,
          // The action's own timeout sizes the window's un-anchored bound, so a
          // legitimately long action keeps its window for as long as it runs.
          // The component and its registered elements are the action's own:
          // a concurrent observation of its progress UI is not foreign. Read
          // at attribution time, so elements registered mid-action count.
          {
            alsoPredict: otherArm,
            timeoutMs,
            ownedElementIds: () => [
              componentId,
              ...(this.registry.getComponent(componentId)?.elementIds ?? []),
            ],
          }
        );
        outcome = verified.result;
        effectVerification = verified.verification;

        // Two arms resolved and predicted different things → record it. A
        // disagreement is SIGNAL (the inference twin caught a mismatch between
        // the author's declaration and the observed history), never an error:
        // nothing here throws, suppresses it, or changes the action's outcome.
        const disagreement =
          arms?.declared !== undefined && otherArm !== undefined && verified.alsoPredicted
            ? describeSignatureDisagreement(
                { signature: arms.declared, predicted: effectVerification.predicted },
                { signature: otherArm, predicted: verified.alsoPredicted }
              )
            : undefined;

        getGlobalEffectStore().record({
          requestId: request.requestId,
          action: request.action,
          // `componentId` rather than `elementId` — which one is set is what
          // says which surface the cycle came from.
          componentId,
          // Echoed verbatim; never resolved through the verb map here.
          effect: action.effect,
          outcome: effectVerification.outcome,
          cause: effectVerification.cause,
          verification: effectVerification,
          disagreement,
          timestamp: Date.now(),
        });
      } else {
        outcome = await runHandler();
      }

      if (outcome.aborted) {
        // Two arms, two codes. The timeout arm gets the catalog's dedicated
        // `UB-ACTION-TIMEOUT` — it exists, and a consumer matching on it would
        // otherwise never see a component-action timeout. The signal arm has
        // no dedicated code, so it keeps `UB-ACTION-FAILED` and is told apart
        // by `cancelReason`, which BOTH arms carry.
        const message =
          outcome.reason === 'timeout'
            ? `Action "${request.action}" on component "${componentId}" was abandoned after its ${timeoutMs}ms timeout elapsed.`
            : `Action "${request.action}" on component "${componentId}" was cancelled by the caller's abort signal.`;
        return {
          success: false,
          error: message,
          failureDetails: buildActionFailureDetails(
            outcome.reason === 'timeout' ? 'UB-ACTION-TIMEOUT' : 'UB-ACTION-FAILED',
            message,
            {
              elementId: componentId,
              context: { action: request.action, cancelReason: outcome.reason },
              cancelReason: outcome.reason,
              durationMs: performance.now() - startTime,
              timeoutMs,
              // `UB-ACTION-TIMEOUT`'s recovery template renders
              // `${waitDurationMs}` / `${waitCondition}`; without these the
              // agent-facing suggestion would keep the raw placeholders.
              renderContext:
                outcome.reason === 'timeout'
                  ? {
                      waitDurationMs: timeoutMs,
                      waitCondition: `action "${request.action}" to resolve`,
                    }
                  : undefined,
            }
          ),
          // An abandoned action still changed the page or did not, and the
          // cycle already observed which. Reporting the verification here is
          // how a caller learns that the handler it gave up on had in fact
          // fired — dropping it would hide exactly the case worth seeing.
          effectVerification,
          durationMs: performance.now() - startTime,
          timestamp: Date.now(),
          requestId: request.requestId,
        };
      }

      return {
        success: true,
        result: outcome.result,
        effectVerification,
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId: request.requestId,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // A `useUIComponent` wrapper refusing an action that its latest committed
      // render withdrew while the passive republish still listed it. It gets
      // the early gate's answer, which the same call gets once the registry has
      // caught up: `UB-UNSUPPORTED-ACTION`, not a handler failure whose recovery
      // says "retry", and no stack, because nothing crashed.
      const unavailable = ComponentActionUnavailableError.is(error);
      // A handler's typed throw keeps its own code, hoisted and in `context`,
      // exactly as the element path keeps it — see `readHandlerErrorEnvelope`.
      const handlerError = unavailable ? undefined : readHandlerErrorEnvelope(error);
      return {
        success: false,
        error: message,
        ...(handlerError ? { code: handlerError.code } : {}),
        failureDetails: buildActionFailureDetails(
          unavailable ? 'UB-UNSUPPORTED-ACTION' : 'UB-ACTION-FAILED',
          message,
          {
            elementId: componentId,
            context: handlerError
              ? { action: request.action, code: handlerError.code, ...handlerError.fields }
              : { action: request.action },
            durationMs: performance.now() - startTime,
          }
        ),
        stack: !unavailable && error instanceof Error ? error.stack : undefined,
        durationMs: performance.now() - startTime,
        timestamp: Date.now(),
        requestId: request.requestId,
      };
    }
  }

  /**
   * Wait for a condition on an element
   */
  async waitFor(elementId: string, options: WaitOptions): Promise<WaitResult> {
    const registered = this.registry.getElement(elementId);
    // A geometry element waits on its own reading, never on its host's state.
    if (isGeometryElement(registered)) {
      return this.waitForState(() => registered.getState(), options);
    }
    let element: HTMLElement | null = registered?.element ?? null;

    if (!element) {
      element = findElementByIdentifier(elementId);
    }

    if (!element) {
      return {
        met: false,
        waitedMs: 0,
        error: `Element not found: ${elementId}`,
      };
    }

    const node = element;
    return this.waitForState(() => getElementState(node), options);
  }

  /**
   * Find controllable elements.
   *
   * The CANDIDATE set is this arm's own: every element the DOM scan reaches
   * (`selector`, or the interactive selectors) under `root`, plus every
   * registry element the scan did not reach — content rows, media rows, and
   * registered interactive elements outside the selector list. Every FILTER
   * is the canonical one (`core/find-filter.ts`): the same predicates,
   * defaults and typed refusals as the server handler and both relay arms.
   *
   * Until plan 2026-10-13-image-generation-and-visual-judgment (Phase 5) this
   * method kept a private copy of every predicate, and they had drifted:
   * `includeHidden` defaulted to FALSE against its documented TRUE, `mediaOnly`
   * still returned every interactive row, and content and media rows needed
   * opt-in flags the other arms did not. Media rows are now IN unless the
   * caller passes `includeMedia: false` — the superset invariant.
   *
   * @throws {FindRefusalError} for a request the canonical filter refuses; it
   *   carries the typed `code` every error-to-response mapper reads.
   */
  async find(options?: FindRequest): Promise<FindResponse> {
    // Clear the discovery cache so IDs are re-generated deterministically
    // from the current DOM state and stale element references are dropped.
    this.discoveryCache.clear();

    const startTime = performance.now();
    const criteria = options ?? {};

    // Category pre-pruning. Exact, never semantic: a request that can only
    // match media (or content) rows skips BUILDING the rows the filter would
    // discard anyway — building one costs a full element-state read. The
    // canonical filter still decides every row, and still refuses a request
    // that contradicts itself.
    const mediaFacts =
      criteria.mediaType != null ||
      criteria.brokenOnly === true ||
      criteria.missingAltOnly === true ||
      criteria.srcPattern != null ||
      criteria.oversizeThreshold != null;
    const mediaOnly = criteria.mediaOnly === true || mediaFacts;
    const contentOnly = criteria.contentOnly === true || criteria.contentRole != null;
    const interactiveOnly = (criteria.interactive_only ?? criteria.interactiveOnly) === true;
    const scanDom = !mediaOnly && !contentOnly;
    const keepContent = !interactiveOnly && !mediaOnly && criteria.includeContent !== false;
    const keepMedia = !interactiveOnly && !contentOnly && criteria.includeMedia !== false;

    const candidates: ExecutorFindCandidate[] = [];
    const scanned = new Set<Element>();
    if (scanDom) {
      for (const el of this.scanFindCandidates(criteria.root, criteria.selector)) {
        const registered = this.registry.findByDOMElement(el);
        // Registered content / media elements are projected by their own
        // category's builder in the registry pass below.
        if (registered?.category === 'content' || registered?.category === 'media') continue;
        candidates.push(this.scannedFindRow(el, registered));
        scanned.add(el);
      }
    }
    for (const registered of this.registry.getAllElements()) {
      // A geometry element is never deduplicated against its scanned host
      // canvas (every entity of a scene shares it) and never reads its state
      // off it: its row comes from its registration and its reading.
      if (isGeometryElement(registered)) {
        const keep =
          registered.category === 'content'
            ? keepContent
            : registered.category === 'media'
              ? keepMedia
              : scanDom;
        if (keep) candidates.push(this.geometryFindRow(registered));
        continue;
      }
      if (scanned.has(registered.element)) continue;
      if (registered.category === 'content') {
        if (keepContent) candidates.push(this.contentFindRow(registered));
      } else if (registered.category === 'media') {
        if (keepMedia) candidates.push(this.mediaFindRow(registered));
      } else if (scanDom) {
        // Registered, but outside the selector list (a `[data-ui-bridge-id]`
        // div): the snapshot carries it, so find must too.
        candidates.push(this.scannedFindRow(registered.element, registered));
      }
    }

    const filterCtx: CanonicalFindContext = {
      transport: 'executor',
      registrySize: this.registry.getAllElements().length,
    };
    // The request-scoped projection (`properties` / `attributes`) is read off
    // each RETURNED row's live node before the node is dropped from the row.
    const elements: DiscoveredElement[] = applyCanonicalFindFilter(
      candidates,
      criteria,
      filterCtx
    ).map(({ element, geometry, ...row }) =>
      filterCtx.projection
        ? {
            ...row,
            // A geometry row has no node of its own: every requested name is
            // `unmeasured`, never read off the host it is drawn in.
            projection: projectElement(geometry ? null : element, filterCtx.projection),
          }
        : row
    );

    return {
      elements,
      total: elements.length,
      // The identity fold over exactly the array being returned. Off-process
      // drivers fold this payload themselves to answer "did that click change
      // anything?"; emitting the fold lets them compare instead of
      // re-implementing, and — the load-bearing part — lets them read
      // `mountEvidence` and find out whether their comparison could see a
      // remount at all. See `FindResponse.signature`.
      signature: computeSnapshotSignature(elements),
      durationMs: performance.now() - startTime,
      timestamp: Date.now(),
      // The rows a media-fact filter could not evaluate — out of `elements`,
      // and said so. See `FindResponse.unevaluated`.
      ...(filterCtx.unevaluated ? { unevaluated: filterCtx.unevaluated } : {}),
    };
  }

  /**
   * The DOM scan's candidates: `selector` (else the interactive selectors)
   * under `root` (else the body). An unresolvable or malformed `root` /
   * `selector` yields none here — the canonical filter refuses it, typed —
   * so the scan only has to not throw.
   */
  private scanFindCandidates(root?: string | null, selector?: string | null): HTMLElement[] {
    try {
      const scanRoot = (root ? document.querySelector(root) : null) ?? document.body;
      return selector
        ? Array.from(scanRoot.querySelectorAll<HTMLElement>(selector))
        : executorScan(scanRoot);
    } catch {
      return [];
    }
  }

  /** A DOM-scanned (or registered interactive) element's find row. */
  private scannedFindRow(
    el: HTMLElement,
    registered: RegisteredElement | undefined
  ): ExecutorFindCandidate {
    const id = registered?.id || this.getElementId(el);
    const type = registered?.type || inferElementType(el);

    // Cache unregistered elements so executeAction can resolve them later
    if (!registered) {
      this.discoveryCache.set(id, el);
      this.evictDiscoveryCache();
    }

    // ONE element-state read per row: `accessibleName` and an unregistered
    // node's `label` are both taken from it, so the accname algorithm runs
    // once per row and the row's three names (`label`, `accessibleName`,
    // `state.accessibleName`) agree, except where the label rule differs by
    // design: a registered node keeps its registry label, a name over
    // `LABEL_MAX_CODE_POINTS` is capped in `label` only, and a nameless
    // content-redacted node's `label` is the sentinel while its name is absent.
    const state = getElementState(el);

    return {
      element: el,
      id,
      type,
      // `label`: a registered node keeps the label its registry owns (and
      // refreshes); an unregistered node's is the canonical accessible name
      // through `canonicalLabelFromName` — the same rule as the DOM-fallback
      // row's, so both arms answer `find({ label | text })` alike.
      // §4.6: a content-redacted node reads `REDACTED_VALUE` (a hidden name,
      // never an absence); the sentinel matches no secret, so the filter
      // oracle stays closed. `scrubContent` still applies on the CONTENT axis
      // regardless of dev-set vs scraped origin (one field can't
      // discriminate, and a dev who wraps a subtree intends it hidden); it is
      // idempotent on the sentinel. A bare password field keeps its label.
      label: scrubContent(
        registered?.label ??
          (canonicalLabelFromName(state.accessibleName, verdictFromState(state)) || undefined),
        el
      ),
      tagName: el.tagName.toLowerCase(),
      // Echo: the attribute as captured (raw); `core/find-filter` applies
      // ARIA's token rule when it filters on it.
      role: el.getAttribute('role') || undefined,
      // Already scrubbed by the element's verdict inside `getElementState`.
      accessibleName: state.accessibleName,
      actions: registered?.actions || inferActions(type, el),
      // The element's APP-DEFINED actions, kept in their own field rather
      // than merged into `actions` — the canonical split. Without this a
      // discover consumer reads `actions: []` off a pane that in fact
      // dispatches five custom actions and concludes it supports nothing;
      // `POST /element/<id>/action` was executing them the whole time.
      // Absent for a DOM-scanned node: it has no registration to carry
      // them.
      //
      // Routed through the ONE canonical projection rather than spelled
      // inline: the wire shape widened from bare names to
      // `SerializedElementAction` objects on 2026-09-11, and every inline
      // copy of `Object.keys(...)` became a silent divergence the moment it
      // did. Calling the helper is what keeps this producer correct across
      // the NEXT such change.
      customActions: serializeElementCustomActions(registered?.customActions),
      state,
      registered: !!registered,
      // WHICH MOUNT this element belongs to — the only field that makes a
      // same-shape remount visible to anything folding this payload. Copied
      // off the registry record, and deliberately left ABSENT for a
      // DOM-scanned node: it has no registration time, and synthesizing one
      // would churn the generation fold on every call. See
      // `DiscoveredElement.registeredAt`.
      registeredAt: registered?.registeredAt,
      category: registered?.category || 'interactive',
      className: classString(el) || undefined,
      classes: el.classList?.length > 0 ? Array.from(el.classList) : undefined,
      contentMetadata: registered?.contentMetadata,
    };
  }

  /**
   * A geometry element's find row: identity from its registration, state from
   * its reading. Only the §4.6 verdict is its host's — an entity drawn inside
   * a redacted canvas is inside that boundary.
   */
  private geometryFindRow(el: GeometryRegisteredElement): ExecutorFindCandidate {
    const state = el.getState();
    return {
      element: el.element,
      geometry: el.geometry,
      id: el.id,
      type: el.type,
      label: scrubContent(el.label, el.element),
      tagName: GEOMETRY_TAG_NAME,
      role: el.role,
      accessibleName: scrubContent(geometryName(el), el.element),
      actions: el.actions,
      customActions: serializeElementCustomActions(el.customActions),
      state,
      registered: true,
      registeredAt: el.registeredAt,
      category: el.category,
      ...geometryEntityKindField(el, verdictOf(el.element)),
      contentMetadata: el.contentMetadata,
    };
  }

  /** A registered content element's find row. */
  private contentFindRow(el: RegisteredElement): ExecutorFindCandidate {
    const state = el.getState();
    // Content elements: scrub the label ONCE against the live node
    // (auto-registered content labels can be DOM-derived; a boundary
    // redacts them) and reuse it for `accessibleName`.
    const scrubbedContentLabel = scrubContent(el.label, el.element);
    return {
      element: el.element,
      id: el.id,
      type: el.type,
      label: scrubbedContentLabel,
      tagName: el.element.tagName.toLowerCase(),
      // Echo: the attribute as captured (raw); see the scanned row.
      role: el.element.getAttribute('role') || undefined,
      accessibleName: scrubbedContentLabel ?? state.textContent,
      // Outside the verb table (`core/element-kind`): a `ContentType` is not an `ElementType`.
      actions: [],
      // A content element carries no BUILT-IN actions, but a consumer may
      // still have declared custom ones on it, and `executeAction`
      // dispatches those. Same canonical projection as the interactive
      // row and as `serializeRegisteredElement`, which emits this for
      // every category.
      customActions: serializeElementCustomActions(el.customActions),
      state,
      registered: true,
      // See the scanned row — mount identity, always real here because a
      // content element only reaches this builder via the registry.
      registeredAt: el.registeredAt,
      category: 'content',
      className: classString(el.element) || undefined,
      classes: el.element.classList?.length > 0 ? Array.from(el.element.classList) : undefined,
      contentMetadata: el.contentMetadata,
    };
  }

  /** A registered media element's find row. */
  private mediaFindRow(el: RegisteredElement): ExecutorFindCandidate {
    // `getState()` re-captures the observation first (the registry's media
    // override), so the top-level copy below is as fresh as `state`'s.
    const state = el.getState();
    const facts = mediaFactsOf(el.mediaMetadata);
    return {
      element: el.element,
      id: el.id,
      type: el.type,
      label: scrubContent(el.label, el.element),
      tagName: el.element.tagName.toLowerCase(),
      // Echo: the attribute as captured (raw); see the scanned row.
      role: el.element.getAttribute('role') || undefined,
      // altText is CONTENT — a redacted <img>'s alt describes the secret;
      // its src/srcset/poster ARE the rendered secret (scrubbed below).
      accessibleName: scrubContent(el.label || facts?.altText, el.element),
      // The verbs its registration read from the table — a canvas takes
      // `sendKeys` — and, as on every row, its declared custom actions.
      actions: el.actions,
      customActions: serializeElementCustomActions(el.customActions),
      state,
      registered: true,
      // See the scanned row — mount identity, always real here because a
      // media element only reaches this builder via the registry.
      registeredAt: el.registeredAt,
      category: 'media',
      className: classString(el.element) || undefined,
      classes: el.element.classList?.length > 0 ? Array.from(el.element.classList) : undefined,
      mediaMetadata: scrubMediaMetadata(el.mediaMetadata, verdictOf(el.element)),
    };
  }

  /**
   * Discover controllable elements
   * @deprecated Use find() instead
   */
  async discover(options?: FindRequest): Promise<FindResponse> {
    return this.find(options);
  }

  /**
   * Get control snapshot
   */
  async getSnapshot(): Promise<ControlSnapshot> {
    // Fourth snapshot path — re-derive DOM-scraped labels first, same as
    // `registry.createSnapshot()` does, or this one emits a `label` frozen at
    // first discovery beside an `ariaLabel` read live. See
    // `UIBridgeRegistry.refreshScrapedText`.
    try {
      this.registry.refreshScrapedText();
    } catch {
      // Non-fatal: fall through with the labels the registry already holds.
    }
    const elements = this.registry.getAllElements();
    const components = this.registry.getAllComponents();
    const workflows = this.registry.getAllWorkflows();

    return {
      timestamp: Date.now(),
      // Delegate to the canonical serializers so this fourth snapshot path
      // (client-side executor) emits the same canonical-superset shape as
      // the registry, server-fallback, and relay paths. The legacy inline
      // map here merged customActions into `actions`; the canonical shape
      // keeps them in the separate `customActions` field.
      elements: withSiblingIndexPass(() =>
        elements.map(
          (el) => serializeRegisteredElement(el) as unknown as ControlSnapshot['elements'][number]
        )
      ),
      components: components.map(
        (comp) =>
          serializeRegisteredComponent(comp) as unknown as ControlSnapshot['components'][number]
      ),
      workflows: workflows.map((wf) => ({
        id: wf.id,
        name: wf.name,
        stepCount: wf.steps.length,
      })),
      activeRuns: [], // Workflow engine manages this
    };
  }

  /**
   * Fill multiple form fields atomically.
   *
   * For each field entry, finds the element by registered ID or DOM query,
   * sets the value based on element type, dispatches proper events, and
   * optionally triggers validation.
   */
  async fillForm(request: FillFormRequest): Promise<FillResult> {
    const fields: Record<string, FillFieldResult> = {};
    let filledCount = 0;
    let errorCount = 0;

    const triggerValidation = request.triggerValidation !== false;
    const clearFirst = request.clearFirst !== false;

    for (const [fieldId, value] of Object.entries(request.fields)) {
      try {
        // Resolve element: try registry first, then DOM query
        const registered = this.registry.getElement(fieldId);
        // A geometry element has no form field: its `element` is a host
        // canvas, and filling that would type into the canvas.
        if (isGeometryElement(registered)) {
          fields[fieldId] = {
            success: false,
            error: `Element ${fieldId} is a geometry element (a 3D entity drawn in a canvas) and has no form field to fill`,
          };
          errorCount++;
          continue;
        }
        let element: HTMLElement | null = registered?.element ?? null;
        if (!element) {
          element = findElementByIdentifier(fieldId);
        }

        if (!element) {
          fields[fieldId] = { success: false, error: `Element not found: ${fieldId}` };
          errorCount++;
          continue;
        }

        // Fill based on element type and value type
        fillSingleField(element, value, clearFirst);

        // Trigger validation if requested
        let validationError: string | undefined;
        if (triggerValidation && 'reportValidity' in element) {
          const isValid = (element as HTMLInputElement).reportValidity();
          if (!isValid) {
            validationError =
              (element as HTMLInputElement).validationMessage || 'Validation failed';
          }
        }

        fields[fieldId] = { success: true, validationError };
        filledCount++;
      } catch (err) {
        fields[fieldId] = {
          success: false,
          error: err instanceof Error ? err.message : String(err),
        };
        errorCount++;
      }
    }

    return {
      success: errorCount === 0,
      filledCount,
      errorCount,
      fields,
    };
  }

  /**
   * Wait for element conditions: poll `readState` until every condition in
   * `options` holds or the timeout passes. The reader is the target's own: a
   * node's live state, or a geometry element's reading — never a host node's
   * in its place.
   */
  private async waitForState(
    readState: () => ElementState,
    options: WaitOptions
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

      if (opts.visible && !state.visible) allMet = false;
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
   * Wait for idle after an action based on the waitAfter specification.
   */
  private async waitAfterAction(
    waitAfter: NonNullable<ControlActionRequest['waitAfter']>,
    timeout: number,
    minStableMs: number
  ): Promise<void> {
    if (!this.idleDetector) return;

    if (waitAfter === 'idle') {
      // Wait for composite idle
      await this.idleDetector.waitForIdle({ timeout, minStableMs });
    } else if (typeof waitAfter === 'string') {
      // Wait for a specific signal
      await this.idleDetector.waitForSignal(waitAfter, { timeout, minStableMs });
    } else if (Array.isArray(waitAfter)) {
      // Wait for multiple signals
      await this.idleDetector.waitFor(waitAfter, { timeout, minStableMs });
    } else if ('indicator' in waitAfter) {
      // Wait for a CSS selector to disappear
      await this.idleDetector.waitFor([waitAfter], { timeout, minStableMs });
    }
  }

  /**
   * Dispatch `action` on a geometry element through {@link geometryElementArm}:
   * its own custom action runs its handler; a built-in verb is the typed
   * element-kind refusal; a custom action on an entity whose reading says
   * `hidden` is refused as not visible. Nothing is dispatched against the
   * host node, and the preconditions come from the reading, never the host.
   */
  private async performGeometryAction(
    entry: GeometryRegisteredElement,
    action: string,
    params?: Record<string, unknown>
  ): Promise<unknown> {
    const arm = geometryElementArm(entry, action);
    if (!arm.ok) {
      if (arm.refusal === 'not-rendered') {
        throw new ElementNotVisibleError(arm.message, arm.visibilityReason);
      }
      if (arm.refusal === 'disabled') throw new ElementDisabledError(arm.message, null);
      throw new ElementKindRefusalError(arm);
    }
    assertParamsPassGate(arm, action, params, entry.id);
    return arm.handler(params, { signal: inertAbortSignal() });
  }

  /**
   * The state a failure response reports for `elementId`: a geometry
   * element's reading, else the live state of the node the id resolves to.
   */
  private failureStateOf(elementId: string): ElementState | undefined {
    const reg = this.registry.getElement(elementId);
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
   */
  private async performAction(
    element: HTMLElement,
    action: string,
    params?: Record<string, unknown>,
    registered?: RegisteredElement | null,
    target: { pageSentinel?: boolean } = {}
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
    const owner = registered ?? this.registry.findByDOMElement(element);
    const customAction = owner?.customActions?.[action];
    if (action !== 'unhover' && !(action === 'scroll' && target.pageSentinel)) {
      assertActionable(element, action, customAction !== undefined);
    }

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

    // `hoverClick` is a SDK-native composite action (hover-reveal → click).
    if (action === 'hoverClick') {
      return this.performHoverClick(element, params);
    }

    // `hover` / `unhover` force and release the real CSS `:hover` state
    // (`forced-hover.ts`).
    if (action === 'hover') {
      return this.performForcedHover(element, params);
    }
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
      case 'click':
        return this.performClick(element, params as MouseAction);
      case 'doubleClick':
        return this.performDoubleClick(element, params as MouseAction);
      case 'rightClick':
        return this.performRightClick(element, params as MouseAction);
      case 'middleClick':
        return this.performMiddleClick(element, params as MouseAction);
      case 'type':
        return this.performType(element, params as unknown as TypeAction);
      case 'sendKeys':
        return this.performSendKeys(element, params as unknown as SendKeysAction);
      case 'clear':
        return this.performClear(element);
      case 'select':
        return this.performSelect(element, params as unknown as SelectAction);
      case 'focus':
        return this.performFocus(element);
      case 'blur':
        return this.performBlur(element);
      case 'scroll':
        return this.performScroll(element, params as ScrollAction);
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
        return this.performCheck(element, true);
      case 'uncheck':
        return this.performCheck(element, false);
      case 'toggle':
        return this.performToggle(element);
      case 'drag':
        return this.performDrag(element, params as unknown as DragAction);
      case 'setValue':
        return this.performSetValue(element, params);
      case 'autocomplete':
        return this.performAutocomplete(
          element,
          params as unknown as import('./types').AutocompleteAction
        );
      case 'submit':
        return this.performSubmit(element);
      case 'reset':
        return this.performReset(element);
      default: {
        // Check for custom actions
        const registered = this.registry.findByDOMElement(element);
        if (registered?.customActions?.[action]) {
          assertParamsPassGate(registered.customActions[action], action, params, registered.id);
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

  private performClick(clicked: HTMLElement, options?: MouseAction): void {
    // A `<details>` toggles only through its `<summary>`.
    const clickArm = clickTargetArm(clicked);
    if (!clickArm.ok) throw new ElementKindRefusalError(clickArm);
    const element = clickArm.target;
    // Pointer events fire FIRST so Radix-style pointer-only handlers
    // (e.g. `<Tabs.Trigger>`, `<Switch>`) see them before mouse/click.
    // They're cheap and idempotent on plain buttons that listen for `click`,
    // so dispatching unconditionally is safe.
    element.dispatchEvent(createPointerEvent('pointerdown', element, options));
    element.dispatchEvent(createMouseEvent('mousedown', element, options));
    element.dispatchEvent(createPointerEvent('pointerup', element, options));
    element.dispatchEvent(createMouseEvent('mouseup', element, options));

    // Use native click() which works with React's event delegation.
    // dispatchEvent(new MouseEvent('click')) does NOT trigger React onClick
    // because React 17+ delegates events at the root and doesn't intercept
    // programmatically dispatched events. An SVG element has no click() — it
    // is not an HTMLElement — so it gets the dispatched click, which is all a
    // listener on it can receive; without this every click-like verb threw on
    // a registered <svg>.
    sdkDispatch(() => {
      if (typeof element.click === 'function') {
        element.click();
      } else {
        element.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, composed: true })
        );
      }
    });

    // Anchor navigation fallback (native click already handles this,
    // but keep for elements inside anchors where element !== anchor)
    const anchor = element.closest('a');
    if (anchor && anchor !== element && anchor.hasAttribute('href')) {
      sdkDispatch(() => anchor.click());
    }
  }

  /**
   * The registry, as the forced-hover module reads it for `revealed`: its
   * elements, and its discovery rescan, so a control the hover reveals is
   * registered and reported (`appeared: true`) with an id a `click` accepts.
   * Shared by `hover` and `hoverClick`, and carried into a re-applied hold.
   */
  private revealSource(): ForcedPseudoElementSource {
    return revealSourceOf(this.registry);
  }

  /**
   * `hover`: force the target's real CSS `:hover` state — and its ancestors',
   * so a `group-hover:` rule keyed on a `.group` ancestor fires — through
   * `forced-hover.ts`, and send the enter events to the target and its nearest
   * hoverable ancestor for JS-driven reveals. The hover is HELD until
   * `unhover`, the next `hover`/`hoverClick`, the completion of a dispatched
   * write-class action, or its TTL (`holdMs`, default 30 s, ceiling 300 s), so
   * a following `click` on a revealed control is not refused.
   *
   * LIMIT: app JS that reads `el.matches(':hover')` still sees `false`.
   */
  private async performForcedHover(
    element: HTMLElement,
    params?: Record<string, unknown>
  ): Promise<ForcedHoverResult> {
    const applied = await forcePseudoState(element, 'hover', {
      ...forcedHoverTiming(params),
      registry: this.revealSource(),
      afterMark: () => dispatchHoverEnterChain(element),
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
   *      apply, and sends the enter events for JS-driven reveals. Synthetic
   *      events alone never set `:hover`; that is why this step exists.
   *   2. Waits (bounded) for the transitions the hover started to finish.
   *   3. Clicks.
   *
   * `hoverClick` is write-class, so the forced hover is released when it
   * completes (`releaseAfter` in `executeAction`); the response carries the
   * apply and the verified release under `forcedHover`. When the hover rule
   * lives in a sheet the page cannot read (cross-origin), the control may stay
   * `pointer-events: none`; the click still lands because it is a native
   * `element.click()` and the pointer-events gate is waived for `hoverClick`.
   */
  private async performHoverClick(
    element: HTMLElement,
    params?: Record<string, unknown>
  ): Promise<ForcedHoverResult> {
    const applied = await forcePseudoState(element, 'hover', {
      ...forcedHoverTiming(params),
      registry: this.revealSource(),
      afterMark: () => dispatchHoverEnterChain(element),
    });
    try {
      this.performClick(element, params as MouseAction | undefined);
    } catch (error) {
      // The hover WAS applied; the failure response must say so (see
      // `forcedHoverOnFailure`), exactly as the relay's does.
      if (error instanceof Error) appliedBeforeFailure.set(error, applied);
      throw error;
    }
    return { forcedHover: { applied } };
  }

  private performDoubleClick(element: HTMLElement, options?: MouseAction): void {
    this.performClick(element, options);
    this.performClick(element, options);
    element.dispatchEvent(createMouseEvent('dblclick', element, options));
  }

  private performRightClick(element: HTMLElement, options?: MouseAction): void {
    dispatchRightClick(element, options);
  }

  private performMiddleClick(element: HTMLElement, options?: MouseAction): void {
    dispatchMiddleClick(element, options);
  }

  private async performType(element: HTMLElement, options?: TypeAction): Promise<void> {
    const arm = typeArm(element);
    if (!arm.ok) throw new ElementKindRefusalError(arm);

    // Validate that the caller provided the required `text` parameter.
    // Without this guard, a missing/misspelled key (e.g. callers sending
    // `value` instead of `text` because that's what `select`/`setValue` use)
    // produces a silent no-op: `options?.text || ''` was the empty string,
    // the loop typed zero characters, and the action returned success — an
    // invisible failure mode that costs minutes to diagnose. Throw a
    // descriptive error instead so misuse surfaces immediately.
    const optsAsRecord = options as unknown as Record<string, unknown> | undefined;
    if (typeof options?.text !== 'string') {
      const hasValueAlias = optsAsRecord != null && typeof optsAsRecord['value'] === 'string';
      const hint = hasValueAlias
        ? ' Got `value` — the `type` action expects `text` instead. (Tip: `select`/`setValue` use `value`, but `type` uses `text`.)'
        : '';
      throw new ActionValidationError(
        `Type action requires a 'text' string parameter (the characters to type into the field).${hint}`
      );
    }

    // The arm routes through the single shared value-mutation helper, so the
    // full focus → input → onChange → change lifecycle is emitted on every
    // executor surface: appended to a text field (after emptying it under
    // `clear`), or written whole into a date, time or colour input.
    arm.apply(options.text, options.clear === true);
  }

  /**
   * Dispatch real KeyboardEvent sequences on an element.
   *
   * For each key descriptor, fires keydown → keypress → keyup (keypress is
   * skipped for non-printable keys like Enter, Escape, Arrow*, etc.).
   * This is the correct way to interact with elements that consume raw
   * keyboard events (xterm.js terminals, CodeMirror, Monaco, canvas games).
   */
  private async performSendKeys(element: HTMLElement, options?: SendKeysAction): Promise<void> {
    // Validate that the caller provided a non-empty `keys` array. The previous
    // `if (!options?.keys?.length) return;` returned silent success when the
    // caller forgot the array (or sent it as `value: "Enter"` — a common
    // mistake), making the misuse undebuggable.
    if (!Array.isArray(options?.keys) || options.keys.length === 0) {
      throw new ActionValidationError(
        "sendKeys action requires a non-empty 'keys' array of {key: '<KeyName>', modifiers?} descriptors or key-name strings. (Example: { keys: [{ key: 'Enter' }] } or { keys: ['Enter'] }.)"
      );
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
        // Insert character into the field's value (keypress alone doesn't update .value)
        if (field) {
          const caret = caretOf(field);
          field.value = field.value.slice(0, caret.start) + key + field.value.slice(caret.end);
          placeCaret(field, caret.start + 1, caret);
          field.dispatchEvent(
            new InputEvent('input', { bubbles: true, data: key, inputType: 'insertText' })
          );
        }
      } else if (key === 'Backspace' && field && unmodified) {
        // Handle Backspace: remove character before cursor
        const caret = caretOf(field);
        if (caret.start !== caret.end) {
          field.value = field.value.slice(0, caret.start) + field.value.slice(caret.end);
          placeCaret(field, caret.start, caret);
        } else if (caret.start > 0) {
          field.value = field.value.slice(0, caret.start - 1) + field.value.slice(caret.start);
          placeCaret(field, caret.start - 1, caret);
        }
        field.dispatchEvent(
          new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })
        );
      } else if (key === 'Delete' && field && unmodified) {
        // Handle Delete: remove character after cursor (or selection)
        const caret = caretOf(field);
        if (caret.start !== caret.end) {
          field.value = field.value.slice(0, caret.start) + field.value.slice(caret.end);
          placeCaret(field, caret.start, caret);
        } else if (caret.start < field.value.length) {
          field.value = field.value.slice(0, caret.start) + field.value.slice(caret.start + 1);
          placeCaret(field, caret.start, caret);
        }
        field.dispatchEvent(
          new InputEvent('input', { bubbles: true, inputType: 'deleteContentForward' })
        );
      }

      element.dispatchEvent(new KeyboardEvent('keyup', buildKeyboardEventInit(key, mods, 'keyup')));

      if (delay > 0) {
        await sleep(delay);
      }
    }
  }

  private performClear(element: HTMLElement): void {
    // Not a silent success on an element with no value to clear: that is a
    // status signal that observes nothing.
    const arm = clearArm(element);
    if (!arm.ok) throw new ElementKindRefusalError(arm);
    arm.apply();
  }

  private async performSelect(element: HTMLElement, options?: SelectAction): Promise<void> {
    const arm = selectArm(element);
    if (!arm.ok) throw new ElementKindRefusalError(arm);

    // Validate that the caller provided a `value`. Without this guard, a
    // missing or misspelled key produces `[undefined]` below, the loop
    // matches no <option>, and the action returns success with the select
    // unchanged — an invisible failure mode.
    if (options?.value === undefined || options.value === null) {
      throw new ActionValidationError(
        "select action requires a 'value' parameter (string or string[]) — the option value(s) to select."
      );
    }

    // Handle Radix/headless combobox elements (render as <button> with
    // role="combobox"). Shared with the React relay path so the two cannot
    // disagree about the same element — see `control/combobox-select.ts`.
    if (arm.arm === 'combobox') {
      const outcome = await comboboxSelect(element, options);
      if (!outcome.ok) {
        // A dead end is a typed failure, never a resolved promise the caller
        // reports as success.
        throw new Error(outcome.message);
      }
      return;
    }
    const select = arm.control;

    const values = Array.isArray(options?.value) ? options.value : [options?.value];

    // Save the old value before any changes — needed for React's value tracker.
    // Raw live read (written back to the tracker, never emitted to a client).
    const previousValue = readLiveValue(select);

    if (!options?.additive) {
      for (const option of select.options) {
        option.selected = false;
      }
    }

    let selectedValue: string | undefined;
    for (const option of select.options) {
      const matchValue = options?.byLabel ? option.text : option.value;
      if (values.includes(matchValue)) {
        option.selected = true;
        selectedValue = option.value;
      }
    }

    // React uses _valueTracker to compare old vs new values when handling
    // change events. Setting option.selected updates the DOM value through
    // React's intercepted setter, which also updates the tracker — making
    // React think old === new and skip the onChange call.
    // Fix: reset the tracker to the previous value so React detects the diff.
    const tracker = (select as unknown as { _valueTracker?: { setValue(v: string): void } })
      ._valueTracker;
    if (tracker) {
      tracker.setValue(previousValue);
    }
    // Also try calling React's onChange handler directly via internal props.
    // React 18+ stores event handlers on __reactProps$<key> on the DOM element.
    const el = select as unknown as Record<string, unknown>;
    const reactPropsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
    if (reactPropsKey) {
      const props = el[reactPropsKey] as Record<string, unknown> | undefined;
      if (props?.onChange && typeof props.onChange === 'function') {
        const syntheticEvent = {
          target: select,
          currentTarget: select,
          type: 'change',
          bubbles: true,
          preventDefault: () => {},
          stopPropagation: () => {},
          nativeEvent: new Event('change'),
        };
        (props.onChange as (e: unknown) => void)(syntheticEvent);
        return; // React handler called directly, no need for native events
      }
    }

    // Use the native setter as well, for non-React environments
    if (selectedValue !== undefined) {
      const nativeSelectValueSetter = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        'value'
      )?.set;
      if (nativeSelectValueSetter) {
        nativeSelectValueSetter.call(select, selectedValue);
      }
    }

    // Dispatch events — React's event delegation will pick these up
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /**
   * Handle autocomplete inputs: type search text, wait for suggestions, then
   * click the matching suggestion — the one implementation both dispatchers
   * share (`combobox-select.ts` `autocompleteSelect`).
   */
  private async performAutocomplete(
    element: HTMLElement,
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

  private performFocus(element: HTMLElement): void {
    const arm = focusArm(element);
    if (!arm.ok) throw new ElementKindRefusalError(arm);
    // Read back: a browser silently ignores `focus()` on a node that cannot
    // take it (not rendered, inert). Reporting success then is a false green.
    // No synthetic `focus` event follows: a real `focus()` already fires
    // focus/focusin, and a second, bubbling one would run the page's handlers
    // twice on this arm and once on the relay's.
    if (!focusAndReadBack(element)) throw new FocusNotTakenError();
  }

  private performBlur(element: HTMLElement): void {
    // A real `blur()` fires blur/focusout itself, exactly as the relay's does.
    element.blur();
  }

  private async performScroll(
    element: HTMLElement,
    options?: ScrollAction
  ): Promise<{
    scrollInfo: {
      before: { scrollTop: number; scrollLeft: number };
      after: { scrollTop: number; scrollLeft: number };
      changed: boolean;
    };
  }> {
    const scrollTarget = this.findScrollableElement(element);
    const isSmooth = !!options?.smooth;

    // Capture pre-scroll state
    const before = { scrollTop: scrollTarget.scrollTop, scrollLeft: scrollTarget.scrollLeft };
    // `toElement`: the target is now (or already was) visible in its scroll context.
    let revealed = false;

    if (options?.toElement) {
      const target = document.querySelector<HTMLElement>(options.toElement);
      if (!target) {
        throw new ActionValidationError(
          `scroll toElement: no element matches "${options.toElement}"`
        );
      }
      const r = await scrollIntoViewVerified(target, { smooth: isSmooth, block: 'start' });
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

    // For smooth scrolling, wait for the animation to complete before capturing
    if (isSmooth) {
      await new Promise<void>((resolve) => {
        let lastTop = scrollTarget.scrollTop;
        let lastLeft = scrollTarget.scrollLeft;
        let stableFrames = 0;
        const check = () => {
          if (scrollTarget.scrollTop === lastTop && scrollTarget.scrollLeft === lastLeft) {
            stableFrames++;
            if (stableFrames >= 3) {
              resolve();
              return;
            }
          } else {
            stableFrames = 0;
            lastTop = scrollTarget.scrollTop;
            lastLeft = scrollTarget.scrollLeft;
          }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
        // Safety timeout: don't wait more than 1s
        setTimeout(resolve, 1000);
      });
    }

    // For non-smooth (instant) scrolls, yield one frame so the browser
    // applies the scroll position before we read it
    if (!isSmooth) {
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }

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

  private findScrollableElement(element: HTMLElement): HTMLElement {
    let current: HTMLElement | null = element;
    while (current && current !== document.body) {
      const style = getComputedStyle(current);
      const overflowY = style.overflowY;
      const overflowX = style.overflowX;
      const isScrollable =
        (overflowY === 'auto' ||
          overflowY === 'scroll' ||
          overflowX === 'auto' ||
          overflowX === 'scroll') &&
        (current.scrollHeight > current.clientHeight || current.scrollWidth > current.clientWidth);
      if (isScrollable) return current;
      current = current.parentElement;
    }
    // No scrollable ancestor: the page's own scroll container. That is the
    // body only where it really scrolls itself (the Tauri/SPA layout), never
    // merely because its content overflows it.
    return pageScrollContainer();
  }

  private performCheck(element: HTMLElement, checked: boolean): void {
    // Not a silent success on an element with no checked state: that is a
    // status signal that observes nothing.
    const arm = checkArm(element, checked);
    if (!arm.ok) throw new ElementKindRefusalError(arm);
    arm.apply();
  }

  private performToggle(element: HTMLElement): void {
    // Its checkbox, details/summary, dialog, aria-expanded and switch arms
    // (`./element-arms`). An element with none is refused, not clicked: a
    // generic click reported success over whatever the click did or did not do.
    const arm = toggleArm(element);
    if (!arm.ok) throw new ElementKindRefusalError(arm);
    arm.apply();
  }

  private performSetValue(element: HTMLElement, params?: Record<string, unknown>): void {
    // An element with no value to set used to fall through to a silent
    // success; a file <input> threw the browser's own error. Both are the
    // typed refusal now, matching the relay.
    const arm = setValueArm(element);
    if (!arm.ok) throw new ElementKindRefusalError(arm);
    const value = params?.value as string | undefined;
    if (value === undefined) {
      throw new ActionValidationError('setValue requires a "value" parameter');
    }
    arm.apply(value);
  }

  private performSubmit(element: HTMLElement): void {
    const arm = formOwnerArm(element, 'submit');
    if (!arm.ok) throw new ElementKindRefusalError(arm);
    // `requestSubmit()` fires the one cancelable `submit` event itself, so a
    // handler's `preventDefault` is honoured. A hand-dispatched `submit`
    // before it made every handler run twice.
    const refused = requestFormSubmit(arm.form, element);
    if (refused) throw new ActionValidationError(refused);
  }

  private performReset(element: HTMLElement): void {
    const arm = formOwnerArm(element, 'reset');
    if (!arm.ok) throw new ElementKindRefusalError(arm);
    // `reset()` fires the `reset` event itself; dispatching another made every
    // handler run twice.
    arm.form.reset();
  }

  private performDrag(
    sourceElement: HTMLElement,
    options?: DragAction
  ): Promise<{ warning?: string }> {
    return performDragSequence(sourceElement, options, (t) => this.resolveTargetElement(t));
  }

  /**
   * Resolve a drag target element from a target descriptor.
   */
  private resolveTargetElement(target: NonNullable<DragAction['target']>): HTMLElement | null {
    if (target.elementId) {
      const registered = this.registry.getElement(target.elementId);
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

  /**
   * The text input of an unregistered element's semantic id slug — an
   * ADDRESSING KEY input, not a name. Plan
   * `2026-11-24-ui-bridge-executor-find-label-reads-the-canonical-accessible-name`, D4.
   *
   * FROZEN. Agents, workflows and the runner hold executor ids across
   * releases, so this chain (`aria-label`, then `title`, then the scrubbed
   * text cut at 40) is kept byte-for-byte as it was at ui-bridge 69e61bbc,
   * pinned by `action-executor.id-stability.test.ts`. It is never displayed:
   * the row's `label` / `accessibleName` are the canonical accessible name
   * (`canonicalLabelFromName`). Do NOT "unify" it with that name — every id
   * where the two chains differ (`<label for>`, a wrapping `<label>`, an
   * `<img alt>`, the `derived` rung, text past 40 characters, whitespace)
   * would move.
   *
   * §4.6: the slug is derived from aria-label/title/textContent, so inside a
   * content-redaction boundary it would smuggle the secret out as an id.
   * Suppress it there — the element stays addressable by its structural
   * `tag`(-index) id.
   */
  private executorIdText(element: HTMLElement): string {
    return isContentRedacted(element)
      ? ''
      : readAriaLabelAttr(element) ||
          readTitleAttr(element) ||
          readScrubbedText(element, undefined, { maxLen: 40 }) ||
          '';
  }

  /**
   * Generate a deterministic, semantic ID for an unregistered element.
   *
   * Priority:
   *  1. data-ui-bridge-test-id attribute (the Item-10 pinning alias)
   *  2. data-testid attribute
   *  3. HTML id attribute (skip React auto-generated IDs like `:r1a:`)
   *  4. Semantic ID: {tagName}-{slugified executorIdText}[-{index}]
   *
   * The semantic fallback produces stable IDs across discover() calls as
   * long as the element's id text and DOM position don't change, making
   * them usable with executeAction(). It is only *mostly* stable: the
   * collision counter is first-free-integer in DOM-walk order, so two
   * same-slug siblings swap suffixes when the DOM reorders. Authors who need
   * a genuinely pinned id stamp `data-ui-bridge-test-id` — the same alias
   * `getBestIdentifier` (core/element-identifier.ts) and `useAutoRegister`
   * already honour above `data-testid`, honoured here so it works on the
   * unregistered-element path too.
   *
   * Note `data-ui-bridge-id` is deliberately NOT read here: it is an OUTPUT
   * the SDK stamps onto elements it has registered (see `useUIElement` /
   * `useAutoRegister`), and a registered element never reaches this function —
   * discover() uses its registry id. Reading it as an input would let one
   * verbatim author-supplied value name two elements with no collision
   * counter to separate them.
   */
  private getElementId(element: HTMLElement): string {
    // Item 10 alias — wins over everything, matching `getBestIdentifier`.
    const pinnedId = element.getAttribute('data-ui-bridge-test-id')?.trim();
    if (pinnedId) return pinnedId;

    const testId = element.getAttribute('data-testid');
    if (testId) return testId;

    const htmlId = element.id;
    if (htmlId && !/^:r[0-9a-z]+:$/i.test(htmlId)) return htmlId;

    // Build a semantic ID from the tag name + the frozen id text.
    const tag = element.tagName.toLowerCase();
    const slug = this.executorIdText(element)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 30);

    const base = slug ? `${tag}-${slug}` : tag;

    // Disambiguate: check how many identical IDs we've already cached
    if (!this.discoveryCache.has(base)) return base;

    // Look for a free numeric suffix
    let i = 1;
    while (this.discoveryCache.has(`${base}-${i}`)) i++;
    return `${base}-${i}`;
  }
}

// ---------------------------------------------------------------------------
// Action-error enrichment helpers
// ---------------------------------------------------------------------------

/**
 * Enrich raw browser events with severity, fingerprint, and source location.
 */
function enrichEvents(events: AnyCapturedEvent[]): ActionBrowserEvent[] {
  return events.map((event) => {
    const { severity, reason } = classifyEvent(event);
    const fingerprint = computeFingerprint(event);
    const stack = 'stack' in event ? (event as { stack?: string }).stack : undefined;
    return {
      event,
      severity,
      reason,
      fingerprint,
      sourceLocation: extractSourceLocation(stack),
    };
  });
}

/**
 * Compute error diff between before and after event snapshots.
 * "New" = fingerprints present after but not before.
 * "Resolved" = fingerprints present before but not after.
 */
function computeActionErrorDiff(
  fingerprintsBefore: Set<string>,
  eventsBefore: AnyCapturedEvent[],
  eventsAfter: AnyCapturedEvent[]
): ActionErrorDiff | undefined {
  const fingerprintsAfter = new Set(eventsAfter.map(computeFingerprint));

  // Find new fingerprints (in after but not in before)
  const newFingerprints = new Set<string>();
  for (const fp of fingerprintsAfter) {
    if (!fingerprintsBefore.has(fp)) newFingerprints.add(fp);
  }

  // Find resolved fingerprints (in before but not in after)
  const resolvedFingerprints = new Set<string>();
  for (const fp of fingerprintsBefore) {
    if (!fingerprintsAfter.has(fp)) resolvedFingerprints.add(fp);
  }

  // No changes — skip the diff entirely
  if (newFingerprints.size === 0 && resolvedFingerprints.size === 0) {
    return undefined;
  }

  // Build enriched lists: pick representative event per fingerprint
  const newErrors = enrichEvents(
    eventsAfter.filter((e) => newFingerprints.has(computeFingerprint(e)))
  );
  const resolvedErrors = enrichEvents(
    eventsBefore.filter((e) => resolvedFingerprints.has(computeFingerprint(e)))
  );

  // Deduplicate: keep one per fingerprint
  const deduped = (list: ActionBrowserEvent[]) => {
    const seen = new Set<string>();
    return list.filter((e) => {
      if (seen.has(e.fingerprint)) return false;
      seen.add(e.fingerprint);
      return true;
    });
  };

  const dedupedNew = deduped(newErrors);
  const dedupedResolved = deduped(resolvedErrors);

  const countErrors = (list: ActionBrowserEvent[]) =>
    list.filter((e) => e.severity === 'crash' || e.severity === 'error').length;

  return {
    newErrors: dedupedNew,
    resolvedErrors: dedupedResolved,
    errorDelta: countErrors(dedupedNew) - countErrors(dedupedResolved),
  };
}

/**
 * The props of the nearest React component (function / class / forwardRef /
 * memo) that OWNS this DOM element — the component's own props, not the host
 * element's DOM props that `extractReactState` reports. `null` when the
 * element is not React-managed or no component fiber owns it. Used by the
 * component capture (`control/component-capture.ts`).
 *
 * §4.6, fail closed: a component's props can carry the cleartext of ANY input
 * it renders (`<SecretField secret="…">` wrapping a password input), so the
 * verdict is taken over the owning component's whole host subtree, not the
 * element asked about. Every prop VALUE collapses to the sentinel unless the
 * subtree was enumerated completely and no node in it — nor any DOM below
 * those nodes — is value-redacted (a password input or a `data-bridge-redact`
 * boundary).
 */
export function extractOwnerComponentProps(element: Element): Record<string, unknown> | null {
  const host = hostFiberOf(element);
  if (!host) return null;
  const owner = owningComponentFiber(host);
  return owner ? extractComponentFiberProps(owner, element) : null;
}

/**
 * The props of a given component fiber (normalised to its current half),
 * scrubbed under the fail-closed verdict over THAT fiber's host subtree —
 * the same rule as {@link extractOwnerComponentProps}. `anchor` is the DOM
 * node whose own verdict applies when the subtree is clear. The component
 * capture uses it for a registered component's own fiber.
 */
export function extractComponentFiberProps(
  fiber: FiberLike,
  anchor: Element
): Record<string, unknown> {
  const owner = currentFiber(fiber) ?? fiber;
  const raw = (owner as { memoizedProps?: unknown }).memoizedProps;
  const props = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return scrubReactProps(
    safeSerialize(props, new WeakSet<object>(), 0, true) as Record<string, unknown>,
    ownerSubtreeVerdict(owner, anchor)
  );
}

/** Max fibers visited when enumerating an owner's host subtree. */
const OWNER_SUBTREE_FIBER_BUDGET = 5000;

/** Max DOM elements scanned below the owner's hosts (non-React DOM included). */
export const OWNER_SUBTREE_DOM_BUDGET = 20000;

/**
 * The fail-closed VALUE verdict over a component's host subtree: redacted
 * when the enumeration is incomplete (fiber or DOM budget spent), or any host
 * — or any DOM element below one, React-managed or not — is a password
 * input, sits in or holds a `data-bridge-redact` boundary, hosts an OPEN
 * shadow root, or is a custom element (a tag with `-`, which may hold a
 * CLOSED shadow root — `element.shadowRoot` is `null` for those, so this scan
 * cannot see inside).
 */
function ownerSubtreeVerdict(owner: FiberLike, anchor: Element): RedactionVerdict {
  const { elements, exhausted } = hostElementsUnder(owner, OWNER_SUBTREE_FIBER_BUDGET);
  if (exhausted || elements.length === 0) return verdictFailClosed();
  const opaque = (el: Element): boolean =>
    isValueRedacted(el as HTMLElement) || el.shadowRoot !== null || el.tagName.includes('-');
  // Hosts come in pre-order, so a nested host was already scanned as a DOM
  // descendant of its ancestor host: `seen` keeps the scan linear, and the
  // TreeWalker stops the moment the budget is spent (no full NodeList).
  const seen = new Set<Element>();
  for (const node of elements) {
    if (opaque(node)) return verdictFailClosed();
    if (seen.has(node)) continue;
    const doc = node.ownerDocument;
    if (!doc?.createTreeWalker) return verdictFailClosed();
    const walker = doc.createTreeWalker(node, 1 /* NodeFilter.SHOW_ELEMENT */);
    for (let below = walker.nextNode(); below; below = walker.nextNode()) {
      if (seen.size >= OWNER_SUBTREE_DOM_BUDGET) return verdictFailClosed();
      seen.add(below as Element);
      if (opaque(below as Element)) return verdictFailClosed();
    }
  }
  return verdictOf(anchor as HTMLElement);
}

/**
 * Create an action executor
 */
export function createActionExecutor(
  registry: UIBridgeRegistry,
  consoleCapture?: BrowserEventCapture
): ActionExecutor {
  return new DefaultActionExecutor(registry, consoleCapture);
}

// ---------------------------------------------------------------------------
// Server-side batch execution (POST /ui-bridge/batch)
// ---------------------------------------------------------------------------

/** Maximum batch size accepted by the server. */
export const MAX_BATCH_SIZE = 50;

/**
 * Execute multiple UI Bridge operations in a single HTTP round-trip via the
 * server-side batch endpoint (`POST /ui-bridge/batch`).
 *
 * This is distinct from the SDK's `controlBatch` command
 * (`./control-batch.ts`), which runs action / componentAction / wait / snapshot
 * steps in the page. This function sends operations to the Rust relay server, which dispatches each operation through its
 * standard IPC path (including circuit breaker, concurrency, and timeout logic).
 *
 * @param baseUrl - Base URL of the UI Bridge server (e.g., "http://localhost:1420")
 * @param operations - Array of operations to execute
 * @param options - Optional settings (stopOnError)
 * @returns The batch response with per-operation results and timing
 *
 * @example
 * ```ts
 * const response = await batch('http://localhost:1420', [
 *   { id: 'op1', operation: 'discover', params: { interactiveOnly: true } },
 *   { id: 'op2', operation: 'get_elements' },
 * ], { stopOnError: true });
 * ```
 */
export async function batch(
  baseUrl: string,
  operations: ServerBatchOperation[],
  options?: ServerBatchOptions
): Promise<ServerBatchResponse> {
  if (operations.length > MAX_BATCH_SIZE) {
    throw new Error(`Batch size ${operations.length} exceeds maximum of ${MAX_BATCH_SIZE}`);
  }

  const url = `${baseUrl.replace(/\/+$/, '')}/ui-bridge/batch`;
  const body = JSON.stringify({
    operations,
    stopOnError: options?.stopOnError ?? false,
  });

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let detail: string;
    try {
      const parsed = JSON.parse(text);
      detail = parsed.error ?? parsed.data?.error ?? text;
    } catch {
      detail = text;
    }
    throw new Error(`Batch request failed (HTTP ${response.status}): ${detail}`);
  }

  const json = await response.json();

  // The server wraps the real payload in ApiResponse { success, data, error }
  const payload = json.data ?? json;
  return {
    success: payload.success,
    results: payload.results,
    totalDurationMs: payload.totalDurationMs,
  };
}

// ---------------------------------------------------------------------------
// Control batch execution (POST /ui-bridge/control/batch)
// ---------------------------------------------------------------------------

/**
 * Execute a sequence of element actions via the control batch endpoint
 * (`POST /ui-bridge/control/batch`).
 *
 * Unlike the lower-level `batch()` helper (which dispatches arbitrary IPC
 * operations), `controlBatch()` accepts simplified action steps with
 * `elementId` / `action` / `params` and returns per-step timing plus a
 * snapshot diff showing which element IDs were added or removed.
 *
 * @param baseUrl - Base URL of the UI Bridge server (e.g., "http://localhost:1420")
 * @param steps - Array of action steps to execute
 * @param options - Optional settings
 * @returns The batch response with per-step results, timing, and snapshot diff
 *
 * @example
 * ```ts
 * const response = await controlBatch('http://localhost:1420', [
 *   { elementId: 'btn-save', action: 'click' },
 *   { elementId: 'input-name', action: 'type', params: { text: 'Alice' } },
 * ], { stopOnError: true });
 * ```
 */
export async function controlBatch(
  baseUrl: string,
  steps: ControlBatchStep[],
  options?: { stopOnError?: boolean }
): Promise<ControlBatchResponse> {
  if (steps.length > MAX_BATCH_SIZE) {
    throw new Error(`Batch size ${steps.length} exceeds maximum of ${MAX_BATCH_SIZE}`);
  }

  const url = `${baseUrl.replace(/\/+$/, '')}/ui-bridge/control/batch`;
  const body = JSON.stringify({
    steps,
    stopOnError: options?.stopOnError ?? true,
  });

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let detail: string;
    try {
      const parsed = JSON.parse(text);
      // Handle structured batch_size_exceeded error
      const errorData = parsed.error ? JSON.parse(parsed.error) : parsed.data;
      if (errorData?.error === 'batch_size_exceeded') {
        throw new Error(
          `Batch size exceeded: max ${errorData.max}, received ${errorData.received}`
        );
      }
      detail = parsed.error ?? parsed.data?.error ?? text;
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('Batch size exceeded')) throw e;
      detail = text;
    }
    throw new Error(`Control batch request failed (HTTP ${response.status}): ${detail}`);
  }

  const json = await response.json();
  const payload = json.data ?? json;

  return {
    success: payload.success ?? json.success,
    results: payload.results ?? [],
    totalMs: payload.totalMs ?? 0,
    snapshotDiff: payload.snapshotDiff ?? null,
    stoppedEarly: payload.stoppedEarly ?? false,
  };
}
