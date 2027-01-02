/**
 * §4.6 redaction predicates — the minimal, self-contained split that the
 * structural-enforcement plan adopts wholesale.
 *
 * This module began as the Phase-0 seed of the `core/redaction.ts` choke point
 * (plan `2026-07-20-ui-bridge-structural-redaction-enforcement.md`): two
 * predicates plus the `REDACTED_VALUE` sentinel, which is defined here. The
 * structural-enforcement machinery below (the verdict, the `Scrubbed` brand,
 * the scrub and read minters) now lives here too.
 *
 * The two-predicate split is load-bearing for capability, not decoration:
 *   - `isValueRedacted`  — `<input type="password">` OR a `data-bridge-redact`
 *     boundary. The stricter gate: a password field's *value* is always
 *     hidden. Used for value/echo projections.
 *   - `isContentRedacted` — a `data-bridge-redact` boundary ONLY. Used for
 *     text/content projections. A password field is NOT content-redacted, so
 *     it stays addressable by label/role — only its value is hidden.
 *
 * Cross-link: plans/2026-05-28-production-safe-ui-bridge-design.md §4.6.
 */

import type { ElementState, MediaFacts, MediaObservation } from './types';
import { truncateCodePoints } from './text';

// The single canonical redaction sentinel. It lives HERE, in the choke-point
// module, rather than in `core/registry.ts`, so this module is a true leaf:
// `registry.ts` imports the predicates/minters from here, so the sentinel
// must not import back from `registry.ts` (that was a cycle). Consumers that
// assert on the sentinel import it from here. Outside the package it is
// public through `@qontinui/ui-bridge/core` and the package root, which
// re-export it from this module (`core/index.ts`).
export const REDACTED_VALUE = '[REDACTED]';

/**
 * The attribute that marks an element (and its subtree) as sensitive. Honored
 * on the element itself OR on any ancestor, so a form can opt its whole
 * subtree in with one attribute.
 */
export const BRIDGE_REDACT_ATTR = 'data-bridge-redact';

/**
 * Walk from `el` up through `parentElement` until we hit an ancestor (or `el`
 * itself) carrying `data-bridge-redact="true"`. Returns the matched element,
 * or `null` if none.
 *
 * Null-tolerant by design: a `null`/`undefined` start (or a detached node
 * whose `parentElement` chain runs out) simply returns `null` rather than
 * throwing, so every caller can pass a possibly-missing element without a
 * guard. The truthy check accepts the exact string `"true"` — NOT `""` /
 * `"false"` / `"yes"` — so a typo can't silently disable redaction.
 */
export function closestRedactionBoundary(
  el: HTMLElement | SVGElement | null | undefined
): HTMLElement | SVGElement | null {
  let cursor: HTMLElement | SVGElement | null = el ?? null;
  while (cursor) {
    if (cursor.getAttribute(BRIDGE_REDACT_ATTR) === 'true') return cursor;
    cursor = cursor.parentElement;
  }
  return null;
}

/** `true` when `el` is an `<input type="password">`. Realm-safe (checks
 * `tagName` rather than `instanceof`, which fails across document realms). */
function isPasswordInput(el: HTMLElement | SVGElement): boolean {
  return el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'password';
}

/**
 * §4.6 VALUE verdict — the stricter gate. `true` when the element's *value*
 * must be hidden: it is a password input (unconditional, no opt-in required)
 * OR it sits inside a `data-bridge-redact` boundary. Use this for anything
 * that echoes or reads an element's value.
 */
export function isValueRedacted(el: HTMLElement | SVGElement | null | undefined): boolean {
  if (!el) return false;
  if (isPasswordInput(el)) return true;
  return closestRedactionBoundary(el) !== null;
}

/**
 * §4.6 CONTENT verdict — boundary only. `true` when the element sits inside a
 * `data-bridge-redact` boundary. Use this for text/content projections. A
 * password field is deliberately NOT content-redacted: its value is hidden by
 * `isValueRedacted`, but the element itself stays findable/addressable.
 */
export function isContentRedacted(el: HTMLElement | SVGElement | null | undefined): boolean {
  if (!el) return false;
  return closestRedactionBoundary(el) !== null;
}

// ===========================================================================
// Structural-enforcement machinery (plan Phase 2)
// ---------------------------------------------------------------------------
// Everything below is TYPE-ONLY at runtime except the minters, which return
// exactly the bytes they always did — the brands erase at compile. No wire
// shape changes. The value is compile-time: a raw DOM string cannot be assigned
// into a branded wire field (Phase 3), and a redaction verdict cannot be
// hand-forged. These symbols are ADDED here; Phase 3/4 wires them into the
// projection builders. Leaving them uncalled for now is intentional.
// ===========================================================================

