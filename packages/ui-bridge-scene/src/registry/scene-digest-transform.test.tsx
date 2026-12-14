/**
 * Plan 2026-12-13-game-bridge-followups-residue Phase 5: the scene digest
 * hashes each entity's rotation and scale, so `GET /ai/diff` reports a scene
 * in which an entity only turns or scales, down to a squash to zero on one
 * axis and a turn under a group squashed flat, and not one in which a turn
 * under a squash leaves all the snapshot serves of the entity as it was.
 *
 * The turn and the scale are made on a mounted scene and read as any client
 * reads them, through `GET /ai/snapshot` and `GET /ai/diff`. The sign and
 * rounding cases are hand-built entries: a mounted scene never serves −q for
 * one rotation (three.js composes `matrixWorld` quadratically in q, and
 * `decompose` takes the sign from the matrix), so a mounted q/−q test would
 * pass with the sign rule deleted. What `worldTransform` reads as squashed,
 * and what it does not, is read off it directly: at a point, along a line, on
 * each axis, in a matrix set by hand, at sizes far from 1, under a stretch
 * along the squashed axis, in and below a world matrix the app sets, at a
 * size whose determinant computes to 0, from a second copy of three, and on
 * an axis scaled to almost 0.
 */
import { Group, Matrix4, Object3D, Quaternion as ThreeQuaternion, Vector3 } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import type { SemanticContribution, SemanticDiff, SemanticSnapshot } from '@qontinui/ui-bridge';
import { TenBoxes } from '../fixtures/ten-boxes';
import { mount, type Mounted } from '../test-support/mount';
import { worldTransform } from '../provenance/provenance';
import type { SceneEntityEntry, SceneEntry } from '../types';
import { sceneContribution } from './scene-digest';

type Quaternion = SceneEntityEntry['transform']['quaternion'];
type Position = SceneEntityEntry['transform']['position'];

let mounted: Mounted[] = [];

afterEach(async () => {
  for (const m of mounted) await m.renderer.unmount();
  mounted = [];
});

/** The ten-boxes city, with no world clock, so no tick moves its digest. */
async function city(): Promise<Mounted> {
  const m = await mount((registry) => <TenBoxes registry={registry} />);
  mounted.push(m);
  return m;
}

/** `plot-<index>`'s mesh: the entity's own object, a leaf with no registered descendant. */
function plot(m: Mounted, index: number): Object3D {
  const mesh = m.renderer.scene.instance.getObjectByName(`plot-mesh-${index}`);
  if (!mesh) throw new Error(`no mesh plot-mesh-${index}`);
  return mesh;
}

/** The city's contribution to a fresh `GET /ai/snapshot`. */
async function contribution(m: Mounted): Promise<SemanticContribution> {
  const response = (await m.handlers.getSemanticSnapshot()) as { data?: SemanticSnapshot };
  const c = response.data?.contributions?.['scene:city'];
  if (!c) throw new Error('no scene:city contribution');
  return c;
}

/** The names a fresh `GET /ai/diff` lists under `contributionChanges`. */
async function changedContributions(m: Mounted): Promise<string[]> {
  const response = (await m.handlers.getSemanticDiff()) as { data?: SemanticDiff | null };
  return (response.data?.contributionChanges ?? []).map((c) => c.name);
}

/**
 * Reads the city's entry and digest, makes `change`, and reads them again,
 * with the names `GET /ai/diff` lists between the two reads.
 */
async function readAround(m: Mounted, change: () => void) {
  // Each diff reads before the snapshot beside it: a snapshot moves the next diff's baseline.
  await changedContributions(m);
  const before = { entry: m.scene(), digest: (await contribution(m)).digest };
  change();
  const changed = await changedContributions(m);
  const after = { entry: m.scene(), digest: (await contribution(m)).digest };
  return { before, after, changed };
}

/**
 * Everything the digest hashes but the entities' quaternions and scales: each
 * entity's id, visibility, `occludedBy`, position, kind and state, the camera,
 * the tick and the registration issues.
 */
