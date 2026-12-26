/**
 * Projection: an entity's world bounds to a screen rect.
 *
 * The rect is the screen bounding box of the entity's world-space bounding
 * box, with the box clipped against the camera's near plane first (a box that
 * straddles the camera would otherwise project through infinity), then clipped
 * to the canvas, then offset by the canvas's place in the viewport. CSS pixels,
 * rounded to 0.01.
 */
import {
  Box3,
  Frustum,
  Matrix4,
  Vector3,
  WebGPUCoordinateSystem,
  type Camera,
  type Object3D,
} from 'three';
import type { ScreenRect } from '../types';
import { round, type CanvasFrame } from './scene-graph';

const EDGES: Array<[number, number]> = [
  [0, 1],
  [1, 3],
  [3, 2],
  [2, 0],
  [4, 5],
  [5, 7],
  [7, 6],
  [6, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

interface Boundable {
  isMesh?: boolean;
  isLine?: boolean;
  isPoints?: boolean;
  geometry?: { boundingBox: Box3 | null; computeBoundingBox(): void };
  boundingBox?: Box3 | null;
  computeBoundingBox?: () => void;
  matrixWorld: Matrix4;
}

/**
 * The world-space bounds of the visible geometry under `root`, or `null` when
 * it has none (an empty group, or every child hidden). Instanced and skinned
 * meshes use their own `computeBoundingBox`, which covers every instance and
 * the bound pose. Geometry `skip` answers true for is left out: an undeclared
 * entity passes `drawnElsewhere`, so a declared child entity's CPU geometry is
 * not part of its bounds.
 */
export function worldBounds(root: Object3D, skip?: (object: Object3D) => boolean): Box3 | null {
  const box = new Box3();
  const part = new Box3();
  root.traverseVisible((object) => {
    const o = object as unknown as Boundable;
    if (!(o.isMesh || o.isLine || o.isPoints) || !o.geometry) return;
    if (skip?.(object)) return;
    let local: Box3 | null;
    if (typeof o.computeBoundingBox === 'function' && 'boundingBox' in o) {
      if (o.boundingBox === null) o.computeBoundingBox();
      local = o.boundingBox ?? null;
    } else {
      if (o.geometry.boundingBox === null) o.geometry.computeBoundingBox();
      local = o.geometry.boundingBox;
    }
    if (!local || local.isEmpty()) return;
    box.union(part.copy(local).applyMatrix4(o.matrixWorld));
  });
  return box.isEmpty() ? null : box;
}

/** The eight corners of `box`; bits 1, 2 and 4 of the index pick max over min on x, y and z. */
function cornersOf(box: Box3): Vector3[] {
  return Array.from(
    { length: 8 },
    (_, i) =>
      new Vector3(
        i & 1 ? box.max.x : box.min.x,
        i & 2 ? box.max.y : box.min.y,
        i & 4 ? box.max.z : box.min.z
      )
  );
}

/** World units. Two solids that overlap by less are taken to touch. */
const TOUCHING = 1e-9;
/** CSS pixels. Rounding alone gives a box seen edge-on a rect this thin. */
const SLIVER = 1e-9;
const BOX_AXES = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];

/**
 * Whether some point of `box` is strictly inside the camera's view volume, the
 * near and far planes included, so that touching it is outside.
 *
 * `Frustum.intersectsBox` tests one plane at a time. It passes a box that
 * touches a plane, and one beside a corner of the volume that no single plane
 * separates. Two convex solids are apart when some face normal of either, or
 * some cross product of an edge of each, separates them.
 */
export function inFrustum(box: Box3, camera: Camera): boolean {
  const toClip = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const { coordinateSystem, reversedDepth } = camera;
  const planes = new Frustum().setFromProjectionMatrix(toClip, coordinateSystem, reversedDepth);
  if (!planes.intersectsBox(box)) return false;
  // Near and far are at depths 0 and 1, whichever is which, except in WebGL's own -1 to 1.
  const depth0 = reversedDepth || coordinateSystem === WebGPUCoordinateSystem ? 0 : -1;
  const toWorld = toClip.clone().invert();
  const volume = cornersOf(new Box3(new Vector3(-1, -1, depth0), new Vector3(1, 1, 1))).map((v) =>
    v.applyMatrix4(toWorld)
  );
  // A projection with no far plane has no far corners to separate by.
  if (!volume.every((v) => Number.isFinite(v.x + v.y + v.z))) return true;

  const corners = cornersOf(box);
  const edge = (from: number, to: number) => new Vector3().subVectors(volume[to], volume[from]);
  const [right, up] = [edge(0, 1), edge(0, 2)];
  const sides = [edge(0, 4), edge(1, 5), edge(2, 6), edge(3, 7)];
  const cross = (a: Vector3, b: Vector3) => new Vector3().crossVectors(a, b);
  const axes = [
    ...BOX_AXES,
    cross(right, up),
    ...sides.flatMap((side) => [cross(right, side), cross(up, side)]),
    ...[right, up, ...sides].flatMap((e) => BOX_AXES.map((axis) => cross(axis, e))),
  ];
  return axes.every((axis) => {
    // Parallel edges span no plane.
    if (axis.lengthSq() < 1e-18) return true;
    axis.normalize();
    const a = corners.map((v) => v.dot(axis));
    const b = volume.map((v) => v.dot(axis));
    const overlap = Math.min(Math.max(...a) - Math.min(...b), Math.max(...b) - Math.min(...a));
    return overlap > TOUCHING;
  });
}

/**
 * The canvas-relative screen rect of `box` (before the viewport offset),
 * clipped to the canvas; `null` when nothing of it lies in front of the near
 * plane or inside the canvas, or what does has no width or no height.
 */
export function projectBoxToCanvas(
  box: Box3,
  camera: Camera,
  frame: CanvasFrame
): ScreenRect | null {
  const near = (camera as { near?: number }).near ?? 0;
  // Corners in view space: the camera looks down -z, so in front of the near
  // plane means z <= -near.
  const corners = cornersOf(box).map((v) => v.applyMatrix4(camera.matrixWorldInverse));
  const limit = -near;
  const front = (v: Vector3) => v.z <= limit; // MUTATION-SITE: oracle-near-clip
  const points: Vector3[] = corners.filter(front);
  for (const [a, b] of EDGES) {
    const p = corners[a];
    const q = corners[b];
    if (front(p) !== front(q)) {
      const t = (limit - p.z) / (q.z - p.z);
      points.push(new Vector3().lerpVectors(p, q, t));
    }
  }
  if (points.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const v of points) {
    const ndc = v.clone().applyMatrix4(camera.projectionMatrix);
    const sx = ((ndc.x + 1) / 2) * frame.width;
    const sy = ((1 - ndc.y) / 2) * frame.height; // MUTATION-SITE: oracle-y-flip
    minX = Math.min(minX, sx);
    minY = Math.min(minY, sy);
    maxX = Math.max(maxX, sx);
    maxY = Math.max(maxY, sy);
  }
  minX = Math.max(minX, 0);
  minY = Math.max(minY, 0);
  maxX = Math.min(maxX, frame.width); // MUTATION-SITE: oracle-canvas-clip
  maxY = Math.min(maxY, frame.height);
  if (!(maxX - minX > SLIVER && maxY - minY > SLIVER)) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** A canvas-relative rect in viewport CSS pixels, rounded to 0.01. */
export function toViewport(rect: ScreenRect, frame: CanvasFrame): ScreenRect {
  const x = round(rect.x + frame.left, 2); // MUTATION-SITE: oracle-viewport-offset
  const y = round(rect.y + frame.top, 2); // MUTATION-SITE: oracle-bounds-rounding
  return {
    x,
    y,
    width: round(round(rect.x + frame.left + rect.width, 2) - x, 2),
    height: round(round(rect.y + frame.top + rect.height, 2) - y, 2),
  };
}

/** A world point's canvas-relative screen position, or `null` behind the camera or off the canvas. */
export function projectPoint(
  point: Vector3,
  camera: Camera,
  frame: CanvasFrame
): { x: number; y: number } | null {
  const ndc = point.clone().project(camera);
  if (!(ndc.z >= -1 && ndc.z <= 1)) return null;
  if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) return null;
  return { x: ((ndc.x + 1) / 2) * frame.width, y: ((1 - ndc.y) / 2) * frame.height };
}
