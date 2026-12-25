/**
 * A mesh under shear is met wherever its triangles are (`./wide-raycast`).
 *
 * The rig: a parent scaled [4, 1, 1] around a child turned 45 degrees about z.
 * The child's box reaches x = 5.66, but three.js culls it by a sphere of radius
 * 4.12, so its own raycast misses the tip. Each case casts at y = 0.05: y = 0
 * runs along the diagonal two triangles share.
 */
import {
  BatchedMesh,
  Bone,
  BoxGeometry,
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  type Intersection,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  Raycaster,
  Scene,
  Skeleton,
  SkinnedMesh,
  Uint16BufferAttribute,
  Vector3,
  type Object3D,
} from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pickAt } from './picking';
import { pointerTargetFor } from './pointer-target';
import { castThrough, updateWorld } from './scene-graph';
import { measureEntity, type MeasureContext } from './visibility';

const FRAME = { width: 800, height: 800, left: 0, top: 0 };
const HALF_HEIGHT = 7;
const PX = FRAME.width / (2 * HALF_HEIGHT);
/** On the sheared shape and outside three's sphere, and past its tip. */
const TIP = [4.3, 4.7, 5, 5.35];
const PAST = 5.8;
const Y = 0.05;

const TURN = new Matrix4().makeRotationZ(Math.PI / 4);
const material = () => new MeshBasicMaterial({ side: DoubleSide });
const blade = () => new BoxGeometry(2, 2, 0.1);

function camera(): OrthographicCamera {
  const c = new OrthographicCamera(-HALF_HEIGHT, HALF_HEIGHT, HALF_HEIGHT, -HALF_HEIGHT, 0.1, 100);
  c.position.set(0, 0, 10);
  return c;
}

/** A scene with `object` in the stretching parent, and `others` at its root. */
function sheared(object: Object3D, ...others: Object3D[]): Scene {
  const scene = new Scene();
  const stretch = new Group();
  stretch.scale.set(4, 1, 1);
  stretch.add(object);
  scene.add(stretch, ...others);
  return scene;
}

function turned<T extends Object3D>(object: T): T {
  object.rotation.z = Math.PI / 4;
  return object;
}

function canvasPoint(x: number, y: number): [number, number] {
  return [FRAME.width / 2 + x * PX, FRAME.height / 2 - y * PX];
}

/** The bridge's hits on the line down -z through world (`x`, `y`). */
function cast(scene: Scene, x: number, y = Y): Intersection[] {
  const cam = camera();
  updateWorld(scene, cam);
  return castThrough(scene, cam, FRAME, ...canvasPoint(x, y), { drawnElsewhere: () => false });
}

/** three.js's own hits on the same line. */
function nativeCast(scene: Scene, x: number, y = Y): Intersection[] {
  scene.updateMatrixWorld();
  return new Raycaster(new Vector3(x, y, 9.9), new Vector3(0, 0, -1)).intersectObject(scene, true);
}

function context(scene: Scene): MeasureContext {
  const cam = camera();
  updateWorld(scene, cam);
  return {
    scene,
    camera: cam,
    frame: FRAME,
    nameOf: (o) => o.name || o.type,
    drawnElsewhere: () => false,
    domProbe: null,
    viewport: null,
  };
}

function boxAt(x: number, y: number, z: number, size: [number, number, number]): Mesh {
  const mesh = new Mesh(new BoxGeometry(...size), material());
  mesh.position.set(x, y, z);
  return mesh;
}

function instanced(): InstancedMesh {
  const mesh = new InstancedMesh(blade(), material(), 1);
  mesh.setMatrixAt(0, TURN);
  return mesh;
}

function batched(): BatchedMesh {
  const mesh = new BatchedMesh(1, 24, 36, material());
  mesh.setMatrixAt(mesh.addInstance(mesh.addGeometry(blade())), TURN);
  return mesh;
}

