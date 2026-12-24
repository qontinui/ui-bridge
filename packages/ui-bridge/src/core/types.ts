/**
 * UI Bridge Core Types
 *
 * Defines the fundamental types used throughout the UI Bridge framework,
 * plus ui-bridge-specific types (WebSocket protocol, accessibility, extended workflow types).
 */

import type { CapturedError, AnyCapturedEvent } from '../debug/browser-capture-types';
export type { CapturedError } from '../debug/browser-capture-types';
import type { ErrorSeverity } from '../debug/error-severity';
import type { ErrorImpact } from '../debug/error-impact';
import type { EffectSignature, EffectVerification } from '../control/effect-types';
import type { ComponentActionRequest } from '../control/types';
import type { SnapshotPageContext } from '../navigation/types';
import type { SnapshotModalContext } from '../modal/types';
import type { SnapshotToastContext } from '../toast/types';
import type { SnapshotRelationshipContext } from '../relationships/types';
import type { UiBridgeErrorCode, RecoverySuggestion } from '../diagnostics';
export type { UiBridgeErrorCode, RecoverySuggestion } from '../diagnostics';
import type { SnapshotDragDropContext } from '../drag-drop/types';
import type { AccessibleNameSource } from './a11y';
import type { SnapshotUndoContext } from '../undo/types';
import type { SnapshotShortcutContext } from '../shortcuts/types';
import type { Scrubbed } from './redaction';
import type { KeyModifiers } from './key-events';
import type { Observation, UnknownCode } from '../observation/observation';
import type { AssertionOutcome } from '../observation/outcome';
import type { DensityLandmark } from '../density/schema';
// Snapshot identity (plan `2026-08-20-ui-bridge-snapshot-identity-and-selector-candidates`
// Phase 1). `snapshot-signature` imports nothing, so this creates no cycle.
import type { SnapshotFreshness, SnapshotSignature } from './snapshot-signature';
export type {
  SnapshotSignature,
  SnapshotIdentity,
  SignatureElementLike,
  SnapshotFreshness,
  SnapshotFreshnessVerdict,
  SnapshotFreshnessArm,
  SnapshotFreshnessBlindSpot,
  SnapshotFreshnessWorld,
} from './snapshot-signature';
// Phase 3 of the same plan. `resolution-score` also imports nothing.
import type { ElementResolution } from './resolution-score';
export type {
  ElementResolution,
  ElementResolutionCandidate,
  ElementResolutionStrategy,
  ResolutionStabilityClass,
} from './resolution-score';
// Phase 2 (plan 2026-08-20-ui-bridge-action-declaration-shape). `param-schema`
// imports nothing, so this creates no cycle with `../diagnostics` above — which
// imports the same type from the same import-free module.
import type { ParamSchemaIssue } from './param-schema';
export type {
  ParamSchemaIssue,
  ParamSchemaKeyword,
  ParamValidationMode,
  ParamValidationResult,
} from './param-schema';

// ============================================================================
// Core Element Types
// ============================================================================

/**
 * Resolution-independent coordinates normalized to 0–1 range relative to the viewport.
 * Inspired by AirtestProject/Poco's coordinate system for cross-resolution targeting.
 *
 * Values are computed as: rect.{x,y,width,height} / viewport.{width,height}
 * so (0,0) is top-left and (1,1) is bottom-right of the viewport.
 */
export interface NormalizedRect {
  /** Normalized left edge (0–1) */
  x: number;
  /** Normalized top edge (0–1) */
  y: number;
  /** Normalized width (0–1) */
  width: number;
  /** Normalized height (0–1) */
  height: number;
}

/**
 * Element identification using multiple strategies
 */
export interface ElementIdentifier {
  /** @deprecated No longer set. Elements are identified through the bridge registry. */
  uiId?: string;
  /** Testing library convention (data-testid attribute) */
  testId?: string;
  /** Legacy AWAS support (data-awas-element attribute) */
  awasId?: string;
  /** HTML id attribute */
  htmlId?: string;
  /** Generated XPath selector */
  xpath: string;
  /** Generated CSS selector */
  selector: string;
}

/**
 * Current state of a UI element
 */
export interface ElementState {
  /** Whether the element is visible in the viewport */
  visible: boolean;
  /**
   * DERIVED convenience boolean: `!(disabled || ariaDisabled || effective
   * `pointer-events: none`)` — the SAME predicate the click path applies
   * before dispatching (`core/a11y`'s `isInteractionBlocked`), so a caller
   * that reads `enabled: true` here will not have its next click refused as
   * disabled.
   *
   * `pointer-events` is read from the COMPUTED style, so a control blocked
   * only because an ANCESTOR declares `pointer-events: none` (the property is
   * CSS-inherited) also reads `enabled: false`. The value is exposed
   * unfolded under `computedStyles.pointerEvents`.
   *
   * Kept because every existing consumer reads it (the runner's `?fields=`
   * allowlist, its `waitFor` state names, spec-check's canonical
   * `ElementState`), but it FOLDS three independent signals into one — a
   * driver that needs to tell "the DOM refuses input" from "the author only
   * labelled it disabled" from "CSS made it click-through" must read
   * `disabled` / `ariaDisabled` / `computedStyles.pointerEvents`, not this.
   */
  enabled: boolean;
  /**
   * Native disabled as the browser applies it: the element's own `disabled`
   * property (`<button disabled>`, `<input disabled>`, …) or inherited
   * `:disabled` (a control in a `<fieldset disabled>` outside its first
   * `<legend>`, an `<option>` in an `<optgroup disabled>`). `false` for
   * elements that can be neither. This is the signal that actually stops the
   * browser dispatching events.
   */
  disabled: boolean;
  /**
   * The `aria-disabled="true"` attribute ONLY. Independent of `disabled`: a
   * Radix/ARIA button styled and announced as disabled still receives real
   * clicks, so a driver asserting "the click was refused" must distinguish
   * this from the native property.
   */
  ariaDisabled: boolean;
  /** Whether the element has focus */
  focused: boolean;
  /** ARIA role attribute value (e.g. "tablist", "tab", "button") */
  role?: string;
  /**
   * Computed accessible name, `core/a11y` `resolveAccessibleName`: the W3C
   * accname order (aria-labelledby > aria-label > associated / wrapping
   * label > subtree text > title), then a text-like input's placeholder, then
   * a derived name (data-testid, id, icon token). `nameSource` names the rung;
   * its attribution (`attributeNameSource`) tests aria-label before
   * aria-labelledby and title before subtree text, which only matters when two
   * rungs yield the same string. §4.6 CONTENT-bearing — `Scrubbed<string>`: a raw DOM
   * string cannot be assigned here, only a value routed through the
   * `core/redaction` minters (`scrubContent`).
   */
  accessibleName?: Scrubbed<string>;
  /** Which rung produced `accessibleName`. See the snapshot field of the same name. */
  nameSource?: AccessibleNameSource;
  /** Bounding rectangle of the element */
  rect: {
    x: number;
    y: number;
    width: number;
    height: number;
    top: number;
    right: number;
    bottom: number;
    left: number;
  };
  /** Resolution-independent bounding rect normalized to 0–1 viewport coordinates */
  normalizedRect?: NormalizedRect;
  /** Current value for inputs. §4.6 VALUE-bearing — `Scrubbed<string>` (mint via `scrubValue`). */
  value?: Scrubbed<string>;
  /** Checked state for checkboxes/radios */
  checked?: boolean;
  /** Selected options for select elements. §4.6 VALUE-bearing — `Scrubbed<string>[]`. */
  selectedOptions?: Scrubbed<string>[];
  /**
   * Full option list for <select> elements — value/label/selected per option.
   * §4.6: option `value` and `label` are VALUE-bearing (an env switcher can
   * carry token-bearing URLs as option labels), so both are `Scrubbed<string>`.
   */
  availableOptions?: Array<{ value: Scrubbed<string>; label: Scrubbed<string>; selected: boolean }>;
  /** Text content of the element. §4.6 CONTENT-bearing — `Scrubbed<string>` (mint via `scrubContent`). */
  textContent?: Scrubbed<string>;
  /** Inner HTML of the element (sanitized) */
  innerHTML?: string;
  /**
   * href for anchor elements. §4.6 CONTENT-bearing — `Scrubbed<string>`: a
   * URL can carry a secret (`/reset?token=…`), so inside a
   * `data-bridge-redact` boundary it collapses to the sentinel, exactly as the
   * render-log's `attributes.href` does.
   */
  href?: Scrubbed<string>;
  /**
   * All `data-*` attributes of the element, keyed camelCase per
   * `HTMLElement.dataset` (e.g. `data-claude-session-id` →
   * `claudeSessionId`), EXCLUDING the bridge's own control attributes
   * (any `data-bridge-*`). Omitted entirely when the element is inside a
   * §4.6 redaction boundary (`data-bridge-redact="true"` on the element or
   * an ancestor, or `<input type="password">`) and when the element has no
   * qualifying `data-*` attributes. Subsumes the former ad-hoc
   * `dataContentLabel` / `dataContentRole` / `dataRoute` projections —
   * read `dataset.contentLabel` / `dataset.contentRole` / `dataset.route`
   * instead.
   */
  dataset?: Record<string, string>;
  /** Whether element has opacity 0 (visually hidden but in DOM) */
  opacityHidden?: boolean;
  /** ARIA selected state (tabs, list items) */
  ariaSelected?: boolean;
  /** ARIA pressed state (toggle buttons) */
  ariaPressed?: boolean | 'mixed';
  /** ARIA current state (navigation) */
  ariaCurrent?: string;
  /** ARIA expanded state (expandable elements) */
  ariaExpanded?: boolean;
  /** ARIA checked state (switches, checkboxes with role="switch"/"checkbox", can be true/false/'mixed') */
  ariaChecked?: boolean | 'mixed';
  /**
   * Whether this element is busy: `true` only when the element's OWN
   * `aria-busy` attribute is the literal `"true"`; every other value
   * (`"false"`, `""`, `"yes"`, …) and absence read `false`.
   *
   * Always set, unlike the set-only-when-present `ariaPressed` /
   * `ariaExpanded`: WAI-ARIA defines `aria-busy` as a global state whose
   * default is `false` on every element, so absence is a reading ("not busy"),
   * not "not applicable". Leaving it `undefined` would make a wait on
   * `{ state: { ariaBusy: false } }` hang on every element that never declared
   * the attribute.
   *
   * Only the element's own attribute is read; a busy ANCESTOR does not make
   * this element busy. Page-wide busy regions are the idle detector's signal
   * (`idle/loading-indicators.ts`), which reads the same attribute for a
   * different question — "is the page loading" versus "is this element" — so
   * both can be true without contradiction. The request-scoped attribute
   * projection (`core/element-projection.ts`) still reports the raw attribute
   * value when asked.
   */
  ariaBusy: boolean;
  /**
   * Paint facts of a text element (one with a non-blank text node of its own):
   * what decides whether its glyphs can be read against what is behind them.
   * Measured values, never inferred; a key absent here (or `paint` itself, on
   * an older SDK, or a non-text element) is UNKNOWN, never a default. Style
   * values only, no page text.
   */
  paint?: {
    /**
     * The product of the element's own `opacity` and every paint ancestor's
     * (4 decimals). `computedStyles.opacity` keeps the element's OWN value.
     */
    compositedOpacity?: number;
    /** Computed `-webkit-text-fill-color` (what paints the glyphs; `transparent` hides them). */
    textFillColor?: string;
    /** Computed `background-clip`; `text` clips the background to the glyphs. */
    backgroundClip?: string;
  };
  /** Computed styles relevant for automation and visual debugging */
  computedStyles?: {
    // Visibility & interaction
    display: string;
    visibility: string;
    opacity: string;
    pointerEvents: string;
    cursor: string;
    // Color & theming
    color: string;
    backgroundColor: string;
    colorScheme: string;
    // Typography
    fontSize: string;
    fontWeight: string;
    lineHeight: string;
    // Overflow & clipping
    overflow: string;
    textOverflow: string;
    whiteSpace: string;
    // Layout & layering
    position: string;
    zIndex: string;
    // Spacing
    padding: string;
    margin: string;
    // Borders
    borderColor: string;
    borderWidth: string;
    borderRadius: string;
    // Sizing, flex and box model — optional, and NOT filled by snapshots or
    // the render log (`projectComputedStyles` keeps the base set). Only
    // `projectExtendedComputedStyles` (core/computed-styles.ts), read by the
    // `matches_isolated_render` component capture, fills them.
    width?: string;
    height?: string;
    minWidth?: string;
    maxWidth?: string;
    minHeight?: string;
    maxHeight?: string;
    flexGrow?: string;
    flexShrink?: string;
    flexBasis?: string;
    flexDirection?: string;
    boxSizing?: string;
    overflowX?: string;
    overflowY?: string;
    fontFamily?: string;
  };
  /** Whether the element is required (form controls only) */
  required?: boolean;
  /** HTML5 constraint validation state (form controls only) */
  validationState?: {
    valid: boolean;
    /**
     * §4.6 VALUE-bearing — `Scrubbed<string>`: a browser's message can quote
     * the entered value (e.g. an email field's "include an '@' in 'x'"), so it
     * is hidden wherever the value is (password fields and boundaries).
     */
    validationMessage?: Scrubbed<string>;
    valueMissing?: boolean;
    typeMismatch?: boolean;
    patternMismatch?: boolean;
    tooShort?: boolean;
    tooLong?: boolean;
    rangeUnderflow?: boolean;
    rangeOverflow?: boolean;
    stepMismatch?: boolean;
    customError?: boolean;
  };
  /**
   * HTML5 constraint attributes (form controls only). The string attributes
   * are §4.6 CONTENT-bearing — `Scrubbed<string>`: inside a boundary every
   * attribute value collapses (as the render-log `attributes` record does);
   * the numeric lengths carry no text.
   */
  constraints?: {
    pattern?: Scrubbed<string>;
    minLength?: number;
    maxLength?: number;
    min?: Scrubbed<string>;
    max?: Scrubbed<string>;
    step?: Scrubbed<string>;
  };
  /**
   * Media observation for images, video, canvas, SVG elements. Already
   * §4.6-scrubbed against the element's own redaction verdict — the registry
   * mints it through `scrubMediaMetadata` and nothing else can produce the
   * brand, so a raw capture cannot ride `state` past the projection's scrub.
   */
  mediaMetadata?: Scrubbed<MediaObservation>;
  /** Whether this element is within the viewport bounds (separate from `visible` which also checks display/opacity) */
  inViewport?: boolean;
  /**
   * Why `visible` is false, when it is. `visible` folds seven different
   * causes together (zero-size, `display:none`, `visibility:hidden`,
   * `opacity:0`, out-of-viewport, cut off by an ancestor's overflow,
   * covered by another element) and a consumer reading the bare boolean
   * cannot tell "scrolled away" from "a widget is on top of it" — which
   * are opposite bugs.
   *
   * `clipped` — every sampled point lies outside the region the element's
   * containing-block chain lets it paint into (a nav item scrolled out of
   * its sidebar, text past a `truncate` parent). Nothing covers it, so no
   * `occludedBy` accompanies it; `clipScrollable` says whether scrolling
   * reveals it.
   *
   * `unmeasured` — no measurement reached the element, so whether it is
   * visible is UNKNOWN. It never means "not rendered": a geometry-backed
   * element (a 3D entity drawn in a canvas, see {@link GeometryReading})
   * reports it when no visibility ray met the entity. `visible` is `false`
   * with this reason only because an unmeasured element must not read as
   * visible by default.
   */
  visibilityReason?: 'hidden' | 'off-screen' | 'occluded' | 'clipped' | 'no-layout' | 'unmeasured';
  /**
   * Identifier of the element painting on top of this one, when the
   * hit-test found anything covering it. The UI Bridge registry id where
   * the occluder is registered, otherwise a DOM descriptor
   * (`div#toast`, `div.minimap`).
   *
   * Present for PARTIAL occlusion too, where `visible` stays `true` — an
   * element clipped at one edge is still on screen, and the whole point
   * is that the clipping is reportable without pretending the element
   * vanished.
   */
  occludedBy?: string;
  /**
   * Share of the sampled points another element owns, 0-100 — measured over
   * the points inside the element's clip box only, so a partly clipped label
   * is not reported as partly covered.
   */
  occludedPct?: number;
  /**
   * Share of the sampled points an ancestor's overflow cuts off, 0-100.
   * Present only when above 0. `100` pairs with `visibilityReason: 'clipped'`;
   * below it `visible` follows the occlusion verdict over the in-clip points
   * (a truncated label nothing covers stays `visible: true`). Clipping is never
   * occlusion and names no occluder.
   */
  clippedPct?: number;
  /**
   * Whether every ancestor that clipped a sample is `auto`/`scroll` on the
   * axis it clipped — i.e. the user can scroll the clipped part into view.
   * `false` for an `overflow: hidden` / `clip` cut (truncated text). Present
   * only alongside `clippedPct`.
   *
   * A bound, not a proof: it can over-report. Content cut on the side BEFORE a
   * scroller's scroll origin (above or left of it, or right of / below it on a
   * reversed axis) reads `true` although no scroll can reveal it.
   */
  clipScrollable?: boolean;
  /**
   * Laid-out content width vs. the visible box, in CSS pixels. When
   * `scrollWidth > clientWidth` the text is horizontally truncated —
   * a `truncate` / `text-overflow: ellipsis` / `overflow: hidden`.
   *
   * Distinct from `scrollInfo`, which is populated only for genuine
   * scroll containers: a truncated label has no scrollbar, so it never
   * qualified, and its overflow was therefore never recorded anywhere.
   */
  scrollWidth?: number;
  /** Visible content-box width, the partner measurement to `scrollWidth`. */
  clientWidth?: number;
  /** Scroll container info — only present if this element has overflowing scrollable content */
  scrollInfo?: {
    /** Current vertical scroll offset */
    scrollTop: number;
    /** Current horizontal scroll offset */
    scrollLeft: number;
    /** Total scrollable height */
    scrollHeight: number;
    /** Total scrollable width */
    scrollWidth: number;
    /** Visible (client) height */
    clientHeight: number;
    /** Visible (client) width */
    clientWidth: number;
    /** Whether more content exists above */
    canScrollUp: boolean;
    /** Whether more content exists below */
    canScrollDown: boolean;
    /** Whether more content exists to the left */
    canScrollLeft: boolean;
    /** Whether more content exists to the right */
    canScrollRight: boolean;
  };
  /**
   * §4.6 redaction verdict, carried as DATA because the wire projections built
   * from this state (notably `DiscoveredElement`) cross the wire with NO DOM
   * ref, so a downstream arm cannot recompute the predicate — it reads it here.
   * Two axes: `content` = the element sits inside a `data-bridge-redact="true"`
   * boundary; `value` = the stricter gate (a `<input type="password">` OR a
   * boundary). Only the axes that apply are present, each as the literal
   * `true`; the field is OMITTED ENTIRELY when neither applies (absent ===
   * "not redacted"), so it adds zero bytes to the common case.
   *
   * This is DATA, not a re-derivable-from-`REDACTED_VALUE` inference on
   * purpose: `REDACTED_VALUE` is an ordinary string this package EXPORTS for
   * consumers to assert on and a page can forge, so sniffing the sentinel
   * misclassifies (a) a UI legitimately rendering the text "[REDACTED]" and
   * (b) any producer using a different sentinel. Downstream code keys on this
   * field, never on the sentinel string.
   */
  redaction?: { content?: true; value?: true };
}

/**
 * Types of UI elements that can be registered. `core/element-kind.ts` infers
 * one from a node and holds the verbs each advertises.
 */
export type ElementType =
  | 'button'
  | 'input'
  | 'select'
  | 'checkbox'
  | 'radio'
  | 'link'
  | 'form'
  | 'textarea'
  | 'menu'
  | 'menuitem'
  | 'tab'
  | 'dialog'
  | 'disclosure'
  | 'custom'
  | 'switch'
  | 'slider'
  | 'combobox'
  | 'listbox'
  | 'option'
  | 'textbox'
  | 'generic'
  | 'image'
  | 'video'
  | 'canvas'
  | 'svg'
  | 'picture';

