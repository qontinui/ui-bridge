/**
 * A scene raycast that misses no triangle of a sheared mesh.
 *
 * three.js's built-in raycasts first test the ray against a bounding sphere
 * carried to world space by `Sphere.applyMatrix4`, which scales its radius by
 * the longest column of the matrix. That is the largest stretch only while the
 * columns are orthogonal. Under shear (a turned child of a parent scaled
 * unevenly) the largest stretch is the matrix's spectral norm, at most
 * sqrt(3) times the longest column (spectral norm <= Frobenius norm), so the
 * sphere can be too small and a ray that meets a triangle is dropped.
 *
 * `castWide` walks the scene as `Raycaster.intersectObject` does, but enlarges
 * those spheres to that bound around the call, and restores them before it
 * returns. Only the early-out widens: three's own box and triangle tests still
 * decide, so nothing is hit that has no surface there. The change is on the object
 * itself, not on a copy, so a subclass's private fields still work. The raycast
 * is synchronous, so no other reader (frustum culling, say) sees it.
 *
 * A plain or skinned mesh is widened only when its world matrix is sheared. An
 * instanced or batched mesh always is, since any instance's matrix may shear
 * and finding out would mean reading them all, so a ray that passes just
 * outside one tests its instances where three would not.
 *
 * Only three's own raycasts are treated so. Any other `raycast` (R3F's
 * `raycast` prop, a patched prototype, a second copy of three) is called on the
 * object itself, since it may answer from the sphere rather than cull by it. A
 * prototype patched before this module loads cannot be told from three's own.
 *
 * R3F delivers events by three's native cast, so the pointer target asks for
 * the entity's own surface natively: see `classifyPoint` in `./visibility`.
 */
import {
  BatchedMesh,
  InstancedMesh,
  Mesh,
  SkinnedMesh,
  type Intersection,
  type Matrix4,
  type Object3D,
  type Raycaster,
  type Sphere,
} from 'three';

/** three's own raycasts, as they were when this module loaded. */
const BUILT_IN = {
  mesh: Mesh.prototype.raycast,
  skinned: SkinnedMesh.prototype.raycast,
  instanced: InstancedMesh.prototype.raycast,
  batched: BatchedMesh.prototype.raycast,
};

/** The most one matrix can stretch a sphere beyond its longest column. */
const SHEAR = Math.sqrt(3);

/** The squared cosine between two columns above which a matrix counts as sheared. */
const ORTHOGONAL_SQ = 1e-18;

/** Run for every mesh a ray walks, before three's own cull, so it takes no square root. */
function isSheared({ elements: e }: Matrix4): boolean {
  const ax = e[0]!,
    ay = e[1]!,
    az = e[2]!;
  const bx = e[4]!,
    by = e[5]!,
    bz = e[6]!;
  const cx = e[8]!,
    cy = e[9]!,
    cz = e[10]!;
  const a = ax * ax + ay * ay + az * az;
  const b = bx * bx + by * by + bz * bz;
  const c = cx * cx + cy * cy + cz * cz;
  const ab = ax * bx + ay * by + az * bz;
  const ac = ax * cx + ay * cy + az * cz;
  const bc = bx * cx + by * cy + bz * cz;
  return (
    ab * ab > ORTHOGONAL_SQ * a * b ||
    ac * ac > ORTHOGONAL_SQ * a * c ||
    bc * bc > ORTHOGONAL_SQ * b * c
  );
}

/**
 * Enlarge `holder`'s bounding sphere by `factor`, computing a missing one first
 * as three would. Returns the undo. The radius is changed on the sphere itself,
 * so a frozen holder, or one whose setter copies, is widened and put back too. A
 * frozen sphere is left as it is, for three's own cast.
 */
function widen(
  holder: { boundingSphere: Sphere | null; computeBoundingSphere(): void },
  factor: number
): () => void {
  if (holder.boundingSphere === null) holder.computeBoundingSphere();
  const sphere = holder.boundingSphere;
  if (!sphere || Object.isFrozen(sphere)) return () => {};
  const { radius } = sphere;
  sphere.radius = radius * factor;
  return () => {
    sphere.radius = radius;
  };
}

