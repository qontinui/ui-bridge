/**
 * The comparable design snapshot (`ui-bridge/design-snapshot@1`) — the one
 * input shape `/design/compare` and `/design/style-fingerprint` measure.
 *
 * `/design/snapshot` returns bare `ElementDesignData[]`: no viewport, no
 * scroll offset, no role, no parentage, and viewport-relative rects. A
 * comparison needs more, so this module defines a versioned envelope that
 * carries them, a projection of full design data down to the style
 * properties a dimension reads (`toCompareSnapshot`, which bounds payload
 * size), and a normaliser that accepts the envelope, a bare element array or
 * `{ elements, viewport? }` and refuses anything else
 * (`normalizeCompareSnapshot`).
 *
 * Plan: 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style
 * (D2, D9). Pure: no DOM access.
 */

import type {
  ElementBackdrop,
  ElementDesignData,
  ExtendedComputedStyles,
  QualityHiddenReason,
} from '../core/types';
import { exclusionReason, type ExclusionReason } from './quality/geometry';
import { REDACTED_VALUE } from '../core/redaction';

// ============================================================================
// Schema
// ============================================================================

/** The envelope's schema string. Any other string is refused, never read best-effort. */
export const DESIGN_SNAPSHOT_SCHEMA = 'ui-bridge/design-snapshot@1';

/**
 * The style properties a compare dimension or a fingerprint component reads
 * (D2 "Read set"). `toCompareSnapshot` keeps these and drops the rest.
 */
export const COMPARE_READ_SET = [
  // Layout
  'display',
  'position',
  'visibility',
  'opacity',
  'width',
  'height',
  'marginTop',
  'marginRight',
  'marginBottom',
  'marginLeft',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'gap',
  'flexDirection',
  'gridTemplateColumns',
  // Type
  'fontFamily',
  'fontSize',
  'fontWeight',
  'lineHeight',
  'letterSpacing',
  'textTransform',
  // Visual
  'color',
  'backgroundColor',
  'backgroundImage',
  'border',
  'borderRadius',
  'boxShadow',
  'outline',
] as const satisfies ReadonlyArray<keyof ExtendedComputedStyles>;

export type CompareStyleProperty = (typeof COMPARE_READ_SET)[number];

/** Labels feed matching only; longer text is cut to this many characters (D2 "Labels"). */
export const COMPARE_LABEL_MAX = 80;

/**
 * The most elements one envelope may carry, and the most one SIDE of a
 * compare body may carry across all its envelopes (a multi-viewport array
 * included). Over-cap input is refused naming the cap, never truncated.
 *
 * Derived (D9), not chosen: the heaviest fixture element in
 * `__tests__/design-snapshot.test.ts` (a long Chrome font stack, a four-layer Tailwind
 * shadow, a 3-track grid, an 80-character label and a backdrop with its
 * opacity map) serialises to {@link COMPARE_ELEMENT_BYTES_MEASURED} bytes, so two
 * sides at this cap plus {@link COMPARE_ENVELOPE_OVERHEAD_BYTES} of envelope
 * overhead fit under {@link COMPARE_BODY_BUDGET_BYTES} (4 MiB — headroom under
 * the SDK server's 10 MiB `MAX_BODY_BYTES` and the runner's limit). The test
 * recomputes it from the fixture and fails when the two disagree.
 */
export const MAX_COMPARE_ELEMENTS = 1170;

/** The byte budget two capped sides must fit under (D9): 4 MiB. */
export const COMPARE_BODY_BUDGET_BYTES = 4 * 1024 * 1024;

/** Envelope overhead reserved per body (both envelopes' headers and options). */
export const COMPARE_ENVELOPE_OVERHEAD_BYTES = 16 * 1024;

/** Serialised bytes of the heaviest fixture element, as measured by the D9 test. */
export const COMPARE_ELEMENT_BYTES_MEASURED = 1785;

