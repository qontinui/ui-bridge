/**
 * The clip measurer: what `no_clipping` holds an element to, read from the
 * live layout. The ONE CSS walk behind it: the tab's assertions
 * (`./dom-assertions`) call it in process, and `./clip-bundle` publishes it as
 * a script for a producer that sends vision-core a snapshot.
 *
 * {@link clipOf} resolves the clip of one element. The layout reads under it
 * (padding boxes, overflow axes, containing blocks) are exported because the
 * contrast and paint-order measurements read them too. Computed styles and
 * element names come through {@link ClipReaders}, so a caller keeps its own
 * style cache and its own naming.
 */

import { classList } from '../core/class-name';
import { paintParent } from '../core/composed-tree';
import type { ClipBounds } from './assertion-eval';
import type { VisionRegion } from './wire';

/** An element's computed style; a caller passes its own cache. */
export type StyleReader = (el: Element) => CSSStyleDeclaration;

/** What {@link clipOf} asks its caller for. */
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

/** A resolved `px` length, or NaN. */
export function pxValue(v: string): number {
  return v.endsWith('px') ? Number(v.slice(0, -2)) : NaN;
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

/**
 * The tags laid out as one atomic box even at `display: inline`: replaced
 * content, and a fieldset (as Chromium 147 lays them out; a form control
 * computes `inline-block` there).
 */
const ATOMIC_AT_INLINE = new Set([
  'IMG',
  'VIDEO',
  'AUDIO',
  'CANVAS',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'FIELDSET',
]);

/**
 * Whether a transform applies to `el`'s box: a block-level box, an atomic
 * inline one, a table row, row group, cell or caption, or an element in the
 * SVG namespace (CSS Transforms 1, "transformable element"). A plain inline
 * box, a ruby box, a table column and an element that generates no box
 * (`display: contents`) are not transformed, nor do perspective, a motion
 * path or containment apply to them, though their computed style names
 * them (as Chromium 147 lays them out).
 */
export function transformable(el: Element, st: CSSStyleDeclaration): boolean {
  if (el.namespaceURI === 'http://www.w3.org/2000/svg') return true;
  const display = st.display ?? '';
  if (display === 'inline' || display === 'inline list-item') {
    return ATOMIC_AT_INLINE.has(el.tagName.toUpperCase());
  }
  return !/^(contents|none|ruby|table-column)/.test(display);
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
 * What `el` does, per axis, to the content that overflows it: cuts it off
 * (`clip`), keeps it reachable by scrolling (`scroll`), or neither (null).
 * The root does neither: its overflow is the viewport's, which scrolls.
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
  // Overflow and paint containment apply to block containers, not to an
  // inline box, a table row, row group or column, or an element that
  // generates no box.
  if (/^(inline|contents|none|table-(row|column|header|footer).*)$/.test(st.display)) return none;
  // Only `hidden` and `clip` (or paint containment) cut content off on every
  // side. `scroll` and `auto` make a scroll container, whose overflow past
  // its far side is reachable by scrolling: a row scrolled out of a list is
  // not clipped ({@link clipOf} keeps the edge it scrolls from).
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
  const html = el as HTMLElement;
  const sizes = layoutSizes(el, st);
  const ow = sizes?.border.w ?? (html.offsetWidth || r.width);
  const oh = sizes?.border.h ?? (html.offsetHeight || r.height);
  const pw = sizes?.padding.w ?? el.clientWidth;
  const ph = sizes?.padding.h ?? el.clientHeight;
  const sx = ow > 0 ? r.width / ow : 1;
  const sy = oh > 0 ? r.height / oh : 1;
  const bl = pxValue(st.borderLeftWidth) || 0;
  const bt = pxValue(st.borderTopWidth) || 0;
  const br = pxValue(st.borderRightWidth) || 0;
  const bb = pxValue(st.borderBottomWidth) || 0;
  const barLeft =
    el.clientLeft - bl >= 1 ? Math.max(0, Math.min(el.clientLeft - bl, ow - pw - bl - br)) : 0;
  const barTop =
    el.clientTop - bt >= 1 ? Math.max(0, Math.min(el.clientTop - bt, oh - ph - bt - bb)) : 0;
  const left = r.left + (bl + barLeft) * sx;
  const top = r.top + (bt + barTop) * sy;
  return { left, top, right: left + pw * sx, bottom: top + ph * sy, sx, sy };
}

/**
 * The edge each axis of a scroll container scrolls from: `start` (left,
 * top) or `end` (right, bottom). What overflows the far edge is scrolled
 * into view; what overflows this one is out of reach at every scroll
 * position. A scroll offset away from zero shows the side directly — the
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
  const bySign = (offset: number, fallback: ScrollEdge): ScrollEdge =>
    offset > 0 ? 'start' : offset < 0 ? 'end' : fallback;
  return { x: bySign(el.scrollLeft, origin.x), y: bySign(el.scrollTop, origin.y) };
}

/**
 * The clip of `el`: per axis, the padding box of its nearest ancestor that
 * clips that axis, walking only the ancestors that can clip it — an
 * absolutely positioned element skips the ancestors below its containing
 * block, a fixed one every ancestor below one that contains fixed
 * descendants. A scroll container met first settles that axis too, on one
 * side only: what overflows it past the edge it scrolls from
 * ({@link scrollOrigin}) is cut off at every scroll position, where that
 * edge lay at scroll position 0, while what overflows the far side is
 * reachable by scrolling, so that side is open. Its own box — not the
 * content scrolled inside it — is what an ancestor further out can cut
 * off. `null` when nothing clips it.
 */
export function clipOf(el: Element, read: ClipReaders): ClipBounds | null {
  let need: 'all' | 'absolute' | 'fixed' = positionMode(read.style(el));
  type Side = { lo: number; hi: number; by: string };
  let x: Side | null = null;
  let y: Side | null = null;
  for (let a = paintParent(el); a && !(x && y); a = paintParent(a)) {
    const st = read.style(a);
    const eligible =
      need === 'all' ||
      (need === 'absolute' && absoluteContainer(a, st)) ||
      (need === 'fixed' && fixedContainer(a, st));
    if (!eligible) continue;
    const axes = overflowAxes(a, read.style);
    if ((!x && axes.x) || (!y && axes.y)) {
      const box = clipBox(a, st);
      const origin = axes.x === 'scroll' || axes.y === 'scroll' ? scrollOrigin(a, st) : null;
      const clipped = (axis: string, prop: string): string =>
        `the ${axis} clip of ${read.describe(a)}, its nearest ancestor clipping ${prop} ` +
        `(${clipReason(st, prop)})`;
      const unreachable = (edge: string, prop: string): string =>
        `the ${edge} edge of the scrollable area of ${read.describe(a)} ` +
        `(${clipReason(st, prop)}), which no scroll position reaches past`;
      if (!x && axes.x) {
        const shift = a.scrollLeft * box.sx;
        x =
          axes.x === 'clip' || !origin
            ? { lo: box.left, hi: box.right, by: clipped('horizontal', 'overflow-x') }
            : origin.x === 'start'
              ? { lo: box.left - shift, hi: Infinity, by: unreachable('left', 'overflow-x') }
              : { lo: -Infinity, hi: box.right - shift, by: unreachable('right', 'overflow-x') };
      }
      if (!y && axes.y) {
        const shift = a.scrollTop * box.sy;
        y =
          axes.y === 'clip' || !origin
            ? { lo: box.top, hi: box.bottom, by: clipped('vertical', 'overflow-y') }
            : origin.y === 'start'
              ? { lo: box.top - shift, hi: Infinity, by: unreachable('top', 'overflow-y') }
              : {
                  lo: -Infinity,
                  hi: box.bottom - shift,
                  by: unreachable('bottom', 'overflow-y'),
                };
      }
    }
    need = positionMode(st);
  }
  if (!x && !y) return null;
  return {
    left: x ? x.lo : -Infinity,
    right: x ? x.hi : Infinity,
    top: y ? y.lo : -Infinity,
    bottom: y ? y.hi : Infinity,
    byX: x ? x.by : '',
    byY: y ? y.by : '',
  };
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
