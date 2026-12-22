/**
 * The clip measurer: what `no_clipping` holds an element to, read from the
 * live layout. The ONE CSS walk behind it: the tab's assertions
 * (`./dom-assertions`) call it in process, and `./clip-bundle` publishes it as
 * a script for a producer that sends vision-core a snapshot.
 *
 * {@link clipReader} resolves the clip of one element at a time. The layout reads under it
 * (padding boxes, overflow axes, containing blocks) are exported because the
 * contrast and paint-order measurements read them too. Computed styles and
 * element names come through {@link ClipReaders}, so a caller keeps its own
 * style cache and its own naming.
 */

import { classList } from '../core/class-name';
import { paintParent } from '../core/composed-tree';
import type { ClipBounds } from './assertion-eval';
import {
  linearReader,
  pxValue,
  transformable,
  type Linear,
  type LinearReader,
  type StyleReader,
} from './linear-map';
import type { VisionRegion } from './wire';

/** What {@link clipReader} asks its caller for. */
export interface ClipReaders {
  style: StyleReader;
  /** A short, content-free name for an element, for the clip's `byX` / `byY`. */
  describe: (el: Element) => string;
}

/** A short, content-free name for an element in a detail: its `id` where it has one, else tag#id.class. */
export function elementName(el: Element, id: string | undefined): string {
  if (id !== undefined) return `'${id}'`;
  const tag = el.tagName.toLowerCase();
  const domId = el.id ? `#${el.id}` : '';
  const classes = classList(el)
    .slice(0, 2)
    .map((c) => `.${c}`)
    .join('');
  return `<${tag}${domId}${classes}>`;
}

/**
 * The `will-change` values that make a box hold fixed descendants: the
 * properties some value of which would (as Chromium 147 lays them out). Each
 * is matched whole: one that only begins with such a name (`transform-origin`,
 * `contain-intrinsic-size`) holds none.
 */
const WILL_CHANGE_HOLDS_FIXED: ReadonlySet<string> = new Set([
  'transform',
  '-webkit-transform',
  'translate',
  'rotate',
  'scale',
  'offset-path',
  'perspective',
  '-webkit-perspective',
  'filter',
  '-webkit-filter',
  'backdrop-filter',
  'contain',
  'transform-style',
]);

/**
 * The `will-change` values that make a box no transform applies to (a plain
 * inline box) hold fixed descendants: the filters, as their values would.
 */
const WILL_CHANGE_FILTERS: ReadonlySet<string> = new Set([
  'filter',
  '-webkit-filter',
  'backdrop-filter',
]);

/** The names a box's computed `will-change` lists, each whole. */
function willChanges(st: CSSStyleDeclaration): Set<string> {
  return new Set((st.willChange ?? '').split(',').map((v) => v.trim()));
}

/** Whether a box is transformed: by `transform`, `translate`, `rotate`, `scale` or a motion path. */
export function hasTransform(st: CSSStyleDeclaration): boolean {
  return ['transform', 'translate', 'rotate', 'scale', 'offset-path'].some(
    (prop) => !['', 'none'].includes(st.getPropertyValue(prop).trim())
  );
}

/** A box size in CSS pixels, unrounded. */
type FitSize = { w: number; h: number };

/** What an element does to its content's overflow on one axis. */
export type Overflow = 'clip' | 'scroll' | null;

/** The edge a scroll container scrolls from, per axis: `start` is left or top. */
type ScrollEdge = 'start' | 'end';

/** A padding box in viewport pixels, with the scale its element is drawn at. */
type PaddingBox = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  sx: number;
  sy: number;
};

