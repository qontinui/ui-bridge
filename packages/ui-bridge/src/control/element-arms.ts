/**
 * Which arm of a built-in verb runs on an element — or the typed element-kind
 * refusal when none does.
 *
 * Shared by both web dispatchers, `DefaultActionExecutor`
 * (`action-executor.ts`) and the relay's `executeElementAction`
 * (`react/commandHandlers.ts`), so one element gets one answer whichever door
 * it was driven through — the arrangement `combobox-select.ts` and
 * `resolveOwnerForm` set. Before this module the two disagreed: the relay
 * refused `setValue` on a `<select>` and `check` on `role="switch"`, had no
 * details, dialog or `aria-expanded` toggle and no `autocomplete`, and turned a
 * form-less `submit` into a click; the executor reported success for `clear`
 * and `check` on elements they never touched, and clicked any element it was
 * asked to `toggle`.
 *
 * Each arm keys on the predicate `core/element-kind.ts` advertises the verb
 * from — its structural half, or the role its kind table names — so a verb is
 * advertised exactly where an arm takes it. `element-kind.oracle.test.ts`
 * holds the arms and the table to each other on every DOM spelling.
 *
 * An outcome is a VALUE, not a throw: the executor throws its own typed error
 * from a refusal, and the relay returns its own failure envelope. Both carry
 * {@link ELEMENT_KIND_REFUSAL} as `failureDetails.context.refusal`, the marker
 * a caller keys on instead of the message.
 */

import {
  ariaCheckedClickMode,
  checkableInput,
  clearControl,
  disclosureDetails,
  focusable,
  formattedValueInput,
  hasClickToggledState,
  hasExpandedState,
  nativeDialog,
  resolveOwnerForm,
  textEntryControl,
  typeControl,
  valueControl,
} from '../core/element-kind';
import { sdkDispatch } from '../core/sdk-dispatch';
import { isGeometryPointerVerb, type GeometryRegisteredElement } from '../core/geometry-element';
import type { ActuationPath, CustomAction } from '../core/types';
import { isComboboxLike } from './combobox-select';
import { applyValueMutation } from './value-mutation';
import { sleep } from './sleep';

/** The marker an element-kind refusal carries as `failureDetails.context.refusal`. */
export const ELEMENT_KIND_REFUSAL = 'element-kind';

/** A built-in verb has no arm for this element: nothing was dispatched. */
export interface ElementKindRefusal {
  readonly ok: false;
  readonly refusal: typeof ELEMENT_KIND_REFUSAL;
  /** Names the verb, the element and what the verb applies to. */
  readonly message: string;
}

/** An arm that runs (`ok: true`, with what it needs), or the refusal. */
export type ArmOutcome<T> = ({ readonly ok: true } & T) | ElementKindRefusal;

/** `<input type="file">`, `<div role="slider">`, `<button>` — the element as a caller would recognise it. */
export function describeElement(element: Element): string {
  const tag = element.localName;
  // Echo: the attribute as the author wrote it, so the caller recognises it.
  const role = element.getAttribute('role');
  if (role) return `<${tag} role="${role}">`;
  if (element instanceof HTMLInputElement) return `<input type="${element.type}">`;
  return `<${tag}>`;
}

function refused(action: string, element: Element, appliesTo: string): ElementKindRefusal {
  return {
    ok: false,
    refusal: ELEMENT_KIND_REFUSAL,
    message: `${action} is not supported on ${describeElement(element)} — it applies to ${appliesTo}.`,
  };
}

const TEXT_ENTRY_TARGETS =
  'a text <input> (text, search, email, url, tel, password or number) or a <textarea>';

const FORMATTED_VALUE_TARGETS = 'a date, time or colour <input>';

/** `autocomplete`: the text field it types the search text into. */
export function textEntryArm(
  element: HTMLElement | SVGElement,
  action: 'autocomplete'
): ArmOutcome<{ control: HTMLInputElement | HTMLTextAreaElement }> {
  const control = textEntryControl(element);
  return control ? { ok: true, control } : refused(action, element, TEXT_ENTRY_TARGETS);
}

/** How a `type` writes its text ({@link typeArm}). */
export interface TypeApplyOptions {
  /** Empty a text field before appending (`clear: true`). */
  clearFirst: boolean;
  /**
   * Milliseconds between characters, as `readTypeDelay` (`./type-delay`) read
   * `delay`. Above 0, a text field is written one character at a time, each
   * with its full event sequence, with this wait between them. A date, time
   * or colour `<input>` is written whole and ignores it.
   */
  delayMs: number;
}