/**
 * Types of static content elements (non-interactive)
 */
export type ContentType =
  | 'heading'
  | 'paragraph'
  | 'list-item'
  | 'table-cell'
  | 'table-header'
  | 'label'
  | 'caption'
  | 'blockquote'
  | 'code-block'
  | 'badge'
  | 'status-message'
  | 'metric-value'
  | 'description-text'
  | 'nav-text'
  | 'content-generic';

/**
 * Semantic role of content elements
 */
export type ContentRole =
  | 'heading'
  | 'body-text'
  | 'list-item'
  | 'table-cell'
  | 'table-header'
  | 'label'
  | 'caption'
  | 'quote'
  | 'code'
  | 'badge'
  | 'status'
  | 'metric'
  | 'description'
  | 'navigation'
  | 'generic';

/**
 * Metadata for content elements
 */
export interface ContentMetadata {
  /** Semantic role of the content */
  contentRole: ContentRole;
  /** Heading level (1-6) for heading content */
  headingLevel?: number;
  /** Whether the content is dynamically updated */
  dynamic?: boolean;
  /** Stable text prefix for identification when full text changes */
  stableTextPrefix?: string;
  /** Structural context (e.g., "table > tbody > tr:nth-child(2)") */
  structuralContext?: string;
}

/**
 * Types of media elements
 */
export type MediaType = 'image' | 'video' | 'canvas' | 'svg' | 'picture' | 'background-image';

/**
 * A layout-shift entry (`PerformanceObserver` type `layout-shift`) that named
 * a media element among its moved sources. Rects are viewport-relative CSS px.
 */
export interface MediaLayoutShift {
  /** The entry's layout-shift score (its contribution to CLS). */
  value: number;
  /** `PerformanceEntry.startTime` — ms since the navigation started. */
  startTime: number;
  /** True when the shift followed user input within 500 ms; CLS excludes those. */
  hadRecentInput: boolean;
  /** Where the element was before the shift. */
  previousRect: { x: number; y: number; width: number; height: number };
  /** Where it was after. */
  currentRect: { x: number; y: number; width: number; height: number };
}

/**
 * What the SDK measured about one media element (image, picture, video,
 * canvas, SVG, `[role=img]`, or a CSS background image). It never travels
 * bare: it is the `value` of a {@link MediaObservation}, whose provenance says
 * who measured it, when, and which fields it could NOT measure.
 *
 * Reading a field — three cases, never conflated:
 *
 * - **present** → measured.
 * - **absent, and its name is in `provenance.coverage.unmeasured`** → the
 *   producer could not measure it, and the entry's `code` says why
 *   (`input_missing`: the input was not there — no `Timing-Allow-Origin`, the
 *   image has not loaded, no LCP entry yet; `capability_unavailable_in_build`:
 *   the engine does not expose it — no `PerformanceObserver` entry type, no
 *   computed-value API). Such a field is UNKNOWN: never read it as `0`,
 *   `false` or "none".
 * - **absent and not listed** → it does not apply to this media type (a
 *   `fetchPriority` on an `<svg>`), or the page genuinely has none (no `alt`
 *   attribute, no `srcset`, no slot marker).
 *
 * Every `coverage.unmeasured[].dimension` is spelled exactly as the field it
 * covers, so "dimension X unmeasured" always means "field X omitted".
 */
export interface MediaFacts {
  /** Type of media element. */
  mediaType: MediaType;
  /** The URL the element actually displays (`currentSrc`, falling back to `src`). §4.6 content. */
  src?: string;
  /** Alt text (or the accessible label for SVG / canvas / `[role=img]`). §4.6 content. */
  altText?: string;
  /** Decorative: empty `alt`, `role="presentation"`, or an `aria-hidden` SVG. Background images always are. */
  isDecorative: boolean;
  /**
   * Intrinsic width in px of what is displayed: the image FILE's pixels
   * (`naturalWidth` de-corrected by the displayed srcset candidate's density —
   * the browser reports a `2x` 800px file as 400), `videoWidth`, or the canvas
   * backing store. Unmeasured when the candidate's density cannot be
   * established.
   */
  naturalWidth?: number;
  /** Intrinsic height in px (de-corrected like `naturalWidth`). */
  naturalHeight?: number;
  /** Rendered (border-box) width in CSS px. */
  renderedWidth: number;
  /** Rendered (border-box) height in CSS px. */
  renderedHeight: number;
  /** `window.devicePixelRatio` at capture time (zoom included). */
  devicePixelRatio?: number;
  /**
   * Source pixels per DEVICE pixel actually displayed: natural ÷ (displayed ×
   * DPR). 1.0 means the image carries exactly the pixels the screen shows, 2.0
   * means twice as many (oversized), 0.5 half (upscaled, soft). "Displayed"
   * is the image as `object-fit` lays it out inside the content box, so a
   * `cover` / `contain` / `none` image is measured at the scale it is really
   * painted at; under `fill` the two axes can differ and the SMALLER is
   * reported — the largest uniform downscale that loses no displayed detail.
   * Replaces the DPR-blind `oversizeRatio`.
   */
  effectiveResolution?: number;
  /** Computed `object-fit`. */
  objectFit?: string;
  /** Computed `object-position`. */
  objectPosition?: string;
  /** The `width` attribute, when present and a positive number. */
  widthAttribute?: number;
  /** The `height` attribute, when present and a positive number. */
  heightAttribute?: number;
  /** Computed CSS `aspect-ratio` (e.g. `auto`, `16 / 9`, `auto 1200 / 800`). */
  aspectRatio?: string;
  /**
   * Whether the element's box is sized independently of the image's intrinsic
   * size (both dimension attributes; non-auto CSS `width` and `height`; or a
   * CSS `aspect-ratio` with one definite dimension) — i.e. whether loading the
   * image can shift the layout. Present for `img`, `picture` and `video`, the
   * elements whose box can wait on a network load.
   */
  dimsReserved?: boolean;
  /** Current loading state. Unmeasured for a background image the page fetched no timing entry for. */
  loadingState?: 'pending' | 'loaded' | 'error' | 'lazy';
  /** Effective `loading` attribute (absent attribute = the spec default `eager`). */
  loading?: 'lazy' | 'eager';
  /** Effective `decoding` attribute (absent = `auto`). */
  decoding?: 'sync' | 'async' | 'auto';
  /** Effective `fetchpriority` attribute (absent = `auto`). */
  fetchPriority?: 'high' | 'low' | 'auto';
  /** Image format (e.g. `png`, `jpeg`, `webp`, `svg+xml`), from the response type or the URL. */
  format?: string;
  /**
   * The image's weight in bytes: the Resource Timing `encodedBodySize` of the
   * entry for the URL it displays (or a `data:` URL's payload). Not
   * `transferSize`, which reads 0 on every cache hit and so is vacuous on a
   * warm page.
   */
  encodedBodySize?: number;
  /** Whether this element is the page's current Largest-Contentful-Paint element. */
  isLcpCandidate?: boolean;
  /** The layout-shift entries that named this element as a moved source (`[]` = measured, none). */
  clsSources?: MediaLayoutShift[];
  /** The image slot this element fills, from `data-ui-bridge-image-slot`. §4.6 content. */
  slotId?: string;
  /** True when the element carries `data-ui-bridge-placeholder="true"` (a slot still showing its placeholder). */
  placeholder?: boolean;
  /** `srcset` attribute value. §4.6 content. */
  srcset?: string;
  /** `sizes` attribute value. */
  sizes?: string;
  /** `<source>` children of a `<picture>`. Their `srcset` is §4.6 content. */
  sources?: Array<{ srcset: string; media?: string; type?: string }>;
  /** SVG `viewBox` attribute. */
  svgViewBox?: string;
  /** Video playback state. `poster` is §4.6 content. */
  videoState?: {
    poster?: string;
    currentTime: number;
    duration: number;
    paused: boolean;
    muted: boolean;
  };
}

/** The {@link MediaFacts} fields a media observation can list in `coverage.unmeasured`. */
export type MediaFactsDimension = Exclude<
  keyof MediaFacts,
  'mediaType' | 'isDecorative' | 'renderedWidth' | 'renderedHeight'
>;

/**
 * Media metadata as every surface carries it: ONE observation per media row,
 * not one per field, so a find over 200 images ships 200 provenance blocks
 * rather than thousands. `measured` carries the {@link MediaFacts}; a field it
 * could not measure is listed in `provenance.coverage.unmeasured` with its
 * code (the row is then "degraded", which is legal); `unknown` means the
 * capture itself failed.
 */
export type MediaObservation = Observation<MediaFacts>;

// ============================================================================
// Effect — the safety annotation
// ============================================================================

/**
 * Whether an action or transition is read-only, mutating, or destructive.
 *
 * - `"read"`        — query/navigate/reveal; no persistent state change.
 * - `"write"`       — modifies persistent state but is reversible (or has an undo).
 * - `"destructive"` — irreversible state change (delete, send, charge, deploy).
 *
 * Drives counterfactual analysis and gates auto-regression generation —
 * **destructive actions are excluded from automatic walks.** That single job
 * is why the annotation exists, and why it must be *declarable*: see
 * {@link ComponentAction.effect}.
 *
 * ---
 *
 * **MOVED HERE 2026-08-22** (plan `2026-08-20-ui-bridge-action-declaration-shape`,
 * Phase 4). This union was declared in `react/ir-types.ts`, which is the wrong
 * layer now that `core`'s own action types carry it: `core` importing from
 * `react` would invert the layering, and inlining the literal union a second
 * time in `core` is precisely the drift that plan exists to fix.
 * `react/ir-types.ts` now re-exports this declaration, so the IR-facing name
 * and the action-facing name are the same type.
 *
 * **KEEP IN SYNC with `qontinui-schemas/ts/src/ui-bridge-ir/primitives.ts`
 * (`IREffect`).** That is the canonical publication of this vocabulary; this is
 * a deliberate type-only mirror, because `@qontinui/ui-bridge` must not take a
 * runtime dependency on `@qontinui/shared-types` (the standing policy stated at
 * `react/ir-types.ts:1-19`, which this move preserves — it relocates the mirror
 * one layer down, it does not remove it). If the vocabulary gains a member
 * there, add it here.
 */
export type IREffect = 'read' | 'write' | 'destructive';

/**
 * Standard actions available on elements
 */
export type StandardAction =
  | 'click'
  | 'hoverClick'
  | 'doubleClick'
  | 'rightClick'
  | 'middleClick'
  | 'type'
  | 'sendKeys'
  | 'clear'
  | 'select'
  | 'focus'
  | 'blur'
  | 'hover'
  | 'unhover'
  | 'scroll'
  | 'scrollIntoView'
  | 'check'
  | 'uncheck'
  | 'toggle'
  | 'setValue'
  | 'drag'
  | 'submit'
  | 'reset'
  | 'autocomplete'
  | 'setFiles';

/**
 * Second argument handed to every {@link ActionHandler} (plan
 * `2026-08-20-ui-bridge-action-declaration-shape`, Phase 3).
 *
 * This is the SDK's established shape for *accepting* a caller's cancellation
 * — the same `signal?: AbortSignal` option bag used by `ai/wait-for.ts`,
 * `ai/wait-for-element.ts`, `ai/network-probe.ts` and `vision/mutation.ts`.
 * It is deliberately NOT the `contracts/executor.ts` shape, which builds its
 * own `AbortController` for a fetch timeout and accepts nothing inbound.
 *
 * **Where the signal comes from.** The action executor
 * (`control/action-executor.ts` `executeComponentAction`) composes it from two
 * independent sources, because the invocation seam is reachable two ways:
 *
 * | Source | Reaches the seam via | Why both |
 * |---|---|---|
 * | An in-process caller's own signal | `executeComponentAction(id, request, { signal })` | A workflow engine / React caller already holds a controller; an `AbortSignal` cannot be JSON-serialized, so this arm is in-process only |
 * | A per-request timeout the executor owns | `ComponentActionRequest.timeoutMs` (wire field) | An HTTP/WebSocket caller has no way to hand over a live signal, so without this arm a hung action is uncancellable over the wire — i.e. exactly the population the feature exists for |
 *
 * Whichever fires first aborts the signal the handler sees.
 *
 * **Observing it is optional; abandonment is not.** A handler that ignores
 * `signal` is still abandoned by the executor, which races the handler promise
 * against the abort rather than trusting the handler to cooperate (see
 * `core/abortable.ts` `runAbortable`). Observing the signal is what lets a
 * handler release its own resources; ignoring it only means it keeps running
 * detached while the caller has already moved on.
 */
export interface ActionHandlerOptions {
  /**
   * Aborted when the caller cancels or the request's `timeoutMs` elapses.
   *
   * **Always supplied by the executor**, at every seam — a handler written the
   * idiomatic way this doc describes (`(params, { signal }) => …`) must never
   * see `undefined` here, or it throws `Cannot destructure property 'signal'
   * of 'undefined'` before running a line of its own. It stays optional only
   * so a handler may be invoked directly in a test, or by app code that has
   * nothing to cancel.
   *
   * One caveat, stated rather than papered over: an **element** custom action
   * (`RegisteredElement.customActions`, invoked through
   * `executeAction`/`performAction`) has no cancellation source at all —
   * `ControlActionRequest` carries no `timeoutMs` and the executor holds no
   * controller for it. Those seams supply an `inertAbortSignal()`: real, safe
   * to destructure and to add a listener to, but it will never fire. Component
   * actions get the real, composed signal.
   */
  signal?: AbortSignal;
}

/**
 * Handler for custom actions.
 *
 * Receives the invocation params and an {@link ActionHandlerOptions} bag
 * carrying the cancellation signal. Both are optional at the call site, so a
 * handler may declare either arity.
 */
export type ActionHandler<TParams = unknown, TResult = unknown> = (
  params?: TParams,
  options?: ActionHandlerOptions
) => TResult | Promise<TResult>;

/**
 * Custom action definition — an ELEMENT-level action
 * ({@link RegisteredElement.customActions}), as opposed to the component-level
 * {@link ComponentAction}.
 *
 * ---
 *
 * **`effect` is BACK — added 2026-09-11**, by plan
 * `2026-09-04-effect-calculus-joins-the-component-action-registry`,
 * Design decision 4 step 3.
 *
 * Phase 4 of `2026-08-20-ui-bridge-action-declaration-shape` originally put the
 * safety annotation here and then REMOVED it on 2026-08-23, because it was
 * dead: no projection emitted an element's custom actions as objects. Every one
 * emitted the *keys* only (`Object.keys(el.customActions)`), so a declared
 * `effect` reached no consumer, and an unreachable safety annotation fails
 * **open** — the author believes the delete button is marked and it gets walked
 * anyway.
 *
 * That removal note closed with the ordering it demanded: *"If element custom
 * actions ever need it, widen the wire projection FIRST and add the field
 * second."* **That ordering has now been honoured.** The canonical
 * `qontinui-types::ui_bridge::UIBridgeElement.custom_actions` was widened from
 * `Vec<String>` to `Vec<ElementActionInfo>` (qontinui-schemas #164, with a
 * transitional deserializer that still accepts a bare name as `{id}` so no
 * SDK/runner version pairing has a broken window), and **all six** wire
 * projections in this repo now emit {@link SerializedElementAction} objects:
 *
 * - `core/registry.ts` `serializeRegisteredElement`
 * - `server/handlers.ts` `getElements`
 * - `native/core/registry.ts` `getSnapshot`
 * - and the three twins in `@qontinui/ui-bridge-native`
 *   (`core/registry.ts` `getSnapshot`, `server/handlers.ts`
 *   `getElements` / `getElement`)
 *
 * So the field reaches a consumer, and the annotation can do its one job.
 *
 * **It is carried UNDEFAULTED.** An action that declares nothing serializes
 * with `effect` **absent**, never defaulted to `read` — see
 * `core/action-effect.ts` for why the verb map is applied at the CONSUMER and
 * never at the projection: *a default rendered as a declaration is a fail-open
 * lie on exactly the surface the annotation exists to protect.* Absent means
 * UNCLASSIFIED, not safe.
 *
 * Keep this in lockstep with the twin declaration in
 * `@qontinui/ui-bridge-native` `src/core/types.ts` — that package cannot import
 * from this one (optional peer), so the two are duplicated by construction and
 * both go stale the moment one moves.
 */
export interface CustomAction<TParams = unknown, TResult = unknown> {
  /** Action identifier */
  id: string;
  /** Human-readable label */
  label?: string;
  /** Description of what the action does */
  description?: string;
  /**
   * Safety class of this action — `read`, `write` or `destructive`.
   *
   * **A safety annotation, not a hint.** An autonomous walk MUST NOT fire an
   * action annotated `'destructive'`; that exclusion is the annotation's only
   * job. Author-declared, because only the app author knows that a particular
   * custom action writes raw bytes into a live shell.
   *
   * **Absent means UNCLASSIFIED, not safe.** Nothing defaults it on the way
   * out — the projections emit this value verbatim, so an un-annotated action
   * goes over the wire with `effect` missing rather than with a manufactured
   * `'read'`. Classify with the three-dimension test in served policy
   * `operating-rules` `what-makes-an-action-destructive`: can the information
   * be reconstructed, who owns the state, and would the loss be noticed.
   */
  effect?: IREffect;
  /**
   * JSON Schema for the action's params (plan
   * `2026-12-06-game-bridge-followups-scene-adapter`, Phase 3, D8).
   *
   * **Published and enforced.** The element wire projection
   * (`core/element-actions.ts`) emits it verbatim as
   * {@link SerializedElementAction.paramSchema}, so an agent reads it on the
   * element's row; every door that dispatches a custom action validates the
   * call against it first (`core/param-gate.ts`), in the process-wide mode
   * (`getDefaultParamValidationMode()`, `'warn'` by default).
   *
   * **Optional.** A DOM app registers custom actions without one, and an absent
   * schema stays absent on the wire — no `{}` is manufactured. The scene
   * adapter's `SceneEntityAction` makes it required for its own entities.
   */
  paramSchema?: Record<string, unknown>;
  /** Action handler function */
  handler: ActionHandler<TParams, TResult>;
}

/**
 * Live bounding box (viewport-relative, CSS pixels) for a registered element.
 *
 * Maintained by the `useUIElement` hook via `ResizeObserver` + scroll/resize
 * listeners — it's always fresh without a `getBoundingClientRect()` call at
 * snapshot time. Used by the runner's bbox-first click provider to skip VLM
 * pixel grounding for SDK-registered elements.
 */
export interface ElementBbox {
  /** Viewport-relative left edge in CSS pixels */
  x: number;
  /** Viewport-relative top edge in CSS pixels */
  y: number;
  /** Width in CSS pixels */
  width: number;
  /** Height in CSS pixels */
  height: number;
}

/**
 * One measurement of a geometry-backed element: an element with no DOM node
 * of its own (a 3D entity drawn in a WebGL canvas), whose rect and
 * visibility come from a reader instead of from a node.
 *
 * Passed to `registerElement(id, host, { geometry })` as the return value of
 * the `geometry` reader, which the registry calls at every snapshot and every
 * state read. The host node (the canvas) supplies nothing but the redaction
 * boundary the entity is drawn inside: no rect, no visibility, no identity.
 *
 * The fields keep their {@link ElementState} meaning.
 *
 * @example
 * ```ts
 * import type { GeometryReading } from '@qontinui/ui-bridge';
 *
 * const reading: GeometryReading = {
 *   rect: { x: 120, y: 80, width: 40, height: 30 },
 *   visible: false,
 *   inViewport: true,
 *   visibilityReason: 'occluded',
 *   occludedBy: 'occluder-wall',
 *   occludedPct: 100,
 * };
 * ```
 */
export interface GeometryReading {
  /**
   * The element's screen rect in CSS pixels, in viewport coordinates (the
   * space of `getBoundingClientRect`). `null` when it has none on screen (an
   * entity outside the camera frustum); its row then carries no `bbox`.
   */
  rect: { x: number; y: number; width: number; height: number } | null;
  /** Whether the element is visible. A `visibilityReason` forces `false`. */
  visible: boolean;
  /** Whether the element is within the viewport bounds. */
  inViewport: boolean;
  /** Why `visible` is false — see {@link ElementState.visibilityReason}. */
  visibilityReason?: ElementState['visibilityReason'];
  /** What covers the element — see {@link ElementState.occludedBy}. */
  occludedBy?: string;
  /** How much of the element is covered, 0-100 — see {@link ElementState.occludedPct}. */
  occludedPct?: number;
}

