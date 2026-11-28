/**
 * `informationDensity` category 2 — disproportionate space on the first
 * screen: a group of controls (a search, a filter form, a toolbar) that takes
 * more of it than the fields it holds can justify, and primary content (the
 * largest table, else the longest list, `primary-content.ts`) pushed off it by what stands above.
 *
 * Adjacent control groups (a search above a filter form) are judged as one
 * CLUSTER. A cluster is judged when at least one of its controls is on the
 * first screen, or when its earliest control starts above the primary
 * content's top (reached or not): such a cluster stands between the reader
 * and the answer. Its controls decide that, not its group rect — a form that
 * wraps the whole page with every control below the primary content is not above it.
 * "Above" here is vertical only, on purpose: a control cluster BESIDE the
 * primary content (a sidebar) whose earliest control starts above the primary content's top is
 * judged, although `primaryContentReach` leaves it out of the band it
 * describes over the primary content's columns. Requiring horizontal overlap here
 * would drop such a sidebar's charges once its controls leave the first
 * screen, and the score would rise as content moves down (guarantee 2).
 * Four hit kinds, each naming
 * the groups and elements involved and carrying its own `penalty`:
 *
 *  - `stacked-singletons` — at least `STACK_MIN_CONTROLS` fields, each alone
 *    in its row and each at least `FULL_WIDTH_SHARE` of the cluster's width;
 *  - `mergeable-rows` — two consecutive control rows whose controls would fit
 *    side by side in one row of the cluster's width (the general form of "the
 *    search and the status filter could share a row");
 *  - `out-of-proportion` — the primary content reaches the first screen (or
 *    there is none), and a cluster covers at least `CONTROL_SHARE_MAX` of the
 *    first screen and `CONTROL_TO_PRIMARY_RATIO` times the primary content's
 *    share (any share, when there is no primary content). ONE hit per page, naming
 *    every such cluster: "controls crowd out the primary content" is one
 *    fact, charged once however many clusters do the crowding;
 *  - `primary-below-fold` — the primary content does not reach the first
 *    screen. One hit per page, with what stands above it by class (chrome,
 *    controls, prose, other, blank). It replaces `out-of-proportion` there,
 *    so the same fact is still charged once. Its penalty is
 *    `PRIMARY_BELOW_FOLD_BASE` (equal to the one `out-of-proportion` charge
 *    it replaces) plus `PRIMARY_BELOW_FOLD_PER_SCREEN` per screen the primary content
 *    starts below the fold.
 *
 * Why these rules: a share clipped to the first screen falls as a cluster
 * moves below the fold, and a cluster entirely below it was skipped, so
 * pushing content down used to raise the score. What holds now (and is
 * tested), as the primary content and the clusters that start above it move
 * further down:
 *
 *  1. crossing the reach boundary never lowers the charge: it swaps at most
 *     one 35-point `out-of-proportion` for a `primary-below-fold` of at
 *     least 35;
 *  2. once the primary content does not reach, moving further down never
 *     raises this category's score: those clusters stay judged and the
 *     penalty grows with distance;
 *  3. when the clusters sit entirely above the primary content, the score never rises
 *     at any position.
 *
 * Unmeasured position: when the primary content's document rect lies entirely above 0
 * (`positionKnown: false`, hand-built data with no `scrollY`), nothing that
 * needs where the primary content is gets judged: no `primary-below-fold`, and no
 * cluster judged for standing above it. `out-of-proportion` is judged exactly
 * as when there is no primary content (any share of at least `CONTROL_SHARE_MAX`), never
 * more leniently: an unmeasured primary content has no share to compare against, so it
 * cannot excuse a cluster that would be charged on the same page with no
 * primary content at all. `primaryContent.positionKnown` says the position is
 * unmeasured. Clusters with a control on the first screen are still judged
 * for `stacked-singletons` and `mergeable-rows`.
 *
 * The residual, kept deliberately: while the primary content reaches,
 * `out-of-proportion` is judged by the cluster's CLIPPED first-screen share,
 * so a cluster running past the fold beside the primary content (a tall sidebar) can
 * lose that charge as it moves down. Clusters that start below the primary content's
 * top are outside all three. A data-entry form below the primary content is a separate
 * subject (`primaryActionBelowFold`), so both may fire.
 *
 * The score is `max(0, 100 - Σ hit.penalty)`.
 */