/**
 * Opaque brand marking a string (or record) that has passed through this
 * module's §4.6 scrub. A raw `string` is NOT assignable to `Scrubbed<string>`
 * — that is the whole point: once Phase 3 declares the content-bearing fields
 * on the wire types as `Scrubbed<string>`, assigning un-scrubbed DOM content
 * into one becomes a compile error (`TS2322`). The brand can be minted ONLY by
 * the factories in this module — the branding key is a module-private
 * `unique symbol`, so it is unforgeable and un-castable from outside.
 */
declare const scrubbed: unique symbol;
export type Scrubbed<T> = T & { readonly [scrubbed]: true };

/**
 * Opaque §4.6 verdict token. Carries both predicates, but is deliberately NOT
 * hand-constructible: a caller cannot write `{ value: false, content: false }`
 * to fake a "not redacted" verdict and slip an unscrubbed value past a
 * verdict-taking minter (the bare-boolean bypass a plain `{value,content}`
 * signature would permit). Obtainable ONLY from `verdictOf` (live element) or
 * `verdictFromState` (the DOM-less wire arms). The `__verdict` key is a
 * module-private `unique symbol`, so the object can be minted only here.
 */
declare const __verdict: unique symbol;
export interface RedactionVerdict {
  readonly value: boolean;
  readonly content: boolean;
  readonly [__verdict]: true;
}

/** The sole mint point for a verdict — the cast is confined to this module. */
function mintVerdict(value: boolean, content: boolean): RedactionVerdict {
  return { value, content } as RedactionVerdict;
}

/**
 * A both-axes-redacted verdict for FAIL-CLOSED sites: a form-library adapter
 * whose `domField` is `null` (field registered in the store but not mounted)
 * has no element to test, so the framework-store value would otherwise ship
 * un-gated. Redact instead — over-redacting an invisible field is the accepted
 * cost of failing closed (plan §"What cannot be guaranteed" #9).
 */
export function verdictFailClosed(): RedactionVerdict {
  return mintVerdict(true, true);
}

/**
 * Compute the §4.6 verdict for a live element. `value` = password OR boundary
 * (the stricter gate); `content` = boundary only. This is the DOM entry point
 * to every minter.
 */
export function verdictOf(el: HTMLElement | SVGElement | null | undefined): RedactionVerdict {
  return mintVerdict(isValueRedacted(el), isContentRedacted(el));
}

/**
 * Recover the verdict from a state blob's `redaction` provenance field, for the
 * DOM-less wire arms (`DiscoveredElement` crosses the wire with no element
 * ref, so it cannot recompute the predicate). A state that never stamped
 * `redaction` reads as "not redacted" on both axes — which is precisely why
 * every state builder MUST stamp it (see `elementRedaction`): a missing stamp
 * is indistinguishable from "genuinely not redacted", so the enforcement is
 * that a DOM-less arm cannot mint a `Scrubbed<string>` without a verdict, and
 * cannot obtain a verdict without either a live element or a stamped state.
 */
export function verdictFromState(state: Pick<ElementState, 'redaction'>): RedactionVerdict {
  const r = state.redaction;
  return mintVerdict(r?.value === true, r?.content === true);
}

/**
 * Build the `ElementState.redaction` provenance for `el`, or `undefined` when
 * neither axis applies — so the field is OMITTED (absent === "not redacted"),
 * never emitted as an empty `{}`. This is the single shared stamper that every
 * `getElementState`-shaped builder uses, so the provenance is derived one way,
 * in one place.
 */
export function elementRedaction(
  el: HTMLElement | SVGElement | null | undefined
): ElementState['redaction'] {
  const v = verdictOf(el);
  if (!v.value && !v.content) return undefined;
  const out: { content?: true; value?: true } = {};
  if (v.content) out.content = true;
  if (v.value) out.value = true;
  return out;
}

