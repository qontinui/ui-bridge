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
 * `castWide` walks the scene as `Raycaster.intersectObject` does, but calls the
 * raycast of such an object on a stand-in whose spheres are enlarged to that
 * bound. Only the early-out widens: three's own box and triangle tests still
 * decide, so nothing is hit that has no surface there. The stand-in inherits
 * everything else from the object, and neither the object nor its geometry is
 * changed (an app's frustum culling reads the same spheres).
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
  type BufferGeometry,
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

/** The cosine between two columns above which a matrix counts as sheared. */
const ORTHOGONAL = 1e-9;

function isSheared({ elements: e }: Matrix4): boolean {
  const skew = (i: number, j: number) => {
    const dot = e[i]! * e[j]! + e[i + 1]! * e[j + 1]! + e[i + 2]! * e[j + 2]!;
    const lengths =
      Math.hypot(e[i]!, e[i + 1]!, e[i + 2]!) * Math.hypot(e[j]!, e[j + 1]!, e[j + 2]!);
    return Math.abs(dot) > ORTHOGONAL * lengths;
  };
  return skew(0, 4) || skew(0, 8) || skew(4, 8);
}

/** `object` with `overrides` in front of its own properties, the object untouched. */
function standIn<T extends object>(object: T, overrides: Partial<T>): T {
  const descriptors: PropertyDescriptorMap = {};
  for (const [key, value] of Object.entries(overrides)) {
    descriptors[key] = { value, writable: true };
  }
  return Object.create(object, descriptors) as T;
}

function enlarged(sphere: Sphere, factor: number): Sphere {
  const copy = sphere.clone();
  copy.radius *= factor;
  return copy;
}

/** `geometry` behind an enlarged sphere. A missing sphere is computed on it first, as three would. */
function wideGeometry(geometry: BufferGeometry): BufferGeometry {
  if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
  return standIn(geometry, { boundingSphere: enlarged(geometry.boundingSphere!, SHEAR) });
}

/** What three casts against for `object` in its place, or `null` when its own raycast is exact. */
function wideStandIn(object: Object3D): Object3D | null {
  const { raycast } = object;
  if (raycast === BUILT_IN.mesh) {
    const mesh = object as Mesh;
    return isSheared(mesh.matrixWorld)
      ? standIn(mesh, { geometry: wideGeometry(mesh.geometry) })
      : null;
  }
  if (raycast === BUILT_IN.skinned) {
    const mesh = object as SkinnedMesh;
    if (!isSheared(mesh.matrixWorld)) return null;
    if (mesh.boundingSphere === null) mesh.computeBoundingSphere();
    return standIn(mesh, { boundingSphere: enlarged(mesh.boundingSphere!, SHEAR) });
  }
  // These two cast each instance through `Mesh.prototype.raycast`, whatever it
  // is by now, and any instance's matrix may shear.
  if (Mesh.prototype.raycast !== BUILT_IN.mesh) return null;
  if (raycast === BUILT_IN.instanced) {
    const mesh = object as InstancedMesh;
    if (mesh.boundingSphere === null) mesh.computeBoundingSphere();
    return standIn(mesh, {
      geometry: wideGeometry(mesh.geometry),
      // Sized by each instance's matrix, then carried by the world's.
      boundingSphere: enlarged(mesh.boundingSphere!, SHEAR * SHEAR),
    });
  }
  if (raycast === BUILT_IN.batched) {
    const mesh = object as BatchedMesh;
    return standIn(mesh, {
      getBoundingSphereAt(geometryId: number, target: Sphere) {
        const sphere = mesh.getBoundingSphereAt(geometryId, target);
        if (sphere) sphere.radius *= SHEAR;
        return sphere;
      },
    });
  }
  return null;
}

/**
 * Whether `castWide` may meet `object` where three's own cast does not. For any
 * other object the two casts agree.
 */
export function isCastWider(object: Object3D): boolean {
  return wideStandIn(object) !== null;
}

function walk(object: Object3D, raycaster: Raycaster, intersects: Intersection[]): void {
  if (object.layers.test(raycaster.layers)) {
    const wide = wideStandIn(object);
    const first = intersects.length;
    // `false` stops the walk to the children; three's types say `void`.
    const answer: unknown = (wide ?? object).raycast(raycaster, intersects);
    if (wide) {
      for (let i = first; i < intersects.length; i++) intersects[i]!.object = object;
    }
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
