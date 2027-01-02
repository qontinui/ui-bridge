/**
 * Row spacing: how even the gaps of a row are, and whether the columns of a
 * repeated row line up (`spacingConsistency`). Pure, no DOM: what stands
 * between two elements comes from the page (`QualityRowLine`).
 */

import type { ElementDesignData } from '../../core/types';
import type { QualityRowLine, QualityRowSpace } from '../quality-types';
import type { SiblingRow } from './sibling-rows';

/** Edges within this many px line up. */
export const ALIGN_TOLERANCE = 2;
/** Gaps that score below this are called uneven. */
const UNEVEN_BELOW = 60;
/** Two gaps this close are one length (sub-pixel layout). */
const SAME_GAP_PX = 1;
/** Gaps in a row that must alternate before they are pairs. Three are too few to tell. */
const PAIRED_GAPS_MIN = 4;
/** The reason when painted boxes touch in a row that has other gaps too. */
const BOXES_TOUCH = 'painted boxes that touch';
/** The reason when no line was collected (native data, data built by hand). */
const NOT_COLLECTED = 'what stands between the elements was not collected';
/** The reason for the gaps of a row that has more distances nobody can judge. */
const ROW_UNKNOWN = 'most of the row is unknown';

/** The collected lines, by the first element of each row. */
export type RowLines = ReadonlyMap<string, QualityRowLine>;

export function rowLinesByElement(lines: readonly QualityRowLine[] | undefined): RowLines {
  return new Map((lines ?? []).map((l) => [l.elementIds[0], l]));
}

function lineOf(row: SiblingRow, lines: RowLines): QualityRowLine | undefined {
  const line = lines.get(row.items[0].elementId);
  return line?.elementIds.length === row.items.length ? line : undefined;
}

/** A row is judged by its gaps when three or more things stand on its line. */
export function hasGapsToCompare(row: SiblingRow, lines: RowLines): boolean {
  return Math.max(row.items.length, lineOf(row, lines)?.things.length ?? 0) >= 3;
}

const spread = (values: readonly number[]): number => Math.max(...values) - Math.min(...values);

function coefficientOfVariation(values: readonly number[]): number {
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  if (mean === 0) return 0;
  return Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length) / mean;
}

/** Whether gaps in a row alternate between two lengths: label, value, label, value. */
const alternate = (run: readonly number[]): boolean =>
  run.length >= PAIRED_GAPS_MIN &&
  [0, 1].every((first) => spread(run.filter((_, i) => i % 2 === first)) <= SAME_GAP_PX);

interface Comparison {
  /** Gaps that had another one to be compared with. */
  count: number;
  /** 100 minus 100 times the coefficient of variation; pairs count as even. */
  score: number;
  /** The gaps that had to be equal and are not. */
  uneven?: number[];
}

/** Compare the gaps of one container, run by run. */
function compareGaps(
  runs: ReadonlyArray<readonly QualityRowSpace[]>,
  lengthOf: (gap: QualityRowSpace) => number
): Comparison {
  const lengths = runs.map((run) => run.map(lengthOf));
  const paired = lengths.filter(alternate).flat().length;
  const gaps = lengths.filter((run) => !alternate(run)).flat();
  if (gaps.length < 2) return { count: paired, score: 100 };
  const isEven = spread(gaps) <= SAME_GAP_PX;
  const evenness = isEven ? 100 : Math.max(0, 100 - coefficientOfVariation(gaps) * 100);
  const count = paired + gaps.length;
  return {
    count,
    score: (100 * paired + evenness * gaps.length) / count,
    ...(evenness < UNEVEN_BELOW ? { uneven: gaps } : {}),
  };
}

/** The distances between a row's elements from edge to edge, and how many overlap instead. */
function elementDistances(row: SiblingRow): { distances: number[]; overlaps: number } {
  const distances: number[] = [];
  let overlaps = 0;
  // From the furthest right edge so far: an element nested in (or overlapping)
  // an earlier one must not make the next distance read from its own short edge.
  let right = row.items[0].rect.x + row.items[0].rect.width;
  for (const { rect } of row.items.slice(1)) {
    if (rect.x < right) overlaps++;
    else distances.push(rect.x - right);
    right = Math.max(right, rect.x + rect.width);
  }
  return { distances, overlaps };
}

