/**
 * Sibling rows and grids — which registered elements stand side by side, and
 * which rows repeat below each other. Pure, no DOM. `spacingConsistency`
 * judges them (`row-spacing.ts`), and the page reads what stands between
 * them (`ai/design-row-space.ts`), so both mean the same rows.
 */

import type { ElementDesignData } from '../../core/types';
import { contains } from './geometry';

/** A row of siblings: elements of one parent in one 5 px y band, left to right. */
export interface SiblingRow {
  parentId: string;
  items: ElementDesignData[];
}

/** Band elements into rows: an element joins the band while its y is within `tolerance` of the previous one's. */
function yBands(elements: readonly ElementDesignData[], tolerance = 5): ElementDesignData[][] {
  const sorted = [...elements].sort((a, b) => a.rect.y - b.rect.y);
  const bands: ElementDesignData[][] = [];
  for (const el of sorted) {
    const band = bands[bands.length - 1];
    if (band && Math.abs(el.rect.y - band[band.length - 1].rect.y) <= tolerance) band.push(el);
    else bands.push([el]);
  }
  return bands.map((b) => b.sort((a, c) => a.rect.x - c.rect.x));
}

/** The x and y extent of a row's items. */
function rowExtent(r: SiblingRow): { x1: number; x2: number; y1: number; y2: number } {
  return {
    x1: Math.min(...r.items.map((el) => el.rect.x)),
    x2: Math.max(...r.items.map((el) => el.rect.x + el.rect.width)),
    y1: Math.min(...r.items.map((el) => el.rect.y)),
    y2: Math.max(...r.items.map((el) => el.rect.y + el.rect.height)),
  };
}

/** A band less an element that covers all the others, such as a link stretched over its row. */
function withoutOverlay(band: readonly ElementDesignData[]): ElementDesignData[] {
  const covers = (el: ElementDesignData, other: ElementDesignData): boolean =>
    contains(el.rect, other.rect) && !contains(other.rect, el.rect);
  return band.filter((el) => band.length < 3 || !band.every((o) => o === el || covers(el, o)));
}

/**
 * Sibling rows: by `structure.parentId` when every rendered element carries
 * structure, else by geometry — the y band's elements less any that contains
 * 2+ other members of the band (a wrapper sharing its row's band, e.g. a
 * zero-padding nav, is dropped; its items stay).
 */
export function siblingRows(
  rendered: readonly ElementDesignData[],
  haveStructure: boolean
): SiblingRow[] {
  if (haveStructure) {
    const byParent = new Map<string, ElementDesignData[]>();
    for (const el of rendered) {
      const p = el.structure?.parentId ?? '';
      const list = byParent.get(p);
      if (list) list.push(el);
      else byParent.set(p, [el]);
    }
    return [...byParent].flatMap(([parentId, children]) =>
      yBands(children).map((band) => ({ parentId, items: withoutOverlay(band) }))
    );
  }
  return yBands(rendered).map((band) => ({
    parentId: '',
    items: band.filter(
      (el) => band.filter((other) => other !== el && contains(el.rect, other.rect)).length < 2
    ),
  }));
}

/**
 * Split candidate rows into vertical stacks: a row joins a stack when it lies
 * below every row in it (no y overlap) and overlaps the stack horizontally.
 * Rows side by side (cards in a row) are never one stack, so their absolute
 * left edges are never compared.
 */
function verticalStacks(rows: readonly SiblingRow[]): SiblingRow[][] {
  const stacks: Array<{ rows: SiblingRow[]; x1: number; x2: number; y2: number }> = [];
  const sorted = [...rows].sort((a, b) => rowExtent(a).y1 - rowExtent(b).y1);
  for (const r of sorted) {
    const e = rowExtent(r);
    const stack = stacks.find((s) => e.y1 >= s.y2 && e.x1 < s.x2 && e.x2 > s.x1);
    if (stack) {
      stack.rows.push(r);
      stack.x1 = Math.min(stack.x1, e.x1);
      stack.x2 = Math.max(stack.x2, e.x2);
      stack.y2 = Math.max(stack.y2, e.y2);
    } else stacks.push({ rows: [r], x1: e.x1, x2: e.x2, y2: e.y2 });
  }
  return stacks.map((s) => s.rows);
}

/**
 * Whether a vertical stack of equal-count rows is evidence enough of a grid:
 * three or more rows, or two rows whose every item sits in one functional
 * group (`structure.group.key`, e.g. one form). Two arbitrary rows (a header
 * over a hero) are too weak a sample to judge column alignment on.
 */
function isGridEvidence(stack: readonly SiblingRow[]): boolean {
  if (stack.length >= 3) return true;
  if (stack.length !== 2) return false;
  const keys = stack.flatMap((r) => r.items.map((el) => el.structure?.group?.key));
  return keys[0] !== undefined && keys.every((k) => k === keys[0]);
}

/**
 * Grids: vertically stacked rows of an equal item count (2+), with enough
 * evidence (`isGridEvidence`). By structure,
 * rows of one parent first, then rows whose parents share a parent; by
 * geometry, consecutive rows.
 */
export function buildGrids(
  rows: readonly SiblingRow[],
  rendered: readonly ElementDesignData[],
  haveStructure: boolean
): Array<{ parentId: string; rows: SiblingRow[] }> {
  const grids: Array<{ parentId: string; rows: SiblingRow[] }> = [];
  const addStacks = (parentId: string, group: SiblingRow[], loose?: SiblingRow[]): void => {
    for (const stack of verticalStacks(group)) {
      if (isGridEvidence(stack)) grids.push({ parentId, rows: stack });
      else loose?.push(...stack);
    }
  };
  if (!haveStructure) {
    let run: SiblingRow[] = [];
    const flush = (): void => {
      if (run.length >= 2) addStacks('', run);
      run = [];
    };
    for (const r of rows) {
      if (r.items.length < 2) {
        flush();
        continue;
      }
      if (run.length > 0 && run[0].items.length !== r.items.length) flush();
      run.push(r);
    }
    flush();
    return grids;
  }

  const groupBy = (list: readonly SiblingRow[], key: (r: SiblingRow) => string) => {
    const out = new Map<string, SiblingRow[]>();
    for (const r of list) {
      const k = key(r);
      const group = out.get(k);
      if (group) group.push(r);
      else out.set(k, [r]);
    }
    return out;
  };
  const loose: SiblingRow[] = [];
  const multi = rows.filter((r) => r.items.length >= 2);
  for (const group of groupBy(multi, (r) => `${r.items.length}|${r.parentId}`).values())
    addStacks(group[0].parentId, group, loose);
  const parentOf = new Map(rendered.map((el) => [el.elementId, el.structure?.parentId ?? '']));
  for (const group of groupBy(
    loose,
    (r) => `${r.items.length}|${parentOf.get(r.parentId) ?? ''}`
  ).values()) {
    const grandparent = parentOf.get(group[0].parentId) ?? '';
    if (grandparent) addStacks(grandparent, group);
  }
  return grids;
}