function allButRotationAndScale(entry: SceneEntry): unknown[] {
  return [
    entry.entities.map((e) => [
      e.id,
      e.visibility,
      e.occludedBy ?? null,
      e.transform.position,
      e.kind,
      e.state ?? null,
    ]),
    entry.provenance.camera,
    entry.provenance.worldTick,
    entry.registrationIssues,
  ];
}

/** Each entity's id and one part of its world transform. */
function transformPart(entry: SceneEntry, part: 'quaternion' | 'scale'): unknown[] {
  return entry.entities.map((e) => [e.id, e.transform[part]]);
}

/** The world transform `entry` serves for the entity `id`. */
function transformOf(entry: SceneEntry, id: string): SceneEntityEntry['transform'] {
  const row = entry.entities.find((e) => e.id === id);
  if (!row) throw new Error(`no entity ${id}`);
  return row.transform;
}

/**
 * Moves plot-8 under a squash. Where plot-8 stood, a group turned 30° about x
 * and 15° about y holds a group squashed flat on y, which holds `between`,
 * each group holding the next, and then plot-8, at the origin. plot-8 stands
 * outside pose A's frustum, so its visibility cannot move.
 */
function squashUnderTurn(
  m: Mounted,
  between: Group[] = []
): { turnedGroup: Group; mesh: Object3D } {
  const mesh = plot(m, 8);
  const parent = mesh.parent;
  if (!parent) throw new Error('plot-mesh-8 has no parent');
  const turnedGroup = new Group();
  turnedGroup.position.copy(mesh.position);
  turnedGroup.rotation.set(Math.PI / 6, Math.PI / 12, 0);
  const flatGroup = new Group();
  flatGroup.scale.set(1, 0, 1);
  parent.add(turnedGroup);
  let holder: Object3D = turnedGroup;
  for (const group of [flatGroup, ...between]) {
    holder.add(group);
    holder = group;
  }
  holder.add(mesh);
  mesh.position.set(0, 0, 0);
  return { turnedGroup, mesh };
}

/** The quaternion three.js's `decompose` reads off `object`'s world matrix as it stands. */
function decomposed(object: Object3D): number[] {
  const q = new ThreeQuaternion();
  object.matrixWorld.decompose(new Vector3(), q, new Vector3());
  return q.toArray();
}

it('an entity that only rotates moves the digest and GET /ai/diff reports the scene', async () => {
  const m = await city();
  const { before, after, changed } = await readAround(m, () => {
    plot(m, 3).rotation.y = Math.PI / 6;
  });

  // Only the turn changed: every visibility, occluder and position, every
  // scale and the scene's own fields read as before; plot-3's quaternion not.
  expect(allButRotationAndScale(after.entry)).toEqual(allButRotationAndScale(before.entry));
  expect(transformPart(after.entry, 'scale')).toEqual(transformPart(before.entry, 'scale'));
  expect(transformPart(after.entry, 'quaternion')).not.toEqual(
    transformPart(before.entry, 'quaternion')
  );
  // It moved the digest, so the diff names the scene.
  expect(after.digest).not.toBe(before.digest);
  expect(changed).toEqual(['scene:city']);
});

it('an entity that only scales moves the digest and GET /ai/diff reports the scene', async () => {
  const m = await city();
  const { before, after, changed } = await readAround(m, () => {
    plot(m, 3).scale.setScalar(1.25);
  });

  // Only the scale changed: every visibility, occluder and position, every
  // quaternion and the scene's own fields read as before; plot-3's scale not.
  expect(allButRotationAndScale(after.entry)).toEqual(allButRotationAndScale(before.entry));
  expect(transformPart(after.entry, 'quaternion')).toEqual(
    transformPart(before.entry, 'quaternion')
  );
  expect(transformPart(after.entry, 'scale')).not.toEqual(transformPart(before.entry, 'scale'));
  // It moved the digest, so the diff names the scene.
  expect(after.digest).not.toBe(before.digest);
  expect(changed).toEqual(['scene:city']);
});

