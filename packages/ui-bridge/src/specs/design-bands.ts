/**
 * Page structure for `/design/compare`: the containment tree, the structure
 * signature of each element, and the page's horizontal bands (sections).
 *
 * - **Containment tree (D5).** The DOM tree (`parentId`) when the snapshot
 *   carries it for at least 90 % of its rendered elements; otherwise the
 *   geometric tree: an element's parent is the smallest-area rendered element
 *   whose rect contains it (`contains`, the quality metrics' 2 px tolerance),
 *   ties broken by element order.
 * - **Bands (D5).** The top-level elements (after unwrapping app-shell
 *   wrappers) projected onto the y axis; a new band starts at a vertical gap of
 *   at least `bandGapPx`, or where the effective background changes by
 *   ΔE2000 ≥ 2.3 between two elements that do not overlap vertically.
 *
 * Plan: 2026-11-13-ui-bridge-compares-a-page-to-a-reference-and-fingerprints-its-style.
 * Pure: no DOM access.
 */

import { parseColor } from './color-utils';
import { resolvedRole } from './design-measures';
import {
  coordinatesUsable,
  partitionVisible,
  type CompareElement,
  type DesignCompareSnapshot,
} from './design-snapshot';
import { sourceOver } from './quality/backdrop';
import { contains } from './quality/geometry';
import { canonicalColor, deltaE2000, rgbToLab } from './style-color';

// ============================================================================
// Containment tree
// ============================================================================

export type StructureSource = 'dom' | 'geometric';

/** Share of rendered elements that must carry `parentId` for the DOM tree to be used. */
export const DOM_TREE_MIN_SHARE = 0.9;

export interface ContainmentTree {
  source: StructureSource;
  /** Rendered elements in document (input) order. */
  elements: CompareElement[];
  /** Parent id per element id (absent for a root). */
  parent: Map<string, string>;
  /** Child ids per element id, in document order. */
  children: Map<string, string[]>;
  /** Root ids in document order. */
  roots: string[];
  depth: Map<string, number>;
  /** Structure signature per element: role, depth and the sorted multiset of its children's roles. */
  signature: Map<string, string>;
  role: Map<string, string>;
  byId: Map<string, CompareElement>;
  /** Index of each element in document order. */
  order: Map<string, number>;
}

/**
 * Whether a snapshot's rendered elements carry DOM parentage often enough
 * for the DOM tree: at least {@link DOM_TREE_MIN_SHARE} of them are in the
 * collected tree — they carry a `parentId`, or another element names them as
 * its parent (a root of the collected tree carries none of its own).
 */
export function carriesDomTree(visible: readonly CompareElement[]): boolean {
  if (visible.length === 0) return false;
  const named = new Set(visible.map((el) => el.parentId).filter((p) => p !== undefined));
  const inTree = visible.filter((el) => el.parentId !== undefined || named.has(el.elementId));
  return inTree.length >= DOM_TREE_MIN_SHARE * visible.length;
}

/**
 * Build the containment tree over a snapshot's rendered elements.
 *
 * `source` forces the tree kind (a comparison uses the DOM tree only when
 * BOTH sides carry it); absent, the snapshot's own evidence decides. In the
 * DOM tree a parent that is not rendered (or not sampled) is skipped: the
 * element hangs from its nearest rendered ancestor in the chain.
 */