/**
 * The pointer verbs a geometry-backed element with a
 * {@link RegisteredElement.pointerTarget} reader dispatches on its host, at
 * the point the reader answers (plan
 * `2026-12-06-game-bridge-followups-scene-adapter` D4).
 */
export type GeometryPointerVerb =
  | 'click'
  | 'doubleClick'
  | 'rightClick'
  | 'middleClick'
  | 'hover'
  | 'hoverClick';

/**
 * What a geometry-backed element's pointer reader answers for one verb.
 *
 * - `ok: true`: dispatch at `(x, y)`, in CSS px from the HOST's border-box
 *   top-left (the origin of `params.position`). `detail` is the reader's own
 *   account of the point, returned to the caller as given. `beforeDispatch`,
 *   when given, is called by the door immediately before each dispatched
 *   event group of the verb (a hover's enter chain, a click's sequence), and
 *   only when something IS dispatched: the place for a side effect that must
 *   follow the dispatch, such as a scene asking for the frame after it. A
 *   read-only use of the reader (the `clickable` wait) never calls it. The
 *   groups are the hover's enter chain and each press and each release of a
 *   click (after any hold), so it may run several times for one verb. It can
 *   also run when the design inspector re-applies a borrowed hover hold, so
 *   it may outlive its scene: make it safe to call after the scene is gone.
 * - `ok: false`: nothing is dispatched; the action answers `success: false`
 *   with `code` hoisted to the response's `code` and `fields` beside it in
 *   `failureDetails.context`.
 *
 * @example
 * ```ts
 * import type { GeometryPointerTarget } from '@qontinui/ui-bridge';
 *
 * const hit: GeometryPointerTarget = { ok: true, x: 120, y: 65, detail: { sample: 'centre' } };
 * const miss: GeometryPointerTarget = {
 *   ok: false,
 *   code: 'entity_occluded',
 *   message: 'every candidate point is covered',
 *   fields: { by: 'occluder-wall' },
 * };
 * ```
 */
export type GeometryPointerTarget =
  | {
      ok: true;
      x: number;
      y: number;
      detail?: Record<string, unknown>;
      beforeDispatch?: () => void;
    }
  | { ok: false; code: string; message: string; fields?: Record<string, unknown> };

/**
 * A UI element registered with the bridge
 */
export interface RegisteredElement {
  /** Unique identifier for this element */
  id: string;
  /**
   * The DOM element reference. For a geometry-backed element (one carrying
   * {@link RegisteredElement.geometry}) this is the HOST node the element is
   * drawn inside — shared by every entity drawn there — and never the
   * element's own node: read the element's rect, state and identity through
   * the registry, never off this node. An inline `<svg>` (or any SVG node) is
   * registered as itself, so the type admits `SVGElement`.
   */
  element: HTMLElement | SVGElement;
  /**
   * The reader of a geometry-backed element (see {@link GeometryReading}):
   * present only for an element with no DOM node of its own. The registry
   * reads it at every snapshot and every state read; its rect and visibility
   * replace every measurement of {@link RegisteredElement.element}.
   */
  geometry?: () => GeometryReading;
  /**
   * The pointer reader of a geometry-backed element: where on its host a
   * pointer verb ({@link GeometryPointerVerb}) lands, or why it cannot. Present
   * only beside {@link RegisteredElement.geometry}. With it, the six pointer
   * verbs dispatch on the host canvas at the point it answers; without it they
   * are the element-kind refusal. Called once per dispatched verb, immediately
   * before the dispatch, and also by read-only checks that dispatch nothing
   * (the `clickable` wait), so it must have no side effects of its own: one
   * that belongs to the dispatch goes in the answer's `beforeDispatch`.
   */
  pointerTarget?: (verb: GeometryPointerVerb) => GeometryPointerTarget;
  /**
   * What a geometry-backed element is in its app's domain (`plot`,
   * `building`, …), as registered. Stored RAW: it is §4.6 content-bearing and
   * scrubbed by the host's verdict wherever it leaves the registry, exactly as
   * {@link RegisteredElement.label} is. Absent on every DOM row.
   */
  entityKind?: string;
  /** Type of UI element */
  type: ElementType;
  /** Human-readable label */
  label?: string;
  /**
   * Available standard actions for this element. On a registry row whose
   * actions were not declared, this is an accessor that re-infers the list
   * from the live node on EVERY read and returns a new array each time, so
   * never compare it by reference or mutate it in place; assigning it declares
   * a list.
   */
  actions: StandardAction[];
  /** Custom actions specific to this element */
  customActions?: Record<string, CustomAction>;
  /** Function to get the current state */
  getState: () => ElementState;
  /** Function to get the element identifier */
  getIdentifier: () => ElementIdentifier;
  /** Timestamp when the element was registered */
  registeredAt: number;
  /** Whether this element is currently mounted */
  mounted: boolean;

  /**
   * Live viewport-relative bounding box in CSS pixels. Maintained by
   * `useUIElement` via ResizeObserver + scroll/resize listeners so snapshots
   * can expose it without recomputing layout. Undefined if the element is not
   * DOM-attached yet or the hook couldn't resolve a node.
   */
  bbox?: ElementBbox;
  /**
   * Live visibility signal (`bbox.width > 0 && bbox.height > 0`). Undefined
   * when `bbox` is undefined. A "rendered" hint only — it does not include
   * the hit-test/occlusion checks that `getState().visible` performs.
   */
  visible?: boolean;

  // Category
  /** Whether this is an interactive element, static content, or media */
  category?: 'interactive' | 'content' | 'media';
  /** Metadata for content elements */
  contentMetadata?: ContentMetadata;
  /**
   * The RAW media observation (in-process only). Every wire projection
   * scrubs it with `scrubMediaMetadata` against the element's verdict.
   */
  mediaMetadata?: MediaObservation;
  /**
   * Re-capture {@link RegisteredElement.mediaMetadata} from the live element
   * now, store it, and return it. Present on media elements registered with a
   * refresh callback (every auto-discovered one). A function, so it never
   * reaches a wire projection.
   */
  refreshMediaMetadata?: () => MediaObservation;
  /**
   * Normalized text content of a content element (whitespace collapsed,
   * trimmed). Populated by the auto-register scanner for plain content
   * elements tagged with `data-ui-bridge-content` AND for elements found via
   * the heading/paragraph/table-cell content-discovery path (B1 —
   * manual-test remediation 2026-05-10). Lets snapshots expose the full text
   * of a heading without relying on the 50-char `label` truncation. Absent
   * for interactive elements; live DOM text is still exposed via
   * `state.textContent`.
   */
  content?: string;
  /**
   * ARIA role / semantic role of a content element, populated from
   * `data-ui-bridge-role` on the element (falls back to `role` attribute).
   * Lets callers filter semantic content by role (e.g. `role: "article"`,
   * `role: "listitem"`, `role: "status"`) without DOM traversal.
   */
  role?: string;

  // AI-Native metadata
  /** Alternative names for natural language matching */
  aliases?: string[];
  /** Human-readable description for AI agents */
  description?: string;
  /** Semantic type (more descriptive than ElementType) */
  semanticType?: string;
  /** Purpose of the element */
  purpose?: string;

  /**
   * ID of a `useUIComponent` that owns/renders this element. Set automatically
   * when the element is registered inside a `<UIBridgeComponentScope>`, so
   * snapshot consumers can discover that higher-level actions exist (e.g.
   * `POST /control/component/<ownedByComponent>/action/load-profile`) rather
   * than driving the flow through raw element clicks.
   */
  ownedByComponent?: string;
  /**
   * How this element entered the registry.
   *
   * - `'hook'`  — registered explicitly via `useUIElement` / `useUIComponent`
   *   (i.e. a developer wired it up).
   * - `'auto'`  — registered by the DOM walker in `useAutoRegister` based on
   *   tag/role selectors. Downstream consumers (snapshot filters, spec
   *   emitters, test tooling) can use this to skip or prioritize
   *   developer-instrumented elements.
   *
   * Defaults to `'hook'` when not specified so programmatic callers that
   * preceded this field behave as before.
   */
  origin?: 'hook' | 'auto';

  // ------------------------------------------------------------------
  // Structured disambiguation metadata (all optional).
  //
  // Consumers set these on `useUIElement` so NL queries like "the red Save
  // button at the bottom right" or "the destructive Confirm" can be ranked
  // without pixel-grounding via a VLM. They are open-ended strings so design
  // systems can use their own tokens; see the SDK docs for common values.
  // Snapshots pass them through verbatim.
  // ------------------------------------------------------------------
  /**
   * Semantic role / intent. Common values: `"primary"`, `"secondary"`,
   * `"destructive"`, `"ghost"`, `"link"`, `"success"`, `"warning"`.
   * Open-ended — consumers may use their own design-system tokens.
   */
  variant?: string;
  /**
   * Positional hint for disambiguation. Common values: `"top"`, `"bottom"`,
   * `"left"`, `"right"`, `"top-left"`, `"top-right"`, `"bottom-left"`,
   * `"bottom-right"`, `"center"`. Open-ended string.
   */
  position?: string;
  /**
   * Dominant color hint as seen by the user. Accepts CSS color names
   * (`"red"`, `"blue"`), hex (`"#ef4444"`), or design-token aliases
   * (`"accent"`, `"danger"`). Open-ended string.
   */
  color?: string;
  /**
   * Hierarchical semantic path, e.g.
   * `"settings-modal > theme-section > accent-color"`. Helps rank
   * "the Save button" when multiple forms each have one. Open-ended string.
   */
  contextPath?: string;

  /**
   * Element ids (or simple `*` glob patterns) that this control unhides /
   * reveals when activated (Phase 3.2, plan 2026-05-03).
   *
   * Example: a "Browse sessions" sidebar toggle might declare
   * `reveals: ["session-card-*", "promote-to-worktree-*"]` so callers can
   * answer "which control unhides element X" via
   * `GET /control/elements?revealsAny=<id-or-glob>` without grepping source.
   *
   * Each entry is matched literally or as a `*`-wildcard glob. The
   * `revealsAny` query supports both directions — the query value can be a
   * concrete id matched against a glob entry, or a glob matched against
   * concrete entries.
   */
  reveals?: string[];

  /**
   * The page route this element was registered under.
   *
   * Captured at `registerElement` time from `window.location.pathname` when
   * not provided explicitly. Used to group elements by page in snapshot
   * registration metadata so callers can confirm a tab switch actually
   * re-registered the target page's elements. Undefined in non-DOM
   * environments (SSR, tests without jsdom).
   */
  route?: string;

  /**
   * The window this element is registered under (multi-window hosts only).
   *
   * Default/sole window is `"main"`; the registry stores default-window
   * elements with this field left `undefined` so single-window snapshots
   * stay byte-identical to the pre-window-aware shape. A non-default value
   * is the real Tauri webview label (`getCurrentWindow().label`) supplied
   * via `useUIElement({ windowLabel })` or the `UIBridgeWindowProvider`
   * context. Used to scope UI Bridge request targeting and the per-window
   * registration view (`registration.byRoutePerWindow`). See plan
   * `2026-06-03-runner-popout-terminal-windows.md` Phase 0.
   */
  windowLabel?: string;

  /**
   * Action-driven cached state overlays.
   *
   * After a mutation action (`type`, `clear`, `setValue`, `check`, `uncheck`,
   * `toggle`, `select`, `sendKeys`, `focus`, `blur`) executes, the action
   * executor pushes the freshly-computed `ElementState` here via
   * `registry.refreshElement(id, state)`. The element's `getState()` overlays
   * these fields on top of the live DOM read so subsequent
   * `/control/element/:id` and `/control/snapshot` calls reflect the action
   * outcome even when the registered DOM node has been detached/re-rendered
   * by React between the action and the read.
   *
   * Cleared on re-registration (the new entry starts with no overrides).
   */
  cachedStateOverrides?: Partial<ElementState>;
}

// ============================================================================
// Component Types
// ============================================================================

/**
 * Generic state getter function
 */
export type StateGetter<T = unknown> = () => T;

/**
 * Component action definition — an agent-callable tool declared by the page.
 *
 * ## Relationship to WebMCP's `ModelContextTool` (Phase 5)
 *
 * This shape is a deliberate **strict superset** of the `ModelContextTool`
 * dictionary from the Web ML CG's WebMCP draft, so that a Qontinui app can
 * later project the same handlers through `document.modelContext` via a thin
 * adapter. The correspondence is mechanical:
 *
 * | `ModelContextTool` | here | note |
 * |---|---|---|
 * | `name` (required) | {@link ComponentAction.id} | identifier within the component |
 * | `title` | {@link ComponentAction.label} | human-readable |
 * | `description` (required) | {@link ComponentAction.description} | optional here |
 * | `inputSchema` | {@link ComponentAction.paramSchema} | validated — see `core/param-schema.ts` |
 * | `execute` (required) | {@link ComponentAction.handler} | plus an `AbortSignal`, as WebMCP threads into `execute` |
 * | `annotations.readOnlyHint` | {@link ComponentAction.effect} | **NOT adopted as a boolean** — see below |
 *
 * Qontinui extensions with no `ModelContextTool` counterpart: `path` and
 * `actionInvocationPath` on the serialized form (server-annotated invocation
 * routes — WebMCP has no out-of-process call surface, which is the whole
 * reason UI Bridge does).
 *
 * **`effect` deliberately does NOT mirror `annotations.readOnlyHint`.** That
 * is a boolean; this is the tri-state `read | write | destructive` already
 * defined by the IR ({@link IREffect}), and the third state is the one that
 * carries the safety semantics — `readOnlyHint: false` cannot distinguish
 * "edits a field" from "deletes the account". An adapter projecting outward
 * maps `effect === 'read'` to `readOnlyHint: true` and everything else to
 * `false`, which is lossy in the outward direction only.
 *
 * **This is a vocabulary alignment, NOT a dependency.** WebMCP is a CG draft
 * (`repo-type: cg-report`), Chromium/Edge origin-trial only, Mozilla
 * `neutral`, **WebKit `oppose`**; its stated non-goals exclude headless and
 * fully autonomous operation — which is how Qontinui runs — and it defines no
 * inspection surface at all. It is also absent from UI Bridge's Tauri IPC
 * channel, half of the dual-channel design. Nothing here imports or requires
 * it; if WebMCP is abandoned, nothing in this file needs reverting.
 *
 * No `toolchange`-equivalent invalidation event is provided: no consumer needs
 * one yet, and building it speculatively would add a second registry-change
 * notification beside the existing snapshot/observer paths.
 */
export interface ComponentAction<TParams = unknown, TResult = unknown> {
  /** Action identifier */
  id: string;
  /** Human-readable label */
  label?: string;
  /** Description of what the action does */
  description?: string;
  /** Parameter schema (for documentation/validation) */
  paramSchema?: Record<string, unknown>;
  /**
   * Safety annotation — **the per-registration override** (plan
   * `2026-08-20-ui-bridge-action-declaration-shape`, Phase 4).
   *
   * **Precedence: this field wins; the verb map is only the default.**
   * `resolveActionEffect()` (`core/action-effect.ts`) reads
   * `action.effect ?? STANDARD_ACTION_EFFECTS[action.id]`, so an explicit
   * value here beats whatever the static verb map would have said, and the
   * map only applies at all when `id` happens to be one of the 22
   * {@link StandardAction} verbs.
   *
   * **Why an override exists at all.** The annotation has exactly one job:
   * exclude destructive actions from automatic walks. A static `click →
   * write` map is wrong *precisely on the delete button* — i.e. guaranteed
   * wrong in the single case the feature exists to protect — and it fails
   * OPEN, so an unmarked destructive action gets walked. An override an
   * author can get wrong fails in both directions and is auditable; a default
   * that cannot be corrected fails silently in the dangerous one. This also
   * matches the IR, where `effect` is already an optional per-transition
   * override (`qontinui-schemas/ts/src/ui-bridge-ir/transition.ts`) rather
   * than a derived value.
   *
   * **No verb ever defaults to `'destructive'`**, by construction:
   * destructiveness is not knowable from a verb, only from what the control
   * does. Declaring it here is the only way it can ever be true.
   *
   * Serialized on the `/control/component*` responses AND in the
   * `BridgeSnapshot` projection — see {@link SerializedComponentAction}.
   */
  effect?: IREffect;
  /**
   * D3 effect-calculus signature — what invoking this action **predicts** will
   * change (Phase 5 of plan
   * `2026-09-04-effect-calculus-joins-the-component-action-registry`).
   *
   * **This is the fine calculus; `effect` above is the coarse one.** `effect`
   * is a three-value safety label an autonomous walker reads to decide whether
   * to press the button at all. This is the machinery that presses it and then
   * checks whether what the author said would happen actually happened: the
   * executor captures a pre-snapshot, runs the handler, awaits the settle
   * window, captures a post-snapshot, and classifies the observed delta
   * against {@link EffectSignature.predicts} into one of the five
   * {@link ../control/effect-types#EffectOutcome}s, returned on
   * `ComponentActionResponse.effectVerification`.
   *
   * **Runtime-only — never serialized, exactly like `handler`.** It holds a
   * function (`predicts`), so `JSON.stringify` drops it from every response
   * body, and it is deliberately absent from
   * {@link SerializedComponentAction}. A signature is a *local* prediction
   * engine, not a wire fact; the wire fact it produces is the verification
   * outcome. `core/component-action-signature.phase5.test.ts` pins the
   * projected key set so a future widening has to be deliberate.
   *
   * **Declaring one opts this action into verification** without a
   * server-wide switch — see `executeComponentAction`. Leave it undefined and
   * the resolver falls back to an inferred signature when the inference table
   * has one for this component action, and to `undefined` (no verification,
   * no fabricated prediction) when it does not.
   *
   * `id` may be omitted; the resolver stamps `` `${componentId}.${actionId}` ``
   * so the signature can be named downstream.
   */
  signature?: EffectSignature;
  /** Action handler function */
  handler: ActionHandler<TParams, TResult>;
}

/**
 * Wire-serializable subset of a {@link ComponentAction} — a superset of the
 * canonical `qontinui-types::ui_bridge::ComponentActionInfo` shape.
 *
 * **Two fields are runtime-only: `handler` and `signature`.** Both hold
 * functions (`handler` itself; `signature.predicts`), so `JSON.stringify`
 * drops them from every response body, and both are deliberately absent from
 * this type. Phase 5 of plan
 * `2026-09-04-effect-calculus-joins-the-component-action-registry` added
 * `signature` and kept it off the wire on purpose: an effect signature is a
 * local prediction engine, and what a consumer needs over the wire is the
 * outcome it produced (`ComponentActionResponse.effectVerification`), not the
 * closure that produced it. The comment this replaces said `handler` was the
 * only one.
 *
 * **`paramSchema` IS serialized** — it is not runtime-only. The
 * `/control/components` and `/control/component/:id` handlers spread the whole
 * registered action (`server/handlers.ts` `annotateComponentWithInvocationPaths`),
 * so the schema reaches the wire verbatim, and four qontinui-runner consumers
 * read it off the wire today (`workflow_generation/wrapper_manifest.rs`,
 * `commands/command_interpreter.rs`, `bin/wrappers_mcp.rs`). The comment this
 * replaces claimed it was "never serialized", which was false.
 *
 * The optional fields are optional because two projections share this type:
 * the `/control/component*` routes emit `paramSchema` and `path`, while the
 * narrower `BridgeSnapshot` projection (`core/registry.ts`
 * `serializeRegisteredComponent`) picks `{ id, label, description }` — plus,
 * since Phase 4, `effect`. `effect` is the one added field that BOTH
 * projections carry; the reason is on the field itself.
 */