/** The most envelopes one side may carry (D4 multi-viewport). */
export const MAX_COMPARE_VIEWPORTS = 4;

export type CompareColorScheme = 'light' | 'dark' | 'unknown';

export interface CompareViewport {
  width: number;
  height: number;
  devicePixelRatio: number;
  colorScheme: CompareColorScheme;
}

/** One element of the comparable snapshot. */
export interface CompareElement {
  elementId: string;
  type: string;
  /** Explicit or computed ARIA role, when one was read. */
  role?: string;
  /** Already scrubbed, at most {@link COMPARE_LABEL_MAX} characters. A matching input only. */
  label?: string;
  /** Nearest SAMPLED DOM ancestor (live capture only). */
  parentId?: string;
  /**
   * The collected visibility verdict (`ElementStructure.hiddenReason`), when
   * the capture read one and the element is not rendered. Absent means the
   * element's own styles and rect decide (`exclusionReason`'s fallback).
   */
  hiddenReason?: QualityHiddenReason;
  /** What is painted behind the element (`ElementStructure.backdrop`), when read. */
  backdrop?: ElementBackdrop;
  /** Document coordinates when `coordinateSpace` is `document`. */
  rect: { x: number; y: number; width: number; height: number };
  styles: Partial<Record<CompareStyleProperty, string>>;
}

/** The comparable snapshot envelope (D2). */
export interface DesignCompareSnapshot {
  schema: typeof DESIGN_SNAPSHOT_SCHEMA;
  /** `null` = not measured: every geometry dimension then answers `unknown` / `viewport-unknown`. */
  viewport: CompareViewport | null;
  /** `null` = not measured. */
  page: { scrollWidth: number; scrollHeight: number } | null;
  coordinateSpace: 'document' | 'viewport-unknown-scroll';
  scope: 'registered' | 'document';
  elementCapReached: boolean;
  rootFontSizePx: number;
  elements: CompareElement[];
}

// ============================================================================
// Errors
// ============================================================================

/**
 * A compare or fingerprint input that does not have a readable shape (an
 * unknown schema string, an over-cap element count, mismatched fingerprint
 * versions). Both transports answer it with `UB-VALIDATION-ERROR`, as they do
 * `StyleInferenceRequestError`.
 */
export class DesignCompareInputError extends Error {
  /** The internal code both transports map onto `UB-VALIDATION-ERROR`. */
  readonly code = 'INVALID_REQUEST';

  constructor(message: string) {
    super(message);
    this.name = 'DesignCompareInputError';
  }
}

/** The internal failure code for `err`: `INVALID_REQUEST` for a malformed input, else the route's. */
export function designCompareFailureCode(err: unknown, routeCode: string): string {
  return err instanceof DesignCompareInputError ? err.code : routeCode;
}

// ============================================================================
// Projection
// ============================================================================

/** The viewport facts a caller may know about a bare capture. */
export interface CompareViewportInput {
  width: number;
  height: number;
  devicePixelRatio?: number;
  colorScheme?: CompareColorScheme;
  /** Scroll offset at capture: with it, rects are moved to document coordinates. */
  scrollX?: number;
  scrollY?: number;
  /** Document scroll extent (`ViewportDimensions.documentWidth/Height`). */
  documentWidth?: number;
  documentHeight?: number;
}

