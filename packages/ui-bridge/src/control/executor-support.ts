/**
 * Action executor support — the leaf module
 *
 * The module-level helpers, constants and error classes the executor modules
 * share (`./action-executor`, `./executor-find`, `./executor-element-action`,
 * `./executor-element-verbs`, `./executor-component-action`). A LEAF: it
 * imports no other executor module, because a `class X extends
 * ActionValidationError` evaluated inside an import cycle can meet its base
 * class in the temporal dead zone at module load. `./action-executor`
 * re-exports every name that was public before the split (plan
 * `2026-12-14-game-bridge-residue-followups`, Phase 11a).
 */

import { BUILT_IN_ACTION_VERBS } from '../core/action-verbs';
import { NO_SCROLL_EFFECT } from './scroll-visibility';
// The ONE element-action wait, shared with the React relay's
// `executeElementAction` (plan
// `2026-12-08-the-ui-bridge-relay-drops-the-wait-an-element-action-asks-for`).
import {
  CLICK_LIKE_ACTIONS,
  actionVisibilityReason,
  blockedMessage,
  getClickRefusal,
  refusedWhenNativelyDisabled,
  type BlockedReading,
  type ClickDisabledSignals,
  type VisibilityReason,
} from './action-wait';
import type { ElementState, RegisteredElement } from '../core/types';
import { isInteractionBlocked, readInteractionBlockers } from '../core/a11y';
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
import { NON_PRINTABLE_KEYS, type KeyModifiers } from '../core/key-events';
import { buildActionFailureDetails } from '../diagnostics';
import { takesFilesUnrendered } from './set-files';
import { readLiveValue, resetValueTracker, setNativeValue } from './value-mutation';
import { describeUnknownAction, type UnknownActionHint } from './actionVocabulary';
import { type ForcedHoverActionReport, type ForcedPseudoReport } from './forced-hover';
import { sdkDispatch } from '../core/sdk-dispatch';
// The ONE inferrer and verb table (plan
// `2026-11-09-an-elements-advertised-verbs-depend-on-which-path-found-it`).
import { isTypedWithKeys } from '../core/element-kind';
import {
  ELEMENT_KIND_REFUSAL,
  type ElementKindRefusal,
  type GeometryPointerRefusal,
} from './element-arms';

/**
 * Set of supported built-in action names for early validation.
 */
export const SUPPORTED_ACTIONS: ReadonlySet<string> = BUILT_IN_ACTION_VERBS;

/**
 * Unknown-action refusal for one element: lists the element's own verbs
 * (advertised `actions` + custom actions; the built-in list when it advertises
 * none, which is then genuinely what it accepts) and a "did you mean" drawn
 * only from that list — see `./actionVocabulary`.
 */
