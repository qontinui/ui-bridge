/**
 * `POST /vision/assert` evaluated in the tab: validate, measure, evaluate.
 *
 * ONE implementation for both SDK transports (the pattern of
 * `specs/quality-request.ts` `evaluateRegisteredQuality`): the relay's
 * browser-side dispatcher (`react/commandHandlers.ts`, `case 'visionAssert'`)
 * and the in-process handlers (`server/handlers.ts`, `visionAssert`) both call
 * {@link evaluateVisionAssertions}, so a relay harness with no runner gets the
 * same answer whichever transport reaches the page.
 *
 * Three layers, kept apart so the evaluation can be pinned to vision-core:
 *  1. `./assertion-request` validates the body (the relay handler also runs it
 *     before dispatch, so a malformed body never reaches a tab);
 *  2. this module MEASURES the live DOM into vision-core's snapshot model —
 *     each element once per request, with one shared `getComputedStyle` cache;
 *  3. `./assertion-eval` evaluates that model with a pure port of vision-core,
 *     which the vendored conformance fixture holds to vision-core case by case.
 *
 * What the tab measures, per kind (plan
 * 2026-11-09-ui-bridge-relay-evaluates-vision-assertions-in-the-tab, Phase 1):
 *
 * - `contrast_meets_wcag` — the text colour and the opaque backdrop under the
 *   element's first rendered text run, composited bottom-up over the paint
 *   stack at that point: the DOM ancestors whose box lies under it, every
 *   element `document.elementsFromPoint` shows beneath the text, and each
 *   layer's `::before` / `::after` background. Text slotted into an OPEN
 *   shadow tree takes its colour and font from its slot, and that tree's own
 *   hit test gives the stack: its elements beneath the text and over it, the
 *   slot's ancestors among them. Unslotted text is not rendered, so it is
 *   unknown, and a CLOSED root cannot be told from light DOM. The document hit
 *   test retargets any other shadow content to its host, so an open shadow
 *   host beneath light-DOM text laid over it is read by its own box alone,
 *   whatever its tree paints beneath the text. A background image
 *   (gradients included), `filter`, `backdrop-filter`, `mix-blend-mode`,
 *   replaced content (`<img>`, `<video>`, `<canvas>`, …), a layer's border,
 *   scrollbar or inset box-shadow where it reaches the text, the glyphs of a
 *   `::before` / `::after` positioned there, or a
 *   `pointer-events: none` layer the hit test cannot order, anywhere the
 *   text could show it, makes the colour
 *   `unknown{input_missing}`; so does an ancestor with `opacity < 1` that
 *   contains the first opaque layer. A `pointer-events: none` layer is looked
 *   for anywhere on the page, open shadow roots included, by one walk of the
 *   composed tree per request that measures contrast — its background, its
 *   frame, its own text and its `::before` / `::after` alike: one
 *   positioned onto the text from inside an element whose own box misses it
 *   (a fixed scrim in a sticky header) is found too, and so is an open
 *   popover's `::backdrop`, which the UA sheet makes click-through: one that
 *   paints over text outside its popover is `unknown{input_missing}`, even
 *   where the popover, or a block holding it, is at `opacity: 0`: neither
 *   fades the backdrop. Content in the top layer (an open popover, a modal
 *   dialog) is read as the browser draws it: out of its ancestors'
 *   transforms, opacity, filters and clips, at the zoom it inherits, over
 *   its own `::backdrop` and that of every top-layer element holding it,
 *   and over all of the page: a page element's `::before` / `::after` under
 *   it is read as unreadable (where among the page's layers it paints is
 *   not resolved), but for one at a negative `z-index` in an element that
 *   is a stacking context, which paints just above that element's
 *   background, beneath its content, and is composited there exactly; a
 *   modal dialog's page is read as unreadable too, being inert, so the hit
 *   test lists none of it; only an opaque top-layer background or
 *   `::backdrop` hides them. A
 *   translucent colour or an opacity group above the first opaque layer is
 *   composited exactly. With no opaque layer, the base is the `Canvas`
 *   colour under the root's `color-scheme`. Every layer the hit
 *   test shows ABOVE the text (a scrim, an overlay, a sheet), open shadow
 *   roots included, is read too: a plain translucent colour is composited
 *   over the text and its backdrop alike, so a white 80% scrim over black
 *   text is ~1.6:1, not 21:1; one that covers the text (opaque), or paints
 *   over it in a way the DOM cannot read (an image, a filter, a
 *   backdrop-filter, a blend, replaced or generated content, its own text,
 *   its border, a scrollbar or an inset box-shadow over the text, a custom
 *   element with no open shadow root), is `unknown{input_missing}` naming
 *   the layer. A layer listed above for what it paints outside its own box
 *   (a stretched link's `::after` across its card) paints its own
 *   background only inside that box. An outer box-shadow and an outline are
 *   read nowhere: one cast over the text by an element whose box misses it,
 *   and an outline a negative `outline-offset` pulls inside its box, are not
 *   seen. A positioned `::before` / `::after` is read where its 2D transform
 *   (its `transform`, `translate`, `rotate` and `scale`) places it and every
 *   2D transform and `zoom` above it (and its own `zoom`) draws it, the
 *   text's point taken into its own box. A fixed one inside an element that
 *   holds fixed boxes (a transform, a filter, `contain`, `content-visibility`,
 *   `transform-style: preserve-3d`, a `will-change` naming one) is laid out
 *   against that element's padding box, as an absolute one is against its
 *   containing block (which `will-change: position` makes too). A transform
 *   applies only where the browser applies one: a plain inline box, a ruby
 *   box and a `display: contents` element are drawn at their zoom alone,
 *   whatever their computed `transform`, and hold a fixed or absolute box
 *   only by a filter, or an absolute one by a position; `display: contents`
 *   holds none. An inline box split over lines holds its absolute boxes from
 *   its first line's start (its last line's under rtl). Under a 3D transform
 *   or a motion path, on vertical lines, or where a turn or flip draws a
 *   split inline box, it is not pinned down. One in normal flow (static, or
 *   relatively positioned) of the text's element or of an ancestor, whose
 *   flow holds the text, is laid out beside
 *   the text, so it is read only where its relative offsets or its 2D
 *   transform, as the transforms and zoom above draw them, move it at least
 *   as far as the text's point lies inside its run (half the run's height or
 *   width, the lesser); one a negative margin or a shared grid area lays over
 *   the text is not seen, nor one the text's own relative offset or
 *   transform moves the text over, and one a 3D transform or a motion path
 *   moves is read only where its offsets move it. Text positioned out of that
 *   flow, or floated (a float on a flex or grid item does not apply), may lie
 *   over it: it is read as one of a layer beneath the text is. One in normal
 *   flow of any other layer beneath the text lies where its place in that
 *   layer's flow can put it — in a block container on horizontal lines, a
 *   `::before` from the content box's top and a `::after` after the last
 *   in-flow content, as deep as itself and its margins (a line, inline),
 *   across the box; elsewhere (a flex or grid item, a `<button>` or an
 *   `align-content` that lays the content lower, and for a `::after` or an
 *   inline `::before` a line an atomic inline, or an inline box of another
 *   line-height, font size or `vertical-align`, may make taller) anywhere
 *   in the layer's box; past the box only as far as its content overflows a
 *   side the box does not clip (anywhere on screen where a turned box's
 *   overflow is not known) — so one that paints and can reach the text is
 *   `unknown{input_missing}`. One at `opacity: 0` paints nothing. A
 *   transparent one of the text's own element or of a layer beneath the text,
 *   whose box the computed style does not pin down (one its relative offsets
 *   nudge, a 3D transform, a motion path), is taken to paint nothing, so its
 *   glyphs and its frame are not seen, over the text as well. An ancestor
 *   whose box misses the text paints its background and frame elsewhere,
 *   and is read
 *   for its `::before` / `::after` alone (a page backdrop the body draws with
 *   a fixed `::before`, under a footer fixed below the body). A click-through
 *   `::before` / `::after` is looked for whatever its element computes; one
 *   whose box is not pinned down is seen only in its element's box, or as
 *   far as its offsets and transform move it. An
 *   ANCESTOR of the text the hit test lists above it paints its own box
 *   beneath its content, so only what it draws over the text is read — a
 *   positioned `::before` / `::after` (a stretched link), one in normal flow
 *   its transform moves over the text (a plain inline one's transform moves
 *   nothing), its open shadow tree's elements above
 *   the text — unless a negative `z-index` sinks the text past it, and then
 *   all of it is a layer above. One listed above with none of them (a closed
 *   shadow tree's overlay) is `unknown{input_missing}`. The text's own element
 *   listed twice with layers between — for its text and for its own
 *   positioned `::before` / `::after`, a stretched link under a veil — is
 *   `unknown{hit_test_unmeasurable}`: which listing is the text's is not
 *   known. For text drawn through a shadow tree the same holds of the element
 *   on its path the text is found at in that tree ({@link shadowSplit}).
 *
 * ROUNDING (plan 2026-11-09 Phase 0's contract): every box below is handed to
 * the evaluator UNROUNDED, and the evaluator rounds it as its kind does —
 * `text_fits_container`'s comparison box UP, the geometry kinds' boxes and
 * clips edge by edge to the NEAREST pixel. Nothing here rounds a box.
 *
 * - `text_fits_container` — a block-level element's `scrollWidth` /
 *   `scrollHeight`, with its borders and scrollbars added back, against its
 *   border box (vision-core's comparison); strictly greater fails. Both sides
 *   are LAYOUT sizes (the used `width` / `height`, `scroll*`, `client*`), so a
 *   CSS transform neither reads as overflow nor rounds one away. An inline
 *   element is measured by its own line fragments (`getClientRects`) against
 *   the content box of the block it lays out in, brought back to layout
 *   pixels by the block's scale, so a sibling's overflow is not its own; when
 *   it exposes no fragment, the block's extents stand in only if it is all
 *   the block holds, else `unknown{input_missing}`. No text is
 *   `unknown{input_missing}`.
 * - `no_overlap` — border boxes (`getBoundingClientRect`), each edge rounded
 *   to the nearest pixel by the evaluator and never up, or adjacent
 *   fractional boxes would read as overlapping.
 * - `element_above` — paint order from `document.elementsFromPoint` at sample
 *   points inside both the pair's intersection and the viewport. The
 *   evaluator never scrolls; no sample showing both is
 *   `unknown{hit_test_unmeasurable}`.
 * - `no_clipping` — each registered element's border box against the padding
 *   box of its nearest ancestor that clips that axis (`overflow-x` /
 *   `overflow-y` of `hidden` or `clip`, or `contain: paint`), following the
 *   containing-block chain, so an absolutely or fixed positioned element is
 *   not checked against an ancestor that does not clip it, and nothing above
 *   the top layer clips an open popover or a modal dialog, or what they
 *   hold. A scroll container (`overflow` `auto` or `scroll`) clips on one
 *   side only: content scrolled
 *   out past its far side is reachable, while content past the edge it
 *   scrolls from (its block-start and inline-start edges as `writing-mode`
 *   and `direction` place them: the top and the left by default; in a
 *   vertical writing mode the block-start edge is the right one under
 *   `vertical-rl` and `sideways-rl` and the left one under `vertical-lr` and
 *   `sideways-lr`, and the inline-start edge the top one, the bottom one
 *   under `sideways-lr`; `direction: rtl` moves the inline-start edge to the
 *   opposite side; a reversed flex container swaps them along its reversed
 *   axes) is out of reach at every scroll position, as a badge
 *   pulled above a scroll container's top edge is. So the nearest scroll
 *   container settles that axis with that one edge, and an ancestor further
 *   out is compared with the scroll container's own box instead. The
 *   element set is the registry's — the same set every UI Bridge read and
 *   the runner path see. An element nothing clips is not a compared pair;
 *   zero compared pairs is `unknown{input_missing}`.
 *
 * SECURITY SURFACE: this executes no caller-supplied code. It is a fixed
 * evaluator over a typed, validated assertion list; the only caller input
 * that reaches the DOM is an element id, used as a registry key. It reads the
 * tab and writes nothing to it.
 *
 * REDACTION (§4.6): element text reaches a result only through
 * `scrubContentByVerdict`, against the element's own verdict — inside a
 * `data-bridge-redact` boundary it is `[REDACTED]`. An element that holds
 * such a boundary below it (`hasRedactionBoundaryBelow`) is echoed as the
 * bare `[REDACTED]`: the boundary-aware text reader reads a container's
 * whole text content, its `<script>` and hidden text included, which the
 * rendered text does not show. Geometry, colours and ids are not content.
 */

import { isHiddenVisibility } from '../core/element-state';
import {
  Observation,
  type ObservationProducer,
  type UnknownCode,
  type UnmeasuredDimension,
} from '../observation/observation';
import { parseColor, type RGBA } from '../specs/color-utils';
import { pageCanvas } from '../core/page-canvas';
import { computeVisibleText, isInteractionBlocked, readInteractionBlockers } from '../core/a11y';
import { classList } from '../core/class-name';
import { isGeometryRow } from '../core/geometry-element';
import {
  composedParent,
  effectiveOpacity as effectiveOpacityOf,
  inTopLayer,
  paintParent,
  shadowRootOf,
} from '../core/composed-tree';
import {
  hasRedactionBoundaryBelow,
  REDACTED_VALUE,
  scrubContentByVerdict,
  verdictOf,
} from '../core/redaction';
import { parseVisionAssertRequest } from './assertion-request';
import {
  evaluateVisionAssertion,
  foldVisionOutcomes,
  isInTabAssertionKind,
  paintOrderKey,
  snapshotCoverageOf,
  type ClipBounds,
  type MeasuredElement,
  type MeasuredUnknown,
  type PaintOrderEvidence,
  type VisionEvalInput,
} from './assertion-eval';
import type {
  SnapshotAttribution,
  VisionAssertResponse,
  VisionAssertion,
  VisionAssertionResult,
  VisionRegion,
  VisionRgb,
} from './wire';

declare const __SDK_VERSION__: string;

/** Producer id of the SDK's in-tab vision assertions (never `vision-core/assertions`). */
export const SDK_VISION_ASSERTIONS_PRODUCER_ID = 'sdk/vision-assertions';

/**
 * The registry the evaluation reads. `UIBridgeRegistry` and the in-process
 * handlers' `RegistryLike` both satisfy it.
 */
export interface VisionAssertSource {
  /** Every registered element, in registry order: page-wide `no_clipping`'s element set. */
  getAllElements(): readonly unknown[];
  /** Exact registry lookup of an operand id. */
  getElement(id: string): unknown;
  /**
   * The identity of the registry as it stands, whose `snapshotId` attributes the
   * evaluation — `UIBridgeRegistry.mintSnapshotIdentity`, which serializes
   * nothing.
   */
  mintSnapshotIdentity?(): { snapshotId?: unknown };
}

export interface EvaluateVisionAssertionsOptions {
  /**
   * Resolve an operand id to its live element. Defaults to the registry
   * lookup. A resolver answering `null` / `undefined` means the operand is not
   * in the snapshot (vision-core's missing operand, `unknown{input_missing}`).
   */
  resolveOperand?: (id: string) => Element | null | undefined;
  /** Clock, for tests. */
  now?: () => number;
}

function sdkVersion(): string {
  return typeof __SDK_VERSION__ === 'string' ? __SDK_VERSION__ : 'unknown';
}

function producer(): ObservationProducer {
  return { id: SDK_VISION_ASSERTIONS_PRODUCER_ID, version: sdkVersion() };
}

/**
 * A registry element's live DOM element, if it has one OF ITS OWN. A
 * geometry-backed element (`core/geometry-element`) has none: its `element`
 * is the host canvas its whole scene shares, so measuring it would report the
 * canvas's box, clip, text and colour as the entity's (and name the canvas by
 * an entity's id).
 */
function elementOf(registered: unknown): Element | null {
  if (typeof registered !== 'object' || registered === null) return null;
  if (isGeometryRow(registered)) return null;
  const el = (registered as { element?: unknown }).element;
  return typeof Element !== 'undefined' && el instanceof Element ? el : null;
}

function registeredId(registered: unknown): string | undefined {
  if (typeof registered !== 'object' || registered === null) return undefined;
  const id = (registered as { id?: unknown }).id;
  return typeof id === 'string' ? id : undefined;
}

/** The DOM is the thing measured: without one, nothing can be. */
function hasDom(): boolean {
  return typeof document !== 'undefined' && typeof window !== 'undefined';
}

/**
 * Validate `request`, measure the tab, and evaluate. Throws
 * `VisionAssertRequestError` (→ `UB-VALIDATION-ERROR`) on a malformed body;
 * every other condition is an ANSWER — an `unknown` result with a code — not
 * a thrown error.
 */
export function evaluateVisionAssertions(
  source: VisionAssertSource,
  request: unknown,
  options: EvaluateVisionAssertionsOptions = {}
): VisionAssertResponse {
  const { assertions } = parseVisionAssertRequest(request);
  const now = options.now ?? Date.now;

  if (!hasDom()) {
    const detail =
      'this handler runs without a DOM (no `document`), so nothing was measured. Serve ' +
      '/vision/assert from the page (the SDK relay), or send the request to the runner ' +
      '(POST /ui-bridge/vision/assert).';
    const results = assertions.map((a) => noDomResult(a, detail));
    return envelope(results, [], { state: 'absent' }, null, now());
  }

  const observedAt = now();
  const attribution = snapshotAttributionOf(source);
  const measurement = new TabMeasurement(source, options.resolveOperand);
  // `no_clipping` reads the whole registry, in registry order: measure it
  // first, so the snapshot's element order IS the registry's and the first
  // offender reported is the one vision-core would report.
  if (assertions.some((a) => a.type === 'no_clipping')) measurement.measureClipsOfRegistry();
  for (const a of assertions) measurement.measureFor(a);
  const input = measurement.input();
  const results = assertions.map((a) => evaluateVisionAssertion(a, input));
  return envelope(results, input.elements, attribution, observedAt, now());
}

function noDomResult(assertion: VisionAssertion, detail: string): VisionAssertionResult {
  // A kind the tab does not implement keeps its own, more specific answer.
  if (!isInTabAssertionKind(assertion.type)) return evaluateVisionAssertion(assertion, null);
  return {
    passed: false,
    outcome: 'unknown',
    code: 'capability_unavailable_in_build',
    detail,
    confidence: null,
    assertion,
  };
}

/** `attributed` with the snapshot id; `unattributed` when none is minted. */
function snapshotAttributionOf(source: VisionAssertSource): SnapshotAttribution {
  if (typeof source.mintSnapshotIdentity !== 'function') return { state: 'unattributed' };
  try {
    const id = source.mintSnapshotIdentity()?.snapshotId;
    return typeof id === 'string' && id.length > 0
      ? { state: 'attributed', snapshotId: id }
      : { state: 'unattributed' };
  } catch {
    return { state: 'unattributed' };
  }
}

/** The response envelope (`VisionAssertResponse`, `vision/wire.ts`). */
function envelope(
  results: VisionAssertionResult[],
  measured: readonly MeasuredElement[],
  attribution: SnapshotAttribution,
  observedAt: number | null,
  evaluatedAtMs: number
): VisionAssertResponse {
  const fold = foldVisionOutcomes(results);
  const evaluatedAt = new Date(evaluatedAtMs).toISOString();
  const unmeasured = new Map<string, UnmeasuredDimension>();
  for (const r of results) {
    if (r.outcome !== 'unknown' || r.code === undefined) continue;
    const key = `${r.assertion.type}\u0000${r.code}`;
    const entry = unmeasured.get(key);
    if (entry) entry.count += 1;
    else unmeasured.set(key, { dimension: r.assertion.type, count: 1, code: r.code });
  }
  const provenance = Observation.provenance({
    producer: producer(),
    observedAt,
    evaluatedAt: evaluatedAtMs,
    coverage: {
      considered: results.length,
      measured: fold.outcomeCounts.passed + fold.outcomeCounts.failed,
      unmeasured: [...unmeasured.values()],
    },
    confidence: null,
    cache: null,
    source: attribution.state === 'attributed' ? { snapshotId: attribution.snapshotId } : null,
  });
  const frame = Observation.unknown<never>(
    'capability_unavailable_in_build',
    'the in-tab evaluator captures no frame; no assertion it evaluates reads one. The runner ' +
      '(POST /ui-bridge/vision/assert) captures one for the pixel-reading kinds.',
    Observation.provenance({ producer: producer(), evaluatedAt: evaluatedAtMs })
  );
  return {
    results,
    outcomeCounts: fold.outcomeCounts,
    outcome: fold.outcome,
    unknownCodes: fold.unknownCodes,
    frame,
    coverage: snapshotCoverageOf(measured),
    evaluatedAt,
    snapshotAttribution: attribution,
    provenance,
  };
}