export function buildContainmentTree(
  snapshot: DesignCompareSnapshot,
  source?: StructureSource
): ContainmentTree {
  const { visible } = partitionVisible(snapshot);
  const kind: StructureSource = source ?? (carriesDomTree(visible) ? 'dom' : 'geometric');
  const byId = new Map(visible.map((el) => [el.elementId, el]));
  const order = new Map(visible.map((el, i) => [el.elementId, i]));
  const parent = new Map<string, string>();

  if (kind === 'dom') {
    const parentOfAll = new Map(snapshot.elements.map((el) => [el.elementId, el.parentId]));
    for (const el of visible) {
      let p = el.parentId;
      const seen = new Set<string>([el.elementId]);
      while (p !== undefined && !seen.has(p)) {
        if (byId.has(p)) {
          parent.set(el.elementId, p);
          break;
        }
        seen.add(p);
        p = parentOfAll.get(p);
      }
    }
  } else {
    for (const el of visible) {
      let best: CompareElement | null = null;
      let bestArea = Infinity;
      const i = order.get(el.elementId) as number;
      for (const cand of visible) {
        if (cand === el) continue;
        if (!contains(cand.rect, el.rect)) continue;
        // The same box: the earlier element is the parent of the later one.
        if (contains(el.rect, cand.rect) && (order.get(cand.elementId) as number) > i) continue;
        const area = cand.rect.width * cand.rect.height;
        if (area < bestArea) {
          best = cand;
          bestArea = area;
        }
      }
      if (best) parent.set(el.elementId, best.elementId);
    }
  }

  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const el of visible) {
    const p = parent.get(el.elementId);
    if (p === undefined) roots.push(el.elementId);
    else {
      const list = children.get(p);
      if (list) list.push(el.elementId);
      else children.set(p, [el.elementId]);
    }
  }
  const role = new Map(visible.map((el) => [el.elementId, resolvedRole(el)]));
  const depth = new Map<string, number>();
  const depthOf = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    // Iterative walk up; a cycle (malformed parentIds) stops at the repeat.
    const chain: string[] = [];
    const seen = new Set<string>();
    let cur: string | undefined = id;
    while (cur !== undefined && !depth.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      chain.push(cur);
      cur = parent.get(cur);
    }
    let d = cur !== undefined && depth.has(cur) ? (depth.get(cur) as number) + 1 : 0;
    for (let k = chain.length - 1; k >= 0; k--) depth.set(chain[k], d++);
    return depth.get(id) as number;
  };
  const signature = new Map<string, string>();
  for (const el of visible) {
    const kids = (children.get(el.elementId) ?? []).map((c) => role.get(c) as string).sort();
    signature.set(
      el.elementId,
      `${role.get(el.elementId)}|${depthOf(el.elementId)}|${kids.join(',')}`
    );
  }
  return {
    source: kind,
    elements: visible,
    parent,
    children,
    roots,
    depth,
    signature,
    role,
    byId,
    order,
  };
}

/** Every descendant id of `id`, depth-first in document order. */
export function descendantsOf(tree: ContainmentTree, id: string): string[] {
  const out: string[] = [];
  const stack = [...(tree.children.get(id) ?? [])].reverse();
  const seen = new Set<string>();
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    if (seen.has(cur)) continue;
    seen.add(cur);
    out.push(cur);
    const kids = tree.children.get(cur) ?? [];
    for (let k = kids.length - 1; k >= 0; k--) stack.push(kids[k]);
  }
  return out;
}

// ============================================================================
// Effective background
// ============================================================================

/** ΔE2000 at or above which two backgrounds differ (D5). */
export const BAND_BACKGROUND_DELTA_E = 2.3;

export type BackgroundSource = 'backdrop' | 'containment-fallback';

export interface EffectiveBackground {
  /** Canonical hex, or null when unknown. */
  color: string | null;
  source: BackgroundSource;
}

/**
 * The background a reader sees behind and under an element (D5).
 *
 * - With a collected `backdrop` (live captures): the element's own
 *   `backgroundColor` composited over `backdrop.color` (`sourceOver`, the
 *   quality backdrop helper) — an element with a transparent background reads
 *   as its backdrop. An `unmeasured` backdrop is unknown.
 * - Without one (a stored snapshot): its own `backgroundColor` if its alpha is
 *   above 0, else that of its nearest containment ancestor with alpha above 0,
 *   else unknown. Chrome's `rgba(0, 0, 0, 0)` default never counts.
 */
export function effectiveBackground(
  tree: ContainmentTree,
  el: CompareElement
): EffectiveBackground {
  const own = parseColor(el.styles.backgroundColor);
  if (el.backdrop) {
    if (el.backdrop.kind !== 'color') return { color: null, source: 'backdrop' };
    const base = parseColor(el.backdrop.color);
    if (!base) return { color: null, source: 'backdrop' };
    const shown = own && own.a > 0 ? sourceOver(own, base) : base;
    return { color: canonicalColor(rgbaString(shown)), source: 'backdrop' };
  }
  let cur: CompareElement | undefined = el;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.elementId)) {
    seen.add(cur.elementId);
    const c = parseColor(cur.styles.backgroundColor);
    if (c && c.a > 0)
      return { color: canonicalColor(rgbaString(c)), source: 'containment-fallback' };
    const p = tree.parent.get(cur.elementId);
    cur = p === undefined ? undefined : tree.byId.get(p);
  }
  return { color: null, source: 'containment-fallback' };
}

