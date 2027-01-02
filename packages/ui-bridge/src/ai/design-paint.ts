/**
 * What the page paints, read in the page for the quality metrics
 * (`/design/evaluate` only): whether an element paints something, and the
 * boxes of what counts as content (`collectPaintBoxes`).
 *
 * The metrics see registered elements. A page paints more than those, so an
 * area metric that reads only entries calls a full page empty.
 */

import { pageScrollContainer } from '../control/page-scroll-container';
import { clipBoxOf, type ClipRect } from '../core/clip-box';
import { composedParent } from '../core/composed-tree';
import { isHiddenVisibility, withVisibilityPass } from '../core/element-state';
import { INTERACTIVE_ROLES, matchesNonRoleOrRole } from '../core/interactive';
import type { ElementDesignData } from '../core/types';
import { isVisibleColor, parseColor } from '../specs/color-utils';
import { isCovered } from '../specs/quality/coverage';
import { contains, CONTAINS_TOLERANCE, renderedLeaves, type Rect } from '../specs/quality/geometry';
import { isMainPane } from '../specs/quality/overflow';
import { parsePx, readShadow } from '../specs/quality/surface-edge';
import type { QualityPageData, QualityPaintBox } from '../specs/quality-types';
import { isFilled, paintsItself } from './design-cover';
import {
  isMainLandmark,
  isTextBearing,
  renderVerdict,
  VISUALLY_HIDDEN_MAX_PX,
} from './design-structure';

export const styleOf = (el: Element): CSSStyleDeclaration | undefined =>
  el.ownerDocument?.defaultView?.getComputedStyle(el);

export const isOutOfFlow = (style: CSSStyleDeclaration): boolean =>
  style.position === 'absolute' || style.position === 'fixed';

const isShownText = (node: Node): boolean =>
  node.nodeType === Node.TEXT_NODE && (node as Text).data.trim() !== '';

/**
 * An element's children as they render: its open shadow tree, a slot's nodes,
 * else its own. The browser skips what a closed `<details>` holds beside its
 * summary, and all that `content-visibility: hidden` holds.
 */
export function renderedChildren(el: Element): Node[] {
  if (styleOf(el)?.contentVisibility === 'hidden') return [];
  if (el.localName === 'details' && !(el as HTMLDetailsElement).open) {
    const summary = Array.from(el.children).find((child) => child.localName === 'summary');
    return summary ? [summary] : [];
  }
  if (el.shadowRoot) return Array.from(el.shadowRoot.childNodes);
  const slotted =
    el.localName === 'slot' ? (el as HTMLSlotElement).assignedNodes({ flatten: true }) : [];
  return slotted.length > 0 ? slotted : Array.from(el.childNodes);
}

/** The box of each line of a text; none in a DOM without text geometry (jsdom). */
export function linesOf(text: Text): DOMRect[] {
  const range = text.ownerDocument.createRange();
  range.selectNodeContents(text);
  return typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()) : [];
}

/** The element paints a box of its own: a background, a border on any side, or a shadow. */
export function paintsBox(style: CSSStyleDeclaration): boolean {
  if (isFilled(style)) return true;
  for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
    if (parsePx(style[`border${side}Width`]) <= 0) continue;
    if (isVisibleColor(parseColor(style[`border${side}Color`]))) return true;
  }
  return readShadow(style) === 'visible';
}

/** The element has a `::before` or `::after` that stands in the flow and paints something. */
export function hasGeneratedContent(el: Element, which: '::before' | '::after'): boolean {
  const style = el.ownerDocument?.defaultView?.getComputedStyle(el, which);
  if (!style || !style.content || style.content === 'none' || style.content === 'normal')
    return false;
  if (style.display === 'none' || isOutOfFlow(style) || isHiddenVisibility(style.visibility))
    return false;
  return !/^(""|'')$/.test(style.content) || paintsBox(style);
}

const hasGeneratedPart = (el: Element): boolean =>
  hasGeneratedContent(el, '::before') || hasGeneratedContent(el, '::after');

/** Whether the element paints as a whole, whatever it contains: an image, a box, a font icon. */
export function paintsWhole(el: Element, style: CSSStyleDeclaration): boolean {
  return paintsItself(el) || paintsBox(style) || hasGeneratedPart(el);
}

type Paint = 'painted' | 'hidden' | 'closed' | 'nothing';
type ReadPaint = (el: Element, style: CSSStyleDeclaration) => Paint;