// ============================================================================
// DOM helpers
// ============================================================================

/** `ancestor` is `el` or one of its composed-tree ancestors. */
function containsComposed(ancestor: Element, el: Element): boolean {
  for (let x: Element | null = el; x; x = composedParent(x)) if (x === ancestor) return true;
  return false;
}

/** A border box in viewport CSS pixels, or undefined when the element generates no box. */
function boxOf(el: Element): VisionRegion | undefined {
  if (el.getClientRects().length === 0) return undefined;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

function viewport(): VisionRegion {
  const root = document.documentElement;
  const w = root.clientWidth || window.innerWidth;
  const h = root.clientHeight || window.innerHeight;
  return { x: 0, y: 0, w, h };
}

function intersect(a: VisionRegion, b: VisionRegion): VisionRegion | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  return x < right && y < bottom ? { x, y, w: right - x, h: bottom - y } : null;
}

function pointIn(p: { x: number; y: number }, r: VisionRegion): boolean {
  return p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
}

/** The smallest upright box holding every one of `boxes` given, or null for none. */
function unionOf(boxes: ReadonlyArray<VisionRegion | undefined>): VisionRegion | null {
  const present = boxes.filter((b): b is VisionRegion => b !== undefined);
  if (present.length === 0) return null;
  const left = Math.min(...present.map((b) => b.x));
  const top = Math.min(...present.map((b) => b.y));
  const right = Math.max(...present.map((b) => b.x + b.w));
  const bottom = Math.max(...present.map((b) => b.y + b.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** `r` grown by `by` on every side. */
function grown(r: VisionRegion, by: number): VisionRegion {
  return { x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by };
}

/**
 * `read`, called once and its answer kept: the page does not change while
 * one request is evaluated, so a layer's geometry is read at most once.
 */
function once<T>(read: () => T): () => T {
  let done = false;
  let value: T;
  return () => {
    if (!done) {
      value = read();
      done = true;
    }
    return value;
  };
}

/** A resolved `px` length, or NaN. */
function pxValue(v: string): number {
  return v.endsWith('px') ? Number(v.slice(0, -2)) : NaN;
}

/**
 * How far in from the padding box's edge the inset shadows of a computed
 * `box-shadow` can paint: the larger offset plus the blur and the spread,
 * for the widest-reaching inset shadow whose colour is not transparent. 0
 * when there is none. A colour that cannot be read counts as painting.
 */
function insetShadowReach(boxShadow: string): number {
  let reach = 0;
  // The commas between shadows, not the ones inside a colour function.
  for (const shadow of boxShadow.split(/,(?![^(]*\))/)) {
    if (!/\binset\b/.test(shadow)) continue;
    const colour = shadow.match(/[a-z-]+\([^)]*\)|#[0-9a-f]{3,8}\b/i);
    const rgba = colour ? parseColor(colour[0]) : null;
    if (rgba && rgba.a === 0) continue;
    const lengths = (shadow.match(/-?[\d.]+(?:e[+-]?\d+)?px/gi) ?? []).map((v) => pxValue(v) || 0);
    const [x = 0, y = 0, blur = 0, spread = 0] = lengths;
    reach = Math.max(reach, Math.max(Math.abs(x), Math.abs(y)) + blur + Math.max(0, spread));
  }
  return reach;
}

/** An edge-to-edge box in viewport pixels. */
type Edges = { left: number; top: number; right: number; bottom: number };

/** A border box inset by the border widths its style resolves, unscaled. */
function insetByBorders(r: VisionRegion, st: CSSStyleDeclaration): Edges {
  const side = (s: string): number => pxValue(st.getPropertyValue(`border-${s}-width`)) || 0;
  return {
    left: r.x + side('left'),
    top: r.y + side('top'),
    right: r.x + r.w - side('right'),
    bottom: r.y + r.h - side('bottom'),
  };
}

/**
 * What of a box's frame lies at `p`, a point inside its border box, over its
 * background: its border or a scrollbar where `p` lies outside its padding
 * box `pad`, else an inset box-shadow that reaches `p` from the padding
 * box's edge. `scale` turns the shadow's CSS pixels into the viewport's.
 * Null when neither does. Neither is composited: a border's colour is not
 * read and a shadow's blur is not modelled.
 */
function frameAt(
  st: CSSStyleDeclaration,
  pad: Edges,
  scale: number,
  p: { x: number; y: number }
): string | null {
  if (p.x < pad.left || p.x >= pad.right || p.y < pad.top || p.y >= pad.bottom) {
    return 'border or scrollbar';
  }
  const depth = Math.min(p.x - pad.left, pad.right - p.x, p.y - pad.top, pad.bottom - p.y);
  return depth < insetShadowReach(st.boxShadow ?? '') * scale ? 'inset box-shadow' : null;
}

/**
 * Whether a box draws a frame anywhere — a border side with a width and a
 * colour that is not transparent, or an inset box-shadow — for a box whose
 * geometry is not known, so neither is where its frame lies. A colour that
 * cannot be read counts as painting.
 */
function hasFrame(st: CSSStyleDeclaration): boolean {
  const side = (s: string): boolean =>
    (pxValue(st.getPropertyValue(`border-${s}-width`)) || 0) > 0 &&
    parseColor(st.getPropertyValue(`border-${s}-color`))?.a !== 0;
  return ['top', 'right', 'bottom', 'left'].some(side) || insetShadowReach(st.boxShadow ?? '') > 0;
}

/** Whether a box can show a scrollbar: it scrolls on an axis. */
function scrolls(st: CSSStyleDeclaration): boolean {
  return /auto|scroll|overlay/.test(`${st.overflowX} ${st.overflowY}`);
}

/**
 * The `will-change` values that make a box hold fixed descendants: the
 * properties some value of which would (as Chromium 147 lays them out). Each
 * is matched whole: one that only begins with such a name (`transform-origin`,
 * `contain-intrinsic-size`) holds none.
 */
const WILL_CHANGE_HOLDS_FIXED: ReadonlySet<string> = new Set([
  'transform',
  '-webkit-transform',
  'translate',
  'rotate',
  'scale',
  'offset-path',
  'perspective',
  '-webkit-perspective',
  'filter',
  '-webkit-filter',
  'backdrop-filter',
  'contain',
  'transform-style',
]);

/**
 * The `will-change` values that make a box no transform applies to (a plain
 * inline box) hold fixed descendants: the filters, as their values would.
 */
const WILL_CHANGE_FILTERS: ReadonlySet<string> = new Set([
  'filter',
  '-webkit-filter',
  'backdrop-filter',
]);

/** The names a box's computed `will-change` lists, each whole. */
function willChanges(st: CSSStyleDeclaration): Set<string> {
  return new Set((st.willChange ?? '').split(',').map((v) => v.trim()));
}

/**
 * The tags laid out as one atomic box even at `display: inline`: replaced
 * content, and a fieldset (as Chromium 147 lays them out; a form control
 * computes `inline-block` there).
 */
const ATOMIC_AT_INLINE = new Set([
  'IMG',
  'VIDEO',
  'AUDIO',
  'CANVAS',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'FIELDSET',
]);

/**
 * Whether a transform applies to `el`'s box: a block-level box, an atomic
 * inline one, a table row, row group, cell or caption, or an element in the
 * SVG namespace (CSS Transforms 1, "transformable element"). A plain inline
 * box, a ruby box, a table column and an element that generates no box
 * (`display: contents`) are not transformed, nor do perspective, a motion
 * path or containment apply to them, though their computed style names
 * them (as Chromium 147 lays them out).
 */
function transformable(el: Element, st: CSSStyleDeclaration): boolean {
  if (el.namespaceURI === 'http://www.w3.org/2000/svg') return true;
  const display = st.display ?? '';
  if (display === 'inline' || display === 'inline list-item') {
    return ATOMIC_AT_INLINE.has(el.tagName.toUpperCase());
  }
  return !/^(contents|none|ruby|table-column)/.test(display);
}

/** Whether a relatively positioned box's resolved offsets are all zero (or `auto`). */
function offsetsZero(st: CSSStyleDeclaration): boolean {
  return ['top', 'left', 'bottom', 'right'].every((side) => {
    const v = st.getPropertyValue(side);
    return v === 'auto' || v === '0px' || v === '';
  });
}

/**
 * Whether a transform applies to a `::before` / `::after`: one at a display
 * no transform applies to (a plain inline box, `contents`, ruby) is not
 * transformed, though its computed `transform` names one ({@link
 * transformable}).
 */
function pseudoTransformable(ps: CSSStyleDeclaration): boolean {
  const display = ps.display ?? '';
  if (display === 'inline' || display === 'inline list-item') return false;
  return !/^(contents|none|ruby|table-column)/.test(display);
}

/** Whether a box is transformed: by `transform`, `translate`, `rotate`, `scale` or a motion path. */
function hasTransform(st: CSSStyleDeclaration): boolean {
  return ['transform', 'translate', 'rotate', 'scale', 'offset-path'].some(
    (prop) => !['', 'none'].includes(st.getPropertyValue(prop).trim())
  );
}

/**
 * Where a positioned `::before` / `::after` paints: its border box as laid
 * out before any transform, in its containing block's own CSS pixels, and
 * `toLocal`, which takes a viewport point to where that point lies in those
 * coordinates (the inverse of the box's transform and of every transform
 * and zoom its containing block is drawn under), or null where nothing of
 * the box can lie (a transform that flattens it). A point lies in the
 * painted box when its local point lies in `box`, and its frame is read at
 * the local point, so a turned or scaled box is read as exactly as an
 * upright one. `bounds` is the upright box in the viewport that holds the
 * painted one, a pixel wider on each side, outside which no point lies in
 * it.
 */
interface PseudoExtent {
  box: VisionRegion;
  bounds: VisionRegion;
  toLocal: (p: { x: number; y: number }) => { x: number; y: number } | null;
}

/**
 * The 2D transform functions a box's computed `translate`, `rotate`, `scale`
 * and `transform` apply, in the order CSS applies them, a percentage
 * `translate` resolved against the box's `size`: '' for none, null for one
 * that is not 2D (a 3D rotation, a z translation or scale, a `matrix3d`) or
 * not read here (a `calc()` translate). With no `size` the translate is left
 * out: the list then stretches and turns as the box's does, but moves
 * nothing.
 */
function transformList(
  st: CSSStyleDeclaration,
  size: { w: number; h: number } | null
): string | null {
  // A property's values, split at the spaces between them, not at those
  // inside a function such as `calc()`.
  const value = (prop: string): string[] => {
    const v = st.getPropertyValue(prop).trim();
    if (v === '' || v === 'none') return [];
    const parts = [''];
    let depth = 0;
    for (const ch of v) {
      depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
      if (depth > 0 || !/\s/.test(ch)) parts[parts.length - 1] += ch;
      else if (parts[parts.length - 1] !== '') parts.push('');
    }
    return parts;
  };
  // A translate length in px; a percentage is of the box's size on its axis.
  const length = (v: string, along: number): string | null => {
    const n = v.endsWith('%') ? (Number(v.slice(0, -1)) * along) / 100 : pxValue(v);
    return Number.isFinite(n) ? `${n}px` : null;
  };
  const fns: string[] = [];
  const t = value('translate');
  if (t.length > 2 && pxValue(t[2]) !== 0) return null;
  if (t.length > 0 && size) {
    const x = length(t[0], size.w);
    const y = length(t[1] ?? '0px', size.h);
    if (x === null || y === null) return null;
    fns.push(`translate(${x}, ${y})`);
  }
  const r = value('rotate');
  if (r.length > 1 && !(r.length === 2 && r[0] === 'z')) return null;
  if (r.length > 0) fns.push(`rotate(${r[r.length - 1]})`);
  const s = value('scale');
  if (s.length > 2 && Number(s[2]) !== 1) return null;
  if (s.length > 0) fns.push(`scale(${s[0]}, ${s[1] ?? s[0]})`);
  const transform = st.transform ?? '';
  if (transform.startsWith('matrix3d')) return null;
  if (transform !== '' && transform !== 'none') fns.push(transform);
  return fns.join(' ');
}

/** The 2D linear part of a transform: `x' = a·x + c·y`, `y' = b·x + d·y`. */
interface Linear {
  a: number;
  b: number;
  c: number;
  d: number;
}

const NO_TRANSFORM: Linear = { a: 1, b: 0, c: 0, d: 1 };

/** `outer` applied after `inner`. */
function composeLinear(outer: Linear, inner: Linear): Linear {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
  };
}

/** The most `m` stretches any length: its largest singular value. */
function stretchOf(m: Linear): number {
  const t = m.a * m.a + m.b * m.b + m.c * m.c + m.d * m.d;
  const det = m.a * m.d - m.b * m.c;
  return Math.sqrt((t + Math.sqrt(Math.max(0, t * t - 4 * det * det))) / 2);
}

/** A box's own `zoom`: 1 for none, or for a value that is not a positive number. */
function zoomOf(st: CSSStyleDeclaration): number {
  const z = Number(st.getPropertyValue('zoom'));
  return z > 0 ? z : 1;
}

/**
 * How a box draws what it holds: the linear part of its own 2D transform
 * (its computed `rotate`, `scale` and `transform`; a `translate` only moves
 * it), at its own `zoom`. A box no transform applies to (`transformed`
 * false: a plain inline box, `display: contents`) draws it at its zoom
 * alone. Null for one this cannot read: a 3D one, a motion path
 * (`offset-path`).
 */
function ownLinear(st: CSSStyleDeclaration, transformed: boolean): Linear | null {
  if (!transformed) {
    const zoom = zoomOf(st);
    return { a: zoom, b: 0, c: 0, d: zoom };
  }
  const path = st.getPropertyValue('offset-path').trim();
  if (path !== '' && path !== 'none') return null;
  const zoom = zoomOf(st);
  const list = transformList(st, null);
  if (list === null) return null;
  if (list === '') return { a: zoom, b: 0, c: 0, d: zoom };
  if (typeof DOMMatrixReadOnly === 'undefined') return null;
  try {
    const m = new DOMMatrixReadOnly(list);
    // A zoom scales evenly, so before the transform or after is the same.
    return m.is2D ? { a: m.a * zoom, b: m.b * zoom, c: m.c * zoom, d: m.d * zoom } : null;
  } catch {
    return null;
  }
}

/**
 * How a containing block's own coordinates are drawn into the viewport by
 * every transform and zoom from it up: `x' = a·x + c·y + e`,
 * `y' = b·x + d·y + f`.
 */
interface Placement extends Linear {
  e: number;
  f: number;
}

/** The viewport's own coordinates, for a box positioned against it. */
const VIEWPORT: Placement = { ...NO_TRANSFORM, e: 0, f: 0 };

/**
 * `box`, a border box laid out before its transform in its containing
 * block's coordinates, which `place` draws into the viewport, with the map
 * from the viewport into those coordinates: the inverse of that placement
 * and of the box's computed `translate`, `rotate`, `scale` and `transform`
 * about its `transform-origin`. Null when that cannot be read here: a
 * motion path (`offset-path`), a 3D transform, a `calc()` translate, one
 * about a box other than the border box (`transform-box`), a value
 * `DOMMatrixReadOnly` does not parse, or no `DOMMatrixReadOnly` at all.
 */
function pseudoExtent(
  box: VisionRegion,
  st: CSSStyleDeclaration,
  place: Placement = VIEWPORT
): PseudoExtent | null {
  const path = st.getPropertyValue('offset-path').trim();
  if (path !== '' && path !== 'none') return null;
  const list = transformList(st, box);
  if (list === null) return null;
  const corners = [
    [box.x, box.y],
    [box.x + box.w, box.y],
    [box.x, box.y + box.h],
    [box.x + box.w, box.y + box.h],
  ];
  const upright = (qs: Array<{ x: number; y: number }>): VisionRegion => {
    const xs = qs.map((q) => q.x);
    const ys = qs.map((q) => q.y);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    return grown({ x: left, y: top, w: Math.max(...xs) - left, h: Math.max(...ys) - top }, 1);
  };
  if (list === '') {
    const { a, b, c, d, e, f } = place;
    const det = a * d - b * c;
    return {
      box,
      bounds: upright(corners.map(([x, y]) => ({ x: a * x + c * y + e, y: b * x + d * y + f }))),
      toLocal: (p) =>
        det === 0
          ? null
          : { x: (d * (p.x - e) - c * (p.y - f)) / det, y: (a * (p.y - f) - b * (p.x - e)) / det },
    };
  }
  const reference = st.getPropertyValue('transform-box').trim();
  if (reference === 'content-box' || reference === 'fill-box') return null;
  if (typeof DOMMatrixReadOnly === 'undefined') return null;
  const [ox, oy] = st.transformOrigin.split(' ').map(pxValue);
  if (!Number.isFinite(ox) || !Number.isFinite(oy)) return null;
  const cx = box.x + ox;
  const cy = box.y + oy;
  let matrix: DOMMatrixReadOnly;
  let inverse: DOMMatrixReadOnly;
  try {
    // Into the viewport: the box's own transform about its origin, then
    // the placement of its containing block.
    matrix = new DOMMatrixReadOnly([place.a, place.b, place.c, place.d, place.e, place.f])
      .translate(cx, cy)
      .multiply(new DOMMatrixReadOnly(list))
      .translate(-cx, -cy);
    inverse = matrix.inverse();
  } catch {
    return null;
  }
  return {
    box,
    bounds: upright(corners.map(([x, y]) => matrix.transformPoint({ x, y }))),
    toLocal: (p) => {
      const q = inverse.transformPoint({ x: p.x, y: p.y });
      return Number.isFinite(q.x) && Number.isFinite(q.y) ? { x: q.x, y: q.y } : null;
    },
  };
}

/** A box size in CSS pixels, unrounded. */
type FitSize = { w: number; h: number };

/**
 * The layers above the text at `p`, top first: each hit-stack entry above the
 * owner and, directly above it, whatever an OPEN shadow root it hosts places
 * above the text at `p`, at any depth ({@link shadowAbove}) —
 * `document.elementsFromPoint` retargets shadow content to its host, so a
 * scrim inside a custom element (or one nested in another) would otherwise go
 * unseen. A host's shadow content paints over the host's own background, so
 * it is listed before the host: the order is paint order, which compositing
 * the translucent ones needs. A CLOSED shadow root cannot be read; the caller
 * treats a custom element with no open root lying over the text as
 * unmeasurable.
 */
function coversAbove(
  above: readonly Element[],
  owner: Element,
  p: { x: number; y: number }
): Element[] {
  const out: Element[] = [];
  const seen = new Set<Element>();
  const visit = (el: Element): void => {
    if (seen.has(el)) return;
    seen.add(el);
    for (const inner of shadowAbove(el, owner, p)) visit(inner);
    out.push(el);
  };
  for (const el of above) visit(el);
  return out;
}

/**
 * The elements of `host`'s OPEN shadow root at `p` that paint above the
 * text's owner, top first. A shadow root's hit test lists the light-DOM
 * owner too, in paint order, so the ones after it paint beneath the text:
 * the ones its text is slotted into, among them.
 */
function shadowAbove(host: Element, owner: Element, p: { x: number; y: number }): Element[] {
  const root = host.shadowRoot;
  if (!root || typeof root.elementsFromPoint !== 'function') return [];
  const out: Element[] = [];
  for (const inner of root.elementsFromPoint(p.x, p.y)) {
    if (inner === owner) break;
    if (inner !== host && inner.getRootNode() === root) out.push(inner);
  }
  return out;
}

/**
 * The hit stack around slotted text, split at it: what paints above the text
 * and what paints beneath it. Text not drawn through any shadow tree keeps the
 * document's split (`fallback`). Otherwise the DEEPEST tree on the text's
 * flat-tree path is hit-tested: its list holds that tree's elements and, being
 * unretargeted for the trees around it, every outer layer too, in paint order.
 * The text is listed there at an element on its own path, so everything
 * before that paints over it. `null` when the tree lists nothing on the path,
 * or that element's listing cannot be told from one of its ::before / ::after.
 */
function shadowSplit(
  owner: Element,
  hitOwner: Element,
  p: { x: number; y: number },
  fallback: { above: Element[]; at: number; stack: Element[] }
): { above: Element[]; beneath: Element[] } | null {
  // The text's flat-tree path, numbered from the text outward.
  const path = new Map<Element, number>();
  let deepest: ShadowRoot | null = null;
  let depth = 0;
  for (let x: Element | null = owner; x; x = composedParent(x)) {
    path.set(x, path.size);
    const root = shadowRootOf(x);
    if (!root) continue;
    let d = 0;
    for (let r: ShadowRoot | null = root; r; r = shadowRootOf(r.host)) d += 1;
    if (d > depth) {
      deepest = root;
      depth = d;
    }
  }
  if (!path.has(hitOwner)) path.set(hitOwner, path.size);
  if (!deepest || typeof deepest.elementsFromPoint !== 'function') {
    return { above: fallback.above, beneath: fallback.stack.slice(fallback.at) };
  }
  const list = deepest.elementsFromPoint(p.x, p.y);
  // A ::before / ::after is listed as the element it belongs to. A box on the
  // path paints beneath its descendants there (unless a negative z-index sinks
  // one), so a listing above one of them (a stretched link's ::after) is not
  // that box: the text is at the first listing with nothing nearer to it on
  // the path listed after.
  let at = -1;
  let nearest = Infinity;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const step = path.get(list[i]);
    if (step === undefined || step > nearest) continue;
    nearest = step;
    at = i;
  }
  if (at < 0) return null;
  // The element found may itself be listed for its ::before / ::after: it has
  // no box there to be listed for, or it is listed again with a layer off the
  // path between, and which listing is the text's cannot be told.
  const found = list[at];
  const again = list.lastIndexOf(found);
  if (!boxCanBeHit(found, p) || list.slice(at + 1, again).some((x) => !path.has(x))) return null;
  return { above: list.slice(0, at), beneath: list.slice(at) };
}

/**
 * Whether the hit test can list `el` at `p` for its own sake: it has a box
 * that holds `p` and takes hits, or no box (`display: contents`) and no
 * ::before / ::after to be listed for either.
 */
function boxCanBeHit(el: Element, p: { x: number; y: number }): boolean {
  const st = window.getComputedStyle(el);
  if (st.display === 'contents') {
    // No box of its own: only a ::before / ::after could have listed it.
    return (['::before', '::after'] as const).every((which) =>
      ['none', 'normal'].includes(window.getComputedStyle(el, which).content)
    );
  }
  if (st.visibility !== 'visible' || st.pointerEvents === 'none') return false;
  return Array.from(el.getClientRects()).some(
    (r) => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom
  );
}

/** A defined custom element whose shadow tree, if any, is not open to reads. */
function isClosedCustomElement(el: Element): boolean {
  if (el.shadowRoot) return false;
  const registry = typeof customElements === 'undefined' ? undefined : customElements;
  return registry?.get(el.localName) !== undefined;
}

/** The hit test, or null when this DOM does not implement it. */
function hitStack(x: number, y: number): Element[] | null {
  const fn = (document as Document & { elementsFromPoint?: Document['elementsFromPoint'] })
    .elementsFromPoint;
  if (typeof fn !== 'function') return null;
  return fn.call(document, x, y);
}

/** Whether `el` holds a text node of its own that is not just whitespace. */
function hasOwnText(el: Element): boolean {
  return Array.from(el.childNodes).some((n) => n.nodeType === 3 && /\S/.test(n.nodeValue ?? ''));
}

/** Replaced content: its pixels are not CSS colours the DOM can read. */
const REPLACED_TAGS = new Set(['IMG', 'VIDEO', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'PICTURE']);

/** Form controls, laid out as atomic inline boxes whatever their computed display. */
const FORM_CONTROL_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'METER', 'PROGRESS']);