function rgbaString(c: { r: number; g: number; b: number; a: number }): string {
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})`;
}

function backgroundsDiffer(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  const pa = parseColor(a);
  const pb = parseColor(b);
  if (!pa || !pb) return false;
  return deltaE2000(rgbToLab(pa), rgbToLab(pb)) >= BAND_BACKGROUND_DELTA_E;
}

// ============================================================================
// Bands
// ============================================================================

export interface DesignBand {
  index: number;
  yStart: number;
  height: number;
  /** height / page height, in [0, 1]. */
  heightShare: number;
  /** Distinct x-clusters of the band's direct children (its single member's children). */
  columns: number;
  /** Rendered elements in the band (members and their descendants) by role. */
  roleHistogram: Record<string, number>;
  /** Canonical hex of the band's effective background, or null when unknown. */
  background: string | null;
  backgroundSource: BackgroundSource;
  /** The band's role signature: its role histogram as `role×count`, sorted. Edit-distance key. */
  roleSignature: string;
  /** The band's top-level elements, in document order. */
  memberIds: string[];
  /** The band's horizontal extent (union of its members). */
  xStart: number;
  width: number;
}

export interface BandSegmentation {
  status: 'measured';
  bands: DesignBand[];
  /** App-shell wrappers unwrapped to reach the top level, outermost first. */
  unwrapped: string[];
  pageHeight: number;
  pageWidth: number;
  structureSource: StructureSource;
  /** Band index per rendered element id; absent for an unwrapped wrapper. */
  bandOf: Map<string, number>;
}

export type BandsUnknownReason =
  | 'viewport-unknown'
  | 'coordinates-not-document-relative'
  | 'no-elements';

export interface BandsUnknown {
  status: 'unknown';
  reason: BandsUnknownReason;
}

export interface SegmentBandsOptions {
  /** A vertical gap at least this large starts a new band (default 1 px: any non-overlap). */
  bandGapPx?: number;
  /** Force the tree kind (see `buildContainmentTree`). */
  structureSource?: StructureSource;
  /** A tree already built for this snapshot. */
  tree?: ContainmentTree;
}

/** An app-shell wrapper spans at least this share of the page width ... */
const SHELL_MIN_WIDTH_SHARE = 0.9;
/** ... and holds at least this share of the rendered elements. */
const SHELL_MIN_ELEMENT_SHARE = 0.8;
/** x positions within this many px are one column. */
const COLUMN_TOLERANCE_PX = 2;

/**
 * Segment a snapshot into horizontal bands (D5). `unknown` without a viewport,
 * with viewport-relative rects that leave the first viewport height (an
 * unknown scroll could have moved them), or with no rendered element.
 */
export function segmentBands(
  snapshot: DesignCompareSnapshot,
  options: SegmentBandsOptions = {}
): BandSegmentation | BandsUnknown {
  const tree = options.tree ?? buildContainmentTree(snapshot, options.structureSource);
  const visible = tree.elements;
  const usable = coordinatesUsable(snapshot, visible);
  if (usable !== 'ok') return { status: 'unknown', reason: usable };
  if (visible.length === 0) return { status: 'unknown', reason: 'no-elements' };
  const viewport = snapshot.viewport as NonNullable<DesignCompareSnapshot['viewport']>;
  const gapPx = options.bandGapPx ?? 1;
  const pageWidth = snapshot.page?.scrollWidth ?? viewport.width;
  const pageHeight =
    snapshot.page?.scrollHeight ??
    Math.max(viewport.height, ...visible.map((el) => el.rect.y + el.rect.height));

  // Top level, unwrapping app-shell wrappers repeatedly.
  let level = [...tree.roots];
  const unwrapped: string[] = [];
  const descendantCount = new Map<string, number>();
  const countOf = (id: string): number => {
    const known = descendantCount.get(id);
    if (known !== undefined) return known;
    const n = descendantsOf(tree, id).length;
    descendantCount.set(id, n);
    return n;
  };
  for (;;) {
    const shells = level.filter((id) => {
      const el = tree.byId.get(id) as CompareElement;
      return (
        el.rect.width >= SHELL_MIN_WIDTH_SHARE * pageWidth &&
        countOf(id) >= SHELL_MIN_ELEMENT_SHARE * visible.length &&
        (tree.children.get(id)?.length ?? 0) > 0
      );
    });
    if (shells.length !== 1) break;
    const shell = shells[0];
    unwrapped.push(shell);
    level = level
      .flatMap((id) => (id === shell ? (tree.children.get(id) ?? []) : [id]))
      .sort((a, b) => (tree.order.get(a) as number) - (tree.order.get(b) as number));
  }

  // Project onto y and cut into bands.
  const sorted = level
    .map((id) => tree.byId.get(id) as CompareElement)
    .sort(
      (a, b) =>
        a.rect.y - b.rect.y ||
        (tree.order.get(a.elementId) as number) - (tree.order.get(b.elementId) as number)
    );
  interface Draft {
    members: CompareElement[];
    yStart: number;
    yEnd: number;
    background: EffectiveBackground;
    backgroundArea: number;
  }
  const drafts: Draft[] = [];
  for (const el of sorted) {
    const bg = effectiveBackground(tree, el);
    const area = el.rect.width * el.rect.height;
    const cur = drafts[drafts.length - 1];
    const top = el.rect.y;
    const bottom = el.rect.y + el.rect.height;
    let startNew = cur === undefined;
    if (cur) {
      const overlaps = top < cur.yEnd - 0.5;
      if (!overlaps) {
        if (top - cur.yEnd >= gapPx) startNew = true;
        else if (backgroundsDiffer(cur.background.color, bg.color)) startNew = true;
      }
    }
    if (startNew) {
      drafts.push({
        members: [el],
        yStart: top,
        yEnd: bottom,
        background: bg,
        backgroundArea: area,
      });
    } else {
      cur.members.push(el);
      cur.yEnd = Math.max(cur.yEnd, bottom);
      if (bg.color !== null && (cur.background.color === null || area > cur.backgroundArea)) {
        cur.background = bg;
        cur.backgroundArea = area;
      }
    }
  }

  const bandOf = new Map<string, number>();
  const bands: DesignBand[] = drafts.map((d, index) => {
    const members = d.members.sort(
      (a, b) => (tree.order.get(a.elementId) as number) - (tree.order.get(b.elementId) as number)
    );
    const histogram: Record<string, number> = {};
    for (const m of members) {
      for (const id of [m.elementId, ...descendantsOf(tree, m.elementId)]) {
        bandOf.set(id, index);
        const role = tree.role.get(id) as string;
        histogram[role] = (histogram[role] ?? 0) + 1;
      }
    }
    const columnSource =
      members.length === 1
        ? (tree.children.get(members[0].elementId) ?? []).map(
            (id) => tree.byId.get(id) as CompareElement
          )
        : members;
    const xs = columnSource.map((el) => el.rect.x).sort((a, b) => a - b);
    let columns = xs.length === 0 ? 1 : 0;
    let last = -Infinity;
    for (const x of xs) {
      if (x - last > COLUMN_TOLERANCE_PX) columns++;
      last = x;
    }
    const xStart = Math.min(...members.map((m) => m.rect.x));
    const xEnd = Math.max(...members.map((m) => m.rect.x + m.rect.width));
    const height = d.yEnd - d.yStart;
    return {
      index,
      yStart: d.yStart,
      height,
      heightShare: pageHeight > 0 ? Math.min(1, height / pageHeight) : 0,
      columns,
      roleHistogram: sortedRecord(histogram),
      background: d.background.color,
      backgroundSource: d.background.source,
      roleSignature: Object.entries(sortedRecord(histogram))
        .map(([r, n]) => `${r}×${n}`)
        .join(' '),
      memberIds: members.map((m) => m.elementId),
      xStart,
      width: xEnd - xStart,
    };
  });

  return {
    status: 'measured',
    bands,
    unwrapped,
    pageHeight,
    pageWidth,
    structureSource: tree.source,
    bandOf,
  };
}

function sortedRecord(r: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of Object.keys(r).sort()) out[k] = r[k];
  return out;
}
