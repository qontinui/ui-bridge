/**
 * `/design/style-fingerprint` core — a proportion-based style vector: does a
 * page speak the same design language as another, whatever its layout?
 *
 * The fingerprint is a list of named components, each one quantity with its
 * unit and derivation. `token` components depend only on the style values in
 * use and their counts (expected stable across layouts); `composition`
 * components are area shares and DO move with layout. No component is an
 * absolute position.
 *
 * `fingerprintDistance` answers one entry per component. There is no
 * aggregate, and none may be built from these outputs: a weight vector over
 * components is a weighted sum — an overall score by another name. A consumer
 * that must order results uses Pareto fronts, per-component ranked lists, or a
 * declared lexicographic order.
 *
 * Plan: 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style
 * (D7). Pure: no DOM access.
 */

import type { ElementDesignData } from '../core/types';
import { buildContainmentTree, type StructureSource } from './design-bands';
import {
  FONT_SIZE_COLLAPSE_PX,
  bodySize,
  chromaOf,
  clusterPalette,
  collapseDistinct,
  cornerRadiusPx,
  fontSizeOf,
  fontWeightOf,
  inventoryOf,
  isHeading,
  isTextBearing,
  median,
  paletteColors,
  primaryFamilyOf,
  r4,
  shadowLayersOf,
  spacingBaseUnit,
  spacingScale,
  weightedQuantile,
} from './design-measures';
import {
  DesignCompareInputError,
  asDesignData,
  normalizeCompareSnapshot,
  partitionVisible,
  type CompareElement,
  type DesignCompareSnapshot,
} from './design-snapshot';
import { isVisibleColor, parseColor } from './color-utils';
import { clip, renderedLeaves, unionArea, type Rect } from './quality/geometry';
import { readBorder } from './quality/surface-edge';
import { rgbToLab } from './style-color';
import { lengthToPx, ratioString } from './style-inference';

/** Stored fingerprints compare only within one version. */
export const STYLE_FINGERPRINT_VERSION = 'ui-bridge/style-fingerprint@1';

export type FingerprintGroup = 'token' | 'composition';

export type FingerprintComponentId =
  | 'headingToBody'
  | 'typeScaleRatio'
  | 'typeStepCount'
  | 'weightSpread'
  | 'familyCount'
  | 'lineHeightRatio'
  | 'whitespaceShare'
  | 'density'
  | 'paletteSize'
  | 'lightnessSpread'
  | 'chromaSpread'
  | 'accentShare'
  | 'radiusFamily'
  | 'pillShare'
  | 'shadowSoftness'
  | 'shadowShare'
  | 'borderShare'
  | 'imageShare'
  | 'spacingBaseUnit'
  | 'spacingStepCount';

export type FingerprintUnit =
  | 'ratio'
  | 'count'
  | 'weight'
  | 'share'
  | 'elements-per-100000px2'
  | 'L*'
  | 'C*'
  | 'px';

export type FingerprintUnknownReason =
  | 'no-elements'
  | 'no-values'
  | 'single-value'
  | 'page-area-unknown';

export interface FingerprintComponent {
  id: FingerprintComponentId;
  group: FingerprintGroup;
  status: 'measured' | 'unknown';
  /** The measured value; null when unknown. `spacingBaseUnit` may be `'none'`. */
  value: number | 'none' | null;
  unit: FingerprintUnit;
  derivation: string;
  reason?: FingerprintUnknownReason;
  /** Area components: how leaves were told from containers (as `ViewportCoverage.leafBy`). */
  leafBy?: 'parentId' | 'geometry';
}

export interface StyleFingerprint {
  version: typeof STYLE_FINGERPRINT_VERSION;
  components: FingerprintComponent[];
  /** What the fingerprint was computed over. */
  capture: {
    elements: number;
    rendered: number;
    excluded: Partial<Record<string, number>>;
    structureSource: StructureSource;
    coordinateSpace: DesignCompareSnapshot['coordinateSpace'];
    pageArea: number | null;
  };
}

