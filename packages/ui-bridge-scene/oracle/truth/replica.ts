/**
 * T2a: the contract replica. It computes, from the world alone, what
 * `domain_spec/scene-bridge` says the bridge should report. Where the contract
 * leaves an item undefined, or an answer sits within a registered tie margin,
 * the expectation is `unknown` with the reason: never a guess.
 */
import type { OracleCase, Vec3 } from '../case/schema';
import { camera, project, ray, toView, type Camera } from './camera';
import { area, convexHull, distanceToSegment, intersect, type Pt } from './clip';
import { CENTROID_CAP, gridPoints, occlusionFromCounts, type Rect } from './contract-grid';
import { scale, add } from './math';
import {
  bodies,
  hit,
  outlineEdges,
  projectFace,
  faces,
  triangleSets,
  worldAabbCorners,
  type Body,
} from './geometry';

/** `among` is set where the contract fixes a set of answers but not which one. */
export type Expect<T> = { known: true; value: T } | { known: false; reason: string; among?: T[] };
export const known = <T>(value: T): Expect<T> => ({ known: true, value });
export const unknown = <T = never>(reason: string): Expect<T> => ({ known: false, reason });
const undefinedItem = <T>(item: string): Expect<T> => unknown(`contract_undefined:${item}`);

export type Visibility =
  | 'visible'
  | 'occluded'
  | 'offscreen'
  | 'unmeasured'
  | 'hidden'
  | 'sub-pixel';

export interface EntityTruth {
  bounds: Expect<Rect | null>;
  visibility: Expect<Visibility>;
  occludedPct: Expect<number | null>;
  occludedBy: Expect<string | null>;
}

export interface Margins {
  /** `vis.sample_edge_tie`, device px. */
  sampleEdge: number;
  /** `vis.depth_tie_rel`, relative. */
  depthRel: number;
  /** `pick.interior_margin`, CSS px. */
  pickInterior: number;
}

export interface World {
  c: OracleCase;
  cam: Camera;
  bodies: Body[];
  margins: Margins;
}

export function world(c: OracleCase, margins: Margins): World {
  return { c, cam: camera(c.camera, c.canvas), bodies: bodies(c), margins };
}

const canvasRect = (w: World): Pt[] => {
  const { left, top, width, height } = w.c.canvas;
  return [
    [left, top],
    [left + width, top],
    [left + width, top + height],
    [left, top + height],
  ];
};

type Frustum =
  | { kind: 'behind' }
  | { kind: 'straddle-near' }
  | { kind: 'outside' }
  | { kind: 'in'; rect: Rect; clipped: Rect | null; farStraddle: boolean; hullMisses: boolean };

/** Where an entity's world box stands against the camera and canvas. */
export function placement(w: World, b: Body): Frustum {
  const { cam } = w;
  const view = worldAabbCorners(b).map((p) => toView(cam, p));
  const { near, far } = cam.spec;
  if (view.every((v) => v[2] <= 0)) return { kind: 'behind' };
  const nearOut = view.filter((v) => v[2] < near).length;
  if (nearOut === 8) return { kind: 'outside' };
  if (nearOut > 0) return { kind: 'straddle-near' };
  if (view.every((v) => v[2] > far)) return { kind: 'outside' };
  const persp = cam.spec.type === 'perspective';
  const sides: ((v: Vec3) => number)[] = [
    (v) => (persp ? v[2] : 1) * cam.halfW - v[0],
    (v) => (persp ? v[2] : 1) * cam.halfW + v[0],
    (v) => (persp ? v[2] : 1) * cam.halfH - v[1],
    (v) => (persp ? v[2] : 1) * cam.halfH + v[1],
  ];
  if (sides.some((inside) => view.every((v) => inside(v) < 0))) return { kind: 'outside' };
  const pts = worldAabbCorners(b).map((p) => project(cam, p));
  const x0 = Math.min(...pts.map((p) => p[0]));
  const x1 = Math.max(...pts.map((p) => p[0]));
  const y0 = Math.min(...pts.map((p) => p[1]));
  const y1 = Math.max(...pts.map((p) => p[1]));
  const rect: Rect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  const { left, top, width, height } = w.c.canvas;
  const cx0 = Math.max(x0, left);
  const cy0 = Math.max(y0, top);
  const cx1 = Math.min(x1, left + width);
  const cy1 = Math.min(y1, top + height);
  const clipped =
    cx1 > cx0 && cy1 > cy0 ? { x: cx0, y: cy0, width: cx1 - cx0, height: cy1 - cy0 } : null;
  return {
    kind: 'in',
    rect,
    clipped,
    farStraddle: view.some((v) => v[2] > far),
    hullMisses: clipped !== null && area(intersect(convexHull(pts), canvasRect(w))) < 1e-9,
  };
}

