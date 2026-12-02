/**
 * The in-page backdrop reader `/design/evaluate` collects beside each
 * element's structure (`ElementStructure.backdrop`): what is painted BEHIND an
 * element, so `wcagContrastCompliance` and `saturationConsistency` read the
 * page's own backdrop instead of an assumed white page.
 *
 * The walk steps by `paintParent` (the flat tree: a slotted element's parent
 * is its slot; a top-layer element has none) and composites each layer's
 * `background-color` and `opacity` under what it has, premultiplied, until the
 * composite is opaque at a layer with no `opacity < 1` at or above it. It stops
 * BEFORE `body` / `html` and hands over to `pageCanvas`, which folds the root,
 * then the body, over the Canvas colour once. A `background-image` on any
 * layer reached is `image`, a colour outside the grammar is `unparseable`, and
 * an out-of-flow element (the element itself, or one in the walk below the
 * resolved layer) outside the resolved layer's box is `escapes` — what paints
 * under it may not be an ancestor. The element's own background is NOT folded
 * in; the metrics composite it, so the own / ancestor split stays visible.
 */

import type { ElementBackdrop } from '../core/types';
import { effectiveOpacity, paintParent } from '../core/composed-tree';
import { hasBackgroundImage, pageCanvas } from '../core/page-canvas';
import { parseColor, type RGBA } from '../specs/color-utils';

/** The style fields the walk reads. */
type BackdropStyle = Pick<
  CSSStyleDeclaration,
  'backgroundColor' | 'backgroundImage' | 'colorScheme' | 'opacity' | 'position'
>;

/** A premultiplied colour. */
interface Premul {
  r: number;
  g: number;
  b: number;
  a: number;
}

const CLEAR: Premul = { r: 0, g: 0, b: 0, a: 0 };

/** Porter-Duff source-over, premultiplied. */
function over(src: Premul, dst: Premul): Premul {
  const k = 1 - src.a;
  return { r: src.r + dst.r * k, g: src.g + dst.g * k, b: src.b + dst.b * k, a: src.a + dst.a * k };
}

function premultiply(c: RGBA): Premul {
  return { r: c.r * c.a, g: c.g * c.a, b: c.b * c.a, a: c.a };
}

function scale(p: Premul, f: number): Premul {
  return { r: p.r * f, g: p.g * f, b: p.b * f, a: p.a * f };
}

/** Alpha within this of 1 is opaque (float drift from compositing). */
const OPAQUE_EPSILON = 1e-6;
/** A box edge may sit this far outside the layer's box and still be inside. */
const CONTAIN_TOLERANCE_PX = 1;

function rgbString(p: Premul): string {
  // `p.a` is 1 here, so the premultiplied channels are the colour.
  const c = (v: number) => Math.round(Math.min(255, Math.max(0, v)));
  return `rgb(${c(p.r)}, ${c(p.g)}, ${c(p.b)})`;
}

function opacityOf(st: BackdropStyle): number {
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

/** What a paint parent's chain resolves to, for any child that paints nothing itself. */
type Chain =
  | {
      kind: 'color';
      color: string;
      from: 'ancestor' | 'canvas' | 'canvasDefault';
      /** Product of the opacities walked, from the paint parent to the resolved layer. */
      opacity: number;
      /** The resolved layer; null for the canvas (it has no box, nothing escapes it). */
      layer: Element | null;
    }
  | { kind: 'unmeasured'; reason: 'image' | 'unparseable' | 'escapes' };

/** The page canvas, premultiplied (opaque), or why it is unreadable. */
type PageBase =
  | { kind: 'color'; under: Premul; from: 'canvas' | 'canvasDefault' }
  | { kind: 'unmeasured'; reason: 'image' | 'unparseable' };

/**
 * A resolver for one collection pass: `(el) => ElementBackdrop`. Every style
 * read goes through one per-pass cache (the `readStyle` hook
 * `effectiveOpacity` takes), and each paint parent's chain is memoised, so
 * 500 siblings under one painted parent read that parent's style once. Scope
 * it to ONE pass: styles may change between collections.
 */
export function backdropResolver(doc: Document = document): (el: Element) => ElementBackdrop {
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
  let canvas: PageBase | null = null;

  const pageBase = (): PageBase => {
    if (canvas) return canvas;
    const c = pageCanvas(doc, readStyle);
    canvas =
      c.kind === 'unreadable'
        ? { kind: 'unmeasured', reason: c.reason }
        : {
            kind: 'color',
            under: premultiply(c.rgba),
            from: c.from === 'canvasDefault' ? 'canvasDefault' : 'canvas',
          };
    return canvas;
  };

  /** `acc` (premultiplied, what the walk gathered) over the page base. */
  const onPage = (acc: Premul, opacity: number): Chain => {
    const base = pageBase();
    if (base.kind === 'unmeasured') return base;
    const color = rgbString(over(acc, base.under));
    return { kind: 'color', color, from: base.from, opacity, layer: null };
  };

  const isPage = (el: Element): boolean => el === doc.body || el === doc.documentElement;

  /** Walk from `start` (a paint parent) up to an opaque layer or the canvas. */
  const walk = (start: Element): Chain => {
    let acc = CLEAR;
    let opacity = 1;
    const floating: Element[] = [];
    for (let x: Element | null = start; ; x = paintParent(x)) {
      if (x === null) return { kind: 'unmeasured', reason: 'escapes' };
      if (isPage(x)) return onPage(acc, opacity);
      const st = readStyle(x);
      if (hasBackgroundImage(st.backgroundImage)) return { kind: 'unmeasured', reason: 'image' };
      const raw = typeof st.backgroundColor === 'string' ? st.backgroundColor.trim() : '';
      const bg = raw === '' ? { r: 0, g: 0, b: 0, a: 0 } : parseColor(raw);
      if (bg === null) return { kind: 'unmeasured', reason: 'unparseable' };
      const o = opacityOf(st);
      acc = scale(over(acc, premultiply(bg)), o);
      opacity *= o;
      if (
        acc.a >= 1 - OPAQUE_EPSILON &&
        effectiveOpacity(x, view, opacityMemo, { readStyle }) === 1
      ) {
        const box = x.getBoundingClientRect();
        for (const f of floating) {
          if (!contains(box, f.getBoundingClientRect())) {
            return { kind: 'unmeasured', reason: 'escapes' };
          }
        }
        return { kind: 'color', color: rgbString(acc), from: 'ancestor', opacity, layer: x };
      }
      if (outOfFlow(st)) floating.push(x);
    }
  };

  const chainOf = (parent: Element): Chain => {
    let chain = chains.get(parent);
    if (!chain) {
      chain = walk(parent);
      chains.set(parent, chain);
    }
    return chain;
  };

  return (el: Element): ElementBackdrop => {
    let chain: Chain;
    if (isPage(el)) chain = onPage(CLEAR, 1);
    else {
      const parent = paintParent(el);
      if (parent === null) return { kind: 'unmeasured', reason: 'escapes' };
      chain = isPage(parent) ? onPage(CLEAR, 1) : chainOf(parent);
    }
    if (chain.kind === 'unmeasured') return { kind: 'unmeasured', reason: chain.reason };
    const st = readStyle(el);
    if (
      chain.layer !== null &&
      outOfFlow(st) &&
      !contains(chain.layer.getBoundingClientRect(), el.getBoundingClientRect())
    ) {
      return { kind: 'unmeasured', reason: 'escapes' };
    }
    const groupOpacity = Math.round(opacityOf(st) * chain.opacity * 10000) / 10000;
    return { kind: 'color', color: chain.color, from: chain.from, groupOpacity };
  };
}