/** What the line of one row says. */
interface LineVerdict {
  /** Gaps compared with another gap of the same container. */
  compared: number;
  /** The sum of their scores. */
  weighted: number;
  singleGaps: number;
  freeSpaces: number;
  /** Distances nobody can judge: the reason of each. */
  unknown: string[];
  uneven?: number[];
}

/**
 * Compare the gaps of one row. Containers that only hold what stands outside
 * the row's elements are not part of it.
 */
function judgeLine(line: QualityRowLine): LineVerdict {
  const out: LineVerdict = { compared: 0, weighted: 0, singleGaps: 0, freeSpaces: 0, unknown: [] };
  const inside = line.spaces.slice(Math.min(...line.at), Math.max(...line.at));
  /** The gaps of each container; free space and an unknown distance end a run. */
  const runsOf = new Map(inside.map((s) => [s.container, [[]] as QualityRowSpace[][]]));
  for (const space of line.spaces) {
    const runs = runsOf.get(space.container);
    if (!runs) continue;
    if (space.kind === 'gap') {
      runs[runs.length - 1].push(space);
      continue;
    }
    runs.push([]);
    if (space.kind === 'free') out.freeSpaces++;
    else out.unknown.push(space.reason ?? 'other');
  }
  for (const all of runsOf.values()) {
    // Boxes that touch where others do not: one control in two parts, or a gap
    // that is missing. The page does not say which.
    const hasOpenGap = all.flat().some((gap) => !gap.isJoint);
    const isUnknown = (gap: QualityRowSpace): boolean => hasOpenGap && gap.isJoint === true;
    out.unknown.push(
      ...all
        .flat()
        .filter(isUnknown)
        .map(() => BOXES_TOUCH)
    );
    const runs = all.map((run) => run.filter((gap) => !isUnknown(gap)));
    const full = compareGaps(runs, ({ width }) => width);
    const unpadded = compareGaps(runs, ({ width, paddings = [] }) =>
      paddings.reduce((left, padding) => Math.max(0, left - padding), width)
    );
    // The padding of a box nobody can see belongs to the gap or to the box. When
    // the boxes differ in it, it is what makes the gaps uneven.
    const paddings = runs.flat().flatMap((gap) => gap.paddings ?? []);
    const isOnePadding = paddings.length > 0 && spread(paddings) <= SAME_GAP_PX;
    const best = isOnePadding && unpadded.score > full.score ? unpadded : full;
    out.singleGaps += runs.flat().length - best.count;
    out.compared += best.count;
    out.weighted += best.score * best.count;
    out.uneven ??= best.uneven;
  }
  return out;
}

export interface RowSpacing {
  /** Mean of 100 - 100 x CV, weighted by gaps; null when no row is judged. */
  score: number | null;
  /** Gaps compared with another gap of the same container. */
  gapCount: number;
  /** Gaps with no other one in their container to compare with. */
  singleGaps: number;
  /** Spaces the layout left over: they push groups apart and are no gaps. */
  freeSpaces: number;
  /** Distances nobody can judge, by reason. */
  notMeasured: Record<string, number>;
  overlaps: number;
  /** Rows that are judged. */
  gappedRows: number;
  unevenRows: Array<{ elementIds: string[]; gaps: number[] }>;
}

/**
 * Judge rows by their gaps. A gap is compared with the other gaps of the same
 * container: a group inside a row has a spacing of its own. Gaps that alternate
 * between two lengths are pairs, and even. No verdict stands on the smaller
 * part of a row; the other rows are judged all the same.
 */