/**
 * A flat quad whose first two vertices are opposite corners. three grows a
 * skinned mesh's sphere vertex by vertex, so this order keeps it at radius
 * sqrt(2) around the origin.
 */
function skinned(): SkinnedMesh {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    'position',
    new Float32BufferAttribute([1, -1, 0, -1, 1, 0, 1, 1, 0, -1, -1, 0], 3)
  );
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(16).fill(0), 4));
  geometry.setAttribute(
    'skinWeight',
    new Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4)
  );
  geometry.setIndex([0, 2, 1, 0, 1, 3]);
  const mesh = new SkinnedMesh(geometry, material());
  const bone = new Bone();
  mesh.add(bone);
  mesh.bind(new Skeleton([bone]));
  return turned(mesh);
}

const KINDS: ReadonlyArray<readonly [string, () => Object3D]> = [
  ['Mesh', () => turned(new Mesh(blade(), material()))],
  ['SkinnedMesh', skinned],
  ['InstancedMesh', instanced],
  ['BatchedMesh', batched],
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(KINDS)('a sheared %s', (_name, make) => {
  it('is met on its triangles where three.js itself misses it', () => {
    const object = make();
    const scene = sheared(object);
    for (const x of TIP) {
      expect(nativeCast(scene, x)).toEqual([]);
      const hits = cast(scene, x);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.every((hit) => hit.object === object)).toBe(true);
      expect(hits[0]!.point.x).toBeCloseTo(x, 6);
    }
  });

  it('is not met past its tip', () => {
    expect(cast(sheared(make()), PAST)).toEqual([]);
  });

  it('occludes a target behind its tip, and is what a pick there answers', () => {
    const object = make();
    object.name = 'blade';
    const target = boxAt(4.7, 0, -2, [0.4, 0.2, 0.2]);
    const scene = sheared(object, target);
    const ctx = context(scene);
    expect(measureEntity(ctx, target)).toMatchObject({
      visibility: 'occluded',
      occludedBy: 'blade',
      occludedPct: 100,
    });
    const picked = pickAt(
      scene,
      ctx.camera,
      FRAME,
      ...canvasPoint(4.7, Y),
      (o) => (o === object ? 'blade' : 'target'),
      { drawnElsewhere: () => false }
    );
    expect(picked.entityId).toBe('blade');
  });

  it('keeps the spheres three.js cached on it', () => {
    const object = make() as Mesh & { boundingSphere?: { radius: number } | null };
    const scene = sheared(object);
    nativeCast(scene, 0);
    const before = [object.geometry.boundingSphere?.radius, object.boundingSphere?.radius];
    cast(scene, 4.7);
    expect([object.geometry.boundingSphere?.radius, object.boundingSphere?.radius]).toEqual(before);
  });
});

