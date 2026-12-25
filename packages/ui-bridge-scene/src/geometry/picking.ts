/**
 * Picking: which entity is drawn at a viewport point.
 *
 * The nearest surface under the point decides. When it belongs to a
 * registered entity (itself or a descendant, so a child mesh of a group
 * entity picks the group), the answer is that entity's id; when it belongs to
 * nothing registered (the ground), `entityId` is `null` with the hit's
 * distance and point; when nothing is hit (the sky), `entityId` is `null` alone.
 *
 * With `throughMarked`, a surface marked `userData.occludes = false`
 * (`occludes`) is passed through as a pointer verb's click passes through it.
 * The nearest occluding surface decides when it belongs to an entity.
 * Otherwise (no entity owns it, as with the ground or an unregistered prop,
 * or no surface under the point occludes) the nearest marked surface in
 * front of it that belongs to an entity decides, so a marked entity in front
 * of the ground, a prop or the sky is still picked; where
 * there is none, the answer is the nearest surface's, as above. The scene's
 * point resolver, what the interaction recorder attributes a click to, picks
 * this way; `pick` does not.
 *
 * With `aimed` (the entity an SDK pointer verb is dispatching at this point),
 * that entity is the answer wherever the verb's click reaches it: its own
 * surface is under the point and no nearer surface of anything else occludes
 * it (`classifyPoint`'s rule), whether or not its own surface is marked.
 * Elsewhere the rules above apply.
 *
 * With `drawnElsewhere`, the CPU geometry of an entity declared `gpuDriven`
 * is not a surface at all: every rule above reads the hits `castThrough` has
 * already dropped it from, so the ray falls through to the next surface (the
 * entity behind, the ground, or the sky) and that answers. Where the entity is
 * actually drawn, the ray meets whatever is there instead; attributing those
 * points to it needs an id-buffer pass. The scene's `pick` action and its point
 * resolver both pass it.
 */
import type { Camera, Object3D } from 'three';
import { SceneActionRefusal } from '../registry/refusal';
import { castThrough, occludes, round, type CanvasFrame } from './scene-graph';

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
  entityOf: (object: Object3D) => string | null,
  options: {
    throughMarked?: boolean;
    aimed?: { entityId: string; owns: (object: Object3D) => boolean };
    /**
     * Geometry not drawn where the CPU has it (`castThrough`): passed through.
     * Required; a caller with no runtime to ask passes `() => false`.
     */
    drawnElsewhere: (object: Object3D) => boolean;
  }
): PickResult {
  const sx = x - frame.left; // MUTATION-SITE: oracle-pick-offset
  const sy = y - frame.top;
  if (!(sx >= 0 && sy >= 0 && sx < frame.width && sy < frame.height)) {
    throw new SceneActionRefusal(
      'point_outside_canvas',
      `(${x}, ${y}) is outside the canvas at (${frame.left}, ${frame.top}) size ${frame.width}x${frame.height}`,
      { x, y }
    );
  }
  const hits = castThrough(scene, camera, frame, sx, sy, {
    drawnElsewhere: options.drawnElsewhere,
  });
  let hit = hits[0]; // MUTATION-SITE: oracle-pick-nearest
  let entityId = hit ? entityOf(hit.object) : null;
  const aimed = options.aimed;
  const own = aimed ? hits.find((h) => aimed.owns(h.object)) : undefined;
  const other = aimed ? hits.find((h) => !aimed.owns(h.object) && occludes(h.object)) : undefined;
  if (aimed && own && !(other && other.distance < own.distance)) {
    hit = own;
    entityId = aimed.entityId;
  } else if (options.throughMarked && hit) {
    const block = hits.findIndex((h) => occludes(h.object));
    const blockId = block < 0 ? null : entityOf(hits[block]!.object);
    if (blockId !== null) {
      hit = hits[block]!;
      entityId = blockId;
    } else {
      // No entity owns the occluding surface (the ground, an unregistered
      // prop), or nothing under the point occludes: the nearest
      // passed-through surface of an entity answers.
      const passed = block < 0 ? hits : hits.slice(0, block);
      const named = passed.find((h) => entityOf(h.object) !== null);
      if (named) {
        hit = named;
        entityId = entityOf(named.object);
      } else {
        entityId = null;
      }
    }
  }
  if (!hit) return { entityId: null };
  return {
    entityId,
    distance: round(hit.distance, 4), // MUTATION-SITE: oracle-pick-distance
    point: [round(hit.point.x, 4), round(hit.point.y, 4), round(hit.point.z, 4)],
  };
}
