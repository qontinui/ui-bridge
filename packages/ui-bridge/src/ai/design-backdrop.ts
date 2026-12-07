/**
 * The in-page backdrop reader `/design/evaluate` collects beside each
 * element's structure (`ElementStructure.backdrop`): what is painted BEHIND an
 * element, so `wcagContrastCompliance` and `saturationConsistency` read the
 * page's own backdrop instead of an assumed white page.
 *
 * The walk steps by `paintParent` (the flat tree: a slotted element's parent
 * is its slot; a top-layer element has none) and composites each layer's
 * `background-color` under what it has and its `opacity` over it,
 * premultiplied. It stops at the first layer whose own colour is opaque with
 * no `opacity < 1` at or above it (`from: 'ancestor'`), else it reaches the
 * page and composites over the canvas `pageCanvas` resolves (`from: 'canvas'`
 * or `'canvasDefault'`).
 *
 * The page: CSS propagates the body's background to the canvas only when the
 * root's is transparent. So when the root paints (`pageCanvas` `from:
 * 'root'`), the body is an ordinary layer of the walk — its image, colour and
 * opacity read like any other — and the root's colour is the canvas under it.
 * Otherwise the body's background IS the canvas (folded in once by
 * `pageCanvas`), and only its opacity is applied. The root's opacity is
 * applied to everything above the canvas.
 *
 * Stop rules: a `background-image` on any layer reached is `image`, a colour
 * outside the grammar is `unparseable`, and `escapes` when what paints under
 * the element may not be an ancestor: an out-of-flow (`absolute` / `fixed`)
 * element — the element itself or one in the walk — outside the box of any
 * PAINTED layer between it and the resolved layer (the resolved layer
 * included), a `position: fixed` element over the canvas (scrolled content
 * passes under it), or a top-layer element with no paint parent. An
 * `absolute` element over the canvas is not `escapes`: the canvas has no box,
 * it lies under the whole page.
 *
 * The element's own background is NOT folded in; the metrics composite it, so
 * the own / ancestor split stays visible.
 *
 * Every node's chain is memoised once per pass. A chain is an affine map from
 * what a node's descendants composited (premultiplied) to the final pixel, so
 * a node's chain is its own layer composed with its paint parent's chain,
 * independent of which child asked.
 */

import type { ElementBackdrop } from '../core/types';
import { effectiveOpacity, paintParent } from '../core/composed-tree';
import { hasBackgroundImage, pageCanvas, readBackgroundColor } from '../core/page-canvas';
import type { RGBA } from '../specs/color-utils';

/** The style fields the walk reads. */
type BackdropStyle = Pick<
  CSSStyleDeclaration,
  'backgroundColor' | 'backgroundImage' | 'colorScheme' | 'display' | 'opacity' | 'position'
>;

/** A premultiplied colour as `[r, g, b, a]`. */
type Vec = [number, number, number, number];
/** A 4x4 matrix, row-major. */
type Mat = number[];

/**
 * An affine map `v => m·v + c` on premultiplied colours. Source-over under a
 * layer `B` faded by `o` is `v => o·(v + B - v.a·B)`: affine in `v`.
 */
interface Affine {
  m: Mat;
  c: Vec;
}

function identity(scaleBy = 1): Mat {
  const m = new Array<number>(16).fill(0);
  for (let i = 0; i < 4; i++) m[i * 5] = scaleBy;
  return m;
}

/** `v => o·(v over b)`, with `b` premultiplied. */
function layerMap(b: Vec, o: number): Affine {
  const m = identity(o);
  for (let i = 0; i < 4; i++) m[i * 4 + 3] -= o * b[i];
  return { m, c: [o * b[0], o * b[1], o * b[2], o * b[3]] };
}

/** `outer ∘ inner`: apply `inner`, then `outer`. */
function compose(outer: Affine, inner: Affine): Affine {
  const m = new Array<number>(16).fill(0);
  const c: Vec = [outer.c[0], outer.c[1], outer.c[2], outer.c[3]];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += outer.m[i * 4 + k] * inner.m[k * 4 + j];
      m[i * 4 + j] = sum;
      c[i] += outer.m[i * 4 + j] * inner.c[j];
    }
  }
  return { m, c };
}

function premultiply(c: RGBA): Vec {
  return [c.r * c.a, c.g * c.a, c.b * c.a, c.a];
}