/**
 * An element's custom action as it appears ON THE WIRE — the element-level twin
 * of {@link SerializedComponentAction}.
 *
 * Mirrors the canonical `qontinui-types::ui_bridge::ElementActionInfo`
 * (`qontinui-schemas/rust/src/ui_bridge.rs`), which `UIBridgeElement.custom_actions`
 * carries as `Option<Vec<ElementActionInfo>>`. Before plan
 * `2026-09-04-effect-calculus-joins-the-component-action-registry` Design
 * decision 4, both sides were a list of bare NAMES, which is why
 * {@link CustomAction} could not carry a safety class at all — see that type's
 * doc block for the ordering that had to be honoured first.
 *
 * **`id` is the REGISTRY KEY, not `CustomAction.id`.** The executor dispatches
 * by key (`owner.customActions[action]` in `control/action-executor.ts`), so the
 * key is the name a caller must send. The two are the same string for every
 * in-tree registration, but where an author lets them diverge, the key is the
 * invocable one and the projections emit it — a wire `id` a caller could not
 * invoke would be worse than useless.
 *
 * The canonical Rust struct also carries `param_schema`. Since plan
 * `2026-12-06-game-bridge-followups-scene-adapter` Phase 3 it is populated:
 * {@link CustomAction.paramSchema} is emitted verbatim when the action declares
 * one, and stays absent when it does not.
 */
export interface SerializedElementAction {
  /**
   * The invocable action name — the key under which this action is registered
   * in `RegisteredElement.customActions`.
   */
  id: string;
  /** Human-readable label, echoed verbatim from the registration. */
  label?: string;
  /** Description of what the action does, echoed verbatim. */
  description?: string;
  /**
   * The action's JSON Schema for its params, echoed verbatim from
   * {@link CustomAction.paramSchema}. Absent when the action declared none —
   * never manufactured as `{}`. Every door validates a call against it before
   * the handler runs (`core/param-gate.ts`).
   */
  paramSchema?: Record<string, unknown>;
  /**
   * Safety annotation, echoed verbatim from the registration.
   *
   * **Undefaulted, deliberately.** `undefined` here means *nobody classified
   * this action*, and it must not be read as `'read'`. The projections never
   * call `resolveActionEffect` on the way out, for the reason
   * `core/action-effect.ts` states at length: a default rendered as a
   * declaration is a fail-open lie on exactly the surface the annotation exists
   * to protect. A consumer that wants the default can apply the verb map
   * itself, and then it *knows* it is defaulting.
   *
   * `JSON.stringify` drops undefined keys, so an app that annotates nothing
   * emits `[{"id":"sendKeys"}]` — one key, exactly the information the old
   * bare-name projection carried.
   */
  effect?: IREffect;
}

export interface SerializedComponentAction {
  /** Action identifier */
  id: string;
  /** Human-readable label */
  label?: string;
  /** Description of what the action does */
  description?: string;
  /**
   * Parameter schema, echoed verbatim from the registration. Emitted on the
   * `/control/components` and `/control/component/:id` responses; absent from
   * the `BridgeSnapshot` component projection.
   */
  paramSchema?: Record<string, unknown>;
  /**
   * Concrete URL for invoking this one action, added by
   * `annotateComponentWithInvocationPaths` (`server/handlers.ts`). Emitted on
   * the `/control/components` and `/control/component/:id` responses only.
   */
  path?: string;
  /**
   * Safety annotation, echoed verbatim from the registration (Phase 4).
   *
   * **Emitted by BOTH projections**, unlike `paramSchema`/`path`. The narrow
   * `serializeRegisteredComponent` projection carries it too, deliberately:
   * `BridgeSnapshot` / `/control/snapshot` / the relay's `getControlSnapshot`
   * are the surfaces an autonomous walker actually reads, and the walk is the
   * one consumer this annotation exists for. Absent there, a `'destructive'`
   * declaration could not do its job on the surface that matters most — it
   * would fail open, which is the failure mode the per-registration override
   * was chosen to close.
   *
   * Still `undefined` for every action that declares nothing (component action
   * ids are free-form, so the verb map usually does not apply), and
   * `JSON.stringify` drops undefined keys — so a snapshot from an
   * un-annotated app stays byte-identical to before Phase 4, and the widening
   * is opt-in per action.
   *
   * Mirrors `param_schema`/`path` in the canonical
   * `qontinui-types::ui_bridge::ComponentActionInfo`, whose `effect` field is
   * `Option<_>` + `skip_serializing_if` for the same reason.
   */
  effect?: IREffect;
}

/**
 * A component registered with the bridge (higher-level than elements)
 */
export interface RegisteredComponent {
  /** Unique identifier for this component */
  id: string;
  /** Human-readable name */
  name: string;
  /** Description of the component's purpose */
  description?: string;
  /** Available actions on this component */
  actions: ComponentAction[];
  /** Child element IDs owned by this component */
  elementIds?: string[];
  /** Timestamp when the component was registered */
  registeredAt: number;
  /** Whether this component is currently mounted */
  mounted: boolean;
  /** State getter function */
  getState?: StateGetter<Record<string, unknown>>;
  /** Computed properties getter function */
  getComputed?: () => Record<string, unknown>;
  /**
   * Discoverability scope (Phase 3.1, plan 2026-05-03).
   *
   * - `'route'` (or undefined — the default): the component only shows up in
   *   listings while the page that mounted it is active. Mirrors today's
   *   behavior: components mount/unmount with route changes.
   * - `'global'`: the component is intended to be available regardless of the
   *   current route (e.g. a permanent search overlay or app-shell control).
   *
   * This field is currently a discoverability annotation only — listings echo
   * it through to clients so they can distinguish intent without driving the
   * runtime mount lifecycle. Future work may use it to alter mount semantics.
   */
  scope?: 'global' | 'route';
}

// ============================================================================
// Workflow Types
// ============================================================================

/**
 * Workflow step types
 */
export type WorkflowStepType =
  | 'element-action'
  | 'component-action'
  | 'wait'
  | 'assert'
  | 'navigate'
  | 'branch'
  | 'loop'
  | 'extract'
  | 'log'
  | 'custom';

/**
 * Branch condition for conditional workflow execution
 */
export interface BranchCondition {
  /** State IDs that must be active */
  activeStates?: string[];
  /** State IDs that must be inactive */
  inactiveStates?: string[];
  /** Element ID to check state of */
  elementId?: string;
  /** Expected element state */
  elementState?: Partial<ElementState>;
  /** Custom condition function */
  condition?: () => boolean | Promise<boolean>;
}

/**
 * Loop configuration for repeated workflow steps
 */
export interface LoopConfig {
  /** Maximum number of iterations */
  maxIterations?: number;
  /** Continue while these states are active */
  whileStatesActive?: string[];
  /** Continue while these states are inactive */
  whileStatesInactive?: string[];
  /** Custom continue condition */
  whileCondition?: () => boolean | Promise<boolean>;
  /** Delay between iterations in ms */
  delayMs?: number;
}

/**
 * Extract configuration for data extraction
 */
export interface ExtractConfig {
  /** Element ID to extract from */
  elementId: string;
  /** Property to extract (value, textContent, innerHTML, attribute) */
  property: 'value' | 'textContent' | 'innerHTML' | 'attribute' | 'state';
  /** Attribute name (if property is 'attribute') */
  attributeName?: string;
  /** Variable name to store extracted value */
  variableName: string;
  /** Optional transformation function */
  transform?: (value: unknown) => unknown;
}

/**
 * Log configuration for debugging
 */
export interface LogConfig {
  /** Log level */
  level: 'debug' | 'info' | 'warn' | 'error';
  /** Message to log */
  message: string;
  /** Additional data to include */
  data?: Record<string, unknown>;
  /** Include current active states */
  includeStates?: boolean;
  /** Include element state */
  elementId?: string;
}

/**
 * Workflow step definition
 */
export interface WorkflowStep {
  /** Step identifier */
  id: string;
  /** Type of step */
  type: WorkflowStepType;
  /** Target element or component ID */
  target?: string;
  /** Action to execute */
  action?: string;
  /** Action parameters */
  params?: Record<string, unknown>;
  /** Wait conditions */
  waitOptions?: WaitOptions;
  /** Expected state for assertions */
  expectedState?: Partial<ElementState>;
  /** Custom step handler */
  handler?: () => unknown | Promise<unknown>;
  /** Target states for navigation (type: 'navigate') */
  targetStates?: string[];
  /** Branch condition (type: 'branch') */
  branchCondition?: BranchCondition;
  /** Steps to execute if branch condition is true */
  thenSteps?: WorkflowStep[];
  /** Steps to execute if branch condition is false */
  elseSteps?: WorkflowStep[];
  /** Loop configuration (type: 'loop') */
  loopConfig?: LoopConfig;
  /** Steps to execute in loop */
  loopSteps?: WorkflowStep[];
  /** Extract configuration (type: 'extract') */
  extractConfig?: ExtractConfig;
  /** Log configuration (type: 'log') */
  logConfig?: LogConfig;
}

/**
 * Extended workflow step with additional branch/loop/extract support
 */
export interface ExtendedWorkflowStep extends WorkflowStep {
  /** Branch condition (type: 'branch') */
  branchCondition?: BranchCondition;
  /** Steps to execute if branch condition is true */
  thenSteps?: ExtendedWorkflowStep[];
  /** Steps to execute if branch condition is false */
  elseSteps?: ExtendedWorkflowStep[];
  /** Loop configuration (type: 'loop') */
  loopConfig?: LoopConfig;
  /** Steps to execute in loop */
  loopSteps?: ExtendedWorkflowStep[];
  /** Extract configuration (type: 'extract') */
  extractConfig?: ExtractConfig;
  /** Log configuration (type: 'log') */
  logConfig?: LogConfig;
}

/**
 * Workflow definition
 */
export interface Workflow {
  /** Unique identifier */
  id: string;
  /** Human-readable name */
  name: string;
  /** Description of what the workflow does */
  description?: string;
  /** Steps to execute */
  steps: WorkflowStep[];
  /** Default parameters for the workflow */
  defaultParams?: Record<string, unknown>;
}

/**
 * Wait options for actions
 */
export interface WaitOptions {
  /**
   * Wait for element to be visible. In an element action's `waitOptions` it
   * means "the action would accept it and nothing covers it": rendered for the
   * action (an off-screen or `opacity: 0` target passes) and not
   * `visibilityReason: 'occluded'`. In `waitFor` it is the strict
   * `ElementState.visible`; an action asks for that as `state: { visible: true }`.
   */
  visible?: boolean;
  /** Wait for element to be enabled */
  enabled?: boolean;
  /** Wait for element to have focus */
  focused?: boolean;
  /** Wait for element state to match */
  state?: Partial<ElementState>;
  /** Timeout in milliseconds */
  timeout?: number;
  /** Polling interval in milliseconds */
  interval?: number;
}

/**
 * Action request sent to the control API
 */
export interface ActionRequest {
  /** Action to execute */
  action: StandardAction | string;
  /**
   * Action parameters. Each verb reads its own; a custom action's handler
   * receives the whole object.
   */
  params?: {
    /**
     * `'programmatic'` dispatches a click-like action even when its target is
     * covered by another element, and its `waitOptions` do not wait for the
     * cover to go. The default refuses it as `UB-ELEM-BLOCKED`,
     * because no user could have made that press; a programmatic dispatch is
     * scripted state, not evidence of what a user can do.
     */
    dispatchMode?: 'programmatic';
    /** Text to type */
    text?: string;
    /** Value to select */
    value?: string;
    /**
     * The point a pointer verb aims at, in CSS px from the element's border-box
     * top-left (`{ x: 0, y: 0 }` is its top-left corner); the element's centre
     * when unset, and an axis that is not a finite number falls back to the
     * centre on its own. Every event the verb dispatches is at that one client
     * point, so a canvas that hit-tests the event's own point (React Three
     * Fiber raycasts from `offsetX` / `offsetY`) is hit where it was aimed. The
     * events are dispatched on the element, not on whatever lies at the point:
     * the point is neither hit-tested nor clamped to the element's box.
     *
     * Read by every pointer verb (`control/pointer-input.ts`):
     * - `click`: per click, `pointerdown`, `mousedown`, `pointerup`, `mouseup`,
     *   then a dispatched, bubbling `click`.
     * - `doubleClick`: two clicks (`detail` 1, then 2), then `dblclick`.
     * - `rightClick`: the secondary button's press and release, then
     *   `contextmenu`.
     * - `middleClick`: the auxiliary button's press and release, then
     *   `auxclick`.
     * - `hover`: the enter events (`pointerover`, `mouseover`, `pointerenter`,
     *   `mouseenter`), then `pointermove` and `mousemove`.
     * - `hoverClick`: the hover, then the click, at the same point.
     *
     * Every pointer event carries `pointerId` 1, and `buttons` is 0 from the
     * release on. On a `<details>` the click lands on its `<summary>`, and the
     * point is measured from the `<summary>`. `drag` reads `sourceOffset` /
     * `targetOffset` instead, measured from the same origin.
     *
     * `scroll` reads `position` too, with an unrelated meaning: over the HTTP
     * executor (`DefaultActionExecutor.performScroll`) it is an ABSOLUTE
     * scroll target, `scrollTo({ left: x, top: y })` on the nearest scroll
     * container (the element itself included), in that container's scroll
     * coordinates, not an offset from the element's top-left and not an aim
     * point. It wins over `deltaX` / `deltaY` and `direction` / `amount`, and
     * yields to `toElement`. The React relay's `scroll` does not read it.
     */
    position?: { x: number; y: number };
    /**
     * How many primary clicks `click` and `hoverClick` dispatch at `position`:
     * a whole number from 1 to 10 (rounded, and a larger value is held to 10;
     * absent, below 1 or not a finite number, 1). Each click is a press and a
     * release, `detail` counts them 1..n, and a `dblclick` follows the second.
     * With `holdDuration`, the action's total hold is bounded (see there).
     * `doubleClick` always clicks twice; `rightClick`, `middleClick` and
     * `hover` do not read it.
     */
    clickCount?: number;
    /**
     * How long, in ms, each primary click holds the button between its press
     * (`pointerdown`, `mousedown`) and its release (`pointerup`, `mouseup`,
     * `click`): rounded, at most 10000; absent, 0, negative or not a finite
     * number, no hold. Read by `click`, `doubleClick` and `hoverClick`, for
     * every click; `rightClick`, `middleClick` and `hover` do not read it. Not
     * the hover's `holdMs`, which is how long a forced hover stays held.
     *
     * The whole action holds at most 10000 ms in total: with `clickCount` n,
     * each press holds at most `floor(10000 / n)` ms (so 10 clicks hold at
     * most 1000 ms each, not 10000).
     */
    holdDuration?: number;
    /** Scroll offset. Not a click point: no pointer verb reads it (they read `position`). */
    offset?: { x: number; y: number };
    /**
     * Modifier keys held for the action. Read by every pointer verb (`click`,
     * `doubleClick`, `rightClick`, `middleClick`, `hover`, `hoverClick`) and by
     * `drag`: `ctrlKey`, `shiftKey`, `altKey` and `metaKey` are set on every
     * pointer and mouse event it dispatches (on `drag`, also on the HTML5
     * `dragstart`/`dragover`/`drop`/`dragend` that `html5` adds), and a flag
     * not named, or not exactly `true`, is false.
     */
    modifiers?: KeyModifiers;
    /** Additional custom parameters */
    [key: string]: unknown;
  };
  /**
   * Wait options before executing. `null` reads as absent, as the runner's
   * control route sends `"waitOptions": null` for an action without a wait.
   */
  waitOptions?: WaitOptions | null;
}

/**
 * The mechanism an action ran through:
 *
 * - `pointer-sequence`: the pointer, mouse and click events a press sends;
 * - `key-sequence`: key events to a target that reads them itself (a terminal,
 *   a code editor, a canvas);
 * - `programmatic-state`: a value, state, focus or scroll position written by
 *   script;
 * - `handler-invoke`: a registered handler called directly;
 * - `emulated-hover`: the CSS `:hover` state forced by script.
 *
 * A composite takes the class of its least user-equivalent step.
 */
export type ActuationPath =
  | 'pointer-sequence'
  | 'key-sequence'
  | 'programmatic-state'
  | 'handler-invoke'
  | 'emulated-hover';

/**
 * How an action was actuated, and whether a user's own input could have done
 * the same. Every activation is dispatched by script: `userEquivalent` is
 * evidence about the path taken, not a claim that a user acted.
 */
export interface ActionActuation {
  path: ActuationPath;
  /**
   * A `pointer-sequence` on a target measured `reachable`, or a `key-sequence`
   * whose target held focus; `false` for every other path, for a reachability
   * that is unknown, and under `params.dispatchMode: 'programmatic'`.
   */
  userEquivalent: boolean;
  /**
   * Whether a user's pointer could reach the target, measured immediately
   * before the dispatch. `unknown` is never a pass: its `detail` names what
   * could not be judged, and the points that could not be judged beside a
   * measured verdict are in `provenance.coverage.unmeasured`.
   */
  reachability: Observation<'reachable' | 'blocked' | 'off-screen' | 'clipped'>;
  /** With a measured `blocked`: the element covering most of the target. */
  occludedBy?: string;
}

/**
 * Response from an action execution
 */
export interface ActionResponse {
  /** Whether the action succeeded */
  success: boolean;
  /** Element state after the action */
  elementState?: ElementState;
  /** Result of the action (for custom actions) */
  result?: unknown;
  /** Error message if failed (human-readable, dual-audience — plan goal #3) */
  error?: string;
  /**
   * Structured failure details. Populated on every sync `success: false`
   * path (plan Phase 3 — required on failure; optional at the type level
   * only because successful responses omit it). `errorCode` is a canonical
   * `UiBridgeErrorCode`; `suggestedActions` is `RecoverySuggestion[]` (D6),
   * context-rendered from the catalog `recoveryTemplate`.
   */
  failureDetails?: ActionFailureDetails;
  /**
   * Handler-domain failure code, propagated **verbatim** from a custom-action
   * handler that threw a typed error (`Object.assign(err, { code })`).
   *
   * This is NOT a `UiBridgeErrorCode` and does not replace one — the canonical
   * SDK taxonomy stays in `failureDetails.errorCode` (a handler throw is still
   * `UB-ACTION-FAILED`). This field carries the *handler's own* vocabulary,
   * which the SDK has no catalog for and must not translate: e.g. the runner's
   * terminal write paths throw `TERMINAL_EXITED` / `TERMINAL_WRITE_FAILED`,
   * and a caller has to be able to tell "the PTY is dead, restart it" from
   * "the action failed" without string-matching `error`.
   *
   * Any other own enumerable properties the handler attached to the error
   * (`terminalId`, `exitCode`, …) are preserved alongside it in
   * `failureDetails.context` rather than hoisted here, so handler-authored
   * field names can never collide with this response's own fields.
   *
   * Absent for untyped errors — a plain `new Error('boom')` keeps the
   * historical generic shape.
   *
   * Also set, on both element-action doors, when the request itself is
   * refused before any element is resolved: `INVALID_PARAMS` for a `params`
   * the request's root fields cannot be folded into
   * (`control/element-action-params.ts`).
   */
  code?: string;
  /** Stack trace if failed */
  stack?: string;
  /** Duration of the action in milliseconds */
  durationMs: number;
  /** Timestamp when the action completed */
  timestamp: number;
  /** Console errors/warnings captured during action execution */
  consoleErrors?: CapturedError[];
  /** All browser events captured during action execution, enriched with severity and source info */
  browserEvents?: ActionBrowserEvent[];
  /** Error diff: what changed as a result of this action */
  errorDiff?: ActionErrorDiff;
  /** Error impact assessment: how errors affected the UI (only present when significant errors occurred) */
  errorImpact?: ErrorImpact;
  /**
   * `false` on a successful action whose executor had no browser capture that
   * records, as on a page where the provider could not install one. What the
   * action caused in the browser is then UNKNOWN: where the four fields above
   * are absent, that does not say it caused nothing. Absent in every other case.
   */
  browserEventsMeasured?: false;
  /** D3 effect-calculus verification: predicted-vs-observed outcome for this action (present only when a signature resolved). */
  effectVerification?: EffectVerification;
  /**
   * How the target element id was turned back into a live element on this call
   * — which strategy in the fallback chain won, and how stable that class of
   * evidence is. Present only when a resolution actually happened, exactly like
   * `effectVerification` above; a request that never got as far as resolving an
   * element (unsupported action, element not found) omits it.
   *
   * The ranked `alternates` list inside it is opt-in per call — see
   * `ControlActionRequest.includeResolutionAlternates`.
   *
   * The scores are **ordinal class labels, not calibrated probabilities**. See
   * `core/resolution-score.ts`.
   */
  elementResolution?: ElementResolution;
  /**
   * What the stale-snapshot gate concluded about the snapshot this call cited.
   * Present **only** when the caller supplied
   * `ControlActionRequest.fromSnapshotId` — same shape discipline as
   * `effectVerification` and `elementResolution` above.
   *
   * Three verdicts, and the third one is the point: `fresh` (checked and
   * current), `superseded` (checked and stale — the action was refused before
   * it ran), and **`indeterminate`** (an arm could not run, so the action WAS
   * executed but nothing verified it). Without the third, a gate that could
   * not judge was indistinguishable from a gate that judged favourably: the
   * caller saw `success: true` and inferred a freshness guarantee nobody had
   * checked. `blindTo` names exactly which arms were mute — including the
   * older-deployed-app case, where the cited snapshot carried no `registeredAt`
   * at all and its `generation` therefore could never have detected a remount.
   *
   * See `core/snapshot-signature.ts`.
   */
  snapshotFreshness?: SnapshotFreshness;
  /**
   * Where a pointer verb on a geometry-backed element landed: the point its
   * `pointerTarget` reader answered, in CSS px from the host's border-box
   * top-left, plus the reader's `detail`. Present only on a pointer verb
   * dispatched through that reader.
   */
  pointerTarget?: { x: number; y: number; detail?: Record<string, unknown> };
  /**
   * How the action was actuated ({@link ActionActuation}). Present on every
   * action that was dispatched, one that then failed included. A refused
   * action dispatched nothing and carries none.
   */
  actuation?: ActionActuation;
}