/** A border box in viewport CSS pixels, or undefined when the element generates no box. */
export function boxOf(el: Element): VisionRegion | undefined {
  if (el.getClientRects().length === 0) return undefined;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

/**
 * `el`'s border-box and padding-box sizes in LAYOUT pixels, unrounded: the
 * used `width` / `height` (fractional, and not changed by a CSS transform),
 * with the padding, borders and scrollbars added back under
 * `box-sizing: content-box`. The browser resolves a content-box `width` to
 * the client width less the padding, so a scrollbar lies outside it; its
 * size is what the integer `offset*` and `client*` sizes leave beside the
 * borders. `null` when the computed style does not resolve a size to
 * pixels.
 */
export function layoutSizes(
  el: Element,
  st: CSSStyleDeclaration
): { border: FitSize; padding: FitSize } | null {
  const w = pxValue(st.width);
  const h = pxValue(st.height);
  if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
  const html = el as HTMLElement;
  const px = (v: string): number => pxValue(v) || 0;
  const framesX = px(st.borderLeftWidth) + px(st.borderRightWidth);
  const framesY = px(st.borderTopWidth) + px(st.borderBottomWidth);
  const barX = Math.max(0, (html.offsetWidth ?? 0) - el.clientWidth - Math.round(framesX));
  const barY = Math.max(0, (html.offsetHeight ?? 0) - el.clientHeight - Math.round(framesY));
  const border =
    st.boxSizing === 'border-box'
      ? { w, h }
      : {
          w: w + px(st.paddingLeft) + px(st.paddingRight) + framesX + barX,
          h: h + px(st.paddingTop) + px(st.paddingBottom) + framesY + barY,
        };
  return {
    border,
    padding: { w: border.w - framesX - barX, h: border.h - framesY - barY },
  };
}

/**
 * Does `el` establish a containing block for an absolutely positioned
 * descendant? A `will-change: position` does, as a position would; an
 * element that generates no box (`display: contents`) never does.
 */
export function absoluteContainer(el: Element, st: CSSStyleDeclaration): boolean {
  if (st.display === 'contents') return false;
  return st.position !== 'static' || willChanges(st).has('position') || fixedContainer(el, st);
}

/**
 * Does `el` establish a containing block for a fixed-position descendant?
 * An element that generates no box (`display: contents`) never does, and
 * one no transform applies to ({@link transformable}: a plain inline box)
 * does only by a filter, as Chromium 147 lays it out: its transform,
 * perspective, containment and `will-change: transform` hold nothing.
 */
export function fixedContainer(el: Element, st: CSSStyleDeclaration): boolean {
  if (st.display === 'contents') return false;
  const wills = [...willChanges(st)];
  const filtered =
    (st.filter !== '' && st.filter !== 'none') ||
    !['', 'none'].includes(st.getPropertyValue('backdrop-filter').trim()) ||
    wills.some((v) => WILL_CHANGE_FILTERS.has(v));
  if (filtered || !transformable(el, st)) return filtered;
  return (
    hasTransform(st) ||
    (st.perspective !== '' && st.perspective !== 'none') ||
    ['auto', 'hidden'].includes(st.getPropertyValue('content-visibility').trim()) ||
    st.getPropertyValue('transform-style').trim() === 'preserve-3d' ||
    /\b(paint|layout|strict|content)\b/.test(st.contain ?? '') ||
    wills.some((v) => WILL_CHANGE_HOLDS_FIXED.has(v))
  );
}

/** Whether paint containment cuts `el`'s content off: by `contain`, or by the containment `content-visibility` adds. */
function paintContained(st: CSSStyleDeclaration): boolean {
  return (
    /\b(paint|strict|content)\b/.test(st.contain ?? '') ||
    ['auto', 'hidden'].includes(st.getPropertyValue('content-visibility').trim())
  );
}

/** Whether containment of any kind applies, which keeps the root's or the body's overflow from the viewport. */
function contained(st: CSSStyleDeclaration): boolean {
  return (
    !['', 'none'].includes((st.contain ?? '').trim()) ||
    /size/.test(st.getPropertyValue('container-type')) ||
    paintContained(st)
  );
}

/**
 * Whether `el` is an `<svg>`, and which: `outermost`, a box of the CSS layout
 * around it (also inside a `<foreignObject>`), or `nested` in another's
 * drawing, a viewport with no CSS box of its own.
 */
function svgKind(el: Element): 'outermost' | 'nested' | null {
  const SVG = 'http://www.w3.org/2000/svg';
  if (el.namespaceURI !== SVG || el.localName !== 'svg') return null;
  const parent = el.parentElement;
  return parent?.namespaceURI === SVG && parent.localName !== 'foreignObject'
    ? 'nested'
    : 'outermost';
}

/**
 * What `el` does, per axis, to the content that overflows it: cuts it off
 * (`clip`), keeps it reachable by scrolling (`scroll`), or neither (null).
 * The root does neither: its overflow is the viewport's, which scrolls.
 *
 * An `<svg>` never scrolls. An outermost one cuts off each axis that is not
 * `visible`, at any `display` that makes a box. One nested in another cuts
 * off both axes or neither, by its `overflow-x`: only at `hidden`, `clip` or
 * `scroll` (as Chromium 158 paints them).
 */
export function overflowAxes(el: Element, style: StyleReader): { x: Overflow; y: Overflow } {
  const st = style(el);
  const none = { x: null, y: null };
  const root = document.documentElement;
  if (el === root) return none;
  if (el === document.body) {
    // The body's overflow propagates to the viewport when the root's is
    // visible on both axes and neither is contained, and then the body
    // itself clips nothing.
    const rootSt = style(root);
    const propagates = rootSt.overflowX === 'visible' && rootSt.overflowY === 'visible';
    if (propagates && !contained(rootSt) && !contained(st)) return none;
  }
  const svg = svgKind(el);
  if (svg) {
    if (/^(contents|none)$/.test(st.display)) return none;
    if (svg === 'nested') {
      return /^(hidden|clip|scroll)$/.test(st.overflowX) ? { x: 'clip', y: 'clip' } : none;
    }
    const cut = (v: string): Overflow => (v !== 'visible' || paintContained(st) ? 'clip' : null);
    return { x: cut(st.overflowX), y: cut(st.overflowY) };
  }
  // Overflow and paint containment apply to block containers, not to an
  // inline box, a table row, row group or column, or an element that
  // generates no box.
  if (/^(inline|contents|none|table-(row|column|header|footer).*)$/.test(st.display)) return none;
  // Only `hidden` and `clip` (or paint containment) cut content off on every
  // side. `scroll` and `auto` make a scroll container, whose overflow past
  // its far side is reachable by scrolling: a row scrolled out of a list is
  // not clipped ({@link clipReader} keeps the edge it scrolls from).
  const paint = paintContained(st);
  const axis = (v: string): Overflow =>
    v === 'auto' || v === 'scroll'
      ? 'scroll'
      : v === 'hidden' || v === 'clip' || paint
        ? 'clip'
        : null;
  return { x: axis(st.overflowX), y: axis(st.overflowY) };
}

/**
 * The padding box an ancestor clips its content to, in viewport pixels:
 * the border box minus borders and scrollbars, scaled when the element is
 * transformed, with that scale (`sx`, `sy`). Unrounded, from the fractional
 * layout sizes ({@link layoutSizes}) rather than the integer `offset*` /
 * `client*`, whose rounding would read as a scale. The evaluator rounds
 * each edge of the clip and of the box it bounds to the nearest pixel,
 * which is what absorbs the layout's sub-pixel noise: no slack is added
 * here.
 *
 * A scrollbar usually lies past the padding box's right and bottom edges,
 * but Chromium draws the vertical one on the LEFT under `direction: rtl`,
 * and then the padding box starts past it. `clientLeft` (`clientTop`)
 * counts such a scrollbar with the border, so it says which side the
 * scrollbar is on. Its width is the border box less the borders and the
 * padding box, but no more than `clientLeft` counts past the border:
 * under `scrollbar-gutter: stable both-edges` a gutter as wide is
 * reserved on the other side too.
 */
export function clipBox(el: Element, st: CSSStyleDeclaration): PaddingBox {
  const r = el.getBoundingClientRect();
  const { w, h, padding: p } = laidOut(el, st);
  const sx = w > 0 ? r.width / w : 1;
  const sy = h > 0 ? r.height / h : 1;
  return {
    left: r.left + p.left * sx,
    top: r.top + p.top * sy,
    right: r.left + p.right * sx,
    bottom: r.top + p.bottom * sy,
    sx,
    sy,
  };
}

/** The sides of a box, in the pixels of whichever space it is given in. */
type Sides = { left: number; top: number; right: number; bottom: number };

/**
 * `el`'s border-box size and, from that box's top left corner, its padding
 * box: in layout pixels, before any transform ({@link clipBox} says where a
 * scrollbar lies).
 */
function laidOut(el: Element, st: CSSStyleDeclaration): { w: number; h: number; padding: Sides } {
  const html = el as HTMLElement;
  if (st.display === 'table-cell' && st.borderCollapse === 'collapse')
    return collapsedCell(html, st);
  const sizes = layoutSizes(el, st);
  const w = sizes?.border.w ?? (html.offsetWidth || el.getBoundingClientRect().width);
  const h = sizes?.border.h ?? (html.offsetHeight || el.getBoundingClientRect().height);
  const pw = sizes?.padding.w ?? el.clientWidth;
  const ph = sizes?.padding.h ?? el.clientHeight;
  const bl = pxValue(st.borderLeftWidth) || 0;
  const bt = pxValue(st.borderTopWidth) || 0;
  const br = pxValue(st.borderRightWidth) || 0;
  const bb = pxValue(st.borderBottomWidth) || 0;
  const barLeft =
    el.clientLeft - bl >= 1 ? Math.max(0, Math.min(el.clientLeft - bl, w - pw - bl - br)) : 0;
  const barTop =
    el.clientTop - bt >= 1 ? Math.max(0, Math.min(el.clientTop - bt, h - ph - bt - bb)) : 0;
  const left = bl + barLeft;
  const top = bt + barTop;
  return { w, h, padding: { left, top, right: left + pw, bottom: top + ph } };
}

/**
 * {@link laidOut} for a cell of a `border-collapse` table: it holds half of
 * each border it shares, and the wider of two neighbours' borders wins, so its
 * computed widths do not say which. The client sizes do, to a whole pixel, and
 * half its own computed width is taken for the exact figure where they agree.
 */
function collapsedCell(
  el: HTMLElement,
  st: CSSStyleDeclaration
): { w: number; h: number; padding: Sides } {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const share = (whole: number, width: string): number => {
    const half = (pxValue(width) || 0) / 2;
    return Math.abs(half - whole) <= 0.5 ? half : whole;
  };
  return {
    w,
    h,
    padding: {
      left: share(el.clientLeft, st.borderLeftWidth),
      top: share(el.clientTop, st.borderTopWidth),
      right: w - share(w - el.clientLeft - el.clientWidth, st.borderRightWidth),
      bottom: h - share(h - el.clientTop - el.clientHeight, st.borderBottomWidth),
    },
  };
}

/**
 * Where a box cuts off the axes it cuts off, in the coordinates of
 * {@link laidOut}: its padding box, moved by its `overflow-clip-margin` where
 * that applies. The margin names the box it is measured from and how far past
 * it content still paints. It applies only to a box cut off on both axes that
 * is no scroll container (`hidden` on either axis makes one), or that is an
 * outermost `<svg>`, whose own style sheet measures from the content box (as
 * Chromium 158 paints them).
 */
function cutEdges(
  el: Element,
  st: CSSStyleDeclaration,
  axes: { x: Overflow; y: Overflow },
  padding: Sides,
  w: number,
  h: number
): Sides {
  const svg = svgKind(el) === 'outermost';
  const plain = (v: string): boolean => v === 'visible' || v === 'clip';
  if (axes.x !== 'clip' || axes.y !== 'clip') return padding;
  if (!svg && !(plain(st.overflowX) && plain(st.overflowY))) return padding;
  const margin = st.getPropertyValue('overflow-clip-margin').trim() || (svg ? 'content-box' : '');
  const past = pxValue(margin.split(/\s+/).find((v) => v.endsWith('px')) ?? '') || 0;
  const px = (v: string): number => pxValue(v) || 0;
  let from = padding;
  if (margin.includes('border-box')) {
    from = { left: 0, top: 0, right: w, bottom: h };
  } else if (margin.includes('content-box')) {
    from = {
      left: padding.left + px(st.paddingLeft),
      top: padding.top + px(st.paddingTop),
      right: padding.right - px(st.paddingRight),
      bottom: padding.bottom - px(st.paddingBottom),
    };
  }
  return {
    left: from.left - past,
    top: from.top - past,
    right: from.right + past,
    bottom: from.bottom + past,
  };
}

/**
 * The edge each axis of a scroll container scrolls from: `start` (left,
 * top) or `end` (right, bottom). What overflows the far edge is scrolled
 * into view; what overflows this one is out of reach at every scroll
 * position. A scroll offset a pixel or more from zero shows the side directly — the
 * offset runs from 0 at this edge, negative when it is the right or bottom
 * one. At zero the layout decides: the inline-start and block-start edges
 * (`direction`, `writing-mode`), which a flex container swaps for its
 * main-start (`*-reverse`) and cross-start (`wrap-reverse`) edges. Each
 * case was measured in Chromium.
 */
function scrollOrigin(el: Element, st: CSSStyleDeclaration): { x: ScrollEdge; y: ScrollEdge } {
  const flip = (edge: ScrollEdge): ScrollEdge => (edge === 'start' ? 'end' : 'start');
  const mode = st.writingMode || 'horizontal-tb';
  const inline: 'x' | 'y' = mode === 'horizontal-tb' ? 'x' : 'y';
  const block: 'x' | 'y' = inline === 'x' ? 'y' : 'x';
  let inlineStart: ScrollEdge = st.direction === 'rtl' ? 'end' : 'start';
  // sideways-lr runs its lines bottom to top.
  if (mode === 'sideways-lr') inlineStart = flip(inlineStart);
  const blockStart: ScrollEdge = mode === 'vertical-rl' || mode === 'sideways-rl' ? 'end' : 'start';
  const origin = { x: 'start' as ScrollEdge, y: 'start' as ScrollEdge };
  origin[inline] = inlineStart;
  origin[block] = blockStart;
  if (/\bflex\b/.test(st.display)) {
    const column = (st.flexDirection ?? '').startsWith('column');
    const main = column ? block : inline;
    const cross = column ? inline : block;
    if ((st.flexDirection ?? '').endsWith('-reverse')) origin[main] = flip(origin[main]);
    if (st.flexWrap === 'wrap-reverse') origin[cross] = flip(origin[cross]);
  }
  // Less than a pixel is rounding, not a scroll: under a `zoom` Chromium lets
  // a right-to-left container rest at +0.67.
  const bySign = (offset: number, fallback: ScrollEdge): ScrollEdge =>
    offset >= 1 ? 'start' : offset <= -1 ? 'end' : fallback;
  return { x: bySign(el.scrollLeft, origin.x), y: bySign(el.scrollTop, origin.y) };
}

/** One axis of a clip in viewport pixels: an infinite side is open. */
type Side = { lo: number; hi: number; by: string };

/** What one ancestor holds its content to, null on an axis it leaves alone. */
type Window2D = { x: Side | null; y: Side | null };

/**
 * What the ancestor `a` holds its content to on each viewport axis, null for
 * an axis it leaves alone.
 *
 * The window is made in `a`'s own coordinates: on an axis it cuts off, both
 * edges ({@link cutEdges}); on one it scrolls, the one edge it scrolls from
 * ({@link scrollOrigin}), where that lay at scroll position 0. It is then
 * drawn into the viewport as `a` is, so under a mirroring transform the edges
 * change sides and under a quarter turn the axes swap. Under any other turn or
 * a skew it is the upright box that holds the drawn window: never tighter than
 * what is painted. A 3D transform is read as it is drawn flat, so under a
 * perspective an edge can be a few pixels out, and a motion path is
 * taken to leave the axes as they are.
 */
function windowOf(a: Element, read: ClipReaders, linear: LinearReader): Window2D {
  const axes = overflowAxes(a, read.style);
  if (!axes.x && !axes.y) return { x: null, y: null };
  const st = read.style(a);
  const by = (vertical: boolean, prop: string, open: Overflow, lo: number, hi: number): string => {
    if (open === 'clip') {
      return (
        `the ${vertical ? 'vertical' : 'horizontal'} clip of ${read.describe(a)}, its nearest ` +
        `ancestor clipping ${prop} (${clipReason(st, prop)})`
      );
    }
    const near = vertical ? 'top' : 'left';
    const far = vertical ? 'bottom' : 'right';
    return (
      `the scrollable area of ${read.describe(a)} (${clipReason(st, prop)}), whose ` +
      `${lo > -Infinity ? near : hi < Infinity ? far : near} edge no scroll position reaches past`
    );
  };
  if (svgKind(a) === 'nested') {
    const r = nestedViewport(a as SVGSVGElement);
    if (!r) return { x: null, y: null };
    return {
      x: { lo: r.left, hi: r.right, by: by(false, 'overflow-x', 'clip', r.left, r.right) },
      y: { lo: r.top, hi: r.bottom, by: by(true, 'overflow-x', 'clip', r.top, r.bottom) },
    };
  }

  const { w, h, padding } = laidOut(a, st);
  const cut = cutEdges(a, st, axes, padding, w, h);
  const origin = scrollOrigin(a, st);
  const span = (axis: Overflow, near: number, far: number, from: ScrollEdge, shift: number) =>
    axis === 'clip'
      ? { lo: near, hi: far }
      : axis === 'scroll' && from === 'start'
        ? { lo: near - shift, hi: Infinity }
        : axis === 'scroll'
          ? { lo: -Infinity, hi: far - shift }
          : { lo: -Infinity, hi: Infinity };
  const alongX = span(axes.x, cut.left, cut.right, origin.x, a.scrollLeft);
  const alongY = span(axes.y, cut.top, cut.bottom, origin.y, a.scrollTop);

  const r = a.getBoundingClientRect();
  const m = drawnAs(linear(a), r, w, h);
  // One viewport axis: `kx` and `ky` say how far a step along each of `a`'s
  // own axes moves along it.
  const drawn = (vertical: boolean, start: number, kx: number, ky: number): Side | null => {
    if ((kx !== 0 && !axes.x) || (ky !== 0 && !axes.y)) return null;
    // Where the corner `a`'s own coordinates start from is drawn.
    const at = start - Math.min(0, kx * w) - Math.min(0, ky * h);
    const ends = (k: number, s: { lo: number; hi: number }) =>
      k === 0 ? [0, 0] : k > 0 ? [k * s.lo, k * s.hi] : [k * s.hi, k * s.lo];
    const [xLo, xHi] = ends(kx, alongX);
    const [yLo, yHi] = ends(ky, alongY);
    const lo = at + xLo + yLo;
    const hi = at + xHi + yHi;
    // The axis to name: one that takes part, a scrolling one before a cut-off
    // one, else the one that runs further along this viewport axis.
    const named: 'x' | 'y' =
      kx === 0
        ? 'y'
        : ky === 0
          ? 'x'
          : axes.x !== axes.y
            ? axes.x === 'scroll'
              ? 'x'
              : 'y'
            : Math.abs(kx) * w >= Math.abs(ky) * h
              ? 'x'
              : 'y';
    return { lo, hi, by: by(vertical, `overflow-${named}`, axes[named], lo, hi) };
  };
  return { x: drawn(false, r.left, m.a, m.c), y: drawn(true, r.top, m.b, m.d) };
}

/**
 * `m`, how `a` is drawn, scaled to its bounding rectangle `r`: `m` says which
 * way each axis runs, and the rectangle carries what `m` does not (the scale
 * of an SVG `viewBox`, a perspective). Axes as they are where `m` is not read.
 */
function drawnAs(m: Linear | null, r: DOMRect, w: number, h: number): Linear {
  // Never 0: a box drawn with no width still says which way its axes run.
  const ratio = (drawn: number, size: number): number =>
    size > 0 ? Math.max(drawn / size, Number.MIN_VALUE) : 1;
  const flat = (v: number): boolean => Math.abs(v) < 1e-9;
  if (!m || (flat(m.b) && flat(m.c))) {
    return {
      a: (m && m.a < 0 ? -1 : 1) * ratio(r.width, w),
      b: 0,
      c: 0,
      d: (m && m.d < 0 ? -1 : 1) * ratio(r.height, h),
    };
  }
  if (flat(m.a) && flat(m.d)) {
    return {
      a: 0,
      b: Math.sign(m.b) * ratio(r.height, w),
      c: Math.sign(m.c) * ratio(r.width, h),
      d: 0,
    };
  }
  const across = Math.abs(m.a) * w + Math.abs(m.c) * h;
  const down = Math.abs(m.b) * w + Math.abs(m.d) * h;
  const x = across > 0 ? r.width / across : 1;
  const y = down > 0 ? r.height / down : 1;
  return { a: m.a * x, b: m.b * y, c: m.c * x, d: m.d * y };
}

/**
 * The upright box, in viewport pixels, that holds the viewport of an `<svg>`
 * nested in another. Its bounding rectangle is its content's, so it does not
 * say. Its screen matrix does, with every transform on it and above it, once
 * its `viewBox` is taken back out: the matrix draws the coordinates its
 * content is in. Null where it is not drawn.
 */
function nestedViewport(svg: SVGSVGElement): Sides | null {
  const m = svg.getScreenCTM();
  if (!m) return null;
  const w = svg.width.animVal.value;
  const h = svg.height.animVal.value;
  if (!(w > 0 && h > 0)) {
    // No viewport, so nothing in it is painted: an empty window.
    return { left: m.e, top: m.f, right: m.e, bottom: m.f };
  }
  let xs = [0, w];
  let ys = [0, h];
  const box = svg.viewBox.animVal;
  if (box && box.width > 0 && box.height > 0) {
    // SVG 2, "Computing the equivalent transform of an SVG viewport". An
    // alignment is 1 for `none`, else 2 to 10: min, mid, max of x, row by row
    // of y.
    const { align, meetOrSlice } = svg.preserveAspectRatio.animVal;
    let sx = w / box.width;
    let sy = h / box.height;
    if (align !== 1) sx = sy = meetOrSlice === 2 ? Math.max(sx, sy) : Math.min(sx, sy);
    const place = align >= 2 ? align - 2 : 0;
    const dx = (w - box.width * sx) * ((place % 3) / 2);
    const dy = (h - box.height * sy) * (Math.floor(place / 3) / 2);
    xs = xs.map((v) => (v - dx) / sx + box.x);
    ys = ys.map((v) => (v - dy) / sy + box.y);
  }
  const corners = xs.flatMap((x) =>
    ys.map((y) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f }))
  );
  return {
    left: Math.min(...corners.map((p) => p.x)),
    top: Math.min(...corners.map((p) => p.y)),
    right: Math.max(...corners.map((p) => p.x)),
    bottom: Math.max(...corners.map((p) => p.y)),
  };
}

