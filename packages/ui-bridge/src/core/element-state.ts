/**
 * The ONE `ElementState` reader.
 *
 * The registry (`core/registry.ts`, every registered element's `getState()`
 * and so every snapshot entry), the action executor
 * (`control/action-executor.ts`, action responses, find/discover rows and the
 * wait loop), the render-log capture (`render-log/dom-capture.ts`), the
 * debug inspector (`debug/inspector.tsx`), the un-registered DOM-fallback
 * scan (`server/dom-fallback.ts`) and the find filter's `include_hidden: false`
 * arm (`core/find-filter.ts`, through {@link readElementVisibility}) all
 * delegate here. Before this
 * module existed each of those carried its own copy, with four different
 * `visible` algorithms behind one field name (plan
 * `2026-11-08-ui-bridge-element-state-has-two-readers-and-no-aria-busy`, D1).
 * A second reader is the defect class; extend this one instead.
 *
 * Moved out of `core/registry.ts`. §4.6: every DOM-derived TEXT field —
 * `accessibleName`, `textContent`, `value`, the option lists, `href`,
 * `constraints.pattern/min/max/step` and `validationState.validationMessage` —
 * is minted through the `core/redaction` choke point (the branded `Scrubbed<T>`
 * types make a raw assignment a compile error), and `dataset` is omitted on
 * the VALUE axis. The fields left raw are structural tokens rather than page
 * text: `role` and `ariaCurrent` (ARIA tokens), `nameSource` (an enum),
 * `occludedBy` (a registry id or a tag/id/class descriptor) and
 * `computedStyles` (CSS values).
 */

import type { ElementState } from './types';
import { projectComputedStyles } from './computed-styles';
import { clipScrollableAt, type ClipBox } from './clip-box';
import { describeOccluder, safeElementFromPoint, sampleHitPoints } from './reachability';
import {
  readAriaLabelAttr,
  readTitleAttr,
  isInteractionBlocked,
  readInteractionBlockers,
  resolveAccessibleName,
} from './a11y';
import { hasExplicitAriaRole } from './aria-role';
import { composedAncestry, effectiveOpacity, paintedAwayByAncestor } from './composed-tree';
import {
  verdictOf,
  elementRedaction,
  readScrubbedText,
  scrubContentByVerdict,
  readScrubbedValue,
  scrubValueByVerdict,
  scrubSelectState,
  type RedactionVerdict,
} from './redaction';

/**
 * Capture form-specific state (required, validation, constraints) for a form control element.
 */
function captureFormControlState(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  state: ElementState,
  verdict: RedactionVerdict
): void {
  // Required
  if (element.required || element.getAttribute('aria-required') === 'true') {
    state.required = true;
  }

  // HTML5 Constraint Validation API
  if ('validity' in element) {
    const v = element.validity;
    if (!v.valid || element.validationMessage) {
      state.validationState = {
        valid: v.valid,
        // §4.6 VALUE axis: a browser's message can quote the entered value.
        validationMessage: scrubValueByVerdict(element.validationMessage || undefined, verdict),
        valueMissing: v.valueMissing || undefined,
        typeMismatch: v.typeMismatch || undefined,
        patternMismatch: v.patternMismatch || undefined,
        tooShort: v.tooShort || undefined,
        tooLong: v.tooLong || undefined,
        rangeUnderflow: v.rangeUnderflow || undefined,
        rangeOverflow: v.rangeOverflow || undefined,
        stepMismatch: v.stepMismatch || undefined,
        customError: v.customError || undefined,
      };
    }
  }

  // Constraint attributes
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const constraints: ElementState['constraints'] = {};
    let hasConstraint = false;

    if (element instanceof HTMLInputElement) {
      if (element.pattern) {
        constraints.pattern = scrubContentByVerdict(element.pattern, verdict);
        hasConstraint = true;
      }
      if (element.min) {
        constraints.min = scrubContentByVerdict(element.min, verdict);
        hasConstraint = true;
      }
      if (element.max) {
        constraints.max = scrubContentByVerdict(element.max, verdict);
        hasConstraint = true;
      }
      if (element.step && element.step !== 'any') {
        constraints.step = scrubContentByVerdict(element.step, verdict);
        hasConstraint = true;
      }
    }
    if (element.minLength > 0) {
      constraints.minLength = element.minLength;
      hasConstraint = true;
    }
    if (element.maxLength >= 0 && element.maxLength < 524288) {
      constraints.maxLength = element.maxLength;
      hasConstraint = true;
    }

    if (hasConstraint) {
      state.constraints = constraints;
    }
  }
}