it('an entity squashed flat moves the digest and GET /ai/diff reports the scene', async () => {
  const m = await city();
  const { before, after, changed } = await readAround(m, () => {
    // plot-8 stands outside pose A's frustum, so its visibility cannot move.
    plot(m, 8).scale.set(1, 0, 1);
  });

  // Only the scale changed. three.js's decompose answers [1, 1, 1] for a
  // matrix with a zero axis; the snapshot serves the squash itself.
  expect(allButRotationAndScale(after.entry)).toEqual(allButRotationAndScale(before.entry));
  expect(transformPart(after.entry, 'quaternion')).toEqual(
    transformPart(before.entry, 'quaternion')
  );
  const scaleOf = (entry: SceneEntry) =>
    entry.entities.find((e) => e.id === 'plot-8')?.transform.scale;
  expect([scaleOf(before.entry), scaleOf(after.entry)]).toEqual([
    [1, 1, 1],
    [1, 0, 1],
  ]);
  // It moved the digest, so the diff names the scene.
  expect(after.digest).not.toBe(before.digest);
  expect(changed).toEqual(['scene:city']);
});

it('an entity under a turned group squashed flat serves the identity and the world length of each of its axes, and a turn that changes one moves the digest', async () => {
  const m = await city();
  // plot-8, turned 40° about x, under the squash. The world matrix is
  // singular, but the turns above and below the squash shear it, so its
  // determinant computes to rounding noise, not 0.
  const { mesh } = squashUnderTurn(m);
  mesh.rotation.x = (40 * Math.PI) / 180;

  let determinant = 0;
  const { before, after, changed } = await readAround(m, () => {
    determinant = mesh.matrixWorld.determinantAffine();
    mesh.rotation.x = (41 * Math.PI) / 180;
  });
  // The first read met the noise, not an exact 0, or this proves nothing.
  expect(determinant).not.toBe(0);

  // Only plot-8's scale changed. It serves the identity, and the world
  // length of each of its axes, [1, sin θ, cos θ] for a turn θ about x: the
  // flat group keeps only the part of each axis that does not lie along y.
  expect(allButRotationAndScale(after.entry)).toEqual(allButRotationAndScale(before.entry));
  const plot8 = [before.entry, after.entry].map((entry) => transformOf(entry, 'plot-8'));
  expect(plot8.map((t) => t.quaternion)).toEqual([
    [0, 0, 0, 1],
    [0, 0, 0, 1],
  ]);
  expect(plot8.map((t) => t.scale)).toEqual([
    [1, 0.642788, 0.766044],
    [1, 0.656059, 0.75471],
  ]);
  // It moved the digest, so the diff names the scene.
  expect(after.digest).not.toBe(before.digest);
  expect(changed).toEqual(['scene:city']);
});

it('a turn above a squash that leaves the entity where it was, its axes as long, leaves the digest unchanged', async () => {
  const m = await city();
  // plot-8, turned 40° about x, under the squash, at the turned group's
  // origin. Turning that group turns the plane plot-8 is flattened into, so
  // plot-8's place and the world length of each of its axes stay as they
  // were, and so does all the snapshot serves of it.
  const { turnedGroup, mesh } = squashUnderTurn(m);
  mesh.rotation.x = (40 * Math.PI) / 180;

  let first: number[] = [];
  const { before, after, changed } = await readAround(m, () => {
    first = decomposed(mesh);
    turnedGroup.rotation.y = Math.PI / 4;
  });
  // decompose reads the two poses differently, or this proves nothing.
  expect(decomposed(mesh)).not.toEqual(first);

  expect(allButRotationAndScale(after.entry)).toEqual(allButRotationAndScale(before.entry));
  expect(transformOf(after.entry, 'plot-8')).toEqual(transformOf(before.entry, 'plot-8'));
  expect(transformOf(after.entry, 'plot-8').quaternion).toEqual([0, 0, 0, 1]);
  expect(after.digest).toBe(before.digest);
  expect(changed).toEqual([]);
});