export function scoreRows(rows: readonly SiblingRow[], lines: RowLines): RowSpacing {
  const out: RowSpacing = {
    score: null,
    gapCount: 0,
    singleGaps: 0,
    freeSpaces: 0,
    notMeasured: {},
    overlaps: 0,
    gappedRows: 0,
    unevenRows: [],
  };
  const skip = (reason: string, count = 1): void => {
    if (count > 0) out.notMeasured[reason] = (out.notMeasured[reason] ?? 0) + count;
  };
  let weighted = 0;
  for (const row of rows) {
    const { distances, overlaps } = elementDistances(row);
    out.overlaps += overlaps;
    const line = lineOf(row, lines);
    if (!line) {
      skip(NOT_COLLECTED, distances.length);
      continue;
    }
    const { compared, singleGaps, freeSpaces, unknown, uneven, ...own } = judgeLine(line);
    out.singleGaps += singleGaps;
    out.freeSpaces += freeSpaces;
    unknown.forEach((reason) => skip(reason));
    if (unknown.length > compared + singleGaps + freeSpaces) {
      skip(ROW_UNKNOWN, compared);
      continue;
    }
    if (compared === 0) continue;
    out.gapCount += compared;
    out.gappedRows++;
    weighted += own.weighted;
    if (uneven)
      out.unevenRows.push({
        elementIds: line.elementIds,
        gaps: uneven.map((g) => Math.round(g * 10) / 10),
      });
  }
  if (out.gapCount > 0) out.score = weighted / out.gapCount;
  return out;
}

/** From where to where something stands on its line. */
interface Extent {
  x1: number;
  x2: number;
}

/** The left edges, the right edges or the centres stay within 2 px. */
function onOneLine(extents: readonly Extent[]): boolean {
  return (
    spread(extents.map((e) => e.x1)) <= ALIGN_TOLERANCE ||
    spread(extents.map((e) => e.x2)) <= ALIGN_TOLERANCE ||
    spread(extents.map((e) => (e.x1 + e.x2) / 2)) <= ALIGN_TOLERANCE
  );
}

const extentOf = ({ rect }: ElementDesignData): Extent => ({ x1: rect.x, x2: rect.x + rect.width });

/** What an element hangs on, on one side of it. */
interface Chain {
  /** From the element to the first link. */
  distance: number;
  /** The things that follow one another with nothing but gaps between, nearest first. */
  links: Extent[];
  /** A distance nobody can judge ends the chain: there may be more of it. */
  isOpen: boolean;
}

function chainBeside(row: SiblingRow, c: number, line: QualityRowLine, step: -1 | 1): Chain {
  /** The space beside thing `i` on this side. */
  const spaceBeside = (i: number) => line.spaces[step < 0 ? i - 1 : i];
  const item = extentOf(row.items[c]);
  let end = line.at[c];
  // Text that touches the element is its first link, at distance 0.
  const own = line.things[end];
  const touching = step < 0 ? { x1: own.x1, x2: item.x1 } : { x1: item.x2, x2: own.x2 };
  const isTouched = touching.x2 - touching.x1 > 0.5;
  const links = isTouched ? [touching] : [];
  while (spaceBeside(end)?.kind === 'gap') links.push(line.things[(end += step)]);
  const [first] = links;
  const distance =
    !first || first === touching ? 0 : step < 0 ? own.x1 - first.x2 : first.x1 - own.x2;
  return { distance, links, isOpen: spaceBeside(end)?.kind === 'unknown' };
}

/** The chains of all rows reach something on a common line: their n-th links, or their last ones. */
function reachesALine(chains: readonly Chain[]): boolean {
  const shared = Math.min(...chains.map((chain) => chain.links.length));
  for (let n = 0; n < shared; n++)
    if (onOneLine(chains.map((chain) => chain.links[n]))) return true;
  return onOneLine(chains.map((chain) => chain.links[chain.links.length - 1]));
}

type ColumnVerdict = 'aligned' | 'follows' | 'misaligned' | 'unknown';