/**
 * An enriched browser event captured during action execution.
 * Includes classification metadata that the raw CapturedError lacks.
 */
export interface ActionBrowserEvent {
  /** The raw captured event */
  event: AnyCapturedEvent;
  /** Classified severity */
  severity: ErrorSeverity;
  /** Reason for the classification */
  reason: string;
  /** Stable fingerprint for deduplication */
  fingerprint: string;
  /** Extracted source file:line, if available */
  sourceLocation?: string;
}

/**
 * Error diff: what changed as a result of an action.
 * Compares browser events before vs after the action.
 */
export interface ActionErrorDiff {
  /** Events that appeared after the action (new fingerprints) */
  newErrors: ActionBrowserEvent[];
  /** Events present before that disappeared after */
  resolvedErrors: ActionBrowserEvent[];
  /** Net change: positive means more errors, negative means fewer */
  errorDelta: number;
}

// ============================================================================
// Form Fill Types
// ============================================================================

/**
 * Fill multiple form fields atomically
 */
export interface FillAction {
  type: 'fill';
  /** Map of element ID (or selector) to value */
  fields: Record<string, string | boolean | string[]>;
  /** Whether to trigger validation after filling (default: true) */
  triggerValidation?: boolean;
  /** Whether to clear existing values first (default: true) */
  clearFirst?: boolean;
}

/**
 * Result of filling a single form field
 */
export interface FillFieldResult {
  /** Whether this field was filled successfully */
  success: boolean;
  /** Error message if failed */
  error?: string;
  /** Validation error message if validation failed */
  validationError?: string;
}

/**
 * Result of filling multiple form fields
 */
export interface FillResult {
  /** Whether all fields were filled successfully */
  success: boolean;
  /** Number of fields that were filled */
  filledCount: number;
  /** Number of fields that encountered errors */
  errorCount: number;
  /** Per-field results keyed by field ID */
  fields: Record<string, FillFieldResult>;
}

// ============================================================================
// Action Failure Types
// ============================================================================

/**
 * Partial element match found during search
 */
export interface PartialMatch {
  /** Element ID of the partial match */
  elementId: string;
  /** Match confidence score (0-1) */
  confidence: number;
  /** Reason for partial match */
  reason: string;
  /** Type of match */
  type: string;
  /** Description of the match */
  description?: string;
}

/**
 * Structured error details for action failures
 */
export interface ActionFailureDetails {
  /** Machine-readable error code */
  errorCode: UiBridgeErrorCode;
  /** Human-readable error message */
  message: string;
  /** Element ID that was targeted */
  elementId?: string;
  /** CSS selectors that were tried */
  selectorsTried?: string[];
  /** Partial matches found during element search */
  partialMatches?: PartialMatch[];
  /** Element state at time of failure */
  elementState?: ElementState;
  /** Screenshot context (base64 or URL) */
  screenshotContext?: string;
  /** Suggested recovery actions */
  suggestedActions: RecoverySuggestion[];
  /** Whether retrying is recommended */
  retryRecommended: boolean;
  /** Additional context */
  context?: Record<string, unknown>;
  /** Duration of the action in milliseconds */
  durationMs?: number;
  /** Timeout that was configured in milliseconds */
  timeoutMs?: number;
  /**
   * Why the element was disabled (set on disabled-signal failure paths).
   * `native` = the element is natively disabled: its own `disabled`
   *   property, or inherited `:disabled` (a `<fieldset disabled>` outside its
   *   first `<legend>`, an `<optgroup disabled>`);
   * `aria` = `aria-disabled="true"` without native disabled;
   * `pointer-none` = effective `pointer-events: none` blocks interaction.
   * Precedence when several apply: native > aria > pointer-none.
   */
  disabledReason?: 'native' | 'aria' | 'pointer-none';
  /**
   * Why the element was not visible (set on visibility failure paths).
   * `hidden` = display:none / visibility:hidden / zero opacity;
   * `off-screen` = laid out but entirely outside the viewport;
   * `occluded` = covered by another element at its center point;
   * `no-layout` = no layout box (zero-size / detached from layout);
   * `unmeasured` = no measurement reached the element (a geometry-backed
   * element no visibility ray met), so its visibility is UNKNOWN — never
   * "not rendered".
   */
  visibilityReason?: 'hidden' | 'off-screen' | 'occluded' | 'no-layout' | 'unmeasured';
  /**
   * What covers the target (set with `UB-ELEM-BLOCKED`): the registry id of the
   * covering element or its nearest registered ancestor, else a DOM-shaped name.
   */
  occludedBy?: string;
  /** Share of the target's measurable sample points that are covered, 0-100. Set with `occludedBy`. */
  occludedPct?: number;
  /**
   * Why the element reference was stale (set on stale-element paths).
   * `unmounted` = the owning component unmounted;
   * `rerendered` = a re-render replaced the node;
   * `detached` = the node was detached from the document;
   * `snapshot-superseded` = the element is perfectly live, but the **snapshot
   * the caller cited** no longer describes the current UI.
   *
   * The first three all answer *"this element is gone"* — they are discovered
   * by failing to resolve anything. `snapshot-superseded` answers the
   * different, and until now unanswerable, question *"your snapshot is old"*:
   * it fires **before** the action runs, on a target that resolves fine and may
   * even look identical, because the world moved under the caller's reasoning.
   * That is the case a post-hoc not-found check can never catch. Emitted only
   * when the caller opted in by passing
   * `ControlActionRequest.fromSnapshotId`; the recovery is to re-snapshot.
   */
  staleReason?: 'unmounted' | 'rerendered' | 'detached' | 'snapshot-superseded';
  /** The wait condition that was being awaited when a timeout occurred. */
  waitCondition?: string;
  /** Milliseconds waited before the wait condition timed out. */
  waitTimedOutAfterMs?: number;
  /**
   * The kind of timeout that occurred (set on timeout paths where
   * determinable). `network` = an in-flight request did not resolve;
   * `navigation` = a page navigation did not complete;
   * `computation` = a JS/render condition never became true.
   */
  timeoutType?: 'network' | 'navigation' | 'computation';
  /**
   * Why an action was abandoned before it produced a result (Phase 3 of plan
   * `2026-08-20-ui-bridge-action-declaration-shape`).
   *
   * - `'timeout'` — the request's own `timeoutMs` elapsed. Reported with
   *   **`errorCode: 'UB-ACTION-TIMEOUT'`**, the catalog's dedicated timeout
   *   code. It already existed; a consumer matching on it would otherwise
   *   never see a component-action timeout, which is precisely the population
   *   that code names.
   * - `'signal'` — the in-process caller's `AbortSignal` fired. Reported with
   *   `errorCode: 'UB-ACTION-FAILED'`. Caller-initiated cancellation has no
   *   dedicated code, and minting one means regenerating
   *   `diagnostics/codes.json` into four mirrors, one of them cross-repo — so
   *   for THIS arm the field is the discriminator.
   *
   * Both arms set it, so `cancelReason` is the reliable "was this abandoned?"
   * test regardless of code. A `UB-ACTION-FAILED` **without** `cancelReason`
   * is a handler that threw.
   */
  cancelReason?: 'signal' | 'timeout';
  /**
   * Which params failed the action's declared `paramSchema`, and why (Phase 2
   * of plan `2026-08-20-ui-bridge-action-declaration-shape`). Set only on the
   * param-validation path, which reports
   * `errorCode: 'UB-ACTION-REJECTED'` — the code whose own catalog entry reads
   * *"rejected before execution (e.g. by a guard, policy, or **validation
   * gate**)"*, so no new diagnostic code was minted for this.
   *
   * Each entry names the offending param by `path` (`"username"`,
   * `"filter.status"`, `"ids[2]"`), the `keyword` that rejected it, and a
   * human-readable `message`. A bare "invalid params" is useless to the agent
   * on the other end of the wire — this is what it reads instead.
   */
  invalidParams?: ParamSchemaIssue[];
}

// ============================================================================
// Element Assertion Types
// ============================================================================

/**
 * Declarative spec for asserting properties of a registered element.
 * Passed as the JSON body to `POST /ui-bridge/control/element/{id}/assert`.
 */
export interface ElementAssertionSpec {
  /** Assert the element is visible (or not) */
  visible?: boolean;
  /** Assert the element is enabled (or not) */
  enabled?: boolean;
  /** Assert the element has focus (or not) */
  focused?: boolean;
  /** Assert exact text content */
  text?: string;
  /** Assert text content contains this substring */
  textContains?: string;
  /** Assert text content matches this regex (capped at 500 chars) */
  textMatches?: string;
  /** Assert exact input/textarea value */
  value?: string;
  /** Assert checked state (checkboxes, radios) */
  checked?: boolean;
  /** Assert HTML attributes by name → expected value */
  attributes?: Record<string, string>;
  /** Assert CSS class presence / absence */
  classList?: { has?: string[]; missing?: string[] };
  /** Assert bounding-box dimensions (px) */
  boundingBox?: {
    minWidth?: number;
    maxWidth?: number;
    minHeight?: number;
    maxHeight?: number;
  };
}

/**
 * A single failed predicate within an element assertion.
 */
export interface ElementAssertionFailure {
  /** The spec field that failed (e.g. "visible", "classList.has", "boundingBox.minWidth") */
  field: string;
  /** The value the spec expected */
  expected: unknown;
  /** The actual value observed on the element */
  actual: unknown;
  /** Comparison kind */
  kind: 'exact' | 'contains' | 'regex' | 'min' | 'max' | 'absent' | 'error';
}

/**
 * A predicate of an element assertion whose input could not be measured.
 */
export interface ElementAssertionUnknown {
  /** The spec field that could not be evaluated (e.g. "visible") */
  field: string;
  /** Why it could not be measured */
  code: UnknownCode;
}

/**
 * Structured result of a declarative element assertion.
 * Returned by `POST /ui-bridge/control/element/{id}/assert`.
 */
export interface ElementAssertionResult {
  /** True only when {@link outcome} is `'passed'` */
  passed: boolean;
  /**
   * The verdict: `'failed'` when any predicate failed; else `'unknown'` when any
   * predicate could not be evaluated ({@link unknown}), or when nothing was
   * evaluated because the element was not found or is stale; else `'passed'`.
   */
  outcome: AssertionOutcome;
  /** Number of predicates evaluated. One listed in {@link unknown} is not counted. */
  checked: number;
  /** Number of predicates that passed */
  passedCount: number;
  /** Details for each failing predicate (empty when `passed` is true) */
  failures: ElementAssertionFailure[];
  /**
   * Predicates whose input was not measured, so they neither passed nor failed.
   * Always present; empty when every predicate was evaluated.
   */
  unknown: ElementAssertionUnknown[];
  /** Snapshot of the element's state at assertion time */
  elementSnapshot?: {
    id: string;
    visible: boolean;
    /** Why `visible` is false; `'unmeasured'` means it is not known. */
    visibilityReason?: ElementState['visibilityReason'];
    enabled: boolean;
    focused: boolean;
    textContent?: string;
    value?: string;
    checked?: boolean;
    rect?: { x: number; y: number; width: number; height: number };
  };
}

// ============================================================================
// Bridge Snapshot & Event Types
// ============================================================================

/**
 * Registration-diagnostics metadata for a bridge snapshot.
 *
 * Lets callers distinguish the three cases that all look like
 * `elements: []` on the wire:
 *   1. "Bridge has never seen any registration" — page has no `useUIElement`
 *      coverage, or the SDK isn't wired up at all.
 *   2. "Registrations happened but are all unmounted now" — page mounted
 *      its elements earlier then tore them down (e.g. route switched).
 *   3. "Registrations happened and some are still live" — normal operation;
 *      `elements` is empty only if the caller filtered it out.
 *
 * Always present on `BridgeSnapshot`. Additive to the pre-F3 shape: legacy
 * readers of `elements` continue to work unchanged.
 */
export interface SnapshotRegistrationMetadata {
  /** Number of elements currently in the registry at snapshot time. */
  totalRegistered: number;
  /**
   * Flips `true` the first time any element registers in this SDK
   * instance's lifetime, and stays `true` for the rest of its lifetime —
   * even after every element unmounts. Use this to distinguish "bridge has
   * never seen any registration" from "registrations happened but are all
   * unmounted now".
   */
  everHadRegistrations: boolean;
  /**
   * Per-route counts and element ids of currently-registered elements,
   * keyed by the route string captured when the element was registered
   * (same semantics as the snapshot's top-level `route` field). Elements
   * drop out of the map when they unmount; a route with zero live elements
   * is omitted entirely rather than kept as `route: { count: 0, ids: [] }`.
   * Useful for confirming a tab switch actually re-registered the target
   * page's elements.
   *
   * Each entry is `{ count, ids }` — `count` mirrors the pre-Phase-1.2
   * scalar shape so existing consumers keep working unchanged, and `ids`
   * enumerates the element ids on that route so cross-route 404 messages
   * can suggest where to navigate.
   */
  byRoute: Record<string, { count: number; ids: string[] }>;
  /**
   * Per-window breakdown of `byRoute`, keyed first by `windowLabel` then by
   * route. ADDITIVE and OPTIONAL — present only when at least one element is
   * registered under a non-default (`!== "main"`) window, so single-window
   * hosts (web, mobile, the runner's main window today) keep emitting the
   * exact pre-window-aware shape with this field absent.
   *
   * The top-level `byRoute` remains the MERGED union across all windows
   * (unchanged semantics); `byRoutePerWindow` partitions that union so a
   * multi-window host can confirm which window registered which route's
   * elements. Note: a route's merged `count` is the sum of per-window
   * counts, so when the same element id is registered in two windows the
   * merged `count` can exceed `ids.length` (the union dedupes ids). Within a
   * single window `count === ids.length` always holds. See plan
   * `2026-06-03-runner-popout-terminal-windows.md` Phase 0.
   */
  byRoutePerWindow?: Record<string, Record<string, { count: number; ids: string[] }>>;
  /**
   * Mirror of the snapshot's top-level `activeTab`. The runner's
   * `/ui-bridge/control/snapshot` handler copies this in so callers reading
   * `registration.activeTab` see the same value `/ui-bridge/control/tabs`
   * reports without an extra round-trip. Absent for non-runner consumers
   * (the SDK itself has no tab system).
   */
  activeTab?: string;
  /**
   * Mirror of the snapshot's top-level `route`. Populated alongside
   * `activeTab` by the runner's snapshot handler for the same reason.
   */
  route?: string;
  /**
   * How many content elements (headings, paragraphs, cells — anything that
   * passed `shouldRegisterContent`) are on the page with NO row, because a
   * registration cap was full: the injected seeder's 500, or an embedded
   * `useAutoRegister`'s `contentDiscovery.maxContentElements`. Exact, not a
   * lower bound, and current: a refused element that later gets a row leaves
   * the count. A check that reads text rows (`text_over_image_contrast`) has not
   * seen the whole page when this is above 0. A number only — no page text.
   *
   * Exact across sources: it is the union of every source's refused elements,
   * less any that left the page or that some source (another hook, the seeder)
   * has since given a row, so two sources over one page do not double-count.
   * Each source re-derives its set on its own passes, so an element that stops
   * being registrable without leaving the page (its text cleared) stays counted
   * until that source's next pass.
   *
   * This SDK sends it once every counting source has measured, 0 when nothing
   * was refused. ABSENT is UNKNOWN, never 0: an SDK that predates the field, or
   * a source that has not measured yet (a hook before its first content pass,
   * any source right after a registry `clear()`).
   */
  contentDropped?: number;
}

/**
 * Snapshot of the entire UI bridge state
 */