/**
 * Presence-preserving scrub — the ONE scrub shape in the package (there must
 * never be two; a second, divergent scrub is exactly the drift §4.6 keeps
 * re-growing). Every minter below shares this contract:
 *
 *   - falsy in (`undefined` OR `''`) → `undefined` out. The empty string is
 *     treated as ABSENT, not "present-but-empty": a projection field that is
 *     `''` and one that is missing are indistinguishable to every downstream
 *     consumer, so emitting `''` only adds noise. The one accepted consequence
 *     is `<img alt="">` (a deliberately-empty alt, the valid a11y signal for a
 *     decorative image) collapses to `undefined` rather than surviving as `''`.
 *     Accepted: the §4.6 guarantee (no secret leaks) dominates the marginal
 *     loss of a decorative-image hint, and a consumer that genuinely needs
 *     "alt present but empty" can read the raw attribute itself.
 *   - truthy in + redacted (on the relevant axis) → `REDACTED_VALUE`.
 *   - truthy in + not redacted → the raw string, now BRANDED so it can flow
 *     into a `Scrubbed<string>` wire field.
 *
 * The cast to `Scrubbed<string>` lives ONLY in these two `*ByVerdict` roots.
 */
export function scrubValueByVerdict(
  raw: string | undefined,
  v: RedactionVerdict
): Scrubbed<string> | undefined {
  // VALUE diverges from CONTENT on the empty string: an empty INPUT VALUE is a
  // MEANINGFUL state (a field cleared to ""), not "absent" — so `''` is
  // PRESERVED here (only `undefined` maps to `undefined`). CONTENT (alt/label)
  // keeps the collapse-empty-to-undefined rule (`<img alt="">` → undefined).
  // An empty value carries no secret, so it is never redacted to the sentinel.
  if (raw === undefined) return undefined;
  if (raw === '') return '' as Scrubbed<string>;
  return (v.value ? REDACTED_VALUE : raw) as Scrubbed<string>;
}

export function scrubContentByVerdict(
  raw: string | undefined,
  v: RedactionVerdict
): Scrubbed<string> | undefined {
  if (!raw) return undefined;
  return (v.content ? REDACTED_VALUE : raw) as Scrubbed<string>;
}

/** Scrub a VALUE-bearing field (input value, echoes) against a live element. */
export function scrubValue(
  raw: string | undefined,
  el: HTMLElement | SVGElement | null | undefined
): Scrubbed<string> | undefined {
  return scrubValueByVerdict(raw, verdictOf(el));
}

/** Scrub a CONTENT-bearing field (text, labels, alt) against a live element. */
export function scrubContent(
  raw: string | undefined,
  el: HTMLElement | SVGElement | null | undefined
): Scrubbed<string> | undefined {
  return scrubContentByVerdict(raw, verdictOf(el));
}

// ===========================================================================
// Reader-minters — read raw DOM content AND scrub in one step
// ---------------------------------------------------------------------------
// `core/redaction.ts` (with `core/a11y.ts`) is the only module the §4.6 CI
// guard permits to read `.value` / `.textContent` raw. A projection module that
// needs a scrubbed input value or element text calls one of these instead of
// open-coding `scrubValue(el.value, el)` — which would itself trip the guard's
// raw-`.value`-read ban at the call site. The raw read happens HERE, inside the
// sanctioned reader, so the call site holds no raw DOM content read at all.
// ===========================================================================

/**
 * Read an `<input>`/`<textarea>`/`<select>` VALUE and scrub it (VALUE axis:
 * password OR boundary). Pass a precomputed `verdict` when the caller already
 * has one (avoids a second boundary walk); otherwise it is derived from `el`.
 */
export function readScrubbedValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null | undefined,
  verdict?: RedactionVerdict
): Scrubbed<string> | undefined {
  if (!el) return undefined;
  return scrubValueByVerdict(el.value, verdict ?? verdictOf(el));
}

/**
 * Read an element's `textContent` and scrub it (CONTENT axis: boundary only).
 * `opts.normalizeWhitespace` collapses whitespace runs; `opts.maxLen` truncates
 * — both applied to the RAW text BEFORE scrubbing, so a redacted read collapses
 * to the sentinel rather than a truncated sentinel. Falsy/empty text → undefined
 * (the presence-preserving CONTENT contract).
 */
export function readScrubbedText(
  el: Element | null | undefined,
  verdict?: RedactionVerdict,
  opts?: { normalizeWhitespace?: boolean; maxLen?: number }
): Scrubbed<string> | undefined {
  if (!el) return undefined;
  const v = verdict ?? verdictOf(el as HTMLElement);
  let raw = (v.content ? el.textContent : textOutsideBoundaries(el))?.trim();
  if (!raw) return undefined;
  if (opts?.normalizeWhitespace) raw = raw.replace(/\s+/g, ' ');
  if (opts?.maxLen != null) raw = truncateKeepingSentinel(raw, opts.maxLen);
  return scrubContentByVerdict(raw, v);
}