/** Which of three's raycasts on `object` can drop a hit under shear, or `null` when its own cast is exact. */
function widerKind(object: Object3D): keyof typeof BUILT_IN | null {
  const { raycast } = object;
  if (raycast === BUILT_IN.mesh) return isSheared(object.matrixWorld) ? 'mesh' : null;
  if (raycast === BUILT_IN.skinned) return isSheared(object.matrixWorld) ? 'skinned' : null;
  // These two cast each instance through `Mesh.prototype.raycast`, whatever it
  // is by now, and any instance's matrix may shear.
  if (Mesh.prototype.raycast !== BUILT_IN.mesh) return null;
  if (raycast === BUILT_IN.instanced) return 'instanced';
  if (raycast === BUILT_IN.batched) return 'batched';
  return null;
}

/**
 * Whether `castWide` may meet `object` where three's own cast does not. For any
 * other object the two casts agree.
 */
export function isCastWider(object: Object3D): boolean {
  return widerKind(object) !== null;
}

/** Call `object`'s raycast with its spheres enlarged, and put them back. */
function raycastWide(object: Object3D, raycaster: Raycaster, intersects: Intersection[]): unknown {
  const kind = widerKind(object);
  // With no material three answers nothing, before it reads the geometry.
  if (kind === null || (object as Mesh).material === undefined) {
    return object.raycast(raycaster, intersects);
  }
  const undo: Array<() => void> = [];
  try {
    if (kind === 'mesh') {
      undo.push(widen((object as Mesh).geometry, SHEAR));
    } else if (kind === 'skinned') {
      undo.push(widen(object as SkinnedMesh, SHEAR));
    } else if (kind === 'instanced') {
      const mesh = object as InstancedMesh;
      // Its own sphere is sized by each instance's matrix, then carried by the world's.
      undo.push(widen(mesh, isSheared(mesh.matrixWorld) ? SHEAR * SHEAR : SHEAR));
      undo.push(widen(mesh.geometry, SHEAR));
    } else {
      undo.push(widenBatched(object as BatchedMesh));
    }
    return object.raycast(raycaster, intersects);
  } finally {
    for (const restore of undo.reverse()) restore();
  }
}

/** Enlarge the spheres a batched mesh answers for its geometries. Returns the undo. */
function widenBatched(mesh: BatchedMesh): () => void {
  const before = Object.getOwnPropertyDescriptor(mesh, 'getBoundingSphereAt');
  // A frozen one takes no override, and is left for three's own cast.
  if (before ? !before.configurable : !Object.isExtensible(mesh)) return () => {};
  const original = mesh.getBoundingSphereAt;
  Object.defineProperty(mesh, 'getBoundingSphereAt', {
    configurable: true,
    writable: true,
    value: (geometryId: number, target: Sphere) => {
      const sphere = original.call(mesh, geometryId, target);
      if (sphere) sphere.radius *= SHEAR;
      return sphere;
    },
  });
  return () => {
    if (before) Object.defineProperty(mesh, 'getBoundingSphereAt', before);
    else Reflect.deleteProperty(mesh, 'getBoundingSphereAt');
  };
}

function walk(object: Object3D, raycaster: Raycaster, intersects: Intersection[]): void {
  if (object.layers.test(raycaster.layers)) {
    // `false` stops the walk to the children; three's types say `void`.
    const answer = raycastWide(object, raycaster, intersects);
    if (answer === false) return;
  }
  for (const child of object.children) walk(child, raycaster, intersects);
}

/** `raycaster.intersectObject(scene, true)`, missing no triangle of a sheared mesh. */
export function castWide(raycaster: Raycaster, scene: Object3D): Intersection[] {
  const intersects: Intersection[] = [];
  walk(scene, raycaster, intersects);
  return intersects.sort((a, b) => a.distance - b.distance);
}