export interface BridgeSnapshot {
  /**
   * Content-addressed identity of this snapshot:
   * `` `ubs2_${count36}_${mountEvidence36}_${contentHex}_${generationHex}` ``.
   *
   * Two ids are directly comparable and answer both freshness questions on
   * their own — *equal* means nothing observable changed and nothing
   * remounted; *same count and content, different generation* means a
   * **remount**: the same elements showing the same thing, but belonging to a
   * different mount than the one the caller reasoned about. See
   * `core/snapshot-signature.ts` for the normative fold, and
   * `snapshotUnchangedFrom` / `snapshotRemountedFrom` for the predicates.
   *
   * Unlike the AI layer's `snapshot-<counter>-<Date.now()>`
   * (`ai/semantic-snapshot.ts`), this is not minted from a per-instance
   * counter, so it does not collide across processes.
   *
   * Pass it back as `ControlActionRequest.fromSnapshotId` to opt an action into
   * stale-snapshot rejection. Subject to the millisecond residual documented in
   * `core/snapshot-signature.ts` — a sub-1 ms remount is invisible to the fold,
   * so this is a strong freshness signal, not a total guarantee.
   */
  snapshotId: string;
  /**
   * The structured signature `snapshotId` was rendered from — `{ count,
   * content, generation, mountEvidence }`. Emitted alongside the id (rather
   * than making consumers re-parse it) because the parts are separately
   * meaningful: `count` alone catches element-set churn, and `generation`
   * alone is the mount identity. Mirrors the runner's `SnapshotSignature`
   * field-for-field, plus `mountEvidence`.
   *
   * **Read `mountEvidence` before trusting `generation`.** Zero means no
   * element in this snapshot carried a `registeredAt`, so the generation half
   * folded ids alone and cannot detect a remount at all. That is *"cannot
   * judge"*, never *"nothing changed"* — see `core/snapshot-signature.ts`.
   */
  signature: SnapshotSignature;
  /**
   * Timestamp of the snapshot (ms since epoch).
   *
   * @deprecated Prefer `snapshotTakenAtMs` — same value, clearer name.
   *   Both fields are emitted for back-compat; `timestamp` will be removed
   *   in a future major.
   */
  timestamp: number;
  /** Snapshot capture timestamp in milliseconds since epoch. */
  snapshotTakenAtMs: number;
  /**
   * Current page route at snapshot time. Captured from
   * `window.location.pathname` when available. Undefined in non-DOM
   * environments. Matches the `route` keys used in `registration.byRoute`.
   */
  route?: string;
  /**
   * Currently-active tab id for tab-based apps that decouple their visible
   * pane from `route`. The SDK does not own a tab system itself; this field
   * is populated only when the snapshot caller supplies a `getActiveTab`
   * provider on `createSnapshot` / `createSnapshotAsync`. The runner wires
   * this to its `qontinui-main-active-tab` instance-storage key (the same
   * value the `tabs_list` IPC handler returns), so cross-tab automation can
   * read `route` + `activeTab` from a single snapshot rather than calling
   * `/control/tabs` separately. Absent for non-runner consumers.
   */
  activeTab?: string;
  /**
   * Registration-diagnostics metadata — lets callers tell "no coverage"
   * from "coverage but all unmounted" without an extra probe round-trip.
   * See {@link SnapshotRegistrationMetadata}.
   */
  registration: SnapshotRegistrationMetadata;
  /**
   * The window this snapshot describes as "active", when the caller supplies
   * one via `createSnapshot({ activeWindowLabel })`. ADDITIVE and OPTIONAL —
   * omitted entirely when not provided, so single-window snapshots are
   * byte-identical to the pre-window-aware shape. Multi-window hosts (the
   * runner) set this to the focused window's `getCurrentWindow().label`.
   */
  activeWindowLabel?: string;
  /**
   * Document visibility at snapshot time. Mirrors `document.hidden` /
   * `document.visibilityState`. Components that gate work on visibility
   * (WS subscriptions, polling loops, idle observers) silently no-op when
   * `hidden` is true; tests running in headless Chromium will see
   * `hidden: true` by default and need to flip it before exercising
   * those code paths. Undefined in non-DOM environments.
   */
  visibility?: {
    hidden: boolean;
    state: 'visible' | 'hidden' | 'prerender' | 'unloaded';
  };
  /** All registered elements */
  elements: Array<{
    id: string;
    /**
     * Mirror of the developer-supplied `data-ui-bridge-id` attribute when
     * present. For elements registered via `useUIElement` or stamped
     * manually in markup the registry id IS the bridge id, so `id` and
     * `uiBridgeId` are identical strings. For auto-instrumented elements
     * that were never given a stamp this is undefined. Lets consumers
     * filter by "developer-stamped only" without DOM round-trips.
     */
    uiBridgeId?: string;
    type: ElementType | string;
    tagName: string;
    /**
     * Human-readable label. §4.6 CONTENT-bearing — `Scrubbed<string>`: on
     * auto-registered elements this is SCRAPED from `aria-label`/`title`/text
     * (`useAutoRegister.getAccessibleLabel`), so a raw DOM string cannot be
     * assigned here — it must route through `scrubContent`/`scrubContentByVerdict`,
     * which redacts it inside a `data-bridge-redact` boundary while a bare
     * password field keeps its label (addressability).
     */
    label?: Scrubbed<string>;
    identifier: ElementIdentifier;
    state: ElementState;
    /**
     * Unix-epoch millisecond timestamp when the element was registered.
     * Required by the canonical `qontinui-types::ui_bridge::UIBridgeElement`
     * shape consumed by spec-check's strict parse.
     */
    registeredAt: number;
    /** Whether the element's React component is currently mounted. */
    mounted: boolean;
    actions: StandardAction[];
    /**
     * Custom (application-defined) actions, as {@link SerializedElementAction}
     * objects carrying the author's `effect` safety class.
     *
     * **Widened from `string[]` on 2026-09-11** by plan
     * `2026-09-04-effect-calculus-joins-the-component-action-registry` Design
     * decision 4 step 3, in step with the canonical
     * `qontinui-types::ui_bridge::UIBridgeElement.custom_actions`
     * (`Option<Vec<ElementActionInfo>>`, qontinui-schemas #164). An older
     * runner reading this field parses it through a transitional deserializer
     * that also accepts a bare name; that tolerance is scheduled for deletion
     * once no emitter produces names.
     */
    customActions?: SerializedElementAction[];
    category?: 'interactive' | 'content' | 'media';
    /**
     * High-level element kind — `"interactive"` for clickable/typeable/etc.
     * elements, `"content"` for semantic plain-content elements (cards,
     * badges, pills) emitted via `data-ui-bridge-content`. Mirrors
     * `category` when set; callers can filter with `?interactiveOnly=true`
     * to exclude content entries. Absent for `"media"` (use `category`).
     */
    kind?: 'interactive' | 'content';
    /**
     * A geometry-backed element's domain kind (`plot`, `building`, …), from
     * its registration. Named `entityKind` because `kind` above is taken.
     * §4.6 CONTENT-bearing — `Scrubbed<string>`: a row inside a
     * `data-bridge-redact` host carries `[REDACTED]`. Absent on DOM rows.
     */
    entityKind?: Scrubbed<string>;
    /**
     * Normalized text content of a content element (whitespace-collapsed,
     * trimmed). Populated for `data-ui-bridge-content` semantic elements AND
     * for heading/paragraph/table-cell elements discovered by the auto-register
     * scanner (B1 — manual-test remediation 2026-05-10). Lets snapshot
     * consumers assert on the full text directly without relying on the
     * 50-char `label` truncation. Undefined for interactive elements.
     * §4.6 CONTENT-bearing — `Scrubbed<string>`: scraped from `textContent`,
     * so it must route through `scrubContent`/`scrubContentByVerdict`.
     */
    content?: Scrubbed<string>;
    /**
     * Canonical ARIA role per the W3C ARIA-in-HTML mapping: the explicit
     * `role` attribute's first recognised token, otherwise the tag's implicit
     * role (e.g. `<button>` → `"button"`, `<input type="checkbox">` →
     * `"checkbox"`). Source of truth for `IrElementCriteria.role` consumed
     * by Spec-Check's matcher. Every row carries the registered row role
     * (`registeredRowRole`, `core/a11y`): it falls back to a recognised
     * registration role (the `role` option or `data-ui-bridge-role`) only
     * when the element has no recognised W3C role. The registry serializer
     * (`serializeRegisteredElement`), the engine's `materializeElements`
     * (among others `/control/elements`, `/control/element/:id`, find,
     * rank, the `/ai/wait-for-element*` routes, and `/control/snapshot`'s
     * empty-snapshot fallbacks) and the relay `find`/`discover` rows all
     * report it.
     */
    role?: string;
    /**
     * Explicit `aria-label` attribute, with `aria-labelledby` reference
     * resolution as fallback (multiple ids joined by spaces). Distinct from
     * `accessibleName` which runs the full W3C accessible-name algorithm.
     * Source of truth for `IrElementCriteria.aria_label`.
     * §4.6 CONTENT-bearing — `Scrubbed<string>` (mint via `scrubContent`).
     */
    ariaLabel?: Scrubbed<string>;
    /**
     * W3C accessible-name algorithm output (https://w3c.github.io/accname/).
     * May consult `aria-label`, `aria-labelledby`, associated `<label>`,
     * `title`, or descendant text content depending on the role. Source
     * of truth for `IrElementCriteria.accessible_name`.
     * §4.6 CONTENT-bearing — `Scrubbed<string>` (mint via `scrubContent`).
     */
    accessibleName?: Scrubbed<string>;
    /**
     * WHICH RUNG produced `accessibleName` — `'aria-label'`, `'aria-labelledby'`,
     * `'label'`, `'title'`, `'placeholder'`, `'text'`, `'derived'`, or `'none'`.
     *
     * Always present. `'none'` is an explicit statement that the element has no
     * name, which is a finding the page owner should act on — before this field
     * existed, that case was four silent absences (`label`, `text`, `ariaLabel`,
     * `accessibleName` all missing) indistinguishable from "not computed".
     * `'derived'` means the name was built from developer affordances
     * (`data-testid`, a bridge id, an icon token), so it addresses the element
     * but is NOT evidence a screen-reader user can name it.
     */
    nameSource?: AccessibleNameSource;
    /**
     * Visible text content with whitespace collapsed and trimmed.
     * `innerText`-equivalent on web (respects CSS visibility), falling
     * back to `textContent` when `innerText` isn't available. Source of
     * truth for `IrElementCriteria.text` / `text_contains`. Distinct from
     * `state.textContent` which is a snapshot of the form-control value.
     * §4.6 CONTENT-bearing — `Scrubbed<string>` (mint via `scrubContent`).
     */
    text?: Scrubbed<string>;
    contentMetadata?: ContentMetadata;
    /** §4.6-scrubbed media observation (see {@link MediaObservation}). */
    mediaMetadata?: Scrubbed<MediaObservation>;
    /** Component (if any) that owns/renders this element. Prefer component actions for automation. */
    ownedByComponent?: string;
    /** Base URL template for the owning component, if present. */
    componentActionBasePath?: string;
    /**
     * Live viewport-relative bounding box tracked by `useUIElement`. Present
     * for SDK-registered elements whose ref has attached (or that resolved
     * via the `[data-ui-bridge-id]` fallback). Undefined for elements that
     * didn't wire up live tracking.
     */
    bbox?: ElementBbox;
    /** Live visibility (`bbox.width > 0 && bbox.height > 0`). Paired with `bbox`. */
    visible?: boolean;
    /** Stable reference that survives React re-renders */
    stableRef?: {
      id: string;
      fingerprint: string;
      semanticPath: string;
      stableId?: string;
    };
    /**
     * How this element got into the registry.
     * `'hook'` = explicit `useUIElement`/`useUIComponent`; `'auto'` = DOM-walker
     * auto-instrumentation (`useAutoRegister`). Consumers that want to ignore
     * auto-tagged entries can filter on this field.
     */
    origin?: 'hook' | 'auto';
    /**
     * Semantic role / intent hint for disambiguation (e.g. `"primary"`,
     * `"destructive"`). Passthrough from `useUIElement` options. See
     * `RegisteredElement.variant` for common values.
     */
    variant?: string;
    /**
     * Positional hint for disambiguation (e.g. `"bottom-right"`).
     * Passthrough from `useUIElement` options.
     */
    position?: string;
    /**
     * Dominant color hint as seen by the user (CSS name / hex / token).
     * Passthrough from `useUIElement` options.
     */
    color?: string;
    /**
     * Hierarchical semantic path for ranking across duplicate labels.
     * Passthrough from `useUIElement` options.
     */
    contextPath?: string;
    /**
     * The page route this element was registered under (captured from
     * `window.location.pathname` at registration time, or provided
     * explicitly by framework hooks). Matches the keys in
     * `BridgeSnapshot.registration.byRoute`. Undefined in non-DOM
     * environments.
     */
    route?: string;
    /**
     * The window this element is registered under. ADDITIVE — emitted only
     * for elements registered under a non-default (`!== "main"`) window, so
     * single-window snapshots stay byte-identical. Matches the keys of
     * `BridgeSnapshot.registration.byRoutePerWindow` and the focused
     * `activeWindowLabel`.
     */
    windowLabel?: string;
    /**
     * Phase 3.2: element ids (or `*`-glob patterns) this control unhides.
     * Echoed verbatim from `useUIElement({ reveals: [...] })`. Powers
     * `GET /control/elements?revealsAny=<id-or-glob>` queries.
     */
    reveals?: string[];
  }>;
  /** All registered components */
  components: Array<{
    id: string;
    name: string;
    description?: string;
    /**
     * Actions exposed by this component. This *snapshot* projection is built
     * by `serializeRegisteredComponent` (`core/registry.ts`), which picks
     * `{ id, label?, description? }` — the canonical
     * `qontinui-types::ui_bridge::UIBridgeComponent` shape — **plus `effect`**,
     * the Phase 4 safety annotation. `effect` is the one field this projection
     * carries beyond the canonical set, and deliberately: the snapshot is what
     * an autonomous walk reads, so omitting a declared `'destructive'` here
     * would fail open on the surface that matters most. It is `undefined` when
     * nothing was declared and `JSON.stringify` drops undefined keys, so an
     * un-annotated app's snapshot is byte-identical to before. (Was `string[]`
     * of bare action ids before 0.22.0.)
     *
     * `handler` never reaches the wire anywhere: it is a function and
     * `JSON.stringify` drops it. **`paramSchema` is a different case** — it is
     * not runtime-only, merely not projected *here*. The
     * `/control/components` and `/control/component/:id` responses do emit it
     * (see {@link SerializedComponentAction}) and qontinui-runner reads it off
     * the wire. The comment this replaces asserted `paramSchema` "never
     * reaches the wire", which was false.
     */
    actions: SerializedComponentAction[];
    /**
     * URL template for invoking any of this component's actions —
     * substitute `{actionId}`. Honours the snapshot caller's
     * `componentBasePath` (the runner mounts under `/ui-bridge/...`).
     */
    actionInvocationPath?: string;
    elementIds?: string[];
    /**
     * Unix-epoch millisecond timestamp when the component was registered.
     * Required by the canonical UIBridgeComponent shape.
     */
    registeredAt: number;
    /** Whether the component's React component is currently mounted. */
    mounted: boolean;
    /**
     * Phase 3.1 discoverability scope (plan 2026-05-03). Echoed verbatim from
     * the registration. Undefined ≡ `'route'` (the historical default —
     * components mount/unmount with route changes). Clients use this to tell
     * whether a component is intended for cross-route availability without
     * having to grep the source.
     */
    scope?: 'global' | 'route';
  }>;
  /** Available workflows */
  workflows: Array<{
    id: string;
    name: string;
    description?: string;
    stepCount: number;
  }>;
  /** Page/route context (populated when a navigationTracker enricher is registered) */
  page?: SnapshotPageContext;
  /** Modal/dialog/popover context (populated when a modalDetector enricher is registered) */
  modalStack?: SnapshotModalContext;
  /** Toast/notification context (populated when a toastCapture enricher is registered) */
  toasts?: SnapshotToastContext;
  /** Element-relationship context (populated when a relationshipTracker enricher is registered) */
  relationships?: SnapshotRelationshipContext;
  /** Drag-and-drop context (populated when a dragDropDetector enricher is registered) */
  dragDrop?: SnapshotDragDropContext;
  /** Undo/redo context (populated when an undoTracker enricher is registered) */
  undoRedo?: SnapshotUndoContext;
  /** Keyboard shortcut context (populated when a shortcutTracker enricher is registered) */
  shortcuts?: SnapshotShortcutContext;
}

/**
 * Canonical enricher slot. Each tracker exposes a `getSnapshot*Context()` method
 * that the registry calls during `createSnapshot`/`createSnapshotAsync`. Slots
 * that take element pairs receive them from the registry — callers don't have
 * to wire that themselves.
 */
export interface SnapshotEnrichers {
  navigationTracker?: { getSnapshotPageContext(): SnapshotPageContext };
  modalDetector?: { getSnapshotModalContext(): SnapshotModalContext };
  toastCapture?: { getSnapshotToastContext(): SnapshotToastContext };
  relationshipTracker?: {
    getSnapshotRelationshipContext(
      elements?: Array<{ id: string; element: Element }>
    ): SnapshotRelationshipContext;
  };
  dragDropDetector?: {
    getSnapshotDragDropContext(
      elements?: Array<{ id: string; element: Element }>
    ): SnapshotDragDropContext;
  };
  undoTracker?: { getSnapshotUndoContext(): SnapshotUndoContext };
  shortcutTracker?: { getSnapshotShortcutContext(): SnapshotShortcutContext };
}

/**
 * Pluggable snapshot enricher: receives base context and returns extra fields
 * that get `Object.assign`ed onto the snapshot. Used for ad-hoc/custom trackers
 * (e.g. runner sidebar tabs) without growing the canonical enricher set.
 *
 * `elements` is the live list of registered elements (id + DOM node pairs).
 * `getActiveTab` is the same provider passed to `createSnapshot{,Async}` so
 * enrichers that care about tab state can read it without separate plumbing.
 * `snapshotSoFar` is the in-progress base snapshot — enrichers may inspect it
 * (e.g. read `route` or already-attached canonical fields) but must not mutate
 * it; return new fields instead.
 */
export type SnapshotEnricher = (ctx: {
  elements: Array<{ id: string; element: Element }>;
  getActiveTab?: () => string | null | undefined;
  snapshotSoFar: BridgeSnapshot;
}) => Record<string, unknown>;

/**
 * A producer's answer to "which of my geometry rows is drawn at this client
 * point" (viewport CSS px): the row's id, or `null` for no entity there.
 * Registered with `UIBridgeRegistry.registerPointResolver`.
 */
export type PointResolver = (clientX: number, clientY: number) => string | null;

/**
 * Event types emitted by the bridge
 */
export type BridgeEventType =
  | 'element:registered'
  | 'element:unregistered'
  | 'element:stateChanged'
  | 'component:registered'
  | 'component:unregistered'
  | 'action:started'
  | 'action:completed'
  | 'action:failed'
  | 'workflow:started'
  | 'workflow:stepCompleted'
  | 'workflow:completed'
  | 'workflow:failed'
  | 'render:snapshot'
  | 'error'
  // Idle detection — composite
  | 'app:busy'
  | 'app:idle'
  // Idle detection — network signal
  | 'network:busy'
  | 'network:idle'
  | 'network:requestStart'
  | 'network:requestEnd'
  // Idle detection — DOM settling signal
  | 'dom:mutating'
  | 'dom:settled'
  // Idle detection — loading indicator signal
  | 'loading:detected'
  | 'loading:cleared'
  // Idle detection — form mutation signal
  | 'form:mutating'
  | 'form:settled'
  // Navigation — page/route changes
  | 'navigation:change'
  // Toast/notification events
  | 'toast:appeared'
  | 'toast:dismissed'
  // Browser event capture — error/warning events
  | 'browser:error'
  | 'browser:warning'
  | 'browser:crash'
  // Push-based change observation (allio-inspired)
  | 'snapshot:changed';

/**
 * Event payload structure
 */
export interface BridgeEvent<T = unknown> {
  type: BridgeEventType;
  timestamp: number;
  data: T;
}

/**
 * Event listener function
 */
export type BridgeEventListener<T = unknown> = (event: BridgeEvent<T>) => void;

// ============================================================================
// Configuration Types
// ============================================================================

/**
 * UI Bridge feature flags
 */
export interface UIBridgeFeatures {
  /** Enable render logging (DOM observation) */
  renderLog?: boolean;
  /** Enable HTTP control endpoints */
  control?: boolean;
  /** Enable debug tools (inspector, metrics) */
  debug?: boolean;
  /**
   * Enable the DEV CONTROLS — commands that alter what the page renders
   * (`POST /control/media/override`, `POST /control/text-visibility`). Default false. Opt in on a dev build
   * only, resolved by the app's own bundler:
   * `devControls: process.env.NODE_ENV === 'development'`. A production
   * bundle with this on exposes page-altering commands on that deployment.
   * See `core/dev-controls.ts`.
   */
  devControls?: boolean;
}

/**
 * UI Bridge configuration
 */
export interface UIBridgeConfig {
  /** Port for standalone server */
  serverPort?: number;
  /** API path prefix for integrated servers */
  apiPath?: string;
  /** Enable WebSocket for real-time updates */
  websocket?: boolean;
  /** WebSocket port (defaults to serverPort) */
  websocketPort?: number;
  /** Log file path for render logs */
  logFilePath?: string;
  /** Maximum number of render log entries to keep */
  maxLogEntries?: number;
  /** Enable DOM change tracking in render log. Default: true. Disable to reduce memory usage. */
  captureChanges?: boolean;
  /** Enable verbose logging */
  verbose?: boolean;
  /** Application info for discovery */
  appInfo?: {
    appId: string;
    appName: string;
    appType: 'web' | 'desktop' | 'mobile' | 'other';
    framework?: string;
  };
  /** Element-scoped event log configuration (opt-in) */
  elementLog?: ElementEventLogConfig;
}

// ============================================================================
// Element-Scoped Logging Types
// ============================================================================

/**
 * Log level for element-scoped event logging
 */
export type ElementLogLevel = 'silent' | 'error' | 'info' | 'debug';

/**
 * A single element-scoped log entry
 */
export interface ElementLogEntry {
  /** Unique entry ID */
  id: string;
  /** The element this entry relates to */
  elementId: string;
  /** The bridge event type that produced this entry */
  eventType: BridgeEventType;
  /** Classified log level */
  level: ElementLogLevel;
  /** Timestamp (ms) */
  timestamp: number;
  /** Human-readable summary */
  message: string;
  /** Optional event payload */
  data?: unknown;
}

