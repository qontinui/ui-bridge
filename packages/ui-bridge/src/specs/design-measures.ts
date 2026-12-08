/**
 * Raw measurements shared by `/design/compare` (`design-compare.ts`) and the
 * style fingerprint (`style-fingerprint.ts`): role resolution, label
 * normalisation, which elements bear text, the body font size (D6 "Body size
 * derivation"), palette clustering, the spacing base unit and the
 * distribution statistics. Every function returns a measurement or `null`;
 * none returns a score.
 *
 * Plan: 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style.
 * Pure: no DOM access.
 */

import { impliedAriaRole } from '../core/element-kind';
import type { CompareElement } from './design-snapshot';
import { deltaE2000, parseColor, rgbToLab } from './style-color';
import {
  buildStyleInventory,
  lengthToPx,
  normalizeFontFamily,
  normalizeFontWeight,
  primaryFamily,
  type InventoryEntry,
  type StyleInventory,
  visibleShadowLayers,
} from './style-inference';

// ============================================================================
// Roles and labels
// ============================================================================

/**
 * The role an element is compared under (D5 item 1): its explicit or
 * collected `role`, else its `type` through `impliedAriaRole` (so a registered
 * `button` and an ARIA `role=button` div both read `button`), else the raw
 * `type`. Lower-cased.
 */
export function resolvedRole(el: CompareElement): string {
  const explicit = el.role?.trim().toLowerCase();
  if (explicit) return explicit;
  const type = el.type.trim().toLowerCase();
  return impliedAriaRole(type) ?? type;
}

/**
 * A label as matching compares it: NFKC, lower-cased, whitespace collapsed
 * and trimmed. `null` when shorter than 2 characters (too weak to pair on).
 */
export function normalizeLabel(label: string | undefined): string | null {
  if (typeof label !== 'string') return null;
  let folded = label;
  try {
    folded = label.normalize('NFKC');
  } catch {
    // An engine without Unicode normalisation (some Hermes builds) compares unfolded.
  }
  const n = folded.toLowerCase().replace(/\s+/g, ' ').trim();
  return n.length >= 2 ? n : null;
}

/** Tag names that bear text (D6). */
const TEXT_TAGS = new Set(['p', 'span', 'li', 'td', 'label', 'figcaption']);
/** `ContentType` values that bear text (D6), plus the `text`-family values. */
const TEXT_CONTENT_TYPES = new Set([
  'paragraph',
  'list-item',
  'table-cell',
  'table-header',
  'label',
  'caption',
  'description-text',
  'nav-text',
  'text',
  'body-text',
  'content-generic',
]);

/** A heading: role `heading`, or type `heading` / `h1`-`h6`. */
export function isHeading(el: CompareElement): boolean {
  if (el.role?.trim().toLowerCase() === 'heading') return true;
  const type = el.type.trim().toLowerCase();
  return type === 'heading' || /^h[1-6]$/.test(type);
}

/** A text-bearing element: a non-empty label, a text type (tag or `ContentType`), or a heading. */
export function isTextBearing(el: CompareElement): boolean {
  if (typeof el.label === 'string' && el.label.trim() !== '') return true;
  const type = el.type.trim().toLowerCase();
  return TEXT_TAGS.has(type) || TEXT_CONTENT_TYPES.has(type) || isHeading(el);
}

// ============================================================================
// Typography
// ============================================================================

/** The element's font size in px, or null when it is not an absolute length. */
export function fontSizeOf(el: CompareElement, rootFontSizePx: number): number | null {
  const v = el.styles.fontSize;
  if (typeof v !== 'string' || v.trim() === '') return null;
  const px = lengthToPx(v, rootFontSizePx);
  return px !== null && px > 0 ? px : null;
}

/** The element's numeric font weight, or null. */
export function fontWeightOf(el: CompareElement): number | null {
  const v = el.styles.fontWeight;
  if (typeof v !== 'string') return null;
  const w = normalizeFontWeight(v);
  return w === null ? null : parseFloat(w);
}

/** The element's primary font family (first of the normalised stack), or null. */
export function primaryFamilyOf(el: CompareElement): string | null {
  const v = el.styles.fontFamily;
  if (typeof v !== 'string' || v.trim() === '') return null;
  const f = primaryFamily(normalizeFontFamily(v));
  return f === '' ? null : f;
}