export interface CompareSnapshotContext {
  viewport?: CompareViewportInput | null;
  scope?: 'registered' | 'document';
  elementCapReached?: boolean;
  rootFontSizePx?: number;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function projectStyles(styles: unknown): Partial<Record<CompareStyleProperty, string>> {
  const out: Partial<Record<CompareStyleProperty, string>> = {};
  if (typeof styles !== 'object' || styles === null) return out;
  const source = styles as Record<string, unknown>;
  for (const key of COMPARE_READ_SET) {
    const v = source[key];
    if (typeof v === 'string') out[key] = v;
  }
  return out;
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v !== '';
}

const BACKDROP_FROM = ['ancestor', 'canvas', 'canvasDefault'] as const;
const BACKDROP_UNMEASURED = ['image', 'unparseable', 'escapes'] as const;

function finiteArray(v: unknown, length: number): v is number[] {
  return Array.isArray(v) && v.length === length && v.every(isFiniteNumber);
}

/**
 * The backdrop as `ElementBackdrop` describes it, rebuilt from its known
 * fields only (extra keys are dropped), or undefined when its shape is not
 * one of the two kinds. A `map` that is present but not 16 + 4 finite numbers
 * is a corrupt backdrop (`ElementBackdrop` contract): it becomes
 * `{ kind: 'unmeasured', reason: 'unparseable' }`, never a clean colour.
 */
export function readBackdrop(raw: unknown): ElementBackdrop | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const b = raw as Record<string, unknown>;
  if (b.kind === 'unmeasured') {
    return BACKDROP_UNMEASURED.includes(b.reason as (typeof BACKDROP_UNMEASURED)[number])
      ? { kind: 'unmeasured', reason: b.reason as (typeof BACKDROP_UNMEASURED)[number] }
      : undefined;
  }
  if (b.kind !== 'color') return undefined;
  if (typeof b.color !== 'string' || b.color.trim() === '') return undefined;
  if (!BACKDROP_FROM.includes(b.from as (typeof BACKDROP_FROM)[number])) return undefined;
  if (!isFiniteNumber(b.groupOpacity)) return undefined;
  const out: ElementBackdrop = {
    kind: 'color',
    color: b.color,
    from: b.from as (typeof BACKDROP_FROM)[number],
    groupOpacity: b.groupOpacity,
  };
  if (b.map === undefined) return out;
  const map = b.map as Record<string, unknown> | null;
  if (map === null || typeof map !== 'object' || !finiteArray(map.m, 16) || !finiteArray(map.c, 4))
    return { kind: 'unmeasured', reason: 'unparseable' };
  out.map = { m: [...map.m], c: [...map.c] };
  return out;
}

/**
 * The label as matching reads it, or undefined. A label carrying the
 * redaction sentinel (a `data-bridge-redact` element's scrubbed text) is
 * dropped: two redacted elements would otherwise pair by the sentinel, and
 * redacted text must never match anything (§4.6).
 */
function cutLabel(label: string | undefined): string | undefined {
  if (typeof label !== 'string') return undefined;
  const trimmed = label.trim();
  if (trimmed === '' || trimmed.includes(REDACTED_VALUE)) return undefined;
  return trimmed.length > COMPARE_LABEL_MAX ? trimmed.slice(0, COMPARE_LABEL_MAX) : trimmed;
}

/**
 * Project full design data down to the comparable snapshot.
 *
 * - `styles` keeps only {@link COMPARE_READ_SET}.
 * - `role`, `parentId`, `hiddenReason` and `backdrop` come from the element's
 *   collected `structure`, when it has one.
 * - The label is the registry label (`el.label`) when present, else the
 *   collected scrubbed text of a LEAF element (no other element names it as
 *   its parent), cut to {@link COMPARE_LABEL_MAX} characters.
 * - With a viewport carrying its scroll offset AND document extent, rects move
 *   to document coordinates (`coordinateSpace: 'document'`); otherwise they are
 *   kept as given and the space is `viewport-unknown-scroll`.
 */