/** Reads an element's clip; null when no edge clips it. */
export type ClipReader = (el: Element) => ClipBounds | null;

/**
 * A reader of each element's clip. It keeps the window of every ancestor it
 * measures, which the ancestor's other descendants share, so it lasts for one
 * measurement of the page.
 */
export function clipReader(read: ClipReaders): ClipReader {
  const linear = linearReader(read.style, true);
  const windows = new Map<Element, Window2D>();
  return (el) =>
    clipOf(el, read, (a) => {
      let window = windows.get(a);
      if (!window) {
        window = windowOf(a, read, linear);
        windows.set(a, window);
      }
      return window;
    });
}

/**
 * The clip of `el`: per viewport axis, the window of its nearest ancestor that
 * holds it on that axis ({@link windowOf}), walking only the ancestors that
 * can clip it — an absolutely positioned element skips the ancestors below its
 * containing block, a fixed one every ancestor below one that contains fixed
 * descendants. A scroll container met first settles its axis too, on one side
 * only: what overflows it past the edge it scrolls from is cut off at every
 * scroll position, while what overflows the far side is reachable by
 * scrolling, so that side is open. Its own box — not the content scrolled
 * inside it — is what an ancestor further out can cut off. `null` when no edge
 * clips it.
 */
function clipOf(
  el: Element,
  read: ClipReaders,
  windowOn: (a: Element) => Window2D
): ClipBounds | null {
  let need: 'all' | 'absolute' | 'fixed' = positionMode(read.style(el));
  let x: Side | null = null;
  let y: Side | null = null;
  for (let a = paintParent(el); a && !(x && y); a = paintParent(a)) {
    const st = read.style(a);
    const eligible =
      need === 'all' ||
      (need === 'absolute' && absoluteContainer(a, st)) ||
      (need === 'fixed' && fixedContainer(a, st));
    if (!eligible) continue;
    const window = windowOn(a);
    x ??= window.x;
    y ??= window.y;
    need = positionMode(st);
  }
  const bounds = {
    left: x?.lo ?? -Infinity,
    right: x?.hi ?? Infinity,
    top: y?.lo ?? -Infinity,
    bottom: y?.hi ?? Infinity,
  };
  if (!Object.values(bounds).some(Number.isFinite)) return null;
  return { ...bounds, byX: x?.by ?? '', byY: y?.by ?? '' };
}