/**
 * `ElementState.ariaBusy`'s rule, in one place: `true` only when the element's
 * OWN `aria-busy` attribute is the literal `"true"`; every other value and
 * absence read `false` (WAI-ARIA's default for this global state). An
 * ancestor's `aria-busy` is not inherited — see the field's doc comment in
 * `core/types.ts` for why.
 */
function readAriaBusy(element: Element): boolean {
  return element.getAttribute('aria-busy') === 'true';
}

/** The visibility family of {@link ElementState}: what {@link readElementVisibility} returns. */
export type ElementVisibility = Pick<
  ElementState,
  'visible' | 'visibilityReason' | 'occludedBy' | 'occludedPct' | 'clippedPct' | 'clipScrollable'
>;

/** The layout reads the visibility verdict is built from, taken once per element. */
interface LayoutReads {
  rect: DOMRect;
  computedStyle: CSSStyleDeclaration;
  inViewport: boolean;
}

/**
 * The effective-opacity memo of the synchronous visibility pass in progress,
 * or undefined outside one. See {@link withVisibilityPass}.
 */
let activeOpacityMemo: Map<Element, number> | undefined;

/**
 * Run `fn` (SYNCHRONOUSLY: never across an await or a yield, because the memo
 * holds one moment of style) as one visibility pass. Every visibility verdict
 * read inside it shares one `Map<Element, number>` of ancestor opacity
 * products, so a loop over N elements reads each ancestor's style once instead
 * of N x depth times. Nested passes share the outermost one's memo.
 */
export function withVisibilityPass<T>(fn: () => T): T {
  if (activeOpacityMemo) return fn();
  activeOpacityMemo = new Map();
  try {
    return fn();
  } finally {
    activeOpacityMemo = undefined;
  }
}

/**
 * The effective-opacity memo of the visibility pass in progress, or undefined
 * outside one: what a visibility read outside this module hands to
 * `effectiveOpacity` (the discovery gates in `react/useAutoRegister.ts`,
 * `react/content-discovery.ts` and `react/media-discovery.ts`), so it shares
 * the pass's memo and reads unmemoised outside a pass. See
 * {@link withVisibilityPass}.
 */
export function visibilityPassOpacityMemo(): Map<Element, number> | undefined {
  return activeOpacityMemo;
}

function readLayout(element: HTMLElement | SVGElement): LayoutReads {
  const rect = element.getBoundingClientRect();
  const computedStyle = window.getComputedStyle(element);
  const inViewport =
    rect.width > 0 &&
    rect.height > 0 &&
    rect.top < window.innerHeight &&
    rect.bottom > 0 &&
    rect.left < window.innerWidth &&
    rect.right > 0;
  return { rect, computedStyle, inViewport };
}

function visibilityFields(
  element: HTMLElement | SVGElement,
  layout: LayoutReads
): ElementVisibility {
  const v = computeVisibilityVerdict(
    element,
    layout.rect,
    layout.computedStyle,
    layout.inViewport,
    activeOpacityMemo
  );
  return {
    visible: v.visible,
    visibilityReason: v.reason,
    occludedBy: v.occludedBy,
    occludedPct: v.occludedPct,
    clippedPct: v.clippedPct,
    clipScrollable: v.clipScrollable,
  };
}

/**
 * The canonical visibility verdict ALONE — the exact `visible`,
 * `visibilityReason`, `occludedBy`, `occludedPct`, `clippedPct` and
 * `clipScrollable` {@link getElementState} reports (it delegates here), without
 * the accessible name, text, style projection and form state a full read also
 * builds. For a caller that needs only "is this element visible", such as the
 * find filter's `include_hidden: false` arm over a live node (plan
 * `2026-11-24-ui-bridge-find-visibility-and-fallback-label-read-the-canonical-verdicts`,
 * D1). One algorithm: do not derive `visible` any other way.
 */
export function readElementVisibility(element: HTMLElement | SVGElement): ElementVisibility {
  return visibilityFields(element, readLayout(element));
}