describe('what stays three.js’s own', () => {
  it('a mesh whose raycast answers nothing stays unhit', () => {
    const mesh = turned(new Mesh(blade(), material()));
    mesh.raycast = () => null;
    expect(cast(sheared(mesh), 0.5)).toEqual([]);
    expect(cast(sheared(mesh), 4.7)).toEqual([]);
  });

  /** A raycast that answers from the geometry's bounding sphere. */
  function sphereRaycast(this: Mesh, raycaster: Raycaster, intersects: Intersection[]): void {
    this.geometry.computeBoundingSphere();
    const sphere = this.geometry.boundingSphere!.clone().applyMatrix4(this.matrixWorld);
    const point = raycaster.ray.intersectSphere(sphere, new Vector3());
    if (point) {
      intersects.push({ distance: raycaster.ray.origin.distanceTo(point), point, object: this });
    }
  }

  it('a custom raycast is called on the object itself', () => {
    const mesh = turned(new Mesh(blade(), material()));
    mesh.raycast = sphereRaycast;
    const scene = sheared(mesh);
    for (const x of [0.5, 4.7, PAST]) {
      expect(cast(scene, x).length).toBe(nativeCast(scene, x).length);
    }
  });

  it.each([
    ['InstancedMesh', instanced],
    ['BatchedMesh', batched],
  ] as const)('%s follows a `Mesh.prototype.raycast` patched later', (_name, make) => {
    vi.spyOn(Mesh.prototype, 'raycast').mockImplementation(function (this: Mesh, r, intersects) {
      const sphere = this.geometry.boundingSphere!.clone().applyMatrix4(this.matrixWorld);
      const point = r.ray.intersectSphere(sphere, new Vector3());
      if (point) intersects.push({ distance: r.ray.origin.distanceTo(point), point, object: this });
    });
    const scene = sheared(make());
    expect(cast(scene, 1).length).toBeGreaterThan(0);
    expect(nativeCast(scene, PAST)).toEqual([]);
    expect(cast(scene, PAST)).toEqual([]);
  });

  it('a raycast returning false stops the walk to its children', () => {
    const parent = new Mesh(blade(), material());
    parent.raycast = () => false as unknown as void;
    parent.add(boxAt(0, 0, 0, [1, 1, 1]));
    const scene = new Scene().add(parent) as Scene;
    expect(nativeCast(scene, 0.2)).toEqual([]);
    expect(cast(scene, 0.2)).toEqual([]);
  });

  it('an object off the camera’s layers is passed over, its children are not', () => {
    const parent = boxAt(0, 0, 2, [1, 1, 1]);
    parent.layers.set(3);
    const child = boxAt(0, 0, -4, [1, 1, 1]);
    parent.add(child);
    const hits = cast(new Scene().add(parent) as Scene, 0.2);
    expect(new Set(hits.map((hit) => hit.object))).toEqual(new Set([child]));
  });

  it('hits come nearest first, across widened and plain objects', () => {
    const behind = boxAt(4.7, 0, -2, [1, 1, 1]);
    const front = boxAt(4.7, 0, 3, [1, 1, 1]);
    const mesh = turned(new Mesh(blade(), material()));
    const hits = cast(sheared(mesh, behind, front), 4.7);
    const distances = hits.map((hit) => hit.distance);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
    expect([...new Set(hits.map((hit) => hit.object))]).toEqual([front, mesh, behind]);
  });
});

describe('the pointer target under shear', () => {
  /** Surface only at the two tips, so every ray that meets it is one three.js drops. */
  function tips(): Mesh {
    const geometry = new BufferGeometry();
    geometry.setAttribute(
      'position',
      new Float32BufferAttribute(
        [1, -1, 0, 1, -0.5, 0, 0.5, -1, 0, -1, 1, 0, -1, 0.5, 0, -0.5, 1, 0],
        3
      )
    );
    return turned(new Mesh(geometry, material()));
  }

  it('offers no point React Three Fiber’s own raycast misses', () => {
    const mesh = tips();
    const ctx = context(sheared(mesh));
    const measurement = measureEntity(ctx, mesh);
    expect(measurement.visibility).toBe('visible');
    const answer = pointerTargetFor(ctx, mesh, measurement, 'tips');
    expect(answer).toMatchObject({ ok: false, refusal: { code: 'entity_unclickable' } });
  });

  it('refuses the points a sheared blocker covers', () => {
    const mesh = turned(new Mesh(blade(), material()));
    mesh.name = 'blade';
    const target = boxAt(4.7, 0, -2, [0.4, 0.2, 0.2]);
    const ctx = context(sheared(mesh, target));
    const answer = pointerTargetFor(ctx, target, measureEntity(ctx, target), 'target');
    expect(answer).toMatchObject({
      ok: false,
      refusal: { code: 'entity_occluded', fields: { by: 'blade' } },
    });
  });

  it('still offers a sheared entity where three.js hits it', () => {
    const mesh = turned(new Mesh(blade(), material()));
    const ctx = context(sheared(mesh));
    const answer = pointerTargetFor(ctx, mesh, measureEntity(ctx, mesh), 'blade');
    expect(answer).toMatchObject({ ok: true, target: { sample: 'centre' } });
  });
});
