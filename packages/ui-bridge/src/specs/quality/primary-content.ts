/**
 * The page's primary content — the largest `table` functional group, else the
 * list with the most items (see `selectPrimaryContent`) — and whether it
 * reaches the first screen, with what stands above it.
 *
 * Reach: the primary content "reaches" the first screen when at least
 * `min(PRIMARY_REACH_MIN_PX, its height)` of it lies inside the first screen
 * (document coordinates), so a 4 px sliver of a header is not the answer on
 * the first screen while a whole 32 px empty-state table is. A zero-height
 * primary content reaches when its top is on the first screen.
 *
 * Position known: a primary content whose document rect lies entirely above
 * 0 (`top + height <= 0`; at zero height, `top < 0`) was placed without a
 * measured scroll offset, so where it sits relative to the first screen is
 * unknown. `positionKnown` is then false, and the caller judges nothing that
 * needs its position, and judges `out-of-proportion` as if there were no
 * primary content (`disproportionate-space.ts`). This holds for a list as for
 * a table. A zero-height primary content at document 0 is on the first
 * screen, so it is known.
 *
 * What stands above: the band directly above the primary content — the
 * vertical interval `[0, top)` above its document top, over its own columns
 * (its x-span). It is partitioned role-free. The rendered LEAVES (never the
 * containers: a page root or region wrapper starting at 0 would swallow the
 * interval) outside the primary group, and the page's unregistered text
 * blocks, whose rect overlaps the interval AND overlaps the primary content's
 * x-span (a side nav beside it is not above it), are each put in
 * exactly one class, checked in the order controls > prose > chrome > other:
 *
 *  - controls — in a `search`, `form` or `toolbar` group;
 *  - prose — text-bearing (`structure.text`, or tag `p`/`h1`-`h6`/`label`/
 *    `figcaption`), not itself a control or a link, and not chrome; or an
 *    unregistered text block that is not chrome (outside a nav group and
 *    outside a banner or navigation landmark);
 *  - chrome — in a `nav` group; or its `landmark` (the nearest landmark ancestor in the
 *    DOM, the element itself included, registered or not, collected per
 *    element and per text block by `ai/design-structure.ts`) is `banner` or
 *    `navigation`. A `header` leaf is chrome through its landmark only, which
 *    is scoped (a `<header>` in an `<article>` has none). A `main`,
 *    `contentinfo` or `complementary` landmark is not chrome here. Data built
 *    by hand without `landmark` is classified by its own tag (`header`/`nav`),
 *    role (`banner`/`navigation`) and group only;
 *  - other — everything else.
 *
 * `elementIds` lists the leaves top to bottom; `regionIds` the group keys and
 * text-block ids that are not already leaf ids, leaving out any group whose
 * rect contains the primary content's (a page-spanning wrapper is not "above" it).
 *
 * Each class reports the length of the union of its members' vertical
 * intervals clipped to `[0, top)`, minus the union of the higher-priority
 * classes, so overlapping boxes count once and
 * `chromePx + controlsPx + prosePx + otherPx + blankPx === topPx`.
 *
 * This partition DESCRIBES what occupies the band over the primary content's columns,
 * so it needs horizontal overlap. It is deliberately not the rule
 * `disproportionateSpace` uses to decide which control clusters to CHARGE as
 * standing above the primary content (`abovePrimary`, vertical only): a sidebar beside
 * the primary content is not over its columns, yet it still delays the answer and moves
 * down with it, and judging it there keeps that category's score monotone as
 * content moves down. So a sidebar cluster can be charged and still be absent
 * from `above`.
 *
 * Page text blocks are collected only within the first two screens, so for a
 * primary content starting below that some unregistered prose is counted as
 * blank.
 *
 * A list is primary content only when the page has no table: a `ul`, `ol`,
 * `role=list` or `role=feed` group (kind `list`, collected apart from the
 * `nav`/`form` it may sit in) holding at least `PRIMARY_LIST_MIN_ITEMS` items.
 * Not every such list competes: one nested inside another list group (a tag
 * list in a result card) is a part of that list, and one in the page's own
 * chrome (`group.pageChrome`: its collected landmark is any but `main`, so an
 * unscoped footer/header, an aside, or a banner/navigation/contentinfo/
 * complementary role) is navigation, so neither is ranked by item count. The
 * position rules above (`positionKnown`, reach, what stands above) apply to a
 * list exactly as to a table. Among the rest
 * the list with the most items wins. The residual: a footer or sidebar list
 * that no landmark marks (a plain `div`) still competes by item count.
 */