/** Nothing of the element shows. A closed shadow root may show something. */
const isBlank = (paint: Paint): boolean => paint === 'nothing' || paint === 'hidden';

/**
 * Says what an unregistered element without registered descendants paints. It
 * remembers the answers: who reads a nest of wrappers asks at every level.
 */
export function paintReader(): ReadPaint {
  const known = new Map<Element, Paint>();
  const paintOf: ReadPaint = (el, style) => {
    const paint = known.get(el) ?? readPaint(el, style, paintOf);
    known.set(el, paint);
    return paint;
  };
  return paintOf;
}

function readPaint(el: Element, style: CSSStyleDeclaration, paintOf: ReadPaint): Paint {
  if (style.display === 'none') return 'nothing';
  const { width, height } = el.getBoundingClientRect();
  const hasBox = width > 0 && height > 0;
  // Text for a screen reader only takes no room and paints nothing.
  if (isOutOfFlow(style) && (width <= VISUALLY_HIDDEN_MAX_PX || height <= VISUALLY_HIDDEN_MAX_PX))
    return 'nothing';
  const shown: Paint =
    isHiddenVisibility(style.visibility) || parseFloat(style.opacity) === 0 ? 'hidden' : 'painted';
  if (paintsItself(el)) return hasBox ? shown : 'nothing';
  if (hasBox && paintsBox(style)) return shown;
  if (hasGeneratedPart(el)) return shown;
  const children = renderedChildren(el);
  let paint: Paint = 'nothing';
  for (const child of children) {
    let inner: Paint = 'nothing';
    if (isShownText(child)) inner = shown;
    else if (child.nodeType === Node.ELEMENT_NODE) {
      const childStyle = styleOf(child as Element);
      if (childStyle) inner = paintOf(child as Element, childStyle);
      // A faded element fades what it holds.
      if (inner === 'painted' && parseFloat(style.opacity) === 0) inner = 'hidden';
    }
    if (inner === 'painted') return 'painted';
    if (inner !== 'nothing') paint = inner;
  }
  return paint === 'nothing' && hasBox && mayBeClosed(el) ? 'closed' : paint;
}

/** What a person writes in, whatever element it is made of. */
const isEditor = (el: Element): boolean =>
  el.matches('[contenteditable]:not([contenteditable="false"]), [role="textbox"]');

/** A custom element that holds nothing: its shadow root, if it has one, is closed. */
const mayBeClosed = (el: Element): boolean =>
  el.localName.includes('-') &&
  !el.shadowRoot &&
  !Array.from(el.childNodes).some((n) => n.nodeType === Node.ELEMENT_NODE || isShownText(n));

/** Every ancestor of the given elements, across shadow roots. */
export function ancestorsOf(elements: Iterable<Element>): Set<Element> {
  const holders = new Set<Element>();
  for (const el of elements)
    for (let p = composedParent(el); p && !holders.has(p); p = composedParent(p)) holders.add(p);
  return holders;
}

/** How far an element can paint. Its ancestors cut off what overflows them. */
interface Reach {
  /** As things are scrolled now. */
  now: ClipRect;
  /**
   * However they are scrolled: what a scroller hides can be scrolled to, so
   * neither it nor anything around it cuts that off.
   */
  ever: ClipRect;
}

const OPEN: ClipRect = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };

export function reachOf(el: Element): Reach {
  const { box: now, clippers } = clipBoxOf(el);
  const ever = { ...OPEN };
  let isCutX = true;
  let isCutY = true;
  for (const { box, scrollsX, scrollsY } of clippers) {
    isCutX &&= !scrollsX;
    isCutY &&= !scrollsY;
    if (isCutX) {
      ever.left = Math.max(ever.left, box.left);
      ever.right = Math.min(ever.right, box.right);
    }
    if (isCutY) {
      ever.top = Math.max(ever.top, box.top);
      ever.bottom = Math.min(ever.bottom, box.bottom);
    }
  }
  return { now: now ?? OPEN, ever };
}

/** Something that shows in the element meets the test. */
const shows = (el: Element, paintOf: ReadPaint, test: (node: Node) => boolean): boolean =>
  renderedChildren(el).some((child) => {
    if (child.nodeType !== Node.ELEMENT_NODE) return test(child);
    const style = styleOf(child as Element);
    return (
      style !== undefined &&
      paintOf(child as Element, style) === 'painted' &&
      (test(child) || shows(child as Element, paintOf, test))
    );
  });

