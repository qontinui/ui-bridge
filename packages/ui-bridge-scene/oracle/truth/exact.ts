/**
 * T2b: the exact occluded share of an entity's on-canvas silhouette, by
 * polygon clipping. Defined only where the case is depth-separable: each
 * blocker is wholly nearer or wholly farther wherever the two overlap.
 */
import { ray } from './camera';
import { area, intersect, subtract, totalArea, union, type Pt } from './clip';
import { faces, hit, projectFace, type Body } from './geometry';
import { known, unknown, type Expect, type World } from './replica';

const silhouette = (w: World, b: Body): Pt[][] => {
  const { left, top, width, height } = w.c.canvas;
  const canvas: Pt[] = [
    [left, top],
    [left + width, top],
    [left + width, top + height],
    [left, top + height],
  ];
  return union(
    faces(b)
      .map((f) => intersect(projectFace(w.cam, f), canvas))
      .filter((p) => p.length >= 3)
  );
};

/** Depth order of two surfaces over their screen overlap. */
function order(w: World, self: Body, other: Body, overlap: Pt[][]): 'nearer' | 'farther' | 'mixed' {
  let nearer = false;
  let farther = false;
  for (const piece of overlap) {
    const cx = piece.reduce((s, p) => s + p[0], 0) / piece.length;
    const cy = piece.reduce((s, p) => s + p[1], 0) / piece.length;
    // The centroid and points shrunk towards it from each vertex.
    const points: Pt[] = [
      [cx, cy],
      ...piece.map((p): Pt => [cx + 0.98 * (p[0] - cx), cy + 0.98 * (p[1] - cy)]),
    ];
    for (const [x, y] of points) {
      const r = ray(w.cam, x, y);
      const a = hit(self, r.origin, r.dir);
      const b = hit(other, r.origin, r.dir);
      if (a === null || b === null) continue;
      if (b < a) nearer = true;
      else farther = true;
    }
  }
  return nearer && farther ? 'mixed' : nearer ? 'nearer' : 'farther';
}

/** Percent of the entity's on-canvas silhouette covered by nearer surfaces. */
export function exactOccludedPct(w: World, self: Body): Expect<number> {
  const own = silhouette(w, self);
  const total = totalArea(own);
  if (total < 1e-6) return unknown('exact:no-silhouette');
  let visible = own;
  for (const other of w.bodies) {
    if (other === self || !other.visible || other.gpuDriven || !other.occludes) continue;
    const cover = silhouette(w, other);
    const overlap = own
      .flatMap((p) => cover.map((q) => intersect(p, q)))
      .filter((p) => area(p) > 1e-6);
    if (overlap.length === 0) continue;
    const rel = order(w, self, other, overlap);
    if (rel === 'mixed') return unknown('exact:not-depth-separable');
    if (rel === 'nearer') {
      for (const q of cover) visible = visible.flatMap((p) => subtract(p, q));
    }
  }
  return known((100 * (total - totalArea(visible))) / total);
}