import type { ElementDesignData, ElementStructure } from '../../core/types';
import type { DensityLandmark } from '../../density/schema';
import type { QualityTextBlock, ViewportDimensions } from '../quality-types';
import { contains, documentTop, firstScreenHeight, renderedLeaves } from './geometry';
import type { Rect } from './geometry';
import type { FunctionalGroup } from './functional-groups';
import { isButton, isField, isInteractive } from './functional-groups';

/** Tunable: px of the primary content that must be on the first screen (about one table row). */
export const PRIMARY_REACH_MIN_PX = 40;
/**
 * Tunable: points a primary content that misses the first screen costs at
 * least. It must stay >= `DISPROPORTION_PENALTIES['out-of-proportion']`
 * (`disproportionate-space.ts`), the charge it replaces at the reach boundary,
 * or crossing that boundary would lower the charge; a test asserts it. It is
 * not imported from there because that module imports this one.
 */
export const PRIMARY_BELOW_FOLD_BASE = 35;
/** Tunable: further points per screen the primary content starts below the fold. */
export const PRIMARY_BELOW_FOLD_PER_SCREEN = 30;

/**
 * Tunable: items a `list` group needs to be primary content. 3 is the smallest
 * count that reads as a repeated collection rather than a pair, so a 2-item
 * link list in a sidebar is never the page's answer. Items, not members: a
 * 2-card list already has four or more members.
 */
export const PRIMARY_LIST_MIN_ITEMS = 3;

/** The most ids a list about the primary content names (as `primary-action.ts` does). */
export const PRIMARY_CONTENT_ID_CAP = 30;
const PROSE_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'label', 'figcaption']);
const CONTROL_GROUPS = new Set(['search', 'form', 'toolbar']);

export interface AboveThePrimaryContent {
  chromePx: number;
  controlsPx: number;
  prosePx: number;
  otherPx: number;
  blankPx: number;
  /** Registered element ids of what stands above, top to bottom (capped at 30). */
  elementIds: string[];
  /** Group keys and text-block ids of what stands above, none repeating an `elementIds` entry (capped at 30). */
  regionIds: string[];
}

export interface PrimaryContentReach {
  primary: FunctionalGroup;
  /** The primary content's document top, rounded. */
  topPx: number;
  /** Px of the primary content inside the first screen, floored (never overstated). */
  firstScreenPx: number;
  reaches: boolean;
  /**
   * False when the primary content's document rect lies entirely above 0
   * (`top + height <= 0`, or `top < 0` at zero height): its position was not measured (no `scrollY`), so
   * neither "reaches" nor "below the fold" is a fact about it.
   */
  positionKnown: boolean;
  /** `max(0, (top - H) / H)`, two decimals. */
  screensBelow: number;
  above: AboveThePrimaryContent;
}

/**
 * The primary content: the table group with the most members (the first on a
 * tie), else the list group with the most items (then the most members, the
 * first on a tie) among the top-level, non-chrome lists with at least
 * `PRIMARY_LIST_MIN_ITEMS` items. A table outranks any list, so a page that
 * has one keeps it as its answer; a list whose items were not read (no
 * `itemCount`), one nested in another list group, and one in the page's chrome
 * are not ranked.
 */