/** Alpha within this of 1 is opaque (float drift from compositing). */
const OPAQUE_EPSILON = 1e-6;
/** A box edge may sit this far outside the layer's box and still be inside. */
const CONTAIN_TOLERANCE_PX = 1;

function rgbString(v: Vec): string {
  // The final pixel is opaque, so the premultiplied channels are the colour.
  const c = (x: number) => Math.round(Math.min(255, Math.max(0, x)));
  return `rgb(${c(v[0])}, ${c(v[1])}, ${c(v[2])})`;
}

/**
 * Fixed precision, 6 decimals, and no negative zero: the served map stays
 * small at every opacity (significant digits would spell a tiny opacity's
 * entries out with leading zeros) and float noise in a structural zero
 * serialises as 0.
 */
function compact(x: number): number {
  const v = Math.round(x * 1e6) / 1e6;
  return v === 0 ? 0 : v;
}

/**
 * A layer's own opacity. A `display: contents` element has no box, so its
 * opacity fades nothing and reads 1, as in `effectiveOpacity`.
 */
function opacityOf(st: BackdropStyle): number {
  if (st.display === 'contents') return 1;
  const o = parseFloat(st.opacity);
  return Number.isNaN(o) ? 1 : Math.min(1, Math.max(0, o));
}

function outOfFlow(st: BackdropStyle): boolean {
  return st.position === 'absolute' || st.position === 'fixed';
}

function contains(outer: DOMRect, inner: DOMRect): boolean {
  return (
    inner.left >= outer.left - CONTAIN_TOLERANCE_PX &&
    inner.top >= outer.top - CONTAIN_TOLERANCE_PX &&
    inner.right <= outer.right + CONTAIN_TOLERANCE_PX &&
    inner.bottom <= outer.bottom + CONTAIN_TOLERANCE_PX
  );
}

/** A node's chain: what its descendants' composite becomes, up to the resolved layer. */
type Chain =
  | {
      kind: 'color';
      map: Affine;
      from: 'ancestor' | 'canvas' | 'canvasDefault';
      /** Product of the opacities from this node to the resolved layer. */
      opacity: number;
      /** The resolved layer; null for the canvas (it has no box). */
      layer: Element | null;
      /**
       * The painted (alpha > 0) layers from this node up to the resolved
       * layer, innermost first: an out-of-flow element outside any of their
       * boxes is not over that paint.
       */
      painted: Painted | null;
    }
  | { kind: 'unmeasured'; reason: 'image' | 'unparseable' | 'escapes' };

/** A linked list of painted layers (shared tails across memoised chains). */
interface Painted {
  el: Element;
  next: Painted | null;
}

/** A per-pass resolver; `resolvedNodes` counts the chains computed (each node once). */
export interface BackdropResolver {
  (el: Element): ElementBackdrop;
  readonly resolvedNodes: number;
}

/**
 * A resolver for one collection pass. Every style read goes through one
 * per-pass cache (the `readStyle` hook `effectiveOpacity` takes), every box
 * read through another, and every
 * node's chain is memoised. Scope it to ONE pass: styles may change between
 * collections.
 */
