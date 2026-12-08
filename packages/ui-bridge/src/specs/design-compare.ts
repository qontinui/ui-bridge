/**
 * `/design/compare` core — how page A differs from page B, dimension by
 * dimension: `layout`, `geometry`, `typeScale`, `palette`, `spacing`,
 * `surface`, `components`.
 *
 * Measurement only. No dimension, and no part of the result, carries a score,
 * a total, a grade, a similarity or any weighted combination of quantities:
 * every number is one named quantity with its unit and derivation, and a
 * dimension with nothing to compare answers `unknown` with a reason — never a
 * zero difference.
 *
 * Plan: 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style
 * (D4, D5, D6). Pure: no DOM access.
 */

import {
  buildContainmentTree,
  carriesDomTree,
  segmentBands,
  type BandSegmentation,
  type BandsUnknown,
  type ContainmentTree,
  type DesignBand,
  type StructureSource,
} from './design-bands';
import {
  FONT_SIZE_COLLAPSE_PX,
  bodySize,
  chromaOf,
  clusterPalette,
  collapseDistinct,
  distributionOf,
  fontSizeOf,
  fontWeightOf,
  inventoryOf,
  isHeading,
  isTextBearing,
  normalizeLabel,
  paletteColors,
  primaryFamilyOf,
  r4,
  spacingBaseUnit,
  spacingScale,
  type BodySize,
  type ColorRole,
  type PaletteColor,
  type ShadowLayerSummary,
  cornerRadiusPx,
  shadowLayersOf,
} from './design-measures';

export type { ShadowLayerSummary } from './design-measures';
import {
  DesignCompareInputError,
  MAX_COMPARE_ELEMENTS,
  MAX_COMPARE_VIEWPORTS,
  normalizeCompareSnapshot,
  partitionVisible,
  type CompareElement,
  type CompareViewport,
  type DesignCompareSnapshot,
} from './design-snapshot';
import type { ExclusionReason } from './quality/geometry';
import { parseBorderShorthand, readBorder } from './quality/surface-edge';
import { parseColor } from './style-color';
import { DEFAULT_MAX_LISTED, lengthToPx } from './style-inference';
import { deltaE2000, rgbToLab } from './style-color';

// ============================================================================
// Options and shared types
// ============================================================================

/** `text-and-structure` (default): passes 1-3. `structure-only`: pass 3 alone (D5 item 7). */
export type MatchingMode = 'text-and-structure' | 'structure-only';

export const MATCHING_MODES: readonly MatchingMode[] = ['text-and-structure', 'structure-only'];

export type MatchPass = 'text' | 'textLoose' | 'structure';

/** Default `maxMatchDistance`: band-relative centre distance accepted by pass 3. */
export const DEFAULT_MAX_MATCH_DISTANCE = 0.25;

export interface DesignCompareOptions {
  /** Viewport widths pair when within this many px (default 0). */
  viewportWidthTolerancePx?: number;
  /** Pass 3 accepts a pair only within this band-relative centre distance (default 0.25). */
  maxMatchDistance?: number;
  /** Unmatched elements listed per side (default 50); the rest are counted. */
  maxListed?: number;
  /** A vertical gap at least this large starts a new band (default 1 px). */
  bandGapPx?: number;
  matching?: MatchingMode;
}

export type DimensionUnknownReason =
  | 'viewport-unknown'
  | 'viewport-mismatch'
  | 'coordinates-not-document-relative'
  | 'color-scheme-mismatch'
  | 'no-elements'
  | 'no-values'
  | 'no-matches';

/** One dimension: measured on both sides with its differences, or unknown with a reason. */
export type DimensionResult<S, D> =
  | { status: 'measured'; reference: S; target: S; differences: D }
  | { status: 'unknown'; reason: DimensionUnknownReason };

export interface ListTruncationCounts {
  distinct: number;
  listed: number;
  dropped: number;
}

export type Distribution = { median: number; p90: number; max: number } | null;

// ============================================================================
// Matching (D5)
// ============================================================================

export interface MatchedPair {
  reference: string;
  target: string;
  role: string;
  pass: MatchPass;
}

export interface UnmatchedElement {
  elementId: string;
  role: string;
  /** Band index, or null when the element sits in no band (an unwrapped shell, or bands unknown). */
  band: number | null;
}

export interface ElementMatching {
  mode: MatchingMode;
  structureSource: StructureSource;
  pairs: MatchedPair[];
  /** Pairs per pass that RAN; a pass switched off or unable to run has no key. */
  matchedBy: Partial<Record<MatchPass, number>>;
  /** A pass that the mode enabled but could not run, with why. */
  skipped?: Partial<Record<MatchPass, DimensionUnknownReason>>;
  unmatched: { reference: UnmatchedElement[]; target: UnmatchedElement[] };
  truncation: { reference: ListTruncationCounts; target: ListTruncationCounts };
}

/** One side, prepared once per comparison. */
interface Side {
  snapshot: DesignCompareSnapshot;
  tree: ContainmentTree;
  bands: BandSegmentation | BandsUnknown;
  excluded: Partial<Record<ExclusionReason, number>>;
}

function prepareSide(
  snapshot: DesignCompareSnapshot,
  source: StructureSource,
  bandGapPx: number | undefined
): Side {
  const tree = buildContainmentTree(snapshot, source);
  const bands = segmentBands(snapshot, { tree, bandGapPx });
  return { snapshot, tree, bands, excluded: partitionVisible(snapshot).excluded };
}

/** The DOM tree when BOTH sides carry it, else the geometric tree (D5). */
function sharedStructureSource(
  a: DesignCompareSnapshot,
  b: DesignCompareSnapshot
): StructureSource {
  return carriesDomTree(partitionVisible(a).visible) && carriesDomTree(partitionVisible(b).visible)
    ? 'dom'
    : 'geometric';
}

export type BandEditOp =
  | { op: 'substitute'; reference: number; target: number }
  | { op: 'delete'; reference: number }
  | { op: 'insert'; target: number };

export interface BandAlignment {
  /** The edit script: substitutions, deletions and insertions only (insert/delete/substitute = 1 each). */
  editScript: BandEditOp[];
  /** Positionally corresponding band pairs (equal signatures and substitutions). */
  aligned: Array<{ reference: number; target: number; op: 'match' | 'substitute' }>;
}

/**
 * Align two band lists by edit distance over their role signatures. The
 * backtrace prefers the diagonal, then a deletion, then an insertion, so the
 * script is deterministic. The script is reported, never a normalised score.
 */