/**
 * Options for querying element history
 */
export interface ElementHistoryOptions {
  /** Filter by event types */
  eventTypes?: BridgeEventType[];
  /** Minimum log level to include */
  minLevel?: ElementLogLevel;
  /** Only entries after this timestamp */
  since?: number;
  /** Maximum number of entries to return */
  limit?: number;
  /** Sort order (default: 'asc') */
  order?: 'asc' | 'desc';
}

/**
 * Configuration for the element event log
 */
export interface ElementEventLogConfig {
  /** Maximum entries in the shared ring buffer (default: 2000) */
  maxEntries?: number;
  /** Default log level for elements without an explicit override (default: 'error') */
  defaultLogLevel?: ElementLogLevel;
  /** Enable element event logging (default: false — opt-in) */
  enabled?: boolean;
}

// ============================================================================
// Component State Types
// ============================================================================

/**
 * Computed property definition
 */
export interface ComputedProperty<T = unknown> {
  /** Getter function for the computed value */
  getter: () => T;
  /** Description of what the computed property represents */
  description?: string;
}

/**
 * Response from getting component state
 */
export interface ComponentStateResponse {
  /** Current state values */
  state: Record<string, unknown>;
  /** Current computed property values */
  computed: Record<string, unknown>;
  /** Timestamp when the state was captured */
  timestamp: number;
}

// ============================================================================
// State Management Types
// ============================================================================

/**
 * UI State definition
 *
 * Represents a distinct state in the UI (e.g., "LoginForm", "Dashboard", "Modal").
 * States can be active or inactive, and can block other states from activating.
 */
/**
 * State provenance — how a compiled state's identity was decided by the runner-side
 * `compileStateMachineFromSpecs` pipeline (see
 * `qontinui-runner/src/lib/compile-state-machine.ts`). The SDK treats these
 * fields as opaque pass-through: the runner writes them onto the compiled
 * `StateDefinitionWithProvenance` it hands to `loadStateMachine`, and this
 * type lets the SDK round-trip them through `registerState` → snapshot →
 * `/ui-bridge/control/states/snapshot` without stripping.
 *
 * Phase 1 of the D5 Git Supervision Channel plan
 * (`plans/2026-05-13-d5-git-supervision-channel-phase-1.md` §3.3, §4.3)
 * introduces the `"git-supervised"` value; older runners may emit only the
 * other three.
 */
export type UIStateProvenance = 'ai-generated' | 'observed' | 'ai-fallback' | 'git-supervised';

/**
 * Provenance metadata attached to a state explaining *why* the runner-side
 * compiler picked a particular provenance value. Opaque pass-through on the
 * SDK side — mirrors `StateProvenanceMeta` in
 * `qontinui-runner/src/lib/compile-state-machine.ts`.
 *
 * - `support` / `contrast` / `observationCount` / `lastObserved` — populated
 *   when the discovery artifact promoted the state to `observed`.
 * - `invalidatedAt` — populated only when `provenance === "ai-fallback"`
 *   (the observed match was invalidated within the recency window).
 * - `gitProposedAt` / `gitProposalKind` — populated only when
 *   `provenance === "git-supervised"`; identifies the git event that
 *   produced the proposal (commit / branch_switch / tag / spec_changed /
 *   working_tree_drift).
 */
export interface UIStateProvenanceMeta {
  support?: number;
  contrast?: number;
  observationCount?: number;
  lastObserved?: string;
  invalidatedAt?: string;
  gitProposedAt?: string;
  gitProposalKind?: string;
}

export interface UIState {
  /** Unique state identifier */
  id: string;
  /** Human-readable name */
  name: string;
  /** Element IDs belonging to this state */
  elements: string[];
  /** Optional function to detect if state is active */
  activeWhen?: () => boolean;
  /** If true, blocks other state activations (modal behavior) */
  blocking?: boolean;
  /** Specific state IDs this state blocks */
  blocks?: string[];
  /** State group membership */
  group?: string;
  /** Cost for pathfinding (default: 1.0) */
  pathCost?: number;
  /** Custom metadata */
  metadata?: Record<string, unknown>;
  /**
   * Compile-time provenance written by the runner-side compiler. Optional
   * because hand-authored states registered via `useUIState` don't carry it
   * — only states produced by `compileStateMachineFromSpecs` and loaded via
   * `loadStateMachine(json)` will. See [`UIStateProvenance`].
   */
  provenance?: UIStateProvenance;
  /**
   * Companion metadata explaining the provenance decision. Optional and
   * shape-correlated with [`provenance`] — see [`UIStateProvenanceMeta`].
   */
  provenanceMeta?: UIStateProvenanceMeta;
}

/**
 * State group - states that activate/deactivate atomically
 *
 * When a group is activated, all its states are activated together.
 * When deactivated, all states are deactivated together.
 */
export interface UIStateGroup {
  /** Unique group identifier */
  id: string;
  /** Human-readable name */
  name: string;
  /** State IDs belonging to this group */
  states: string[];
}

/**
 * State transition definition
 *
 * Defines how to move from one set of states to another,
 * including any actions to execute during the transition.
 */
export interface UITransition {
  /** Unique transition identifier */
  id: string;
  /** Human-readable name */
  name: string;
  /** Precondition: at least one must be active */
  fromStates: string[];
  /** States to activate */
  activateStates: string[];
  /** States to deactivate */
  exitStates: string[];
  /** Groups to activate */
  activateGroups?: string[];
  /** Groups to deactivate */
  exitGroups?: string[];
  /** Actions to execute during transition */
  actions?: WorkflowStep[];
  /** Cost for pathfinding */
  pathCost?: number;
  /** Whether source states remain visible during transition */
  staysVisible?: boolean;
  /** IR-emitted authoring metadata bag — opaque to runtime behavior.
   *
   * Phase 4 / UI Bridge Redesign Section 1: when a `<TransitionTo>` JSX
   * wrapper or `useUITransition` caller passes `effect`, `metadata`, or
   * `provenance`, those values land here under `__ir`. Counterfactual
   * analysis (section 6) and auto-regression generation (section 9) read
   * this bag to gate destructive transitions and feed semantic context.
   *
   * The exact shape of `__ir` is not part of the runtime contract — only
   * the build plugin / IR adapter consumes it. The runtime registry treats
   * the field as opaque and round-trips it untouched.
   */
  metadata?: Record<string, unknown>;
}

/**
 * Path result from pathfinding
 *
 * Returned when searching for a path to target states.
 */
export interface PathResult {
  /** Whether a path was found */
  found: boolean;
  /** Transition IDs in order to reach target */
  transitions: string[];
  /** Total cost of the path */
  totalCost: number;
  /** Target state IDs */
  targetStates: string[];
  /** Estimated number of steps */
  estimatedSteps: number;
}

/**
 * Transition execution result
 */
export interface TransitionResult {
  /** Whether the transition succeeded */
  success: boolean;
  /** States that were activated */
  activatedStates: string[];
  /** States that were deactivated */
  deactivatedStates: string[];
  /** Error message if failed */
  error?: string;
  /** Phase where failure occurred (if any) */
  failedPhase?: string;
  /** Duration of the transition in milliseconds */
  durationMs: number;
}

/**
 * Navigation result
 *
 * Returned after navigating to target states via pathfinding.
 */
export interface NavigationResult {
  /** Whether navigation succeeded */
  success: boolean;
  /** The path that was followed */
  path: PathResult;
  /** Transitions that were executed */
  executedTransitions: string[];
  /** Final active states after navigation */
  finalActiveStates: string[];
  /** Error message if failed */
  error?: string;
  /** Duration of the navigation in milliseconds */
  durationMs: number;
}

/**
 * State manager snapshot
 */
export interface StateSnapshot {
  /** Timestamp of the snapshot */
  timestamp: number;
  /** Currently active state IDs */
  activeStates: string[];
  /** All registered states */
  states: UIState[];
  /** All registered state groups */
  groups: UIStateGroup[];
  /** All registered transitions */
  transitions: UITransition[];
}

// ============================================================================
// WebSocket Protocol Types
// ============================================================================

/**
 * WebSocket message types from client to server
 */
export type WSClientMessageType =
  | 'subscribe'
  | 'unsubscribe'
  | 'ping'
  | 'find'
  | 'discover'
  | 'getElement'
  | 'getSnapshot'
  | 'executeAction'
  | 'executeComponentAction'
  | 'executeWorkflow'
  | 'getElementHistory'
  | 'changeEvent'
  | 'recording:start'
  | 'recording:stop'
  | 'recording:status'
  | 'recording:autosave'
  | 'recording:recover';

/**
 * WebSocket message types from server to client
 */
export type WSServerMessageType =
  | 'welcome'
  | 'pong'
  | 'subscribed'
  | 'unsubscribed'
  | 'event'
  | 'response'
  | 'error'
  | 'workflowProgress'
  | 'workflowStarted';

/**
 * Base WebSocket message structure
 */
export interface WSMessageBase {
  /** Unique message ID for request/response correlation */
  id: string;
  /** Message type */
  type: WSClientMessageType | WSServerMessageType;
  /** Timestamp when message was created */
  timestamp: number;
}

/**
 * Client message: Subscribe to events
 */
export interface WSSubscribeMessage extends WSMessageBase {
  type: 'subscribe';
  payload: {
    events?: BridgeEventType[];
    elementIds?: string[];
    componentIds?: string[];
  };
}

/**
 * Client message: Unsubscribe from events
 */
export interface WSUnsubscribeMessage extends WSMessageBase {
  type: 'unsubscribe';
  payload: {
    events?: BridgeEventType[];
  };
}

/**
 * Client message: Ping (keepalive)
 */
export interface WSPingMessage extends WSMessageBase {
  type: 'ping';
}

/**
 * Client message: Find elements
 */
export interface WSFindMessage extends WSMessageBase {
  type: 'find';
  payload?: {
    interactiveOnly?: boolean;
    includeState?: boolean;
    selector?: string;
  };
}

/**
 * Client message: Discover elements (deprecated)
 * @deprecated Use WSFindMessage instead
 */
export interface WSDiscoverMessage extends WSMessageBase {
  type: 'discover';
  payload?: {
    interactiveOnly?: boolean;
    includeState?: boolean;
    selector?: string;
  };
}

/**
 * Client message: Get element details
 */
export interface WSGetElementMessage extends WSMessageBase {
  type: 'getElement';
  payload: {
    elementId: string;
    includeState?: boolean;
  };
}

/**
 * Client message: Get full snapshot
 */
export interface WSGetSnapshotMessage extends WSMessageBase {
  type: 'getSnapshot';
}

/**
 * Client message: Execute action on element
 */
export interface WSExecuteActionMessage extends WSMessageBase {
  type: 'executeAction';
  payload: {
    elementId: string;
    action: {
      action: string;
      params?: Record<string, unknown>;
      waitOptions?: WaitOptions | null;
    };
  };
}

/**
 * Client message: Execute component action
 */
export interface WSExecuteComponentActionMessage extends WSMessageBase {
  type: 'executeComponentAction';
  /**
   * The whole {@link ComponentActionRequest} plus the component it names.
   *
   * Typed as the request itself rather than a hand-written copy of its fields:
   * a copy is how `timeoutMs` (the only cancellation a WebSocket caller has)
   * and later `verifyEffect` went missing from this channel. Both WS handlers
   * (`ui-bridge` and `ui-bridge-server`, which imports this type) hand the
   * request fields on, and the executor validates them.
   */
  payload: ComponentActionRequest & { componentId: string };
}

/**
 * Client message: Execute workflow
 */
export interface WSExecuteWorkflowMessage extends WSMessageBase {
  type: 'executeWorkflow';
  payload: {
    workflowId: string;
    params?: Record<string, unknown>;
    streamProgress?: boolean;
    /**
     * Longest wait, in ms, for the run's final verdict before the server
     * answers it `unknown(not_reported)`. Defaults to the server's option
     * (`DEFAULT_WORKFLOW_VERDICT_TIMEOUT_MS`, 25 s, unless configured). Read
     * only when a finite number `>= 0`, clamped to the server's
     * `maxTimeoutMs` (`DEFAULT_WORKFLOW_VERDICT_MAX_TIMEOUT_MS`, 10 min).
     */
    timeoutMs?: number;
  };
}

/**
 * Client message: Get element history from the element event log
 */
export interface WSGetElementHistoryMessage extends WSMessageBase {
  type: 'getElementHistory';
  payload: {
    elementId: string;
    options?: ElementHistoryOptions;
  };
}

/**
 * Client message: Push-based change event from browser tab
 */
export interface WSChangeEventMessage extends WSMessageBase {
  type: 'changeEvent';
  payload: {
    added?: string[];
    removed?: string[];
    modified?: string[];
  };
}

/**
 * Union type for all client messages
 */
/** Recording: Start recording session */
export interface WSRecordingStartMessage extends WSMessageBase {
  type: 'recording:start';
  payload?: {
    config?: {
      debounceMs?: number;
      maxCaptures?: number;
      filterUnregistered?: boolean;
      keystrokeCoalesceMs?: number;
      autoSaveIntervalMs?: number;
    };
  };
}

/** Recording: Stop recording session */
export interface WSRecordingStopMessage extends WSMessageBase {
  type: 'recording:stop';
}

/** Recording: Get recording status */
export interface WSRecordingStatusMessage extends WSMessageBase {
  type: 'recording:status';
}

/** Recording: Auto-save partial export data for crash recovery */
export interface WSRecordingAutoSaveMessage extends WSMessageBase {
  type: 'recording:autosave';
  payload?: {
    exportData?: import('../recording/types').CooccurrenceExportData;
  };
}

/** Recording: Recover last auto-saved export data */
export interface WSRecordingRecoverMessage extends WSMessageBase {
  type: 'recording:recover';
}

export type WSClientMessage =
  | WSSubscribeMessage
  | WSUnsubscribeMessage
  | WSPingMessage
  | WSFindMessage
  | WSDiscoverMessage
  | WSGetElementMessage
  | WSGetSnapshotMessage
  | WSExecuteActionMessage
  | WSExecuteComponentActionMessage
  | WSExecuteWorkflowMessage
  | WSGetElementHistoryMessage
  | WSChangeEventMessage
  | WSRecordingStartMessage
  | WSRecordingStopMessage
  | WSRecordingStatusMessage
  | WSRecordingAutoSaveMessage
  | WSRecordingRecoverMessage;

/**
 * Server message: Welcome (sent on connection)
 */
export interface WSWelcomeMessage extends WSMessageBase {
  type: 'welcome';
  payload: {
    version: string;
    features: UIBridgeFeatures;
    clientId: string;
  };
}

/**
 * Server message: Pong (response to ping)
 */
export interface WSPongMessage extends WSMessageBase {
  type: 'pong';
}

/**
 * Server message: Subscription confirmed
 */
export interface WSSubscribedMessage extends WSMessageBase {
  type: 'subscribed';
  payload: {
    events: BridgeEventType[];
  };
}

/**
 * Server message: Unsubscription confirmed
 */
export interface WSUnsubscribedMessage extends WSMessageBase {
  type: 'unsubscribed';
  payload: {
    events: BridgeEventType[];
  };
}

/**
 * Server message: Event notification
 */
export interface WSEventMessage extends WSMessageBase {
  type: 'event';
  payload: BridgeEvent;
}

/**
 * Server message: Response to a request
 */
export interface WSResponseMessage<T = unknown> extends WSMessageBase {
  type: 'response';
  requestId: string;
  payload: {
    success: boolean;
    data?: T;
    error?: string;
  };
}

/**
 * Server message: Error
 */
export interface WSErrorMessage extends WSMessageBase {
  type: 'error';
  requestId?: string;
  payload: {
    code: string;
    message: string;
    details?: unknown;
  };
}

/**
 * Server message: the workflow an `executeWorkflow` request started is
 * running on the runner, with its id. Sent once, before the server waits for
 * the run's final verdict, so a client that gives up waiting still knows the
 * run it started (`UIBridgeRequestError.runId`).
 */
export interface WSWorkflowStartedMessage extends WSMessageBase {
  type: 'workflowStarted';
  requestId: string;
  payload: {
    workflowId: string;
    runId: string;
  };
}

/**
 * Server message: Workflow progress update
 */
export interface WSWorkflowProgressMessage extends WSMessageBase {
  type: 'workflowProgress';
  requestId: string;
  payload: {
    workflowId: string;
    currentStep: number;
    totalSteps: number;
    step: {
      id: string;
      type: string;
      status: 'pending' | 'running' | 'completed' | 'failed';
    };
    stepResult?: unknown;
    error?: string;
  };
}

/**
 * Union type for all server messages
 */
export type WSServerMessage =
  | WSWelcomeMessage
  | WSPongMessage
  | WSSubscribedMessage
  | WSUnsubscribedMessage
  | WSEventMessage
  | WSResponseMessage
  | WSErrorMessage
  | WSWorkflowProgressMessage
  | WSWorkflowStartedMessage;

/**
 * WebSocket connection state
 */
export type WSConnectionState = 'connecting' | 'connected' | 'disconnected' | 'reconnecting';

/**
 * WebSocket client configuration
 */
export interface WSClientConfig {
  /** WebSocket server URL */
  url: string;
  /**
   * Stable tab/client id (e.g. the persisted `__uiBridge_tabId`). When set, it
   * is sent to the server as a `?tabId=` query param on every (re)connect so
   * the server resumes this tab's identity instead of minting a new id each
   * time — keeping `?tabId=` command routing stable across reconnects.
   */
  tabId?: string;
  /** Auto-reconnect on disconnect */
  autoReconnect?: boolean;
  /** Reconnect delay in milliseconds */
  reconnectDelay?: number;
  /** Maximum reconnect attempts (0 = infinite) */
  maxReconnectAttempts?: number;
  /** Ping interval in milliseconds (0 = disabled) */
  pingInterval?: number;
  /** Connection timeout in milliseconds */
  connectionTimeout?: number;
}

/**
 * Subscription options for WebSocket client
 */
export interface WSSubscriptionOptions {
  /** Event types to subscribe to */
  events?: BridgeEventType[];
  /** Filter by element IDs */
  elementIds?: string[];
  /** Filter by component IDs */
  componentIds?: string[];
}

// ============================================================================
// Accessibility Types
// ============================================================================

/**
 * ARIA checked state (can be boolean or 'mixed' for indeterminate)
 */
export type AriaCheckedState = boolean | 'mixed';

// ============================================================================
// Design Review Types
// ============================================================================

/**
 * Extended computed styles for design review (~40 design-relevant CSS properties).
 * Separate from ElementState.computedStyles to keep normal snapshots lightweight.
 */
export interface ExtendedComputedStyles {
  // Layout
  display: string;
  position: string;
  boxSizing: string;
  width: string;
  height: string;
  minWidth: string;
  maxWidth: string;
  minHeight: string;
  maxHeight: string;
  margin: string;
  marginTop: string;
  marginRight: string;
  marginBottom: string;
  marginLeft: string;
  padding: string;
  paddingTop: string;
  paddingRight: string;
  paddingBottom: string;
  paddingLeft: string;
  overflow: string;
  overflowX: string;
  overflowY: string;

  // Flex/Grid
  flexDirection: string;
  flexWrap: string;
  justifyContent: string;
  alignItems: string;
  alignSelf: string;
  gap: string;
  gridTemplateColumns: string;
  gridTemplateRows: string;

  // Typography
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  lineHeight: string;
  letterSpacing: string;
  textAlign: string;
  textTransform: string;
  textDecoration: string;
  color: string;

  // Visual
  backgroundColor: string;
  backgroundImage: string;
  border: string;
  borderRadius: string;
  boxShadow: string;
  opacity: string;
  outline: string;

  // Effects
  transform: string;
  transition: string;
  cursor: string;
  zIndex: string;
  visibility: string;
  pointerEvents: string;
}

/**
 * Interaction state name for state variation capture
 */
export type InteractionStateName =
  | 'default'
  | 'hover'
  | 'focus'
  | 'focus-visible'
  | 'active'
  | 'disabled';

