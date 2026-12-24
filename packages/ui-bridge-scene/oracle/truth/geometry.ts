/**
 * The world's surfaces flattened into world space, and ray casts against them:
 * a slab test for boxes, a plane test for planes, Moller-Trumbore for meshes.
 * Surfaces are two-sided: the contract names "the first surface the ray meets".
 */
import type { Group, OracleCase, Surface, Vec3 } from '../case/schema';
import {
  apply,
  applyLinear,
  compose,
  cross,
  dot,
  fromTransform,
  IDENTITY,
  invert,
  sub,
} from './math';
import type { Affine } from './math';
import { toView, viewToScreen, type Camera } from './camera';
import { convexHull, type Pt } from './clip';

export interface Body {
  /** The served name: the entity id, else the scenery's three.js name. */
  name: string;
  /** The entity id, or `null` for scenery. */
  entity: string | null;
  geometry: Surface['geometry'];
  world: Affine;
  inverse: Affine;
  visible: boolean;
  occludes: boolean;
  gpuDriven: boolean;
}

function groupState(
  groups: Map<string, Group>,
  id: string | undefined
): { world: Affine; visible: boolean; occludes: boolean } {
  if (id === undefined) return { world: IDENTITY, visible: true, occludes: true };
  const g = groups.get(id)!;
  const up = groupState(groups, g.parent);
  return {
    world: compose(up.world, fromTransform(g.transform)),
    visible: up.visible && g.visible !== false,
    occludes: up.occludes && g.occludes !== false,
  };
}

export function bodies(c: OracleCase): Body[] {
  const groups = new Map(c.groups.map((g) => [g.id, g]));
  const one = (s: Surface, name: string, entity: string | null, gpuDriven: boolean): Body => {
    const up = groupState(groups, s.parent);
    const world = compose(up.world, fromTransform(s.transform));
    const inverse = invert(world);
    if (!inverse) throw new Error(`singular transform on ${name}`);
    return {
      name,
      entity,
      geometry: s.geometry,
      world,
      inverse,
      visible: up.visible && s.visible !== false,
      occludes: up.occludes && s.occludes !== false,
      gpuDriven,
    };
  };
  return [
    ...c.entities.map((e) => one(e, e.id, e.id, e.gpuDriven === true)),
    ...c.scenery.map((s) => one(s, s.name, null, false)),
  ];
}

function localCorners(g: Surface['geometry']): Vec3[] {
  let min: Vec3;
  let max: Vec3;
  if (g.type === 'box') {
    min = [-g.size[0] / 2, -g.size[1] / 2, -g.size[2] / 2];
    max = [g.size[0] / 2, g.size[1] / 2, g.size[2] / 2];
  } else if (g.type === 'plane') {
    min = [-g.size[0] / 2, -g.size[1] / 2, 0];
    max = [g.size[0] / 2, g.size[1] / 2, 0];
  } else {
    min = [0, 1, 2].map((i) => Math.min(...g.vertices.map((v) => v[i]))) as Vec3;
    max = [0, 1, 2].map((i) => Math.max(...g.vertices.map((v) => v[i]))) as Vec3;
  }
  const out: Vec3[] = [];
  for (let k = 0; k < 8; k++) {
    out.push([k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]]);
  }
  return out;
}

/** The 8 corners of the axis-aligned box of the transformed local box (SB-C2). */
export function worldAabbCorners(b: Body): Vec3[] {
  const pts = localCorners(b.geometry).map((p) => apply(b.world, p));
  const min = [0, 1, 2].map((i) => Math.min(...pts.map((p) => p[i])));
  const max = [0, 1, 2].map((i) => Math.max(...pts.map((p) => p[i])));
  const out: Vec3[] = [];
  for (let k = 0; k < 8; k++) {
    out.push([k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]]);
  }
  return out;
}

const BOX_FACES = [
  [0, 1, 3, 2],
  [4, 6, 7, 5],
  [0, 4, 5, 1],
  [2, 3, 7, 6],
  [0, 2, 6, 4],
  [1, 5, 7, 3],
];