export function toCompareSnapshot(
  elements: readonly ElementDesignData[],
  context: CompareSnapshotContext = {}
): DesignCompareSnapshot {
  const vp = context.viewport ?? null;
  const scrollKnown =
    vp !== null &&
    isFiniteNumber(vp.scrollY) &&
    isFiniteNumber(vp.documentHeight) &&
    isFiniteNumber(vp.documentWidth) &&
    // A zero extent is not a measured page: no area, no height to share.
    vp.documentHeight > 0 &&
    vp.documentWidth > 0;
  const dx = scrollKnown ? (vp.scrollX ?? 0) : 0;
  const dy = scrollKnown ? (vp.scrollY ?? 0) : 0;
  const parents = new Set<string>();
  for (const el of elements) {
    const p = el.structure?.parentId;
    if (p) parents.add(p);
  }
  const out: CompareElement[] = elements.map((el) => {
    const entry: CompareElement = {
      elementId: String(el.elementId),
      type: String(el.type),
      rect: {
        x: el.rect.x + dx,
        y: el.rect.y + dy,
        width: el.rect.width,
        height: el.rect.height,
      },
      styles: projectStyles(el.styles),
    };
    const s = el.structure;
    if (nonEmptyString(s?.role)) entry.role = s.role;
    const label =
      cutLabel(el.label) ?? (s && !parents.has(el.elementId) ? cutLabel(s.text) : undefined);
    if (label !== undefined) entry.label = label;
    if (nonEmptyString(s?.parentId)) entry.parentId = s.parentId;
    if (s && !s.visible) entry.hiddenReason = s.hiddenReason ?? 'hidden';
    const backdrop = readBackdrop(s?.backdrop);
    if (backdrop) entry.backdrop = backdrop;
    return entry;
  });
  return {
    schema: DESIGN_SNAPSHOT_SCHEMA,
    viewport:
      vp === null
        ? null
        : {
            width: vp.width,
            height: vp.height,
            devicePixelRatio: isFiniteNumber(vp.devicePixelRatio) ? vp.devicePixelRatio : 1,
            colorScheme: vp.colorScheme ?? 'unknown',
          },
    page: scrollKnown
      ? { scrollWidth: vp.documentWidth as number, scrollHeight: vp.documentHeight as number }
      : null,
    coordinateSpace: scrollKnown ? 'document' : 'viewport-unknown-scroll',
    scope: context.scope ?? 'registered',
    elementCapReached: context.elementCapReached ?? false,
    rootFontSizePx: isFiniteNumber(context.rootFontSizePx) ? context.rootFontSizePx : 16,
    elements: out,
  };
}

// ============================================================================
// Normalisation
// ============================================================================

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fail(message: string): never {
  throw new DesignCompareInputError(message);
}

function readRect(raw: unknown, where: string): CompareElement['rect'] {
  if (!isObject(raw)) fail(`${where}.rect must be an object`);
  const r = raw;
  for (const k of ['x', 'y', 'width', 'height'] as const) {
    if (!isFiniteNumber(r[k])) fail(`${where}.rect.${k} must be a finite number`);
  }
  return {
    x: r.x as number,
    y: r.y as number,
    width: r.width as number,
    height: r.height as number,
  };
}

const HIDDEN_REASONS: readonly QualityHiddenReason[] = [
  'hidden',
  'no-layout',
  'clipped',
  'detached',
];

function readEnvelopeElement(raw: unknown, where: string): CompareElement {
  if (!isObject(raw)) fail(`${where} must be an object`);
  if (typeof raw.elementId !== 'string' || raw.elementId === '')
    fail(`${where}.elementId must be a non-empty string`);
  if (typeof raw.type !== 'string') fail(`${where}.type must be a string`);
  const el: CompareElement = {
    elementId: raw.elementId,
    type: raw.type,
    rect: readRect(raw.rect, where),
    styles: projectStyles(raw.styles),
  };
  if (typeof raw.role === 'string' && raw.role !== '') el.role = raw.role;
  const label = cutLabel(typeof raw.label === 'string' ? raw.label : undefined);
  if (label !== undefined) el.label = label;
  if (typeof raw.parentId === 'string' && raw.parentId !== '') el.parentId = raw.parentId;
  if (raw.hiddenReason !== undefined) {
    if (!HIDDEN_REASONS.includes(raw.hiddenReason as QualityHiddenReason))
      fail(`${where}.hiddenReason must be one of ${HIDDEN_REASONS.join(', ')}`);
    el.hiddenReason = raw.hiddenReason as QualityHiddenReason;
  }
  const backdrop = readBackdrop(raw.backdrop);
  if (backdrop) el.backdrop = backdrop;
  return el;
}

