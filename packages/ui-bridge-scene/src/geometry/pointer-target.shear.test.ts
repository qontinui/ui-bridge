/**
 * The pointer target of a mesh under shear, and behind one (`./wide-raycast`).
 *
 * The rig is `wide-raycast.test.ts`'s: a parent scaled [4, 1, 1] around a child
 * turned 45 degrees about z, whose tip three.js's own raycast misses.
 */
import {
  BoxGeometry,
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  Scene,
  type Object3D,
} from 'three';
import { describe, expect, it } from 'vitest';
import { pointerTargetFor } from './pointer-target';
import { updateWorld } from './scene-graph';
import { measureEntity, type MeasureContext } from './visibility';

const FRAME = { width: 800, height: 800, left: 0, top: 0 };
const HALF_HEIGHT = 7;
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