/**
 * `type`: append the text to a text field, or — on a date, time or colour
 * `<input>`, whose value the browser sanitizes whole — make the text its whole
 * value. Every write runs through `applyValueMutation`, so each emits the full
 * focus → input → onChange → change sequence; no switch turns those events
 * off, because a page whose state missed them would drift from its DOM.
 */
export function typeArm(element: HTMLElement | SVGElement): ArmOutcome<{
  /** A date, time or colour `<input>`: written whole, so `delay` means nothing to it. */
  writesWhole: boolean;
  apply: (text: string, options: TypeApplyOptions) => Promise<void>;
}> {
  const control = typeControl(element);
  if (!control) {
    return refused('type', element, `${TEXT_ENTRY_TARGETS} or ${FORMATTED_VALUE_TARGETS}`);
  }
  const whole = formattedValueInput(control) !== null;
  return {
    ok: true,
    writesWhole: whole,
    apply: async (text, { clearFirst, delayMs }) => {
      if (whole || delayMs <= 0 || text.length <= 1) {
        applyValueMutation(control, {
          value: text,
          mode: whole ? 'replace' : clearFirst ? 'clear-then-append' : 'append',
          blur: false,
        });
        return;
      }
      // One character at a time, by code point, so a surrogate pair is never split.
      const characters = Array.from(text);
      for (let i = 0; i < characters.length; i++) {
        if (i > 0) await sleep(delayMs);
        applyValueMutation(control, {
          value: characters[i] ?? '',
          mode: i === 0 && clearFirst ? 'clear-then-append' : 'append',
          blur: false,
        });
      }
    },
  };
}

/**
 * `clear`: empty a text field, a date, time or colour `<input>` (a colour has
 * no empty value and returns to `#000000`), or a file `<input>`'s selection.
 */
export function clearArm(element: HTMLElement | SVGElement): ArmOutcome<{ apply: () => void }> {
  const control = clearControl(element);
  if (!control) {
    return refused(
      'clear',
      element,
      `${TEXT_ENTRY_TARGETS}, ${FORMATTED_VALUE_TARGETS}, or a file <input>`
    );
  }
  return {
    ok: true,
    apply: () => applyValueMutation(control, { value: '', mode: 'clear', blur: false }),
  };
}

/** `setValue`: how to write a whole value into this element. */
export function setValueArm(
  element: HTMLElement | SVGElement
): ArmOutcome<{ apply: (value: string) => void }> {
  const control = valueControl(element);
  if (control) {
    return {
      ok: true,
      apply: (value) => applyValueMutation(control, { value, mode: 'replace', blur: false }),
    };
  }
  if (element instanceof HTMLSelectElement) {
    return {
      ok: true,
      apply: (value) => {
        element.value = value;
        element.dispatchEvent(new Event('change', { bubbles: true }));
      },
    };
  }
  return refused(
    'setValue',
    element,
    `${TEXT_ENTRY_TARGETS}, a range, colour, date or time <input>, or a <select>`
  );
}

/**
 * `focus`: a node `focus()` can move focus to ({@link focusable}). Checked
 * BEFORE `focus()` is called, so a node that cannot take focus gets the typed
 * element-kind refusal, naming the verb, rather than a dispatched
 * `focus_not_taken`. The read-back after the call (`focusAndReadBack`) still
 * decides whether a focusable node actually took it.
 */
export function focusArm(element: HTMLElement | SVGElement): ArmOutcome<Record<never, never>> {
  return focusable(element)
    ? { ok: true }
    : refused(
        'focus',
        element,
        'a focusable element: a link, a form control, an element carrying tabindex, ' +
          'a contenteditable editing host, or a shadow host that delegates focus'
      );
}

/** `select`: a native `<select>`, or a combobox driven through its popup. */
export function selectArm(
  element: HTMLElement | SVGElement
): ArmOutcome<{ arm: 'native'; control: HTMLSelectElement } | { arm: 'combobox' }> {
  if (element instanceof HTMLSelectElement) return { ok: true, arm: 'native', control: element };
  if (isComboboxLike(element)) return { ok: true, arm: 'combobox' };
  return refused(
    'select',
    element,
    'a <select> or a combobox (role="combobox", or a control carrying aria-haspopup="listbox", ' +
      'or an aria-haspopup whose aria-controls / aria-owns is a role="listbox")'
  );
}