function isReplaced(el: Element): boolean {
  if (REPLACED_TAGS.has(el.tagName.toUpperCase())) return true;
  // An <svg> draws shapes in colours a background read does not see; the
  // outermost one is the box to treat as unreadable.
  return el.tagName.toLowerCase() === 'svg' && !(el.parentElement?.closest('svg') ?? null);
}

/** Premultiplied colour plus the share of it painted by an UNKNOWN layer. */
interface Paint {
  r: number;
  g: number;
  b: number;
  a: number;
  /** Alpha contributed by layers whose colour could not be read. */
  taint: number;
}

function premultiply(c: RGBA): Paint {
  return { r: c.r * c.a, g: c.g * c.a, b: c.b * c.a, a: c.a, taint: 0 };
}

/** An unreadable layer: opaque for coverage, all of it taint. */
const UNREADABLE: Paint = { r: 0, g: 0, b: 0, a: 1, taint: 1 };

/** Porter-Duff source-over, premultiplied. */
function over(src: Paint, dst: Paint): Paint {
  const k = 1 - src.a;
  return {
    r: src.r + dst.r * k,
    g: src.g + dst.g * k,
    b: src.b + dst.b * k,
    a: src.a + dst.a * k,
    taint: src.taint + dst.taint * k,
  };
}

function scale(p: Paint, f: number): Paint {
  return { r: p.r * f, g: p.g * f, b: p.b * f, a: p.a * f, taint: p.taint * f };
}

/** One paint operation at the sample point, bottom-up. */
interface PaintItem {
  /** The colour painted, or null for a layer whose colour cannot be read. */
  color: RGBA | null;
  /** The element whose opacity groups the paint belongs to. */
  owner: Element;
  /** Names the layer in an unknown's detail. */
  label: string;
  /**
   * Paints above all of the page, beneath the top layer (a page element's
   * pseudo-element under text in the top layer), wherever its own layer is.
   */
  abovePage?: boolean;
}

/**
 * A layer the hit test cannot see: `bounds`, a box outside which it paints
 * nothing (read once, or null where it paints nowhere), and what it paints
 * at a point: a phrase naming it ("a background", "its inset box-shadow"),
 * '' for a pseudo-element, which `part` names, or null where it paints
 * nothing. `part` is the pseudo-element of `layer` that paints and that the
 * hit test cannot see (`::before`, `::after`, `::backdrop`), whatever
 * `layer` computes; absent for `layer` itself.
 */
type HitHidden = {
  layer: Element;
  part?: string;
  bounds: () => VisionRegion | null;
  paintsAt: (p: { x: number; y: number }) => string | null;
};

/** What an element does to its content's overflow on one axis. */
type Overflow = 'clip' | 'scroll' | null;

/** Font properties besides family and size that can change the line a face makes. */
const FONT_METRIC_PROPS = [
  'font-weight',
  'font-style',
  'font-variant',
  'font-size-adjust',
  'font-stretch',
  'font-variation-settings',
  'font-optical-sizing',
  'font-synthesis',
];

/** The edge a scroll container scrolls from, per axis: `start` is left or top. */
type ScrollEdge = 'start' | 'end';

/** A padding box in viewport pixels, with the scale its element is drawn at. */
type PaddingBox = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  sx: number;
  sy: number;
};

/** Why a colour measurement stopped: returned instead of a colour. */
class ColorUnmeasured {
  constructor(readonly reason: MeasuredUnknown) {}
}

// ============================================================================
// The measurement
// ============================================================================

/**
 * One request's measurement of the tab. Each element is measured once per
 * facet, every computed style is read once, and the records come out in the
 * order they were first measured — the registry's, when `no_clipping` asked
 * for the whole registry first.
 */
class TabMeasurement {
  private readonly styles = new Map<Element, CSSStyleDeclaration>();
  private readonly pseudoStyles = new Map<
    Element,
    Partial<Record<'::before' | '::after', CSSStyleDeclaration>>
  >();
  private readonly records = new Map<string, MeasuredElement>();
  private readonly live = new Map<string, Element | null>();
  private readonly paintOrder = new Map<string, PaintOrderEvidence>();
  private readonly colorDone = new Set<string>();
  private readonly fitDone = new Set<string>();
  private readonly clipDone = new Set<string>();
  private registryIds: Map<Element, string> | null = null;
  private hitHidden: readonly HitHidden[] | null = null;
  private readonly linears = new Map<Element, Linear | null>();
  private canvas: { paint: Paint; label: string } | null = null;
  private canvasFrom: Element | null = null;

  constructor(
    private readonly source: VisionAssertSource,
    private readonly resolveOperand?: (id: string) => Element | null | undefined
  ) {}

  /** The snapshot the pure evaluator reads. */
  input(): VisionEvalInput {
    return { elements: [...this.records.values()], paintOrder: this.paintOrder };
  }

  style(el: Element): CSSStyleDeclaration {
    let st = this.styles.get(el);
    if (!st) {
      st = window.getComputedStyle(el);
      this.styles.set(el, st);
    }
    return st;
  }

  private pseudoStyle(el: Element, which: '::before' | '::after'): CSSStyleDeclaration {
    let pair = this.pseudoStyles.get(el);
    if (!pair) {
      pair = {};
      this.pseudoStyles.set(el, pair);
    }
    let st = pair[which];
    if (!st) {
      st = window.getComputedStyle(el, which);
      pair[which] = st;
    }
    return st;
  }

  /** Measure what `assertion` reads. Kinds the tab does not implement read nothing. */
  measureFor(assertion: VisionAssertion): void {
    switch (assertion.type) {
      case 'no_overlap':
        for (const id of assertion.elements) this.base(id);
        return;
      case 'element_above':
        this.measurePair(assertion.elements[0], assertion.elements[1]);
        return;
      case 'text_fits_container':
        this.measureTextFit(assertion.element);
        return;
      case 'contrast_meets_wcag':
        this.measureColor(assertion.element);
        return;
      default:
        return;
    }
  }

  // ---- Identity and geometry -------------------------------------------------

  private resolve(id: string): { found: boolean; el: Element | null } {
    if (this.live.has(id)) return { found: true, el: this.live.get(id) ?? null };
    if (this.resolveOperand) {
      const el = this.resolveOperand(id);
      return el ? { found: true, el } : { found: false, el: null };
    }
    const registered = this.source.getElement(id);
    if (registered === undefined || registered === null) return { found: false, el: null };
    return { found: true, el: elementOf(registered) };
  }

  /** The element's base record (id, box, interactable), or undefined when it is not in the snapshot. */
  private base(
    id: string,
    known?: { el: Element | null; registered: unknown }
  ): { record: MeasuredElement; el: Element | null } | undefined {
    const existing = this.records.get(id);
    if (existing) return { record: existing, el: this.live.get(id) ?? null };
    const resolved = known ? { found: true, el: known.el } : this.resolve(id);
    if (!resolved.found) return undefined;
    const el = resolved.el;
    const record: MeasuredElement = { id };
    if (el) {
      const box = boxOf(el);
      if (box) record.bbox = box;
      record.interactable = this.interactable(el, known?.registered ?? this.source.getElement(id));
    }
    this.records.set(id, record);
    this.live.set(id, el);
    return { record, el };
  }

  /** vision-core `interactable`, as the ElementSnapshot projector derives it. */
  private interactable(el: Element, registered: unknown): boolean {
    if (isInteractionBlocked(readInteractionBlockers(el, this.style(el)))) return false;
    if (typeof registered !== 'object' || registered === null) return false;
    const r = registered as { category?: unknown; actions?: unknown; customActions?: unknown };
    if (r.category === 'interactive') return true;
    const actions = Array.isArray(r.actions) && r.actions.length > 0;
    const custom =
      typeof r.customActions === 'object' &&
      r.customActions !== null &&
      Object.keys(r.customActions).length > 0;
    return actions || custom;
  }

  /** A short, content-free name for an element in a detail: its registry id, else tag#id.class. */
  describe(el: Element): string {
    if (!this.registryIds) {
      this.registryIds = new Map();
      for (const r of this.source.getAllElements()) {
        const e = elementOf(r);
        const id = registeredId(r);
        if (e && id !== undefined && !this.registryIds.has(e)) this.registryIds.set(e, id);
      }
    }
    const registered = this.registryIds.get(el);
    if (registered !== undefined) return `'${registered}'`;
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const classes = classList(el)
      .slice(0, 2)
      .map((c) => `.${c}`)
      .join('');
    return `<${tag}${id}${classes}>`;
  }

  // ---- element_above ---------------------------------------------------------

  /**
   * Hit-test the pair at up to nine points inside their intersection clipped
   * to the viewport. The evaluator never scrolls, so a pair whose shared area
   * is off-screen is unmeasurable, not guessed.
   */
  private measurePair(aboveId: string, belowId: string): void {
    const above = this.base(aboveId);
    const below = this.base(belowId);
    const key = paintOrderKey(aboveId, belowId);
    if (!above || !below || this.paintOrder.has(key)) return;
    if (above.el && above.el === below.el) {
      this.paintOrder.set(key, { kind: 'equal' });
      return;
    }
    const unmeasurable = (detail: string): void => {
      this.paintOrder.set(key, { kind: 'unmeasurable', detail });
    };
    if (!above.el || !below.el || !above.record.bbox || !below.record.bbox) {
      unmeasurable('one of the two elements generates no box, so no point shows both');
      return;
    }
    const shared = intersect(above.record.bbox, below.record.bbox);
    if (!shared) {
      unmeasurable(
        'the two boxes do not intersect, so no point shows both and the hit test cannot ' +
          'order them'
      );
      return;
    }
    const visible = intersect(shared, viewport());
    if (!visible) {
      unmeasurable(
        'their shared area lies outside the viewport, and the evaluator never scrolls; scroll ' +
          'it into view and assert again'
      );
      return;
    }
    let shown = 0;
    let belowAt: { x: number; y: number } | null = null;
    for (const fx of [1 / 6, 1 / 2, 5 / 6]) {
      for (const fy of [1 / 6, 1 / 2, 5 / 6]) {
        const p = { x: visible.x + visible.w * fx, y: visible.y + visible.h * fy };
        const stack = hitStack(p.x, p.y);
        if (stack === null) {
          unmeasurable(
            'this DOM implements no document.elementsFromPoint, so nothing was hit-tested'
          );
          return;
        }
        const ia = stack.indexOf(above.el);
        const ib = stack.indexOf(below.el);
        if (ia < 0 || ib < 0) continue;
        shown += 1;
        if (ib < ia && belowAt === null) belowAt = p;
      }
    }
    if (shown === 0) {
      const blind = [above.el, below.el]
        .filter((e) => readInteractionBlockers(e, this.style(e)).pointerEventsNone)
        .map((e) => this.describe(e));
      unmeasurable(
        'no sample point inside their visible intersection showed both elements in the hit ' +
          'test' +
          (blind.length > 0
            ? ` (${blind.join(' and ')} compute pointer-events: none, which the hit test skips)`
            : ' (one is covered there, or not hit-testable)')
      );
      return;
    }
    this.paintOrder.set(
      key,
      belowAt ? { kind: 'below', at: belowAt, samples: shown } : { kind: 'above', samples: shown }
    );
  }

  // ---- text_fits_container ---------------------------------------------------

  /** The nearest box that is not inline-level: the element itself, else its nearest such ancestor. */
  private nearestBlockBox(el: Element): Element | null {
    for (let x: Element | null = el; x; x = composedParent(x)) {
      const display = this.style(x).display;
      if (display === 'none') return null;
      if (display !== 'inline' && display !== 'contents' && display !== 'inline flow') return x;
    }
    return null;
  }

  private measureTextFit(id: string): void {
    const base = this.base(id);
    if (!base || this.fitDone.has(id)) return;
    this.fitDone.add(id);
    const { record, el } = base;
    if (!el) return;
    const text = this.scrubbedText(el);
    if (text !== undefined) record.text = text;
    const fontSize = pxValue(this.style(el).fontSize);
    if (Number.isFinite(fontSize)) record.fontSizePx = fontSize;
    if (!record.bbox) return;
    const display = this.style(el).display;
    if (display !== 'inline' && display !== 'inline flow') {
      this.fitOwnBox(el, record);
      return;
    }
    const block = this.nearestBlockBox(el);
    if (!block) {
      record.unmeasured = {
        ...record.unmeasured,
        textFit: {
          code: 'input_missing',
          detail:
            `element '${id}' has no block-level box up its ancestry (display: none or ` +
            'contents), so its text has no box to fit against and was not checked',
        },
      };
      return;
    }
    this.fitInlineFragments(id, el, block, record);
  }

  /**
   * A block-level element is its own fit box. vision-core compares the scroll
   * extents with the BORDER box, strictly, rounded UP — and the evaluator does
   * that rounding (plan 2026-11-09 Phase 0's contract), so the box is handed
   * over unrounded: {@link layoutSizes}, fractional, where `offsetWidth` would
   * already be the browser's integer rounding of it. Both sides are LAYOUT
   * sizes, which a CSS transform does not change: `getBoundingClientRect` is
   * the transformed box, and scaling the integer extents into it would round
   * a one-pixel overflow away under a scale below 0.5. The extents are the
   * DOM's integer `scrollWidth` / `scrollHeight`, which measure only the
   * padding box, so the borders and scrollbars (`offset*` - `client*`) are
   * added back: without them an overflow narrower than the borders plus a
   * scrollbar would pass.
   */
  private fitOwnBox(el: Element, record: MeasuredElement): void {
    const html = el as HTMLElement;
    if (typeof html.offsetWidth === 'number' && typeof html.offsetHeight === 'number') {
      record.fitBox = this.layoutSizes(el)?.border ?? { w: html.offsetWidth, h: html.offsetHeight };
      record.scrollWidthPx = el.scrollWidth + Math.max(0, html.offsetWidth - el.clientWidth);
      record.scrollHeightPx = el.scrollHeight + Math.max(0, html.offsetHeight - el.clientHeight);
    } else {
      // No layout sizes (an SVG element): its own box, untransformed only if
      // it is not transformed — the best this DOM exposes.
      const r = el.getBoundingClientRect();
      record.fitBox = { w: r.width, h: r.height };
      record.scrollWidthPx = el.scrollWidth;
      record.scrollHeightPx = el.scrollHeight;
    }
    const overflow = this.style(el).textOverflow;
    if (overflow) record.textOverflow = overflow;
  }

