/**
 * Row space: what stands between the registered elements of a row, read in
 * the page for `spacingConsistency` (`/design/evaluate` only).
 *
 * The metric sees registered elements. A page paints more than those, and a
 * layout moves groups apart on purpose. So for every row of registered
 * siblings this reads the whole line: each thing painted on it, with or
 * without an entry, and each space between two of them with what made it.
 *
 *  - `gap`: margins, paddings, borders, column gaps, word spaces and empty
 *    boxes of a set width fill it. The page chose this distance.
 *  - `free`: the layout left some of it over, and the page shows by what: an
 *    empty element that grows, an automatic margin, `space-between`, a track
 *    or a wrapper wider than its content, a margin or a width in percent.
 *  - `unknown`: the page cannot say (`reason`).
 *
 * A registered element stands there with its own box. Everything else stands
 * there with what it paints: a painted box with its outer edge, a text with
 * its lines. No text of the page is kept.
 */

import type { ElementDesignData } from '../core/types';
import { composedParent } from '../core/composed-tree';
import { isHiddenVisibility } from '../core/element-state';
import { isRendered } from '../specs/quality/geometry';
import { siblingRows, type SiblingRow } from '../specs/quality/sibling-rows';
import { parsePx } from '../specs/quality/surface-edge';
import type {
  QualityMargin,
  QualityPageData,
  QualityRowLine,
  QualityRowSpace,
} from '../specs/quality-types';
import { paintsItself } from './design-cover';
import {
  ancestorsOf,
  hasGeneratedContent,
  isOutOfFlow,
  linesOf,
  paintReader,
  paintsBox,
  paintsWhole,
  reachOf,
  renderedChildren,
  styleOf,
} from './design-paint';

/** Two edges this close touch (sub-pixel layout). */
const TOUCH_PX = 0.5;
/** Set lengths may miss a space by this much through rounding. */
const ROUNDING_PX = 1;

interface Box {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

/** Something painted: a registered element, an unregistered one, or a line of bare text. */
interface Thing extends Box {
  node: Node;
  registered: boolean;
  /** Bare text, or an inline element with no box of its own. */
  isText: boolean;
}

/** A stretch of a line that explains (part of) a space. */
interface Mark extends Box {
  /**
   * `set`: a length the page chose. `rest`: room a track, a wrapper or
   * `space-between` left over. `flexible`: an element or a margin that takes
   * what is left.
   */
  kind: 'set' | 'rest' | 'flexible' | 'unknown';
  reason?: string;
  /** The padding of an unpainted box with the same padding on both sides. */
  isPadding?: boolean;
  /** Made by an element without a height that is this wide: see `onLineOf`. */
  flat?: Pick<Box, 'x1' | 'x2'>;
}

/** What a registered parent shows around and between its registered children. */
interface Scene {
  things: Thing[];
  marks: Mark[];
  /** Unregistered wrappers of registered elements that paint a box of their own. */
  frames: Array<Box & { element: Element }>;
  /** Unregistered wrappers, and which of `things` stand in each. */
  wrappers: Array<Box & { element: Element; from: number; to: number }>;
  /** Elements that do not stand where the layout of their parent puts them. */
  moved: Set<Element>;
}

/** A box whose children are being read. */
interface Inside {
  el: Element;
  style: CSSStyleDeclaration;
  /** How much larger than its styles say a transform or `zoom` draws it. */
  scale: number;
  /** What its borders and paddings leave to its content. */
  content: Pick<Box, 'x1' | 'x2'>;
  /** As far as its content can paint. */
  limit: Box;
  /** The margin boxes of its children in the flow, and its lines of text. */
  placed: Array<Box & { floats?: boolean }>;
}

const boxOf = (r: DOMRect): Box => ({ x1: r.left, x2: r.right, y1: r.top, y2: r.bottom });

const isRowFlex = (style: CSSStyleDeclaration): boolean =>
  style.display.endsWith('flex') && style.flexDirection.startsWith('row');

const sharedHeight = (a: Pick<Box, 'y1' | 'y2'>, b: Pick<Box, 'y1' | 'y2'>): number =>
  Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);

