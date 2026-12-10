/**
 * The scene component's `camera.frame` action: point the camera at one entity.
 *
 * It keeps the camera's view direction and aims it at the centre of the
 * entity's world bounding sphere, then places it (a perspective camera: its
 * distance; an orthographic one: its zoom) so the entity's projected bounds
 * fill the canvas inset by `padding` on every side: inside the inset, and
 * touching it on at least one axis. The search stays between the near and
 * far planes, so the result never crops the entity against either; the
 * projected bounds decide where it stops, because they are what the snapshot
 * serves and what a caller checks. When even the closest distance the near
 * plane allows leaves the entity inside the inset, the answer says so
 * (`fills: false`) rather than claiming a fit; when no distance between the
 * planes fits it, the action refuses `entity_exceeds_frustum`. The move goes
 * through the same `setCamera` as `camera.set`, so it has the same effect
 * class (`read`: it moves the viewport only) and also moves R3F's default
 * controls' target. Like `camera.set`, it places a camera that has no
 * transformed parent (R3F's default camera has none): the position it
 * computes is in world space and is written as the camera's own.
 */
import { Box3, Sphere, Vector3, type Camera, type Object3D } from 'three';
import type { EntityMeasurement } from '../geometry/visibility';
import { worldBounds } from '../geometry/projection';
import { effectivelyVisible, isPerspective, type CanvasFrame } from '../geometry/scene-graph';
import type { SceneCameraProvenance, SceneVisibility, ScreenRect } from '../types';
import { SceneActionRefusal } from './refusal';
import type { SceneComponentAction } from './runtimes';

/** The default and the bounds of `padding`, a fraction of the canvas on each side. */
export const CAMERA_FRAME_DEFAULT_PADDING = 0.1;
export const CAMERA_FRAME_MAX_PADDING = 0.45;

/** The parameters of the scene component's `camera.frame` action. */
export interface SceneCameraFrameParams {
  entityId: string;
  /**
   * The margin left on each side, as a fraction of the canvas's width (left,
   * right) and height (top, bottom), from 0 to 0.45. Default 0.1.
   */
  padding?: number;
}

/** The answer of `camera.frame`. */
export interface SceneCameraFrameResult {
  camera: SceneCameraProvenance;
  /** The entity's projected bounds after the move, viewport CSS px (`null` as the snapshot would serve it). */
  projectedBounds: ScreenRect | null;
  /** The entity's visibility after the move: framing does not remove what stands in front of it. */
  visibility: SceneVisibility;
  padding: number;
  /**
   * `true` when the bounds touch the inset; `false` when the camera stopped at
   * the closest distance its near plane allows and the entity still sits
   * inside the inset without touching it.
   */
  fills: boolean;
}

/** What `camera.frame` reads from, and moves through, the scene runtime. */
export interface SceneCameraFrameContext {
  entity(id: string): { object: Object3D; gpuDriven?: boolean } | undefined;
  /** Whether `object` belongs to an entity declared `gpuDriven` (`SceneRuntime.drawnElsewhere`). */
  drawnElsewhere(object: Object3D): boolean;
  camera(): Camera;
  /** Move the camera exactly as `camera.set` does. */
  setCamera(params: { position: number[]; target: number[] }): unknown;
  measure(id: string): EntityMeasurement | null;
  /** The canvas's place and CSS size in the viewport. */
  canvasFrame(): CanvasFrame;
}

/**
 * Whether measured `bounds` (viewport CSS px) touch the canvas inset by
 * `padding` on at least one side, within 1 px.
 */
function touchesInset(bounds: ScreenRect | null, frame: CanvasFrame, padding: number): boolean {
  if (!bounds) return false;
  const gaps = [
    bounds.x - (frame.left + frame.width * padding),
    frame.left + frame.width * (1 - padding) - (bounds.x + bounds.width),
    bounds.y - (frame.top + frame.height * padding),
    frame.top + frame.height * (1 - padding) - (bounds.y + bounds.height),
  ];
  return gaps.some((g) => Math.abs(g) <= 1);
}

/** Bisection steps: the interval shrinks by 2^-60, far below a CSS pixel. */
const STEPS = 60;