export function selectPrimaryContent(
  groups: Map<string, FunctionalGroup>
): FunctionalGroup | undefined {
  const all = Array.from(groups.values());
  const tables = all.filter((g) => g.kind === 'table');
  if (tables.length > 0) return tables.sort((a, b) => b.members.length - a.members.length)[0];
  const items = (g: FunctionalGroup) => g.itemCount ?? 0;
  return all
    .filter(
      (g) =>
        g.kind === 'list' && !g.nestedInList && !g.pageChrome && items(g) >= PRIMARY_LIST_MIN_ITEMS
    )
    .sort((a, b) => items(b) - items(a) || b.members.length - a.members.length)[0];
}

/** The points a primary content that does not reach the first screen costs (an integer). */
export function primaryBelowFoldPenalty(screensBelow: number): number {
  return (
    PRIMARY_BELOW_FOLD_BASE + Math.round(PRIMARY_BELOW_FOLD_PER_SCREEN * Math.max(0, screensBelow))
  );
}

type Interval = [number, number];
type Klass = 'controls' | 'prose' | 'chrome' | 'other';
const ORDER: Klass[] = ['controls', 'prose', 'chrome', 'other'];

/** Merge intervals into a sorted, disjoint union. */
function union(intervals: readonly Interval[]): Interval[] {
  const sorted = intervals.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  const out: Interval[] = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

const length = (intervals: readonly Interval[]) =>
  intervals.reduce((sum, [s, e]) => sum + (e - s), 0);

/** The page-chrome landmarks: the banner and navigation. */
function isChromeLandmark(landmark: DensityLandmark | null | undefined): boolean {
  return landmark === 'banner' || landmark === 'navigation';
}

/**
 * Page chrome: in a nav group, or inside a banner/navigation landmark
 * (registered or not, the element itself included).
 *
 * The collected `landmark` includes the element itself and is already
 * resolved: a `header` is the banner only when HTML-AAM's ancestor scoping
 * says so (a `<header>` inside an `<article>` is not), and an explicit
 * non-landmark role overrides a tag's implicit one (`<nav role="none">` is not
 * navigation). So when `landmark` is present (a value or `null`) it alone
 * decides. The bare own-tag/role fallback (tag `nav` / `header`, role
 * `navigation` / `banner`) is kept only for data built by hand without
 * `landmark` (undefined), where no resolution is possible. A nav group is
 * chrome either way.
 */
function isChrome(el: ElementDesignData): boolean {
  const s = el.structure;
  if (s?.group?.kind === 'nav') return true;
  if (s?.landmark !== undefined) return isChromeLandmark(s.landmark);
  const tag = s?.tagName ?? '';
  const role = s?.role ?? '';
  return tag === 'nav' || tag === 'header' || role === 'navigation' || role === 'banner';
}

function classifyLeaf(el: ElementDesignData, chrome: boolean): Klass {
  const s = el.structure;
  const groupKind = s?.group?.kind;
  if (groupKind && CONTROL_GROUPS.has(groupKind)) return 'controls';
  const tag = s?.tagName ?? '';
  const control = isInteractive(el) || isField(el) || isButton(el) || tag === 'a';
  if (!chrome && !control && (s?.text !== undefined || PROSE_TAGS.has(tag))) return 'prose';
  if (chrome) return 'chrome';
  return 'other';
}

function classifyBlock(block: QualityTextBlock): Klass {
  const groupKind = block.group?.kind;
  if (groupKind && CONTROL_GROUPS.has(groupKind)) return 'controls';
  if (groupKind === 'nav' || isChromeLandmark(block.landmark)) return 'chrome';
  return 'prose';
}

/**
 * The primary content's reach and what stands above it, or null when the page
 * has no primary content. `elements` may include unrendered ones: the leaves are read
 * from the rendered elements, through the full parent chain.
 */
export function primaryContentReach(
  elements: readonly ElementDesignData[],
  groups: Map<string, FunctionalGroup>,
  viewport: ViewportDimensions,
  textBlocks?: readonly QualityTextBlock[]
): PrimaryContentReach | null {
  const primary = selectPrimaryContent(groups);
  if (!primary) return null;
  const H = viewport.height;
  const top = documentTop(primary.rect, viewport);
  const onScreen = firstScreenHeight(primary.rect, viewport);
  const reaches =
    primary.rect.height > 0
      ? onScreen > 0 && onScreen >= Math.min(PRIMARY_REACH_MIN_PX, primary.rect.height)
      : top >= 0 && top < H;
  // A zero-height primary content has no extent to lie above 0: it is known from its top.
  const positionKnown = primary.rect.height > 0 ? top + primary.rect.height > 0 : top >= 0;
  const screensBelow = H > 0 ? Number(Math.max(0, (top - H) / H).toFixed(2)) : 0;

  const end = Math.max(0, top);
  const members = new Set(primary.members.map((m) => m.elementId));
  const items: Array<{ klass: Klass; interval: Interval; elementId?: string; regionId?: string }> =
    [];
  const left = primary.rect.x;
  const right = primary.rect.x + primary.rect.width;
  const inside = (rect: Rect): Interval | null => {
    // Over the primary content's columns only: a box entirely left or right of it is beside it.
    if (Math.min(right, rect.x + rect.width) - Math.max(left, rect.x) <= 0) return null;
    const t = documentTop(rect, viewport);
    if (t >= end || t + rect.height <= 0) return null;
    return [Math.max(0, t), Math.min(end, t + rect.height)];
  };
  /** A group's key, unless the group wraps the primary content (it is not "above" it). */
  const listedGroup = (g: ElementStructure['group']) =>
    g && !contains(g.rect, primary.rect) ? g.key : undefined;
  for (const leaf of renderedLeaves(elements)) {
    if (members.has(leaf.elementId) || leaf.structure?.group?.key === primary.key) continue;
    const interval = inside(leaf.rect);
    if (!interval) continue;
    items.push({
      klass: classifyLeaf(leaf, isChrome(leaf)),
      interval,
      elementId: leaf.elementId,
      regionId: listedGroup(leaf.structure?.group),
    });
  }
  for (const block of textBlocks ?? []) {
    if (block.group?.key === primary.key) continue;
    const interval = inside(block.rect);
    if (!interval) continue;
    items.push({ klass: classifyBlock(block), interval, regionId: block.id });
  }
  items.sort((a, b) => a.interval[0] - b.interval[0]);

  // Cumulative coverage in priority order, rounded once per step so the
  // parts telescope exactly to the rounded top.
  const px: Record<Klass, number> = { controls: 0, prose: 0, chrome: 0, other: 0 };
  let covered: Interval[] = [];
  let coveredPx = 0;
  for (const klass of ORDER) {
    covered = union([...covered, ...items.filter((i) => i.klass === klass).map((i) => i.interval)]);
    const next = Math.round(length(covered));
    px[klass] = next - coveredPx;
    coveredPx = next;
  }
  const topPx = Math.round(end);

  const elementIds = new Set<string>();
  for (const item of items) if (item.elementId) elementIds.add(item.elementId);
  // A group key that is also a leaf's registered id is named once, as the leaf.
  const regionIds = new Set<string>();
  for (const item of items) {
    if (item.regionId && !elementIds.has(item.regionId)) regionIds.add(item.regionId);
  }

  return {
    primary,
    topPx,
    firstScreenPx: Math.floor(onScreen),
    reaches,
    positionKnown,
    screensBelow,
    above: {
      chromePx: px.chrome,
      controlsPx: px.controls,
      prosePx: px.prose,
      otherPx: px.other,
      blankPx: topPx - coveredPx,
      elementIds: Array.from(elementIds).slice(0, PRIMARY_CONTENT_ID_CAP),
      regionIds: Array.from(regionIds).slice(0, PRIMARY_CONTENT_ID_CAP),
    },
  };
}