const sharedWidth = (a: Pick<Box, 'x1' | 'x2'>, b: Pick<Box, 'x1' | 'x2'>): number =>
  Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);

const cutTo = (box: Box, limit: Box): Box => ({
  x1: Math.max(box.x1, limit.x1),
  x2: Math.min(box.x2, limit.x2),
  y1: Math.max(box.y1, limit.y1),
  y2: Math.min(box.y2, limit.y2),
});

/** What is left of a box inside a limit. A box that is cut away completely keeps its place. */
function shown(box: Box, limit: Box): Box {
  const cut = cutTo(box, limit);
  return cut.x2 > cut.x1 && cut.y2 > cut.y1 ? cut : box;
}

/** How far the content of an element can paint, when the element itself reaches as far as `around`. */
function limitInside(style: CSSStyleDeclaration, box: Box, around: Box): Box {
  if (style.display === 'inline') return around;
  const limit = { ...around };
  const axes = [
    [style.overflowX, 'x1', 'x2'],
    [style.overflowY, 'y1', 'y2'],
  ] as const;
  for (const [overflow, from, to] of axes) {
    if (overflow === 'hidden' || overflow === 'clip') {
      limit[from] = Math.max(limit[from], box[from]);
      limit[to] = Math.min(limit[to], box[to]);
    } else if (overflow === 'auto' || overflow === 'scroll') {
      // What a scroller hides can be scrolled to (see `reachOf`).
      limit[from] = -Infinity;
      limit[to] = Infinity;
    }
  }
  return limit;
}

/** How far `el` can paint. */
function limitAround(el: Element): Box {
  const { left, right, top, bottom } = reachOf(el).ever;
  return { x1: left, x2: right, y1: top, y2: bottom };
}

/** How the page gave a length: as a length, in percent, by `auto`, or not readable in this browser. */
type HowSet = 'length' | 'percent' | 'auto' | 'unreadable';

const kindOfLength = (value: string): HowSet =>
  value.includes('%') ? 'percent' : Number.isFinite(parseFloat(value)) ? 'length' : 'auto';

function howSet(el: Element, property: string, used: string): HowSet {
  if (used === 'auto') return 'auto';
  const map = (el as Element & { computedStyleMap?: () => { get(p: string): unknown } })
    .computedStyleMap;
  if (typeof map === 'function') return kindOfLength(String(map.call(el).get(property)));
  return parsePx(used) === 0 ? 'length' : 'unreadable';
}

/** What the borders and paddings of a box leave to its content. */
function contentOf(style: CSSStyleDeclaration, scale: number, box: Box): Pick<Box, 'x1' | 'x2'> {
  return {
    x1: box.x1 + (parsePx(style.borderLeftWidth) + parsePx(style.paddingLeft)) * scale,
    x2: box.x2 - (parsePx(style.borderRightWidth) + parsePx(style.paddingRight)) * scale,
  };
}

/** The space a layout puts between two children; null when this cannot read it (`calc()`). */
function columnGapOf({ style, scale, content }: Inside): number | null {
  const isTable = style.display === 'table-row' && style.borderCollapse === 'separate';
  const gap = isTable
    ? style.borderSpacing
    : /(flex|grid)$/.test(style.display)
      ? style.columnGap
      : '';
  if (gap === '' || gap === 'normal') return 0;
  const length = parseFloat(gap);
  if (Number.isNaN(length)) return null;
  return gap.endsWith('%') ? (length / 100) * (content.x2 - content.x1) : length * scale;
}

/** How much larger than its styles say `el` is drawn; `around` is the scale of its parent. */
function scaleOf(el: Element, box: Box, around: number): number {
  const width = (el as HTMLElement).offsetWidth;
  if (!width || Math.abs(box.x2 - box.x1 - width * around) <= ROUNDING_PX) return around;
  return (box.x2 - box.x1) / width;
}