const CONTROL_TAGS = 'a[href], button, summary, input, select, textarea';

const isControl = (node: Node): boolean =>
  node.nodeType === Node.ELEMENT_NODE &&
  matchesNonRoleOrRole(node as Element, CONTROL_TAGS, INTERACTIVE_ROLES);

/**
 * All words in the element stand in the lines of one block, and so does each
 * control in it. The words of a control are not the element's.
 */
function isOneText(el: Element, paintOf: ReadPaint): boolean {
  let block: Element | undefined;
  let hasWords = false;
  const standsIn = (other: Element): boolean => (block ??= other) === other;
  const readWords = (around: Element): boolean => {
    hasWords = true;
    return standsIn(around);
  };
  /** What `inner` holds stands in the lines of `around`, or in a block of its own. */
  const isAlone = (inner: Element, around: Element): boolean =>
    renderedChildren(inner).every((node) => {
      if (isShownText(node)) return readWords(around);
      if (node.nodeType !== Node.ELEMENT_NODE) return true;
      const child = node as Element;
      const style = styleOf(child);
      if (!style || paintOf(child, style) !== 'painted') return true;
      const isInLine = /^(inline|contents|ruby|math)/.test(style.display);
      if (isControl(child)) return isInLine && standsIn(around);
      if (!isInLine) return isAlone(child, child);
      if (style.display === 'inline' || style.display === 'contents') return isAlone(child, around);
      // An `inline-block` or the like stands in the line as one, whatever it holds.
      return !shows(child, paintOf, isShownText) || readWords(around);
    });
  return isAlone(el, el) && hasWords;
}

/**
 * A reader takes the element as one thing, whatever elements it is made of: a
 * control that shows a text or a box of its own, unless another control stands
 * in it, and a text with all that stands in its lines. An icon button without a
 * box shows its icon, and a link stretched over a card shows nothing.
 */
function isOneThing(el: Element, style: CSSStyleDeclaration, paintOf: ReadPaint): boolean {
  if (isControl(el) && !shows(el, paintOf, isControl))
    return paintsBox(style) || shows(el, paintOf, isShownText);
  const isText = isTextBearing(el) || renderedChildren(el).some(isShownText);
  return isText && isOneText(el, paintOf);
}

/** Says how far an element can paint, and remembers it for the parent. */
function reachReader(): (el: Element, style: CSSStyleDeclaration) => Reach {
  const known = new Map<Element | null, Reach>();
  return (el, style) => {
    // Coordinates may take it out of a parent that cuts off its other children.
    if (isOutOfFlow(style)) return reachOf(el);
    const parent = composedParent(el);
    const reach = known.get(parent) ?? reachOf(el);
    known.set(parent, reach);
    return reach;
  };
}