function parseFrameParams(params: unknown): { entityId: string; padding: number } {
  const p = (params ?? {}) as Record<string, unknown>;
  if (typeof p.entityId !== 'string') {
    throw new SceneActionRefusal('invalid_params', '"entityId" must be a string', {
      param: 'entityId',
    });
  }
  let padding = CAMERA_FRAME_DEFAULT_PADDING;
  if (p.padding !== undefined) {
    if (
      typeof p.padding !== 'number' ||
      !Number.isFinite(p.padding) ||
      p.padding < 0 ||
      p.padding > CAMERA_FRAME_MAX_PADDING
    ) {
      throw new SceneActionRefusal(
        'invalid_params',
        `"padding" must be a number from 0 to ${CAMERA_FRAME_MAX_PADDING}`,
        { param: 'padding' }
      );
    }
    padding = p.padding;
  }
  return { entityId: p.entityId, padding };
}

type FitCamera = Camera & {
  near: number;
  far: number;
  zoom: number;
  updateProjectionMatrix(): void;
};

/**
 * How far the box's projection reaches, as a multiple of the inset: 1 is
 * exactly on the inset, below 1 inside it. Infinity when a corner is not
 * between the near and far planes.
 */
function reach(probe: FitCamera, corners: Vector3[], inset: number): number {
  probe.updateMatrixWorld();
  probe.updateProjectionMatrix();
  let worst = 0;
  const v = new Vector3();
  for (const corner of corners) {
    v.copy(corner).applyMatrix4(probe.matrixWorldInverse);
    if (v.z > -probe.near || v.z < -probe.far) return Infinity;
    v.applyMatrix4(probe.projectionMatrix);
    worst = Math.max(worst, Math.abs(v.x), Math.abs(v.y));
  }
  return worst / inset;
}

function cornersOf(box: Box3): Vector3[] {
  const out: Vector3[] = [];
  for (let i = 0; i < 8; i++) {
    out.push(
      new Vector3(
        i & 1 ? box.max.x : box.min.x,
        i & 2 ? box.max.y : box.min.y,
        i & 4 ? box.max.z : box.min.z
      )
    );
  }
  return out;
}

/** Where `fitCamera` puts the camera, and whether the bounds then touch the inset. */
export interface CameraFit {
  position: [number, number, number];
  target: [number, number, number];
  /** Set for an orthographic camera only. */
  zoom?: number;
  fills: boolean;
}

function exceeds(entityId: string): SceneActionRefusal {
  return new SceneActionRefusal(
    'entity_exceeds_frustum',
    `entity "${entityId}" cannot be framed between the camera's near and far planes`,
    { entityId }
  );
}

/**
 * The camera placement that frames `box`: the position along the current
 * view direction, and for an orthographic camera the zoom. Refuses
 * `entity_exceeds_frustum` when no distance between the near and far planes
 * holds the whole box inside the inset, and `entity_has_no_bounds` for a box
 * with no extent on screen.
 */
export function fitCamera(camera: Camera, box: Box3, padding: number, entityId: string): CameraFit {
  const sphere = box.getBoundingSphere(new Sphere());
  const centre = sphere.center;
  const radius = Math.max(sphere.radius, 1e-6);
  const direction = camera.getWorldDirection(new Vector3());
  const corners = cornersOf(box);
  const inset = 1 - 2 * padding;
  // Only the camera's own projection is needed, never its children.
  const probe = new (camera.constructor as new () => Camera)().copy(camera, false) as FitCamera;
  const placeAt = (distance: number) => {
    probe.position.copy(centre).addScaledVector(direction, -distance);
    probe.lookAt(centre);
  };
  // Every corner lies within `radius` of the centre, so at a distance in
  // [closest, farthest] every corner lies between the two planes.
  const near = Math.max(probe.near, 0);
  const closest = (radius + near) * (1 + 1e-9);
  const farthest = (probe.far - radius) * (1 - 1e-9);
  if (!(farthest >= closest)) throw exceeds(entityId);
  const at = () => ({ position: probe.position.toArray(), target: centre.toArray() });
  if (isPerspective(camera)) {
    // `reach` falls as the camera backs away; find where it crosses 1.
    placeAt(closest);
    if (reach(probe, corners, inset) <= 1) return { ...at(), fills: false };
    placeAt(farthest);
    if (reach(probe, corners, inset) > 1) throw exceeds(entityId);
    let lo = closest;
    let hi = farthest;
    for (let i = 0; i < STEPS; i++) {
      const mid = (lo + hi) / 2;
      placeAt(mid);
      if (reach(probe, corners, inset) > 1) lo = mid;
      else hi = mid;
    }
    placeAt(hi);
    return { ...at(), fills: true };
  }
  // Orthographic: the distance changes nothing on screen; keep the current
  // one (between the planes) and scale the zoom instead. The reach is linear
  // in the zoom, so the zoom that puts it at exactly 1 is its inverse at 1.
  const current = camera.getWorldPosition(new Vector3()).distanceTo(centre);
  placeAt(Math.min(Math.max(current, closest), farthest));
  probe.zoom = 1;
  const atOne = reach(probe, corners, inset);
  if (!(atOne > 0 && Number.isFinite(atOne))) {
    throw new SceneActionRefusal(
      'entity_has_no_bounds',
      `entity "${entityId}" has no extent on screen, so there is nothing to frame`,
      { entityId }
    );
  }
  return { ...at(), zoom: 1 / atOne, fills: true };
}