import type { ElementDesignData } from '../../core/types';
import type { QualityTextBlock, ViewportDimensions } from '../quality-types';
import { clip, documentTop, unionArea, viewportRect } from './geometry';
import type { Rect } from './geometry';
import type { FunctionalGroup } from './functional-groups';
import { bandRows, describeGroup, unionRect } from './functional-groups';
import type { AboveThePrimaryContent } from './primary-content';
import {
  PRIMARY_CONTENT_ID_CAP,
  primaryBelowFoldPenalty,
  primaryContentReach,
  selectPrimaryContent,
} from './primary-content';

/** Tunable: control groups closer than this (px, vertically) are one cluster. */
export const CLUSTER_GAP_PX = 32;
/** Tunable: stacked singletons need at least this many fields... */
export const STACK_MIN_CONTROLS = 3;
/** Tunable: ...each at least this share of the cluster's width. */
export const FULL_WIDTH_SHARE = 0.6;
/** Tunable: a cluster at this share of the first screen's area or more... */
export const CONTROL_SHARE_MAX = 0.35;
/** Tunable: ...and this many times the primary content's share, is out of proportion. */
export const CONTROL_TO_PRIMARY_RATIO = 1.5;
/** Tunable: the gap assumed between controls placed side by side. */
export const MERGE_GAP_PX = 12;
/**
 * Tunable: points each fixed hit kind costs. `primary-below-fold` grows with
 * distance (`primaryBelowFoldPenalty`, `primary-content.ts`).
 */
export const DISPROPORTION_PENALTIES = {
  'stacked-singletons': 25,
  'mergeable-rows': 20,
  'out-of-proportion': 35,
} as const;

export type DisproportionKind = keyof typeof DISPROPORTION_PENALTIES | 'primary-below-fold';

interface DisproportionHitBase {
  groupKeys: string[];
  elementIds: string[];
  firstScreenShare: number;
  rect: Rect;
  /** The points this hit costs. */
  penalty: number;
  reason: string;
}

/** A hit of one of the fixed-penalty kinds. */
export interface ControlDisproportionHit extends DisproportionHitBase {
  kind: keyof typeof DISPROPORTION_PENALTIES;
}

/** The primary content does not reach the first screen. */
export interface PrimaryBelowFoldHit extends DisproportionHitBase {
  kind: 'primary-below-fold';
  /** The primary content's document top, rounded. */
  topPx: number;
  /** Screens the primary content starts below the fold. */
  screensBelow: number;
  /** What stands above the primary content, by class. */
  above: AboveThePrimaryContent;
}

export type DisproportionHit = ControlDisproportionHit | PrimaryBelowFoldHit;

export interface DisproportionResult {
  score: number | null;
  hits: DisproportionHit[];
  groups: Array<{
    key: string;
    kind: string;
    label: string | null;
    firstScreenShare: number;
    fields: number;
    buttons: number;
  }>;
  primaryContent: { key: string; firstScreenShare: number; positionKnown: boolean } | null;
}

/** The share of the first screen's area a rect covers (document coordinates). */
function firstScreenShare(rect: Rect, viewport: ViewportDimensions): number {
  const area = viewport.width * viewport.height;
  if (area <= 0) return 0;
  const docRect = { ...rect, y: documentTop(rect, viewport) };
  const c = clip(docRect, viewportRect(viewport));
  return c ? (c.width * c.height) / area : 0;
}

function horizontalOverlap(a: Rect, b: Rect): number {
  const overlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  return overlap / Math.max(1, Math.min(a.width, b.width));
}