export function alignBands(
  reference: readonly DesignBand[],
  target: readonly DesignBand[]
): BandAlignment {
  const n = reference.length;
  const m = target.length;
  const d: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 0; i <= n; i++) d[i][0] = i;
  for (let j = 0; j <= m; j++) d[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const same = reference[i - 1].roleSignature === target[j - 1].roleSignature ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j - 1] + same, d[i - 1][j] + 1, d[i][j - 1] + 1);
    }
  }
  const ops: Array<BandEditOp | { op: 'match'; reference: number; target: number }> = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0) {
      const same = reference[i - 1].roleSignature === target[j - 1].roleSignature ? 0 : 1;
      if (d[i][j] === d[i - 1][j - 1] + same) {
        ops.push(
          same === 0
            ? { op: 'match', reference: i - 1, target: j - 1 }
            : { op: 'substitute', reference: i - 1, target: j - 1 }
        );
        i--;
        j--;
        continue;
      }
    }
    if (i > 0 && d[i][j] === d[i - 1][j] + 1) {
      ops.push({ op: 'delete', reference: i - 1 });
      i--;
    } else {
      ops.push({ op: 'insert', target: j - 1 });
      j--;
    }
  }
  ops.reverse();
  const editScript: BandEditOp[] = [];
  const aligned: BandAlignment['aligned'] = [];
  for (const o of ops) {
    if (o.op === 'match' || o.op === 'substitute') {
      aligned.push({ reference: o.reference, target: o.target, op: o.op });
    }
    if (o.op !== 'match') editScript.push(o);
  }
  return { editScript, aligned };
}

interface Candidate {
  r: CompareElement;
  t: CompareElement;
  cost: number;
}

/** Centre of `el` relative to its band (or to the page, outside any band), in [0, 1]-ish units. */
function relativeCentre(
  el: CompareElement,
  bands: BandSegmentation
): { band: number | null; x: number; y: number } {
  const band = bands.bandOf.get(el.elementId);
  const cx = el.rect.x + el.rect.width / 2;
  const cy = el.rect.y + el.rect.height / 2;
  if (band === undefined) {
    return {
      band: null,
      x: bands.pageWidth > 0 ? cx / bands.pageWidth : 0,
      y: bands.pageHeight > 0 ? cy / bands.pageHeight : 0,
    };
  }
  const b = bands.bands[band];
  return {
    band,
    x: b.width > 0 ? (cx - b.xStart) / b.width : 0,
    y: b.height > 0 ? (cy - b.yStart) / b.height : 0,
  };
}

/** Page-relative centre, used to order text-pass candidates when geometry is known. */
function pageCentre(el: CompareElement, bands: BandSegmentation): { x: number; y: number } {
  return {
    x: bands.pageWidth > 0 ? (el.rect.x + el.rect.width / 2) / bands.pageWidth : 0,
    y: bands.pageHeight > 0 ? (el.rect.y + el.rect.height / 2) / bands.pageHeight : 0,
  };
}