/** World-space convex faces of a surface. */
export function faces(b: Body): Vec3[][] {
  const g = b.geometry;
  if (g.type === 'mesh') {
    return g.indices.map((tri) => tri.map((i) => apply(b.world, g.vertices[i])));
  }
  const c = localCorners(g).map((p) => apply(b.world, p));
  if (g.type === 'plane') return [[c[0], c[1], c[3], c[2]]];
  return BOX_FACES.map((f) => f.map((i) => c[i]));
}

/**
 * The triangles of a surface, for the triangle-centroid fallback. A box's face
 * diagonal is not world-declared, so both choices are returned.
 */
export function triangleSets(b: Body): Vec3[][][] {
  if (b.geometry.type === 'mesh') return [faces(b)];
  const split = (a: 0 | 1) =>
    faces(b).flatMap((q) =>
      a === 0
        ? [
            [q[0], q[1], q[2]],
            [q[0], q[2], q[3]],
          ]
        : [
            [q[0], q[1], q[3]],
            [q[1], q[2], q[3]],
          ]
    );
  return [split(0), split(1)];
}

/** Nearest positive ray parameter, or `null`. */
export function hit(b: Body, origin: Vec3, dir: Vec3): number | null {
  const g = b.geometry;
  if (g.type === 'mesh') {
    let best: number | null = null;
    for (const [p0, p1, p2] of faces(b)) {
      const e1 = sub(p1, p0);
      const e2 = sub(p2, p0);
      const pv = cross(dir, e2);
      const det = dot(e1, pv);
      if (det === 0) continue;
      const tv = sub(origin, p0);
      const u = dot(tv, pv) / det;
      const qv = cross(tv, e1);
      const v = dot(dir, qv) / det;
      if (u < 0 || v < 0 || u + v > 1) continue;
      const t = dot(e2, qv) / det;
      if (t > 0 && (best === null || t < best)) best = t;
    }
    return best;
  }
  const o = apply(b.inverse, origin);
  const d = applyLinear(b.inverse.m, dir);
  if (g.type === 'plane') {
    if (d[2] === 0) return null;
    const t = -o[2] / d[2];
    if (t <= 0) return null;
    const inside =
      Math.abs(o[0] + t * d[0]) <= g.size[0] / 2 && Math.abs(o[1] + t * d[1]) <= g.size[1] / 2;
    return inside ? t : null;
  }
  let lo = -Infinity;
  let hi = Infinity;
  for (let i = 0; i < 3; i++) {
    const h = g.size[i] / 2;
    if (d[i] === 0) {
      if (Math.abs(o[i]) > h) return null;
      continue;
    }
    const a = (-h - o[i]) / d[i];
    const c = (h - o[i]) / d[i];
    lo = Math.max(lo, Math.min(a, c));
    hi = Math.min(hi, Math.max(a, c));
  }
  if (lo > hi || hi <= 0) return null;
  return lo > 0 ? lo : hi;
}

/** Clips a world-space polygon to the near and far planes and projects it. */
export function projectFace(cam: Camera, face: Vec3[]): Pt[] {
  let poly = face.map((p) => toView(cam, p));
  const clip = (inside: (v: Vec3) => number): void => {
    const out: Vec3[] = [];
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      const fp = inside(p);
      const fq = inside(q);
      if (fp >= 0) out.push(p);
      if ((fp > 0 && fq < 0) || (fp < 0 && fq > 0)) {
        const t = fp / (fp - fq);
        out.push([0, 1, 2].map((k) => p[k] + t * (q[k] - p[k])) as Vec3);
      }
    }
    poly = out;
  };
  clip((v) => v[2] - cam.spec.near);
  clip((v) => cam.spec.far - v[2]);
  return poly.map((v) => viewToScreen(cam, v));
}

/**
 * The outline edges of a surface on screen: the hull for a box wholly in front
 * of the near plane (convex), else every clipped face edge.
 */
export function outlineEdges(cam: Camera, b: Body): [Pt, Pt][] {
  const loop = (poly: Pt[]): [Pt, Pt][] => poly.map((p, i) => [p, poly[(i + 1) % poly.length]]);
  const all = faces(b);
  const inFront = all.every((f) => f.every((p) => toView(cam, p)[2] >= cam.spec.near));
  if (b.geometry.type === 'box' && inFront) {
    return loop(convexHull(all.flatMap((f) => projectFace(cam, f))));
  }
  return all.flatMap((f) => loop(projectFace(cam, f)));
}