/**
 * The `name` attribute of a form or a field, for an answer that uses it as a
 * key or an id. Inside a boundary it is `undefined`, not the sentinel: two
 * private fields would share the sentinel as their key. The caller falls back
 * to the element's id or its position.
 */
export function nameOutsideBoundary(el: HTMLElement | SVGElement): string | undefined {
  return isContentRedacted(el) ? undefined : el.getAttribute('name') || undefined;
}

const REDACTION_BOUNDARY_SELECTOR = `[${BRIDGE_REDACT_ATTR}="true"]`;

/**
 * `true` when a `data-bridge-redact="true"` boundary sits strictly BELOW `el`.
 * The element's own verdict only looks UP (`closestRedactionBoundary`), so a
 * container of a boundary — `<body>`, a card wrapping a redacted token — is not
 * itself redacted; anything that reads its subtree text must exclude the
 * boundary's text. This is the predicate that says it has to.
 */
export function hasRedactionBoundaryBelow(el: Element): boolean {
  const index = activeBoundaryIndex;
  if (index !== null && index.root.contains(el)) return index.above.has(el);
  return el.querySelector(REDACTION_BOUNDARY_SELECTOR) !== null;
}

/**
 * What one {@link withBoundaryIndex} scope knows about a subtree: `above` is
 * every element strictly ABOVE a boundary (itself, or an outer boundary, up to
 * and including `root`) — exactly the elements for which
 * `hasRedactionBoundaryBelow` is true — and `text` memoises each such
 * element's boundary-excluded text.
 */
interface BoundaryIndex {
  root: Element;
  above: Set<Element>;
  text: Map<Element, string>;
}

let activeBoundaryIndex: BoundaryIndex | null = null;

/**
 * Run `fn` with the boundaries under `root` indexed ONCE, so a reader that
 * visits many elements of that subtree does not re-search and re-walk each
 * one's subtree for a boundary. Inside `fn`, for any element within `root`,
 * `hasRedactionBoundaryBelow` is a set lookup and `textOutsideBoundaries`
 * composes an ancestor's text from its children's memoised text — so the cost
 * of reading every element of a page is linear in its size, not size times
 * depth. Results are identical to the unscoped readers; the index is only
 * valid while the DOM is not mutated, so `fn` must be synchronous and read-only
 * (a nested scope shadows the outer one and restores it).
 */
export function withBoundaryIndex<T>(root: Element, fn: () => T): T {
  const above = new Set<Element>();
  for (const boundary of Array.from(root.querySelectorAll(REDACTION_BOUNDARY_SELECTOR))) {
    for (let p = boundary.parentElement; p !== null; p = p.parentElement) {
      if (above.has(p)) break;
      above.add(p);
      if (p === root) break;
    }
  }
  const outer = activeBoundaryIndex;
  activeBoundaryIndex = { root, above, text: new Map() };
  try {
    return fn();
  } finally {
    activeBoundaryIndex = outer;
  }
}

/**
 * The boundary-excluded text of `el`, an element the active index knows has a
 * boundary below it, composed from its children: a text node contributes its
 * data, a boundary the sentinel, a non-rendered element nothing, an element
 * with a boundary below its own (memoised) text, and any other element its
 * rendered text (`renderedText`). Iterative
 * (an explicit stack), so a deep chain of ancestors does not recurse.
 */
function indexedTextOutsideBoundaries(index: BoundaryIndex, el: Element): string {
  // One frame per element being composed: its children are snapshotted once and
  // a cursor advances past each child already settled, so a wide parent costs
  // one pass over its children, not one rescan per child.
  interface Frame {
    el: Element;
    children: Element[];
    next: number;
  }
  const open = (e: Element): Frame => ({ el: e, children: Array.from(e.children), next: 0 });
  const stack: Frame[] = [open(el)];
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (index.text.has(top.el)) {
      stack.pop();
      continue;
    }
    let pending: Element | undefined;
    while (top.next < top.children.length) {
      const c = top.children[top.next++];
      if (
        index.above.has(c) &&
        !index.text.has(c) &&
        c.getAttribute(BRIDGE_REDACT_ATTR) !== 'true'
      ) {
        pending = c;
        break;
      }
    }
    if (pending !== undefined) {
      stack.push(open(pending));
      continue;
    }
    let out = '';
    top.el.childNodes.forEach((node) => {
      if (node.nodeType === ELEMENT_NODE) {
        const child = node as Element;
        if (child.getAttribute(BRIDGE_REDACT_ATTR) === 'true') out += REDACTED_VALUE;
        else if (isNonRenderedElement(child)) out += '';
        else out += index.text.get(child) ?? renderedText(child);
      } else if (node.nodeType === TEXT_NODE || node.nodeType === CDATA_SECTION_NODE) {
        out += node.nodeValue ?? '';
      }
    });
    index.text.set(top.el, out);
    stack.pop();
  }
  return index.text.get(el) ?? '';
}