/** How far a `transform` moves an element sideways. */
function shiftOf(transform: string): number {
  const [, is3d, values] = /^matrix(3d)?\((.+)\)$/.exec(transform) ?? [];
  return values ? parsePx(values.split(',')[is3d ? 12 : 4]) : 0;
}

/** Coordinates, an offset or a transform of its own moved the element sideways, or stretched it. */
function isMoved(el: Element, style: CSSStyleDeclaration, box: Box, around: number): boolean {
  if (isOutOfFlow(style)) return true;
  if (style.position === 'relative' && (parsePx(style.left) || parsePx(style.right))) return true;
  if (parsePx(style.translate) || Math.abs(shiftOf(style.transform)) > TOUCH_PX) return true;
  const isPlain = [style.transform, style.rotate, style.scale].every((v) => !v || v === 'none');
  if (isPlain) return false;
  const width = (el as HTMLElement).offsetWidth ?? parsePx(style.width);
  return Math.abs(box.x2 - box.x1 - width * around) > ROUNDING_PX;
}

/** Where an element stands: its height, and how wide it is when it is `flat`. */
type OnLine = Pick<Box, 'y1' | 'y2'> & Pick<Mark, 'flat'>;

/**
 * The line of an element. One without a height takes the height of its parent,
 * and `readLine` leaves it out where it is no neighbour of what stands there:
 * an empty block under a row is as wide as the row.
 */
function onLineOf({ el, style }: Inside, outer: Box): OnLine {
  const { x1, x2, y1, y2 } = outer;
  if (y2 > y1) return { y1, y2 };
  const flat = { x1, x2 };
  // A parent that wraps has several lines, and this stands on the one it lies on.
  if (style.flexWrap?.startsWith('wrap'))
    return { y1: y1 - ROUNDING_PX, y2: y2 + ROUNDING_PX, flat };
  const { top, bottom } = el.getBoundingClientRect();
  return { y1: top, y2: bottom, flat };
}

/** Whether two boxes stand on one line. One without a height may lie on the edge of the other. */
function shareLine(a: Pick<Box, 'y1' | 'y2'>, b: Pick<Box, 'y1' | 'y2'>): boolean {
  const isFlat = Math.min(a.y2 - a.y1, b.y2 - b.y1) <= TOUCH_PX;
  return sharedHeight(a, b) > (isFlat ? -TOUCH_PX : TOUCH_PX);
}

/** Boxes that share some height, each group with its height: the lines a parent stacks. */
function stackedLines<T extends Box>(
  boxes: readonly T[]
): Array<{ y1: number; y2: number; items: T[] }> {
  const lines: Array<{ y1: number; y2: number; items: T[] }> = [];
  for (const box of [...boxes].sort((a, b) => a.y1 - b.y1)) {
    const line = lines[lines.length - 1];
    if (line && shareLine(line, box)) {
      line.items.push(box);
      line.y2 = Math.max(line.y2, box.y2);
    } else lines.push({ y1: box.y1, y2: box.y2, items: [box] });
  }
  return lines;
}

/**
 * Read one registered parent (or the page): walk its unregistered descendants
 * and stop at registered ones.
 */
