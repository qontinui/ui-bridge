/**
 * Scene-graph predicates shared by projection, visibility and picking.
 *
 * Everything here duck-types three.js objects (`isMesh`, `isPerspectiveCamera`)
 * rather than using `instanceof`: an app may load a second copy of three, and
 * an entity from that copy is still an entity.
 */
import { Raycaster, Vector2, type Camera, type Intersection, type Object3D } from 'three';
import { castWide } from './wide-raycast';

/** CSS-pixel frame of the canvas: its size, and its offset in the viewport. */
export interface CanvasFrame {
  width: number;
  height: number;
  left: number;
  top: number;
}

/** Round to `digits` decimals, normalising -0 to 0. */
export function round(value: number, digits: number): number {
  const f = 10 ** digits;
  const r = Math.round(value * f) / f;
  return r === 0 ? 0 : r;
}

/** True when `object` and every ancestor has `visible !== false`. */
export function effectivelyVisible(object: Object3D): boolean {
  for (let o: Object3D | null = object; o; o = o.parent) {
    if (o.visible === false) return false;
  }
  return true;
}

function materialVisible(object: Object3D): boolean {
  const material = (object as { material?: unknown }).material;
  if (material === undefined || material === null) return true;
  const list = Array.isArray(material) ? material : [material];
  return list.some((m) => (m as { visible?: boolean }).visible !== false);
}

/**
 * Whether `object` draws a surface a ray can stop at: a mesh (plain,
 * instanced, skinned) that is visible with a visible material, whatever the
 * material's opacity. Lines, points and helpers do not occlude: a ray's line
 * threshold is a whole world unit, which would make every grid helper an
 * occluder.
 */
export function isSurface(object: Object3D): boolean {
  return (
    (object as { isMesh?: boolean }).isMesh === true &&
    effectivelyVisible(object) &&
    materialVisible(object)
  );
}

/**
 * Whether `object` occludes what is behind it. Every surface does, whatever
 * its material: a transparent pane too, as in the DOM, where `elementFromPoint`
 * returns a translucent overlay whatever its opacity. The app opts a surface
 * out by marking it, or any ancestor, `userData.occludes = false` (in R3F,
 * `userData={{ occludes: false }}`): glass, foliage. Only the boolean `false`
 * opts out; a missing key, `true` or any other value occludes.
 *
 * The marker is read by `classifyPoint`, for visibility and the pointer
 * verbs' target, and by `pickAt` with `throughMarked`, for the scene's point
 * resolver (what the interaction recorder attributes a click to). Each reads
 * the hits `castThrough` returns, from which the CPU geometry of an entity
 * declared `gpuDriven` has already been dropped (`drawnElsewhere`): that is
 * not a surface at all, where a marked one is seen through but still there. A
 * marked object is still an entity's own surface, so a marked entity is
 * measured like any other, and `pick` does not read it: the nearest surface
 * under a point is picked, marked or not.
 */
export function occludes(object: Object3D): boolean {
  for (let o: Object3D | null = object; o; o = o.parent) {
    if ((o.userData as { occludes?: unknown } | undefined)?.occludes === false) return false;
  }
  return true;
}

/** True when `object` is `root` or one of its descendants. */
export function isWithin(object: Object3D, root: Object3D): boolean {
  for (let o: Object3D | null = object; o; o = o.parent) {
    if (o === root) return true;
  }
  return false;
}

/** Whether `camera` is a perspective camera. */
export function isPerspective(camera: Camera): boolean {
  return (camera as { isPerspectiveCamera?: boolean }).isPerspectiveCamera === true;
}

/**
 * Update the world matrices measurement reads. A renderer does this at every
 * render; a measurement may run between renders (or, at L0, with no render at
 * all), so it does it itself.
 */
export function updateWorld(scene: Object3D, camera: Camera): void {
  scene.updateMatrixWorld();
  if (!isWithin(camera, scene)) camera.updateMatrixWorld();
}

/**
 * Aim `raycaster` from the camera through canvas point (`sx`, `sy`), in CSS px
 * from the canvas's top-left, as R3F's pointer compute does (`setFromCamera`
 * at the point's normalised device coordinates). It leaves the raycaster's
 * layers and near/far as they are: `castThrough` takes the camera's, the
 * pointer target's interceptor cast keeps R3F's defaults
 * (`./r3f-delivery`).
 */
export function aimRay(
  raycaster: Raycaster,
  camera: Camera,
  frame: CanvasFrame,
  sx: number,
  sy: number
): void {
  const ndc = new Vector2((sx / frame.width) * 2 - 1, -((sy / frame.height) * 2 - 1));
  raycaster.setFromCamera(ndc, camera);
}

/**
 * The surfaces a ray from the camera through canvas point (`sx`, `sy`) meets,
 * nearest first. Only what the camera renders counts: the camera's layers,
 * and nothing nearer than its near plane.
 *
 * `raycaster` is reused when given. `drawnElsewhere` is required: it names
 * geometry that is not drawn where the CPU has it (the CPU geometry of an
 * entity the app declared `gpuDriven`), whose hits are dropped, so the ray
 * passes through it to the next surface. No reader sees it as a surface: it
 * occludes nothing and is never picked. A caller with no runtime to ask passes
 * `() => false`.
 *
 * A mesh under shear is met wherever its triangles are, which three.js's own
 * cast does not manage (`./wide-raycast`). `native` asks for three's own cast
 * instead: where R3F, which delivers events by it, meets a surface.
 */
export function castThrough(
  scene: Object3D,
  camera: Camera,
  frame: CanvasFrame,
  sx: number,
  sy: number,
  {
    raycaster = new Raycaster(),
    drawnElsewhere,
    native = false,
  }: {
    raycaster?: Raycaster;
    drawnElsewhere: (object: Object3D) => boolean;
    native?: boolean;
  }
): Intersection[] {
  aimRay(raycaster, camera, frame, sx, sy);
  raycaster.layers.mask = camera.layers.mask;
  const near = (camera as { near?: number }).near ?? 0;
  const far = (camera as { far?: number }).far ?? Infinity;
  if (isPerspective(camera)) {
    raycaster.near = near;
    raycaster.far = far;
  } else {
    // An orthographic ray already starts on the near plane.
    raycaster.near = 0;
    raycaster.far = far - near;
  }
  // `?.` on a required predicate is deliberate: the domain_spec claim
  // `scene-gpu-driven-geometry-is-not-a-surface-for-other-rays` (appended
  // after land, plan Phase 2 step 4) anchors on this exact text.
  return (native ? raycaster.intersectObject(scene, true) : castWide(raycaster, scene)).filter(
    (hit) => isSurface(hit.object) && !drawnElsewhere?.(hit.object)
  );
}