/**
 * Is the node rendered at all — the check an ACTION is gated on, not the
 * visibility verdict a row reports. True when the node is connected, is not
 * `visibility: hidden` or `collapse` (computed, so an inherited value counts,
 * e.g. a control inside a collapsed table row), has no
 * `display: none` on itself or any FLAT-tree ancestor (its slot, a shadow
 * host), and, when its parent hosts an open shadow root, is taken by a slot
 * (an unslotted light-DOM child gets no box).
 *
 * Deliberately NOT {@link readElementVisibility}: an off-screen target is
 * scrolled into view by the action, an occluded one is the caller's concern,
 * and an `opacity: 0` control (a styled file input) still takes input, so the
 * canonical verdict would refuse actions that dispatch.
 *
 * Used by the relay's `executeElementAction` dispatch gate and its
 * wait-for-element `clickable` condition, and by the HTTP executor's click
 * pre-check (`getClickVisibilityReason`, which the server `clickable`
 * condition reads) — one check on both arms, so both refuse a click inside a
 * `display: none` subtree and both `clickable` conditions agree on it.
 *
 * `visibility: collapse` is refused as `hidden` is (outside a table it behaves
 * as `hidden`).
 *
 * An `<option>` (by `localName`, realm- and case-stable) is refused when it is
 * itself `display: none` (e.g. `hidden`) or `visibility: hidden` / `collapse`,
 * or sits in a `display: none` `<optgroup>`; otherwise it is judged by its
 * `<select>`.
 * Measured in headless Chromium: `checkVisibility()` is false for an option
 * inside a closed dropdown (its select reads true) and for one inside a
 * `display: none` subtree. Clicking a closed-dropdown option to select it is
 * supported, so once the option's own style and optgroup pass, it is
 * rendered exactly when its select is, and one inside a `display: none`
 * subtree is not, because its select is not.
 *
 * Where the engine has `Element.checkVisibility()`, its default answer is used
 * (it sees through closed shadow roots). A node whose own display is
 * `contents` has no box of its own, so `checkVisibility()` would read it as
 * hidden although its children render; for it the nearest flat-tree ancestor
 * that is not `display: contents` is asked instead.
 * The fallback walk cannot see into a CLOSED shadow root: `assignedSlot` and
 * the host's `shadowRoot` both read `null` for it, so a light-DOM child of a
 * closed host is treated as rendered whether or not a slot takes it, and the
 * walk goes straight to the host past any slot.
 *
 * It replaced an `offsetParent !== null` test, which a browser also fails for
 * a control that is itself `position: fixed` (plan-library edge e11dd943).
 */
export function isRenderedForAction(el: HTMLElement | SVGElement): boolean {
  if (el.localName === 'option') {
    // The option's OWN computed style first (an `<option hidden>` placeholder
    // computes `display: none`; a `visibility: hidden` / `collapse` option),
    // then a `display: none` <optgroup> around it: each says the option itself
    // is hidden, whatever its select reports. Only then is it judged by its
    // <select>.
    const view = el.ownerDocument.defaultView ?? window;
    const own = view.getComputedStyle(el);
    if (own.display === 'none' || isHiddenVisibility(own.visibility)) return false;
    const group = el.parentElement;
    if (group?.localName === 'optgroup' && view.getComputedStyle(group).display === 'none') {
      return false;
    }
    return isNodeRenderedForAction(el.closest('select') ?? el);
  }
  return isNodeRenderedForAction(el);
}

/**
 * `hidden`, or `collapse` (which outside a table behaves as `hidden`). THE
 * predicate for "this computed `visibility` draws nothing": every discovery
 * gate, the visibility verdict, `UIQuery.visible()` and toast capture read it,
 * so two readers cannot answer differently for one state.
 */
export function isHiddenVisibility(visibility: string): boolean {
  return visibility === 'hidden' || visibility === 'collapse';
}