export interface BodySize {
  px: number;
  /**
   * `text-bearing-leaf-mode`: the font size with the most text-bearing leaf
   * elements (ties to the smaller size). `inventory-rank-1`: no element
   * qualified, so the inventory's most used font size.
   */
  derivation: 'text-bearing-leaf-mode' | 'inventory-rank-1';
  /** Elements the mode was taken over (0 for the inventory fallback). */
  basis: number;
}

/**
 * The body font size (D6): the most common size among text-bearing LEAF
 * elements, ties to the smaller size; else the inventory's rank-1 size; else
 * null.
 */
export function bodySize(
  visible: readonly CompareElement[],
  isLeaf: (el: CompareElement) => boolean,
  inventory: StyleInventory,
  rootFontSizePx: number
): BodySize | null {
  const counts = new Map<number, number>();
  let basis = 0;
  for (const el of visible) {
    if (!isLeaf(el) || !isTextBearing(el)) continue;
    const px = fontSizeOf(el, rootFontSizePx);
    if (px === null) continue;
    const key = Math.round(px * 100) / 100;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    basis++;
  }
  if (counts.size > 0) {
    const [px] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    return { px, derivation: 'text-bearing-leaf-mode', basis };
  }
  const first = inventory.entries.fontSizes.find((e) => e.normalized);
  const px = first ? lengthToPx(first.value, rootFontSizePx) : null;
  return px !== null && px > 0 ? { px, derivation: 'inventory-rank-1', basis: 0 } : null;
}

/** Sorted distinct values, collapsing any value within `within` of the previous kept one. */
export function collapseDistinct(values: readonly number[], within: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    if (out.length === 0 || v - out[out.length - 1] > within) out.push(v);
  }
  return out;
}

/** Font sizes are one step when within this many px (D7 `typeScaleRatio`). */
export const FONT_SIZE_COLLAPSE_PX = 0.5;

// ============================================================================
// Inventory, palette and spacing
// ============================================================================

/** The style inventory of the rendered elements only, so a hidden element's colour stays out. */
export function inventoryOf(
  visible: readonly CompareElement[],
  rootFontSizePx: number
): StyleInventory {
  return buildStyleInventory(
    visible.map((el) => ({ elementId: el.elementId, styles: el.styles })),
    { rootFontSizePx }
  );
}

/** ΔE2000 below which two colours are one palette entry (D6, D7). */
export const PALETTE_CLUSTER_DELTA_E = 2.3;

export type ColorRole = 'text' | 'background' | 'border' | 'outline' | 'shadow';

const PROPERTY_ROLE: Record<string, ColorRole> = {
  color: 'text',
  backgroundColor: 'background',
  border: 'border',
  outline: 'outline',
  boxShadow: 'shadow',
};

export interface PaletteColor {
  /** Canonical hex. */
  value: string;
  roles: ColorRole[];
  elementCount: number;
  lab: [number, number, number];
}

export interface PaletteCluster {
  /** The highest-ranked colour of the cluster. */
  representative: PaletteColor;
  members: PaletteColor[];
  /** Elements carrying any member (summed per member; an element may count twice). */
  elementCount: number;
}

/** The inventory's parseable colours with their roles and CIELAB coordinates, in rank order. */
export function paletteColors(inventory: StyleInventory): PaletteColor[] {
  const out: PaletteColor[] = [];
  for (const entry of inventory.entries.colors) {
    if (!entry.normalized) continue;
    const parsed = parseColor(entry.value);
    if (!parsed) continue;
    out.push({
      value: entry.value,
      roles: rolesOf(entry),
      elementCount: entry.elementCount,
      lab: rgbToLab(parsed),
    });
  }
  return out;
}

function rolesOf(entry: InventoryEntry): ColorRole[] {
  const roles = new Set<ColorRole>();
  for (const p of entry.properties) {
    const r = PROPERTY_ROLE[p];
    if (r) roles.add(r);
  }
  return [...roles].sort();
}

/**
 * Greedy ΔE2000 clustering in rank order: a colour joins the first cluster
 * whose representative is within {@link PALETTE_CLUSTER_DELTA_E}, else opens a
 * new one. Deterministic (the inventory's rank order is).
 */
export function clusterPalette(colors: readonly PaletteColor[]): PaletteCluster[] {
  const clusters: PaletteCluster[] = [];
  for (const c of colors) {
    const home = clusters.find(
      (k) => deltaE2000(k.representative.lab, c.lab) < PALETTE_CLUSTER_DELTA_E
    );
    if (home) {
      home.members.push(c);
      home.elementCount += c.elementCount;
    } else clusters.push({ representative: c, members: [c], elementCount: c.elementCount });
  }
  return clusters;
}

