/**
 * Projection: an entity's world bounds to a screen rect.
 *
 * The rect is the screen bounding box of the entity's world-space bounding
 * box, with the box clipped against the camera's near plane first (a box that
 * straddles the camera would otherwise project through infinity), then clipped
 * to the canvas, then offset by the canvas's place in the viewport. CSS pixels,
 * rounded to 0.01.
 */
import { Box3, Frustum, Matrix4, Vector3, type Camera, type Object3D } from 'three';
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

/** Whether `box` meets the camera's view volume (the far plane included). */
export function inFrustum(box: Box3, camera: Camera): boolean {
  const frustum = new Frustum().setFromProjectionMatrix(
    new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  );
  return frustum.intersectsBox(box);
}

/**
 * The canvas-relative screen rect of `box` (before the viewport offset),
 * clipped to the canvas; `null` when nothing of it lies in front of the near
 * plane or inside the canvas.
 */
export function projectBoxToCanvas(
  box: Box3,
  camera: Camera,
  frame: CanvasFrame
): ScreenRect | null {
  const near = (camera as { near?: number }).near ?? 0;
  // Corners in view space: the camera looks down -z, so in front of the near
  // plane means z <= -near.
  const corners: Vector3[] = [];
  for (let i = 0; i < 8; i++) {
    corners.push(
      new Vector3(
        i & 1 ? box.max.x : box.min.x,
        i & 2 ? box.max.y : box.min.y,
        i & 4 ? box.max.z : box.min.z
      ).applyMatrix4(camera.matrixWorldInverse)
    );
  }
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
  if (!(maxX > minX && maxY > minY)) return null;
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