function runMatching(
  ref: Side,
  tgt: Side,
  options: DesignCompareOptions
): { matching: ElementMatching; alignment: BandAlignment | null } {
  const mode = options.matching ?? 'text-and-structure';
  const maxDistance = options.maxMatchDistance ?? DEFAULT_MAX_MATCH_DISTANCE;
  const maxListed = options.maxListed ?? DEFAULT_MAX_LISTED;
  const refFree = new Set(ref.tree.elements.map((e) => e.elementId));
  const tgtFree = new Set(tgt.tree.elements.map((e) => e.elementId));
  const refOrder = ref.tree.order;
  const tgtOrder = tgt.tree.order;
  const pairs: MatchedPair[] = [];
  const matchedBy: Partial<Record<MatchPass, number>> = {};
  const skipped: Partial<Record<MatchPass, DimensionUnknownReason>> = {};
  const geometryKnown = ref.bands.status === 'measured' && tgt.bands.status === 'measured';
  const alignment =
    ref.bands.status === 'measured' && tgt.bands.status === 'measured'
      ? alignBands(ref.bands.bands, tgt.bands.bands)
      : null;

  const accept = (cands: Candidate[], pass: MatchPass): void => {
    cands.sort(
      (a, b) =>
        a.cost - b.cost ||
        (refOrder.get(a.r.elementId) as number) - (refOrder.get(b.r.elementId) as number) ||
        (tgtOrder.get(a.t.elementId) as number) - (tgtOrder.get(b.t.elementId) as number)
    );
    let count = 0;
    for (const c of cands) {
      if (!refFree.has(c.r.elementId) || !tgtFree.has(c.t.elementId)) continue;
      refFree.delete(c.r.elementId);
      tgtFree.delete(c.t.elementId);
      pairs.push({
        reference: c.r.elementId,
        target: c.t.elementId,
        role: ref.tree.role.get(c.r.elementId) as string,
        pass,
      });
      count++;
    }
    matchedBy[pass] = count;
  };

  const textCost = (r: CompareElement, t: CompareElement): number => {
    if (!geometryKnown) return 0;
    const a = pageCentre(r, ref.bands as BandSegmentation);
    const b = pageCentre(t, tgt.bands as BandSegmentation);
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  const byKey = (side: Side, free: Set<string>, key: (el: CompareElement) => string | null) => {
    const map = new Map<string, CompareElement[]>();
    for (const el of side.tree.elements) {
      if (!free.has(el.elementId)) continue;
      const k = key(el);
      if (k === null) continue;
      const list = map.get(k);
      if (list) list.push(el);
      else map.set(k, [el]);
    }
    return map;
  };

  const textPass = (pass: 'text' | 'textLoose'): void => {
    const keyOf = (side: Side) => (el: CompareElement) => {
      const label = normalizeLabel(el.label);
      if (label === null) return null;
      const role = side.tree.role.get(el.elementId) as string;
      return pass === 'text'
        ? `${role}\u0000${label}\u0000${side.tree.signature.get(el.elementId)}`
        : `${role}\u0000${label}`;
    };
    const targets = byKey(tgt, tgtFree, keyOf(tgt));
    const cands: Candidate[] = [];
    for (const [k, rs] of byKey(ref, refFree, keyOf(ref))) {
      for (const r of rs)
        for (const t of targets.get(k) ?? []) cands.push({ r, t, cost: textCost(r, t) });
    }
    accept(cands, pass);
  };

  if (mode === 'text-and-structure') {
    textPass('text');
    textPass('textLoose');
  }

  // Pass 3: structure, within aligned bands, nearest band-relative centre.
  if (!geometryKnown || alignment === null) {
    const reason =
      ref.bands.status === 'unknown' ? ref.bands.reason : (tgt.bands as BandsUnknown).reason;
    skipped.structure = reason === 'no-elements' ? 'no-elements' : reason;
  } else {
    const refBands = ref.bands as BandSegmentation;
    const tgtBands = tgt.bands as BandSegmentation;
    const alignedTo = new Map<number | null, number | null>([[null, null]]);
    for (const a of alignment.aligned) alignedTo.set(a.reference, a.target);
    const keyOf = (side: Side) => (el: CompareElement) =>
      `${side.tree.role.get(el.elementId)}\u0000${side.tree.signature.get(el.elementId)}`;
    const targets = byKey(tgt, tgtFree, keyOf(tgt));
    const cands: Candidate[] = [];
    for (const [k, rs] of byKey(ref, refFree, keyOf(ref))) {
      for (const r of rs) {
        const rc = relativeCentre(r, refBands);
        if (!alignedTo.has(rc.band)) continue;
        const wantBand = alignedTo.get(rc.band);
        for (const t of targets.get(k) ?? []) {
          const tc = relativeCentre(t, tgtBands);
          if (tc.band !== wantBand) continue;
          const cost = Math.hypot(rc.x - tc.x, rc.y - tc.y);
          if (cost <= maxDistance) cands.push({ r, t, cost });
        }
      }
    }
    accept(cands, 'structure');
  }

  const bandOf = (side: Side, id: string): number | null =>
    side.bands.status === 'measured' ? (side.bands.bandOf.get(id) ?? null) : null;
  const listUnmatched = (side: Side, free: Set<string>) => {
    const all = side.tree.elements
      .filter((el) => free.has(el.elementId))
      .map(
        (el): UnmatchedElement => ({
          elementId: el.elementId,
          role: side.tree.role.get(el.elementId) as string,
          band: bandOf(side, el.elementId),
        })
      );
    const listed = all.slice(0, Math.max(0, maxListed));
    return {
      list: listed,
      truncation: {
        distinct: all.length,
        listed: listed.length,
        dropped: all.length - listed.length,
      },
    };
  };
  const ur = listUnmatched(ref, refFree);
  const ut = listUnmatched(tgt, tgtFree);
  const matching: ElementMatching = {
    mode,
    structureSource: ref.tree.source,
    pairs,
    matchedBy,
    unmatched: { reference: ur.list, target: ut.list },
    truncation: { reference: ur.truncation, target: ut.truncation },
  };
  if (Object.keys(skipped).length > 0) matching.skipped = skipped;
  return { matching, alignment };
}

/**
 * Pair the elements of two snapshots (D5): within the same role only, by
 * text (equal normalised label and structure signature), then text alone,
 * then structure (equal signature, aligned band, nearest band-relative centre
 * under `maxMatchDistance`), each pass a deterministic greedy assignment.
 * `matching: 'structure-only'` runs pass 3 alone, and labels then play no part.
 */
export function matchElements(
  reference: DesignCompareSnapshot,
  target: DesignCompareSnapshot,
  options: DesignCompareOptions = {}
): ElementMatching {
  checkMode(options.matching);
  const source = sharedStructureSource(reference, target);
  const ref = prepareSide(reference, source, options.bandGapPx);
  const tgt = prepareSide(target, source, options.bandGapPx);
  return runMatching(ref, tgt, options).matching;
}

function checkMode(mode: unknown): void {
  if (mode !== undefined && !MATCHING_MODES.includes(mode as MatchingMode))
    throw new DesignCompareInputError(
      `options.matching must be one of ${MATCHING_MODES.join(', ')}`
    );
}

// ============================================================================
// Dimensions (D6)
// ============================================================================

export interface BandSummary {
  index: number;
  yStart: number;
  height: number;
  heightShare: number;
  columns: number;
  roleHistogram: Record<string, number>;
  background: string | null;
  backgroundSource: DesignBand['backgroundSource'];
  roleSignature: string;
}

export interface LayoutSide {
  pageHeight: number;
  bandCount: number;
  bands: BandSummary[];
  /** App-shell wrappers unwrapped to reach the top level. */
  unwrapped: string[];
}

export interface LayoutDifferences {
  bandCountDelta: number;
  editScript: BandEditOp[];
  alignedBands: Array<{
    reference: number;
    target: number;
    op: 'match' | 'substitute';
    heightShareDelta: number;
    columnsDelta: number;
    /** ΔE2000 between the two backgrounds; null when either is unknown. */
    backgroundDeltaE: number | null;
  }>;
  /** Target page height / reference page height. */
  /** Null when either page height is not > 0 (no ratio exists). */
  pageHeightRatio: number | null;
}

export interface GeometrySide {
  matched: number;
  unmatched: number;
}

export interface GeometryPairDelta {
  reference: string;
  target: string;
  role: string;
  pass: MatchPass;
  /** Band-relative x and y shift, px (target − reference). */
  dx: number;
  dy: number;
  /** (target − reference) / reference width and height. */
  widthRatioDelta: number;
  heightRatioDelta: number;
}

export interface GeometryDifferences {
  pairs: GeometryPairDelta[];
  /** Median, p90 and max of the absolute values. */
  distribution: {
    dx: Distribution;
    dy: Distribution;
    widthRatioDelta: Distribution;
    heightRatioDelta: Distribution;
  };
}

export interface TypeScaleSide {
  bodySizePx: number;
  bodyDerivation: BodySize['derivation'];
  /** Distinct font sizes (collapsed within 0.5 px) as ratios to the body size, ascending. */
  ratios: number[];
  stepCount: number;
  /** Largest heading size (else largest size) / body size. */
  headingToBody: number;
  headingSource: 'heading' | 'largest-size';
  weights: number[];
  families: string[];
}

export interface TypeScaleDifferences {
  /** Per reference ratio, its nearest target ratio and the difference (target − reference). */
  ratioDeltas: Array<{ reference: number; nearestTarget: number; delta: number }>;
  stepCountDelta: number;
  headingToBodyDelta: number;
  weightsAdded: number[];
  weightsRemoved: number[];
  familiesAdded: string[];
  familiesRemoved: string[];
}

export interface PaletteSide {
  colors: Array<{ value: string; roles: ColorRole[]; elementCount: number }>;
  /** Colours after ΔE2000 < 2.3 clustering. */
  paletteSize: number;
  lightnessRange: { min: number; max: number };
  chromaRange: { min: number; max: number };
}

export interface PaletteDifferences {
  paletteSizeDelta: number;
  /** Greedy minimum-ΔE2000 assignment between the two palettes, per role. */
  assignment: Array<{ role: ColorRole; reference: string; target: string; deltaE: number }>;
  unassigned: {
    reference: Array<{ role: ColorRole; value: string }>;
    target: Array<{ role: ColorRole; value: string }>;
  };
  lightnessRangeDelta: { min: number; max: number };
  chromaRangeDelta: { min: number; max: number };
}

export interface SpacingSide {
  /** Distinct non-zero px spacing values, ascending. */
  scale: number[];
  baseUnit: 2 | 4 | 8 | 'none';
  /** Vertical gap before each band after the first (px); null when bands are unknown. */
  sectionGaps: number[] | null;
}

export interface SpacingDifferences {
  stepsAdded: number[];
  stepsRemoved: number[];
  baseUnitEqual: boolean;
  /** Per aligned band pair (both past the first band), the gap before it (target − reference). */
  sectionGapDeltas: Array<{ reference: number; target: number; delta: number }> | null;
}

export interface SurfaceSide {
  /** Distinct non-zero corner radii, px, ascending. */
  radii: number[];
  /** Share of radiused elements that are pills (radius ≥ height / 2); null with none radiused. */
  pillShare: number | null;
  shadows: ShadowLayerSummary[];
  borders: Array<{ width: number; style: string }>;
  /**
   * Share of rendered elements with a visible border, over those whose border
   * shorthand reads; null when none reads (Chrome's per-side border and React
   * Native both serialize an empty shorthand).
   */
  borderShare: number | null;
  /** Rendered elements whose border shorthand did not read, left out of `borderShare`. */
  borderUnreadable: number;
}

export interface SurfaceDifferences {
  radiiAdded: number[];
  radiiRemoved: number[];
  radiusNearest: Array<{ reference: number; nearestTarget: number; delta: number }>;
  shadowsAdded: ShadowLayerSummary[];
  shadowsRemoved: ShadowLayerSummary[];
  shadowNearest: Array<{
    reference: ShadowLayerSummary;
    nearestTarget: ShadowLayerSummary;
    blurDelta: number;
    offsetYDelta: number;
    spreadDelta: number;
    alphaDelta: number;
  }>;
  bordersAdded: Array<{ width: number; style: string }>;
  bordersRemoved: Array<{ width: number; style: string }>;
  /** Null when either side's `borderShare` is null. */
  borderShareDelta: number | null;
  pillShareDelta: number | null;
}

export interface ComponentsSide {
  roleHistogram: Record<string, { count: number; share: number }>;
}

export interface ComponentPairDelta {
  reference: string;
  target: string;
  role: string;
  colorDeltaE: number | null;
  backgroundDeltaE: number | null;
  borderRadiusDelta: number | null;
  paddingDelta: {
    top: number | null;
    right: number | null;
    bottom: number | null;
    left: number | null;
  };
  /** Target / reference font size. */
  fontSizeRatio: number | null;
  fontWeightDelta: number | null;
}

export interface ComponentsDifferences {
  roleCountDeltas: Record<string, number>;
  pairs: ComponentPairDelta[];
  /** Per role, the median and max of each absolute per-pair delta. */
  byRole: Record<
    string,
    {
      colorDeltaE: Distribution;
      backgroundDeltaE: Distribution;
      borderRadiusDelta: Distribution;
      /** Of `fontSizeRatio − 1`. */
      fontSizeRatioDelta: Distribution;
      fontWeightDelta: Distribution;
    }
  >;
}

export interface CompareDimensions {
  layout: DimensionResult<LayoutSide, LayoutDifferences>;
  geometry: DimensionResult<GeometrySide, GeometryDifferences>;
  typeScale: DimensionResult<TypeScaleSide, TypeScaleDifferences>;
  palette: DimensionResult<PaletteSide, PaletteDifferences>;
  spacing: DimensionResult<SpacingSide, SpacingDifferences>;
  surface: DimensionResult<SurfaceSide, SurfaceDifferences>;
  components: DimensionResult<ComponentsSide, ComponentsDifferences>;
}

export const COMPARE_DIMENSIONS: ReadonlyArray<keyof CompareDimensions> = [
  'layout',
  'geometry',
  'typeScale',
  'palette',
  'spacing',
  'surface',
  'components',
];

function allUnknown(reason: DimensionUnknownReason): CompareDimensions {
  const u = { status: 'unknown' as const, reason };
  return {
    layout: u,
    geometry: u,
    typeScale: u,
    palette: u,
    spacing: u,
    surface: u,
    components: u,
  };
}

function lab(value: string | undefined): [number, number, number] | null {
  const c = parseColor(value ?? '');
  return c ? rgbToLab(c) : null;
}

function colorDelta(a: string | null, b: string | null): number | null {
  const la = a === null ? null : lab(a);
  const lb = b === null ? null : lab(b);
  return la && lb ? r4(deltaE2000(la, lb)) : null;
}

// --- layout ----------------------------------------------------------------

function layoutSide(b: BandSegmentation): LayoutSide {
  return {
    pageHeight: b.pageHeight,
    bandCount: b.bands.length,
    bands: b.bands.map((band) => ({
      index: band.index,
      yStart: band.yStart,
      height: band.height,
      heightShare: r4(band.heightShare),
      columns: band.columns,
      roleHistogram: band.roleHistogram,
      background: band.background,
      backgroundSource: band.backgroundSource,
      roleSignature: band.roleSignature,
    })),
    unwrapped: b.unwrapped,
  };
}

function layoutDimension(
  ref: Side,
  tgt: Side,
  alignment: BandAlignment | null
): CompareDimensions['layout'] {
  if (ref.bands.status !== 'measured') return { status: 'unknown', reason: ref.bands.reason };
  if (tgt.bands.status !== 'measured') return { status: 'unknown', reason: tgt.bands.reason };
  const a = alignment as BandAlignment;
  const rb = ref.bands;
  const tb = tgt.bands;
  return {
    status: 'measured',
    reference: layoutSide(rb),
    target: layoutSide(tb),
    differences: {
      bandCountDelta: tb.bands.length - rb.bands.length,
      editScript: a.editScript,
      alignedBands: a.aligned.map(({ reference, target, op }) => {
        const r = rb.bands[reference];
        const t = tb.bands[target];
        return {
          reference,
          target,
          op,
          heightShareDelta: r4(t.heightShare - r.heightShare),
          columnsDelta: t.columns - r.columns,
          backgroundDeltaE: colorDelta(r.background, t.background),
        };
      }),
      pageHeightRatio:
        rb.pageHeight > 0 && tb.pageHeight > 0 ? r4(tb.pageHeight / rb.pageHeight) : null,
    },
  };
}

// --- geometry ----------------------------------------------------------------

function bandOrigin(side: Side, id: string): { x: number; y: number } {
  const b = side.bands as BandSegmentation;
  const idx = b.bandOf.get(id);
  if (idx === undefined) return { x: 0, y: 0 };
  const band = b.bands[idx];
  return { x: band.xStart, y: band.yStart };
}

function geometryDimension(
  ref: Side,
  tgt: Side,
  matching: ElementMatching
): CompareDimensions['geometry'] {
  if (ref.bands.status !== 'measured') return { status: 'unknown', reason: ref.bands.reason };
  if (tgt.bands.status !== 'measured') return { status: 'unknown', reason: tgt.bands.reason };
  if (matching.pairs.length === 0) return { status: 'unknown', reason: 'no-matches' };
  const pairs = matching.pairs.map((p): GeometryPairDelta => {
    const r = ref.tree.byId.get(p.reference) as CompareElement;
    const t = tgt.tree.byId.get(p.target) as CompareElement;
    const ro = bandOrigin(ref, r.elementId);
    const to = bandOrigin(tgt, t.elementId);
    return {
      reference: p.reference,
      target: p.target,
      role: p.role,
      pass: p.pass,
      dx: r4(t.rect.x - to.x - (r.rect.x - ro.x)),
      dy: r4(t.rect.y - to.y - (r.rect.y - ro.y)),
      widthRatioDelta: r4((t.rect.width - r.rect.width) / r.rect.width),
      heightRatioDelta: r4((t.rect.height - r.rect.height) / r.rect.height),
    };
  });
  const dist = (k: 'dx' | 'dy' | 'widthRatioDelta' | 'heightRatioDelta'): Distribution => {
    const d = distributionOf(pairs.map((p) => p[k]));
    return d && { median: r4(d.median), p90: r4(d.p90), max: r4(d.max) };
  };
  return {
    status: 'measured',
    reference: { matched: pairs.length, unmatched: matching.truncation.reference.distinct },
    target: { matched: pairs.length, unmatched: matching.truncation.target.distinct },
    differences: {
      pairs,
      distribution: {
        dx: dist('dx'),
        dy: dist('dy'),
        widthRatioDelta: dist('widthRatioDelta'),
        heightRatioDelta: dist('heightRatioDelta'),
      },
    },
  };
}

// --- typeScale ---------------------------------------------------------------

function leafTest(tree: ContainmentTree): (el: CompareElement) => boolean {
  return (el) => (tree.children.get(el.elementId)?.length ?? 0) === 0;
}

function typeScaleSide(side: Side): TypeScaleSide | null {
  const root = side.snapshot.rootFontSizePx;
  const visible = side.tree.elements;
  const text = visible.filter(isTextBearing);
  const sizes = text.map((el) => fontSizeOf(el, root)).filter((v): v is number => v !== null);
  if (sizes.length === 0) return null;
  const body = bodySize(visible, leafTest(side.tree), inventoryOf(visible, root), root);
  if (body === null) return null;
  const distinct = collapseDistinct(sizes, FONT_SIZE_COLLAPSE_PX);
  const headingSizes = text
    .filter(isHeading)
    .map((el) => fontSizeOf(el, root))
    .filter((v): v is number => v !== null);
  const headingSource = headingSizes.length > 0 ? 'heading' : 'largest-size';
  const top = headingSizes.length > 0 ? Math.max(...headingSizes) : Math.max(...distinct);
  const weights = [...new Set(text.map(fontWeightOf).filter((v): v is number => v !== null))].sort(
    (a, b) => a - b
  );
  const families = [
    ...new Set(text.map(primaryFamilyOf).filter((v): v is string => v !== null)),
  ].sort();
  return {
    bodySizePx: body.px,
    bodyDerivation: body.derivation,
    ratios: distinct.map((s) => r4(s / body.px)),
    stepCount: distinct.length,
    headingToBody: r4(top / body.px),
    headingSource,
    weights,
    families,
  };
}

function nearest(values: readonly number[], v: number): number {
  let best = values[0];
  for (const x of values) if (Math.abs(x - v) < Math.abs(best - v)) best = x;
  return best;
}

function typeScaleDimension(ref: Side, tgt: Side): CompareDimensions['typeScale'] {
  const r = typeScaleSide(ref);
  const t = typeScaleSide(tgt);
  if (r === null || t === null) return { status: 'unknown', reason: 'no-values' };
  return {
    status: 'measured',
    reference: r,
    target: t,
    differences: {
      ratioDeltas: r.ratios.map((x) => {
        const n = nearest(t.ratios, x);
        return { reference: x, nearestTarget: n, delta: r4(n - x) };
      }),
      stepCountDelta: t.stepCount - r.stepCount,
      headingToBodyDelta: r4(t.headingToBody - r.headingToBody),
      weightsAdded: t.weights.filter((w) => !r.weights.includes(w)),
      weightsRemoved: r.weights.filter((w) => !t.weights.includes(w)),
      familiesAdded: t.families.filter((f) => !r.families.includes(f)),
      familiesRemoved: r.families.filter((f) => !t.families.includes(f)),
    },
  };
}

// --- palette -------------------------------------------------------------------

const COLOR_ROLES: readonly ColorRole[] = ['text', 'background', 'border', 'outline', 'shadow'];

function paletteOf(side: Side): { colors: PaletteColor[]; summary: PaletteSide } | null {
  const colors = paletteColors(inventoryOf(side.tree.elements, side.snapshot.rootFontSizePx));
  if (colors.length === 0) return null;
  const ls = colors.map((c) => c.lab[0]);
  const cs = colors.map((c) => chromaOf(c.lab));
  return {
    colors,
    summary: {
      colors: colors.map((c) => ({ value: c.value, roles: c.roles, elementCount: c.elementCount })),
      paletteSize: clusterPalette(colors).length,
      lightnessRange: { min: r4(Math.min(...ls)), max: r4(Math.max(...ls)) },
      chromaRange: { min: r4(Math.min(...cs)), max: r4(Math.max(...cs)) },
    },
  };
}

function paletteDimension(ref: Side, tgt: Side): CompareDimensions['palette'] {
  const rs = ref.snapshot.viewport?.colorScheme ?? 'unknown';
  const ts = tgt.snapshot.viewport?.colorScheme ?? 'unknown';
  if (rs !== 'unknown' && ts !== 'unknown' && rs !== ts)
    return { status: 'unknown', reason: 'color-scheme-mismatch' };
  const r = paletteOf(ref);
  const t = paletteOf(tgt);
  if (r === null || t === null) return { status: 'unknown', reason: 'no-values' };
  const assignment: PaletteDifferences['assignment'] = [];
  const unassigned: PaletteDifferences['unassigned'] = { reference: [], target: [] };
  for (const role of COLOR_ROLES) {
    const rc = r.colors.filter((c) => c.roles.includes(role));
    const tc = t.colors.filter((c) => c.roles.includes(role));
    const cands: Array<{ a: PaletteColor; b: PaletteColor; d: number; i: number; j: number }> = [];
    rc.forEach((a, i) =>
      tc.forEach((b, j) => cands.push({ a, b, d: deltaE2000(a.lab, b.lab), i, j }))
    );
    cands.sort((x, y) => x.d - y.d || x.i - y.i || x.j - y.j);
    const usedR = new Set<number>();
    const usedT = new Set<number>();
    for (const c of cands) {
      if (usedR.has(c.i) || usedT.has(c.j)) continue;
      usedR.add(c.i);
      usedT.add(c.j);
      assignment.push({ role, reference: c.a.value, target: c.b.value, deltaE: r4(c.d) });
    }
    rc.forEach((c, i) => usedR.has(i) || unassigned.reference.push({ role, value: c.value }));
    tc.forEach((c, j) => usedT.has(j) || unassigned.target.push({ role, value: c.value }));
  }
  return {
    status: 'measured',
    reference: r.summary,
    target: t.summary,
    differences: {
      paletteSizeDelta: t.summary.paletteSize - r.summary.paletteSize,
      assignment,
      unassigned,
      lightnessRangeDelta: {
        min: r4(t.summary.lightnessRange.min - r.summary.lightnessRange.min),
        max: r4(t.summary.lightnessRange.max - r.summary.lightnessRange.max),
      },
      chromaRangeDelta: {
        min: r4(t.summary.chromaRange.min - r.summary.chromaRange.min),
        max: r4(t.summary.chromaRange.max - r.summary.chromaRange.max),
      },
    },
  };
}

// --- spacing -------------------------------------------------------------------

function sectionGaps(side: Side): number[] | null {
  if (side.bands.status !== 'measured') return null;
  const bands = side.bands.bands;
  return bands.slice(1).map((b, i) => r4(b.yStart - (bands[i].yStart + bands[i].height)));
}

function spacingDimension(
  ref: Side,
  tgt: Side,
  alignment: BandAlignment | null
): CompareDimensions['spacing'] {
  const rScale = spacingScale(
    inventoryOf(ref.tree.elements, ref.snapshot.rootFontSizePx),
    ref.snapshot.rootFontSizePx
  );
  const tScale = spacingScale(
    inventoryOf(tgt.tree.elements, tgt.snapshot.rootFontSizePx),
    tgt.snapshot.rootFontSizePx
  );
  const rUnit = spacingBaseUnit(rScale);
  const tUnit = spacingBaseUnit(tScale);
  if (rUnit === null || tUnit === null) return { status: 'unknown', reason: 'no-values' };
  const rGaps = sectionGaps(ref);
  const tGaps = sectionGaps(tgt);
  let gapDeltas: SpacingDifferences['sectionGapDeltas'] = null;
  if (rGaps !== null && tGaps !== null && alignment !== null) {
    gapDeltas = alignment.aligned
      .filter((a) => a.reference > 0 && a.target > 0)
      .map((a) => ({
        reference: a.reference,
        target: a.target,
        delta: r4(tGaps[a.target - 1] - rGaps[a.reference - 1]),
      }));
  }
  return {
    status: 'measured',
    reference: { scale: rScale, baseUnit: rUnit, sectionGaps: rGaps },
    target: { scale: tScale, baseUnit: tUnit, sectionGaps: tGaps },
    differences: {
      stepsAdded: tScale.filter((v) => !rScale.includes(v)),
      stepsRemoved: rScale.filter((v) => !tScale.includes(v)),
      baseUnitEqual: rUnit === tUnit,
      sectionGapDeltas: gapDeltas,
    },
  };
}

// --- surface -------------------------------------------------------------------

function shadowKey(s: ShadowLayerSummary): string {
  return `${s.offsetY}/${s.blur}/${s.spread}/${s.alpha}`;
}

/** Total order on shadow layers: blur, then offset-y, spread and alpha. */
function compareShadows(a: ShadowLayerSummary, b: ShadowLayerSummary): number {
  return a.blur - b.blur || a.offsetY - b.offsetY || a.spread - b.spread || a.alpha - b.alpha;
}

function surfaceSide(side: Side): SurfaceSide {
  const root = side.snapshot.rootFontSizePx;
  const visible = side.tree.elements;
  const radii = new Set<number>();
  let radiused = 0;
  let pills = 0;
  const shadows = new Map<string, ShadowLayerSummary>();
  const borders = new Map<string, { width: number; style: string }>();
  let bordered = 0;
  let borderUnreadable = 0;
  for (const el of visible) {
    const r = cornerRadiusPx(el, root);
    if (r !== null) {
      radiused++;
      if (r >= el.rect.height / 2) pills++;
      else radii.add(r4(r));
    }
    for (const s of shadowLayersOf(el, root)) shadows.set(shadowKey(s), s);
    const border = readBorder(el);
    if (border === 'unreadable') borderUnreadable++;
    if (border === 'visible') {
      bordered++;
      const b = parseBorderShorthand(el);
      if (b) borders.set(`${b.width}/${b.style}`, { width: b.width, style: b.style });
    }
  }
  return {
    radii: [...radii].sort((a, b) => a - b),
    pillShare: radiused > 0 ? r4(pills / radiused) : null,
    shadows: [...shadows.values()].sort(compareShadows),
    borders: [...borders.values()].sort(
      (a, b) => a.width - b.width || (a.style < b.style ? -1 : 1)
    ),
    borderShare:
      visible.length - borderUnreadable > 0
        ? r4(bordered / (visible.length - borderUnreadable))
        : null,
    borderUnreadable,
  };
}

function surfaceDimension(ref: Side, tgt: Side): CompareDimensions['surface'] {
  const r = surfaceSide(ref);
  const t = surfaceSide(tgt);
  const empty = (s: SurfaceSide): boolean =>
    s.radii.length === 0 &&
    s.pillShare === null &&
    s.shadows.length === 0 &&
    s.borders.length === 0 &&
    s.borderShare === null;
  if (empty(r) && empty(t)) return { status: 'unknown', reason: 'no-values' };
  const tKeys = new Set(t.shadows.map(shadowKey));
  const rKeys = new Set(r.shadows.map(shadowKey));
  const bKey = (b: { width: number; style: string }): string => `${b.width}/${b.style}`;
  const tb = new Set(t.borders.map(bKey));
  const rb = new Set(r.borders.map(bKey));
  return {
    status: 'measured',
    reference: r,
    target: t,
    differences: {
      radiiAdded: t.radii.filter((v) => !r.radii.includes(v)),
      radiiRemoved: r.radii.filter((v) => !t.radii.includes(v)),
      radiusNearest:
        t.radii.length === 0
          ? []
          : r.radii.map((v) => {
              const n = nearest(t.radii, v);
              return { reference: v, nearestTarget: n, delta: r4(n - v) };
            }),
      shadowsAdded: t.shadows.filter((s) => !rKeys.has(shadowKey(s))),
      shadowsRemoved: r.shadows.filter((s) => !tKeys.has(shadowKey(s))),
      shadowNearest:
        t.shadows.length === 0
          ? []
          : r.shadows.map((s) => {
              // Nearest by blur; ties broken by the full layer key, so element
              // order never changes the answer.
              let best = t.shadows[0];
              for (const x of t.shadows) {
                const d = Math.abs(x.blur - s.blur) - Math.abs(best.blur - s.blur);
                if (d < 0 || (d === 0 && compareShadows(x, best) < 0)) best = x;
              }
              return {
                reference: s,
                nearestTarget: best,
                blurDelta: r4(best.blur - s.blur),
                offsetYDelta: r4(best.offsetY - s.offsetY),
                spreadDelta: r4(best.spread - s.spread),
                alphaDelta: r4(best.alpha - s.alpha),
              };
            }),
      bordersAdded: t.borders.filter((b) => !rb.has(bKey(b))),
      bordersRemoved: r.borders.filter((b) => !tb.has(bKey(b))),
      borderShareDelta:
        r.borderShare !== null && t.borderShare !== null ? r4(t.borderShare - r.borderShare) : null,
      pillShareDelta:
        r.pillShare !== null && t.pillShare !== null ? r4(t.pillShare - r.pillShare) : null,
    },
  };
}

// --- components ----------------------------------------------------------------

function roleHistogram(side: Side): ComponentsSide['roleHistogram'] {
  const counts: Record<string, number> = {};
  for (const el of side.tree.elements) {
    const role = side.tree.role.get(el.elementId) as string;
    counts[role] = (counts[role] ?? 0) + 1;
  }
  const n = side.tree.elements.length;
  const out: ComponentsSide['roleHistogram'] = {};
  for (const k of Object.keys(counts).sort())
    out[k] = { count: counts[k], share: r4(counts[k] / n) };
  return out;
}

function pxDelta(a: string | undefined, b: string | undefined, root: number): number | null {
  const pa = typeof a === 'string' ? lengthToPx(a, root) : null;
  const pb = typeof b === 'string' ? lengthToPx(b, root) : null;
  return pa !== null && pb !== null ? r4(pb - pa) : null;
}

function backgroundDelta(a: string | undefined, b: string | undefined): number | null {
  const ca = parseColor(a ?? '');
  const cb = parseColor(b ?? '');
  if (!ca || !cb) return null;
  if (ca.a === 0 && cb.a === 0) return 0;
  if (ca.a === 0 || cb.a === 0) return null;
  return r4(deltaE2000(rgbToLab(ca), rgbToLab(cb)));
}

function componentsDimension(
  ref: Side,
  tgt: Side,
  matching: ElementMatching
): CompareDimensions['components'] {
  if (matching.pairs.length === 0) return { status: 'unknown', reason: 'no-matches' };
  const rh = roleHistogram(ref);
  const th = roleHistogram(tgt);
  const roleCountDeltas: Record<string, number> = {};
  for (const role of [...new Set([...Object.keys(rh), ...Object.keys(th)])].sort()) {
    roleCountDeltas[role] = (th[role]?.count ?? 0) - (rh[role]?.count ?? 0);
  }
  const rr = ref.snapshot.rootFontSizePx;
  const tr = tgt.snapshot.rootFontSizePx;
  const pairs = matching.pairs.map((p): ComponentPairDelta => {
    const r = ref.tree.byId.get(p.reference) as CompareElement;
    const t = tgt.tree.byId.get(p.target) as CompareElement;
    const rs = fontSizeOf(r, rr);
    const ts = fontSizeOf(t, tr);
    const rw = fontWeightOf(r);
    const tw = fontWeightOf(t);
    const rRad = cornerRadiusPx(r, rr) ?? (r.styles.borderRadius !== undefined ? 0 : null);
    const tRad = cornerRadiusPx(t, tr) ?? (t.styles.borderRadius !== undefined ? 0 : null);
    return {
      reference: p.reference,
      target: p.target,
      role: p.role,
      colorDeltaE: colorDelta(r.styles.color ?? null, t.styles.color ?? null),
      backgroundDeltaE: backgroundDelta(r.styles.backgroundColor, t.styles.backgroundColor),
      borderRadiusDelta: rRad !== null && tRad !== null ? r4(tRad - rRad) : null,
      paddingDelta: {
        top: pxDelta(r.styles.paddingTop, t.styles.paddingTop, rr),
        right: pxDelta(r.styles.paddingRight, t.styles.paddingRight, rr),
        bottom: pxDelta(r.styles.paddingBottom, t.styles.paddingBottom, rr),
        left: pxDelta(r.styles.paddingLeft, t.styles.paddingLeft, rr),
      },
      fontSizeRatio: rs !== null && ts !== null ? r4(ts / rs) : null,
      fontWeightDelta: rw !== null && tw !== null ? tw - rw : null,
    };
  });
  const byRole: ComponentsDifferences['byRole'] = {};
  const roles = [...new Set(pairs.map((p) => p.role))].sort();
  for (const role of roles) {
    const of = pairs.filter((p) => p.role === role);
    const d = (get: (p: ComponentPairDelta) => number | null): Distribution => {
      const v = distributionOf(of.map(get).filter((x): x is number => x !== null));
      return v && { median: r4(v.median), p90: r4(v.p90), max: r4(v.max) };
    };
    byRole[role] = {
      colorDeltaE: d((p) => p.colorDeltaE),
      backgroundDeltaE: d((p) => p.backgroundDeltaE),
      borderRadiusDelta: d((p) => p.borderRadiusDelta),
      fontSizeRatioDelta: d((p) => (p.fontSizeRatio === null ? null : p.fontSizeRatio - 1)),
      fontWeightDelta: d((p) => p.fontWeightDelta),
    };
  }
  return {
    status: 'measured',
    reference: { roleHistogram: rh },
    target: { roleHistogram: th },
    differences: { roleCountDeltas, pairs, byRole },
  };
}

// ============================================================================
// Comparison
// ============================================================================

export interface ComparedPair {
  /** The paired viewport width (the reference's), or null when neither side measured one. */
  width: number | null;
  structureSource: StructureSource;
  /** Null when the pair was not compared (`viewport-mismatch`): no matching ran. */
  matching: ElementMatching | null;
  dimensions: CompareDimensions;
}

export interface DesignComparison {
  status: 'compared' | 'not-comparable';
  reason?: 'viewport-mismatch';
  viewport: { reference: Array<CompareViewport | null>; target: Array<CompareViewport | null> };
  pairs: ComparedPair[];
  /**
   * Widths present on one side only; never compared to a neighbour width.
   * `unknownWidth` counts the unpaired envelopes per side whose width is not
   * known (`viewport: null`), which a width list cannot name.
   */
  unpairedViewports: {
    reference: number[];
    target: number[];
    unknownWidth: { reference: number; target: number };
  };
  /** Elements excluded from every dimension, by reason, over all envelopes of each side. */
  excluded: {
    reference: Partial<Record<ExclusionReason, number>>;
    target: Partial<Record<ExclusionReason, number>>;
  };
}

/**
 * One side of a comparison: an envelope, an array of up to 4 envelopes (one
 * per viewport), a bare `ElementDesignData[]`, or `{ elements, viewport? }`.
 */
export type CompareSideInput = unknown;

function isEnvelopeArray(input: unknown): input is unknown[] {
  return (
    Array.isArray(input) &&
    input.length > 0 &&
    typeof input[0] === 'object' &&
    input[0] !== null &&
    'schema' in (input[0] as object)
  );
}

/** Normalise one side to its envelopes, refusing more than 4 or more than the element cap. */
export function normalizeCompareSide(
  input: CompareSideInput,
  which: string
): DesignCompareSnapshot[] {
  // Both caps are checked on the raw input, before any element is parsed, so
  // an over-cap body costs a length read, not a full normalisation.
  const raw: unknown[] = isEnvelopeArray(input) ? input : [input];
  if (raw.length > MAX_COMPARE_VIEWPORTS)
    throw new DesignCompareInputError(
      `${which} carries ${raw.length} snapshots; at most ${MAX_COMPARE_VIEWPORTS} viewports per side`
    );
  const count = raw.reduce((n: number, e) => n + rawElementCount(e), 0);
  if (count > MAX_COMPARE_ELEMENTS)
    throw new DesignCompareInputError(
      `${which} carries ${count} elements across its snapshots; the cap is MAX_COMPARE_ELEMENTS = ${MAX_COMPARE_ELEMENTS}`
    );
  return raw.map((e) => normalizeCompareSnapshot(e));
}

/** Elements in one raw snapshot input (a bare array, or an object's `elements`), 0 when unreadable. */
function rawElementCount(input: unknown): number {
  if (Array.isArray(input)) return input.length;
  if (typeof input === 'object' && input !== null) {
    const els = (input as { elements?: unknown }).elements;
    if (Array.isArray(els)) return els.length;
  }
  return 0;
}

function addCounts(
  into: Partial<Record<ExclusionReason, number>>,
  from: Partial<Record<ExclusionReason, number>>
): void {
  for (const [k, v] of Object.entries(from) as Array<[ExclusionReason, number]>) {
    into[k] = (into[k] ?? 0) + v;
  }
}

/** Compare one reference envelope with one target envelope of the same width. */
function comparePair(
  reference: DesignCompareSnapshot,
  target: DesignCompareSnapshot,
  options: DesignCompareOptions
): ComparedPair {
  const source = sharedStructureSource(reference, target);
  const ref = prepareSide(reference, source, options.bandGapPx);
  const tgt = prepareSide(target, source, options.bandGapPx);
  const { matching, alignment } = runMatching(ref, tgt, options);
  const width = reference.viewport?.width ?? target.viewport?.width ?? null;
  if (ref.tree.elements.length === 0 || tgt.tree.elements.length === 0) {
    return { width, structureSource: source, matching, dimensions: allUnknown('no-elements') };
  }
  return {
    width,
    structureSource: source,
    matching,
    dimensions: {
      layout: layoutDimension(ref, tgt, alignment),
      geometry: geometryDimension(ref, tgt, matching),
      typeScale: typeScaleDimension(ref, tgt),
      palette: paletteDimension(ref, tgt),
      spacing: spacingDimension(ref, tgt, alignment),
      surface: surfaceDimension(ref, tgt),
      components: componentsDimension(ref, tgt, matching),
    },
  };
}

/**
 * Compare a target page with a reference page, dimension by dimension (D6).
 *
 * Each side is normalised (`normalizeCompareSnapshot`); a side may carry up to
 * 4 envelopes, one per viewport, paired with the other side's by width within
 * `viewportWidthTolerancePx` (closest first). Unequal widths are never
 * rescaled: a single pair of unequal widths is `not-comparable` /
 * `viewport-mismatch` with every dimension `unknown`. There is no total.
 */
export function compareDesignSnapshots(
  reference: CompareSideInput,
  target: CompareSideInput,
  options: DesignCompareOptions = {}
): DesignComparison {
  checkMode(options.matching);
  return compareNormalizedSnapshots(
    normalizeCompareSide(reference, 'reference'),
    normalizeCompareSide(target, 'target'),
    options
  );
}

/**
 * {@link compareDesignSnapshots} over sides already normalised by
 * {@link normalizeCompareSide}: what the request layer calls, so the
 * envelopes it echoes are exactly the ones compared (one normalisation).
 */
export function compareNormalizedSnapshots(
  refs: DesignCompareSnapshot[],
  tgts: DesignCompareSnapshot[],
  options: DesignCompareOptions = {}
): DesignComparison {
  checkMode(options.matching);
  const tolerance = options.viewportWidthTolerancePx ?? 0;
  const excluded: DesignComparison['excluded'] = { reference: {}, target: {} };
  for (const e of refs) addCounts(excluded.reference, partitionVisible(e).excluded);
  for (const e of tgts) addCounts(excluded.target, partitionVisible(e).excluded);
  const viewport = {
    reference: refs.map((e) => e.viewport),
    target: tgts.map((e) => e.viewport),
  };

  // Pair envelopes: known widths within tolerance (closest first, then order);
  // a lone envelope on each side pairs whatever its width is known to be.
  const pairsIdx: Array<[number, number]> = [];
  const usedR = new Set<number>();
  const usedT = new Set<number>();
  const widthOf = (e: DesignCompareSnapshot): number | null => e.viewport?.width ?? null;
  const cands: Array<{ i: number; j: number; d: number }> = [];
  refs.forEach((r, i) =>
    tgts.forEach((t, j) => {
      const wr = widthOf(r);
      const wt = widthOf(t);
      if (wr !== null && wt !== null && Math.abs(wr - wt) <= tolerance)
        cands.push({ i, j, d: Math.abs(wr - wt) });
    })
  );
  cands.sort((a, b) => a.d - b.d || a.i - b.i || a.j - b.j);
  for (const c of cands) {
    if (usedR.has(c.i) || usedT.has(c.j)) continue;
    usedR.add(c.i);
    usedT.add(c.j);
    pairsIdx.push([c.i, c.j]);
  }
  // Unknown widths pair with unknown widths, in order; a lone unknown pairs with the lone other side.
  const freeR = refs.map((_, i) => i).filter((i) => !usedR.has(i));
  const freeT = tgts.map((_, j) => j).filter((j) => !usedT.has(j));
  if (refs.length === 1 && tgts.length === 1 && pairsIdx.length === 0) {
    if (widthOf(refs[0]) === null || widthOf(tgts[0]) === null) {
      pairsIdx.push([0, 0]);
      freeR.length = 0;
      freeT.length = 0;
    }
  } else {
    const nullR = freeR.filter((i) => widthOf(refs[i]) === null);
    const nullT = freeT.filter((j) => widthOf(tgts[j]) === null);
    for (let k = 0; k < Math.min(nullR.length, nullT.length); k++) {
      pairsIdx.push([nullR[k], nullT[k]]);
      usedR.add(nullR[k]);
      usedT.add(nullT[k]);
    }
  }
  pairsIdx.sort((a, b) => a[0] - b[0]);
  const unpairedViewports = {
    reference: refs
      .map((e, i) => (pairsIdx.some((p) => p[0] === i) ? null : widthOf(e)))
      .filter((w): w is number => w !== null),
    target: tgts
      .map((e, j) => (pairsIdx.some((p) => p[1] === j) ? null : widthOf(e)))
      .filter((w): w is number => w !== null),
    unknownWidth: {
      reference: refs.filter((e, i) => widthOf(e) === null && !pairsIdx.some((p) => p[0] === i))
        .length,
      target: tgts.filter((e, j) => widthOf(e) === null && !pairsIdx.some((p) => p[1] === j))
        .length,
    },
  };

  if (pairsIdx.length === 0) {
    return {
      status: 'not-comparable',
      reason: 'viewport-mismatch',
      viewport,
      pairs: [
        {
          width: null,
          structureSource: sharedStructureSource(refs[0], tgts[0]),
          matching: null,
          dimensions: allUnknown('viewport-mismatch'),
        },
      ],
      unpairedViewports,
      excluded,
    };
  }

  return {
    status: 'compared',
    viewport,
    pairs: pairsIdx.map(([i, j]) => comparePair(refs[i], tgts[j], options)),
    unpairedViewports,
    excluded,
  };
}
