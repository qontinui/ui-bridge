/** 2D convex polygon operations (screen space), used by the exact-area tier. */
export type Pt = [number, number];

/** Keeps the part of `poly` where `a*x + b*y + c >= 0`. */
export function clipHalfPlane(poly: Pt[], a: number, b: number, c: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const fp = a * p[0] + b * p[1] + c;
    const fq = a * q[0] + b * q[1] + c;
    if (fp >= 0) out.push(p);
    if ((fp > 0 && fq < 0) || (fp < 0 && fq > 0)) {
      const t = fp / (fp - fq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  return out;
}

/** Whether an edge of `p` has all of `q` on its outer side. A segment has two edges. */
const parts = (p: Pt[], q: Pt[]): boolean =>
  p.some((_, i) => {
    const [a, b, c] = inward(p, i);
    if (Math.abs(a) + Math.abs(b) < 1e-9) return false;
    return q.every(([x, y]) => a * x + b * y + c <= 0);
  });

/**
 * Whether two convex outlines, wound as `convexHull` winds them, share no
 * interior point. Touching is disjoint. Either may have no area.
 */
export const disjoint = (p: Pt[], q: Pt[]): boolean => parts(p, q) || parts(q, p);

export function signedArea(poly: Pt[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return s / 2;
}

export const area = (poly: Pt[]): number => Math.abs(signedArea(poly));

/** Edge `i` of a positively oriented polygon as an inward half plane. */
function inward(poly: Pt[], i: number): [number, number, number] {
  const p = poly[i];
  const q = poly[(i + 1) % poly.length];
  const a = -(q[1] - p[1]);
  const b = q[0] - p[0];
  return [a, b, -(a * p[0] + b * p[1])];
}

const ccw = (poly: Pt[]): Pt[] => (signedArea(poly) < 0 ? [...poly].reverse() : poly);

const MIN_AREA = 1e-9;

/** `p` minus the convex polygon `q`, as disjoint convex pieces. */
export function subtract(p: Pt[], q: Pt[]): Pt[][] {
  if (area(q) < MIN_AREA) return [p];
  const cut = ccw(q);
  const pieces: Pt[][] = [];
  let rest = p;
  for (let i = 0; i < cut.length && rest.length >= 3; i++) {
    const [a, b, c] = inward(cut, i);
    // A repeated vertex makes a zero-length edge, which bounds nothing.
    if (Math.abs(a) + Math.abs(b) < 1e-9) continue;
    const outside = clipHalfPlane(rest, -a, -b, -c);
    if (area(outside) > MIN_AREA) pieces.push(outside);
    rest = clipHalfPlane(rest, a, b, c);
  }
  return pieces;
}

export function intersect(p: Pt[], q: Pt[]): Pt[] {
  if (area(q) < MIN_AREA) return [];
  const cut = ccw(q);
  let rest = p;
  for (let i = 0; i < cut.length && rest.length >= 3; i++) {
    const [a, b, c] = inward(cut, i);
    if (Math.abs(a) + Math.abs(b) < 1e-9) continue;
    rest = clipHalfPlane(rest, a, b, c);
  }
  return rest;
}

/** The union of convex polygons as disjoint convex pieces. */
export function union(polys: Pt[][]): Pt[][] {
  const out: Pt[][] = [];
  for (const poly of polys) {
    if (area(poly) < MIN_AREA) continue;
    let fresh: Pt[][] = [poly];
    for (const have of out) fresh = fresh.flatMap((f) => subtract(f, have));
    out.push(...fresh);
  }
  return out;
}

export const totalArea = (pieces: Pt[][]): number => pieces.reduce((s, p) => s + area(p), 0);

export function convexHull(points: Pt[]): Pt[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const half = (list: Pt[]): Pt[] => {
    const h: Pt[] = [];
    for (const p of list) {
      while (h.length >= 2) {
        const [o, a] = [h[h.length - 2], h[h.length - 1]];
        if ((a[0] - o[0]) * (p[1] - o[1]) - (a[1] - o[1]) * (p[0] - o[0]) > 0) break;
        h.pop();
      }
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...half(pts), ...half(pts.reverse())];
}

export function distanceToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t =
    len === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