/** How a component's distance is measured (D7). */
export type DistanceUnit =
  | 'log-ratio'
  | 'share-points'
  | 'count'
  | 'weight'
  | 'L*'
  | 'C*'
  | 'elements-per-100000px2'
  | 'equality';

const SPEC: Record<
  FingerprintComponentId,
  { group: FingerprintGroup; unit: FingerprintUnit; distance: DistanceUnit; derivation: string }
> = {
  headingToBody: {
    group: 'token',
    unit: 'ratio',
    distance: 'log-ratio',
    derivation: 'largest heading font size (else largest size) / body size',
  },
  typeScaleRatio: {
    group: 'token',
    unit: 'ratio',
    distance: 'log-ratio',
    derivation:
      'geometric mean of consecutive ratios of distinct text font sizes (collapsed within 0.5 px)',
  },
  typeStepCount: {
    group: 'token',
    unit: 'count',
    distance: 'log-ratio',
    derivation: 'distinct text font sizes after collapsing within 0.5 px',
  },
  weightSpread: {
    group: 'token',
    unit: 'weight',
    distance: 'weight',
    derivation: 'max - min numeric font weight among text-bearing elements',
  },
  familyCount: {
    group: 'token',
    unit: 'count',
    distance: 'count',
    derivation: 'distinct primary font families among text-bearing elements',
  },
  lineHeightRatio: {
    group: 'token',
    unit: 'ratio',
    distance: 'log-ratio',
    derivation: 'median of lineHeight / fontSize over text-bearing elements',
  },
  whitespaceShare: {
    group: 'composition',
    unit: 'share',
    distance: 'share-points',
    derivation: '1 - union area of rendered leaf rects clipped to the page / page area',
  },
  density: {
    group: 'composition',
    unit: 'elements-per-100000px2',
    distance: 'elements-per-100000px2',
    derivation: 'rendered leaf elements on the page / page area x 100000',
  },
  paletteSize: {
    group: 'token',
    unit: 'count',
    distance: 'count',
    derivation: 'colours after ΔE2000 < 2.3 clustering',
  },
  lightnessSpread: {
    group: 'token',
    unit: 'L*',
    distance: 'L*',
    derivation: 'p90 - p10 of CIELAB L* over the clustered palette, weighted by element count',
  },
  chromaSpread: {
    group: 'token',
    unit: 'C*',
    distance: 'C*',
    derivation: 'p90 - p10 of CIELAB C* over the clustered palette, weighted by element count',
  },
  accentShare: {
    group: 'composition',
    unit: 'share',
    distance: 'share-points',
    derivation:
      'union area of elements whose background or text colour has C* >= 30 / union area of coloured elements',
  },
  radiusFamily: {
    group: 'token',
    unit: 'px',
    distance: 'log-ratio',
    derivation: 'median non-zero, non-pill corner radius',
  },
  pillShare: {
    group: 'token',
    unit: 'share',
    distance: 'share-points',
    derivation: 'share of radiused elements whose radius is at least half their height',
  },
  shadowSoftness: {
    group: 'token',
    unit: 'px',
    distance: 'log-ratio',
    derivation: 'median blur radius over visible shadow layers',
  },
  shadowShare: {
    group: 'token',
    unit: 'share',
    distance: 'share-points',
    derivation:
      'share of rendered elements with any visible shadow layer, over those whose boxShadow reads (an absent or empty one does not)',
  },
  borderShare: {
    group: 'token',
    unit: 'share',
    distance: 'share-points',
    derivation:
      'share of rendered elements with a visible border, over those whose border shorthand reads (an empty one does not)',
  },
  imageShare: {
    group: 'composition',
    unit: 'share',
    distance: 'share-points',
    derivation:
      'union area of image elements and url() backgrounds clipped to the page / page area',
  },
  spacingBaseUnit: {
    group: 'token',
    unit: 'px',
    distance: 'equality',
    derivation: 'largest of 8/4/2 px dividing at least 80% of distinct spacing values, else none',
  },
  spacingStepCount: {
    group: 'token',
    unit: 'count',
    distance: 'log-ratio',
    derivation: 'distinct non-zero px spacing values',
  },
};