/**
 * Judge column `c` of a stack of rows. It is aligned when it stands on one
 * line. Else it may follow what stands beside it: on one side it keeps one
 * distance in every row, and the chain of gaps on that side reaches something
 * that stands on one line (a badge after a name, a status before a
 * right-aligned time). On the left a neighbour whose width varies is enough,
 * so an indented thread of comments is not called misaligned. With neighbours
 * of one width and no line to hang on, the whole row moved.
 *
 * Without the line of every row nobody knows what a moving column follows.
 */
function judgeColumn(rows: readonly SiblingRow[], c: number, lines: RowLines): ColumnVerdict {
  if (onOneLine(rows.map((r) => extentOf(r.items[c])))) return 'aligned';
  let isOpen = false;
  for (const step of [-1, 1] as const) {
    const chains: Chain[] = [];
    for (const row of rows) {
      const line = lineOf(row, lines);
      if (!line) return 'unknown';
      chains.push(chainBeside(row, c, line, step));
    }
    const hangs =
      chains.every((chain) => chain.links.length > 0) &&
      spread(chains.map((chain) => chain.distance)) <= ALIGN_TOLERANCE;
    if (hangs) {
      const widths = chains.map(({ links: [first] }) => first.x2 - first.x1);
      if (step < 0 && spread(widths) > ALIGN_TOLERANCE) return 'follows';
      if (reachesALine(chains)) return 'follows';
    }
    isOpen ||= chains.some((chain) => chain.isOpen);
  }
  return isOpen ? 'unknown' : 'misaligned';
}

export interface GridReport {
  parentId: string;
  columns: number;
  misaligned: number;
  /** Columns that follow their neighbour and are not judged. */
  flowColumns: number;
  /** Columns whose edges move beside a distance nobody can judge; absent when there is none. */
  unknownColumns?: number;
}

export interface GridAlignment {
  grids: GridReport[];
  /** Columns judged, in all grids. */
  columns: number;
  misaligned: number;
  misalignedIds: string[];
  /**
   * Columns that follow what stands beside them, in all stacks of rows. The
   * page does not say whether they were meant to line up.
   */
  flowColumns: number;
  /** Columns nobody can judge, in all stacks of rows. */
  unknownColumns: number;
  /** The share of judged columns in order; null when no grid is judged. */
  share: number | null;
}

/**
 * Column alignment of each stack of rows. Columns that follow their neighbour
 * are counted and leave the denominator. A stack is a grid when a column after
 * the first is judged; rows whose later columns all follow (a list of name +
 * badge) are a list, and are left out. So is a stack with more columns nobody
 * can judge than judged ones.
 */
export function judgeGrids(
  stacks: ReadonlyArray<{ parentId: string; rows: SiblingRow[] }>,
  lines: RowLines
): GridAlignment {
  const grids: GridReport[] = [];
  const misalignedIds: string[] = [];
  let columns = 0;
  let misaligned = 0;
  let flowColumns = 0;
  let unknownColumns = 0;
  for (const { parentId, rows } of stacks) {
    const verdicts = rows[0].items.map((_, c) => judgeColumn(rows, c, lines));
    const count = (v: ColumnVerdict): number => verdicts.filter((x) => x === v).length;
    const judged = count('aligned') + count('misaligned');
    flowColumns += count('follows');
    unknownColumns += count('unknown');
    const isGrid = verdicts.slice(1).some((v) => v === 'aligned' || v === 'misaligned');
    if (!isGrid || count('unknown') > judged) continue;
    grids.push({
      parentId,
      columns: verdicts.length,
      misaligned: count('misaligned'),
      flowColumns: count('follows'),
      ...(count('unknown') > 0 ? { unknownColumns: count('unknown') } : {}),
    });
    columns += judged;
    misaligned += count('misaligned');
    verdicts.forEach((v, c) => {
      if (v === 'misaligned') misalignedIds.push(...rows.map((r) => r.items[c].elementId));
    });
  }
  const share = columns > 0 ? 1 - misaligned / columns : null;
  return { grids, columns, misaligned, misalignedIds, flowColumns, unknownColumns, share };
}