/** CIELAB chroma C*. */
export function chromaOf(lab: readonly [number, number, number]): number {
  return Math.hypot(lab[1], lab[2]);
}

/** The distinct non-zero px spacing values in use, ascending (inventory `spacing`; `%` skipped). */
export function spacingScale(inventory: StyleInventory, rootFontSizePx: number): number[] {
  const values: number[] = [];
  for (const entry of inventory.entries.spacing) {
    if (!entry.normalized) continue;
    const px = lengthToPx(entry.value, rootFontSizePx);
    if (px !== null && px > 0) values.push(Math.round(px * 100) / 100);
  }
  return [...new Set(values)].sort((a, b) => a - b);
}

/**
 * The spacing base unit (D6): the largest of 8, 4, 2 px dividing at least 80 %
 * of the distinct spacing values, else `none`. `null` when there are no values.
 */
export function spacingBaseUnit(scale: readonly number[]): 2 | 4 | 8 | 'none' | null {
  if (scale.length === 0) return null;
  for (const unit of [8, 4, 2] as const) {
    const dividing = scale.filter((v) => Math.abs(v / unit - Math.round(v / unit)) < 1e-6).length;
    if (dividing >= 0.8 * scale.length) return unit;
  }
  return 'none';
}

// ============================================================================
// Surface
// ============================================================================

export interface ShadowLayerSummary {
  offsetY: number;
  blur: number;
  spread: number;
  alpha: number;
}

/** The element's largest non-zero corner radius in px, or null. */
export function cornerRadiusPx(el: CompareElement, rootFontSizePx: number): number | null {
  const v = el.styles.borderRadius;
  if (typeof v !== 'string' || v.includes('/')) return null;
  let best: number | null = null;
  for (const corner of v.trim().split(/\s+/)) {
    const px = lengthToPx(corner, rootFontSizePx);
    if (px !== null && px > 0 && (best === null || px > best)) best = px;
  }
  return best;
}

/** The element's visible shadow layers as offset-y, blur, spread and alpha (#373's shadow normaliser). */
export function shadowLayersOf(el: CompareElement, rootFontSizePx: number): ShadowLayerSummary[] {
  const v = el.styles.boxShadow;
  if (typeof v !== 'string' || v.trim() === '' || v.trim().toLowerCase() === 'none') return [];
  return visibleShadowLayers(v, rootFontSizePx).map((layer) => ({
    offsetY: layer.lengths[1] ?? 0,
    blur: layer.lengths[2] ?? 0,
    spread: layer.lengths[3] ?? 0,
    alpha: r4(layer.color !== null ? (parseColor(layer.color)?.a ?? 1) : 1),
  }));
}

// ============================================================================
// Statistics
// ============================================================================

/** Linear-interpolated quantile `q` in [0, 1] of `values`; null when empty. */
export function quantile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** The median of `values`; null when empty. */
export function median(values: readonly number[]): number | null {
  return quantile(values, 0.5);
}

/**
 * The weighted quantile: the smallest value whose cumulative weight reaches
 * `q` of the total weight. Null when there is no positive weight.
 */
export function weightedQuantile(
  items: ReadonlyArray<{ value: number; weight: number }>,
  q: number
): number | null {
  const kept = items.filter((i) => i.weight > 0).sort((a, b) => a.value - b.value);
  const all = kept.reduce((n, i) => n + i.weight, 0);
  if (all <= 0) return null;
  let running = 0;
  for (const i of kept) {
    running += i.weight;
    if (running >= q * all - 1e-9) return i.value;
  }
  return kept[kept.length - 1].value;
}

/** `{ median, p90, max }` of the absolute values; null when empty. */
export function distributionOf(
  values: readonly number[]
): { median: number; p90: number; max: number } | null {
  if (values.length === 0) return null;
  const abs = values.map((v) => Math.abs(v));
  return {
    median: median(abs) as number,
    p90: quantile(abs, 0.9) as number,
    max: Math.max(...abs),
  };
}

/** Round to 4 decimals, so float noise does not read as a difference. */
export function r4(n: number): number {
  const r = Math.round(n * 1e4) / 1e4;
  return Object.is(r, -0) ? 0 : r;
}