  /**
   * `el`'s border-box and padding-box sizes in LAYOUT pixels, unrounded: the
   * used `width` / `height` (fractional, and not changed by a CSS transform),
   * with the padding, borders and scrollbars added back under
   * `box-sizing: content-box`. The browser resolves a content-box `width` to
   * the client width less the padding, so a scrollbar lies outside it; its
   * size is what the integer `offset*` and `client*` sizes leave beside the
   * borders. `null` when the computed style does not resolve a size to
   * pixels.
   */
  private layoutSizes(el: Element): { border: FitSize; padding: FitSize } | null {
    const st = this.style(el);
    const w = pxValue(st.width);
    const h = pxValue(st.height);
    if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
    const html = el as HTMLElement;
    const px = (v: string): number => pxValue(v) || 0;
    const framesX = px(st.borderLeftWidth) + px(st.borderRightWidth);
    const framesY = px(st.borderTopWidth) + px(st.borderBottomWidth);
    const barX = Math.max(0, (html.offsetWidth ?? 0) - el.clientWidth - Math.round(framesX));
    const barY = Math.max(0, (html.offsetHeight ?? 0) - el.clientHeight - Math.round(framesY));
    const border =
      st.boxSizing === 'border-box'
        ? { w, h }
        : {
            w: w + px(st.paddingLeft) + px(st.paddingRight) + framesX + barX,
            h: h + px(st.paddingTop) + px(st.paddingBottom) + framesY + barY,
          };
    return {
      border,
      padding: { w: border.w - framesX - barX, h: border.h - framesY - barY },
    };
  }

  /**
   * An inline element's text is measured by its OWN line fragments
   * (`getClientRects`) against the content box of the block it lays out in.
   * The block's scroll extents alone would answer for every sibling in it: a
   * short label beside a long one would read as overflowing. They still decide
   * that an axis does NOT overflow; where it does, the fragments say whose
   * text overflows. Both sides are in LAYOUT pixels, as the block-level arm
   * measures ({@link fitOwnBox}): the fit box is the content box's layout
   * size, unrounded (the evaluator rounds it up), and how far the fragments
   * reach past it — a distance between viewport rectangles — is divided by
   * the block's scale. In viewport pixels a one-pixel overflow under
   * `scale(0.4)` would round away. The extent is rounded to an integer as the
   * DOM's scroll extents are, so sub-pixel layout noise is not overflow.
   */
  private fitInlineFragments(
    id: string,
    el: Element,
    block: Element,
    record: MeasuredElement
  ): void {
    const fragments = Array.from(el.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
    const content = this.contentBox(block);
    if (fragments.length === 0 || !content) {
      // Its own boxes cannot be compared. The block's extents stand in only
      // when this element is all the block holds.
      if (this.hasOtherInFlowChildren(block, el)) {
        record.unmeasured = {
          ...record.unmeasured,
          textFit: {
            code: 'input_missing',
            detail:
              `inline element '${id}' exposes no box of its own to compare, and the block it ` +
              `lays out in (${this.describe(block)}) holds other content, so the block's ` +
              'overflow does not say whether this text fits; it was not checked',
          },
        };
        return;
      }
      this.fitOwnBox(block, record);
      return;
    }
    const left = Math.min(...fragments.map((r) => r.left));
    const right = Math.max(...fragments.map((r) => r.right));
    const top = Math.min(...fragments.map((r) => r.top));
    const bottom = Math.max(...fragments.map((r) => r.bottom));
    // A block that does not overflow an axis cuts no line on it, whatever
    // its fragments' sub-pixel and font-metric rounding say; where it does,
    // the fragments say whether THIS element's text is what overflows.
    const overX =
      block.scrollWidth > block.clientWidth
        ? Math.max(0, right - content.right, content.left - left) / content.sx
        : 0;
    const overY =
      block.scrollHeight > block.clientHeight
        ? Math.max(0, bottom - content.bottom, content.top - top) / content.sy
        : 0;
    record.fitBox = { w: content.w, h: content.h };
    record.scrollWidthPx = Math.round(content.w + overX);
    record.scrollHeightPx = Math.round(content.h + overY);
    const overflow = this.style(block).textOverflow;
    if (overflow) record.textOverflow = overflow;
  }

  /**
   * The content box of `el` — its border box less borders, padding and
   * scrollbars — in viewport pixels (`left` … `bottom`, scaled like the box
   * when it is transformed), its size in LAYOUT pixels (`w`, `h`, unrounded)
   * and that scale (`sx`, `sy`: viewport pixels per layout pixel). The layout
   * size is read, never divided back out of the viewport box, so a whole
   * width stays whole for the evaluator's ceiling. Null when the box has no
   * layout size to scale by.
   */
  private contentBox(el: Element): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    w: number;
    h: number;
    sx: number;
    sy: number;
  } | null {
    const html = el as HTMLElement;
    if (typeof html.offsetWidth !== 'number' || html.offsetWidth <= 0 || html.offsetHeight <= 0) {
      return null;
    }
    const sizes = this.layoutSizes(el);
    const border = sizes?.border ?? { w: html.offsetWidth, h: html.offsetHeight };
    const padding = sizes?.padding ?? { w: el.clientWidth, h: el.clientHeight };
    if (!(border.w > 0) || !(border.h > 0)) return null;
    const r = el.getBoundingClientRect();
    const st = this.style(el);
    const sx = r.width / border.w;
    const sy = r.height / border.h;
    if (!(sx > 0) || !(sy > 0)) return null;
    const px = (v: string): number => pxValue(v) || 0;
    const w = Math.max(0, padding.w - px(st.paddingLeft) - px(st.paddingRight));
    const h = Math.max(0, padding.h - px(st.paddingTop) - px(st.paddingBottom));
    const left = r.left + (px(st.borderLeftWidth) + px(st.paddingLeft)) * sx;
    const top = r.top + (px(st.borderTopWidth) + px(st.paddingTop)) * sy;
    return { left, top, right: left + w * sx, bottom: top + h * sy, w, h, sx, sy };
  }

  /**
   * Does `block` lay out anything besides `el`: another element in flow, or
   * text? A wrapper that holds `el` is looked into, so text beside `el`
   * inside it counts too.
   */
  private hasOtherInFlowChildren(block: Element, el: Element): boolean {
    for (const child of Array.from(block.childNodes)) {
      if (child === el) continue;
      if (child.nodeType === 3) {
        if (/\S/.test(child.nodeValue ?? '')) return true;
        continue;
      }
      if (child.nodeType !== 1) continue;
      const st = this.style(child as Element);
      if (st.display === 'none' || st.position === 'absolute' || st.position === 'fixed') {
        continue;
      }
      if (!containsComposed(child as Element, el)) return true;
      if (this.hasOtherInFlowChildren(child as Element, el)) return true;
    }
    return false;
  }

  /**
   * The element's visible text, scrubbed by its own redaction verdict — and
   * the bare `[REDACTED]` when a `data-bridge-redact` boundary sits below it,
   * which its own verdict, looking only up, does not see. A boundary below
   * withholds the whole text: an assertion result echoes no part of a
   * redacted region's surroundings.
   */
  private scrubbedText(el: Element): string | undefined {
    const raw = computeVisibleText(el);
    if (raw !== undefined && hasRedactionBoundaryBelow(el)) return REDACTED_VALUE;
    return scrubContentByVerdict(raw, verdictOf(el as HTMLElement));
  }

  // ---- no_clipping -----------------------------------------------------------

  /** Measure every registered element's box and clip, in registry order. */
  measureClipsOfRegistry(): void {
    for (const registered of this.source.getAllElements()) {
      const id = registeredId(registered);
      if (id === undefined) continue;
      const el = elementOf(registered);
      const base = this.base(id, { el, registered });
      if (!base || this.clipDone.has(id)) continue;
      this.clipDone.add(id);
      if (el && base.record.bbox) base.record.clip = this.clipOf(el);
    }
  }

  /**
   * Does `el` establish a containing block for an absolutely positioned
   * descendant? A `will-change: position` does, as a position would; an
   * element that generates no box (`display: contents`) never does.
   */
  private absoluteContainer(el: Element, st: CSSStyleDeclaration = this.style(el)): boolean {
    if (st.display === 'contents') return false;
    return (
      st.position !== 'static' || willChanges(st).has('position') || this.fixedContainer(el, st)
    );
  }

  /**
   * Does `el` establish a containing block for a fixed-position descendant?
   * An element that generates no box (`display: contents`) never does, and
   * one no transform applies to ({@link transformable}: a plain inline box)
   * does only by a filter, as Chromium 147 lays it out: its transform,
   * perspective, containment and `will-change: transform` hold nothing.
   */
  private fixedContainer(el: Element, st: CSSStyleDeclaration = this.style(el)): boolean {
    if (st.display === 'contents') return false;
    const wills = [...willChanges(st)];
    const filtered =
      (st.filter !== '' && st.filter !== 'none') ||
      !['', 'none'].includes(st.getPropertyValue('backdrop-filter').trim()) ||
      wills.some((v) => WILL_CHANGE_FILTERS.has(v));
    if (filtered || !transformable(el, st)) return filtered;
    return (
      hasTransform(st) ||
      (st.perspective !== '' && st.perspective !== 'none') ||
      ['auto', 'hidden'].includes(st.getPropertyValue('content-visibility').trim()) ||
      st.getPropertyValue('transform-style').trim() === 'preserve-3d' ||
      /\b(paint|layout|strict|content)\b/.test(st.contain ?? '') ||
      wills.some((v) => WILL_CHANGE_HOLDS_FIXED.has(v))
    );
  }

  /**
   * How `el`'s own coordinates are drawn into the viewport, less where: the
   * linear parts of its own 2D transform and zoom and of every ancestor's,
   * composed (outermost last), up to the top layer, which draws an element
   * at the zoom it inherits alone ({@link inTopLayer}). Null when one of
   * them is not read ({@link ownLinear}).
   */
  private linearOf(el: Element): Linear | null {
    const chain: Element[] = [];
    let at: Element | null = el;
    while (at && !this.linears.has(at)) {
      chain.push(at);
      at = paintParent(at);
    }
    const top = chain[chain.length - 1];
    let outer: Linear | null = at
      ? (this.linears.get(at) ?? null)
      : top
        ? this.zoomAbove(top)
        : NO_TRANSFORM;
    for (let i = chain.length - 1; i >= 0; i--) {
      const st = this.style(chain[i]);
      const own = outer ? ownLinear(st, transformable(chain[i], st)) : null;
      outer = outer && own ? composeLinear(outer, own) : null;
      this.linears.set(chain[i], outer);
    }
    return outer;
  }

  /** The zoom `el` inherits from its ancestors, as a linear map. */
  private zoomAbove(el: Element): Linear {
    let zoom = 1;
    for (let a = composedParent(el); a; a = composedParent(a)) zoom *= zoomOf(this.style(a));
    return { a: zoom, b: 0, c: 0, d: zoom };
  }

  /**
   * How `el`'s padding box, scrolled, is drawn into the viewport: what an
   * absolutely positioned descendant's insets are measured from, under
   * every transform and zoom from `el` up ({@link linearOf}). Its border
   * box is drawn inside its bounding rectangle: at the far side of an axis
   * a transform flips, and, where one turns or skews it, as far in as the
   * farthest of its laid-out corners is drawn back. Null when a transform
   * is not read, or `el` is turned or skewed and its computed style does
   * not give the size it is laid out at.
   */
  private paddingPlacement(el: Element): Placement | null {
    const m = this.linearOf(el);
    if (!m) return null;
    const st = this.style(el);
    let r: { left: number; top: number; right: number; bottom: number } =
      el.getBoundingClientRect();
    const fragments = st.display === 'inline' ? el.getClientRects() : null;
    if (fragments && fragments.length > 1) {
      // An inline box split over lines holds its absolute descendants in
      // the box from its first fragment's start corner to its last
      // fragment's end corner, not in its bounding box (as Chromium 147
      // lays it out): its left is the first fragment's (the last one's
      // under rtl), its top the first one's. Read only on horizontal lines
      // that no transform turns or flips, and where that box has a width.
      const first = fragments[0];
      const last = fragments[fragments.length - 1];
      const rtl = st.direction === 'rtl';
      const upright = m.b === 0 && m.c === 0 && m.a > 0 && m.d > 0;
      if ((st.writingMode || 'horizontal-tb') !== 'horizontal-tb' || !upright) return null;
      const left = rtl ? last.left : first.left;
      const borders = (pxValue(st.borderLeftWidth) || 0) + (pxValue(st.borderRightWidth) || 0);
      if (rtl && left + borders * m.a > first.right) return null;
      r = { left, top: first.top, right: rtl ? first.right : last.right, bottom: last.bottom };
    }
    let x0: number;
    let y0: number;
    if (Math.abs(m.b) < 1e-9 && Math.abs(m.c) < 1e-9) {
      x0 = m.a < 0 ? r.right : r.left;
      y0 = m.d < 0 ? r.bottom : r.top;
    } else {
      const size = this.layoutSizes(el)?.border;
      if (!size) return null;
      x0 = r.left - Math.min(0, m.a * size.w, m.c * size.h, m.a * size.w + m.c * size.h);
      y0 = r.top - Math.min(0, m.b * size.w, m.d * size.h, m.b * size.w + m.d * size.h);
    }
    const x = (pxValue(st.borderLeftWidth) || 0) - el.scrollLeft;
    const y = (pxValue(st.borderTopWidth) || 0) - el.scrollTop;
    return { ...m, e: x0 + m.a * x + m.c * y, f: y0 + m.b * x + m.d * y };
  }

  /**
   * What `el` does, per axis, to the content that overflows it: cuts it off
   * (`clip`), keeps it reachable by scrolling (`scroll`), or neither (null).
   * The root does neither: its overflow is the viewport's, which scrolls.
   */
  private overflowAxes(el: Element, st: CSSStyleDeclaration): { x: Overflow; y: Overflow } {
    const none = { x: null, y: null };
    const root = document.documentElement;
    if (el === root) return none;
    if (el === document.body) {
      // The body's overflow propagates to the viewport when the root's is
      // visible on both axes, and then the body itself clips nothing.
      const rootSt = this.style(root);
      if (rootSt.overflowX === 'visible' && rootSt.overflowY === 'visible') return none;
    }
    // Overflow applies to block containers, not to an inline box or to an
    // element that generates none.
    if (st.display === 'inline' || st.display === 'contents' || st.display === 'none') {
      return none;
    }
    // Only `hidden` and `clip` (or `contain: paint`) cut content off on every
    // side. `scroll` and `auto` make a scroll container, whose overflow past
    // its far side is reachable by scrolling: a row scrolled out of a list is
    // not clipped ({@link clipOf} keeps the edge it scrolls from).
    const paint = /\b(paint|strict|content)\b/.test(st.contain ?? '');
    const axis = (v: string): Overflow =>
      v === 'auto' || v === 'scroll'
        ? 'scroll'
        : v === 'hidden' || v === 'clip' || paint
          ? 'clip'
          : null;
    return { x: axis(st.overflowX), y: axis(st.overflowY) };
  }

  /**
   * The padding box an ancestor clips its content to, in viewport pixels:
   * the border box minus borders and scrollbars, scaled when the element is
   * transformed, with that scale (`sx`, `sy`). Unrounded, from the fractional
   * layout sizes ({@link layoutSizes}) rather than the integer `offset*` /
   * `client*`, whose rounding would read as a scale. The evaluator rounds
   * each edge of the clip and of the box it bounds to the nearest pixel,
   * which is what absorbs the layout's sub-pixel noise: no slack is added
   * here.
   *
   * A scrollbar usually lies past the padding box's right and bottom edges,
   * but Chromium draws the vertical one on the LEFT under `direction: rtl`,
   * and then the padding box starts past it. `clientLeft` (`clientTop`)
   * counts such a scrollbar with the border, so it says which side the
   * scrollbar is on. Its width is the border box less the borders and the
   * padding box, but no more than `clientLeft` counts past the border:
   * under `scrollbar-gutter: stable both-edges` a gutter as wide is
   * reserved on the other side too.
   */
  private clipBox(el: Element, st: CSSStyleDeclaration): PaddingBox {
    const r = el.getBoundingClientRect();
    const html = el as HTMLElement;
    const sizes = this.layoutSizes(el);
    const ow = sizes?.border.w ?? (html.offsetWidth || r.width);
    const oh = sizes?.border.h ?? (html.offsetHeight || r.height);
    const pw = sizes?.padding.w ?? el.clientWidth;
    const ph = sizes?.padding.h ?? el.clientHeight;
    const sx = ow > 0 ? r.width / ow : 1;
    const sy = oh > 0 ? r.height / oh : 1;
    const bl = pxValue(st.borderLeftWidth) || 0;
    const bt = pxValue(st.borderTopWidth) || 0;
    const br = pxValue(st.borderRightWidth) || 0;
    const bb = pxValue(st.borderBottomWidth) || 0;
    const barLeft =
      el.clientLeft - bl >= 1 ? Math.max(0, Math.min(el.clientLeft - bl, ow - pw - bl - br)) : 0;
    const barTop =
      el.clientTop - bt >= 1 ? Math.max(0, Math.min(el.clientTop - bt, oh - ph - bt - bb)) : 0;
    const left = r.left + (bl + barLeft) * sx;
    const top = r.top + (bt + barTop) * sy;
    return { left, top, right: left + pw * sx, bottom: top + ph * sy, sx, sy };
  }

  /**
   * The edge each axis of a scroll container scrolls from: `start` (left,
   * top) or `end` (right, bottom). What overflows the far edge is scrolled
   * into view; what overflows this one is out of reach at every scroll
   * position. A scroll offset away from zero shows the side directly — the
   * offset runs from 0 at this edge, negative when it is the right or bottom
   * one. At zero the layout decides: the inline-start and block-start edges
   * (`direction`, `writing-mode`), which a flex container swaps for its
   * main-start (`*-reverse`) and cross-start (`wrap-reverse`) edges. Each
   * case was measured in Chromium.
   */
  private scrollOrigin(el: Element, st: CSSStyleDeclaration): { x: ScrollEdge; y: ScrollEdge } {
    const flip = (edge: ScrollEdge): ScrollEdge => (edge === 'start' ? 'end' : 'start');
    const mode = st.writingMode || 'horizontal-tb';
    const inline: 'x' | 'y' = mode === 'horizontal-tb' ? 'x' : 'y';
    const block: 'x' | 'y' = inline === 'x' ? 'y' : 'x';
    let inlineStart: ScrollEdge = st.direction === 'rtl' ? 'end' : 'start';
    // sideways-lr runs its lines bottom to top.
    if (mode === 'sideways-lr') inlineStart = flip(inlineStart);
    const blockStart: ScrollEdge =
      mode === 'vertical-rl' || mode === 'sideways-rl' ? 'end' : 'start';
    const origin = { x: 'start' as ScrollEdge, y: 'start' as ScrollEdge };
    origin[inline] = inlineStart;
    origin[block] = blockStart;
    if (/\bflex\b/.test(st.display)) {
      const column = (st.flexDirection ?? '').startsWith('column');
      const main = column ? block : inline;
      const cross = column ? inline : block;
      if ((st.flexDirection ?? '').endsWith('-reverse')) origin[main] = flip(origin[main]);
      if (st.flexWrap === 'wrap-reverse') origin[cross] = flip(origin[cross]);
    }
    const bySign = (offset: number, fallback: ScrollEdge): ScrollEdge =>
      offset > 0 ? 'start' : offset < 0 ? 'end' : fallback;
    return { x: bySign(el.scrollLeft, origin.x), y: bySign(el.scrollTop, origin.y) };
  }