export function unknownActionHintFor(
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
export function validRequestId(request: { requestId?: unknown } | undefined): string | undefined {
  return typeof request?.requestId === 'string' ? request.requestId : undefined;
}

/**
 * The folded "anything blocks interaction" predicate, for the interactability
 * pre-checks. `ElementState` carries the signals UNFOLDED (`disabled` /
 * `ariaDisabled`, plus the computed `pointerEvents` under `computedStyles`);
 * this is the one place that still wants the OR. It is exactly
 * `!ElementState.enabled` because both derive from `isInteractionBlocked`.
 */
export function isDisabled(element: HTMLElement | SVGElement): boolean {
  return isInteractionBlocked(readInteractionBlockers(element));
}

/** What `hover`, `hoverClick` and `unhover` return from dispatch, before it is lifted to `forcedHover`. */
export interface ForcedHoverResult {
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
export const appliedBeforeFailure = new WeakMap<Error, ForcedPseudoReport>();

/** The `forcedHover` field of a failure response: what was applied and/or released. */
export function forcedHoverOnFailure(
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

export function isForcedHoverResult(action: string, result: unknown): result is ForcedHoverResult {
  return (
    FORCED_HOVER_ACTIONS.has(action) &&
    typeof result === 'object' &&
    result !== null &&
    'forcedHover' in result
  );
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
export function requestFormSubmit(
  form: HTMLFormElement,
  target: HTMLElement | SVGElement
): string | null {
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
 * Error subclass used to carry structured disabled-state details out through
 * the throw → catch path in `executeAction` without changing every other
 * error site. The catch block reads `.elementState` off the error and
 * forwards it onto the response when present.
 */
export class ElementDisabledError extends Error {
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
 * Error subclass carrying the visibility discriminator out through the
 * throw → catch path in `executeAction`, mirroring `ElementDisabledError`.
 */
export class ElementNotVisibleError extends Error {
  readonly visibilityReason: VisibilityReason;
  constructor(message: string, visibilityReason: VisibilityReason) {
    super(message);
    this.name = 'ElementNotVisibleError';
    this.visibilityReason = visibilityReason;
  }
}

/**
 * A click-like action refused because another element was measured covering its
 * target ({@link refuseWhenBlocked}). `afterHover` is a `hoverClick` refused
 * once its hover was already applied: the page changed, so the hold is
 * released with the response instead of kept for a retry.
 */
export class ElementBlockedError extends Error {
  readonly occludedBy: string;
  readonly occludedPct: number;
  readonly afterHover: boolean;
  constructor(action: string, reading: BlockedReading, afterHover = false) {
    super(blockedMessage(action, reading));
    this.name = 'ElementBlockedError';
    this.occludedBy = reading.occludedBy;
    this.occludedPct = reading.occludedPct;
    this.afterHover = afterHover;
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
export function assertActionable(
  element: HTMLElement | SVGElement,
  action: string,
  custom: boolean
): void {
  const clickLike = CLICK_LIKE_ACTIONS.has(action);
  const visibilityReason = takesFilesUnrendered(element, action, custom)
    ? null
    : actionVisibilityReason(element, action);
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
 * A geometry element's `pointerTarget` reader refused a pointer verb
 * (`entity_occluded`, `entity_offscreen`, …): nothing was dispatched. The
 * outer catch in `executeAction` hoists `code` to the response's `code`, as a
 * component refusal's is, and puts `fields` in `failureDetails.context`.
 */
export class GeometryPointerRefusalError extends ActionValidationError {
  readonly refusal = 'geometry-pointer' as const;
  readonly code: string;
  readonly fields: Record<string, unknown>;

  constructor(refusal: GeometryPointerRefusal) {
    super(refusal.message);
    this.name = 'GeometryPointerRefusalError';
    this.code = refusal.code;
    this.fields = refusal.fields ?? {};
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
export function assertParamsPassGate(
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
export function paramGateFailureDetails(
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
 * A key's edit to a text field's value: written through the native prototype
 * setter, with React's `_valueTracker` reset to the value before the edit
 * (`./value-mutation.ts`, the path `type` and `setValue` take), so the
 * `input` event that follows reaches a React-controlled input's `onChange`.
 * An assignment to `field.value` went through the instance setter React
 * installs, which updated the tracker too, so React saw no change and put its
 * own value back.
 */
function writeKeyEdit(field: HTMLInputElement | HTMLTextAreaElement, next: string): void {
  // Raw live read: written back to the tracker, never emitted to a client.
  const prior = readLiveValue(field);
  setNativeValue(field, next);
  resetValueTracker(field, prior);
}

/**
 * The edit one `sendKeys` key makes to a text field's value, and the `input`
 * event that reports it. A dispatched key event never edits a field by
 * itself, so the edit is made here, between the key's keypress and its keyup:
 * a printable key is inserted at the caret, over any selection; `Backspace`
 * and `Delete` remove the selection, else the character before or after the
 * caret. A key held with Ctrl, Alt or Meta, and any other key, edits nothing.
 *
 * The executor's `sendKeys` and the React relay's both call this, so a key
 * writes the same value, and fires the same `input` event, on either door.
 */
export function applyKeyToTextField(
  field: HTMLInputElement | HTMLTextAreaElement,
  key: string,
  modifiers: KeyModifiers
): void {
  if (modifiers.ctrl || modifiers.alt || modifiers.meta) return;
  if (key.length === 1 && !NON_PRINTABLE_KEYS.has(key)) {
    const caret = caretOf(field);
    writeKeyEdit(field, field.value.slice(0, caret.start) + key + field.value.slice(caret.end));
    placeCaret(field, caret.start + 1, caret);
    field.dispatchEvent(
      new InputEvent('input', { bubbles: true, data: key, inputType: 'insertText' })
    );
  } else if (key === 'Backspace') {
    // Remove the selection, else the character before the caret.
    const caret = caretOf(field);
    if (caret.start !== caret.end) {
      writeKeyEdit(field, field.value.slice(0, caret.start) + field.value.slice(caret.end));
      placeCaret(field, caret.start, caret);
    } else if (caret.start > 0) {
      writeKeyEdit(field, field.value.slice(0, caret.start - 1) + field.value.slice(caret.start));
      placeCaret(field, caret.start - 1, caret);
    }
    field.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })
    );
  } else if (key === 'Delete') {
    // Remove the selection, else the character after the caret.
    const caret = caretOf(field);
    if (caret.start !== caret.end) {
      writeKeyEdit(field, field.value.slice(0, caret.start) + field.value.slice(caret.end));
      placeCaret(field, caret.start, caret);
    } else if (caret.start < field.value.length) {
      writeKeyEdit(field, field.value.slice(0, caret.start) + field.value.slice(caret.start + 1));
      placeCaret(field, caret.start, caret);
    }
    field.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'deleteContentForward' })
    );
  }
}

// The refusals below are the executor's, and the React relay answers the same
// requests with the same words, so the two doors refuse one request one way.

/** Why a `select` cannot run: it names no option `value`. */
export const SELECT_VALUE_REQUIRED_MESSAGE =
  "select action requires a 'value' parameter (string or string[]) — the option value(s) to select.";

/** Why a `setValue` cannot run: it carries no `value`, or a `null` one. */
export const SET_VALUE_REQUIRED_MESSAGE = 'setValue requires a "value" parameter';

/**
 * Why a `sendKeys` cannot run: it carries no non-empty `keys` array, or it
 * carries a string `keys` or a `text`. A `keys` array is the one spelling: a
 * string's characters are not keys (`"Enter"` would be E-n-t-e-r, while the
 * array element `"Enter"` is the Enter key), and characters belong to `type`.
 */
export const SEND_KEYS_KEYS_REQUIRED_MESSAGE =
  "sendKeys action requires a non-empty 'keys' array of key names or {key: '<KeyName>', modifiers?} descriptors, e.g. { keys: ['h', 'i'] } or { keys: [{ key: 'Enter' }] }. It takes no string 'keys' and no 'text': to type characters into a field, use the 'type' action with 'text'.";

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
  'setFiles',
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
export function pickRefreshFields(
  action: string,
  state: ElementState
): Partial<ElementState> | undefined {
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