it('a turn undone below it, under a squash, leaves the entity as it stood and the digest unchanged', async () => {
  const m = await city();
  // plot-8 under the squash, in a group turned θ about x, and turned −θ
  // itself, so its world pose is the flat group's whatever θ is. Its y axis
  // lies along the squashed axis, so that column of its world matrix
  // computes to rounding noise, pointing a way that moves with θ.
  const childGroup = new Group();
  const { mesh } = squashUnderTurn(m, [childGroup]);
  const turn = (degrees: number) => {
    childGroup.rotation.x = (degrees * Math.PI) / 180;
    mesh.rotation.x = (-degrees * Math.PI) / 180;
  };
  turn(25);

  let first: number[] = [];
  const { before, after, changed } = await readAround(m, () => {
    first = decomposed(mesh);
    turn(26);
  });
  // decompose reads the two turns differently, or this proves nothing.
  expect(decomposed(mesh)).not.toEqual(first);

  // plot-8 serves the identity and the world length of each of its axes,
  // [1, 0, 1], both times, so nothing the digest hashes moved.
  expect(allButRotationAndScale(after.entry)).toEqual(allButRotationAndScale(before.entry));
  const plot8 = [before.entry, after.entry].map((entry) => transformOf(entry, 'plot-8'));
  expect(plot8.map((t) => t.quaternion)).toEqual([
    [0, 0, 0, 1],
    [0, 0, 0, 1],
  ]);
  expect(plot8.map((t) => t.scale)).toEqual([
    [1, 0, 1],
    [1, 0, 1],
  ]);
  expect(after.digest).toBe(before.digest);
  expect(changed).toEqual([]);
});

it('an unchanged scene leaves the digest unchanged and GET /ai/diff lists no change (control)', async () => {
  const m = await city();
  const { before, after, changed } = await readAround(m, () => {
    // plot-3's rotation and scale set to the values they already hold.
    plot(m, 3).rotation.y = 0;
    plot(m, 3).scale.setScalar(1);
  });

  expect(after.digest).toBe(before.digest);
  expect(changed).toEqual([]);
});

it('two turns either side of the point where decompose flips the sign give one digest', async () => {
  const m = await city();
  const turnTo = async (degrees: number) => {
    plot(m, 3).rotation.x = (degrees * Math.PI) / 180;
    const row = m.scene().entities.find((e) => e.id === 'plot-3');
    if (!row) throw new Error('no entity plot-3');
    return { w: row.transform.quaternion[3], digest: (await contribution(m)).digest };
  };
  const a = await turnTo(-119.99);
  const b = await turnTo(-120.01);

  // decompose served the two turns with opposite signs, or this proves
  // nothing; 0.02° apart, they round to one canonical quaternion.
  expect(Math.sign(a.w) * Math.sign(b.w)).toBe(-1);
  expect(b.digest).toBe(a.digest);
});