  /**
   * The clip of `el`: per axis, the padding box of its nearest ancestor that
   * clips that axis, walking only the ancestors that can clip it — an
   * absolutely positioned element skips the ancestors below its containing
   * block, a fixed one every ancestor below one that contains fixed
   * descendants. A scroll container met first settles that axis too, on one
   * side only: what overflows it past the edge it scrolls from
   * ({@link scrollOrigin}) is cut off at every scroll position, where that
   * edge lay at scroll position 0, while what overflows the far side is
   * reachable by scrolling, so that side is open. Its own box — not the
   * content scrolled inside it — is what an ancestor further out can cut
   * off. `null` when nothing clips it.
   */
  private clipOf(el: Element): ClipBounds | null {
    let need: 'all' | 'absolute' | 'fixed' = this.positionMode(this.style(el));
    type Side = { lo: number; hi: number; by: string };
    let x: Side | null = null;
    let y: Side | null = null;
    for (let a = paintParent(el); a && !(x && y); a = paintParent(a)) {
      const st = this.style(a);
      const eligible =
        need === 'all' ||
        (need === 'absolute' && this.absoluteContainer(a, st)) ||
        (need === 'fixed' && this.fixedContainer(a, st));
      if (!eligible) continue;
      const axes = this.overflowAxes(a, st);
      if ((!x && axes.x) || (!y && axes.y)) {
        const box = this.clipBox(a, st);
        const origin = axes.x === 'scroll' || axes.y === 'scroll' ? this.scrollOrigin(a, st) : null;
        const clipped = (axis: string, prop: string): string =>
          `the ${axis} clip of ${this.describe(a)}, its nearest ancestor clipping ${prop} ` +
          `(${this.clipReason(a, prop)})`;
        const unreachable = (edge: string, prop: string): string =>
          `the ${edge} edge of the scrollable area of ${this.describe(a)} ` +
          `(${this.clipReason(a, prop)}), which no scroll position reaches past`;
        if (!x && axes.x) {
          const shift = a.scrollLeft * box.sx;
          x =
            axes.x === 'clip' || !origin
              ? { lo: box.left, hi: box.right, by: clipped('horizontal', 'overflow-x') }
              : origin.x === 'start'
                ? { lo: box.left - shift, hi: Infinity, by: unreachable('left', 'overflow-x') }
                : { lo: -Infinity, hi: box.right - shift, by: unreachable('right', 'overflow-x') };
        }
        if (!y && axes.y) {
          const shift = a.scrollTop * box.sy;
          y =
            axes.y === 'clip' || !origin
              ? { lo: box.top, hi: box.bottom, by: clipped('vertical', 'overflow-y') }
              : origin.y === 'start'
                ? { lo: box.top - shift, hi: Infinity, by: unreachable('top', 'overflow-y') }
                : {
                    lo: -Infinity,
                    hi: box.bottom - shift,
                    by: unreachable('bottom', 'overflow-y'),
                  };
        }
      }
      need = this.positionMode(st);
    }
    if (!x && !y) return null;
    return {
      left: x ? x.lo : -Infinity,
      right: x ? x.hi : Infinity,
      top: y ? y.lo : -Infinity,
      bottom: y ? y.hi : Infinity,
      byX: x ? x.by : '',
      byY: y ? y.by : '',
    };
  }

  private clipReason(el: Element, prop: string): string {
    const st = this.style(el);
    if (/\b(paint|strict|content)\b/.test(st.contain ?? '')) return `contain: ${st.contain}`;
    return `${prop}: ${st.getPropertyValue(prop)}`;
  }

  private positionMode(st: CSSStyleDeclaration): 'all' | 'absolute' | 'fixed' {
    return st.position === 'absolute' ? 'absolute' : st.position === 'fixed' ? 'fixed' : 'all';
  }

  // ---- contrast_meets_wcag ---------------------------------------------------

  private measureColor(id: string): void {
    const base = this.base(id);
    if (!base || this.colorDone.has(id)) return;
    this.colorDone.add(id);
    const { record, el } = base;
    if (!el) return;
    const measured = this.colorAt(el, record);
    if (measured instanceof ColorUnmeasured) {
      record.unmeasured = { ...record.unmeasured, color: measured.reason };
      return;
    }
    record.fgColor = measured.fg;
    record.bgColor = measured.bg;
  }

  /** The product of `opacity` from `el` up its composed ancestry, to the top layer. */
  private effectiveOpacity(el: Element): number {
    // Exact prior semantics: Number() parsing, unrounded, through this.style.
    return effectiveOpacityOf(el, window, undefined, {
      raw: true,
      readStyle: (e) => this.style(e),
    });
  }