// NodeFilter / Node constants, as literals so this works in any realm (a
// detached document, a test environment without a global `NodeFilter`).
const SHOW_ELEMENT = 0x1;
const SHOW_TEXT = 0x4;
const SHOW_CDATA_SECTION = 0x8;
const FILTER_ACCEPT = 1;
const FILTER_REJECT = 2;
const FILTER_SKIP = 3;
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;

/** Elements whose text content is never rendered to a reader of the page. */
const NON_RENDERED_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);

/**
 * `true` when `el`'s subtree is not rendered text: a `<script>`, `<style>`,
 * `<template>` or `<noscript>`, an element carrying `hidden`, or one whose
 * (inline or computed) `display` is `none`. Its `textContent` is source code,
 * rules or markup, not what the page shows, so a text reader skips it. Skipping
 * only ever REMOVES text, so this cannot weaken redaction: a boundary inside a
 * skipped subtree contributes nothing, not even the sentinel.
 */
function isNonRenderedElement(el: Element): boolean {
  if (NON_RENDERED_TAGS.has(el.tagName.toUpperCase())) return true;
  if (el.hasAttribute('hidden')) return true;
  const inline = (el as HTMLElement).style;
  if (inline && inline.display === 'none') return true;
  try {
    // A computed-style read costs a cascade per element, so it is made only
    // where a stylesheet exists that could hide something; inline and attribute
    // signals above already cover a page with none.
    const doc = el.ownerDocument;
    const view = doc?.defaultView;
    if (view && doc.styleSheets.length > 0 && view.getComputedStyle(el).display === 'none') {
      return true;
    }
  } catch {
    // No computable style (detached realm): fall back to the static signals.
  }
  return false;
}

/**
 * The rendered text of `el`: its `textContent` minus every non-rendered
 * descendant subtree and with every redaction boundary below replaced by one
 * `REDACTED_VALUE` (the outermost boundary wins; its subtree is not entered).
 * `el` itself is never judged. Iterative (a TreeWalker), so deep trees do not
 * recurse. A childless element is exactly its `textContent`.
 */
function renderedText(el: Element): string {
  if (el.firstElementChild === null) return el.textContent ?? '';
  const doc = el.ownerDocument;
  if (!doc) return '';
  let out = '';
  const walker = doc.createTreeWalker(el, SHOW_ELEMENT | SHOW_TEXT | SHOW_CDATA_SECTION, {
    acceptNode(node: Node): number {
      if (node.nodeType === ELEMENT_NODE) {
        if ((node as Element).getAttribute(BRIDGE_REDACT_ATTR) === 'true') {
          out += REDACTED_VALUE;
          return FILTER_REJECT; // do not enter the boundary
        }
        if (isNonRenderedElement(node as Element)) return FILTER_REJECT;
        return FILTER_SKIP; // descend, emit nothing for the element itself
      }
      out += node.nodeValue ?? '';
      return FILTER_ACCEPT;
    },
  });
  while (walker.nextNode()) {
    // acceptNode accumulates `out` in document order.
  }
  return out;
}

/**
 * The rendered text of `el` (see `renderedText`) with every
 * `data-bridge-redact="true"` DESCENDANT subtree replaced by one
 * `REDACTED_VALUE`. Text of `<script>`, `<style>`, `<template>`, `<noscript>`,
 * `hidden` and `display:none` descendants is not included. When nothing below
 * `el` is a boundary or non-rendered this is exactly `textContent`.
 *
 * Note an EMPTY boundary still reads as the sentinel: the reader reveals THAT a
 * redacted region is there, never what it holds.
 */
export function textOutsideBoundaries(el: Element): string | null {
  const index = activeBoundaryIndex;
  if (hasRedactionBoundaryBelow(el) && index !== null && index.root.contains(el)) {
    return indexedTextOutsideBoundaries(index, el);
  }
  return renderedText(el);
}