/**
 * `el.click()` for an HTML element, inside the SDK dispatch scope. An SVG node
 * has no `click()`, so it gets a bubbling, cancelable, composed `MouseEvent`
 * click built with its own realm's constructor (its document's window, else
 * this realm's), so a listener in that realm sees its own `MouseEvent`. No
 * `view`, for the reason the note on `createMouseEvent` in `pointer-input.ts`
 * measures: under vitest's jsdom environment every candidate `view` throws
 * "member view is not of type Window", so every such click would fail there.
 */
function dispatchClick(el: HTMLElement | SVGElement): void {
  sdkDispatch(() => {
    if ('click' in el) {
      el.click();
      return;
    }
    const Click = el.ownerDocument.defaultView?.MouseEvent ?? MouseEvent;
    el.dispatchEvent(new Click('click', { bubbles: true, cancelable: true, composed: true }));
  });
}

/** What `check`, `uncheck` and `toggle` do to this element: a press, or a state written by script. */
interface CheckedStateArm {
  apply: () => void;
  /** Read before {@link apply} runs. */
  path: Extract<ActuationPath, 'pointer-sequence' | 'programmatic-state'>;
}

/**
 * `check` / `uncheck`. A checkbox or radio `<input>` is set directly; an ARIA
 * switch, checkbox or menu checkbox item is clicked when `aria-checked`
 * disagrees, as a user would. An ARIA radio or menu radio item can be checked
 * but never unchecked by clicking it ({@link ariaCheckedClickMode}).
 */
export function checkArm(
  element: HTMLElement | SVGElement,
  checked: boolean
): ArmOutcome<CheckedStateArm> {
  const input = checkableInput(element);
  if (input) {
    return {
      ok: true,
      path: 'programmatic-state',
      apply: () => {
        if (input.checked === checked) return;
        input.checked = checked;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      },
    };
  }
  const mode = ariaCheckedClickMode(element);
  if (mode === 'flip' || (mode === 'select-only' && checked)) {
    const clicks = () => (element.getAttribute('aria-checked') === 'true') !== checked;
    return {
      ok: true,
      // Already in the asked state: nothing is pressed.
      path: clicks() ? 'pointer-sequence' : 'programmatic-state',
      apply: () => {
        if (clicks()) dispatchClick(element);
      },
    };
  }
  return refused(
    checked ? 'check' : 'uncheck',
    element,
    checked
      ? 'a checkbox or radio <input>, or role="checkbox", "switch", "menuitemcheckbox", ' +
          '"radio" or "menuitemradio"'
      : 'a checkbox or radio <input>, or role="checkbox", "switch" or "menuitemcheckbox"'
  );
}

/**
 * `toggle`. Every arm flips a state the element has; an element with none is
 * refused rather than clicked, so a toggle that changed nothing never reports
 * success.
 */
export function toggleArm(element: HTMLElement | SVGElement): ArmOutcome<CheckedStateArm> {
  // A checkbox <input>: flip `checked` and fire `change`.
  const input = checkableInput(element);
  if (input?.type === 'checkbox') {
    return {
      ok: true,
      path: 'programmatic-state',
      apply: () => {
        input.checked = !input.checked;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      },
    };
  }

  // `<details>`, or the `<summary>` that opens one: flip the `open` property
  // (not the attribute, so React's controlled pattern does not diverge from the
  // DOM) and fire the native `toggle` event onToggle listeners expect.
  const details = disclosureDetails(element);
  if (details) {
    return {
      ok: true,
      path: 'programmatic-state',
      apply: () => {
        details.open = !details.open;
        details.dispatchEvent(new Event('toggle', { bubbles: false }));
      },
    };
  }

  // `<dialog>`: showModal() / close() are the idiomatic API.
  const dialog = nativeDialog(element);
  if (dialog) {
    return {
      ok: true,
      path: 'programmatic-state',
      apply: () => {
        if (dialog.open) {
          dialog.close();
        } else if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          // Rare: a polyfilled <dialog> without showModal — just flip the
          // attribute so downstream consumers see the state change.
          dialog.setAttribute('open', '');
          dialog.dispatchEvent(new Event('close', { bubbles: false }));
        }
      },
    };
  }

  // Anything carrying aria-expanded (disclosure buttons): flip the attribute so
  // screen readers reflect the state, then click so the framework's own handler
  // runs and manages the region it controls.
  if (hasExpandedState(element)) {
    return {
      ok: true,
      path: 'programmatic-state',
      apply: () => {
        const next = element.getAttribute('aria-expanded') === 'true' ? 'false' : 'true';
        element.setAttribute('aria-expanded', next);
        dispatchClick(element);
      },
    };
  }

  // An ARIA switch, checkbox or menu checkbox item, and a toggle button
  // (aria-pressed), flip on click: the framework's own handler owns the state,
  // so the click is the gesture, and the attribute follows it. A radio or menu
  // radio item only selects, so it is refused here.
  if (hasClickToggledState(element)) {
    return { ok: true, path: 'pointer-sequence', apply: () => dispatchClick(element) };
  }

  return refused(
    'toggle',
    element,
    'a checkbox <input>, <details> or its <summary>, <dialog>, a control carrying ' +
      'aria-expanded or aria-pressed, or role="checkbox", "switch" or "menuitemcheckbox"'
  );
}