/**
 * Why an element did not count as holding focus.
 * - `'not_focused'`: `el.focus()` did not land on it (a non-focusable,
 *   disabled or inert element, or a focus handler that moved focus elsewhere).
 * - `'document_unfocused'`: it IS the focused element of its document, but the
 *   document does not have focus (`document.hasFocus()` is `false`: another
 *   window or app is in front), or, in a frame, the frame element does not
 *   hold focus in its parent. The browser draws no focus ring then.
 */
export type FocusNotHeldReason = 'not_focused' | 'document_unfocused';

/**
 * A caveat on a FORCED `focus-visible` entry. `'document_unfocused'`: the
 * element was the focused element of its document, but the document (or its
 * frame) had no focus — typically a background window. The ring was forced and
 * the rules the rewrite reaches applied, but any rule that also needs the real
 * `:focus` (for example `:focus:focus-visible`) could not match.
 */
export type FocusCaveat = 'document_unfocused';

/**
 * Whether the browser's own `:focus-visible` matched an element while the
 * inspector held it focused. A {@link FocusNotHeldReason} when the element did
 * not hold focus: there is no focus appearance to classify. `'unknown'` when
 * the match could not be read (an engine without the selector makes `matches`
 * throw). None of these is ever reported as `false`, which means the
 * pointer-focus appearance.
 */
export type FocusVisibleMatch = boolean | FocusNotHeldReason | 'unknown';

/**
 * Style diff entry: a property that changed from default state
 */
export interface StyleDiff {
  property: string;
  defaultValue: string;
  stateValue: string;
}

/**
 * Styles captured in a specific interaction state
 */
export interface StateStyles {
  state: InteractionStateName;
  styles: ExtendedComputedStyles;
  diffFromDefault: StyleDiff[];
  /**
   * Present on the `focus` entry only: whether the browser's own
   * `:focus-visible` matched while `el.focus()` held the element, read by
   * `el.matches(':focus-visible')` before the focus was restored. `false`
   * means the `focus` entry's styles are the `:focus`-without-`:focus-visible`
   * appearance (Chromium answers `false` to a programmatic focus that follows
   * a pointer focus); the `focus-visible` entry forces the other appearance.
   * `'not_focused'`: the focus never landed, so the entry's styles are the
   * unfocused ones. `'document_unfocused'`: the focus landed but the document
   * (or its frame) has no focus, so no focus ring is drawn.
   */
  focusVisible?: FocusVisibleMatch;
  /**
   * Present on the `focus-visible` entry only: whether `:focus-visible` was
   * forced, decided at apply time right after `el.focus()`. `false` means the
   * focus did not land and nothing was forced (`notForcedReason`). It is
   * `true` when the focus landed, even in a document or frame without focus;
   * `focusCaveat` then says so.
   */
  forced?: boolean;
  /**
   * Present on the `focus-visible` entry when `forced` is `false`:
   * `'not_focused'` — the focus did not land, so the element can never draw a
   * focus ring.
   */
  notForcedReason?: 'not_focused';
  /**
   * Present on the `focus-visible` entry when it was forced while the document
   * or its frame had no focus: see {@link FocusCaveat}. It is fixed when the
   * state is applied, while `focused` is read later, with the styles, so the
   * two can disagree: `focused` is usually `false` alongside the caveat, but
   * can be `true` if the window gained focus in between (and `focused` can be
   * `false` without the caveat if the window lost focus, or something moved
   * the focus, in between).
   */
  focusCaveat?: FocusCaveat;
  /**
   * Present on the `focus-visible` entry only: whether the element held focus
   * when its styles were read (after the force and a frame). `forced: true`
   * with `focused: false` means the focus moved away in between (a focus
   * handler, an app timer): the styles carry the forced ring without focus.
   */
  focused?: boolean;
}

/**
 * Pseudo-element computed styles
 */
export interface PseudoElementStyles {
  selector: '::before' | '::after';
  content: string;
  styles: Partial<ExtendedComputedStyles>;
}

/**
 * How one design property value relates to the page's design tokens (CSS
 * custom properties). See `ai/design-tokens.ts` for the full rules.
 */
export interface TokenAttribution {
  /**
   * Tokens a declaration that applies to the element references with `var()`
   * for this property, and whose resolved value the computed value equals (the
   * declaration won the cascade).
   */
  derived?: string[];
  /** `derived` through an ancestor's declaration of this inherited property. */
  via?: 'inherited';
  /** `derived` through `calc()`, another function, or a multi-value shorthand. */
  expression?: true;
  /**
   * Tokens such declarations reference when none of them computes to the
   * element's value (and they are comparable): they lost the cascade.
   */
  overridden?: string[];
  /**
   * Tokens such declarations reference when none could be compared with the
   * element's value (a percentage without layout, a token that does not
   * resolve). Neither derived nor overridden.
   */
  unverified?: string[];
  /**
   * Tokens of a compatible family whose root value equals this computed value
   * (at most 8). Can be coincidence.
   */
  matches?: string[];
  /** How many tokens matched, when more than `matches` lists. */
  matchCount?: number;
  /** An inherited property whose value comes unchanged from the parent, from no token. */
  inherited?: true;
  /**
   * With `inherited`, where the value came from: `literal` (an ancestor
   * declares it without `var()`), `initial` (no author declaration: the
   * user-agent default), or `unknown` (an ancestor's `var()` could not be
   * confirmed, or the walk stopped at its depth cap).
   */
  inheritedFrom?: 'literal' | 'initial' | 'unknown';
}

/** Per design property, its token attribution; a property with none is absent. */
export type TokenMatches = Partial<Record<keyof ExtendedComputedStyles, TokenAttribution>>;

/**
 * Full design data for a single element
 */
export interface ElementDesignData {
  elementId: string;
  label?: string;
  type: string;
  styles: ExtendedComputedStyles;
  stateVariations?: StateStyles[];
  pseudoElements?: PseudoElementStyles[];
  /**
   * Custom properties the element itself declares (by rule or inline). Tokens
   * from the root and from ancestor scopes are reported once per response
   * (`tokens`, `scopes`), not repeated per element.
   */
  customProperties?: Record<string, string>;
  /**
   * Token attribution of the element's design properties, present when the
   * element was read with a stylesheet index (every design route does). An
   * empty object means no property relates to a token.
   */
  tokenMatches?: TokenMatches;
  /**
   * The token scopes (ancestors that re-declare tokens) the element sits in,
   * outermost first; ids into the response's `scopes`.
   */
  tokenScopes?: string[];
  /**
   * `uncovered` when the element is outside the indexed document (a shadow
   * tree, or detached), so its tokens were not analysed.
   */
  tokenAnalysis?: 'uncovered';
  className?: string;
  classes?: string[];
  rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /**
   * The element's place in the page, read only for `/design/evaluate` (the
   * structural quality metrics read it; `collectDesignData` with
   * `structure: true`). Absent on every other design route, and on design data
   * a caller built by hand — a metric that needs it then reports what it could
   * not measure instead of a score it did not earn.
   */
  structure?: ElementStructure;
}

/** The kind of functional group an element belongs to (`ElementStructure.group`). */
export type QualityGroupKind =
  | 'search'
  | 'form'
  | 'table'
  | 'toolbar'
  | 'dialog'
  | 'nav'
  | 'list'
  | 'region';

/**
 * Why an element is not rendered (`ElementStructure.hiddenReason`): the
 * canonical visibility verdict's `hidden` (display none, visibility hidden,
 * opacity 0 on it or an ancestor) and `no-layout` (no box), plus `clipped` for
 * an element an ancestor's overflow clips away entirely with no scroll to
 * bring it back (the visually-hidden pattern), and `detached`.
 */
export type QualityHiddenReason = 'hidden' | 'no-layout' | 'clipped' | 'detached';

/**
 * Structure the quality metrics read beside an element's rect and styles:
 * whether it is rendered, its nearest registered ancestor, its scroll extent,
 * its scrubbed text (text-bearing elements only), and the functional group
 * (form, search, table, ...) it sits in. All rects are viewport-relative, as
 * `ElementDesignData.rect` is.
 */
export interface ElementStructure {
  /** Lower-case tag name. */
  tagName: string;
  /** Computed ARIA role, when one resolves. */
  role?: string;
  /** The nearest ancestor that is also in the evaluated batch. */
  parentId?: string;
  /**
   * False when the element is not rendered (see `hiddenReason`). An element
   * that is rendered but outside the viewport is `true`: off-screen is a
   * position, not a visibility.
   */
  visible: boolean;
  hiddenReason?: QualityHiddenReason;
  /** Share of the element another element paints over, 0-100 (in-viewport elements only). */
  occludedPct?: number;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
  /** Computed `text-overflow` (`clip`, `ellipsis`, ...). */
  textOverflow?: string;
  /** An ancestor below the page root scrolls or clips horizontally, registered or not. */
  insideHorizontalScroller?: boolean;
  /** A direct DOM child is a table or grid (tag `table`, role table/grid/treegrid), registered or not. */
  holdsGridDirectly?: boolean;
  /**
   * Whether a truncated value has a way back to its full form that a sighted
   * reader can reach: a non-blank `title` on the element itself, or an
   * enclosing (or own) `<abbr>` with a non-blank `title`. The attribute value
   * is checked for non-blankness only; no text is emitted. An `aria-label` is
   * not one: it reaches assistive technology only and never shows the clipped
   * text.
   */
  fullValueRecovery?: { title: boolean; abbr: boolean };
  /**
   * Whitespace-normalised text, read through the redaction-safe reader
   * (`readScrubbedText`) and capped; only for text-bearing elements (headings,
   * paragraphs, labels, header cells, captions, buttons, links, selects). The redaction
   * sentinel when the element is inside a redaction boundary.
   */
  text?: string;
  /** The `type` attribute of a `button` or `input`. */
  controlType?: string;
  /**
   * The `aria-level` attribute (1-6) of an element with role `heading`, when
   * it parses; a heading level for a non-`h1`-`h6` heading
   * (`<div role="heading" aria-level="2">`).
   */
  ariaLevel?: number;
  /**
   * The nearest landmark ancestor in the DOM (the element itself included),
   * registered or not; null when none. Starts from the density metric's rule
   * (`density/structure.ts` `landmarkOfRole` / `landmarkOfTag`: an explicit
   * landmark role wins; a `header` / `footer` is banner / contentinfo only
   * outside `article`/`aside`/`main`/`nav`/`section`), plus role-aware
   * ancestor scoping that density's tag-only input cannot see (an ancestor's
   * explicit sectioning role scopes; any other explicit role, `none` /
   * `presentation` / `generic` included, removes its tag's scoping).
   * Collection sets it on every element, so absent means "not collected",
   * never "no landmark".
   *
   * Contract for design data built or posted by a producer other than this
   * package's collection: set `landmark` on every element whose ancestry you
   * know. It is the ONLY ancestry the quality metrics read for page chrome —
   * `parentId` is not walked (the primary-content and disproportionate-space
   * metrics stopped deriving chrome from the registered parent chain). So a
   * leaf posted with `parentId` pointing into a registered `header` / `nav`
   * but no `landmark` is classified by its own tag, role and group alone, and
   * counts as prose / other, not chrome, in `primary-below-fold`'s `above`
   * partition (the score is unaffected). Send `null` for a known "no
   * landmark"; leave it absent only when the ancestry is genuinely unknown.
   */
  landmark?: DensityLandmark | null;
  /** The nearest functional group ancestor (or the element itself). */
  group?: {
    /** The group element's registered id, else `<kind>#<n>` in document order. */
    key: string;
    kind: QualityGroupKind;
    rect: { x: number; y: number; width: number; height: number };
    /** The group's accessible label, or its labelled section's, scrubbed. */
    label?: string;
    /**
     * A `list` group's item count, of rendered items only: the `li` /
     * `role=listitem` elements whose nearest list is this one (a nested list's
     * items, and those of a `ul[role=menu]` inside it, are not counted), or for
     * a `role=feed` its top-level `article` / `role=article` children, else
     * every top-level child. Absent on every other kind, and on design data a
     * caller built by hand — a list without it is not ranked as the primary
     * content (its items were not read).
     */
    itemCount?: number;
    /**
     * True on a `list` group that sits inside another list group (a tag list in a
     * result card). The enclosing list is found by walking outward past lists too
     * small to be primary content, so a tag list in a 2-item facet list in a
     * 10-item results list is nested in the results, however far out they are.
     */
    nestedInList?: boolean;
    /**
     * True on a `list` group inside the page's own chrome, decided by the
     * list's collected landmark (the same resolver as `landmark`): any
     * landmark but `main` — `banner`, `navigation`, `contentinfo`,
     * `complementary`. So a `header` / `footer` counts only when unscoped (one
     * inside `main`, `article`, `section`, `aside`, `nav` or an ancestor with
     * such a role is not a landmark), and an `aside` always does. A link list
     * there is not the page's answer. A footer no landmark marks is not caught.
     */
    pageChrome?: boolean;
  };
  /**
   * What is painted BEHIND the element, read in the page at collection time
   * (`ai/design-backdrop.ts`): its paint ancestors' backgrounds composited up
   * to the first opaque layer, else the page canvas (`core/page-canvas.ts`).
   * The element's own background is NOT folded in; the metrics composite it.
   * Absent means "not read" (hand-built design data, `ui-bridge-native`),
   * never "white".
   */
  backdrop?: ElementBackdrop;
}

/**
 * `ElementStructure.backdrop`.
 *
 * - `color`: an opaque `rgb()` colour. `from: 'ancestor'` — a painted paint
 *   ancestor resolved it (the body included, when the root paints and so the
 *   body's background is not propagated to the canvas); `'canvas'` — the walk
 *   reached the canvas, painted by the root's or (with a transparent root) the
 *   body's background; `'canvasDefault'` — nothing painted, so it is the
 *   `Canvas` colour of the root's `color-scheme`. `groupOpacity` is the
 *   product of the `opacity` of the element and every paint ancestor between
 *   it and the resolved layer (`body` and `html` included); a
 *   reader flattens the element's own paint first (its text over its own
 *   fill), then fades that group by it over `color`
 *   (`specs/quality/backdrop.ts` `throughBackdrop`; exact when the faded
 *   ancestors paint nothing themselves, an approximation when one also paints).
 * - `unmeasured`: no colour is claimed. `image` — a layer reached carries a
 *   `background-image` (it paints above its own colour); `unparseable` — a
 *   layer's colour, or the page's, is outside the colour grammar; `escapes` —
 *   the element, or an out-of-flow (`absolute` / `fixed`) ancestor below the
 *   resolved layer, is outside the box of a painted layer between it and the
 *   resolved layer (that layer included), so that paint is not under it; or
 *   it, or such an
 *   ancestor, is `position: fixed` over the canvas (scrolled content passes
 *   under it); or it sits in the top layer with no paint parent. An
 *   `absolute` element over the canvas is measured: the canvas has no box and
 *   lies under the whole page, so ordinary page content is not flagged.
 *
 * Blind spot: the walk follows paint ANCESTORS only. A foreign layer that is
 * not an ancestor (a positioned sibling underneath, an in-flow element over a
 * negatively z-indexed sibling) is not seen; out-of-flow elements are caught
 * by `escapes`, in-flow ones are read from their ancestors. `contrast_meets_wcag`
 * hit-tests the paint stack instead.
 */
export type ElementBackdrop =
  | {
      kind: 'color';
      /** `rgb(r, g, b)`, channels rounded. */
      color: string;
      from: 'ancestor' | 'canvas' | 'canvasDefault';
      groupOpacity: number;
      /**
       * The exact chain, served only when `groupOpacity < 1` (with every
       * opacity 1 the chain is exactly "the element's pixel over `color`").
       * An affine map on PREMULTIPLIED `[r, g, b, a]` (channels 0-255, alpha
       * 0-1): `shown = m·v + c`, `m` a row-major 4x4. Its input `v` is the
       * element's own isolated pixel — its content composited over its own
       * fill, BEFORE its own opacity; the map applies the element's own
       * opacity and every ancestor's fill and opacity up to the canvas. `c`
       * is the map of nothing, the unrounded `color`. Entries are rounded to 6
       * decimals (at most 228 bytes for the whole backdrop). Without it a reader fades by `groupOpacity` over
       * `color`, exact only when the faded ancestors paint nothing. A map that
       * is present but not 16 + 4 finite numbers is a corrupt backdrop: the
       * metrics count it unmeasured (`unparseable`), never read it as zeros.
       */
      map?: { m: number[]; c: number[] };
    }
  | { kind: 'unmeasured'; reason: 'image' | 'unparseable' | 'escapes' };

/**
 * Design snapshot at a specific viewport width
 */
export interface ResponsiveSnapshot {
  viewportWidth: number;
  viewportLabel?: string;
  elements: ElementDesignData[];
  timestamp: number;
}

/**
 * Accessibility information for a UI element
 */
export interface ElementAccessibility {
  /** The element's computed role (explicit or implicit) */
  role: string;
  /** Computed accessible name following ARIA name computation */
  accessibleName?: string;
  /** Computed accessible description */
  accessibleDescription?: string;
  /** Value of aria-label attribute */
  ariaLabel?: string;
  /** Value of aria-labelledby attribute */
  ariaLabelledBy?: string;
  /** Value of aria-describedby attribute */
  ariaDescribedBy?: string;
  /** Whether element is expanded (for expandable elements) */
  ariaExpanded?: boolean;
  /** Whether element is selected (for selectable elements) */
  ariaSelected?: boolean;
  /** Checked state (for checkboxes, can be true/false/'mixed') */
  ariaChecked?: AriaCheckedState;
  /** Whether element is hidden from accessibility tree */
  ariaHidden?: boolean;
  /** Whether element is disabled via aria-disabled */
  ariaDisabled?: boolean;
  /** Whether element is required (for form inputs) */
  ariaRequired?: boolean;
  /** Current aria-live value for live regions */
  ariaLive?: 'off' | 'polite' | 'assertive';
  /** Tab index value */
  tabIndex: number;
  /** Whether element is in the tab order (tabindex >= 0 or naturally focusable) */
  isInTabOrder: boolean;
  /** Whether element can receive keyboard focus */
  isKeyboardAccessible: boolean;
  /** The implicit role based on element type (before explicit role override) */
  implicitRole?: string;
  /** Whether element has an explicit role attribute */
  hasExplicitRole: boolean;
}

/**
 * WCAG conformance level
 */
export type WCAGLevel = 'A' | 'AA' | 'AAA';

/**
 * Accessibility issue severity
 */
export type AccessibilitySeverity = 'critical' | 'serious' | 'moderate' | 'minor';

/**
 * An accessibility issue found during validation
 */
export interface AccessibilityIssue {
  /** Unique identifier for this issue instance */
  id: string;
  /** The WCAG success criterion this issue relates to (e.g., "4.1.2") */
  wcagCriterion: string;
  /** How severe this issue is */
  severity: AccessibilitySeverity;
  /** WCAG conformance level this criterion belongs to */
  level: WCAGLevel;
  /** Human-readable description of the issue */
  message: string;
  /** ID of the element with the issue */
  elementId: string;
  /** Selector to find the element */
  elementSelector?: string;
  /** Suggested fix for the issue */
  suggestion: string;
  /** The rule ID that detected this issue */
  ruleId: string;
}

/**
 * Accessibility validation report
 */
// Re-export fingerprint types for convenience
export type { ElementFingerprintData, RepeatPatternData } from './element-fingerprint';

export interface AccessibilityReport {
  /** When the validation was performed */
  timestamp: number;
  /** URL of the page that was validated */
  url: string;
  /** Number of elements that were scanned */
  elementsScanned: number;
  /** All issues found during validation */
  issues: AccessibilityIssue[];
  /** Number of checks that passed */
  passedCount: number;
  /** Number of checks that failed */
  failedCount: number;
  /** Whether the page meets WCAG 2.1 Level A */
  meetsWCAG_A: boolean;
  /** Whether the page meets WCAG 2.1 Level AA */
  meetsWCAG_AA: boolean;
  /** Human-readable summary of the validation */
  summary: string;
  /** Duration of the validation in milliseconds */
  durationMs: number;
}