interface Cast {
  own: number;
  blocker: Body | null;
  tie: string | null;
}

/** One sample ray: the entity's own depth and the first surface in front of it. */
function cast(w: World, self: Body, sx: number, sy: number): Cast | null {
  const { origin, dir } = ray(w.cam, sx, sy);
  const own = hit(self, origin, dir);
  if (own === null) return null;
  let blocker: Body | null = null;
  let best = own;
  let tie: string | null = own < w.cam.spec.near ? 'contract_undefined:near-plane straddle' : null;
  for (const b of w.bodies) {
    if (b === self || !b.visible || b.gpuDriven || !b.occludes) continue;
    const t = hit(b, origin, dir);
    if (t === null) continue;
    if (Math.abs(t - own) <= w.margins.depthRel * own) tie = 'tie:depth';
    else if (t < best) {
      best = t;
      blocker = b;
    }
  }
  if (blocker && best < w.cam.spec.near) tie = 'contract_undefined:near-plane straddle';
  return { own, blocker, tie };
}

/** Whether a sample sits within the tie margin of any outline that could change it. */
function edgeTie(w: World, self: Body, edges: [Pt, Pt][], p: Pt): boolean {
  const limit = w.margins.sampleEdge / w.c.canvas.dpr;
  return edges.some(([a, b]) => distanceToSegment(p, a, b) <= limit);
}

interface Tally {
  counted: number;
  blocked: number;
  names: Map<string, number>;
  tie: string | null;
}

function tally(w: World, self: Body, points: Pt[], edges: [Pt, Pt][]): Tally {
  const out: Tally = { counted: 0, blocked: 0, names: new Map(), tie: null };
  for (const p of points) {
    if (edgeTie(w, self, edges, p)) out.tie ??= 'tie:sample-edge';
    const c = cast(w, self, p[0], p[1]);
    if (!c) continue;
    out.counted++;
    out.tie ??= c.tie;
    if (c.blocker) {
      out.blocked++;
      out.names.set(c.blocker.name, (out.names.get(c.blocker.name) ?? 0) + 1);
    }
  }
  return out;
}

function fromTally(t: Tally): Omit<EntityTruth, 'bounds'> {
  const o = occlusionFromCounts(t.counted, t.blocked);
  const max = Math.max(0, ...t.names.values());
  const top = [...t.names].filter(([, n]) => n === max).map(([name]) => name);
  return {
    visibility: known(o.visibility),
    occludedPct: known(o.occludedPct),
    // SB-C5 compares the argmax set; which of a tie is served is open.
    occludedBy:
      top.length > 1
        ? { known: false, reason: 'contract_undefined:tie-break', among: top.sort() }
        : known(t.blocked === 0 ? null : top[0]),
  };
}

function every(e: Expect<never>): Omit<EntityTruth, 'bounds'> {
  return { visibility: e, occludedPct: e, occludedBy: e };
}

const plain = (v: Visibility): Omit<EntityTruth, 'bounds'> => ({
  visibility: known(v),
  occludedPct: known(null),
  occludedBy: known(null),
});

/**
 * Rays through triangle centroids, for an entity no grid ray met. The contract
 * names neither the box's face diagonal nor whether a centroid off the canvas
 * is sampled, so every reading is computed and they must agree.
 */
function centroidTally(w: World, self: Body, edges: [Pt, Pt][]): Omit<EntityTruth, 'bounds'> {
  const results: Tally[] = [];
  const { left, top, width, height } = w.c.canvas;
  const onCanvas = ([x, y]: Pt) => x >= left && x <= left + width && y >= top && y <= top + height;
  for (const tris of triangleSets(self)) {
    if (tris.length > CENTROID_CAP) return every(undefinedItem('centroid sample beyond the cap'));
    const points: Pt[] = [];
    for (const [a, b, c] of tris) {
      const centre = scale(add(add(a, b), c), 1 / 3);
      if (toView(w.cam, centre)[2] < w.cam.spec.near) {
        return every(undefinedItem('near-plane straddle'));
      }
      points.push(project(w.cam, centre));
    }
    results.push(tally(w, self, points, edges));
    results.push(tally(w, self, points.filter(onCanvas), edges));
  }
  const tie = results.find((r) => r.tie)?.tie;
  if (tie) return every(unknown(tie));
  const answers = results.map((r) => JSON.stringify(fromTally(r)));
  if (new Set(answers).size > 1) return every(undefinedItem('centroid sample set'));
  return fromTally(results[0]);
}

