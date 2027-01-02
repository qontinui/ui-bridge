/**
 * How much of an element is painted over (`occludedPct` in the structure).
 *
 * The canonical verdict (`readElementVisibility`) counts each point where a
 * click would reach something else. That may paint nothing (a link stretched
 * over a card), or be the host of the shadow tree the element stands in. And a
 * click never reaches an element that takes none, covered or not.
 */

import { clipBoxOf, establishesContainingBlock } from '../core/clip-box';
import {
  composedAncestry,
  composedParent,
  effectiveOpacity,
  inTopLayer,
  shadowRootOf,
} from '../core/composed-tree';
import { visibilityPassOpacityMemo } from '../core/element-state';
import { hasBackgroundImage } from '../core/page-canvas';
import { sampleHitPoints } from '../core/reachability';
import { isVisibleColor, parseColor } from '../specs/color-utils';

const PAINTS_ITSELF = new Set(
  'img svg canvas video audio iframe object embed input select textarea progress meter hr'.split(
    ' '
  )
);

/** An element that paints something whatever it contains: an image, a field. */
export const paintsItself = (el: Element): boolean => PAINTS_ITSELF.has(el.localName);

/** The element fills its box with a colour or an image. */
export const isFilled = (style: CSSStyleDeclaration): boolean =>
  isVisibleColor(parseColor(style.backgroundColor)) || hasBackgroundImage(style.backgroundImage);

/** It changes what is under it, by a fill of its own or by a filter (a blurred ground). */
const veils = (style: CSSStyleDeclaration): boolean =>
  isFilled(style) || (style.backdropFilter || 'none') !== 'none';

const styleOf = (el: Element, part?: string): CSSStyleDeclaration =>
  (el.ownerDocument.defaultView ?? window).getComputedStyle(el, part);

/** The pixels of a length, which may be a share of `whole`; 0 for a word such as `auto`. */
const px = (length = '', whole = 0): number =>
  (parseFloat(length) || 0) * (length.endsWith('%') ? whole / 100 : 1);

/**
 * Where a `::before` or `::after` stands. The browser gives its style with the
 * used lengths, but no box. One in the flow is taken to stand at the start of
 * its element, and a scale to keep the middle where it is. Not read: a turn, a
 * `translate` with `calc()`, the zoom of a page around a fixed one, and the
 * scale of its element where that differs in height.
 */
function boxOfPart(el: Element, style: CSSStyleDeclaration): DOMRect {
  const mode = style.position;
  let holder: Element | null = el;
  if (mode === 'fixed' || (mode === 'absolute' && style.left !== 'auto'))
    while (holder && !establishesContainingBlock(styleOf(holder), mode))
      holder = composedParent(holder);
  const isWhole = style.boxSizing === 'border-box';
  const edges = (...sides: string[]): number =>
    isWhole ? 0 : sides.reduce((sum, side) => sum + px(side), 0);
  const { paddingLeft, paddingRight, paddingTop, paddingBottom } = style;
  const width =
    px(style.width) +
    edges(paddingLeft, paddingRight, style.borderLeftWidth, style.borderRightWidth);
  const height =
    px(style.height) +
    edges(paddingTop, paddingBottom, style.borderTopWidth, style.borderBottomWidth);

  const { a, d, e, f } = new DOMMatrix(style.transform);
  const [moveX, moveY] = (style.translate || '').split(' ');
  const [scaleX, scaleY = scaleX] = (style.scale || '').split(' ').map((n) => parseFloat(n) || 0);
  const isScaled = (style.scale || 'none') !== 'none';
  const shownWidth = width * Math.abs(a * (isScaled ? scaleX : 1));
  const shownHeight = height * Math.abs(d * (isScaled ? scaleY : 1));
  const x = px(style.left) + px(style.marginLeft) + px(moveX, width) + e + (width - shownWidth) / 2;
  const y =
    px(style.top) + px(style.marginTop) + px(moveY, height) + f + (height - shownHeight) / 2;

  if (!holder) {
    const page = mode === 'fixed' ? { scrollX: 0, scrollY: 0 } : window;
    return new DOMRect(x - page.scrollX, y - page.scrollY, shownWidth, shownHeight);
  }
  const box = holder.getBoundingClientRect();
  // Its lengths are those of the element before anything around it is scaled.
  const drawn = box.width / ((holder as HTMLElement).offsetWidth || box.width) || 1;
  return new DOMRect(
    box.left + (holder.clientLeft - holder.scrollLeft + x) * drawn,
    box.top + (holder.clientTop - holder.scrollTop + y) * drawn,
    shownWidth * drawn,
    shownHeight * drawn
  );
}

const holdsPoint = (r: DOMRect, x: number, y: number): boolean =>
  r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

/** A part of the element that is no element itself paints over this point. */
function hasPartOver(el: Element, x: number, y: number): boolean {
  // What is left of a part that is cut by a `clip-path` is not read, so it covers nothing.
  const shows = (style: CSSStyleDeclaration): boolean =>
    style.display !== 'none' &&
    style.visibility === 'visible' &&
    parseFloat(style.opacity) !== 0 &&
    (style.clipPath || 'none') === 'none' &&
    veils(style);
  if (inTopLayer(el) && shows(styleOf(el, '::backdrop'))) return true;
  return ['::before', '::after'].some((part) => {
    const style = styleOf(el, part);
    const isThere = style.content !== 'none' && style.content !== 'normal';
    return isThere && shows(style) && holdsPoint(boxOfPart(el, style), x, y);
  });
}