/** `submit` / `reset`: the form they act on — the element's own, or its owner. */
export function formOwnerArm(
  element: HTMLElement | SVGElement,
  action: 'submit' | 'reset'
): ArmOutcome<{ form: HTMLFormElement }> {
  const form = resolveOwnerForm(element);
  return form
    ? { ok: true, form }
    : refused(
        action,
        element,
        'a <form>, or an element inside one or owned by one through form="…" — this one has no owner form'
      );
}

/**
 * `click`: where the click lands. A native `click()` on a `<details>` toggles
 * nothing — only its `<summary>` is the activation target — so a `<details>`
 * is retargeted to its first `<summary>`; one with none is refused, naming
 * `toggle` as the route. Every other element is clicked as itself.
 */
export function clickTargetArm(
  element: HTMLElement | SVGElement
): ArmOutcome<{ target: HTMLElement | SVGElement }> {
  if (element instanceof HTMLDetailsElement) {
    const summary = Array.from(element.children).find((c) => c.localName === 'summary');
    if (summary) return { ok: true, target: summary as HTMLElement };
    return refused(
      'click',
      element,
      'a <details> that has a <summary> (use the toggle verb to open or close this one)'
    );
  }
  return { ok: true, target: element };
}

/**
 * A geometry element's custom action was refused before dispatch: its reading
 * says it is not rendered (`visibilityReason: 'hidden'`, a 3D object whose
 * `visible` is off). Nothing was dispatched.
 */
export interface GeometryNotRenderedRefusal {
  readonly ok: false;
  readonly refusal: 'not-rendered';
  readonly visibilityReason: 'hidden';
  readonly message: string;
}

/**
 * A geometry element's custom action or pointer verb was refused before
 * dispatch: its app marks it disabled (its state's `enabled` is `false`, set
 * through `registry.refreshElement`). Nothing was dispatched. Each door maps
 * it onto its existing disabled-control refusal (`ELEMENT_NOT_ENABLED`).
 */
export interface GeometryDisabledRefusal {
  readonly ok: false;
  readonly refusal: 'disabled';
  readonly message: string;
}

/**
 * A pointer verb on a geometry element whose `pointerTarget` reader answered
 * a point: dispatch the verb on `host` at `position` (CSS px from the host's
 * border-box top-left, the origin of `params.position`) through the door's
 * own DOM verb path. `target` is what the response reports as `pointerTarget`.
 */
export interface GeometryPointerArm {
  readonly ok: true;
  readonly pointer: {
    readonly host: HTMLElement | SVGElement;
    readonly position: { readonly x: number; readonly y: number };
    readonly target: { x: number; y: number; detail?: Record<string, unknown> };
    /**
     * The reader's `beforeDispatch`: the door calls it immediately before each
     * dispatched event group of the verb, never when nothing is dispatched.
     */
    readonly beforeDispatch?: () => void;
  };
}

/**
 * A pointer verb on a geometry element whose `pointerTarget` reader refused
 * it: nothing is dispatched. `code` is the reader's own (`entity_occluded`,
 * …), hoisted to the response's `code`; `fields` ride beside it.
 */
export interface GeometryPointerRefusal {
  readonly ok: false;
  readonly refusal: 'geometry-pointer';
  readonly code: string;
  readonly message: string;
  readonly fields?: Record<string, unknown>;
}

/**
 * The refusal a drag answers with when its drop target is a geometry-backed
 * element (a 3D entity drawn in a canvas, `core/geometry-element`): it has no
 * DOM node to drop onto, and dropping on its host canvas would land on the
 * canvas rather than on the entity. Refused before anything is dispatched,
 * the same on every transport.
 */