function checkCap(count: number, where: string): void {
  if (count > MAX_COMPARE_ELEMENTS)
    fail(
      `${where} carries ${count} elements; the cap is MAX_COMPARE_ELEMENTS = ${MAX_COMPARE_ELEMENTS}`
    );
}

function readEnvelope(raw: Record<string, unknown>): DesignCompareSnapshot {
  if (raw.schema !== DESIGN_SNAPSHOT_SCHEMA)
    fail(
      `unknown snapshot schema ${JSON.stringify(raw.schema)}; expected "${DESIGN_SNAPSHOT_SCHEMA}"`
    );
  let viewport: CompareViewport | null = null;
  if (raw.viewport !== null && raw.viewport !== undefined) {
    const v = raw.viewport;
    if (!isObject(v) || !isFiniteNumber(v.width) || !isFiniteNumber(v.height))
      fail('snapshot.viewport must be null or { width, height, devicePixelRatio, colorScheme }');
    const scheme = v.colorScheme;
    if (scheme !== undefined && scheme !== 'light' && scheme !== 'dark' && scheme !== 'unknown')
      fail('snapshot.viewport.colorScheme must be light, dark or unknown');
    viewport = {
      width: v.width,
      height: v.height,
      devicePixelRatio: isFiniteNumber(v.devicePixelRatio) ? v.devicePixelRatio : 1,
      colorScheme: (scheme as CompareColorScheme | undefined) ?? 'unknown',
    };
  }
  let page: DesignCompareSnapshot['page'] = null;
  if (raw.page !== null && raw.page !== undefined) {
    const p = raw.page;
    if (!isObject(p) || !isFiniteNumber(p.scrollWidth) || !isFiniteNumber(p.scrollHeight))
      fail('snapshot.page must be null or { scrollWidth, scrollHeight }');
    // A zero or negative extent has no area and no height to take a share or
    // a ratio of: refused rather than read as Infinity.
    if (p.scrollWidth <= 0 || p.scrollHeight <= 0)
      fail('snapshot.page.scrollWidth and scrollHeight must be greater than 0 (or page null)');
    page = { scrollWidth: p.scrollWidth, scrollHeight: p.scrollHeight };
  }
  const space = raw.coordinateSpace ?? 'viewport-unknown-scroll';
  if (space !== 'document' && space !== 'viewport-unknown-scroll')
    fail('snapshot.coordinateSpace must be document or viewport-unknown-scroll');
  const scope = raw.scope ?? 'registered';
  if (scope !== 'registered' && scope !== 'document')
    fail('snapshot.scope must be registered or document');
  if (!Array.isArray(raw.elements)) fail('snapshot.elements must be an array');
  checkCap(raw.elements.length, 'snapshot');
  return {
    schema: DESIGN_SNAPSHOT_SCHEMA,
    viewport,
    page,
    coordinateSpace: space,
    scope,
    elementCapReached: raw.elementCapReached === true,
    rootFontSizePx: isFiniteNumber(raw.rootFontSizePx) ? raw.rootFontSizePx : 16,
    elements: raw.elements.map((e, i) => readEnvelopeElement(e, `snapshot.elements[${i}]`)),
  };
}

function readDesignDataArray(raw: unknown[], viewport: unknown): DesignCompareSnapshot {
  checkCap(raw.length, 'snapshot');
  const elements = raw.map((e, i): ElementDesignData => {
    const where = `elements[${i}]`;
    if (!isObject(e)) fail(`${where} must be an object`);
    if (typeof e.elementId !== 'string' || e.elementId === '')
      fail(`${where}.elementId must be a non-empty string`);
    readRect(e.rect, where);
    return e as unknown as ElementDesignData;
  });
  let vp: CompareViewportInput | null = null;
  if (viewport !== undefined && viewport !== null) {
    if (!isObject(viewport) || !isFiniteNumber(viewport.width) || !isFiniteNumber(viewport.height))
      fail('viewport must be { width, height, ... } with finite numbers');
    vp = viewport as unknown as CompareViewportInput;
  }
  return toCompareSnapshot(elements, { viewport: vp });
}