describe('a hand-built entry', () => {
  /** The city's entry. */
  async function cityEntry(): Promise<SceneEntry> {
    return (await city()).scene();
  }

  /** The digest of `base` with plot-3's quaternion set to `q`. */
  function turned(base: SceneEntry, q: Quaternion): string {
    return sceneContribution({
      ...base,
      entities: base.entities.map((e) =>
        e.id === 'plot-3' ? { ...e, transform: { ...e.transform, quaternion: q } } : e
      ),
    }).digest;
  }

  /** The digest of `base` with plot-3 moved to `position`. */
  function moved(base: SceneEntry, position: Position): string {
    return sceneContribution({
      ...base,
      entities: base.entities.map((e) =>
        e.id === 'plot-3' ? { ...e, transform: { ...e.transform, position } } : e
      ),
    }).digest;
  }

  /** The contribution of `base` with its camera's quaternion set to `q`. */
  function withCamera(base: SceneEntry, q: Quaternion): SemanticContribution {
    const camera = { ...base.provenance.camera, quaternion: q };
    return sceneContribution({ ...base, provenance: { ...base.provenance, camera } });
  }

  /** The contribution of `base` with its camera moved to `position`. */
  function withCameraAt(base: SceneEntry, position: Position): SemanticContribution {
    const camera = { ...base.provenance.camera, position };
    return sceneContribution({ ...base, provenance: { ...base.provenance, camera } });
  }

  const negated = (q: Quaternion): Quaternion => [-q[0], -q[1], -q[2], -q[3]];

  it('q and -q, one rotation, give one digest, whichever component decides the sign', async () => {
    const base = await cityEntry();
    const rotations: Quaternion[] = [
      [0.1, 0.2, 0.3, 0.927362],
      [0.6, -0.8, 0, 0], // a half-turn, w = 0: x decides
      [0, 0.6, -0.8, 0], // y decides
      [0, 0, 1, 0], // z decides
    ];
    for (const q of rotations) {
      expect(turned(base, negated(q)), JSON.stringify(q)).toBe(turned(base, q));
    }
    // The control: the digest reads the quaternion at all.
    expect(turned(base, rotations[0])).not.toBe(turned(base, [0, 0, 0, 1]));
  });

  it('the sign kept makes w positive or, when w is 0, the first non-zero of x, y and z positive', async () => {
    const base = await cityEntry();
    /** The quaternion the `camera` fact serves for a camera turned by `q`. */
    const served = (q: Quaternion): string =>
      JSON.stringify((JSON.parse(String(withCamera(base, q).facts.camera)) as unknown[])[1]);
    // Pose A's camera has w > 0, or its row below proves nothing.
    expect(base.provenance.camera.quaternion[3]).toBeGreaterThan(0);
    const canonical: Quaternion[] = [
      base.provenance.camera.quaternion,
      [-0.6, 0, 0, 0.8], // w decides, though x is negative
      [0.6, -0.8, 0, 0], // w = 0: x decides
      [0, 0.6, -0.8, 0], // y decides
      [0, 0, 1, 0], // z decides
    ];
    for (const q of canonical) {
      expect(served(q), JSON.stringify(q)).toBe(JSON.stringify(q));
      expect(served(negated(q)), JSON.stringify(q)).toBe(JSON.stringify(q));
    }
  });

  it('a component exactly halfway between two 1e-3 steps, and its negation, give one digest', async () => {
    const base = await cityEntry();
    const halfway: Quaternion[] = [
      [0.0025, 0.6, 0, 0.8],
      [-0.9005, 0.279653, -0.171022, 0.285737],
    ];
    for (const q of halfway) {
      // x is exactly halfway in floating point, or this proves nothing.
      expect((Math.abs(q[0]) * 1000) % 1, JSON.stringify(q)).toBe(0.5);
      expect(turned(base, negated(q)), JSON.stringify(q)).toBe(turned(base, q));
    }
  });

  it('a position exactly halfway below zero rounds away from zero, in the digest and the summary', async () => {
    const base = await cityEntry();
    // -0.0025 is exactly halfway in floating point, or this proves nothing.
    expect((0.0025 * 1000) % 1).toBe(0.5);
    const row = base.entities.find((e) => e.id === 'plot-3');
    if (!row) throw new Error('no entity plot-3');
    const [, y, z] = row.transform.position;
    expect(moved(base, [-0.0025, y, z])).toBe(moved(base, [-0.003, y, z]));
    // The control: half-up rounding would read it as -0.002.
    expect(moved(base, [-0.0025, y, z])).not.toBe(moved(base, [-0.002, y, z]));
    const [, cy, cz] = base.provenance.camera.position;
    expect(withCameraAt(base, [-0.0025, cy, cz]).summary).toContain(' at [-0.003, ');
  });

  it('rotation jitter below 1e-3, away from a rounding boundary, leaves the digest unchanged', async () => {
    const base = await cityEntry();
    // 60° about y, then each component moved by at most 0.0003.
    const q: Quaternion = [0, 0.5, 0, 0.866025];
    expect(turned(base, [0.0003, 0.4998, -0.0002, 0.866225])).toBe(turned(base, q));
    // A w near zero that jitters across it: the sign is chosen on the 1e-3
    // grid, where both read w = 0, never on the noise.
    expect(turned(base, [0, -0.6, 0.8, -0.0004])).toBe(turned(base, [0, -0.6, 0.8, 0.0004]));
    // The control: 0.2° more (60.2° about y) moves it.
    expect(turned(base, [0, 0.501511, 0, 0.865151])).not.toBe(turned(base, q));
  });

  it("negating the camera's quaternion leaves the digest and the camera fact unchanged", async () => {
    const base = await cityEntry();
    const q = base.provenance.camera.quaternion;
    // Pose A's camera quaternion is not its own negation, or this proves nothing.
    expect(JSON.stringify(negated(q))).not.toBe(JSON.stringify(q));
    const served = withCamera(base, q);
    const flipped = withCamera(base, negated(q));
    expect([flipped.digest, flipped.facts.camera]).toEqual([served.digest, served.facts.camera]);
  });

  it('a camera turn under 1e-3, and over 1e-6, moves the digest', async () => {
    const base = await cityEntry();
    // A camera facing down -z, then turned 0.05° about y: y moves by 0.000436,
    // under the entities' 1e-3 grid and over the snapshot's 1e-6 one.
    expect(withCamera(base, [0, 0.000436, 0, 1]).digest).not.toBe(
      withCamera(base, [0, 0, 0, 1]).digest
    );
  });
});

