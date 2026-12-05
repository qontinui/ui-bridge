/**
 * Picking: which entity is drawn at a viewport point.
 *
 * The nearest surface under the point decides. When it belongs to a
 * registered entity (itself or a descendant, so a child mesh of a group
 * entity picks the group), the answer is that entity's id; when it belongs to
 * nothing registered (the ground), `entityId` is `null` with the hit's
 * distance and point; when nothing is hit (the sky), `entityId` is `null` alone.
 */
import type { Camera, Object3D } from 'three';
import { SceneActionRefusal } from '../registry/refusal';
import { castThrough, round, type CanvasFrame } from './scene-graph';

export interface PickResult {
  entityId: string | null;
  distance?: number;
  point?: [number, number, number];
}

export function pickAt(
  scene: Object3D,
  camera: Camera,
  frame: CanvasFrame,
  x: number,
  y: number,
  entityOf: (object: Object3D) => string | null
): PickResult {
  const sx = x - frame.left;
  const sy = y - frame.top;
  if (!(sx >= 0 && sy >= 0 && sx < frame.width && sy < frame.height)) {
    throw new SceneActionRefusal(
      'point_outside_canvas',
      `(${x}, ${y}) is outside the canvas at (${frame.left}, ${frame.top}) size ${frame.width}x${frame.height}`,
      { x, y }
    );
  }
  const [hit] = castThrough(scene, camera, frame, sx, sy);
  if (!hit) return { entityId: null };
  return {
    entityId: entityOf(hit.object),
    distance: round(hit.distance, 4),
    point: [round(hit.point.x, 4), round(hit.point.y, 4), round(hit.point.z, 4)],
  };
}