/**
 * The text of `el` as any reader that echoes a NAME or LABEL must see it:
 * `REDACTED_VALUE` when `el` sits inside a boundary, otherwise its text with
 * every boundary below replaced by the sentinel (`textOutsideBoundaries`).
 * Used for the text of a `<label>` or an `aria-labelledby` target, which the
 * NAMED element's own verdict says nothing about.
 */
export function textExcludingBoundaries(el: Element): string | null {
  if (closestRedactionBoundary(el as HTMLElement) !== null) return REDACTED_VALUE;
  return textOutsideBoundaries(el);
}

/**
 * `true` when `el` is inside a boundary or has one below it — any read of its
 * subtree text has to go through `textExcludingBoundaries`.
 */
export function touchesRedactionBoundary(el: Element): boolean {
  return closestRedactionBoundary(el as HTMLElement) !== null || hasRedactionBoundaryBelow(el);
}

/**
 * `truncateCodePoints`, except a cut never leaves a FRAGMENT of
 * `REDACTED_VALUE` (`"[RE"`) that a consumer matching the sentinel would not
 * recognise: a sentinel the cut would split is dropped whole.
 */
export function truncateKeepingSentinel(raw: string, maxLen: number): string {
  const cut = truncateCodePoints(raw, maxLen);
  if (cut.length === raw.length) return cut;
  for (let i = raw.indexOf(REDACTED_VALUE); i !== -1 && i < cut.length; ) {
    if (i + REDACTED_VALUE.length > cut.length) return cut.slice(0, i);
    i = raw.indexOf(REDACTED_VALUE, i + REDACTED_VALUE.length);
  }
  return cut;
}

/**
 * An element's own VALUE, scrubbed (VALUE axis), or `undefined` when the
 * element has no value of its own and its text is what a reader wants.
 *
 *   - `<input>` / `<textarea>` / `<select>`: `.value`; an empty string is a
 *     meaningful state and is kept.
 *   - `<button>` / `<option>` / `<data>` carrying an explicit `value`
 *     ATTRIBUTE: that attribute, `""` included (a placeholder
 *     `<option value="">` agrees with its `<select>`).
 *   - anything else: `undefined`. Several elements expose a `.value` PROPERTY
 *     that is not a value a reader asked for: `<li>` / `<meter>` / `<progress>`
 *     are numbers, and `<output>.value` IS its own raw `textContent`, which
 *     would read a redaction boundary below it verbatim.
 */
export function readScrubbedOwnValue(
  el: HTMLElement,
  verdict?: RedactionVerdict
): Scrubbed<string> | undefined {
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return readScrubbedValue(el as HTMLInputElement, verdict);
  }
  if ((tag === 'BUTTON' || tag === 'OPTION' || tag === 'DATA') && el.hasAttribute('value')) {
    return scrubValueByVerdict(el.getAttribute('value') ?? '', verdict ?? verdictOf(el));
  }
  return undefined;
}

/**
 * Required-string variant of the CONTENT scrub, for a wire field typed as a
 * NON-optional `Scrubbed<string>` (e.g. `AIDiscoveredElement.description`).
 * Unlike `scrubContentByVerdict` it never returns `undefined`: an empty input
 * stays the (branded) empty string rather than collapsing to `undefined`,
 * because the destination field must always be present. Content-redacted →
 * the sentinel.
 */
export function scrubContentRequired(raw: string, v: RedactionVerdict): Scrubbed<string> {
  return (v.content ? REDACTED_VALUE : raw) as Scrubbed<string>;
}

/**
 * Required-string variant of the VALUE scrub, for a wire field typed as a
 * NON-optional `Scrubbed<string>` (e.g. `FormFieldState.value`). Value-redacted
 * (password OR boundary) → the sentinel; otherwise the branded raw string.
 */
export function scrubValueRequired(raw: string, v: RedactionVerdict): Scrubbed<string> {
  return (v.value ? REDACTED_VALUE : raw) as Scrubbed<string>;
}

/**
 * Scrub a DOM-DERIVED alias list. §4.6: aliases are generated wholesale from
 * an element's `aria-label` / `placeholder` / `title` / text, so a
 * content-redacted element must contribute NONE — the array collapses to `[]`
 * (mirrors the `redacted ? [] : generateAliases(...)` shape at the choke
 * point). Non-redacted: the raw list, branded. The brand-cast is confined to
 * this module. NOTE: developer-SET aliases are a separate, documented boundary
 * — callers merge those back AFTER this scrub (they are not DOM-derived).
 */