const round3 = (n: number) => Number(n.toFixed(3));

/** "96px chrome, 140px prose, 346px controls, 120px blank" (non-zero classes only). */
function describeAbove(above: AboveThePrimaryContent): string {
  const parts = (
    [
      ['chrome', above.chromePx],
      ['prose', above.prosePx],
      ['controls', above.controlsPx],
      ['other', above.otherPx],
      ['blank', above.blankPx],
    ] as const
  )
    .filter(([, px]) => px > 0)
    .map(([name, px]) => `${px}px ${name}`);
  return parts.length > 0 ? parts.join(', ') : 'nothing';
}

/**
 * `elements` are the evaluated elements (unrendered ones included: the
 * primary-content partition reads rendered leaves through the full parent
 * chain); `textBlocks` the page's unregistered text blocks, when collected.
 */
export function disproportionateSpace(
  groups: Map<string, FunctionalGroup>,
  viewport: ViewportDimensions,
  haveStructure: boolean,
  elements: readonly ElementDesignData[],
  textBlocks?: readonly QualityTextBlock[]
): DisproportionResult {
  if (!haveStructure) return { score: null, hits: [], groups: [], primaryContent: null };
  const H = viewport.height;
  const all = Array.from(groups.values());
  const summary = all
    .map((g) => ({
      key: g.key,
      kind: g.kind,
      label: g.label ?? null,
      firstScreenShare: round3(firstScreenShare(g.rect, viewport)),
      fields: g.fields.length,
      buttons: g.buttons.length,
    }))
    .sort((a, b) => b.firstScreenShare - a.firstScreenShare)
    .slice(0, 12);

  const primary = selectPrimaryContent(groups);
  const primaryShare = primary ? firstScreenShare(primary.rect, viewport) : 0;
  const reach = primary ? primaryContentReach(elements, groups, viewport, textBlocks) : null;
  // An unmeasured primary-content position judges nothing that needs it: no
  // primary-below-fold, no cluster above it; out-of-proportion is judged as
  // with no primary content.
  const positionKnown = reach?.positionKnown ?? true;
  const unreached = reach !== null && positionKnown && !reach.reaches;
  const primaryTop = primary ? documentTop(primary.rect, viewport) : 0;

  const controlGroups = all
    .filter(
      (g) =>
        (g.kind === 'search' || g.kind === 'form' || g.kind === 'toolbar') &&
        g.fields.length >= 1 &&
        g.fields.length + g.buttons.length >= 2
    )
    .sort((a, b) => a.rect.y - b.rect.y);
  const clusters: FunctionalGroup[][] = [];
  for (const g of controlGroups) {
    const last = clusters[clusters.length - 1];
    if (last) {
      const box = last.map((x) => x.rect).reduce(unionRect);
      const gap = g.rect.y - (box.y + box.height);
      if (gap <= CLUSTER_GAP_PX && horizontalOverlap(box, g.rect) > 0.5) {
        last.push(g);
        continue;
      }
    }
    clusters.push([g]);
  }

  const hits: DisproportionHit[] = [];
  const crowding: Array<{
    groupKeys: string[];
    elementIds: string[];
    names: string;
    rect: Rect;
    fields: number;
  }> = [];
  for (const cluster of clusters) {
    const rect = cluster.map((g) => g.rect).reduce(unionRect);
    const share = firstScreenShare(rect, viewport);
    const fields = cluster.flatMap((g) => g.fields);
    const buttons = cluster.flatMap((g) => g.buttons);
    // A cluster with a control ON the first screen spends first-screen space;
    // one whose earliest control starts above the primary content stands
    // between the reader and it, reached or not (document coordinates, never
    // clipped; the controls decide, not the group rect).
    const controlTops = [...fields, ...buttons].map((c) => documentTop(c.rect, viewport));
    const onFirstScreen = share > 0 && controlTops.some((t) => t < H);
    const abovePrimary =
      primary !== undefined && positionKnown && Math.min(...controlTops) < primaryTop;
    if (!onFirstScreen && !abovePrimary) continue;
    const groupKeys = cluster.map((g) => g.key);
    const elementIds = [
      ...groupKeys,
      ...fields.map((f) => f.elementId),
      ...buttons.map((b) => b.elementId),
    ];
    const names = cluster.map(describeGroup).join(' + ');
    const base = { groupKeys, firstScreenShare: round3(share), rect };

    const fieldRows = bandRows(fields);
    if (
      fields.length >= STACK_MIN_CONTROLS &&
      fieldRows.length === fields.length &&
      fields.every((f) => f.rect.width >= FULL_WIDTH_SHARE * rect.width)
    ) {
      hits.push({
        ...base,
        kind: 'stacked-singletons',
        elementIds,
        penalty: DISPROPORTION_PENALTIES['stacked-singletons'],
        reason: `${fields.length} fields in ${names} each take a full-width row of their own.`,
      });
    }

    const rows = bandRows([...fields, ...buttons]);
    const mergeable = new Set<string>();
    let pairs = 0;
    for (let i = 0; i + 1 < rows.length; i++) {
      const both = [...rows[i], ...rows[i + 1]];
      const needed =
        both.reduce((s, el) => s + el.rect.width, 0) + MERGE_GAP_PX * (both.length - 1);
      if (needed <= rect.width) {
        pairs++;
        for (const el of both) mergeable.add(el.elementId);
      }
    }
    if (pairs > 0) {
      hits.push({
        ...base,
        kind: 'mergeable-rows',
        elementIds: [...groupKeys, ...mergeable],
        penalty: DISPROPORTION_PENALTIES['mergeable-rows'],
        reason: `${names} spends ${rows.length} rows on ${fields.length} field(s) and ${buttons.length} button(s); ${pairs} pair(s) of adjacent rows would fit side by side in its ${Math.round(rect.width)}px width.`,
      });
    }

    // Unreached primary content is reported once, by `primary-below-fold`;
    // an unmeasured one is not `unreached` (that is gated on a known
    // position), and its clipped share is 0, so the ratio test below reduces to
    // the no-primary-content rule (any share at least CONTROL_SHARE_MAX), never more
    // leniently.
    if (
      !unreached &&
      share >= CONTROL_SHARE_MAX &&
      (!primary || share >= CONTROL_TO_PRIMARY_RATIO * primaryShare)
    ) {
      crowding.push({ groupKeys, elementIds, names, rect, fields: fields.length });
    }
  }

  // One out-of-proportion charge per page, naming every crowding cluster.
  if (crowding.length > 0) {
    const vp = viewportRect(viewport);
    const clipped = crowding
      .map((c) => clip({ ...c.rect, y: documentTop(c.rect, viewport) }, vp))
      .filter((r): r is Rect => r !== null);
    const area = viewport.width * viewport.height;
    const share = area > 0 ? unionArea(clipped) / area : 0;
    const versus = !primary
      ? 'there is no primary content'
      : positionKnown
        ? `the ${describeGroup(primary)} gets ${(primaryShare * 100).toFixed(0)}%`
        : `the ${describeGroup(primary)} has no measured position`;
    const fieldCount = crowding.reduce((s, c) => s + c.fields, 0);
    hits.push({
      kind: 'out-of-proportion',
      groupKeys: crowding.flatMap((c) => c.groupKeys),
      elementIds: crowding.flatMap((c) => c.elementIds),
      firstScreenShare: round3(share),
      rect: crowding.map((c) => c.rect).reduce(unionRect),
      penalty: DISPROPORTION_PENALTIES['out-of-proportion'],
      reason: `${crowding.map((c) => c.names).join(' and ')} ${crowding.length === 1 ? 'covers' : 'cover'} ${(share * 100).toFixed(0)}% of the first screen for ${fieldCount} field(s), while ${versus}.`,
    });
  }

  if (reach && reach.positionKnown && !reach.reaches) {
    // Branch on the unrounded top. A primary content below the fold is never "0px
    // below" it, and one that starts on the first screen never has "0px of it
    // on" it. Either side of the fold the offset from H is rounded once (past
    // the fold to the nearest px, at least 1; on it floored, so the on-screen
    // px is never overstated: 39.6 is 39, not the 40 that would reach, and
    // under 1px on screen, above document 0 too, is said as "less than 1px"
    // rather than printed as 0 or rounded up to 1), and the
    // printed top is derived from it (H + offset past the fold, H - offset on
    // it), so the two numbers agree: 800.3 prints "801px, 1px below", never
    // "800px, 1px below", and 799.7 prints "starts less than 1px above the
    // end", never "800px, with only 0px". A primary content that starts on the
    // first screen and fails to reach it crosses the fold (one wholly on screen
    // reaches), so its on-screen px is H - top, unless its top is above
    // document 0, where it "starts above the page" (no printed top: the reach's
    // top is clamped to 0, which would be false) with the reach's own
    // on-screen px. Exactly at the fold
    // there is no offset. The hit's `topPx` field stays the rounded top, which
    // the band partition telescopes to. So the reason's printed top and
    // `hit.topPx` may differ by 1px, on either side of the fold: on it the
    // printed top is H - floor(H - top), i.e. ceil(top) (770.3 prints 771,
    // topPx 770), past it H + max(1, round(top - H))
    // (800.3 prints 801, topPx 800), in the screens-below wording too (so on a
    // first screen under 100px, 50.3 at H 50 prints "51px, 0.01 screens
    // below", never "50px", which would read as on the fold). Both are deliberate: `topPx` must stay what the above-it
    // partition sums to, and the reason must never print "0px" of the primary content
    // on, or below, the first screen.
    const pastFold = Math.max(1, Math.round(primaryTop - H));
    const onFold = Math.floor(H - primaryTop);
    const onScreen =
      primaryTop < 0
        ? reach.firstScreenPx < 1
          ? `starts above the page, with less than 1px of it on the ${H}px first screen`
          : `starts above the page, with only ${reach.firstScreenPx}px of it on the ${H}px first screen`
        : onFold < 1
          ? `starts less than 1px above the end of the ${H}px first screen`
          : `starts at ${H - onFold}px, with only ${onFold}px of it on the ${H}px first screen`;
    const starts =
      primaryTop < H
        ? onScreen
        : primaryTop === H
          ? `starts at the end of the ${H}px first screen`
          : reach.screensBelow > 0
            ? `starts at ${H + pastFold}px, ${reach.screensBelow} ${reach.screensBelow === 1 ? 'screen' : 'screens'} below the ${H}px first screen`
            : `starts at ${H + pastFold}px, ${pastFold}px below the end of the ${H}px first screen`;
    // The primary content first, then the registered elements above it, then the regions.
    const ids = Array.from(
      new Set([reach.primary.key, ...reach.above.elementIds, ...reach.above.regionIds])
    );
    hits.push({
      kind: 'primary-below-fold',
      groupKeys: [reach.primary.key],
      elementIds: ids.slice(0, PRIMARY_CONTENT_ID_CAP),
      firstScreenShare: round3(primaryShare),
      rect: reach.primary.rect,
      penalty: primaryBelowFoldPenalty(reach.screensBelow),
      topPx: reach.topPx,
      screensBelow: reach.screensBelow,
      above: reach.above,
      reason: `The ${describeGroup(reach.primary)} ${starts}; above it: ${describeAbove(reach.above)}.`,
    });
  }

  const penalty = hits.reduce((s, h) => s + h.penalty, 0);
  return {
    score: Math.max(0, 100 - penalty),
    hits,
    groups: summary,
    primaryContent: primary
      ? { key: primary.key, firstScreenShare: round3(primaryShare), positionKnown }
      : null,
  };
}