  /**
   * The first rendered run of text inside `el` and the element that owns it,
   * or null when `el` holds no rendered text. A run of 1 px or less is a
   * visually hidden (`sr-only`) label, not the text a reader sees.
   */
  private firstTextRun(
    el: Element
  ): { owner: Element; rect: DOMRect; node: Node } | null | 'no-geometry' {
    const doc = el.ownerDocument;
    // A DOM without text geometry (jsdom has no Range#getClientRects) cannot
    // place the text; the caller lets the element's own box stand in for it,
    // but only when the element holds text at all.
    if (typeof doc.createRange !== 'function') return 'no-geometry';
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!/\S/.test(node.nodeValue ?? '')) continue;
      const range = doc.createRange();
      if (typeof range.getClientRects !== 'function') return 'no-geometry';
      range.selectNodeContents(node);
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width > 1 && rect.height > 1) {
          return { owner: node.parentElement ?? el, rect, node };
        }
      }
    }
    return null;
  }

  private colorAt(
    el: Element,
    record: MeasuredElement
  ): { fg: VisionRgb; bg: VisionRgb } | ColorUnmeasured {
    const missing = (code: UnknownCode, detail: string) =>
      new ColorUnmeasured({
        code,
        detail: `contrast of '${record.id}' was not computed: ${detail}`,
      });
    const found = this.firstTextRun(el);
    // No rendered text is nothing to measure: an icon-only control or an
    // empty box is unknown, never a contrast "measured" with its CSS colour.
    if (found === null || (found === 'no-geometry' && !/\S/.test(computeVisibleText(el) ?? ''))) {
      return missing(
        'input_missing',
        'it holds no rendered text (an icon-only control, an empty box, or a form value the ' +
          'DOM does not expose as text), so there is no text whose contrast could be measured'
      );
    }
    const run = found === 'no-geometry' ? null : found;
    // `hitOwner` is the element the hit test reports for the text (its DOM
    // parent). `owner` is its parent in the flat tree, which it inherits its
    // paint from: the same element, unless the text is slotted straight into a
    // shadow host's tree, where it is the slot.
    const hitOwner = run?.owner ?? el;
    let owner = hitOwner;
    // A CLOSED root cannot be detected (its `assignedSlot` reads null, and a
    // light-DOM custom element looks the same), so such a host is measured as
    // light DOM — a documented limit.
    if (hitOwner.shadowRoot) {
      const slot = run ? (run.node as Text).assignedSlot : null;
      if (!slot) {
        return missing(
          'input_missing',
          `its text sits in ${this.describe(hitOwner)}, a shadow host that slots it into a ` +
            'shadow tree whose own elements paint it, and no slot holding that text could be ' +
            'read, so its colours were not measured'
        );
      }
      owner = slot;
    }
    const ownerSt = this.style(owner);
    const fontSize = pxValue(ownerSt.fontSize);
    if (Number.isFinite(fontSize)) record.fontSizePx = fontSize;
    const weight = Number(ownerSt.fontWeight);
    if (Number.isFinite(weight)) record.fontWeight = weight;

    const fillValue = ownerSt.getPropertyValue('-webkit-text-fill-color');
    // A fill that is set but unreadable is not replaced by `color`: the
    // fill is what paints the glyphs, so the text colour is then unknown.
    const fill = fillValue ? parseColor(fillValue) : parseColor(ownerSt.color);
    if (!fill) {
      return missing(
        'input_missing',
        `its text colour ${JSON.stringify(fillValue || ownerSt.color)} could not be read`
      );
    }

    // The sample point: the middle of the visible part of the text run (or of
    // the element's box when it holds no text).
    const area = run
      ? { x: run.rect.left, y: run.rect.top, w: run.rect.width, h: run.rect.height }
      : record.bbox;
    if (!area) return missing('input_missing', 'the element generates no box');
    const visible = intersect(area, viewport());
    if (!visible) {
      return missing(
        'hit_test_unmeasurable',
        'its text lies outside the viewport, and the layers painted beneath it can only be ' +
          'ordered by hit-testing a visible point; the evaluator never scrolls, so scroll it ' +
          'into view and assert again'
      );
    }
    const p = { x: visible.x + visible.w / 2, y: visible.y + visible.h / 2 };
    // How far the point lies inside the text's run: a ::before / ::after laid
    // out beside the text is drawn over the point only when moved this far.
    const hold = run ? Math.min(visible.w, visible.h) / 2 : 0;
    const stack = hitStack(p.x, p.y);
    if (stack === null) {
      return missing(
        'hit_test_unmeasurable',
        'this DOM implements no document.elementsFromPoint, so the layers beneath the text ' +
          'cannot be ordered'
      );
    }
    const at = stack.indexOf(hitOwner);
    if (at < 0) {
      return missing(
        'hit_test_unmeasurable',
        `${this.describe(hitOwner)} is not hit-testable at (${Math.round(p.x)}, ${Math.round(p.y)}) ` +
          '(pointer-events: none, or visibility: hidden), so the layers beneath its text cannot ' +
          'be ordered'
      );
    }
    // The hit test lists a ::before / ::after as the element it belongs to,
    // so the owner's own positioned one (a stretched link's ::after on
    // z-index 1) lists the owner a second time, apart from its text. With
    // other layers between the listings, which one is the text's, and so
    // whether those layers lie over the text or beneath it, is not known.
    const again = stack.indexOf(hitOwner, at + 1);
    if (again > at + 1) {
      return missing(
        'hit_test_unmeasurable',
        `the hit test lists ${this.describe(hitOwner)} more than once at (${Math.round(p.x)}, ` +
          `${Math.round(p.y)}), for its text and for a ::before / ::after of its, with ` +
          `${this.describe(stack[at + 1])} between, so whether that lies over the text or ` +
          'beneath it cannot be told'
      );
    }

    // Layers the hit test places ABOVE the text's owner at the sample point
    // paint over the text (a scrim, a sticky header, a tooltip) and change the
    // colours a reader sees. A plain translucent colour is composited over the
    // text and its backdrop alike; a layer that covers the text, or paints
    // over it in a way the DOM cannot read, leaves contrast unknown, named
    // ({@link paintAbove}). A layer at effective opacity 0 paints nothing and
    // is skipped. The document hit test retargets shadow content to its host,
    // so an open shadow root above the owner is hit-tested too.
    //
    // An ANCESTOR of the owner listed there paints its own box beneath its
    // content, so it is listed for what it draws over that content — a
    // positioned ::before / ::after, its shadow tree — and its own background
    // is not composited over the text ({@link generatedAbove}). Unless a
    // negative z-index sinks the text past it ({@link sunkBeneath}): then all
    // of it paints over the text. An element the hit test lists beneath the
    // text as well paints its own box there too, and is read the same way.
    // Text slotted into a shadow tree is painted over that tree, whose
    // elements the document's hit test hides behind the host: split the
    // tree's own hit test at the text instead.
    const split = shadowSplit(owner, hitOwner, p, { above: stack.slice(0, at), at, stack });
    if (!split) {
      return missing(
        'hit_test_unmeasurable',
        `the shadow tree ${this.describe(hitOwner)} is drawn through does not list the text ` +
          `at (${Math.round(p.x)}, ${Math.round(p.y)}), so its layers cannot be ordered`
      );
    }
    const beneath = split.beneath;
    const sunkPast = new Set<Element>();
    const covers: PaintItem[][] = [];
    for (const cover of coversAbove(split.above, hitOwner, p)) {
      if (this.effectiveOpacity(cover) === 0) continue;
      if (isClosedCustomElement(cover)) {
        return missing(
          'input_missing',
          `${this.describe(cover)} is a defined custom element over the text with no open ` +
            'shadow root; it may have a closed shadow tree, and what that paints there cannot be read'
        );
      }
      const holds = containsComposed(cover, owner);
      const sunk = holds && this.sunkBeneath(owner, cover);
      if (sunk) sunkPast.add(cover);
      const ownBoxBeneath = holds ? !sunk : beneath.includes(cover);
      const coverItems = ownBoxBeneath
        ? this.generatedAbove(cover, owner, hitOwner, p, holds, hold)
        : this.paintAbove(cover, owner, p, hold);
      if (coverItems instanceof ColorUnmeasured) {
        return missing(coverItems.reason.code, coverItems.reason.detail);
      }
      covers.push(coverItems);
    }
    // Bottom-up paint operations OVER the text: the covers, lowest first.
    const overItems: PaintItem[] = [];
    for (let i = covers.length - 1; i >= 0; i--) overItems.push(...covers[i]);

    // The paint stack under the text, top first: the hit stack beneath the
    // text's owner, plus the DOM ancestors it does not list there whose box
    // lies under the text — the ones the hit test skipped (pointer-events:
    // none), and one it lists only above the owner for its generated
    // content or shadow tree — each placed above the first entry outside it.
    // An ancestor whose box misses the text (text positioned out of it, or
    // lifted into the top layer) paints its background and frame elsewhere,
    // and only its ::before / ::after are read: one may lie at the text all
    // the same (a page backdrop the body draws with a fixed ::before, under a
    // footer fixed below the body's box). An ancestor the text sinks beneath
    // (a negative z-index) paints over the text, as a cover, so it is not
    // added beneath it too.
    const layers = [...beneath];
    const boxMisses = new Set<Element>();
    for (let a = composedParent(owner); a; a = composedParent(a)) {
      if (layers.includes(a) || sunkPast.has(a)) continue;
      if (!this.boxHolds(a, this.style(a), p)) boxMisses.add(a);
      const after = layers.findIndex((l, i) => i > 0 && !containsComposed(a, l));
      if (after < 0) layers.push(a);
      else layers.splice(after, 0, a);
    }

    const blocked = this.textAffectedBy(owner);
    if (blocked) return missing('input_missing', blocked);
    const unplaceable = this.unplaceableLayerAt(p, owner, [...stack, ...layers]);
    if (unplaceable?.part === '::backdrop') {
      // The top layer draws an open popover's backdrop over the whole page,
      // beneath the popover: over text on the page, and in an order with
      // another top-layer element's text that the tab does not resolve.
      const name = `${this.describe(unplaceable.layer)}::backdrop`;
      return missing(
        'input_missing',
        this.topLayerHolds(owner)
          ? `${name} lies at the text's position, and its order against the top-layer ` +
              'element that holds the text is not resolved in the tab'
          : `${name} lies over the text's position: an open popover's backdrop is drawn in ` +
              'the top layer, over the page, and what it paints there is not measured'
      );
    }
    if (unplaceable) {
      const { part, what } = unplaceable;
      return missing(
        'input_missing',
        `${this.describe(unplaceable.layer)}${part ?? ''} paints${what ? ` ${what}` : ''} ` +
          "at the text's position " +
          'but computes pointer-events: none, so the hit test cannot place it in the paint order'
      );
    }

    // Bottom-up paint operations under the text. Each top-layer element that
    // holds the text, outermost first, paints above its own ::backdrop,
    // which paints above everything before it in the top layer and above
    // the page ({@link underTopLayerItems}); a page element's pseudo-element
    // that may paint over any of the page is read just beneath the first.
    const items: PaintItem[] = [];
    const tops = this.topLayersHolding(owner);
    const abovePage: PaintItem[] = [];
    let next = 0;
    for (let i = layers.length - 1; i >= 0; i--) {
      while (next < tops.length && containsComposed(tops[next], layers[i])) {
        if (next === 0) items.push(...abovePage.splice(0));
        items.push(...this.underTopLayerItems(tops[next]));
        next += 1;
      }
      const layerItems = this.paintOf(layers[i], owner, p, hold, boxMisses.has(layers[i]));
      if (layerItems instanceof ColorUnmeasured) {
        return missing(layerItems.reason.code, layerItems.reason.detail);
      }
      for (const item of layerItems) (item.abovePage ? abovePage : items).push(item);
    }
    items.push(...abovePage);

    // A translucent layer over the text tints the text and its backdrop alike.
    const canvas = this.canvasPaint();
    const bg = this.composite([...items, ...overItems], canvas.paint);
    const fg = this.composite(
      [...items, { color: fill, owner, label: 'the text' }, ...overItems],
      canvas.paint
    );
    if (bg.taint > 1e-6 || fg.taint > 1e-6) {
      // Name the topmost unreadable layer: the one that shows through.
      const unreadable = [...items].reverse().find((it) => it.color === null);
      return missing(
        'input_missing',
        `${unreadable ? unreadable.label : canvas.label} lies beneath the text where the ` +
          'backdrop shows through, and its colour cannot be read from the DOM'
      );
    }

    const ancestorGroup = this.translucentGroupOverOpaque(owner, items);
    if (ancestorGroup) {
      return missing(
        'input_missing',
        `${this.describe(ancestorGroup)} has opacity ` +
          `${this.style(ancestorGroup).opacity} and contains the first opaque layer under the ` +
          'text, so the text and that layer are blended with whatever lies beneath it'
      );
    }
    const rgb = (c: Paint): VisionRgb => ({
      r: Math.round(c.r),
      g: Math.round(c.g),
      b: Math.round(c.b),
    });
    return { fg: rgb(fg), bg: rgb(bg) };
  }

  /**
   * What a layer the hit test shows ABOVE the text paints over it at `p`,
   * bottom-up. Only a plain colour the text shows through is composited —
   * over the text and its backdrop alike, at the opacity of the groups that
   * hold the layer and not the text. A layer that covers the text (an opaque
   * colour), or whose paint over it the DOM cannot read (an image, a filter,
   * a backdrop-filter, a blend, replaced content, its border, a scrollbar or
   * an inset box-shadow there, generated content, its own text), stops the
   * measurement, named. A layer that paints nothing there — a transparent
   * overlay, an empty stretched link — contributes nothing, and so does its
   * background where its own box misses `p`: a stretched link is listed
   * across its card for its `::after`, while its own background (a button's
   * fill) lies only on the link.
   */
  private paintAbove(
    layer: Element,
    owner: Element,
    p: { x: number; y: number },
    hold: number
  ): PaintItem[] | ColorUnmeasured {
    let fade = 1;
    for (const group of this.groupsOf(layer)) {
      if (!containsComposed(group, owner)) fade *= Number(this.style(group).opacity);
    }
    if (!(fade > 0)) return [];
    const st = this.style(layer);
    const stop = (how: string): ColorUnmeasured => this.coverStop(layer, p, how);
    const backdrop =
      st.getPropertyValue('backdrop-filter') || st.getPropertyValue('-webkit-backdrop-filter');
    if (backdrop && backdrop !== 'none') {
      return stop(`with backdrop-filter: ${backdrop}, which alters the text beneath it`);
    }
    if (st.mixBlendMode && st.mixBlendMode !== 'normal') {
      return stop(`and blends with it (mix-blend-mode: ${st.mixBlendMode})`);
    }
    if (st.filter && st.filter !== 'none') return stop(`with filter: ${st.filter}`);
    if (isReplaced(layer)) return stop('with pixels the DOM cannot read');
    const items: PaintItem[] = [];
    // The root's or body's background is painted on the canvas, beneath
    // everything, and a box that is not rendered paints none. A box paints
    // its background inside itself only: one listed here for what lies
    // outside it (a stretched link's ::after across its card) paints none
    // at a point its box misses.
    this.canvasPaint();
    const paintsBackground =
      this.canvasFrom !== layer &&
      !isHiddenVisibility(st.visibility) &&
      st.display !== 'contents' &&
      this.boxHolds(layer, st, p);
    const clip =
      st.getPropertyValue('background-clip') || st.getPropertyValue('-webkit-background-clip');
    // A background clipped to the glyphs paints only where the layer's own
    // text is, which the text check below answers.
    if (paintsBackground && clip !== 'text') {
      if (st.backgroundImage !== 'none') return stop('with a background-image');
      const bg = parseColor(st.backgroundColor);
      if (!bg) {
        return stop(`with a background colour ${JSON.stringify(st.backgroundColor)} not read`);
      }
      if (bg.a > 0) {
        if (bg.a * fade >= 1 - 1e-6) {
          return stop(`with an opaque background (${st.backgroundColor}) that covers it`);
        }
        items.push({ color: bg, owner: layer, label: this.describe(layer) });
      }
    }
    // Over its background a box paints its frame: a border, a scrollbar, an
    // inset box-shadow.
    if (!isHiddenVisibility(st.visibility) && st.display !== 'contents') {
      const frame = this.frameOf(layer, st, p);
      if (frame) return stop(`with its ${frame}`);
    }
    if (this.ownTextAt(layer, p)) return stop('with its own text at the same position');
    const generated = this.generatedOver(layer, p, false, owner, hold);
    if (generated instanceof ColorUnmeasured) return generated;
    return items;
  }

  /**
   * What a layer listed ABOVE the text paints over it when its own box paints
   * beneath the text: an ancestor of the text's owner, which paints its
   * background and borders before its content, or an element the hit test
   * lists beneath the text as well. Such a layer is listed above the text for
   * what it draws over that content — a positioned or transformed
   * `::before` / `::after` ({@link generatedOver}), or its open shadow tree,
   * whose elements over the
   * text {@link coversAbove} lists as layers of their own — so its own
   * background is never composited over the text. When neither explains the
   * listing (a closed shadow tree may), what lies over the text is not known,
   * and the measurement stops. For an element that is not an ancestor
   * (`holds` false), the listing beneath may be its negative-z `::before`
   * instead, and its own box the one above, so the stop says only that it is
   * listed on both sides.
   */
  private generatedAbove(
    layer: Element,
    owner: Element,
    hitOwner: Element,
    p: { x: number; y: number },
    holds: boolean,
    hold: number
  ): PaintItem[] | ColorUnmeasured {
    const generated = this.generatedOver(layer, p, true, owner, hold);
    if (generated instanceof ColorUnmeasured) return generated;
    if (generated || shadowAbove(layer, hitOwner, p).length > 0) return [];
    const at = `at (${Math.round(p.x)}, ${Math.round(p.y)})`;
    const listed = holds
      ? `above the text ${at}, but its own box paints beneath the text,`
      : `both above the text and beneath it ${at}, so a part of it paints over the text,`;
    const may = holds ? 'a closed shadow tree may' : 'its own box or a closed shadow tree may';
    return new ColorUnmeasured({
      code: 'input_missing',
      detail:
        `the hit test lists ${this.describe(layer)} ${listed} and neither a positioned or ` +
        `transformed ::before / ::after nor an open shadow tree of its paints there (${may}), so the ` +
        'colours a reader sees there were not measured',
    });
  }

  /**
   * Whether `layer`'s `::before` / `::after` lies over the text at `p`. One
   * that paints anything there — a background colour or image, glyphs, its
   * border or an inset box-shadow — stops the measurement, named, and so
   * does one that paints any of them when the computed style does not pin
   * its box down, since it may lie there — though one in normal flow lies
   * only where it can reach from its element's box ({@link flowReach}). One
   * at `visibility: hidden` is not there, and one at `opacity: 0` (a hover
   * tint at rest) paints nothing there. `true` when the only ones there are
   * transparent (an empty stretched link) or at `opacity: 0`, `false` when
   * none is. `positionedOnly` reads only the ones that can lie over their
   * own element's content: positioned, with a z-index that is not negative,
   * or in normal flow and transformed, which paints it over that content as
   * far as the transform moves it. One in normal flow and untransformed is
   * laid out beside that content, and one with a negative z-index paints
   * beneath it. A transform applies to it only where one applies to any box
   * ({@link pseudoTransformable}): a plain inline one is not moved by its
   * own. One in normal flow of an ancestor of `owner` whose flow holds the
   * text ({@link inFlowOf}) is laid out beside the text, so, as beneath it
   * ({@link pseudoPaint}), it lies at `p` only when its offsets or its
   * transform move it at least `hold`.
   */
  private generatedOver(
    layer: Element,
    p: { x: number; y: number },
    positionedOnly: boolean,
    owner: Element,
    hold: number
  ): boolean | ColorUnmeasured {
    const stop = (how: string): ColorUnmeasured => this.coverStop(layer, p, how);
    let transparentThere = false;
    for (const which of ['::before', '::after'] as const) {
      const ps = this.pseudoStyle(layer, which);
      if (!this.pseudoShown(ps)) continue;
      const transformed = hasTransform(ps) && pseudoTransformable(ps);
      const flowing = ps.position === 'static' && !transformed;
      if (positionedOnly && (flowing || Number(ps.zIndex) < 0)) continue;
      const bg = parseColor(ps.backgroundColor);
      const image = ps.backgroundImage !== 'none' && ps.backgroundImage !== '';
      const glyphs = ps.content !== '""' && ps.content !== "''";
      const extent = this.pseudoBox(layer, ps);
      const local = extent ? extent.toLocal(p) : null;
      if (extent && (!local || !pointIn(local, extent.box))) continue;
      const inFlow = ps.position === 'static' || ps.position === 'relative';
      if (!extent && inFlow && containsComposed(layer, owner) && this.inFlowOf(owner, layer)) {
        // Beside the text: it reaches `p` only as far as it is moved.
        const shift = this.flowShift(layer, ps);
        if (shift === null ? offsetsZero(ps) : shift < hold) continue;
      } else {
        const reach = extent ? null : this.flowReach(layer, ps, which);
        if (reach && !pointIn(p, reach)) continue;
      }
      // Its frame (a border, an inset box-shadow) is read where its box is
      // known; where it is not, a frame anywhere may lie there.
      const framed =
        extent && local
          ? frameAt(ps, insetByBorders(extent.box, ps), 1, local) !== null
          : hasFrame(ps);
      const fades = Number(ps.opacity) === 0;
      if (fades || (!image && !glyphs && bg && bg.a === 0 && !framed)) {
        if (extent) transparentThere = true;
        continue;
      }
      return stop(`with ${which} generated content that ${extent ? 'covers' : 'may cover'} it`);
    }
    return transparentThere;
  }

  /** Whether `el` or an ancestor of it is drawn in the top layer (an open popover, a modal dialog). */
  private topLayerHolds(el: Element): boolean {
    return this.topLayerOf(el) !== null;
  }

  /**
   * What a top-layer element is drawn over, bottom-up: under a modal dialog,
   * the page, which the dialog makes inert, so the hit test lists none of it
   * and it is read as UNREADABLE (only an opaque layer above it decides the
   * colours); then the element's own `::backdrop`, its colour faded by its
   * opacity, and an image or a `backdrop-filter` as unreadable operations.
   */
  private underTopLayerItems(el: Element): PaintItem[] {
    const items: PaintItem[] = [];
    // Neither is faded by the element's opacity, or a block's holding it:
    // they are composited as the root's.
    const root = document.documentElement;
    let modal: boolean;
    try {
      modal = el.localName === 'dialog' && el.matches(':modal');
    } catch {
      modal = false;
    }
    const name = this.describe(el);
    if (modal) {
      items.push({
        color: null,
        owner: root,
        label: `the page under the modal dialog ${name} (inert, so the hit test lists none of it)`,
      });
    }
    const bs = getComputedStyle(el, '::backdrop');
    if (isHiddenVisibility(bs.visibility) || Number(bs.opacity) === 0) return items;
    const label = `${name}::backdrop`;
    const filter = bs.getPropertyValue('backdrop-filter').trim();
    if (filter !== '' && filter !== 'none') {
      items.push({ color: null, owner: root, label: `the backdrop-filter of ${label}` });
    }
    const bg = parseColor(bs.backgroundColor);
    const opacity = Number(bs.opacity);
    if (!bg) items.push({ color: null, owner: root, label });
    else if (bg.a > 0) {
      items.push({ color: opacity < 1 ? { ...bg, a: bg.a * opacity } : bg, owner: root, label });
    }
    if (bs.backgroundImage !== 'none' && bs.backgroundImage !== '') {
      items.push({ color: null, owner: root, label: `the background-image of ${label}` });
    }
    return items;
  }

  /**
   * The top-layer elements that hold `el` (itself or ancestors), outermost
   * first. The browser stacks the top layer in the order its elements
   * entered it, not by nesting: outermost first assumes each one was opened
   * after the one holding it (a popover shown from an open dialog), which
   * is the usual order and is not checked.
   */
  private topLayersHolding(el: Element): Element[] {
    const tops: Element[] = [];
    for (let e: Element | null = el; e; e = composedParent(e)) {
      if (inTopLayer(e)) tops.unshift(e);
    }
    return tops;
  }

  /** The top-layer element `el` is drawn in: itself or its nearest ancestor in the top layer. */
  private topLayerOf(el: Element): Element | null {
    for (let e: Element | null = el; e; e = composedParent(e)) {
      if (inTopLayer(e)) return e;
    }
    return null;
  }

  /** Stops the measurement at a layer that paints over the text in a way not composited. */
  private coverStop(layer: Element, p: { x: number; y: number }, how: string): ColorUnmeasured {
    return new ColorUnmeasured({
      code: 'input_missing',
      detail:
        `${this.describe(layer)} paints over the text at (${Math.round(p.x)}, ` +
        `${Math.round(p.y)}) ${how}, so the colours a reader sees there were not measured`,
    });
  }

  /**
   * What of `layer`'s frame lies at `p` over its background ({@link frameAt}),
   * or null. A box with no border or inset box-shadow that paints ({@link
   * hasFrame}), and no scrollbar since it does not scroll, has none. An
   * inline box draws its frame around each of its line fragments, so the
   * fragment `p` lies in is read as a box of its own, with all four borders.
   */
  private frameOf(
    layer: Element,
    st: CSSStyleDeclaration,
    p: { x: number; y: number }
  ): string | null {
    if (!hasFrame(st) && !scrolls(st)) return null;
    if (st.display === 'inline') {
      for (const r of Array.from(layer.getClientRects())) {
        const fragment = { x: r.left, y: r.top, w: r.width, h: r.height };
        if (pointIn(p, fragment)) return frameAt(st, insetByBorders(fragment, st), 1, p);
      }
      return null;
    }
    const box = boxOf(layer);
    if (!box || !pointIn(p, box)) return null;
    // The viewport's scrollbars are not the frame of the element that
    // scrolls it, whose client sizes are the viewport's: its frame is its
    // border and inset box-shadow alone.
    if (layer === document.documentElement || layer === document.scrollingElement) {
      return frameAt(st, insetByBorders(box, st), 1, p);
    }
    const pad = this.clipBox(layer, st);
    return frameAt(st, pad, Math.max(pad.sx, pad.sy), p);
  }

  /**
   * Whether the text sinks beneath `ancestor`, an ancestor of its owner: an
   * element from the owner up to `ancestor` (not included) has a negative
   * z-index, and nothing from that element up to `ancestor`, `ancestor`
   * included, starts a stacking context, so the one it sinks in holds
   * `ancestor` too. A stacking context paints its negative z-index layers
   * before the boxes of its other descendants (CSS 2.1 Appendix E), so
   * `ancestor` paints over the text. Otherwise `ancestor` paints its own box
   * beneath its content.
   */
  private sunkBeneath(owner: Element, ancestor: Element): boolean {
    for (let e: Element | null = owner; e && e !== ancestor; e = composedParent(e)) {
      const st = this.style(e);
      if (!(Number(st.zIndex) < 0)) continue;
      const parent = composedParent(e);
      // A z-index applies to a positioned box, and to a flex or grid item.
      const applies =
        st.position !== 'static' ||
        (parent !== null && /flex|grid/.test(this.style(parent).display));
      if (!applies) continue;
      let s = parent;
      while (s && s !== ancestor && !this.isStackingContext(s, this.style(s))) {
        s = composedParent(s);
      }
      if (s === ancestor && !this.isStackingContext(ancestor, this.style(ancestor))) return true;
    }
    return false;
  }

  /** Whether `p` lies in `layer`'s border box — an inline box's, in one of its line fragments. */
  private boxHolds(layer: Element, st: CSSStyleDeclaration, p: { x: number; y: number }): boolean {
    if (st.display !== 'inline') {
      const box = boxOf(layer);
      return box !== undefined && pointIn(p, box);
    }
    return Array.from(layer.getClientRects()).some((r) =>
      pointIn(p, { x: r.left, y: r.top, w: r.width, h: r.height })
    );
  }

  /** Does one of `layer`'s own text runs (not a descendant element's) paint at `p`? */
  private ownTextAt(layer: Element, p: { x: number; y: number }): boolean {
    return this.ownTextRects(layer).some((r) => pointIn(p, r));
  }

  /** The line boxes of `layer`'s own text runs (not a descendant element's). */
  private ownTextRects(layer: Element): VisionRegion[] {
    const doc = layer.ownerDocument;
    if (typeof doc.createRange !== 'function') return [];
    const rects: VisionRegion[] = [];
    for (const child of Array.from(layer.childNodes)) {
      if (child.nodeType !== 3 || !/\S/.test(child.nodeValue ?? '')) continue;
      const range = doc.createRange();
      if (typeof range.getClientRects !== 'function') return rects;
      range.selectNodeContents(child);
      for (const r of Array.from(range.getClientRects())) {
        rects.push({ x: r.left, y: r.top, w: r.width, h: r.height });
      }
    }
    return rects;
  }

  /**
   * A filter, blend or background-clipped glyph fill on the text's owner or
   * any ancestor below the top layer alters the text itself: no backdrop
   * read can say what it paints. Returns the detail, or null.
   */
  private textAffectedBy(owner: Element): string | null {
    for (let a: Element | null = owner; a; a = paintParent(a)) {
      const st = this.style(a);
      if (st.filter && st.filter !== 'none') {
        return `${this.describe(a)} applies filter: ${st.filter} to the text`;
      }
      if (st.mixBlendMode && st.mixBlendMode !== 'normal') {
        return `${this.describe(a)} blends the text with mix-blend-mode: ${st.mixBlendMode}`;
      }
      const clip =
        st.getPropertyValue('background-clip') || st.getPropertyValue('-webkit-background-clip');
      if (clip === 'text') {
        return `${this.describe(a)} fills the glyphs with its background (background-clip: text)`;
      }
    }
    return null;
  }

  /**
   * A layer the hit test cannot see (pointer-events: none) that paints at `p`
   * and does not hold the text, with what it paints there: its place in the
   * paint order is unknown, so whether it lies under the text or over it is
   * too. Every such layer of the page is a candidate ({@link
   * hitHiddenLayers}), wherever it hangs in the tree: a fixed scrim inside a
   * sticky header whose own box misses the text covers the text all the same.
   */
  private unplaceableLayerAt(
    p: { x: number; y: number },
    owner: Element,
    layers: readonly Element[]
  ): { layer: Element; part?: string; what: string } | null {
    for (const { layer, part, bounds, paintsAt } of this.hitHiddenLayers()) {
      // Most such layers lie nowhere near the text: their kept bounds settle
      // that without reading the layout again.
      const reach = bounds();
      if (!reach || !pointIn(p, reach)) continue;
      if (layers.includes(layer) || containsComposed(layer, owner)) continue;
      const what = paintsAt(p);
      if (what !== null) return { layer, part, what };
    }
    return null;
  }

  /**
   * Every element of the page that the hit test cannot see (it computes
   * `pointer-events: none`) and that paints, with what it paints at a point:
   * unless it is `visibility: hidden` or `collapse`, a background colour or
   * image or replaced content anywhere in its box, else its border, a
   * scrollbar or an inset box-shadow where that frame lies ({@link frameOf})
   * and its own text where that text lies; every `::before` / `::after` that
   * computes `pointer-events: none` and paints ({@link hitHiddenPseudo}),
   * whatever its element computes; and an open popover's `::backdrop`
   * ({@link popoverBackdrop}). One walk of the composed tree per request, open
   * shadow roots included, reading each element's computed style, and its
   * pseudo-elements', once; it does not descend into a subtree that renders
   * nothing (`display: none`), and in one that paints nothing (`opacity: 0`)
   * it reads only what the top layer lifts out of it ({@link inTopLayer}) and
   * a popover's backdrop, which its opacity does not fade. Only a request that
   * measures contrast walks it. Each layer's bounds — its box, and its own
   * text's line boxes, which may overflow it — are read once, at the first
   * point tested against it.
   */
  private hitHiddenLayers(): readonly HitHidden[] {
    if (this.hitHidden) return this.hitHidden;
    const found: HitHidden[] = [];
    const pending: Array<[Element, boolean]> = document.documentElement
      ? [[document.documentElement, false]]
      : [];
    while (pending.length > 0) {
      const [el, underFaded] = pending.pop()!;
      const st = this.style(el);
      if (st.display === 'none') continue;
      if (el.hasAttribute('popover')) {
        const backdrop = this.popoverBackdrop(el);
        if (backdrop) found.push(backdrop);
      }
      const faded = st.opacity === '0' || (underFaded && !inTopLayer(el));
      const hidden = isHiddenVisibility(st.visibility);
      if (!faded && st.pointerEvents === 'none') {
        // A box at visibility: hidden (or collapse) paints nothing; its
        // pseudo-elements may.
        if (!hidden) {
          const bg = parseColor(st.backgroundColor);
          // A background colour the parser cannot read (a display-p3 or xyz
          // value) may paint: counted, as hitHiddenPseudo and popoverBackdrop
          // count one, never taken for transparent.
          const unreadable = bg === null && st.backgroundColor.trim() !== '';
          const replaced = isReplaced(el);
          if (unreadable || (bg && bg.a > 0) || st.backgroundImage !== 'none' || replaced) {
            const box = once(() => boxOf(el) ?? null);
            const what = replaced
              ? 'replaced content'
              : unreadable
                ? 'a background whose colour could not be read'
                : 'a background';
            found.push({
              layer: el,
              bounds: box,
              paintsAt: (p) => {
                const b = box();
                return b && pointIn(p, b) ? what : null;
              },
            });
          } else {
            const framed = hasFrame(st) || scrolls(st);
            const text = hasOwnText(el);
            if (framed || text) {
              found.push({
                layer: el,
                bounds: once(() =>
                  unionOf([...(framed ? [boxOf(el)] : []), ...(text ? this.ownTextRects(el) : [])])
                ),
                paintsAt: (p) => {
                  const frame = framed ? this.frameOf(el, st, p) : null;
                  if (frame) return `its ${frame}`;
                  return text && this.ownTextAt(el, p) ? 'its own text' : null;
                },
              });
            }
          }
        }
      }
      // A ::before / ::after can be click-through on its own, and lie
      // past its element's box, where nothing of that element is hit.
      if (!faded) {
        for (const which of ['::before', '::after'] as const) {
          const generated = this.hitHiddenPseudo(el, which);
          if (generated) found.push(generated);
        }
      }
      // Children last to first, so the walk visits them in document order.
      const children = [...Array.from(el.shadowRoot?.children ?? []), ...Array.from(el.children)];
      for (let i = children.length - 1; i >= 0; i--) pending.push([children[i], faded]);
    }
    this.hitHidden = found;
    return found;
  }

  /**
   * An open popover's `::backdrop` as a layer the hit test cannot see: the
   * UA sheet makes it click-through, and it lies over the whole viewport,
   * over all that is not in the top layer, beneath the popover and out of
   * its opacity. Null when the popover is not open, or its backdrop paints
   * nothing: no background colour or image, frame or `backdrop-filter`, or
   * it is hidden or at `opacity: 0` itself.
   */
  private popoverBackdrop(el: Element): HitHidden | null {
    try {
      if (!el.matches(':popover-open')) return null;
    } catch {
      return null;
    }
    const bs = getComputedStyle(el, '::backdrop');
    if (isHiddenVisibility(bs.visibility) || Number(bs.opacity) === 0) return null;
    const bg = parseColor(bs.backgroundColor);
    const image = bs.backgroundImage !== 'none' && bs.backgroundImage !== '';
    const filter = bs.getPropertyValue('backdrop-filter').trim();
    const blurs = filter !== '' && filter !== 'none';
    if (bg && bg.a === 0 && !image && !blurs && !hasFrame(bs)) return null;
    return {
      layer: el,
      bounds: () => viewport(),
      part: '::backdrop',
      paintsAt: (p) => (pointIn(p, viewport()) ? '' : null),
    };
  }

  /**
   * `el`'s `::before` / `::after` as a layer the hit test cannot see: one that
   * computes `pointer-events: none`, is not `visibility: hidden` or `collapse`
   * or at `opacity: 0`, and paints a background colour or image, glyphs or a
   * frame ({@link hasFrame}). Where the computed style pins its box down (a 2D
   * transform included) it is read in that box, at the point `p` maps to — a
   * frame alone only where it lies there. One in normal flow is read where it
   * can reach ({@link flowReach}); elsewhere anywhere in `el`'s box, which one
   * moved by a 3D transform usually stays near.
   */
  private hitHiddenPseudo(el: Element, which: '::before' | '::after'): HitHidden | null {
    const ps = this.pseudoStyle(el, which);
    if (!this.pseudoShown(ps) || ps.pointerEvents !== 'none' || Number(ps.opacity) === 0) {
      return null;
    }
    const bg = parseColor(ps.backgroundColor);
    const image = ps.backgroundImage !== 'none' && ps.backgroundImage !== '';
    const glyphs = ps.content !== '""' && ps.content !== "''";
    const frameOnly = !image && !glyphs && bg !== null && bg.a === 0;
    if (frameOnly && !hasFrame(ps)) return null;
    const positioned = ps.position === 'absolute' || ps.position === 'fixed';
    const known = once(() => (positioned ? this.pseudoBox(el, ps) : null));
    const near = once(
      () => (positioned ? null : this.flowReach(el, ps, which)) ?? boxOf(el) ?? null
    );
    return {
      layer: el,
      part: which,
      bounds: () => known()?.bounds ?? near(),
      paintsAt: (p) => {
        const extent = known();
        if (extent) {
          const local = extent.toLocal(p);
          if (!local || !pointIn(local, extent.box)) return null;
          if (frameOnly && !frameAt(ps, insetByBorders(extent.box, ps), 1, local)) return null;
          return '';
        }
        const box = near();
        return box && pointIn(p, box) ? '' : null;
      },
    };
  }

  /**
   * Whether a `::before` / `::after` is generated and shown: it has content,
   * is rendered, and is not `visibility: hidden` or `collapse`. One at
   * `opacity: 0` (a hover tint at rest) is shown and paints nothing; the hit
   * test still sees it.
   */
  private pseudoShown(ps: CSSStyleDeclaration): boolean {
    if (['none', 'normal', ''].includes(ps.content) || ps.display === 'none') return false;
    return !isHiddenVisibility(ps.visibility);
  }

  /**
   * How far a `::before` / `::after` of `layer` in normal flow (static, or
   * relatively positioned) can be drawn from where it is laid out, in
   * viewport pixels: by its relative offsets, and by its own transform as
   * the farthest its corners move. A transform does not apply to a plain
   * inline box; another's 2D transform is read from the computed style
   * against its own size. Both are CSS pixels, drawn as far as its own
   * zoom and the transforms and zoom of `layer` and its ancestors stretch
   * them. Null when
   * that is not known: a 3D transform or a motion path, here or above, a
   * size the computed style does not give, a `display: contents` element,
   * or a box that is not in flow.
   */
  private flowShift(layer: Element, ps: CSSStyleDeclaration): number | null {
    if (ps.position !== 'static' && ps.position !== 'relative') return null;
    if (this.style(layer).display === 'contents') return null;
    const drawn = this.linearOf(layer);
    if (!drawn) return null;
    let by = 0;
    if (ps.position === 'relative') {
      // A relatively positioned box's resolved offsets come in opposite
      // pairs (`right` is minus `left`), so each axis moves it once.
      const offset = (side: string): number => Math.abs(pxValue(ps.getPropertyValue(side))) || 0;
      by += Math.max(offset('left'), offset('right')) + Math.max(offset('top'), offset('bottom'));
    }
    if (pseudoTransformable(ps)) {
      const w = pxValue(ps.width) + this.pseudoExtra(ps, 'left', 'right');
      const h = pxValue(ps.height) + this.pseudoExtra(ps, 'top', 'bottom');
      if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
      const extent = pseudoExtent({ x: 0, y: 0, w, h }, ps);
      if (!extent) return null;
      // Its bounds are a pixel wider on each side than its corners reach.
      const b = extent.bounds;
      by += Math.max(0, Math.max(-b.x, -b.y, b.x + b.w - w, b.y + b.h - h) - 1);
    }
    return by * stretchOf(drawn) * zoomOf(ps);
  }

  /**
   * Where a `::before` / `::after` of `layer` in normal flow can paint: the
   * band of `layer`'s box its place in the flow puts it in ({@link
   * flowBand}), else `layer`'s whole box, each grown past the box as far as
   * its content overflows a side the box does not clip ({@link spillBox}),
   * then by how far it can be drawn from there ({@link flowShift}) and a
   * pixel more. The whole viewport where that overflow is not known; null
   * when the rest is not.
   */
  private flowReach(
    layer: Element,
    ps: CSSStyleDeclaration,
    which: '::before' | '::after'
  ): VisionRegion | null {
    const shift = this.flowShift(layer, ps);
    const box = shift === null ? undefined : boxOf(layer);
    if (!box || shift === null) return null;
    const spill = this.spillBox(layer, ps, box);
    if (!spill) return viewport();
    return grown(this.flowBand(layer, ps, which, box, spill) ?? spill, shift + 1);
  }

  /**
   * `box`, `layer`'s border box in viewport pixels, grown to hold what of
   * `layer`'s flow may lie past it: as far as its content overflows it (its
   * scroll size past its client size, at the box's scale) on each axis whose
   * overflow is `visible`, and as far as a negative margin pulls out the
   * pseudo-element `ps` styles. Null when that is not known: such a box a
   * transform turns, skews or flips.
   */
  private spillBox(
    layer: Element,
    ps: CSSStyleDeclaration,
    box: VisionRegion
  ): VisionRegion | null {
    if (!(layer instanceof HTMLElement)) return box;
    const st = this.style(layer);
    // Where the box clips nothing of its own — the root, a body whose overflow
    // is the viewport's, an inline box, or `overflow: visible` — its content
    // paints past it. The computed `overflow` is not the test: a `hidden` on
    // the root or on a propagating body is the viewport's, not the box's.
    const axes = this.overflowAxes(layer, st);
    const past = (scroll: number, size: number, clipped: Overflow): number =>
      clipped === null && scroll - size > 1 ? scroll - size : 0;
    let down: number;
    let across: number;
    if (layer === document.documentElement) {
      // The root's client size is the viewport's and its scroll size is at
      // least the viewport's, so neither says how far its content overflows
      // the root's own box: read its content's extent instead.
      const reach = this.rootOverflow(layer, ps, box);
      if (!reach) return null;
      ({ down, across } = reach);
    } else {
      down = past(layer.scrollHeight, layer.clientHeight, axes.y);
      across = past(layer.scrollWidth, layer.clientWidth, axes.x);
    }
    const pulled = (v: string): number => Math.max(0, -(pxValue(v) || 0));
    const up = pulled(ps.marginTop);
    const aside = Math.max(pulled(ps.marginLeft), pulled(ps.marginRight));
    if (down === 0 && across === 0 && up === 0 && aside === 0) return box;
    const m = this.linearOf(layer);
    if (!m || m.b !== 0 || m.c !== 0 || m.a <= 0 || m.d <= 0) return null;
    // The scroll and client sizes are layout pixels, as offsetWidth is.
    const sx = layer.offsetWidth > 0 ? box.w / layer.offsetWidth : m.a;
    const sy = layer.offsetHeight > 0 ? box.h / layer.offsetHeight : m.d;
    const x = box.x - aside * m.a - across * sx;
    const y = box.y - up * m.d;
    const right = box.x + box.w + aside * m.a + across * sx;
    const bottom = box.y + box.h + down * sy;
    return { x, y, w: right - x, h: bottom - y };
  }

  /**
   * How far the content of the root element `root` extends past its own box,
   * in layout pixels, down and across: its in-flow children (each to the far
   * edge of its scrollable overflow and its far margin) and, below them, the
   * pseudo-element `ps`'s own height. The viewport's size is no part of it.
   * Null when that is not known: a child a transform moves, a pseudo-element
   * whose height is not a length, a box with no size.
   */
  private rootOverflow(
    root: HTMLElement,
    ps: CSSStyleDeclaration,
    box: VisionRegion
  ): { down: number; across: number } | null {
    if (!(root.offsetWidth > 0 && root.offsetHeight > 0)) return null;
    const sx = box.w / root.offsetWidth;
    const sy = box.h / root.offsetHeight;
    if (!(sx > 0 && sy > 0)) return null;
    const at = root.getBoundingClientRect();
    let bottom = 0;
    let right = 0;
    // Only a root on horizontal, left-to-right lines, and a pseudo-element
    // that is a block at its own zoom of one, are measured here: an inline one
    // sits on a line box of at least the line-height, a zoomed one draws a
    // multiple of its size.
    const rootst = this.style(root);
    if (
      !['', 'horizontal-tb'].includes(rootst.writingMode) ||
      !['', 'ltr'].includes(rootst.direction)
    ) {
      return null;
    }
    if (/^(inline|list-item)/.test(ps.display) || zoomOf(ps) !== 1) return null;
    let boxes = 0;
    // Text laid out in the root itself is not a child box to measure.
    for (let t = root.firstChild; t; t = t.nextSibling) {
      if (t.nodeType === 3 && /\S/.test(t.nodeValue ?? '')) return null;
    }
    for (let c = root.firstElementChild; c; c = c.nextElementSibling) {
      const cst = this.style(c);
      if (cst.display === 'none') continue;
      // A child laid out in its parent's place, moved by any transform
      // property or by a zoom, or an inline one, is not a box this measures.
      if (cst.display === 'contents' || cst.display.startsWith('inline')) return null;
      if (zoomOf(cst) !== 1) return null;
      // A relative or sticky child's rect holds its visual offset, not its
      // place in the flow.
      if (cst.position === 'relative' || cst.position === 'sticky') {
        for (const side of ['top', 'left', 'right', 'bottom']) {
          const v = cst.getPropertyValue(side);
          if (v !== 'auto' && v !== '' && pxValue(v) !== 0) return null;
        }
      }
      boxes += 1;
      for (const prop of ['transform', 'translate', 'rotate', 'scale', 'offset-path']) {
        const v = cst.getPropertyValue(prop);
        if (v !== 'none' && v !== '') return null;
      }
      const r = c.getBoundingClientRect();
      bottom = Math.max(
        bottom,
        (r.top - at.top) / sy + c.clientTop + c.scrollHeight + (pxValue(cst.marginBottom) || 0)
      );
      right = Math.max(
        right,
        (r.left - at.left) / sx + c.clientLeft + c.scrollWidth + (pxValue(cst.marginRight) || 0)
      );
    }
    // No child box: the root's own padding and border are not in `bottom`.
    if (boxes === 0) return null;
    const height = pxValue(ps.height);
    const width = pxValue(ps.width);
    if (!Number.isFinite(height) || !Number.isFinite(width)) return null;
    const margins = Math.abs(pxValue(ps.marginTop) || 0) + Math.abs(pxValue(ps.marginBottom) || 0);
    // The pseudo's own box: its height and width with padding and border, and
    // its margins, from the root's content box's left edge.
    const own = height + this.pseudoExtra(ps, 'top', 'bottom') + margins;
    const wide =
      root.clientLeft +
      (pxValue(rootst.paddingLeft) || 0) +
      Math.max(0, pxValue(ps.marginLeft) || 0) +
      width +
      this.pseudoExtra(ps, 'left', 'right') +
      Math.max(0, pxValue(ps.marginRight) || 0);
    right = Math.max(right, wide);
    const down = bottom + own - root.offsetHeight;
    const across = right - root.offsetWidth;
    return { down: down > 1 ? down : 0, across: across > 1 ? across : 0 };
  }

  /**
   * The band of `layer`'s box, in viewport pixels, where a `::before` /
   * `::after` in normal flow is laid out: across the box's width, and down
   * only as far as its place in the flow can put it — a `::before` from the
   * content box's top, as deep as itself and its margins (to the bottom of
   * the first line, where the content starts inline); a `::after` after the
   * last in-flow content (on its last line, where that ends inline; below
   * the last line box, half its leading under that content's last fragment,
   * where a block follows inline content). A plain inline one is a line deep.
   * Clipped to `spill`, the box grown where its content overflows a side the
   * box does not clip ({@link spillBox}). Read in a block container on
   * horizontal lines that no transform turns, flips or skews, whose content
   * starts at its content box's top; null elsewhere — a flex or grid item,
   * columns, a float, a vertical writing mode, a shadow host, a `<button>`
   * or an `align-content` that lays the content lower, for a `::after` or
   * an inline `::before` a line that may be taller than the container's
   * line-height sets it ({@link lineMayGrow}), a `vertical-align` length, a
   * `line-height: normal` (the font's own, which the DOM does not give), a
   * size not read — where `spill` bounds it.
   */
  private flowBand(
    layer: Element,
    ps: CSSStyleDeclaration,
    which: '::before' | '::after',
    box: VisionRegion,
    spill: VisionRegion
  ): VisionRegion | null {
    const st = this.style(layer);
    if (!/^(block|flow-root|list-item|inline-block)$/.test(st.display)) return null;
    if ((st.writingMode || 'horizontal-tb') !== 'horizontal-tb' || layer.shadowRoot) return null;
    if (st.columnCount !== 'auto' || st.columnWidth !== 'auto') return null;
    // A button centres its content; align-content can lay it lower.
    if (layer.localName === 'button') return null;
    const align = (st.alignContent || 'normal').trim();
    if (!['normal', 'start', 'flex-start', 'stretch', 'baseline'].includes(align)) return null;
    const float = ps.getPropertyValue('float').trim();
    if (float !== '' && float !== 'none') return null;
    const m = this.linearOf(layer);
    if (!m || m.b !== 0 || m.c !== 0 || m.a <= 0 || m.d <= 0) return null;
    const px = (v: string): number => pxValue(v) || 0;
    const inline = ps.display.startsWith('inline');
    if (inline && !/^[a-z-]+$/.test(ps.verticalAlign)) return null;
    // A line-height that is `normal` comes from the font's own metrics, which
    // the DOM does not offer: it is not read (null), never guessed.
    const lineOf = (of: CSSStyleDeclaration): number | null => {
      const line = pxValue(of.lineHeight);
      return Number.isFinite(line) ? line : null;
    };
    const ownLine = ps.display === 'inline' ? lineOf(ps) : 0;
    const stLine = lineOf(st);
    if (ownLine === null || (inline && stLine === null)) return null;
    const own = ps.display === 'inline' ? ownLine : pxValue(ps.height);
    const margins = Math.abs(px(ps.marginTop)) + Math.abs(px(ps.marginBottom));
    const deep = (own + this.pseudoExtra(ps, 'top', 'bottom') + margins) * m.d;
    const line = (inline ? (stLine as number) : 0) * m.d;
    if (!Number.isFinite(deep) || !Number.isFinite(line)) return null;
    const contentTop = box.y + (px(st.borderTopWidth) + px(st.paddingTop)) * m.d;
    const edge = this.flowEdge(layer, which === '::before' ? 'first' : 'last', m.d);
    if (edge === undefined) return null;
    // A line holding an atomic inline, or an inline box of another
    // line-height, font size or vertical-align, can be taller than the
    // container's line-height sets it, or hold its text higher: how far down
    // a ::after (or an inline ::before) such a line places lies is not read.
    // Only inline content that can reach the line `edge` is on counts.
    // A block ::before is laid out above the lines, and its band stands.
    if (
      edge &&
      !edge.block &&
      (which === '::after' || inline) &&
      this.lineMayGrow(layer, edge, m.d)
    ) {
      return null;
    }
    // A block after inline content starts at the bottom of that content's
    // last line box: half the line's leading below its last fragment.
    const below = which === '::after' && !inline && edge && !edge.block ? edge : null;
    if (below && stLine === null) return null;
    const leading = below
      ? Math.max(0, (stLine as number) * m.d - (below.bottom - below.top)) / 2 + 1
      : 0;
    let top = contentTop - Math.abs(px(ps.marginTop)) * m.d;
    let bottom = contentTop + deep + line;
    if (which === '::before' && edge && inline && !edge.block) {
      bottom = edge.bottom + deep;
    } else if (which === '::after' && edge) {
      const afterInline = !edge.block;
      top = (inline && afterInline ? edge.top - line : edge.bottom) - deep;
      bottom = edge.bottom + deep + line + (!inline && afterInline ? leading : 0);
    }
    const band = { x: spill.x, y: top, w: spill.w, h: Math.max(0, bottom - top) };
    return intersect(band, spill) ?? { x: spill.x, y: spill.y, w: spill.w, h: 0 };
  }

  /**
   * Whether a line of `layer` that can reach the line `edge` is on (the first
   * line for an inline `::before`, the last for `::after`) may be taller, or
   * hold its text higher, than `layer`'s own line-height sets it: its in-flow
   * inline content, at any depth, holds an atomic inline (an inline-block, a
   * replaced element, a form control, ruby), or an inline box whose
   * line-height, font size or font family differs from `layer`'s, or whose vertical-align
   * is not `baseline`, or that a relative offset moves. Such content is passed
   * over when every client rect of it lies wholly outside `edge`, widened by
   * `layer`'s line-height and the content's own font size (a generous bound
   * on a keyword `vertical-align` such as `super`): no line it makes taller
   * can be the one `edge` is on. It is never passed over when it has a
   * `vertical-align` length or percentage or a `position` other than
   * `static` (an unbounded shift), when it has no client rect, or when
   * `layer`'s line-height is not a length (`normal`, which the font sets). True, too, past 512 elements,
   * which are not all read. `scale` is `layer`'s vertical scale to viewport
   * pixels.
   */
  private lineMayGrow(
    layer: Element,
    edge: { top: number; bottom: number },
    scale: number
  ): boolean {
    const st = this.style(layer);
    let budget = 512;
    const reaches = (child: Element, cst: CSSStyleDeclaration): boolean => {
      if (cst.position !== 'static' || !/^[a-z-]+$/.test(cst.verticalAlign)) return true;
      const slack = (pxValue(st.lineHeight) + pxValue(cst.fontSize)) * scale;
      const rects = child.getClientRects();
      if (!Number.isFinite(slack) || rects.length === 0) return true;
      for (const r of Array.from(rects)) {
        if (!(r.bottom < edge.top - slack || r.top > edge.bottom + slack)) return true;
      }
      return false;
    };
    const grows = (el: Element): boolean => {
      // Sibling by sibling: a collection of every child is never built, so the
      // cost before the budget bites does not grow with the child count.
      for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
        if (--budget < 0) return true;
        const cst = this.style(child);
        if (cst.display === 'none' || cst.position === 'absolute' || cst.position === 'fixed') {
          continue;
        }
        const float = cst.getPropertyValue('float').trim();
        if (float !== '' && float !== 'none') continue;
        if (cst.display === 'contents') {
          if (grows(child)) return true;
          continue;
        }
        if (cst.display !== 'inline') {
          // An inline-level box that is not a plain inline one is atomic;
          // a block lays out lines of its own.
          if (/^(inline|ruby)/.test(cst.display) && reaches(child, cst)) return true;
          continue;
        }
        if (isReplaced(child) || FORM_CONTROL_TAGS.has(child.tagName.toUpperCase())) {
          if (reaches(child, cst)) return true;
          continue;
        }
        if (cst.position !== 'static') return true;
        const differs =
          cst.verticalAlign !== 'baseline' ||
          cst.lineHeight !== st.lineHeight ||
          cst.fontSize !== st.fontSize ||
          cst.fontFamily !== st.fontFamily ||
          // Weight, style, variant and size-adjust each change a face's
          // metrics, and so the line it makes.
          FONT_METRIC_PROPS.some(
            (prop) => cst.getPropertyValue(prop) !== st.getPropertyValue(prop)
          );
        if (differs && reaches(child, cst)) return true;
        if (grows(child)) return true;
      }
      return false;
    };
    return grows(layer);
  }

  /**
   * The first (or last) piece of `layer`'s in-flow content, in viewport
   * pixels: a text run's first (last) line, an inline element's first
   * (last) fragment, a block's border box (with its bottom margin, last);
   * null when it has none; undefined when it cannot be read (a
   * `display: contents` child, laid out in its place).
   */
  private flowEdge(
    layer: Element,
    end: 'first' | 'last',
    scale: number
  ): { top: number; bottom: number; block: boolean } | null | undefined {
    // Node by node from the wanted end, stopping at the first piece: a copy of
    // every child node is never built.
    for (
      let node = end === 'first' ? layer.firstChild : layer.lastChild;
      node;
      node = end === 'first' ? node.nextSibling : node.previousSibling
    ) {
      if (node.nodeType === 3) {
        if (!/\S/.test(node.nodeValue ?? '')) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = range.getClientRects();
        if (rects.length === 0) continue;
        const r = rects[end === 'first' ? 0 : rects.length - 1];
        return { top: r.top, bottom: r.bottom, block: false };
      }
      if (node.nodeType !== 1) continue;
      const el = node as Element;
      const est = this.style(el);
      if (est.display === 'none' || est.position === 'absolute' || est.position === 'fixed') {
        continue;
      }
      const float = est.getPropertyValue('float').trim();
      if (float !== '' && float !== 'none') continue;
      if (est.display === 'contents') return undefined;
      const rects = el.getClientRects();
      if (rects.length === 0) continue;
      if (!est.display.startsWith('inline')) {
        const b = el.getBoundingClientRect();
        const after = end === 'last' ? Math.max(0, pxValue(est.marginBottom) || 0) * scale : 0;
        return { top: b.top, bottom: b.bottom + after, block: true };
      }
      const r = rects[end === 'first' ? 0 : rects.length - 1];
      return { top: r.top, bottom: r.bottom, block: false };
    }
    return null;
  }

  /**
   * The base the page paints on: the root's background, else the body's —
   * one of them is propagated to the canvas — over the `Canvas` colour of the
   * root's used `color-scheme`. A page background the DOM cannot read (an
   * image, an unparseable colour) is an unreadable base: it decides nothing
   * where an opaque layer covers it. Resolved by `core/page-canvas.ts`
   * `pageCanvas`, the one canvas resolver the quality metrics' backdrop reader
   * shares; this adapter keeps the premultiplied form, the label and
   * `canvasFrom`.
   */
  private canvasPaint(): { paint: Paint; label: string } {
    if (this.canvas) return this.canvas;
    const base = pageCanvas(document, (el) => this.style(el));
    let result: { paint: Paint; label: string };
    if (base.from === 'canvasDefault') {
      result = { paint: premultiply(base.rgba), label: 'the canvas' };
    } else {
      const layer = base.from === 'root' ? document.documentElement : document.body;
      this.canvasFrom = layer;
      if (base.kind === 'color') {
        result = { paint: premultiply(base.rgba), label: this.describe(layer) };
      } else {
        const what =
          base.reason === 'unparseable'
            ? `colour ${JSON.stringify(this.style(layer).backgroundColor)}`
            : `image of ${this.describe(layer)}`;
        result = { paint: UNREADABLE, label: `the page background ${what}` };
      }
    }
    this.canvas = result;
    return result;
  }

  /** Does `el` start a stacking context? (The subset that decides a negative-z pseudo's place.) */
  private isStackingContext(el: Element, st: CSSStyleDeclaration): boolean {
    if (el === document.documentElement) return true;
    if (st.position === 'fixed' || st.position === 'sticky') return true;
    if (st.zIndex !== 'auto' && st.position !== 'static') return true;
    const parent = composedParent(el);
    if (parent && st.zIndex !== 'auto') {
      const display = this.style(parent).display;
      if (/flex|grid/.test(display)) return true;
    }
    return (
      Number(st.opacity) < 1 ||
      st.isolation === 'isolate' ||
      (st.mixBlendMode !== '' && st.mixBlendMode !== 'normal') ||
      this.fixedContainer(el, st)
    );
  }

  /**
   * The paint operations one layer contributes at `p`, bottom-up: what its
   * `backdrop-filter` hides, its own background, its frame over that
   * background ({@link frameOf}), and a negative-z positioned pseudo-element
   * under its content. A layer whose paint cannot be read
   * contributes an UNREADABLE operation, which matters only where nothing
   * opaque covers it. A pseudo that may paint OVER the text stops the
   * measurement instead. `boxMissed`: an ancestor whose own box misses `p`
   * contributes only what its `::before` / `::after` paint there.
   */
  private paintOf(
    layer: Element,
    owner: Element,
    p: { x: number; y: number },
    hold: number,
    boxMissed = false
  ): PaintItem[] | ColorUnmeasured {
    const st = this.style(layer);
    const name = this.describe(layer);
    const items: PaintItem[] = [];
    const isOwnerOrAncestor = containsComposed(layer, owner);
    if (boxMissed) return this.pseudosOf(layer, st, p, owner, hold);

    const backdrop =
      st.getPropertyValue('backdrop-filter') || st.getPropertyValue('-webkit-backdrop-filter');
    if (backdrop && backdrop !== 'none') {
      items.push({ color: null, owner: layer, label: `the backdrop-filter of ${name}` });
    }

    // The root's or body's background is painted on the canvas instead, and a
    // `display: contents` element has no box to paint one on.
    this.canvasPaint();
    const propagated = this.canvasFrom === layer;
    if (!propagated && !isHiddenVisibility(st.visibility) && st.display !== 'contents') {
      if (layer !== owner && isReplaced(layer)) {
        items.push({ color: null, owner: layer, label: `the pixels of ${name}` });
      } else if (!isOwnerOrAncestor && st.filter && st.filter !== 'none') {
        items.push({ color: null, owner: layer, label: `${name} (filter: ${st.filter})` });
      } else if (!isOwnerOrAncestor && st.mixBlendMode && st.mixBlendMode !== 'normal') {
        items.push({
          color: null,
          owner: layer,
          label: `${name} (mix-blend-mode: ${st.mixBlendMode})`,
        });
      } else {
        const bg = parseColor(st.backgroundColor);
        const clip =
          st.getPropertyValue('background-clip') || st.getPropertyValue('-webkit-background-clip');
        if (clip !== 'text') {
          if (!bg) {
            items.push({
              color: null,
              owner: layer,
              label: `the background colour ${JSON.stringify(st.backgroundColor)} of ${name}`,
            });
          } else if (bg.a > 0) {
            items.push({ color: bg, owner: layer, label: name });
          }
          if (st.backgroundImage !== 'none') {
            items.push({ color: null, owner: layer, label: `the background-image of ${name}` });
          }
        }
      }
    }
    // Over its background a box paints its frame — a border, a scrollbar,
    // an inset box-shadow — which is not composited.
    if (!isHiddenVisibility(st.visibility) && st.display !== 'contents') {
      const frame = this.frameOf(layer, st, p);
      if (frame) items.push({ color: null, owner: layer, label: `the ${frame} of ${name}` });
    }

    const pseudos = this.pseudosOf(layer, st, p, owner, hold);
    if (pseudos instanceof ColorUnmeasured) return pseudos;
    items.push(...pseudos);
    return items;
  }

  /** What `layer`'s `::before` and `::after` paint at `p` ({@link pseudoPaint}), in paint order. */
  private pseudosOf(
    layer: Element,
    st: CSSStyleDeclaration,
    p: { x: number; y: number },
    owner: Element,
    hold: number
  ): PaintItem[] | ColorUnmeasured {
    const items: PaintItem[] = [];
    for (const which of ['::before', '::after'] as const) {
      const pseudo = this.pseudoPaint(layer, st, which, p, owner, hold);
      if (pseudo instanceof ColorUnmeasured) return pseudo;
      if (pseudo) items.push(...pseudo);
    }
    return items;
  }

  /**
   * A pseudo-element's paint at `p`, under the plan's rule that each layer's
   * `::before` / `::after` background joins the backdrop. One in normal flow
   * (static, or relatively positioned) of the text's owner or of an
   * ancestor of it is laid out beside the text, never under it, so it lies
   * at `p` only when its relative offsets or its 2D transform move it at
   * least `hold`, the distance from `p` to the nearest edge of the text's
   * run ({@link flowShift}); one a 3D transform or a motion path moves is
   * not followed, so it is read only when its relative offsets move it.
   * One in normal flow of a layer beneath the text that does not hold it is
   * laid out inside that layer's box, so it may lie under the text wherever
   * it can reach ({@link flowReach}). One whose box provably misses `p`, or
   * that paints nothing there, contributes nothing; so does a transparent
   * one whose box the computed style does not pin down (one in normal flow,
   * a 3D transform), whose glyphs and frame are not known to reach `p`. One
   * a 2D transform places is read in its own box at the point `p` maps to.
   * One at `opacity: 0` or `visibility: hidden` paints nothing.
   * One with a negative `z-index` paints under its element's content, so it
   * joins the backdrop — its colour faded by its own opacity, its glyphs and
   * its frame (a border, an inset box-shadow) as unreadable operations; and
   * so does any of an element of the page under the top-layer element that
   * holds the text (a body's fixed backdrop under a modal dialog), which the
   * top layer draws above all of the page — one whose box is not pinned
   * down as an unreadable operation. Any other positioned pseudo that paints
   * there may paint over the text, and the measurement stops.
   */
  private pseudoPaint(
    layer: Element,
    layerSt: CSSStyleDeclaration,
    which: '::before' | '::after',
    p: { x: number; y: number },
    owner: Element,
    hold: number
  ): PaintItem[] | null | ColorUnmeasured {
    const ps = this.pseudoStyle(layer, which);
    if (!this.pseudoShown(ps) || Number(ps.opacity) === 0) return null;
    const bg = parseColor(ps.backgroundColor);
    const image = ps.backgroundImage !== 'none' && ps.backgroundImage !== '';
    const glyphs = ps.content !== '""' && ps.content !== "''";
    // A transparent one paints only its glyphs and its frame.
    const clear = !image && bg !== null && bg.a === 0;
    if (clear && !glyphs && !hasFrame(ps)) return null;
    const label = `${this.describe(layer)}${which}`;
    const position = ps.position;
    const unmoved = offsetsZero(ps);
    // Text in the top layer lies above all of the page, so every element of
    // the page paints all of itself beneath the text, its ::before / ::after
    // included, whatever their z-index; where among the page's layers such a
    // pseudo-element paints is not resolved here.
    const underTopLayer = this.topLayerOf(owner) !== null && this.topLayerOf(layer) === null;
    let flowing: 'beside' | 'inside' | null = null;
    if (position === 'static' || position === 'relative') {
      if (containsComposed(layer, owner) && this.inFlowOf(owner, layer)) {
        // Beside the text: it reaches `p` only as far as it is moved. Where
        // that is not known it is read only when its offsets move it.
        const shift = this.flowShift(layer, ps);
        if (shift === null ? unmoved : shift < hold) return null;
        flowing = 'beside';
      } else {
        // Inside a layer beneath the text, which may lie under the text.
        const reach = this.flowReach(layer, ps, which);
        if (reach && !pointIn(p, reach)) return null;
        flowing = 'inside';
      }
    } else if (position === 'sticky' && unmoved) {
      return null;
    }
    const extent = this.pseudoBox(layer, ps);
    const local = extent ? extent.toLocal(p) : null;
    if (extent && (!local || !pointIn(local, extent.box))) return null;
    // A transparent one whose box is not pinned down is taken to paint
    // nothing here: read as lying anywhere, an arrow its relative offsets
    // nudge would stop every text of its element. Where its box is known,
    // turned or not, its frame is read at the point `p` maps to.
    if (clear && !extent) return null;
    const frame = extent && local ? frameAt(ps, insetByBorders(extent.box, ps), 1, local) : null;
    if (clear && !glyphs && !frame) return null;
    const z = ps.zIndex === 'auto' ? NaN : Number(ps.zIndex);
    const beneath = Number.isFinite(z) && z < 0 && this.isStackingContext(layer, layerSt);
    // A page element's pseudo-element under the top layer may paint over any
    // of the page's layers there: it is read as UNREADABLE, above all of the
    // page and beneath the top layer, where only an opaque layer of the top
    // layer (a background, a ::backdrop) decides the colours.
    if (underTopLayer && !(extent && beneath)) {
      return [
        {
          color: null,
          owner: layer,
          label: `${label} (on the page, under the top layer)`,
          abovePage: true,
        },
      ];
    }
    if (extent && beneath) {
      const items: PaintItem[] = [];
      // Its own opacity fades its one colour.
      const opacity = Number(ps.opacity);
      if (bg && bg.a > 0) {
        const color = opacity < 1 ? { ...bg, a: bg.a * opacity } : bg;
        items.push({ color, owner: layer, label });
      }
      if (image)
        items.push({ color: null, owner: layer, label: `the background-image of ${label}` });
      if (!bg) items.push({ color: null, owner: layer, label });
      if (frame) items.push({ color: null, owner: layer, label: `the ${frame} of ${label}` });
      if (glyphs) {
        items.push({ color: null, owner: layer, label: `the generated content of ${label}` });
      }
      return items;
    }
    const detail =
      flowing === 'beside'
        ? `${label} is laid out beside the text, and its relative offsets or its transform ` +
          "move it at least as far as the text's point lies inside its run, so it may reach " +
          'that point; where it lies, and its paint order relative to the text, are not ' +
          'resolved in the tab'
        : flowing === 'inside'
          ? `${label} is laid out in normal flow inside ${this.describe(layer)}, which lies ` +
            "beneath the text there, and whether it lies at the text's position is not " +
            'resolved in the tab'
          : `${label} is a positioned box that ${extent ? 'covers' : 'may cover'} the text's ` +
            'position, and its paint order relative to the text is not resolved in the tab';
    return new ColorUnmeasured({ code: 'input_missing', detail });
  }

  /**
   * Whether `owner`'s text is laid out in `layer`'s normal flow: neither it
   * nor an element between it and `layer` is positioned out of flow
   * (`absolute`, `fixed`) or floated. A `::before` / `::after` of `layer` in
   * normal flow lies beside such text; text out of that flow may lie over
   * it (a headline positioned over a hero its `::before` colours).
   */
  private inFlowOf(owner: Element, layer: Element): boolean {
    for (let e: Element | null = owner; e && e !== layer; e = composedParent(e)) {
      const st = this.style(e);
      if (st.position === 'absolute' || st.position === 'fixed') return false;
      // A float does not apply to a flex or grid item, though it computes.
      const float = st.getPropertyValue('float').trim();
      const parent = composedParent(e);
      const item = parent !== null && /flex|grid/.test(this.style(parent).display);
      if (float !== '' && float !== 'none' && !item) return false;
    }
    return true;
  }

  /**
   * Where an absolutely or fixed positioned pseudo-element paints: its border
   * box from its resolved insets and size against its containing block, as
   * its own transform places it ({@link pseudoExtent}) and every transform
   * and zoom above it draws it — those from that block up ({@link
   * paddingPlacement}), and the zoom of the elements between and its own,
   * which draw its lengths alone; null when the computed style does not pin
   * it down, or one of those transforms is not read.
   */
  private pseudoBox(layer: Element, ps: CSSStyleDeclaration): PseudoExtent | null {
    let zoom = zoomOf(ps);
    let place: Placement | null;
    if (ps.position === 'fixed') {
      // Against the viewport, unless an element up to the top layer holds
      // fixed boxes (a transform, a filter, ...): then against that
      // element's padding box, as an absolute box against its containing
      // block. A zoom above it still draws it larger.
      let container: Element | null = layer;
      const between: Element[] = [];
      while (container && !this.fixedContainer(container)) {
        between.push(container);
        container = paintParent(container);
      }
      if (container) {
        for (const e of between) zoom *= zoomOf(this.style(e));
        place = this.paddingPlacement(container);
      } else {
        const above = this.linearOf(layer);
        place = above && { ...above, e: 0, f: 0 };
      }
    } else if (ps.position === 'absolute') {
      let container: Element | null = layer;
      while (container && !this.absoluteContainer(container)) {
        zoom *= zoomOf(this.style(container));
        container = composedParent(container);
      }
      place = container && this.paddingPlacement(container);
    } else {
      return null;
    }
    if (!place) return null;
    place = { ...place, ...composeLinear(place, { a: zoom, b: 0, c: 0, d: zoom }) };
    const left = pxValue(ps.left);
    const top = pxValue(ps.top);
    const width = pxValue(ps.width);
    const height = pxValue(ps.height);
    if (![left, top, width, height].every(Number.isFinite)) return null;
    return pseudoExtent(
      {
        x: left + (pxValue(ps.marginLeft) || 0),
        y: top + (pxValue(ps.marginTop) || 0),
        w: width + this.pseudoExtra(ps, 'left', 'right'),
        h: height + this.pseudoExtra(ps, 'top', 'bottom'),
      },
      ps,
      place
    );
  }

  /**
   * What a `::before` / `::after` adds to its computed `width` / `height`
   * along one axis to make its border box: its padding and borders on the
   * two sides, or nothing under `box-sizing: border-box`.
   */
  private pseudoExtra(ps: CSSStyleDeclaration, a: string, b: string): number {
    if (ps.boxSizing === 'border-box') return 0;
    return [`padding-${a}`, `padding-${b}`, `border-${a}-width`, `border-${b}-width`].reduce(
      (sum, prop) => sum + (pxValue(ps.getPropertyValue(prop)) || 0),
      0
    );
  }

  /** The `opacity < 1` ancestors-or-self of `el`, outermost first, to the top layer. */
  private groupsOf(el: Element): Element[] {
    const groups: Element[] = [];
    for (let a: Element | null = el; a; a = paintParent(a)) {
      if (Number(this.style(a).opacity) < 1) groups.unshift(a);
    }
    return groups;
  }

  /**
   * The plan's opacity rule: an ancestor of the text with `opacity < 1` that
   * contains the first opaque layer under the text blends that layer, and the
   * text, with what lies beneath it — the measurement does not go there.
   */
  private translucentGroupOverOpaque(owner: Element, items: readonly PaintItem[]): Element | null {
    let firstOpaque: PaintItem | undefined;
    for (let i = items.length - 1; i >= 0; i--) {
      const c = items[i].color;
      if (c !== null && c.a >= 1) {
        firstOpaque = items[i];
        break;
      }
    }
    if (!firstOpaque) return null;
    for (const group of this.groupsOf(owner)) {
      if (containsComposed(group, firstOpaque.owner)) return group;
    }
    return null;
  }

  /**
   * Composite the paint operations bottom-up over the canvas, honouring
   * opacity groups: each `opacity < 1` element's subtree is composited on its
   * own and blended in at its opacity, as the browser paints it.
   */
  private composite(items: readonly PaintItem[], canvas: Paint): Paint {
    const frames: Array<{ group: Element | null; paint: Paint }> = [{ group: null, paint: canvas }];
    const close = (): void => {
      const frame = frames.pop()!;
      const opacity = Number(this.style(frame.group!).opacity);
      const parent = frames[frames.length - 1];
      parent.paint = over(scale(frame.paint, opacity), parent.paint);
    };
    for (const item of items) {
      const groups = this.groupsOf(item.owner);
      // Close the open groups this item is not inside, then open its own.
      let depth = 1;
      while (depth < frames.length && frames[depth].group === groups[depth - 1]) depth += 1;
      while (frames.length > depth) close();
      for (let g = depth - 1; g < groups.length; g++) {
        frames.push({ group: groups[g], paint: { r: 0, g: 0, b: 0, a: 0, taint: 0 } });
      }
      const top = frames[frames.length - 1];
      top.paint = over(item.color === null ? UNREADABLE : premultiply(item.color), top.paint);
    }
    while (frames.length > 1) close();
    return frames[0].paint;
  }
}