function clipReason(st: CSSStyleDeclaration, prop: string): string {
  if (/\b(paint|strict|content)\b/.test(st.contain ?? '')) return `contain: ${st.contain}`;
  if (paintContained(st)) return `content-visibility: ${st.getPropertyValue('content-visibility')}`;
  return `${prop}: ${st.getPropertyValue(prop)}`;
}

function positionMode(st: CSSStyleDeclaration): 'all' | 'absolute' | 'fixed' {
  return st.position === 'absolute' ? 'absolute' : st.position === 'fixed' ? 'fixed' : 'all';
}

/** vision-core's `Element.clip` as JSON: an absent edge is an open side, `{}` is "nothing clips it". */
export interface WireClip {
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  by_x?: string;
  by_y?: string;
}

/**
 * A measured clip in vision-core's wire form. A clip box narrower than its own
 * frame can measure a far edge before its near one, which vision-core refuses,
 * and with it the whole snapshot. Such a box shows nothing, so both edges are
 * sent at the near one: an empty window. It refuses an edge outside the `i32`
 * range too, so an edge an extreme scale puts there is sent at the end of it.
 */
export function wireClipOf(clip: ClipBounds | null): WireClip {
  const wire: WireClip = {};
  if (!clip) return wire;
  const edge = (px: number): number => Math.min(Math.max(px, -(2 ** 31)), 2 ** 31 - 1);
  if (Number.isFinite(clip.left)) wire.left = edge(clip.left);
  if (Number.isFinite(clip.top)) wire.top = edge(clip.top);
  if (Number.isFinite(clip.right)) wire.right = edge(Math.max(clip.right, clip.left));
  if (Number.isFinite(clip.bottom)) wire.bottom = edge(Math.max(clip.bottom, clip.top));
  if (wire.left !== undefined || wire.right !== undefined) wire.by_x = clip.byX;
  if (wire.top !== undefined || wire.bottom !== undefined) wire.by_y = clip.byY;
  return wire;
}