/** Component ids in fingerprint order. */
export const FINGERPRINT_COMPONENTS: readonly FingerprintComponentId[] = Object.keys(
  SPEC
) as FingerprintComponentId[];

/** Chroma at or above which a colour is an accent (D7 `accentShare`). */
export const ACCENT_MIN_CHROMA = 30;

const IMAGE_TYPES = new Set(['img', 'image', 'picture', 'svg', 'video', 'canvas']);

function measured(
  id: FingerprintComponentId,
  value: number | 'none',
  extra: Partial<FingerprintComponent> = {}
): FingerprintComponent {
  const s = SPEC[id];
  return {
    id,
    group: s.group,
    status: 'measured',
    value: typeof value === 'number' ? r4(value) : value,
    unit: s.unit,
    derivation: s.derivation,
    ...extra,
  };
}

function unknown(
  id: FingerprintComponentId,
  reason: FingerprintUnknownReason,
  extra: Partial<FingerprintComponent> = {}
): FingerprintComponent {
  const s = SPEC[id];
  return {
    id,
    group: s.group,
    status: 'unknown',
    value: null,
    unit: s.unit,
    derivation: s.derivation,
    reason,
    ...extra,
  };
}

/**
 * `lineHeight / fontSize` through #373's ratio normalisation; null for
 * `normal`, unreadable, or a ratio that is not a finite number > 0 (a `0px`
 * line height or a `0px` font size), which has no logarithm to compare.
 */
function lineHeightRatioOf(el: CompareElement, rootFontSizePx: number): number | null {
  const lh = el.styles.lineHeight?.trim().toLowerCase();
  if (!lh || lh === 'normal') return null;
  let ratio: number;
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(lh)) ratio = parseFloat(ratioString(parseFloat(lh)));
  else {
    const px = lengthToPx(lh, rootFontSizePx);
    const size = fontSizeOf(el, rootFontSizePx);
    if (px === null || size === null || size <= 0) return null;
    ratio = parseFloat(ratioString(px / size));
  }
  return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
}

/**
 * The rendered leaves of the snapshot, through the quality metrics' own
 * `renderedLeaves`: by the `parentId` chain when the snapshot carries the DOM
 * tree, else by geometric containment.
 */
function leavesOf(
  snapshot: DesignCompareSnapshot,
  source: StructureSource
): { leaves: CompareElement[]; leafBy: 'parentId' | 'geometry' } {
  const { visible } = partitionVisible(snapshot);
  const visibleIds = new Set(visible.map((el) => el.elementId));
  const byId = new Map(snapshot.elements.map((el) => [el.elementId, el]));
  // Geometric mode carries no `structure`, so `renderedLeaves` would judge
  // each element by its own styles and rect alone and count a collected
  // `hiddenReason` (clipped, no-layout, …) as rendered: give it the rendered
  // elements only. DOM mode keeps every element and marks the excluded ones
  // invisible, which its parentId chain needs.
  const rendered = source === 'dom' ? snapshot.elements : visible;
  const data: ElementDesignData[] = rendered.map((el) => {
    const d = asDesignData(el);
    if (source === 'dom') {
      d.structure = {
        tagName: el.type,
        visible: visibleIds.has(el.elementId),
        parentId: el.parentId,
        scrollWidth: el.rect.width,
        clientWidth: el.rect.width,
        scrollHeight: el.rect.height,
        clientHeight: el.rect.height,
      };
    }
    return d;
  });
  const leaves = renderedLeaves(data).map((d) => byId.get(d.elementId) as CompareElement);
  return { leaves, leafBy: source === 'dom' ? 'parentId' : 'geometry' };
}