export function scrubAliases(aliases: string[], v: RedactionVerdict): Scrubbed<string>[] {
  return (v.content ? [] : aliases) as Scrubbed<string>[];
}

/**
 * Brand a DEVELOPER-AUTHORED string that is a documented §4.6 boundary
 * exemption — `element.label` / `element.description` / `element.aliases` set
 * EXPLICITLY on the registration, NOT scraped from the DOM. §4.6 protects
 * DOM-DERIVED content; a value the developer hand-wrote onto the registration
 * is their deliberate choice and passes through verbatim (a dev who writes a
 * secret into `aliases` still ships it — out of scope, by design). This is the
 * ONE sanctioned brand-without-scrub, and it exists so those trusted fields can
 * flow into a `Scrubbed<string>` wire slot. It must NEVER wrap a raw DOM read —
 * that is what `scrubContent`/`scrubValue` are for. The cast is confined here.
 */
export function trustDeveloperContent(raw: string): Scrubbed<string>;
export function trustDeveloperContent(raw: string | undefined): Scrubbed<string> | undefined;
export function trustDeveloperContent(raw: string | undefined): Scrubbed<string> | undefined {
  return raw as Scrubbed<string> | undefined;
}

/**
 * Container brand for a `Record<string, string>` attribute payload (plan
 * limit 3: fields inside cannot be branded individually, so the whole map is
 * made constructible only through this factory). CONTENT axis: inside a
 * content-redaction boundary every attribute VALUE collapses to the sentinel
 * while KEYS survive (attribute names are developer-authored, not secrets).
 *
 * VALUE axis: the `value` attribute IS the element's value (react-dom mirrors
 * a controlled input's live value into it), so under a VALUE-only verdict — a
 * bare `<input type="password">` — that one entry collapses too, while every
 * other attribute stays raw and the field stays addressable. Without this arm
 * a password input's `state.value` was scrubbed and its `attributes.value`
 * shipped the cleartext beside it. Identifier attributes (`data-testid`,
 * `data-awas-element`) stay raw under a VALUE-only verdict, matching
 * `createElementIdentifier`, which ships them for addressability anyway.
 */
export function scrubRecord(
  rec: Record<string, string>,
  v: RedactionVerdict
): Scrubbed<Record<string, string>> {
  if (v.content) {
    const out: Record<string, string> = {};
    for (const key of Object.keys(rec)) out[key] = REDACTED_VALUE;
    return out as Scrubbed<Record<string, string>>;
  }
  if (v.value && Object.prototype.hasOwnProperty.call(rec, 'value')) {
    const out: Record<string, string> = { ...rec, value: REDACTED_VALUE };
    return out as Scrubbed<Record<string, string>>;
  }
  return rec as Scrubbed<Record<string, string>>;
}

/**
 * Container brand for a React-fiber prop bag (`extractReactState`). VALUE axis
 * — a controlled `<input type="password">`'s `props.value` IS the cleartext
 * secret: inside a value-redaction verdict every prop VALUE collapses to the
 * sentinel while prop KEYS survive (they are source identifiers the developer
 * wrote, useful for orientation and not themselves sensitive).
 */
export function scrubReactProps(
  props: Record<string, unknown>,
  v: RedactionVerdict
): Scrubbed<Record<string, unknown>> {
  if (!v.value) return props as Scrubbed<Record<string, unknown>>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(props)) out[key] = REDACTED_VALUE;
  return out as Scrubbed<Record<string, unknown>>;
}

/**
 * Field-by-field scrub of a media observation's facts. CONTENT axis: inside a
 * content-redaction boundary a media element's URL/text fields ARE the
 * rendered secret — a `data:image/...;base64,...` URI can be a QR code or a
 * one-time key, a signed URL carries a token in its query string, `altText`
 * describes the sensitive image, and the slot id is an attribute value. Those
 * collapse to the sentinel, PRESENCE-preserving (a missing `alt` stays
 * missing, so a missing-alt audit still works). The STRUCTURAL facts
 * (`mediaType`, dimensions, effective resolution, `format`, `sizes`, loading
 * state, weight, LCP/CLS, video timing) SURVIVE, so oversize / lazy-load /
 * playback audits keep working inside a redacted subtree.
 */