export function entityTruth(w: World, self: Body): EntityTruth {
  const where = placement(w, self);
  const offCanvas = where.kind !== 'in' || where.clipped === null;

  if (!self.visible) {
    return {
      bounds: known(null),
      ...(offCanvas ? every(undefinedItem('hidden-offscreen precedence')) : plain('hidden')),
    };
  }

  if (where.kind === 'behind' || where.kind === 'straddle-near') {
    const item = where.kind === 'behind' ? 'behind the camera' : 'near-plane straddle';
    return {
      bounds: undefinedItem(item),
      ...(self.gpuDriven
        ? every(undefinedItem('gpuDriven precedence'))
        : where.kind === 'behind'
          ? plain('offscreen')
          : every(undefinedItem('near-plane straddle'))),
    };
  }

  if (where.kind === 'outside' || where.clipped === null) {
    return {
      bounds: known(null),
      ...(self.gpuDriven ? every(undefinedItem('gpuDriven precedence')) : plain('offscreen')),
    };
  }

  const { rect, clipped } = where;
  const bounds: Expect<Rect | null> = known(clipped);
  if (where.hullMisses) return { bounds, ...every(undefinedItem('frustum test')) };
  if (where.farStraddle) return { bounds, ...every(undefinedItem('far-plane straddle')) };

  const small = (r: Rect) => r.width <= 1 && r.height <= 1;
  const nearOne = [rect.width, rect.height].some((n) => Math.abs(n - 1) <= 0.002);
  if (nearOne) return { bounds, ...every(unknown('tie:sub-pixel')) };
  if (small(clipped)) {
    if (!small(rect)) return { bounds, ...every(undefinedItem('sub-pixel after clipping')) };
    return {
      bounds,
      ...(self.gpuDriven ? every(undefinedItem('gpuDriven precedence')) : plain('sub-pixel')),
    };
  }
  if (self.gpuDriven) return { bounds, ...plain('unmeasured') };

  const others = w.bodies.filter((b) => b === self || (b.visible && !b.gpuDriven && b.occludes));
  const edges = others.flatMap((b) => outlineEdges(w.cam, b));
  const grid = tally(w, self, gridPoints(clipped), edges);
  if (grid.tie) return { bounds, ...every(unknown(grid.tie)) };
  if (grid.counted === 0) return { bounds, ...centroidTally(w, self, edges) };
  return { bounds, ...fromTally(grid) };
}

/** SB-C6: the entity owning the nearest surface under the point, or `null`. */
export function pickTruth(w: World, x: number, y: number): Expect<string | null> {
  const { origin, dir } = ray(w.cam, x, y);
  let best: Body | null = null;
  let depth = Infinity;
  let hiddenDepth = Infinity;
  for (const b of w.bodies) {
    if (b.gpuDriven) continue;
    const t = hit(b, origin, dir);
    if (t === null) continue;
    if (!b.visible) hiddenDepth = Math.min(hiddenDepth, t);
    else if (t < depth) {
      depth = t;
      best = b;
    }
  }
  // A point within the margin of any outline is not an interior point.
  for (const b of w.bodies) {
    if (!b.visible || b.gpuDriven) continue;
    if (
      outlineEdges(w.cam, b).some(
        ([p, q]) => distanceToSegment([x, y], p, q) < w.margins.pickInterior
      )
    ) {
      return unknown('tie:pick-margin');
    }
  }
  if (hiddenDepth < depth) return undefinedItem('hidden entities');
  if (depth < w.cam.spec.near) return undefinedItem('near-plane straddle');
  return known(best?.entity ?? null);
}

/** Screen points of an entity's faces, for diagnostics. */
export function projectedFaces(w: World, b: Body): Pt[][] {
  return faces(b).map((f) => projectFace(w.cam, f));
}

/** The nearest distance, in device px, from any grid sample to any outline. */
export function sampleClearance(w: World): number {
  let best = Infinity;
  const edges = w.bodies
    .filter((b) => b.visible && !b.gpuDriven && b.occludes)
    .flatMap((b) => outlineEdges(w.cam, b));
  for (const b of w.bodies) {
    if (b.entity === null || !b.visible || b.gpuDriven) continue;
    const where = placement(w, b);
    if (where.kind !== 'in' || !where.clipped) continue;
    for (const p of gridPoints(where.clipped)) {
      for (const [a, c] of edges) {
        best = Math.min(best, distanceToSegment(p, a, c) * w.c.canvas.dpr);
      }
    }
  }
  return best;
}

export function truth(w: World): Map<string, EntityTruth> {
  return new Map(
    w.bodies.filter((b) => b.entity !== null).map((b) => [b.entity!, entityTruth(w, b)])
  );
}