function readScene(
  root: Element,
  registered: ReadonlyMap<Element, ElementDesignData>,
  /** Every ancestor of a registered element. */
  holders: ReadonlySet<Element>,
  paintOf: ReturnType<typeof paintReader>
): Scene {
  const scene: Scene = { things: [], marks: [], frames: [], wrappers: [], moved: new Set() };
  const mark = (
    { y1, y2, flat }: OnLine,
    x1: number,
    x2: number,
    kind: Mark['kind'],
    more: Pick<Mark, 'reason' | 'isPadding'> = {}
  ): void => {
    if (x2 > x1) scene.marks.push({ y1, y2, flat, x1, x2, kind, ...more });
  };

  /** Read the children of `el`. They stand in `inside`, also when `el` itself has no box. */
  function readChildren(el: Element, inside: Inside): void {
    for (const child of renderedChildren(el)) {
      if (child.nodeType === Node.TEXT_NODE) readText(child as Text, inside);
      else if (child.nodeType === Node.ELEMENT_NODE) readElement(child as Element, inside);
    }
  }

  function readText(node: Text, { style, limit, placed }: Inside): void {
    for (const rect of linesOf(node)) {
      if (rect.width <= 0) continue;
      const box = boxOf(rect);
      placed.push(box);
      if (node.data.trim() === '') mark(box, box.x1, box.x2, 'set');
      else if (isHiddenVisibility(style.visibility))
        mark(box, box.x1, box.x2, 'unknown', { reason: 'hidden content' });
      else
        scene.things.push({
          ...shown(box, limit),
          node,
          registered: false,
          isText: true,
        });
    }
  }

  function readElement(el: Element, inside: Inside): void {
    const style = styleOf(el);
    if (!style || style.display === 'none') return;
    if (style.display === 'contents') return readChildren(el, inside);
    const box = boxOf(el.getBoundingClientRect());
    const inFlow = !isOutOfFlow(style);
    if (isMoved(el, style, box, inside.scale)) scene.moved.add(el);
    const scale = scaleOf(el, box, inside.scale);
    const outer = {
      ...box,
      x1: box.x1 - parsePx(style.marginLeft) * scale,
      x2: box.x2 + parsePx(style.marginRight) * scale,
    };
    const onLine = onLineOf(inside, outer);
    const limit = inFlow ? inside.limit : limitAround(el);
    const entry = registered.get(el);
    const paint = entry || holders.has(el) ? undefined : paintOf(el, style);
    const isHidden = entry
      ? !isRendered(entry)
      : paint === 'hidden' || (!paint && parseFloat(style.opacity) === 0);
    if (isHidden || paint === 'closed') {
      if (!inFlow) return;
      const reason = isHidden ? 'hidden content' : 'closed shadow root';
      mark(box, box.x1, box.x2, 'unknown', { reason });
    } else if (entry || (paint && paintsWhole(el, style))) {
      const isInline = style.display === 'inline';
      const padding = parsePx(style.paddingLeft) + parsePx(style.paddingRight);
      const isText = isInline && padding === 0 && !paintsItself(el) && !paintsBox(style);
      // An inline element that wraps has one box per line. One with an entry counts as one.
      for (const b of isInline && !entry ? Array.from(el.getClientRects()).map(boxOf) : [box])
        scene.things.push({
          ...shown(b, limit),
          node: el,
          registered: entry !== undefined,
          isText,
        });
    } else if (paint !== 'nothing') readWrapper(el, style, scale, box, limit);
    else if (!inFlow) return;
    else markEmptyBox(el, style, scale, box, onLine, inside);
    markMargin(el, 'left', style.marginLeft, onLine, outer.x1, box.x1);
    markMargin(el, 'right', style.marginRight, onLine, box.x2, outer.x2);
    if (inFlow) inside.placed.push({ ...outer, floats: style.float !== 'none' });
  }

  /** An unregistered element that is no thing of its own: its spacing counts, then what it holds. */
  function readWrapper(
    el: Element,
    style: CSSStyleDeclaration,
    scale: number,
    box: Box,
    around: Box
  ): void {
    const isPainted = paintsBox(style);
    if (isPainted) scene.frames.push({ ...box, element: el });
    const wrapper = { ...box, element: el, from: scene.things.length, to: 0 };
    scene.wrappers.push(wrapper);
    const content = contentOf(style, scale, box);
    const { x1, x2 } = content;
    const isPadding = !isPainted && Math.abs(x1 - box.x1 - (box.x2 - x2)) <= TOUCH_PX;
    mark(box, box.x1, x1, 'set', { isPadding });
    mark(box, x2, box.x2, 'set', { isPadding });
    // The page cannot say where generated content stands, only that it comes first or last.
    const generated = { reason: 'generated content' };
    if (hasGeneratedContent(el, '::before')) mark(box, x1, x1 + ROUNDING_PX, 'unknown', generated);
    if (hasGeneratedContent(el, '::after')) mark(box, x2 - ROUNDING_PX, x2, 'unknown', generated);
    const limit = limitInside(style, box, around);
    const inside = { el, style, scale, content, limit, placed: [] };
    readChildren(el, inside);
    markRoom(inside, style.display === 'inline' ? undefined : content);
    wrapper.to = scene.things.length;
  }

  /** An element that paints nothing: one that grows, one of a set width, or room left over. */
  function markEmptyBox(
    el: Element,
    style: CSSStyleDeclaration,
    scale: number,
    { x1, x2 }: Box,
    line: OnLine,
    inside: Inside
  ): void {
    // An empty cell leaves its track free, whatever its width.
    if (/(grid|table-row)$/.test(inside.style.display)) return mark(line, x1, x2, 'rest');
    const inRow = isRowFlex(inside.style);
    const basis = inRow ? kindOfLength(style.flexBasis) : 'auto';
    const width = basis === 'auto' ? howSet(el, 'width', style.width) : basis;
    const isWide = (length: number): boolean => Math.abs(length * scale - (x2 - x1)) <= ROUNDING_PX;
    if ((inRow && parseFloat(style.flexGrow) > 0) || width === 'percent')
      // Also when no room is left for it: its place is between two groups.
      mark(line, x1, Math.max(x2, x1 + TOUCH_PX), 'flexible');
    else if (width === 'length' || isWide(parsePx(style.minWidth))) mark(line, x1, x2, 'set');
    else if (width === 'unreadable')
      mark(line, x1, x2, 'unknown', { reason: 'width not readable' });
    else if (!inRow) mark(line, x1, x2, 'rest');
    else if (isWide(parsePx(style.paddingLeft) + parsePx(style.paddingRight)))
      mark(line, x1, x2, 'set');
  }

  /** A margin from `x1` to `x2`; `used` is its length in the layout. */
  function markMargin(
    el: Element,
    side: 'left' | 'right',
    used: string,
    line: OnLine,
    x1: number,
    x2: number
  ): void {
    if (x2 <= x1) return;
    const how = howSet(el, `margin-${side}`, used);
    if (how === 'unreadable') mark(line, x1, x2, 'unknown', { reason: 'margin not readable' });
    else mark(line, x1, x2, how === 'length' ? 'set' : 'flexible');
  }

  /** Mark what a layout puts between its children, and the room beside them up to `edges`. */
  function markRoom(inside: Inside, edges?: Pick<Box, 'x1' | 'x2'>): void {
    const { style, placed } = inside;
    const gap = columnGapOf(inside);
    const spreads =
      style.display.endsWith('grid') ||
      (style.display.endsWith('flex') && style.justifyContent.startsWith('space-'));
    if (gap === 0 && !spreads && !edges && !placed.some((p) => p.floats)) return;
    for (const line of stackedLines(placed)) {
      const items = line.items.sort((a, b) => a.x1 - b.x1);
      const hasLeft = new Set<Box>();
      items.forEach((a, i) => {
        const b = items.slice(i + 1).find((n) => n.x1 >= a.x2 - TOUCH_PX && shareLine(a, n));
        if (b) {
          hasLeft.add(b);
          const end = Math.min(a.x2 + (gap ?? 0), b.x1);
          mark(line, a.x2, end, 'set');
          if (gap === null) mark(line, end, b.x1, 'unknown', { reason: 'gap not readable' });
          else if (spreads || a.floats || b.floats) mark(line, end, b.x1, 'rest');
        } else if (edges) mark(line, a.x2, edges.x2, 'rest');
        if (edges && !hasLeft.has(a)) mark(line, edges.x1, a.x1, 'rest');
      });
    }
  }

  const style = styleOf(root);
  if (!style) return scene;
  const box = boxOf(root.getBoundingClientRect());
  const scale = scaleOf(root, box, 1);
  const inside: Inside = {
    el: root,
    style,
    scale,
    content: contentOf(style, scale, box),
    limit: limitInside(style, box, limitAround(root)),
    placed: [],
  };
  readChildren(root, inside);
  markRoom(inside);
  return scene;
}

