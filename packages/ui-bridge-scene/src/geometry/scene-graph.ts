/**
 * Scene-graph predicates shared by projection, visibility and picking.
 *
 * Everything here duck-types three.js objects (`isMesh`, `isPerspectiveCamera`)
 * rather than using `instanceof`: an app may load a second copy of three, and
 * an entity from that copy is still an entity.
 */
import { Raycaster, Vector2, type Camera, type Intersection, type Object3D } from 'three';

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
 * Whether `object` draws an opaque surface a ray can stop at: a mesh (plain,
 * instanced, skinned) that is visible with a visible material. Lines, points
 * and helpers do not occlude: a ray's line threshold is a whole world unit,
 * which would make every grid helper an occluder.
 */
export function isSurface(object: Object3D): boolean {
  return (
    (object as { isMesh?: boolean }).isMesh === true &&
    effectivelyVisible(object) &&
    materialVisible(object)
  );
}

/**
 * Whether `object` lets light through: every visible material it draws with is
 * `transparent` with `opacity < 1` (glass, a tinted pane). A translucent
 * surface still counts as an entity's OWN surface, so a glass entity can be
 * measured and picked, but it never occludes another entity: what is behind
 * glass can be seen.
 */
export function isTranslucent(object: Object3D): boolean {
  const material = (object as { material?: unknown }).material;
  if (material === undefined || material === null) return false;
  const list = (Array.isArray(material) ? material : [material]).filter(
    (m) => (m as { visible?: boolean }).visible !== false
  ) as Array<{ transparent?: boolean; opacity?: number }>;
  return (
    list.length > 0 &&
    list.every((m) => m.transparent === true && typeof m.opacity === 'number' && m.opacity < 1)
  );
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
 * The surfaces a ray from the camera through canvas point (`sx`, `sy`) meets,
 * nearest first. Only what the camera renders counts: the camera's layers,
 * and nothing nearer than its near plane.
 */
export function castThrough(
  scene: Object3D,
  camera: Camera,
  frame: CanvasFrame,
  sx: number,
  sy: number,
  raycaster: Raycaster = new Raycaster()
): Intersection[] {
  const ndc = new Vector2((sx / frame.width) * 2 - 1, -((sy / frame.height) * 2 - 1));
  raycaster.setFromCamera(ndc, camera);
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
  return raycaster.intersectObject(scene, true).filter((hit) => isSurface(hit.object));
}