/** The element's `boxShadow` reads as a value (`none` included); absent or empty does not. */
function hasReadableShadow(el: CompareElement): boolean {
  const v = el.styles.boxShadow;
  return typeof v === 'string' && v.trim() !== '';
}

function clippedArea(rects: readonly Rect[], page: Rect): number {
  return unionArea(rects.map((r) => clip(r, page)).filter((r): r is Rect => r !== null));
}

/**
 * Compute the style fingerprint (D7) of one snapshot (any form
 * `normalizeCompareSnapshot` accepts).
 *
 * Token components need no viewport. Area (composition) components need the
 * page extent in a document coordinate space; without it they answer
 * `unknown` / `page-area-unknown`. A component with nothing to measure is
 * `unknown`, never 0 — the fingerprint never inherits a quality metric's
 * empty-input score.
 */
export function computeStyleFingerprint(input: unknown): StyleFingerprint {
  const snapshot = normalizeCompareSnapshot(input);
  const tree = buildContainmentTree(snapshot);
  const { visible, excluded } = partitionVisible(snapshot);
  const root = snapshot.rootFontSizePx;
  const page =
    snapshot.page && snapshot.coordinateSpace === 'document'
      ? { x: 0, y: 0, width: snapshot.page.scrollWidth, height: snapshot.page.scrollHeight }
      : null;
  const pageArea = page && page.width * page.height > 0 ? page.width * page.height : null;
  const components: FingerprintComponent[] = [];

  if (visible.length === 0) {
    for (const id of FINGERPRINT_COMPONENTS) components.push(unknown(id, 'no-elements'));
    return {
      version: STYLE_FINGERPRINT_VERSION,
      components,
      capture: {
        elements: snapshot.elements.length,
        rendered: 0,
        excluded,
        structureSource: tree.source,
        coordinateSpace: snapshot.coordinateSpace,
        pageArea,
      },
    };
  }

  const inventory = inventoryOf(visible, root);
  const text = visible.filter(isTextBearing);
  const isLeaf = (el: CompareElement): boolean =>
    (tree.children.get(el.elementId)?.length ?? 0) === 0;

  // --- type ---
  const sizes = text.map((el) => fontSizeOf(el, root)).filter((v): v is number => v !== null);
  const distinct = collapseDistinct(sizes, FONT_SIZE_COLLAPSE_PX);
  const body = bodySize(visible, isLeaf, inventory, root);
  if (body === null || sizes.length === 0) components.push(unknown('headingToBody', 'no-values'));
  else {
    const headings = text
      .filter(isHeading)
      .map((el) => fontSizeOf(el, root))
      .filter((v): v is number => v !== null);
    const top = headings.length > 0 ? Math.max(...headings) : Math.max(...distinct);
    components.push(
      measured('headingToBody', top / body.px, {
        derivation: `${SPEC.headingToBody.derivation}; body ${body.derivation}, heading from ${headings.length > 0 ? 'headings' : 'largest size'}`,
      })
    );
  }
  if (distinct.length === 0) components.push(unknown('typeScaleRatio', 'no-values'));
  else if (distinct.length === 1) components.push(unknown('typeScaleRatio', 'single-value'));
  else
    components.push(
      measured(
        'typeScaleRatio',
        Math.pow(distinct[distinct.length - 1] / distinct[0], 1 / (distinct.length - 1))
      )
    );
  components.push(
    distinct.length === 0
      ? unknown('typeStepCount', 'no-values')
      : measured('typeStepCount', distinct.length)
  );
  const weights = text.map(fontWeightOf).filter((v): v is number => v !== null);
  components.push(
    weights.length === 0
      ? unknown('weightSpread', 'no-values')
      : measured('weightSpread', Math.max(...weights) - Math.min(...weights))
  );
  const families = new Set(text.map(primaryFamilyOf).filter((v): v is string => v !== null));
  components.push(
    families.size === 0
      ? unknown('familyCount', 'no-values')
      : measured('familyCount', families.size)
  );
  const lineRatios = text
    .map((el) => lineHeightRatioOf(el, root))
    .filter((v): v is number => v !== null);
  const lineMedian = median(lineRatios);
  components.push(
    lineMedian === null
      ? unknown('lineHeightRatio', 'no-values')
      : measured('lineHeightRatio', lineMedian)
  );

  // --- composition: whitespace and density ---
  const { leaves, leafBy } = leavesOf(snapshot, tree.source);
  if (page === null || pageArea === null) {
    components.push(unknown('whitespaceShare', 'page-area-unknown', { leafBy }));
    components.push(unknown('density', 'page-area-unknown', { leafBy }));
  } else {
    const onPage = leaves.filter((el) => clip(el.rect, page) !== null);
    const covered = clippedArea(
      onPage.map((el) => el.rect),
      page
    );
    components.push(measured('whitespaceShare', 1 - Math.min(1, covered / pageArea), { leafBy }));
    components.push(measured('density', (onPage.length / pageArea) * 100000, { leafBy }));
  }

  // --- palette ---
  const colors = paletteColors(inventory);
  const clusters = clusterPalette(colors);
  if (clusters.length === 0) {
    components.push(unknown('paletteSize', 'no-values'));
    components.push(unknown('lightnessSpread', 'no-values'));
    components.push(unknown('chromaSpread', 'no-values'));
  } else {
    components.push(measured('paletteSize', clusters.length));
    const spread = (get: (labv: [number, number, number]) => number): number => {
      const items = clusters.map((k) => ({
        value: get(k.representative.lab),
        weight: k.elementCount,
      }));
      return (weightedQuantile(items, 0.9) as number) - (weightedQuantile(items, 0.1) as number);
    };
    components.push(
      measured(
        'lightnessSpread',
        spread((l) => l[0])
      )
    );
    components.push(
      measured(
        'chromaSpread',
        spread((l) => chromaOf(l))
      )
    );
  }

  // --- composition: accent and image area ---
  if (page === null || pageArea === null) {
    components.push(unknown('accentShare', 'page-area-unknown'));
  } else {
    const coloured: Rect[] = [];
    const accent: Rect[] = [];
    const chroma = (v: string | undefined): number | null => {
      const c = parseColor(v);
      return isVisibleColor(c) ? chromaOf(rgbToLab({ r: c.r, g: c.g, b: c.b, a: c.a })) : null;
    };
    for (const el of visible) {
      const bg = chroma(el.styles.backgroundColor);
      const fg = isTextBearing(el) && isLeaf(el) ? chroma(el.styles.color) : null;
      if (bg === null && fg === null) continue;
      coloured.push(el.rect);
      if ((bg ?? 0) >= ACCENT_MIN_CHROMA || (fg ?? 0) >= ACCENT_MIN_CHROMA) accent.push(el.rect);
    }
    const colouredArea = clippedArea(coloured, page);
    components.push(
      colouredArea > 0
        ? measured('accentShare', clippedArea(accent, page) / colouredArea)
        : unknown('accentShare', 'no-values')
    );
  }

  // --- surface ---
  const radii: number[] = [];
  let radiused = 0;
  let pills = 0;
  const blurs: number[] = [];
  let shadowed = 0;
  let shadowReadable = 0;
  let bordered = 0;
  let borderReadable = 0;
  for (const el of visible) {
    const r = cornerRadiusPx(el, root);
    if (r !== null) {
      radiused++;
      if (r >= el.rect.height / 2) pills++;
      else radii.push(r);
    }
    // An absent or empty `boxShadow` (React Native) is unread, not "none".
    if (hasReadableShadow(el)) {
      shadowReadable++;
      const layers = shadowLayersOf(el, root);
      if (layers.length > 0) shadowed++;
      for (const l of layers) blurs.push(l.blur);
    }
    // An unreadable border (an empty shorthand: Chrome's per-side border, or
    // React Native) is left out of the share's denominator, not counted as none.
    const border = readBorder(el);
    if (border !== 'unreadable') {
      borderReadable++;
      if (border === 'visible') bordered++;
    }
  }
  const radiusMedian = median(radii);
  components.push(
    radiusMedian === null || radiusMedian <= 0
      ? unknown('radiusFamily', 'no-values')
      : measured('radiusFamily', radiusMedian)
  );
  components.push(
    radiused === 0 ? unknown('pillShare', 'no-values') : measured('pillShare', pills / radiused)
  );
  const blurMedian = median(blurs);
  components.push(
    blurMedian === null || blurMedian <= 0
      ? unknown('shadowSoftness', 'no-values')
      : measured('shadowSoftness', blurMedian)
  );
  components.push(
    shadowReadable === 0
      ? unknown('shadowShare', 'no-values')
      : measured('shadowShare', shadowed / shadowReadable)
  );
  components.push(
    borderReadable === 0
      ? unknown('borderShare', 'no-values')
      : measured('borderShare', bordered / borderReadable)
  );

  if (page === null || pageArea === null) {
    components.push(unknown('imageShare', 'page-area-unknown'));
  } else {
    const images = visible.filter(
      (el) =>
        IMAGE_TYPES.has(el.type.trim().toLowerCase()) ||
        el.role === 'img' ||
        /url\(/i.test(el.styles.backgroundImage ?? '')
    );
    components.push(
      measured(
        'imageShare',
        clippedArea(
          images.map((el) => el.rect),
          page
        ) / pageArea
      )
    );
  }

  // --- spacing ---
  const scale = spacingScale(inventory, root);
  const unit = spacingBaseUnit(scale);
  components.push(
    unit === null ? unknown('spacingBaseUnit', 'no-values') : measured('spacingBaseUnit', unit)
  );
  components.push(
    scale.length === 0
      ? unknown('spacingStepCount', 'no-values')
      : measured('spacingStepCount', scale.length)
  );

  const order = new Map(FINGERPRINT_COMPONENTS.map((id, i) => [id, i]));
  components.sort((a, b) => (order.get(a.id) as number) - (order.get(b.id) as number));
  return {
    version: STYLE_FINGERPRINT_VERSION,
    components,
    capture: {
      elements: snapshot.elements.length,
      rendered: visible.length,
      excluded,
      structureSource: tree.source,
      coordinateSpace: snapshot.coordinateSpace,
      pageArea,
    },
  };
}

// ============================================================================
// Distance
// ============================================================================

export interface FingerprintDistanceComponent {
  id: FingerprintComponentId;
  group: FingerprintGroup;
  status: 'measured' | 'unknown';
  a: number | 'none' | null;
  b: number | 'none' | null;
  /**
   * `|ln(a/b)|` (log-ratio), `|a − b|` (share-points or the component's own
   * unit); null when unknown, and for `equality` components (see `equal`).
   */
  delta: number | null;
  deltaUnit: DistanceUnit;
  /** `equality` components only: whether the two values are equal. */
  equal?: boolean;
  reason?:
    | 'unknown-on-a'
    | 'unknown-on-b'
    | 'missing-on-a'
    | 'missing-on-b'
    /** A value with no distance: not finite, or (log-ratio) not > 0. */
    | 'not-comparable-on-a'
    | 'not-comparable-on-b';
}

export interface FingerprintDistance {
  version: typeof STYLE_FINGERPRINT_VERSION;
  components: FingerprintDistanceComponent[];
}

/**
 * Per-component distance between two fingerprints (D7). `unknown` on either
 * side is `unknown`. Mismatched versions are refused
 * ({@link DesignCompareInputError}). There is no aggregate.
 */
export function fingerprintDistance(a: StyleFingerprint, b: StyleFingerprint): FingerprintDistance {
  if (a?.version !== STYLE_FINGERPRINT_VERSION || b?.version !== STYLE_FINGERPRINT_VERSION)
    throw new DesignCompareInputError(
      `fingerprint versions differ or are unknown (${JSON.stringify(a?.version)} vs ${JSON.stringify(b?.version)}); only ${STYLE_FINGERPRINT_VERSION} is compared`
    );
  const byIdB = new Map(b.components.map((c) => [c.id, c]));
  const byIdA = new Map(a.components.map((c) => [c.id, c]));
  const components = FINGERPRINT_COMPONENTS.map((id): FingerprintDistanceComponent => {
    const s = SPEC[id];
    const ca = byIdA.get(id);
    const cb = byIdB.get(id);
    const base = {
      id,
      group: s.group,
      a: ca?.value ?? null,
      b: cb?.value ?? null,
      deltaUnit: s.distance,
    };
    if (!ca) return { ...base, status: 'unknown', delta: null, reason: 'missing-on-a' };
    if (!cb) return { ...base, status: 'unknown', delta: null, reason: 'missing-on-b' };
    if (ca.status !== 'measured' || ca.value === null)
      return { ...base, status: 'unknown', delta: null, reason: 'unknown-on-a' };
    if (cb.status !== 'measured' || cb.value === null)
      return { ...base, status: 'unknown', delta: null, reason: 'unknown-on-b' };
    if (s.distance === 'equality')
      return { ...base, status: 'measured', delta: null, equal: ca.value === cb.value };
    const va = ca.value as number;
    const vb = cb.value as number;
    // A log-ratio needs both values finite and > 0; anything else would read
    // as Infinity or NaN under `measured`.
    const usable = (v: number): boolean =>
      typeof v === 'number' && Number.isFinite(v) && (s.distance !== 'log-ratio' || v > 0);
    if (!usable(va))
      return { ...base, status: 'unknown', delta: null, reason: 'not-comparable-on-a' };
    if (!usable(vb))
      return { ...base, status: 'unknown', delta: null, reason: 'not-comparable-on-b' };
    const delta = s.distance === 'log-ratio' ? Math.abs(Math.log(va / vb)) : Math.abs(va - vb);
    return { ...base, status: 'measured', delta: r4(delta) };
  });
  return { version: STYLE_FINGERPRINT_VERSION, components };
}

// ============================================================================
// Test tolerances
// ============================================================================

/**
 * Per-component stability tolerances for the TOKEN group (D7) —
 * documentation and test constants, not a verdict: no response carries a
 * `withinTolerance` field. `log-ratio` tolerances bound `delta`; `absolute`
 * ones bound `|a − b|` in the component's own unit (counts stay counts even
 * where the distance is a log-ratio); `equal` requires equal values.
 * Composition components have no stability tolerance: they move with layout.
 * Phase 6 may revise these; changing one is a reviewed change to this
 * constant, never a fixture tweak.
 */
export const FINGERPRINT_TEST_TOLERANCES: Readonly<
  Partial<
    Record<
      FingerprintComponentId,
      | { measure: 'log-ratio'; max: number }
      | { measure: 'absolute'; max: number }
      | { measure: 'equal' }
    >
  >
> = {
  headingToBody: { measure: 'log-ratio', max: 0.05 },
  typeScaleRatio: { measure: 'log-ratio', max: 0.05 },
  lineHeightRatio: { measure: 'log-ratio', max: 0.05 },
  radiusFamily: { measure: 'log-ratio', max: 0.05 },
  shadowSoftness: { measure: 'log-ratio', max: 0.05 },
  typeStepCount: { measure: 'absolute', max: 1 },
  familyCount: { measure: 'absolute', max: 1 },
  paletteSize: { measure: 'absolute', max: 1 },
  spacingStepCount: { measure: 'absolute', max: 1 },
  weightSpread: { measure: 'absolute', max: 0 },
  lightnessSpread: { measure: 'absolute', max: 3 },
  chromaSpread: { measure: 'absolute', max: 3 },
  borderShare: { measure: 'absolute', max: 0.05 },
  pillShare: { measure: 'absolute', max: 0.05 },
  shadowShare: { measure: 'absolute', max: 0.05 },
  spacingBaseUnit: { measure: 'equal' },
};