/** The height a row's items share, or all of it when they share none. */
function bandOf(row: SiblingRow): Pick<Box, 'y1' | 'y2'> {
  const tops = row.items.map((i) => i.rect.y);
  const bottoms = row.items.map((i) => i.rect.y + i.rect.height);
  const shared = { y1: Math.max(...tops), y2: Math.min(...bottoms) };
  return shared.y2 - shared.y1 >= 1 ? shared : { y1: Math.min(...tops), y2: Math.max(...bottoms) };
}

/** The nearest element with a box that both nodes sit in. */
function commonContainer(a: Node, b: Node): Element {
  const around = ancestorsOf([a as Element]);
  let n = composedParent(b as Element);
  while (n && !(around.has(n) && styleOf(n)?.display !== 'contents')) n = composedParent(n);
  return n ?? document.body;
}

/** Whether `container` sets its content as a line of text, not as items of their own. */
const isLineOfText = (container: Element): boolean =>
  !/(flex|grid|table-row)$/.test(styleOf(container)?.display ?? '');

/** Something on the line: things that overlap, and pieces of one text, are one. */
interface LineBox extends Box {
  nodes: Node[];
  /** The things at its left and right edge. */
  first: Thing;
  last: Thing;
}

function joinThings(things: readonly Thing[]): LineBox[] {
  const boxes: LineBox[] = [];
  for (const t of [...things].sort((a, b) => a.x1 - b.x1 || a.x2 - b.x2)) {
    const box = boxes[boxes.length - 1];
    const distance = box ? t.x1 - box.x2 : Infinity;
    // A space belongs to the text it ends or begins, so a text touches what stands beside it.
    const isOneText = (): boolean =>
      distance <= TOUCH_PX &&
      (box.last.isText || t.isText) &&
      isLineOfText(commonContainer(box.last.node, t.node));
    if (distance >= -TOUCH_PX && !isOneText()) {
      boxes.push({ x1: t.x1, x2: t.x2, y1: t.y1, y2: t.y2, nodes: [t.node], first: t, last: t });
      continue;
    }
    box.nodes.push(t.node);
    if (t.x2 > box.x2) {
      box.x2 = t.x2;
      box.last = t;
    }
  }
  return boxes;
}