/**
 * The element, which the browser named at this point, paints over what is under
 * it there, if only as a tint (the backdrop of a dialog). It may do so with a
 * part of it. A link stretched over its card has a clear one.
 */
function paintsOver(el: Element, x: number, y: number): boolean {
  const isInBox = Array.from(el.getClientRects()).some((r) => holdsPoint(r, x, y));
  if ((isInBox && (paintsItself(el) || veils(styleOf(el)))) || hasPartOver(el, x, y))
    return (
      effectiveOpacity(el, el.ownerDocument.defaultView ?? window, visibilityPassOpacityMemo()) > 0
    );
  // What stands in an open shadow tree the browser names by its host.
  const inner = el.shadowRoot;
  if (!inner) return false;
  return inner
    .elementsFromPoint(x, y)
    .some((e) => e.getRootNode() === inner && paintsOver(e, x, y));
}

/** Properties that make an element one layer with all it holds, unless they have this value. */
const LAYER_UNLESS = {
  opacity: '1',
  transform: 'none',
  translate: 'none',
  rotate: 'none',
  scale: 'none',
  perspective: 'none',
  filter: 'none',
  backdropFilter: 'none',
  clipPath: 'none',
  maskImage: 'none',
  mixBlendMode: 'normal',
  isolation: 'auto',
  contentVisibility: 'visible',
} as const;

/** The element is one layer, apart from its level (`z-index`). */
function isLayer(style: CSSStyleDeclaration): boolean {
  if (style.position === 'fixed' || style.position === 'sticky') return true;
  if (/layout|paint|content|strict/.test(style.contain)) return true;
  const expected = style.willChange.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase());
  return (Object.keys(LAYER_UNLESS) as Array<keyof typeof LAYER_UNLESS>).some((name) => {
    const unless = LAYER_UNLESS[name];
    return (style[name] || unless) !== unless || expected.includes(name);
  });
}

/**
 * What decides the order in which two boxes beside each other are painted: the
 * top layer, the level of the outermost layer, and whether it is lifted out of
 * the flow. `path` leads from the element out to the parent of both.
 */
function layerOf(path: readonly Element[]): number[] {
  let isOnTop = false;
  let isLifted = false;
  let level = 0;
  for (const el of path) {
    const style = styleOf(el);
    const parent = composedParent(el);
    const isPlaced = style.position !== 'static';
    const isItem = parent !== null && /flex|grid/.test(styleOf(parent).display);
    const hasLevel = style.zIndex !== 'auto' && (isPlaced || isItem);
    const isOneLayer = hasLevel || isLayer(style);
    if (isOneLayer) level = hasLevel ? Number(style.zIndex) : 0;
    isLifted ||= isPlaced || isOneLayer;
    isOnTop ||= inTopLayer(el);
  }
  return [Number(isOnTop), level, Number(isLifted)];
}

/** `a` is painted after `b`. Neither holds the other. */
function isPaintedAfter(a: Element, b: Element): boolean {
  const pathA = composedAncestry(a);
  const pathB = composedAncestry(b);
  while (pathA[pathA.length - 1] === pathB[pathB.length - 1]) {
    pathA.pop();
    pathB.pop();
  }
  const layerA = layerOf(pathA);
  const layerB = layerOf(pathB);
  const i = layerA.findIndex((value, n) => value !== layerB[n]);
  if (i >= 0) return layerA[i] > layerB[i];
  const order = pathB[pathB.length - 1].compareDocumentPosition(pathA[pathA.length - 1]);
  return (order & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** The part of an element's box that its ancestors and the window show now. */
function shownPart(el: Element): DOMRect {
  const box = el.getBoundingClientRect();
  const clip = clipBoxOf(el).box;
  const left = Math.max(box.left, clip?.left ?? 0, 0);
  const top = Math.max(box.top, clip?.top ?? 0, 0);
  const right = Math.min(box.right, clip?.right ?? Infinity, window.innerWidth);
  const bottom = Math.min(box.bottom, clip?.bottom ?? Infinity, window.innerHeight);
  return new DOMRect(left, top, right - left, bottom - top);
}

/** How much of what shows of an element is painted over, in percent of its sample points. */
export function paintedOverPct(el: HTMLElement): number {
  const root = shadowRootOf(el) ?? el.ownerDocument;
  const around = new Set(composedAncestry(el));
  const isOwn = (other: Element): boolean => composedAncestry(other).includes(el);
  const points = sampleHitPoints(el, shownPart(el));
  const covered = points.filter(({ x, y }) => {
    // What a click can reach at this point, from the top. Where the element is
    // not in that list, its place in it is told from the layers.
    const listed = root.elementsFromPoint(x, y);
    const own = listed.findIndex(isOwn);
    const isAbove = (other: Element): boolean => own >= 0 || isPaintedAfter(other, el);
    return listed
      .slice(0, own >= 0 ? own : undefined)
      .some((other) => !around.has(other) && paintsOver(other, x, y) && isAbove(other));
  });
  return Math.round((covered.length / points.length) * 100);
}