const isSameRect = (a: Rect, b: Rect): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** What is left of `rect` inside a region; null when nothing is. */
function within(rect: Rect, region: ClipRect): Rect | null {
  const x = Math.max(rect.x, region.left);
  const y = Math.max(rect.y, region.top);
  const width = Math.min(rect.x + rect.width, region.right) - x;
  const height = Math.min(rect.y + rect.height, region.bottom) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** What shows of `rect` in the region, when that is not all of it. */
function cutTo(rect: Rect, region: ClipRect): Pick<QualityPaintBox, 'inView'> {
  const isWhole =
    rect.x >= region.left &&
    rect.y >= region.top &&
    rect.x + rect.width <= region.right &&
    rect.y + rect.height <= region.bottom;
  return isWhole ? {} : { inView: within(rect, region) };
}

type InView = NonNullable<QualityPageData['inView']>;

/** What shows of the registered leaves, for a request that names them (`QualityPageData.inView`). */
export function collectInView(
  data: readonly ElementDesignData[],
  elementOf: ReadonlyMap<string, Element>
): InView {
  const reach = reachReader();
  const paintOf = paintReader();
  const shown = new Map<string, Rect | null>();
  for (const { elementId, rect } of renderedLeaves(data)) {
    const el = elementOf.get(elementId);
    const style = el && styleOf(el);
    if (!el || !style) continue;
    const { inView } = isBlank(paintOf(el, style))
      ? { inView: null }
      : cutTo(rect, reach(el, style).now);
    if (inView !== undefined) shown.set(elementId, inView);
  }
  return shown;
}

/** As large as the main pane of a page. */
const isAsLargeAsPane = (shown: Rect | null): boolean =>
  isMainPane(
    {
      landmark: false,
      holdsGrid: false,
      clientWidth: shown?.width ?? 0,
      clientHeight: shown?.height ?? 0,
    },
    innerWidth,
    innerHeight
  );

/** A painted thing, and how much of it shows. */
type Shown = Pick<QualityPaintBox, 'rect' | 'inView' | 'occludedPct'>;

/** Where a thing shows, or its place when a scroller hides all of it. */
const placeOf = ({ rect, inView }: Shown): Rect => inView ?? rect;

/** The blank boxes that nothing else stands on. */
function withoutSurfaces(blanks: QualityPaintBox[], content: readonly Shown[]): QualityPaintBox[] {
  const byLeft = (a: Shown, b: Shown): number => placeOf(a).x - placeOf(b).x;
  // From left to right: what stands on a box begins within its width.
  const things = [...content, ...blanks].sort(byLeft);
  let first = 0;
  return blanks.sort(byLeft).filter((blank) => {
    const place = placeOf(blank);
    // What the box lies over does not stand on it, nor what a scroller beside it hides.
    const isApart = (thing: Shown): boolean =>
      (isCovered(thing) && !isCovered(blank)) ||
      (thing.inView === null) !== (blank.inView === null);
    while (placeOf(things[first]).x < place.x - CONTAINS_TOLERANCE) first++;
    for (let i = first; i < things.length; i++) {
      const other = placeOf(things[i]);
      if (other.x > place.x + place.width) break;
      if (contains(place, other) && !contains(other, place) && !isApart(things[i])) return false;
    }
    return true;
  });
}

/**
 * What the page shows, as boxes. What counts is read from the page alone, so a
 * score cannot move because something gained or lost its entry:
 *
 * - an image, a field, or an element with a closed shadow root, which nobody
 *   can read;
 * - a control, or a text with what stands in its lines (`isOneThing`), and by
 *   itself what stands out of its box;
 * - words beside a block, line by line: they have no element of their own;
 * - a painted box with nothing painted in it, unless other content stands on
 *   it. Then it is the surface under that content, as a container is. An empty
 *   table cell with no more than its lines is no such box.
 *
 * What is as large as the main pane of a page is ground to stand on. A control
 * or a text of that size counts by what it holds. A blank box does not count,
 * nor does a custom element nobody can read: it may be an app that did not
 * start. An empty editor counts, as a field does.
 * An image is such a surface only when it fills the window. `panes` says how many
 * things left out for their size one can see now.
 *
 * Boxes of registered elements say so (`elementId`), with the verdict their
 * structure has. The others get theirs by the same rule (`renderVerdict`).
 */
export function collectPaintBoxes(
  data: readonly ElementDesignData[],
  elementOf: ReadonlyMap<string, Element>
): Required<Pick<QualityPageData, 'paintBoxes' | 'panes'>> {
  const entries = new Map<Element, ElementDesignData>();
  for (const d of data) {
    const el = elementOf.get(d.elementId);
    if (el) entries.set(el, d);
  }
  const holders = ancestorsOf(entries.keys());
  const paintOf = paintReader();
  const reach = reachReader();
  const content: QualityPaintBox[] = [];
  /** Painted boxes with nothing painted inside, and images that fill the window. */
  const blanks: QualityPaintBox[] = [];
  /** Left out for their size: those of which the content counts, and those without any. */
  const panes: QualityPaintBox[] = [];
  const blankPanes: QualityPaintBox[] = [];
  // The window without the scroll bars of the page.
  const { clientWidth, clientHeight } = pageScrollContainer();
  const view = new DOMRect(0, 0, clientWidth, clientHeight);

  /** Add the box of an element, or of lines of text in it. Returns whether any can show. */
  function add(
    to: QualityPaintBox[],
    el: Element,
    parentId: string | undefined,
    lines?: DOMRect[]
  ): boolean {
    const style = styleOf(el);
    const entry = entries.get(el);
    const { visible, occludedPct } = entry?.structure ?? renderVerdict(el as HTMLElement, style);
    if (!style || !visible) return false;
    const elementId = lines ? undefined : entry?.elementId;
    const box = el.getBoundingClientRect();
    const { now, ever } = reach(el, style);
    const before = to.length;
    for (const line of lines ?? [box]) {
      const own = within(line, box);
      const rect = own && within(own, ever);
      if (rect) to.push({ elementId, rect, ...cutTo(rect, now), parentId, occludedPct });
    }
    return to.length > before;
  }

  /**
   * Read what stands out of `whole`, the box of an element that counts as one:
   * a picture is higher than the line of its link, and a hint hangs beside it.
   */
  function readOutside(el: Element, whole: Rect, parentId: string | undefined): void {
    const isIn = (rect: Rect | null): boolean => rect === null || contains(whole, rect);
    for (const child of renderedChildren(el)) {
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const part = child as Element;
      const style = styleOf(part);
      if (!style || isBlank(paintOf(part, style))) continue;
      const isImage = paintsItself(part);
      const box = part.getBoundingClientRect();
      // Inline letters belong to the text, also when they are higher than its line.
      const isPart =
        (!isImage && /^(inline|contents)$/.test(style.display)) ||
        isIn(box) ||
        isIn(within(box, reach(part, style).ever));
      if (!isPart) read(part, part, parentId);
      else if (!isImage) readOutside(part, whole, parentId);
    }
  }

  /**
   * Read `el` and what it holds; `around` is the nearest element with a box
   * around it. Returns whether any of it is painted.
   */
  function read(el: Element, around: Element, parentId?: string): boolean {
    const style = styleOf(el);
    if (!style || style.display === 'none' || parseFloat(style.opacity) === 0) return false;
    const hasBox = style.display !== 'contents';
    const isClosed = mayBeClosed(el) && paintOf(el, style) === 'closed';
    const isImage = paintsItself(el);
    const isOne = isImage || isClosed || isOneThing(el, style, paintOf);
    const isGround = (): boolean => {
      const shown = within(el.getBoundingClientRect(), reach(el, style).now);
      if (isImage) return shown !== null && contains(shown, view);
      return isMainLandmark(el) || isAsLargeAsPane(shown);
    };
    const inside = entries.get(el)?.elementId ?? parentId;
    if (isOne && !isGround() && add(content, el, parentId)) {
      const box = content[content.length - 1];
      const inBox =
        isControl(el) && entries.has(el) && holders.has(el) ? contentOf(el, inside) : undefined;
      const before = [content.length, blanks.length];
      if (!isImage) readOutside(el, el.getBoundingClientRect(), inside);
      const outside = [...content.slice(before[0]), ...blanks.slice(before[1])];
      if (inBox) box.holds = inBox.filter((b) => !outside.some((o) => isSameRect(o.rect, b.rect)));
      return true;
    }

    const isPainted = !isImage && readChildren(el, hasBox ? el : around, inside);
    if (isPainted && isOne) add(panes, el, parentId);
    if (isPainted || el === document.body) return isPainted;
    const isBlankBox =
      style.display === 'table-cell'
        ? isFilled(style) || hasGeneratedPart(el)
        : paintsWhole(el, style);
    const isPane = !isImage && !isEditor(el) && (isBlankBox || isClosed) && isGround();
    if (isPane) add(blankPanes, el, parentId);
    return (isImage || (isBlankBox && !isPane)) && add(blanks, el, parentId);
  }

  function readChildren(el: Element, around: Element, parentId: string | undefined): boolean {
    let isPainted = false;
    for (const child of renderedChildren(el)) {
      if (child.nodeType === Node.ELEMENT_NODE)
        isPainted = read(child as Element, around, parentId) || isPainted;
      else if (isShownText(child))
        isPainted = add(content, around, parentId, linesOf(child as Text)) || isPainted;
    }
    return isPainted;
  }

  /** What stands in an element that counts as one, apart from the content of the page. */
  function contentOf(el: Element, parentId: string | undefined): QualityPaintBox[] {
    const [contentBefore, blanksBefore] = [content.length, blanks.length];
    readChildren(el, el, parentId);
    const inside = content.splice(contentBefore);
    return [...inside, ...withoutSurfaces(blanks.splice(blanksBefore), inside)];
  }

  withVisibilityPass(() => read(document.body, document.body));
  return {
    paintBoxes: [...content, ...withoutSurfaces(blanks, content)],
    // One with other content on it is the surface under that, and no empty space.
    panes: [...panes, ...withoutSurfaces(blankPanes, content)].filter(
      ({ rect, inView = rect, occludedPct }) =>
        !isCovered({ occludedPct }) && isAsLargeAsPane(inView && within(inView, view))
    ).length,
  };
}