/** How much of `space` the marks leave unexplained. */
function unexplained(space: Pick<Box, 'x1' | 'x2'>, marks: readonly Mark[]): number {
  let length = 0;
  let end = space.x1;
  for (const m of [...marks].sort((a, b) => a.x1 - b.x1)) {
    length += Math.max(0, Math.min(m.x1, space.x2) - end);
    end = Math.max(end, m.x2);
  }
  return length + Math.max(0, space.x2 - end);
}

/** What made a space, from the marks in it. */
function whatMade(
  space: Pick<Box, 'x1' | 'x2'>,
  marks: readonly Mark[]
): Pick<QualityRowSpace, 'kind' | 'reason'> {
  const unknown = marks.find((m) => m.kind === 'unknown');
  if (unknown) return { kind: 'unknown', reason: unknown.reason };
  if (marks.some((m) => m.kind === 'flexible')) return { kind: 'free' };
  const set = marks.filter((m) => m.kind === 'set');
  if (unexplained(space, set) <= ROUNDING_PX) return { kind: 'gap' };
  if (unexplained(space, marks) <= ROUNDING_PX) return { kind: 'free' };
  return { kind: 'unknown', reason: 'other' };
}

/** The node, or a wrapper of it inside `container`, does not stand where the layout puts it. */
function isMovedInside(node: Node, container: Element, moved: ReadonlySet<Element>): boolean {
  let el =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : composedParent(node as Element);
  while (el && el !== container && !moved.has(el)) el = composedParent(el);
  return el !== null && el !== container;
}