/**
 * Accept (a) a `ui-bridge/design-snapshot@1` envelope, (b) a bare
 * `ElementDesignData[]` (what `/design/snapshot` returns) or
 * `{ elements, viewport? }`, and return the envelope.
 *
 * - An object with a `schema` key other than {@link DESIGN_SNAPSHOT_SCHEMA} is
 *   refused ({@link DesignCompareInputError}), never read best-effort.
 * - (b) without `viewport` yields `viewport: null`; with a viewport but no
 *   scroll offset and document extent, `coordinateSpace:
 *   'viewport-unknown-scroll'`.
 * - More than {@link MAX_COMPARE_ELEMENTS} elements is refused, naming the cap.
 */
export function normalizeCompareSnapshot(input: unknown): DesignCompareSnapshot {
  if (Array.isArray(input)) return readDesignDataArray(input, undefined);
  if (!isObject(input))
    fail('a snapshot must be an envelope, an element array, or { elements, viewport? }');
  if ('schema' in input) return readEnvelope(input);
  if (!Array.isArray(input.elements))
    fail('a snapshot without a schema must carry an elements array');
  return readDesignDataArray(input.elements, input.viewport);
}

// ============================================================================
// Shared reads
// ============================================================================

/**
 * Why an element of the snapshot is excluded from every dimension, or null
 * when it is rendered: the collected verdict when the capture carried one,
 * else `exclusionReason`'s own-styles-and-rect fallback (zero area,
 * `display: none`, `visibility: hidden|collapse`, `opacity: 0`).
 */
export function compareExclusion(el: CompareElement): ExclusionReason | null {
  if (el.hiddenReason) return el.hiddenReason;
  return exclusionReason({
    elementId: el.elementId,
    type: el.type,
    rect: el.rect,
    styles: el.styles as ExtendedComputedStyles,
  });
}

/** The element as design data (no `structure`), for the shared quality geometry helpers. */
export function asDesignData(el: CompareElement): ElementDesignData {
  return {
    elementId: el.elementId,
    type: el.type,
    rect: el.rect,
    styles: el.styles as ExtendedComputedStyles,
  };
}

/** A snapshot's elements split into rendered ones and per-reason exclusion counts. */
export function partitionVisible(snapshot: DesignCompareSnapshot): {
  visible: CompareElement[];
  excluded: Partial<Record<ExclusionReason, number>>;
} {
  const visible: CompareElement[] = [];
  const excluded: Partial<Record<ExclusionReason, number>> = {};
  for (const el of snapshot.elements) {
    const reason = compareExclusion(el);
    if (reason === null) visible.push(el);
    else excluded[reason] = (excluded[reason] ?? 0) + 1;
  }
  return { visible, excluded };
}

/**
 * Whether band segmentation and page geometry may read the rects: a
 * document coordinate space, or viewport-relative rects that all lie inside
 * one viewport height (so no unknown scroll could have moved them).
 */
export function coordinatesUsable(
  snapshot: DesignCompareSnapshot,
  visible: readonly CompareElement[]
): 'ok' | 'viewport-unknown' | 'coordinates-not-document-relative' {
  if (snapshot.viewport === null) return 'viewport-unknown';
  if (snapshot.coordinateSpace === 'document') return 'ok';
  const h = snapshot.viewport.height;
  const inside = visible.every((el) => el.rect.y >= -2 && el.rect.y + el.rect.height <= h + 2);
  return inside ? 'ok' : 'coordinates-not-document-relative';
}