function isNodeRenderedForAction(el: HTMLElement | SVGElement): boolean {
  if (!el.isConnected) return false;
  const view = el.ownerDocument.defaultView ?? window;
  // One read of the node's own style for both of its own signals.
  const own = view.getComputedStyle(el);
  if (isHiddenVisibility(own.visibility) || own.display === 'none') return false;
  // A browser's own answer, where it has one: `checkVisibility()` with its
  // defaults is false for a node with no box — `display: none` on it or any
  // FLAT-tree ancestor (a shadow host, a slot), or a light-DOM child no slot
  // takes — and, with `checkOpacity` / `checkVisibilityCSS` left off, ignores
  // `opacity: 0` exactly as this check means to.
  // A `display: contents` node has no box of its own, so `checkVisibility()`
  // reads it as hidden although its children render: ask the nearest
  // flat-tree ancestor that does have a box instead.
  let probe: Element | null = el;
  if (own.display === 'contents') {
    // The ancestor answers for a boxless node's rendering only if a slot takes
    // every `display: contents` node passed on the way up: an unslotted light
    // child of an open shadow host is not rendered, though the host's
    // `checkVisibility()` reads true. The same rule the fallback walk applies.
    probe = null;
    for (const node of composedAncestry(el)) {
      const display = node === el ? own.display : view.getComputedStyle(node).display;
      if (display !== 'contents') {
        probe = node;
        break;
      }
      if (node.parentElement?.shadowRoot && !node.assignedSlot) return false;
    }
  }
  if (probe && typeof probe.checkVisibility === 'function') {
    return probe.checkVisibility();
  }
  // Fallback, when `checkVisibility()` is unavailable (jsdom, older engines)
  // or a `display: contents` node has no ancestor that is not itself
  // `display: contents`: the same question by hand, walking the flat tree
  // (`composedAncestry`: a slotted node's parent is its slot, a shadow root is
  // crossed to its host).
  for (const node of composedAncestry(el)) {
    // An open shadow host renders only the children its slots take.
    const parent = node.parentElement;
    if (parent?.shadowRoot && !(node as Element & { assignedSlot?: unknown }).assignedSlot) {
      return false;
    }
    if (node !== el && view.getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

/**
 * The paint facts of a TEXT element (one with a non-blank text node of its
 * own), as `{ paint }` to spread into the state, or `{}`. Measured, never
 * inferred: `compositedOpacity` is the product of the element's own opacity
 * and every paint ancestor's (`effectiveOpacity`; `computedStyles.opacity`
 * keeps the element's own value), `textFillColor` is the computed
 * `-webkit-text-fill-color` and `backgroundClip` the computed `background-clip`
 * (`text` means the glyphs are a window onto the background). A field the
 * browser could not read is left out, which is UNKNOWN, not a default. Style
 * values only, no page text, so like `computedStyles` they ride outside the
 * §4.6 scrub; the text-node test reads structure, not content.
 */
function paintFactsOf(
  element: HTMLElement | SVGElement,
  style: CSSStyleDeclaration
): { paint?: NonNullable<ElementState['paint']> } {
  let hasText = false;
  for (let n = element.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3 && (n.nodeValue ?? '').trim() !== '') {
      hasText = true;
      break;
    }
  }
  if (!hasText) return {};
  const paint: NonNullable<ElementState['paint']> = {};
  const view = element.ownerDocument?.defaultView ?? window;
  paint.compositedOpacity = effectiveOpacity(element, view, activeOpacityMemo);
  const fill = style.getPropertyValue('-webkit-text-fill-color');
  if (fill) paint.textFillColor = fill;
  const clip =
    style.getPropertyValue('background-clip') || style.getPropertyValue('-webkit-background-clip');
  if (clip) paint.backgroundClip = clip;
  return Object.keys(paint).length > 0 ? { paint } : {};
}

/**
 * `ElementState.textContent`: the scrubbed text, else (an icon-only element)
 * its `aria-label` / `title`. §4.6: the fallback re-reads RAW attributes, so it
 * goes through the content scrub too — inside a redaction boundary it would
 * otherwise resurrect the secret the boundary hides.
 */
function readStateText(
  element: HTMLElement | SVGElement,
  verdict: ReturnType<typeof verdictOf>
): ElementState['textContent'] {
  return (
    readScrubbedText(element, verdict) ||
    scrubContentByVerdict(
      readAriaLabelAttr(element) || readTitleAttr(element) || undefined,
      verdict
    )
  );
}

/** `ElementState.ariaPressed`, or `undefined` when the attribute is absent. */
function readAriaPressed(element: Element): ElementState['ariaPressed'] {
  const value = element.getAttribute('aria-pressed');
  if (value === null) return undefined;
  return value === 'mixed' ? 'mixed' : value === 'true';
}

/**
 * The two state fields the snapshot identity folds (`./snapshot-signature`),
 * read without the rest of {@link getElementState} — no layout, no computed
 * style. Built from the same two readers, so the id cannot drift from the one
 * a full snapshot mints.
 */
export function readIdentityState(
  element: HTMLElement | SVGElement
): Pick<ElementState, 'textContent' | 'ariaPressed'> {
  return {
    textContent: readStateText(element, verdictOf(element)),
    ariaPressed: readAriaPressed(element),
  };
}

/**
 * Get the current state of an element
 */
export function getElementState(element: HTMLElement | SVGElement): ElementState {
  const layout = readLayout(element);
  const { rect, computedStyle, inViewport } = layout;

  // §4.6 redaction boundary — when this element (or an ancestor) carries
  // `data-bridge-redact="true"`, we must scrub not just `state.value` but
  // also the human-readable text fields (`accessibleName`, `textContent`,
  // option labels) so a label like "prod (token: xyz)" doesn't leak the
  // secret it describes. `<input type="password">` is redacted
  // unconditionally — every browser already treats password fields as
  // sensitive at the OS keystroke level, so making them snapshot-visible
  // would be a strictly weaker contract than the browser's own.
  //
  // Two-axis §4.6 verdict, computed once. CONTENT scrubs descriptive text
  // (`accessibleName`, `textContent`); VALUE scrubs the entered value
  // (`value`, option values/labels) AND is the stricter gate `dataset` rides.
  // The split keeps a bare `<input type="password">` addressable — its label
  // is content (kept) while its value is hidden — while a `data-bridge-redact`
  // boundary redacts both. Every field below is minted through the
  // `core/redaction` choke point, so an un-scrubbed DOM string cannot be
  // assigned into the now-branded `ElementState` fields (compile error).
  const verdict = verdictOf(element);

  // Echo: `ElementState.role` reports the attribute as captured (raw).
  const roleAttr = element.getAttribute('role') || undefined;
  // ONE accessible-name algorithm for the whole package. This used to be a
  // second, hand-rolled chain that truncated at 80 code points, so
  // `state.accessibleName` and the snapshot entry's `accessibleName` — two
  // fields with the same name, read by the same consumers — could disagree on
  // the same element. That is the defect class this plan exists to close.
  const resolvedName = resolveAccessibleName(element);
  const accessibleName = scrubContentByVerdict(resolvedName.name, verdict);

  // The interaction blockers, unfolded once (`enabled` below is the derived
  // fold). Same helper in every serializer AND in the click-path pre-check —
  // see `core/a11y` — so the reader and the actor cannot disagree about
  // whether this element can be clicked.
  const disabledSignals = readInteractionBlockers(element, computedStyle);

  // Occlusion is computed once here and carried on the state, so every
  // consumer — discover, snapshot, page-health, the CI style gate, the
  // vision-core projection — sees the same verdict AND the same occluder.
  const visibility = visibilityFields(element, layout);

  const state: ElementState = {
    visible: visibility.visible,
    visibilityReason: visibility.visibilityReason,
    occludedBy: visibility.occludedBy,
    occludedPct: visibility.occludedPct,
    clippedPct: visibility.clippedPct,
    clipScrollable: visibility.clipScrollable,
    // Content width vs. box width is what makes horizontal truncation
    // MEASURABLE. Captured for every element, not just scroll containers:
    // a `truncate`d label is `overflow: hidden` with no scrollbar, so it
    // never qualified as one and its overflow went unrecorded.
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
    enabled: !isInteractionBlocked(disabledSignals),
    disabled: disabledSignals.disabled,
    ariaDisabled: disabledSignals.ariaDisabled,
    focused: document.activeElement === element,
    role: roleAttr,
    accessibleName,
    nameSource: resolvedName.source,
    rect: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      left: rect.left,
    },
    textContent: readStateText(element, verdict),
    computedStyles: projectComputedStyles(computedStyle),
    ...paintFactsOf(element, computedStyle),
    inViewport,
    // Required and always set; assigned from the element's own attribute in
    // the ARIA block below.
    ariaBusy: false,
  };

  // §4.6 provenance — stamp the redaction verdict as DATA so DOM-less wire
  // arms (`DiscoveredElement`, which carries no element ref) can recover it via
  // `verdictFromState` instead of sniffing the forgeable `REDACTED_VALUE`
  // sentinel. Behaviour-neutral: an optional field consumers that don't know it
  // simply ignore; omitted entirely when neither axis applies.
  const redaction = elementRedaction(element);
  if (redaction) state.redaction = redaction;

  // Normalized 0–1 viewport coordinates for resolution-independent targeting
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (vw > 0 && vh > 0) {
    state.normalizedRect = {
      x: rect.x / vw,
      y: rect.y / vh,
      width: rect.width / vw,
      height: rect.height / vh,
    };
  }

  // Scroll container info — only for elements with overflowing scrollable content
  if (isScrollContainer(element, computedStyle)) {
    state.scrollInfo = {
      scrollTop: element.scrollTop,
      scrollLeft: element.scrollLeft,
      scrollHeight: element.scrollHeight,
      scrollWidth: element.scrollWidth,
      clientHeight: element.clientHeight,
      clientWidth: element.clientWidth,
      canScrollUp: element.scrollTop > 0,
      canScrollDown: element.scrollTop + element.clientHeight < element.scrollHeight - 1,
      canScrollLeft: element.scrollLeft > 0,
      canScrollRight: element.scrollLeft + element.clientWidth < element.scrollWidth - 1,
    };
  }

  // Opacity hidden detection: the element's OWN opacity only. An ancestor at
  // opacity 0 makes `visible` false (computeVisibilityVerdict) but not this.
  const opacityVal = parseFloat(computedStyle.opacity);
  if (opacityVal === 0) {
    state.opacityHidden = true;
  }

  // All data-* attributes, keyed camelCase per `HTMLElement.dataset`
  // (data-claude-session-id → claudeSessionId), EXCLUDING the bridge's own
  // control attributes (any data-bridge-*). Lets agents read semantic
  // markers (session ids, content labels, routes) without scraping the DOM
  // via page/evaluate. Omitted entirely inside a §4.6 redaction boundary —
  // data-* values on redacted subtrees can carry the very secrets the
  // boundary protects — and when no qualifying attribute exists. Subsumes
  // the former ad-hoc dataContentLabel / dataContentRole / dataRoute
  // projections (now dataset.contentLabel / contentRole / route).
  if (!verdict.value && element.dataset) {
    const dataset: Record<string, string> = {};
    for (const key of Object.keys(element.dataset)) {
      // camelCase form of data-bridge-*: "bridge" or a "bridge" prefix
      // followed by an uppercase letter (bridgeRedact, bridgeInvisible, …).
      if (key === 'bridge' || /^bridge[A-Z]/.test(key)) continue;
      const value = element.dataset[key];
      if (value !== undefined) dataset[key] = value;
    }
    if (Object.keys(dataset).length > 0) {
      state.dataset = dataset;
    }
  }

  // ARIA state attributes
  state.ariaBusy = readAriaBusy(element);
  const ariaSelected = element.getAttribute('aria-selected');
  if (ariaSelected !== null) {
    state.ariaSelected = ariaSelected === 'true';
  }
  const ariaPressed = readAriaPressed(element);
  if (ariaPressed !== undefined) {
    state.ariaPressed = ariaPressed;
  }
  const ariaCurrent = element.getAttribute('aria-current');
  if (ariaCurrent !== null && ariaCurrent !== 'false') {
    state.ariaCurrent = ariaCurrent;
  }
  const ariaExpanded = element.getAttribute('aria-expanded');
  if (ariaExpanded !== null) {
    state.ariaExpanded = ariaExpanded === 'true';
  } else if (element instanceof HTMLDetailsElement) {
    state.ariaExpanded = element.open;
  } else if (element.tagName === 'SUMMARY') {
    const parentDetails = element.closest('details');
    if (parentDetails instanceof HTMLDetailsElement) {
      state.ariaExpanded = parentDetails.open;
    }
  }
  const ariaCheckedAttr = element.getAttribute('aria-checked');
  if (ariaCheckedAttr !== null) {
    state.ariaChecked = ariaCheckedAttr === 'mixed' ? 'mixed' : ariaCheckedAttr === 'true';
    // Also populate checked for switch/checkbox roles so callers get a boolean
    if (
      hasExplicitAriaRole(
        element,
        'switch',
        'checkbox',
        'menuitemcheckbox',
        'menuitemradio',
        'radio'
      )
    ) {
      state.checked = ariaCheckedAttr === 'true';
    }
  }

  // Add input-specific state. VALUE axis (`verdict.value`) governs the entered
  // value + select option values/labels; each is minted through the choke
  // point so an un-scrubbed value cannot reach the branded field.
  if (element instanceof HTMLInputElement) {
    state.value = readScrubbedValue(element, verdict);
    if (element.type === 'checkbox' || element.type === 'radio') {
      state.checked = element.checked;
    }
    captureFormControlState(element, state, verdict);
  } else if (element instanceof HTMLTextAreaElement) {
    state.value = readScrubbedValue(element, verdict);
    captureFormControlState(element, state, verdict);
  } else if (element instanceof HTMLSelectElement) {
    // §4.6: single shared option-list scrub — the COUNT-collapse-when-redacted
    // decision lives in `scrubSelectState` so all three builders cannot diverge.
    const sel = scrubSelectState(element, verdict);
    state.value = sel.value;
    state.selectedOptions = sel.selectedOptions;
    state.availableOptions = sel.availableOptions;
    captureFormControlState(element, state, verdict);
  }

  // Capture href for anchor elements. §4.6 CONTENT axis — the same axis the
  // render-log's `attributes.href` collapses on: a URL can carry a secret
  // (`/reset?token=…`), so inside a boundary it is the sentinel.
  if (element instanceof HTMLAnchorElement && element.href) {
    state.href = scrubContentByVerdict(element.href, verdict);
  }

  return state;
}

/**
 * Why an element is not visible: the `ElementState['visibilityReason']`
 * vocabulary. A superset of `VisibilityReason` in control/: the action
 * pre-check never produces `clipped`, which only the sampled verdict below
 * can tell apart from `occluded`. Nothing in this module produces
 * `unmeasured` — a DOM node is always measured; that reason belongs to a
 * geometry-backed element whose reader returned no measurement
 * (`./geometry-element`), and means UNKNOWN, never "not rendered".
 */
type RegistryVisibilityReason =
  | 'hidden'
  | 'off-screen'
  | 'occluded'
  | 'clipped'
  | 'no-layout'
  | 'unmeasured';

/**
 * Whether a state's visibility was NOT measured (`visibilityReason:
 * 'unmeasured'`). Such a state carries `visible: false`, but that is UNKNOWN,
 * not "hidden". Every reader of `visible` asks this one question:
 *
 * - an exclusion filter (drop hidden rows) keeps the row;
 * - a selection (visible rows, or hidden rows) does not claim it;
 * - a gate or verdict answers unknown (`hit_test_unmeasurable`), never a pass
 *   and never a failure;
 * - a count or label names the doubt.
 */
export function isVisibilityUnmeasured(
  state: { visible?: unknown; visibilityReason?: string } | null | undefined
): boolean {
  return state?.visibilityReason === 'unmeasured';
}

// Moved to the shared hit-test module; re-exported for its existing importers.
export { describeOccluder };

interface VisibilityVerdict {
  visible: boolean;
  reason?: RegistryVisibilityReason;
  /** Registry id (or a DOM-derived label) of the element painting on top. */
  occludedBy?: string;
  /** Share of the IN-CLIP sampled points that another element owns, 0-100. */
  occludedPct?: number;
  /** Share of the sampled points an ancestor's overflow clips away, 0-100; set only when > 0. */
  clippedPct?: number;
  /** Every clipper that excluded a sample can scroll it back into view. Set with `clippedPct`. */
  clipScrollable?: boolean;
}

/**
 * Name whatever the DOM paints at viewport point (`x`, `y`) — CSS pixels, the
 * space of `getBoundingClientRect` — the way {@link describeOccluder} names
 * an occluder. `null` when nothing is hit, or when the environment has no
 * hit-test (`document.elementFromPoint` is absent in jsdom): there is then no
 * DOM measurement, which a caller must report as unmeasured, never as
 * "nothing covers it".
 *
 * @example
 * ```ts
 * import { describeOccluderAt } from '@qontinui/ui-bridge';
 *
 * const name = describeOccluderAt(120, 80);
 * if (name === null) console.log('no DOM hit-test here');
 * ```
 */
export function describeOccluderAt(x: number, y: number): string | null {
  if (typeof document === 'undefined') return null;
  const hit = safeElementFromPoint(x, y);
  return hit ? describeOccluder(hit) : null;
}

/**
 * Check if an element is truly visible — not just in the viewport, but
 * actually painted (not clipped by ancestor overflow, see `core/clip-box.ts`)
 * and not covered by another element in a higher stacking context — and,
 * when it is covered, WHICH element is responsible.
 *
 * Returning the occluder is the difference between "the session name is
 * not visible" and "the zone minimap is covering the session name". Only
 * the second is actionable, and the identity used to be discarded here.
 */
function computeVisibilityVerdict(
  element: HTMLElement | SVGElement,
  rect: DOMRect,
  style: CSSStyleDeclaration,
  inViewport: boolean,
  opacityMemo?: Map<Element, number>
): VisibilityVerdict {
  if (rect.width === 0 || rect.height === 0) return { visible: false, reason: 'no-layout' };
  if (style.display === 'none') return { visible: false, reason: 'hidden' };
  if (isHiddenVisibility(style.visibility)) return { visible: false, reason: 'hidden' };
  if (parseFloat(style.opacity) === 0) return { visible: false, reason: 'hidden' };
  // An ancestor at `opacity: 0` paints this element's whole subtree away: the
  // control's own opacity still reads 1 (a `group-hover:opacity-100` reveal's
  // container). Only after the cheap own checks above, and starting at the
  // paint parent so the own opacity is not read twice.
  if (paintedAwayByAncestor(element, opacityMemo)) return { visible: false, reason: 'hidden' };
  if (!inViewport) return { visible: false, reason: 'off-screen' };

  // Hit-test: what the compositor actually painted at each sample point. Two
  // different states reach it and are kept apart: an ancestor's overflow CUT
  // OFF the element there (`clipped` — a scrolled-away nav item, the tail of a
  // `truncate`d label), or another painted element COVERS it (`covered`).
  // Only the second is occlusion; blaming whatever `elementFromPoint` returns
  // under a clipped point manufactured "footer occludes nav item" findings.
  //
  // The probing itself — which points, the hit at each, the ownership facts —
  // is the shared sampler's (`core/reachability.ts`), which the action
  // layer's refusal folds too. The FOLD below is the registry's own: a null
  // hit is no sample at all, and nothing sampled reads visible.
  let sampled = 0;
  let covered = 0;
  let clipped = 0;
  const clippedPoints: Array<readonly [number, number]> = [];
  let clip: ClipBox | undefined;
  // Count occluders so the finding names the one doing most of the
  // covering, not whichever point happened to be probed last.
  const blame = new Map<string, number>();

  for (const point of sampleHitPoints(element, rect)) {
    // No hit is no measurement (jsdom, an unsupported environment): it is
    // neither covering nor evidence that an ancestor clipped the point, so it
    // is not a sample either. Counted, one null kept a fully clipped element
    // short of `clipped === sampled` and diluted `occludedPct`.
    if (point.hit === null) continue;
    sampled++;
    if (point.own) continue;
    // Outside the clip box the element is not painted at all, so whatever
    // the hit-test returns there — an unrelated footer, or our own app-shell
    // ancestor — is not covering it. Checked BEFORE the ancestor rule below:
    // a fully clipped element whose clipped points return its own ancestor
    // used to read `visible: true`.
    if (point.isClipped()) {
      clip = point.clipBox();
      clipped++;
      clippedPoints.push([point.x, point.y]);
      continue;
    }
    // An ANCESTOR at the sample point means our own box is transparent
    // there (padding, a gap between children) — not that something is
    // covering us.
    if (point.hit.contains(element)) continue;
    covered++;
    const who = describeOccluder(point.hit);
    blame.set(who, (blame.get(who) ?? 0) + 1);
  }

  if (sampled === 0) return { visible: true };

  const clipFields: Pick<VisibilityVerdict, 'clippedPct' | 'clipScrollable'> =
    clipped > 0 && clip
      ? {
          clippedPct: Math.round((clipped / sampled) * 100),
          clipScrollable: clipScrollableAt(clip.clippers, clippedPoints),
        }
      : {};

  // Every sampled point is cut off by an ancestor: nothing of it is painted,
  // and nothing is to blame. `visible: false` keeps the meaning consumers that
  // filter on `visible` already had (this element used to read `occluded`).
  if (clipped === sampled) {
    return { visible: false, reason: 'clipped', ...clipFields };
  }

  if (covered === 0) return { visible: true, ...clipFields };

  // Occlusion is measured over the points the element could paint at all.
  const inClip = sampled - clipped;
  const occludedPct = Math.round((covered / inClip) * 100);
  let occludedBy: string | undefined;
  let worst = 0;
  for (const [who, n] of blame) {
    if (n > worst) {
      worst = n;
      occludedBy = who;
    }
  }

  // Fully covered is not visible. PARTIALLY covered still reports as
  // visible — it is on screen and clickable at some points — but carries
  // the occluder so a report can say what is clipping it. Collapsing
  // partial occlusion into `visible: false` would break every consumer
  // that filters on `visible`, and losing it entirely is the defect.
  return {
    visible: covered < inClip,
    reason: covered >= inClip ? 'occluded' : undefined,
    occludedBy,
    occludedPct,
    ...clipFields,
  };
}

/**
 * Check if an element is a scroll container (has overflowing scrollable content).
 * Reuses the already-computed style to avoid an extra getComputedStyle call.
 */
function isScrollContainer(element: HTMLElement | SVGElement, style: CSSStyleDeclaration): boolean {
  // Quick check: if content doesn't overflow, skip
  if (element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth) {
    return false;
  }

  const oy = style.overflowY;
  const ox = style.overflowX;
  return oy === 'auto' || oy === 'scroll' || ox === 'auto' || ox === 'scroll';
}