function scrubMediaFacts(facts: MediaFacts): MediaFacts {
  return {
    ...facts,
    src: facts.src ? REDACTED_VALUE : facts.src,
    altText: facts.altText ? REDACTED_VALUE : facts.altText,
    srcset: facts.srcset ? REDACTED_VALUE : facts.srcset,
    slotId: facts.slotId ? REDACTED_VALUE : facts.slotId,
    sources: facts.sources?.map((s) => ({
      ...s,
      srcset: s.srcset ? REDACTED_VALUE : s.srcset,
    })),
    videoState: facts.videoState
      ? {
          ...facts.videoState,
          poster: facts.videoState.poster ? REDACTED_VALUE : facts.videoState.poster,
        }
      : facts.videoState,
  };
}

/**
 * The ONE scrub for a media observation — and the only way to mint
 * `Scrubbed<MediaObservation>`, the type every wire carrier of media metadata
 * declares (`ElementState.mediaMetadata`, `DiscoveredElement.mediaMetadata`,
 * the snapshot element). A raw capture therefore cannot reach a client
 * without passing through here: that bypass — the registry's refresh override
 * writing the raw capture into `state.mediaMetadata` beside a scrubbed
 * top-level copy — is the defect this brand closes.
 *
 * Inside a content boundary a `measured` observation's facts are scrubbed (see
 * {@link scrubMediaFacts}) and an `unknown` observation's `detail` collapses to
 * the sentinel too (prose is never allowed to carry what the facts may not);
 * the provenance — producer, times, coverage — is structural and survives.
 * Outside a boundary the observation passes through untouched (zero copy).
 *
 * Fail-closed: inside a boundary, anything that is not an observation this
 * function can read field by field (an untyped caller's legacy flat object)
 * is DROPPED rather than passed through — a shape it cannot scrub is a shape
 * it cannot ship.
 */
export function scrubMediaMetadata(
  meta: MediaObservation | undefined,
  v: RedactionVerdict
): Scrubbed<MediaObservation> | undefined {
  if (!meta) return undefined;
  if (!v.content) return meta as Scrubbed<MediaObservation>;
  switch (meta.status) {
    case 'measured':
      if (meta.value === null || typeof meta.value !== 'object') return undefined;
      return { ...meta, value: scrubMediaFacts(meta.value) } as Scrubbed<MediaObservation>;
    case 'unknown':
      return {
        ...meta,
        unknown: { ...meta.unknown, detail: REDACTED_VALUE },
      } as Scrubbed<MediaObservation>;
    case 'absent':
      return meta as Scrubbed<MediaObservation>;
    default:
      return undefined;
  }
}

/**
 * The ONE `<select>` option-list scrub, shared by all three `getElementState`
 * builders (`core/registry.ts`, `control/action-executor.ts`,
 * `render-log/dom-capture.ts`) so the shape — crucially the COUNT-collapse
 * decision — cannot drift between them.
 *
 * VALUE axis. When value-redacted (password OR boundary) the whole option list
 * collapses to a SINGLE synthetic entry, so neither the option COUNT nor the
 * selected-INDEX carries a signal: an env/tenant switcher's option list, and
 * its cardinality, can itself be sensitive. When not redacted, every option's
 * `value`/`label` is minted through the value scrub (a no-op passthrough on the
 * common path) and the real count + `selected` flags survive.
 *
 * Returns the three `ElementState` fields the caller assigns verbatim — there
 * is no per-builder mapping left to diverge.
 */
export function scrubSelectState(
  el: HTMLSelectElement,
  v: RedactionVerdict
): {
  value: Scrubbed<string> | undefined;
  selectedOptions: Scrubbed<string>[];
  availableOptions: Array<{ value: Scrubbed<string>; label: Scrubbed<string>; selected: boolean }>;
} {
  const value = scrubValueByVerdict(el.value, v);
  if (v.value) {
    const sentinel = scrubValueRequired(REDACTED_VALUE, v);
    return {
      value,
      selectedOptions: [sentinel],
      availableOptions: [{ value: sentinel, label: sentinel, selected: false }],
    };
  }
  return {
    value,
    selectedOptions: Array.from(el.selectedOptions)
      .map((opt) => scrubValueByVerdict(opt.value, v))
      .filter((x): x is Scrubbed<string> => x !== undefined),
    availableOptions: Array.from(el.options).map((opt) => ({
      value: scrubValueRequired(opt.value, v),
      label: scrubValueRequired(opt.label || opt.text || opt.value, v),
      selected: opt.selected,
    })),
  };
}
