/**
 * How an element's own coordinates are drawn into the viewport by the CSS 2D
 * transforms and zooms from it up: which way each axis runs and how far it is
 * stretched. Read from computed styles, because no layout API says which way a
 * bounding rectangle was flipped or turned.
 */

import { composedParent, paintParent } from '../core/composed-tree';
import { pxValue, transformable, type StyleReader } from './clip-measure';

/**
 * The 2D transform functions a box's computed `translate`, `rotate`, `scale`
 * and `transform` apply, in the order CSS applies them, a percentage
 * `translate` resolved against the box's `size`: '' for none, null for one
 * that is not 2D (a 3D rotation, a z translation or scale, a `matrix3d`) or
 * not read here (a `calc()` translate). With no `size` the translate is left
 * out: the list then stretches and turns as the box's does, but moves
 * nothing.
 */
export function transformList(
  st: CSSStyleDeclaration,
  size: { w: number; h: number } | null
): string | null {
  // A property's values, split at the spaces between them, not at those
  // inside a function such as `calc()`.
  const value = (prop: string): string[] => {
    const v = st.getPropertyValue(prop).trim();
    if (v === '' || v === 'none') return [];
    const parts = [''];
    let depth = 0;
    for (const ch of v) {
      depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
      if (depth > 0 || !/\s/.test(ch)) parts[parts.length - 1] += ch;
      else if (parts[parts.length - 1] !== '') parts.push('');
    }
    return parts;
  };
  // A translate length in px; a percentage is of the box's size on its axis.
  const length = (v: string, along: number): string | null => {
    const n = v.endsWith('%') ? (Number(v.slice(0, -1)) * along) / 100 : pxValue(v);
    return Number.isFinite(n) ? `${n}px` : null;
  };
  const fns: string[] = [];
  const t = value('translate');
  if (t.length > 2 && pxValue(t[2]) !== 0) return null;
  if (t.length > 0 && size) {
    const x = length(t[0], size.w);
    const y = length(t[1] ?? '0px', size.h);
    if (x === null || y === null) return null;
    fns.push(`translate(${x}, ${y})`);
  }
  const r = value('rotate');
  if (r.length > 1 && !(r.length === 2 && r[0] === 'z')) return null;
  if (r.length > 0) fns.push(`rotate(${r[r.length - 1]})`);
  const s = value('scale');
  if (s.length > 2 && Number(s[2]) !== 1) return null;
  if (s.length > 0) fns.push(`scale(${s[0]}, ${s[1] ?? s[0]})`);
  const transform = st.transform ?? '';
  if (transform.startsWith('matrix3d')) return null;
  if (transform !== '' && transform !== 'none') fns.push(transform);
  return fns.join(' ');
}

/** The 2D linear part of a transform: `x' = a·x + c·y`, `y' = b·x + d·y`. */
export interface Linear {
  a: number;
  b: number;
  c: number;
  d: number;
}

export const NO_TRANSFORM: Linear = { a: 1, b: 0, c: 0, d: 1 };

/** `outer` applied after `inner`. */
export function composeLinear(outer: Linear, inner: Linear): Linear {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
  };
}

/** A box's own `zoom`: 1 for none, or for a value that is not a positive number. */
export function zoomOf(st: CSSStyleDeclaration): number {
  const z = Number(st.getPropertyValue('zoom'));
  return z > 0 ? z : 1;
}

/**
 * How a box draws what it holds: the linear part of its own 2D transform
 * (its computed `rotate`, `scale` and `transform`; a `translate` only moves
 * it), at its own `zoom`. A box no transform applies to (`transformed`
 * false: a plain inline box, `display: contents`) draws it at its zoom
 * alone. Null for one this cannot read: a 3D one, a motion path
 * (`offset-path`).
 */
function ownLinear(st: CSSStyleDeclaration, transformed: boolean): Linear | null {
  if (!transformed) {
    const zoom = zoomOf(st);
    return { a: zoom, b: 0, c: 0, d: zoom };
  }
  const path = st.getPropertyValue('offset-path').trim();
  if (path !== '' && path !== 'none') return null;
  const zoom = zoomOf(st);
  const list = transformList(st, null);
  if (list === null) return null;
  if (list === '') return { a: zoom, b: 0, c: 0, d: zoom };
  if (typeof DOMMatrixReadOnly === 'undefined') return null;
  try {
    const m = new DOMMatrixReadOnly(list);
    // A zoom scales evenly, so before the transform or after is the same.
    return m.is2D ? { a: m.a * zoom, b: m.b * zoom, c: m.c * zoom, d: m.d * zoom } : null;
  } catch {
    return null;
  }
}

/** Reads an element's {@link Linear}, or null when one of its transforms is not read. */
export type LinearReader = (el: Element) => Linear | null;

/**
 * A reader of how an element's own coordinates are drawn into the viewport,
 * less where: the linear parts of its own 2D transform and zoom and of every
 * ancestor's, composed (outermost last), up to the top layer, which draws an
 * element at the zoom it inherits alone (`inTopLayer`). Null when one of them
 * is not read ({@link ownLinear}). It keeps what it reads, so it lasts for one
 * measurement of the page.
 */
export function linearReader(style: StyleReader): LinearReader {
  const linears = new Map<Element, Linear | null>();
  /** The zoom `el` inherits from its ancestors, as a linear map. */
  const zoomAbove = (el: Element): Linear => {
    let zoom = 1;
    for (let a = composedParent(el); a; a = composedParent(a)) zoom *= zoomOf(style(a));
    return { a: zoom, b: 0, c: 0, d: zoom };
  };
  return (el) => {
    const chain: Element[] = [];
    let at: Element | null = el;
    while (at && !linears.has(at)) {
      chain.push(at);
      at = paintParent(at);
    }
    const top = chain[chain.length - 1];
    let outer: Linear | null = at ? (linears.get(at) ?? null) : top ? zoomAbove(top) : NO_TRANSFORM;
    for (let i = chain.length - 1; i >= 0; i--) {
      const st = style(chain[i]);
      const own = outer ? ownLinear(st, transformable(chain[i], st)) : null;
      outer = outer && own ? composeLinear(outer, own) : null;
      linears.set(chain[i], outer);
    }
    return outer;
  };
}