export function backdropResolver(doc: Document = document): BackdropResolver {
  const view = doc.defaultView ?? window;
  const styles = new Map<Element, BackdropStyle>();
  const readStyle = (el: Element): BackdropStyle => {
    let st = styles.get(el);
    if (!st) {
      st = view.getComputedStyle(el);
      styles.set(el, st);
    }
    return st;
  };
  const opacityMemo = new Map<Element, number>();
  const chains = new Map<Element, Chain>();
  let resolvedNodes = 0;

  const canvas = pageCanvas(doc, readStyle);
  const root = doc.documentElement;
  const body = doc.body;

  /** The canvas: `v => v over base`. */
  const canvasChain = (): Chain => {
    if (canvas.kind === 'unreadable') return { kind: 'unmeasured', reason: canvas.reason };
    return {
      kind: 'color',
      map: layerMap(premultiply(canvas.rgba), 1),
      from: canvas.from === 'canvasDefault' ? 'canvasDefault' : 'canvas',
      opacity: 1,
      layer: null,
      painted: null,
    };
  };

  /** `parent`'s chain after a layer whose own map is `own` and opacity `o`; `paints` when it paints. */
  const above = (parent: Chain, own: Affine, o: number, paints: Element | null = null): Chain =>
    parent.kind === 'unmeasured'
      ? parent
      : {
          ...parent,
          map: compose(parent.map, own),
          opacity: parent.opacity * o,
          painted: paints ? { el: paints, next: parent.painted } : parent.painted,
        };

  /**
   * Whether out-of-flow `x` (style `st`) escapes `parent`'s chain: it lies
   * outside the box of a painted layer in that chain (that paint is not under
   * it), or it is `position: fixed` over the canvas (scrolled content passes
   * under it). An `absolute` element over the canvas alone stays measured.
   */
  const escapes = (parent: Extract<Chain, { kind: 'color' }>, x: Element, st: BackdropStyle) => {
    if (!outOfFlow(st)) return false;
    if (parent.layer === null && st.position === 'fixed') return true;
    for (let p = parent.painted; p; p = p.next) if (!containedIn(p.el, x)) return true;
    return false;
  };

  const compute = (x: Element): Chain => {
    const st = readStyle(x);
    const o = opacityOf(st);
    if (x === root) return above(canvasChain(), { m: identity(o), c: [0, 0, 0, 0] }, o);
    if (x === body && canvas.kind === 'color' && canvas.from !== 'root') {
      // The body's background is the canvas already: only its opacity applies.
      return above(chainOf(root), { m: identity(o), c: [0, 0, 0, 0] }, o);
    }
    if (st.display === 'contents') {
      // No box: it paints no background, and its opacity fades nothing, so
      // what lies behind its children is what lies behind it.
      const next = paintParent(x);
      return next === null ? { kind: 'unmeasured', reason: 'escapes' } : chainOf(next);
    }
    if (hasBackgroundImage(st.backgroundImage)) return { kind: 'unmeasured', reason: 'image' };
    const bg = readBackgroundColor(st.backgroundColor);
    if (bg === null) return { kind: 'unmeasured', reason: 'unparseable' };
    const own = layerMap(premultiply(bg), o);
    if (bg.a >= 1 - OPAQUE_EPSILON && effectiveOpacity(x, view, opacityMemo, { readStyle }) === 1) {
      return {
        kind: 'color',
        map: own,
        from: 'ancestor',
        opacity: 1,
        layer: x,
        painted: { el: x, next: null },
      };
    }
    const next = paintParent(x);
    if (next === null) return { kind: 'unmeasured', reason: 'escapes' };
    const parent = chainOf(next);
    if (parent.kind === 'unmeasured') return parent;
    if (escapes(parent, x, st)) return { kind: 'unmeasured', reason: 'escapes' };
    return above(parent, own, o, bg.a > 0 ? x : null);
  };

  // One box read per element per pass, beside the style cache.
  const rects = new Map<Element, DOMRect>();
  const rectOf = (el: Element): DOMRect => {
    let r = rects.get(el);
    if (!r) {
      r = el.getBoundingClientRect();
      rects.set(el, r);
    }
    return r;
  };
  const containedIn = (layer: Element, x: Element): boolean => contains(rectOf(layer), rectOf(x));

  const chainOf = (x: Element): Chain => {
    let chain = chains.get(x);
    if (!chain) {
      resolvedNodes++;
      chain = compute(x);
      chains.set(x, chain);
    }
    return chain;
  };

  const resolve = (el: Element): ElementBackdrop => {
    const st = readStyle(el);
    let chain: Chain;
    if (el === root) chain = canvasChain();
    else {
      const parent = paintParent(el);
      if (parent === null) return { kind: 'unmeasured', reason: 'escapes' };
      chain = chainOf(parent);
    }
    if (chain.kind === 'unmeasured') return { kind: 'unmeasured', reason: chain.reason };
    if (el !== root && escapes(chain, el, st)) return { kind: 'unmeasured', reason: 'escapes' };
    const groupOpacity = Math.round(opacityOf(st) * chain.opacity * 10000) / 10000;
    // What the element's descendants see behind them: the chain applied to nothing.
    const color = rgbString(chain.map.c);
    if (groupOpacity >= 1) return { kind: 'color', color, from: chain.from, groupOpacity };
    // Faded: serve the exact chain with the element's own opacity folded in,
    // so a reader composites the element's isolated pixel through it.
    const own = compose(chain.map, { m: identity(opacityOf(st)), c: [0, 0, 0, 0] });
    return {
      kind: 'color',
      color,
      from: chain.from,
      groupOpacity,
      map: { m: own.m.map(compact), c: own.c.map(compact) },
    };
  };

  return Object.defineProperty(resolve, 'resolvedNodes', {
    get: () => resolvedNodes,
  }) as BackdropResolver;
}