export function geometryDropTargetRefusal(id: string): ElementKindRefusal {
  return {
    ok: false,
    refusal: ELEMENT_KIND_REFUSAL,
    message: `drag target ${id} is a geometry element (a 3D entity drawn in a canvas): it has no DOM node to drop onto`,
  };
}

/**
 * Which arm a verb takes on a GEOMETRY-BACKED element (a 3D entity drawn in a
 * canvas, `registerElement(id, host, { geometry })`) — shared by both web
 * dispatchers so an entity gets one answer whichever door drives it.
 *
 * - One of its own custom actions runs its handler, unless the entity's
 *   reading says it is not rendered (`visibilityReason: 'hidden'`) — the same
 *   "not rendered" refusal a DOM node's custom action meets, read from the
 *   entity's reading and never from the host canvas. Occluded, off-screen and
 *   unmeasured entities still dispatch, as a DOM node's custom action does.
 * - A pointer verb (`click`, `doubleClick`, `rightClick`, `middleClick`,
 *   `hover`, `hoverClick`) on an entity with a `pointerTarget` reader, and no
 *   custom action of that name, asks the reader where it lands: a point is the
 *   pointer arm (the door dispatches the verb on the host at that point), a
 *   refusal is the typed `geometry-pointer` refusal and nothing is dispatched.
 *   The reader is called here, immediately before the dispatch; a caller that
 *   only asks whether the verb would land (the `clickable` wait) gets the same
 *   answer, and the reader's `beforeDispatch` is the door's to call.
 * - Every other built-in verb, and a pointer verb on an entity with no
 *   reader, is the typed element-kind refusal: the entity has no DOM node,
 *   and the node its `element` names is the shared host canvas, so a `click`
 *   there with no point would click the canvas, not the entity.
 * - An entity its app marks disabled (`getState().enabled === false`, the
 *   overlay `refreshElement` keeps) refuses its custom actions and the
 *   pointer verbs as disabled before any handler or reader runs. For a custom
 *   action a not-rendered entity answers not-rendered first, as a DOM node's
 *   gate reads visibility first; a pointer verb on a disabled entity answers
 *   disabled whatever its visibility.
 */
export function geometryElementArm(
  entry: GeometryRegisteredElement,
  action: string
):
  | {
      readonly ok: true;
      readonly handler: CustomAction['handler'];
      /** The action's published schema, which each door gates on before `handler` runs. */
      readonly paramSchema?: CustomAction['paramSchema'];
    }
  | GeometryPointerArm
  | GeometryPointerRefusal
  | ElementKindRefusal
  | GeometryNotRenderedRefusal
  | GeometryDisabledRefusal {
  const custom = entry.customActions?.[action];
  const disabled = (): GeometryDisabledRefusal => ({
    ok: false,
    refusal: 'disabled',
    message: `element is disabled (its app marks the entity disabled); ${action} was not dispatched`,
  });
  if (!custom) {
    const pointerVerb = isGeometryPointerVerb(action);
    if (pointerVerb && entry.getState().enabled === false) {
      return disabled();
    }
    if (pointerVerb && entry.pointerTarget) {
      const answer = entry.pointerTarget(action);
      if (!answer.ok) {
        return {
          ok: false,
          refusal: 'geometry-pointer',
          code: answer.code,
          message: answer.message,
          ...(answer.fields ? { fields: answer.fields } : {}),
        };
      }
      return {
        ok: true,
        pointer: {
          host: entry.element,
          position: { x: answer.x, y: answer.y },
          target: {
            x: answer.x,
            y: answer.y,
            ...(answer.detail ? { detail: answer.detail } : {}),
          },
          ...(answer.beforeDispatch ? { beforeDispatch: answer.beforeDispatch } : {}),
        },
      };
    }
    const own = Object.keys(entry.customActions ?? {});
    return {
      ok: false,
      refusal: ELEMENT_KIND_REFUSAL,
      message:
        `${action} is not supported on a geometry element (a 3D entity drawn in a canvas) — ` +
        `it has no DOM node; only its custom actions dispatch` +
        (own.length > 0 ? ` (${own.join(', ')}).` : ', and it declares none.'),
    };
  }
  const state = entry.getState();
  if (state.visibilityReason === 'hidden') {
    return {
      ok: false,
      refusal: 'not-rendered',
      visibilityReason: 'hidden',
      message: `element is not visible (hidden); ${action} was not dispatched`,
    };
  }
  if (state.enabled === false) return disabled();
  return { ok: true, handler: custom.handler, paramSchema: custom.paramSchema };
}