describe('worldTransform', () => {
  /** Puts each of `objects` in the one before it, and reads the last one's world transform. */
  function servedAtEnd(...objects: Object3D[]): ReturnType<typeof worldTransform> {
    for (let i = 1; i < objects.length; i++) objects[i - 1].add(objects[i]);
    objects[0].updateMatrixWorld(true);
    return worldTransform(objects[objects.length - 1]);
  }

  /** A group turned by the Euler angles `degrees` and scaled by `scale`. */
  function group(degrees: [number, number, number], scale = [1, 1, 1]): Group {
    const g = new Group();
    const [x, y, z] = degrees.map((d) => (d * Math.PI) / 180);
    g.rotation.set(x, y, z);
    g.scale.set(scale[0], scale[1], scale[2]);
    return g;
  }

  it('serves an object popped to zero under turns as the identity and a scale of 0', () => {
    const transform = servedAtEnd(
      group([30, 15, 0]),
      group([0, 0, 0], [0, 0, 0]),
      group([40, 0, 0])
    );
    expect(transform).toMatchObject({ quaternion: [0, 0, 0, 1], scale: [0, 0, 0] });
  });

  it('serves an object squashed onto a line under turns as the identity and the world length of each of its axes', () => {
    const leaf = group([0, 41, 20]);
    const transform = servedAtEnd(group([30, 15, 0]), group([0, 0, 0], [1, 0, 0]), leaf);
    // decompose reads a rotation that is not the identity, or this proves nothing.
    expect(decomposed(leaf)).not.toEqual([0, 0, 0, 1]);
    expect(transform).toMatchObject({
      quaternion: [0, 0, 0, 1],
      scale: [0.709195, 0.258126, 0.656059],
    });
  });

  it('serves an object under a group turned and squashed itself as the identity and the world length of each of its axes', () => {
    const leaf = group([0, 41, 20]);
    const transform = servedAtEnd(group([40, 0, 0], [1, 0, 1]), leaf);
    // decompose reads a rotation that is not the identity, or this proves nothing.
    expect(decomposed(leaf)).not.toEqual([0, 0, 0, 1]);
    expect(transform).toMatchObject({ quaternion: [0, 0, 0, 1], scale: [0.939693, 0.34202, 1] });
  });

  it('reads a squash on any axis: on x, and on z, under turns', () => {
    const rows: [number[], number[]][] = [
      [
        [0, 1, 1],
        [0.705012, 0.966111, 0.75471],
      ],
      [
        [1, 1, 0],
        [0.78736, 0.9745, 0.656059],
      ],
    ];
    for (const [squash, lengths] of rows) {
      const leaf = group([0, 41, 20]);
      const transform = servedAtEnd(group([30, 15, 0]), group([0, 0, 0], squash), leaf);
      // decompose reads a rotation that is not the identity, or this proves nothing.
      expect(decomposed(leaf), JSON.stringify(squash)).not.toEqual([0, 0, 0, 1]);
      expect(transform, JSON.stringify(squash)).toMatchObject({
        quaternion: [0, 0, 0, 1],
        scale: lengths,
      });
    }
  });

  it('reads a squash from the matrix, not the scale: a matrix set by hand', () => {
    const handSet = new Object3D();
    handSet.matrixAutoUpdate = false;
    handSet.matrix.makeScale(1, 0, 1);
    const leaf = group([0, 41, 20]);
    const transform = servedAtEnd(group([30, 15, 0]), handSet, leaf);
    // Its scale says nothing of the squash, and decompose reads a rotation
    // that is not the identity, or this proves nothing.
    expect(handSet.scale.toArray()).toEqual([1, 1, 1]);
    expect(decomposed(leaf)).not.toEqual([0, 0, 0, 1]);
    expect(transform).toMatchObject({ quaternion: [0, 0, 0, 1], scale: [0.939693, 0.34202, 1] });
  });

  it('reads a squash at any size: one a million times larger', () => {
    // The squash of the counter-turned test above, under a group a million
    // times larger.
    const leaf = group([-26, 0, 0]);
    const transform = servedAtEnd(
      group([0, 0, 0], [1e6, 1e6, 1e6]),
      group([30, 15, 0]),
      group([0, 0, 0], [1, 0, 1]),
      group([26, 0, 0]),
      leaf
    );
    // decompose reads a rotation that is not the identity, or this proves nothing.
    expect(decomposed(leaf)).not.toEqual([0, 0, 0, 1]);
    expect(transform).toMatchObject({ quaternion: [0, 0, 0, 1], scale: [1e6, 0, 1e6] });
  });

  it('reads a squash whatever stretches the squashed axis: a stretch of 1e8', () => {
    // The counter-turned squash of the mounted test above, with the object
    // stretched 1e8 along the squashed axis. That multiplies the rounding
    // noise left in its y column by 1e8, to about 5e-9 of the length of the
    // other two.
    const at = (degrees: number) => {
      const leaf = group([-degrees, 0, 0], [1, 1e8, 1]);
      const transform = servedAtEnd(
        group([30, 15, 0]),
        group([0, 0, 0], [1, 0, 1]),
        group([degrees, 0, 0]),
        leaf
      );
      return { transform, decomposed: decomposed(leaf) };
    };
    const [a, b] = [at(25), at(26)];
    // decompose reads the two turns differently, or this proves nothing.
    expect(b.decomposed).not.toEqual(a.decomposed);
    expect(a.transform).toMatchObject({ quaternion: [0, 0, 0, 1], scale: [1, 0, 1] });
    expect(b.transform).toEqual(a.transform);
  });

  it('reads a squash in a world matrix the app sets, where its own matrix shows none', () => {
    // The app sets this world matrix itself, to a turn squashed flat on y.
    const shape = group([30, 15, 0], [1, 0, 1]);
    shape.updateMatrix();
    const appSet = new Object3D();
    appSet.matrixWorldAutoUpdate = false;
    appSet.matrixWorld.copy(shape.matrix);
    const leaf = group([0, 41, 20]);
    const transform = servedAtEnd(appSet, leaf);
    // Its own matrix is the identity, and decompose reads a rotation that is
    // not the identity, or this proves nothing.
    expect(appSet.matrix.equals(new Matrix4())).toBe(true);
    expect(decomposed(leaf)).not.toEqual([0, 0, 0, 1]);
    expect(transform).toMatchObject({ quaternion: [0, 0, 0, 1], scale: [0.939693, 0.34202, 1] });
  });

  it('stops at a world matrix the app sets: one under a squash is served as decompose reads it', () => {
    // The app sets this world matrix itself, to a turn of 40° about x, so
    // the squash above it does not reach the object below. three.js derives
    // a world matrix only where `matrixWorldAutoUpdate` is true, so any other
    // value, as plain JavaScript may set, marks one the app sets.
    const turn = new Matrix4().makeRotationX((40 * Math.PI) / 180);
    for (const flag of [false, 0, null, undefined]) {
      const appSet = new Object3D();
      // type-boundary: the subject is a flag plain JavaScript may set to 0, null or undefined, which `matrixWorldAutoUpdate: boolean` forbids
      appSet.matrixWorldAutoUpdate = flag as unknown as boolean;
      expect(appSet.matrixWorldAutoUpdate, String(flag)).toBe(flag);
      appSet.matrixWorld.copy(turn);
      const squash = group([0, 0, 0], [1, 0, 1]);
      const transform = servedAtEnd(squash, appSet, new Object3D());
      // The group above is squashed, and three kept the world matrix the app
      // set, or this proves nothing.
      expect(squash.matrixWorld.determinantAffine(), String(flag)).toBe(0);
      expect(appSet.matrixWorld.equals(turn), String(flag)).toBe(true);
      expect(transform, String(flag)).toMatchObject({
        quaternion: [0.34202, 0, 0, 0.939693],
        scale: [1, 1, 1],
      });
    }
  });

  it('serves an object so small its determinant computes to exactly 0 as the identity and a scale of 0', () => {
    const leaf = group([40, 0, 0], [1e-110, 1e-110, 1e-110]);
    const transform = servedAtEnd(leaf);
    // decompose answers [1, 1, 1] for it, or this proves nothing.
    const decomposedScale = new Vector3();
    leaf.matrixWorld.decompose(new Vector3(), new ThreeQuaternion(), decomposedScale);
    expect(decomposedScale.toArray()).toEqual([1, 1, 1]);
    expect(transform).toMatchObject({ quaternion: [0, 0, 0, 1], scale: [0, 0, 0] });
  });

  it('serves an object from a copy of three with no determinantAffine and no matrixWorldAutoUpdate', () => {
    // An app may load a second copy of three (geometry/scene-graph.ts). Once
    // their world matrices are computed, this makes objects look like ones
    // from a copy that has neither: nothing may call the method, and the walk
    // goes on past each of them, since such a copy derives every world matrix.
    function asFromAnotherCopy(...objects: Object3D[]): void {
      for (const object of objects) {
        const own = object.matrixWorld.clone();
        const foreign = { elements: own.elements, decompose: own.decompose.bind(own) };
        // type-boundary: the subject is a world matrix from another copy of three, with no determinantAffine, which `matrixWorld: Matrix4` forbids
        object.matrixWorld = foreign as unknown as Matrix4;
        Reflect.deleteProperty(object, 'matrixWorldAutoUpdate');
        expect(object.matrixWorld).toBe(foreign);
        expect('determinantAffine' in object.matrixWorld).toBe(false);
        expect(object.matrixWorldAutoUpdate).toBeUndefined();
      }
    }

    // The walk goes on past the object and the group it is in to reach the
    // squash: neither world matrix shows it, since the object's is the
    // group's, in which decompose reads a rotation that is not the identity
    // (or this proves nothing).
    const turn = group([30, 15, 0]);
    const squash = group([0, 0, 0], [1, 0, 1]);
    const middle = group([0, 41, 20]);
    const leaf = new Object3D();
    servedAtEnd(turn, squash, middle, leaf);
    expect(leaf.matrixWorld.equals(middle.matrixWorld)).toBe(true);
    expect(decomposed(leaf)).not.toEqual([0, 0, 0, 1]);
    asFromAnotherCopy(turn, squash, middle, leaf);
    expect(worldTransform(leaf)).toMatchObject({
      quaternion: [0, 0, 0, 1],
      scale: [0.939693, 0.34202, 1],
    });

    const tiny = group([40, 0, 0], [1e-110, 1e-110, 1e-110]);
    servedAtEnd(tiny);
    asFromAnotherCopy(tiny);
    expect(worldTransform(tiny)).toMatchObject({ quaternion: [0, 0, 0, 1], scale: [0, 0, 0] });
  });

  it('keeps the rotation of a turned object ten million times smaller', () => {
    const transform = servedAtEnd(group([40, 0, 0], [1e-7, 1e-7, 1e-7]));
    expect(transform.quaternion).toEqual([0.34202, 0, 0, 0.939693]);
  });

  it('keeps the rotation of a turned object scaled to almost 0, but not 0, on one axis', () => {
    const transform = servedAtEnd(group([40, 0, 0], [1, 1e-13, 1]));
    expect(transform.quaternion).toEqual([0.34202, 0, 0, 0.939693]);
  });
});