/** The `camera.frame` component action over `ctx`. */
export function cameraFrameActions(ctx: SceneCameraFrameContext): SceneComponentAction[] {
  return [
    {
      id: 'camera.frame',
      label: 'Frame entity',
      description:
        'Point the camera at an entity, keeping the view direction, so its projected bounds fill the canvas inset by `padding` (0 to 0.45 of each side, default 0.1): { camera, projectedBounds, visibility, padding, fills }. Refuses entity_not_found, entity_hidden, entity_has_no_bounds and entity_exceeds_frustum. Moves the viewport only.',
      // It moves the viewport, as `camera.set` does: a read (core action-effect.ts).
      effect: 'read',
      paramSchema: {
        type: 'object',
        properties: {
          entityId: { type: 'string' },
          padding: { type: 'number', minimum: 0, maximum: CAMERA_FRAME_MAX_PADDING },
        },
        required: ['entityId'],
        additionalProperties: false,
      },
      handler: (params): SceneCameraFrameResult => {
        const { entityId, padding } = parseFrameParams(params);
        const record = ctx.entity(entityId);
        if (!record) {
          throw new SceneActionRefusal(
            'entity_not_found',
            `no entity "${entityId}" in this scene`,
            {
              entityId,
            }
          );
        }
        if (!effectivelyVisible(record.object)) {
          throw new SceneActionRefusal(
            'entity_hidden',
            `entity "${entityId}" is hidden (visible = false on it or an ancestor), so there is nothing to frame`,
            { entityId }
          );
        }
        record.object.updateWorldMatrix(true, true);
        // As the measurement's bounds: an undeclared entity leaves out a
        // declared child entity's CPU geometry.
        const box = worldBounds(
          record.object,
          record.gpuDriven ? undefined : (o) => ctx.drawnElsewhere(o)
        );
        if (!box) {
          // Name the declared children only when they are what was left out.
          const onlyDeclaredChildren = worldBounds(record.object) !== null;
          throw new SceneActionRefusal(
            'entity_has_no_bounds',
            onlyDeclaredChildren
              ? `entity "${entityId}" has no visible CPU geometry of its own to frame (a gpuDriven child entity's does not count)`
              : `entity "${entityId}" draws no visible geometry, so there is nothing to frame`,
            { entityId }
          );
        }
        const camera = ctx.camera() as Camera & { zoom?: number };
        const fit = fitCamera(camera, box, padding, entityId);
        if (fit.zoom !== undefined) camera.zoom = fit.zoom;
        const moved = ctx.setCamera({ position: fit.position, target: fit.target }) as {
          camera: SceneCameraProvenance;
        };
        const m = ctx.measure(entityId);
        return {
          camera: moved.camera,
          projectedBounds: m?.projectedBounds ?? null,
          visibility: m?.visibility ?? 'unmeasured',
          padding,
          // The probe's verdict, confirmed on what was measured after the move
          // (controls may adjust the camera once it has moved).
          fills: fit.fills && touchesInset(m?.projectedBounds ?? null, ctx.canvasFrame(), padding),
        };
      },
    },
  ];
}