/** It paints a box, so one sees where it ends. */
function endsInBox({ node }: Thing): boolean {
  const style = node.nodeType === Node.ELEMENT_NODE ? styleOf(node as Element) : undefined;
  return style !== undefined && paintsBox(style);
}

/** Whether `node` stands inside `container`, across shadow roots. */
function isInside(node: Node, container: Element): boolean {
  let n = composedParent(node as Element);
  while (n && n !== container) n = composedParent(n);
  return n !== null;
}

/** The space between two neighbours on a line. `frames` and `marks` are those on the line. */
function readSpace(
  left: LineBox,
  right: LineBox,
  scene: Scene,
  frames: Scene['frames'],
  marks: readonly Mark[]
): Omit<QualityRowSpace, 'container'> & { container: Element } {
  const holds = (f: { element: Element }, b: LineBox): boolean =>
    b.nodes.every((n) => isInside(n, f.element));
  // A painted wrapper ends where its paint ends, not where its content does.
  const before = frames.filter((f) => holds(f, left) && !holds(f, right));
  const after = frames.filter((f) => holds(f, right) && !holds(f, left));
  const space = {
    x1: Math.max(left.x2, ...before.map((f) => f.x2)),
    x2: Math.min(right.x1, ...after.map((f) => f.x1)),
  };
  const width = Math.max(0, space.x2 - space.x1);
  const ends = [left.last.node, right.first.node];
  const container = commonContainer(ends[0], ends[1]);
  if (ends.some((node) => isMovedInside(node, container, scene.moved)))
    return { kind: 'unknown', reason: 'placed by coordinates', width, container };

  const inside = marks.filter((m) => sharedWidth(space, m) > TOUCH_PX / 2);
  const paddings = inside.filter((m) => m.isPadding).map((m) => sharedWidth(space, m));
  return {
    ...whatMade(space, inside),
    width,
    ...(paddings.length > 0 ? { paddings } : {}),
    ...(width <= TOUCH_PX &&
    (before.length > 0 || endsInBox(left.last)) &&
    (after.length > 0 || endsInBox(right.first))
      ? { isJoint: true }
      : {}),
    container,
  };
}

/** Read the line of one row. Null when a row element was not reached (another tree). */
function readLine(
  row: SiblingRow,
  nodes: readonly (Element | undefined)[],
  scene: Scene,
  numberOf: (container: Element) => number
): QualityRowLine | null {
  const band = bandOf(row);
  const bandHeight = band.y2 - band.y1;
  /** The middle of the lower of the two lies within the height of the other. */
  const standsOn = (b: Box): boolean =>
    sharedHeight(band, b) > Math.min(bandHeight, b.y2 - b.y1) / 2 - 0.01;
  const own = new Set<Node | undefined>(nodes);
  const onLine = scene.things.map(standsOn);
  const things = [
    ...scene.things.filter((_, i) => onLine[i]),
    ...stacksOn(scene, standsOn, onLine),
  ];
  const items = things.filter((t) => own.has(t.node));
  // Something painted over an item (a dot on its corner, a backdrop) is not between two.
  const boxes = joinThings(
    things.filter((t) => own.has(t.node) || !items.some((i) => sharedWidth(i, t) > ROUNDING_PX))
  );
  const at = nodes.map((n) => boxes.findIndex((b) => n !== undefined && b.nodes.includes(n)));
  if (at.includes(-1)) return null;

  const frames = scene.frames.filter(standsOn);
  const isBeside = (flat: Pick<Box, 'x1' | 'x2'>): boolean =>
    boxes.every((b) => sharedWidth(b, flat) <= ROUNDING_PX);
  const marks = scene.marks.filter(
    (m) => sharedHeight(band, m) > 0 && (!m.flat || isBeside(m.flat))
  );
  return {
    elementIds: row.items.map((i) => i.elementId),
    at,
    things: boxes.map(({ x1, x2 }) => ({ x1, x2 })),
    spaces: boxes.slice(1).map((right, i) => {
      const { container, ...space } = readSpace(boxes[i], right, scene, frames, marks);
      return { ...space, container: numberOf(container) };
    }),
  };
}

