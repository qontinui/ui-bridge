/**
 * The see-through mark in a glTF asset: GLTFLoader copies a node's `extras`
 * into its `userData`, so `"extras": { "occludes": false }` on a node marks
 * it the way `userData.occludes = false` does in code.
 *
 * Each case parses a real inline glTF through GLTFLoader: an entity node
 * (`extras.bridge`, registered by `useGltfEntities`) and a pane node in front
 * of it. A pane whose mesh has one primitive is itself the mesh a ray hits.
 * One whose mesh has two, one per material say, is a group over one mesh per
 * primitive, so its mark sits on the group, above the mesh a ray hits, and
 * `occludedBy` names that mesh, not the node. The rig is visibility.test.tsx's:
 * an 800 x 800 canvas and a perspective camera at z = 6 with a 90-degree fov
 * looking at the origin.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { useGltfEntities } from '../loaders/gltf-entities';
import { SceneBridge } from '../react/SceneBridge';
import { mount, type Mounted } from '../test-support/mount';
import { Cam } from '../test-support/scene-parts';

const RIG = { width: 800, height: 800 };
let mounted: Mounted | null = null;

afterEach(async () => {
  await mounted?.renderer.unmount();
  mounted = null;
});

/** The pane node: its name, its extras, and whether its mesh has two primitives. */
interface Pane {
  name?: string;
  extras?: Record<string, unknown>;
  twoPrimitives?: boolean;
}

/**
 * A glTF 2.0 asset of two nodes facing the camera: the entity `lot` at the
 * origin, a triangle (0, 0, 0), (1, 0, 0), (0, 1, 0), and the pane, named
 * `Glass` unless `name` says otherwise, scaled by 4 and moved to z = 3, where
 * the same triangle covers every ray from the camera to the lot. With
 * `twoPrimitives`, the pane's mesh is `Framed`, whose first primitive is that
 * triangle and whose second, (2, 2, 0), (3, 2, 0), (2, 3, 0), covers none of
 * those rays.
 */
function asset({ name = 'Glass', extras, twoPrimitives = false }: Pane = {}): string {
  return JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ name: 'Yard', nodes: [0, 1] }],
    nodes: [
      { name: 'Lot', mesh: 0, extras: { bridge: { id: 'lot', kind: 'plot' } } },
      {
        name,
        mesh: twoPrimitives ? 1 : 0,
        translation: [-1.5, -1.5, 3],
        scale: [4, 4, 1],
        ...(extras ? { extras } : {}),
      },
    ],
    meshes: [
      { name: 'Tri', primitives: [{ attributes: { POSITION: 0 } }] },
      {
        name: 'Framed',
        primitives: [{ attributes: { POSITION: 0 } }, { attributes: { POSITION: 1 } }],
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
      {
        bufferView: 1,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [2, 2, 0],
        max: [3, 3, 0],
      },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 1, byteOffset: 0, byteLength: 36 },
    ],
    buffers: [
      {
        byteLength: 36,
        uri: 'data:application/octet-stream;base64,AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAgD8AAAAA',
      },
      {
        byteLength: 36,
        uri: 'data:application/octet-stream;base64,AAAAQAAAAEAAAAAAAABAQAAAAEAAAAAAAAAAQAAAQEAAAAAA',
      },
    ],
  });
}

function parse(gltf: string): Promise<Object3D> {
  return new Promise((resolve, reject) => {
    new GLTFLoader().parse(gltf, '', (parsed) => resolve(parsed.scene), reject);
  });
}

function Asset({ root }: { root: Object3D }) {
  useGltfEntities(root, { assetId: 'yard' });
  return <primitive object={root} />;
}

async function mountAsset(root: Object3D): Promise<Mounted> {
  return mount(
    (registry) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="yard" registry={registry}>
          <Asset root={root} />
        </SceneBridge>
      </>
    ),
    RIG
  );
}

function lot(m: Mounted) {
  const found = m.scene('yard').entities.find((e) => e.id === 'lot');
  if (!found) throw new Error('no entity lot');
  return found;
}

describe('the see-through mark in a glTF asset', () => {
  it('reads an entity behind a node whose extras carry occludes: false visible', async () => {
    const root = await parse(asset({ extras: { occludes: false } }));
    expect(root.getObjectByName('Glass')?.userData.occludes).toBe(false);
    mounted = await mountAsset(root);
    const e = lot(mounted);
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['visible', undefined, undefined]);
  });

  it('lets the same node without the mark occlude the entity, naming it', async () => {
    const root = await parse(asset());
    expect(root.getObjectByName('Glass')?.userData.occludes).toBeUndefined();
    mounted = await mountAsset(root);
    const e = lot(mounted);
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['occluded', 'Glass', 100]);
  });

  it('reads an entity behind a marked node whose mesh has two primitives visible: the mark is on the group', async () => {
    const root = await parse(asset({ extras: { occludes: false }, twoPrimitives: true }));
    const glass = root.getObjectByName('Glass');
    expect([glass?.type, glass?.userData.occludes]).toEqual(['Group', false]);
    expect(glass?.children.map((mesh) => [mesh.type, mesh.name])).toEqual([
      ['Mesh', 'Framed'],
      ['Mesh', 'Framed_1'],
    ]);
    mounted = await mountAsset(root);
    const e = lot(mounted);
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['visible', undefined, undefined]);
  });

  it('names the mesh the ray hit, not the node, when that node without the mark occludes the entity', async () => {
    const root = await parse(asset({ twoPrimitives: true }));
    mounted = await mountAsset(root);
    const e = lot(mounted);
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['occluded', 'Framed', 100]);
  });

  it('names an occluding node by the name GLTFLoader sanitised', async () => {
    const root = await parse(asset({ name: 'Glass Pane' }));
    expect(root.getObjectByName('Glass_Pane')?.userData.name).toBe('Glass Pane');
    mounted = await mountAsset(root);
    const e = lot(mounted);
    expect([e.visibility, e.occludedBy, e.occludedPct]).toEqual(['occluded', 'Glass_Pane', 100]);
  });
});