/**
 * Wrappers whose content stands above and below the line, none of it on the
 * line: a title over its subtitle beside a badge. Each counts as one thing.
 */
function stacksOn(
  scene: Scene,
  standsOn: (b: Box) => boolean,
  onLine: readonly boolean[]
): Thing[] {
  const stacks: Thing[] = [];
  for (const wrapper of scene.wrappers) {
    const { from, to, y1, y2 } = wrapper;
    if (from === to || !standsOn(wrapper) || onLine.slice(from, to).includes(true)) continue;
    const inside = scene.things.slice(from, to);
    stacks.push({
      x1: inside.reduce((x, t) => Math.min(x, t.x1), Infinity),
      x2: inside.reduce((x, t) => Math.max(x, t.x2), -Infinity),
      y1,
      y2,
      node: wrapper.element,
      registered: false,
      isText: false,
    });
  }
  return stacks;
}

/**
 * The line of every row of two or more registered siblings. `data` is what the
 * metrics read, with structure; `elementOf` has the DOM node of each.
 */
export function collectRowLines(
  data: readonly ElementDesignData[],
  elementOf: ReadonlyMap<string, Element>
): QualityRowLine[] {
  const registered = new Map<Element, ElementDesignData>();
  for (const d of data) {
    const el = elementOf.get(d.elementId);
    if (el) registered.set(el, d);
  }
  const holders = ancestorsOf(registered.keys());
  const paintOf = paintReader();

  const numbers = new Map<Element, number>();
  const numberOf = (container: Element): number => {
    if (!numbers.has(container)) numbers.set(container, numbers.size);
    return numbers.get(container) ?? 0;
  };
  /** The element a row stands in. One without a box (`display: contents`) lends its parent's. */
  const sceneRoot = (parentId: string): Element => {
    let root: Element | null = elementOf.get(parentId) ?? document.body;
    while (root && styleOf(root)?.display === 'contents') root = composedParent(root);
    return root ?? document.body;
  };
  const scenes = new Map<string, Scene>();
  const lines: QualityRowLine[] = [];
  for (const row of siblingRows(data.filter(isRendered), true)) {
    if (row.items.length < 2) continue;
    let scene = scenes.get(row.parentId);
    if (!scene) {
      scene = readScene(sceneRoot(row.parentId), registered, holders, paintOf);
      scenes.set(row.parentId, scene);
    }
    const nodes = row.items.map((i) => elementOf.get(i.elementId));
    const line = readLine(row, nodes, scene, numberOf);
    if (line) lines.push(line);
  }
  return lines;
}

const MARGINS: ReadonlyArray<readonly [QualityMargin, string]> = [
  ['marginTop', 'margin-top'],
  ['marginRight', 'margin-right'],
  ['marginBottom', 'margin-bottom'],
  ['marginLeft', 'margin-left'],
];

/** Which non-zero margins the layout made (`auto`), and of how many this browser cannot say. */
export function collectAutoMargins(
  data: readonly ElementDesignData[],
  elementOf: ReadonlyMap<string, Element>
): Required<Pick<QualityPageData, 'autoMargins' | 'marginsNotReadable'>> {
  const autoMargins = new Map<string, QualityMargin[]>();
  let marginsNotReadable = 0;
  for (const { elementId, styles } of data) {
    const el = elementOf.get(elementId);
    if (!el) continue;
    const auto: QualityMargin[] = [];
    for (const [name, property] of MARGINS) {
      const used = styles[name] ?? '';
      if (used !== 'auto' && parsePx(used) === 0) continue;
      const how = howSet(el, property, used);
      if (how === 'auto') auto.push(name);
      else if (how === 'unreadable') marginsNotReadable++;
    }
    if (auto.length > 0) autoMargins.set(elementId, auto);
  }
  return { autoMargins, marginsNotReadable };
}
