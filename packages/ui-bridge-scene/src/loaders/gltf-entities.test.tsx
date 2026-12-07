/**
 * `useGltfEntities` (plan 2026-12-06-game-bridge-followups-scene-adapter,
 * Phase 6): glTF nodes carrying `extras.bridge` become auto entities with
 * stable ids, and nothing else registers.
 *
 * Most cases run on a hand-built `Object3D` tree shaped like GLTFLoader
 * output (original names in `userData.name`, extras merged into `userData`);
 * one parses a real inline glTF with an embedded buffer through GLTFLoader.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, type Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { SceneBridge } from '../react/SceneBridge';
import { mount, type Mounted } from '../test-support/mount';
import { Box, Cam } from '../test-support/scene-parts';
import type { SceneEntityAction, SceneEntry } from '../types';
import {
  useGltfEntities,
  type GltfEntitiesOptions,
  type GltfEntitiesResult,
} from './gltf-entities';

let mounted: Mounted[] = [];

afterEach(async () => {
  for (const m of mounted) await m.renderer.unmount();
  mounted = [];
});

/** A node as GLTFLoader leaves it: sanitised `name`, original name and extras in `userData`. */
function node(originalName: string, extras: Record<string, unknown> = {}, mesh = true): Object3D {
  const o = mesh ? new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial()) : new Group();
  o.name = originalName.replace(/\s/g, '_');
  o.userData = { name: originalName, ...extras };
  return o;
}

/**
 * The hand-built asset: two authored plots, an unmarked tree, a shop with
 * `bridge` but no id (its id is generated from the name path), and an
 * unmarked group.
 */
function town(): Group {
  const root = new Group();
  root.name = 'Scene';
  const plots = node('Plots', {}, false);
  const plot1 = node('Plot 1', { bridge: { id: 'plot-1', kind: 'plot', label: 'Plot One' } });
  plot1.position.set(-2, 0, 0);
  const plot2 = node('Plot 2', { bridge: { id: 'plot-2', kind: 'plot' } });
  plot2.position.set(2, 0, 0);
  const tree = node('Tree');
  const shop = node('Corner Shop', { bridge: { kind: 'shop' } });
  plots.add(plot1, plot2, tree, shop);
  root.add(plots, node('Props', {}, false));
  return root;
}

let lastResult: GltfEntitiesResult | null = null;

function Asset({ root, options }: { root: Object3D; options: GltfEntitiesOptions }) {
  lastResult = useGltfEntities(root, options);
  return <primitive object={root} />;
}

async function load(
  root: Object3D,
  options: GltfEntitiesOptions = { assetId: 'town' },
  extra: ReactNode = null,
  extraFirst: ReactNode = null
): Promise<Mounted> {
  const m = await mount((registry) => (
    <>
      <Cam position={[0, 0, 8]} />
      <SceneBridge id="city" registry={registry}>
        {extraFirst}
        <Asset root={root} options={options} />
        {extra}
      </SceneBridge>
    </>
  ));
  mounted.push(m);
  return m;
}

function ids(entry: SceneEntry): string[] {
  return entry.entities.map((e) => e.id).sort();
}

/** A minimal glTF 2.0 asset: one triangle mesh, its buffer embedded as a data URI. */
function inlineGltf(): string {
  return JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ name: 'Town', nodes: [0] }],
    nodes: [
      { name: 'Lots', children: [1, 2, 3] },
      { name: 'Lot A', mesh: 0, extras: { bridge: { id: 'lot-a', kind: 'plot' } } },
      { name: 'Lot B', mesh: 0, translation: [2, 0, 0], extras: { bridge: {} } },
      { name: 'Fence', mesh: 0, translation: [-2, 0, 0] },
    ],
    meshes: [{ name: 'Tri', primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [
      {
        byteLength: 36,
        uri: 'data:application/octet-stream;base64,AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAgD8AAAAA',
      },
    ],
  });
}

function parseGltf(): Promise<Object3D> {
  return new Promise((resolve, reject) => {
    new GLTFLoader().parse(inlineGltf(), '', (gltf) => resolve(gltf.scene), reject);
  });
}

describe('useGltfEntities: registration', () => {
  it('registers nodes with extras under their authored ids, and no node without extras', async () => {
    const m = await load(town());
    expect(ids(m.scene())).toEqual(['plot-1', 'plot-2', 'town.plots.corner-shop']);
    expect(m.registry.getElement('scene:city:plot-1')).toBeDefined();
    const plot1 = m.scene().entities.find((e) => e.id === 'plot-1');
    expect([plot1?.kind, plot1?.label]).toEqual(['plot', 'Plot One']);
    const shop = m.scene().entities.find((e) => e.id === 'town.plots.corner-shop');
    expect([shop?.kind, shop?.label]).toEqual(['shop', 'Corner Shop']);
    expect(lastResult?.issues).toEqual([]);
    expect(m.scene().registrationIssues).toEqual([]);
  });

  it('gives a node with bridge but no id assetId plus its slugified name path, identical across two loads', async () => {
    const first = await load(town());
    const firstIds = ids(first.scene());
    await first.renderer.unmount();
    mounted = [];
    const second = await load(town());
    expect(ids(second.scene())).toEqual(firstIds);
    expect(firstIds).toContain('town.plots.corner-shop');
  });

  it('builds no id from a three.js uuid or id', async () => {
    const root = town();
    const m = await load(root);
    expect(ids(m.scene())).toEqual(['plot-1', 'plot-2', 'town.plots.corner-shop']);
    const forbidden: string[] = [];
    root.traverse((o) => forbidden.push(o.uuid, String(o.id)));
    for (const id of ids(m.scene())) {
      for (const part of id.split('.')) expect(forbidden).not.toContain(part);
      for (const f of forbidden) if (f.length > 4) expect(id.includes(f)).toBe(false);
    }
  });

  it('registers a real GLTFLoader.parse of an inline glTF, with the same ids on a second parse', async () => {
    const first = await load(await parseGltf(), { assetId: 'town' });
    const firstIds = ids(first.scene());
    expect(firstIds).toEqual(['lot-a', 'town.lots.lot-b']);
    const lotB = first.scene().entities.find((e) => e.id === 'town.lots.lot-b');
    expect([lotB?.kind, lotB?.label, lotB?.registration]).toEqual([
      'unclassified',
      'Lot B',
      'auto',
    ]);
    await first.renderer.unmount();
    mounted = [];
    const second = await load(await parseGltf(), { assetId: 'town' });
    expect(ids(second.scene())).toEqual(firstIds);
  });
});

describe('useGltfEntities: refusals', () => {
  it('refuses a duplicate id duplicate_entity_id and keeps the first entity registered', async () => {
    const root = town();
    const dup = node('Plot 1 copy', { bridge: { id: 'plot-1', kind: 'plot', label: 'Impostor' } });
    root.add(dup);
    const m = await load(root);
    expect(lastResult?.issues).toEqual([
      { code: 'duplicate_entity_id', id: 'plot-1', path: 'plot-1-copy' },
    ]);
    expect(m.scene().registrationIssues).toEqual(lastResult?.issues);
    const plot1 = m.scene().entities.find((e) => e.id === 'plot-1');
    expect(plot1?.label).toBe('Plot One');
    expect(lastResult?.entityIds.filter((id) => id === 'plot-1')).toEqual(['plot-1']);
  });

  it('refuses a duplicate of an entity the app declared, leaving the declared one', async () => {
    const m = await load(town(), { assetId: 'town' }, null, <Box id="plot-2" />);
    expect(lastResult?.issues).toEqual([
      { code: 'duplicate_entity_id', id: 'plot-2', path: 'plots.plot-2' },
    ]);
    const plot2 = m.scene().entities.find((e) => e.id === 'plot-2');
    expect([plot2?.registration, plot2?.label]).toEqual(['declared', 'Box plot-2']);
  });

  it('leaves a declared entity that replaced an auto one registered when the hook unmounts', async () => {
    // A declared entity registered after the walk replaces the auto row
    // (registerEntity's replace semantics); the hook's cleanup must not
    // then remove the declared one.
    const m = await load(town(), { assetId: 'town' }, <Box id="plot-2" />);
    expect(m.scene().entities.find((e) => e.id === 'plot-2')?.registration).toBe('declared');
    expect(ids(m.scene())).toEqual(['plot-1', 'plot-2', 'town.plots.corner-shop']);
    // The Box keeps its child slot, so React keeps it mounted: only the
    // hook's cleanup runs.
    await m.renderer.update(
      <>
        <Cam position={[0, 0, 8]} />
        <SceneBridge id="city" registry={m.registry}>
          {null}
          {null}
          <Box id="plot-2" />
        </SceneBridge>
      </>
    );
    expect(ids(m.scene())).toEqual(['plot-2']);
    expect(m.registry.getElement('scene:city:plot-2')).toBeDefined();
  });

  it('refuses nodes past the cap entity_cap_exceeded, with a count', async () => {
    const root = new Group();
    for (let i = 0; i < 5; i++) root.add(node(`Lot ${i}`, { bridge: {} }));
    const m = await load(root, { assetId: 'town', cap: 3 });
    expect(ids(m.scene())).toEqual(['town.lot-0', 'town.lot-1', 'town.lot-2']);
    expect(m.scene().registrationIssues).toEqual([{ code: 'entity_cap_exceeded', count: 2 }]);
  });

  it('defaults the cap to 256', async () => {
    const root = new Group();
    for (let i = 0; i < 258; i++) root.add(node(`Lot ${i}`, { bridge: {} }, false));
    const m = await load(root);
    expect(m.scene().entities.length).toBe(256);
    expect(m.scene().registrationIssues).toEqual([{ code: 'entity_cap_exceeded', count: 2 }]);
  });

  it('refuses a bridge that is not an object invalid_bridge_extras', async () => {
    const root = new Group();
    root.add(node('Lot X', { bridge: 'yes' }), node('Lot Y', { bridge: ['a'] }));
    const m = await load(root);
    expect(m.scene().entities).toEqual([]);
    expect(m.scene().registrationIssues).toEqual([
      { code: 'invalid_bridge_extras', path: 'lot-x' },
      { code: 'invalid_bridge_extras', path: 'lot-y' },
    ]);
  });

  it('refuses an authored id outside the grammar, naming it, and never substitutes a fallback', async () => {
    const root = new Group();
    root.add(
      node('Lot Colon', { bridge: { id: 'scene:city:x' } }),
      node('Lot Slash', { bridge: { id: 'a/b' } }),
      node('Lot Upper', { bridge: { id: 'Plot-1' } })
    );
    const m = await load(root);
    expect(m.scene().entities).toEqual([]);
    expect(m.registry.getAllElements().filter((e) => e.id.startsWith('scene:city:'))).toEqual([]);
    expect(m.scene().registrationIssues).toEqual([
      { code: 'invalid_bridge_extras', id: 'scene:city:x', path: 'lot-colon' },
      { code: 'invalid_bridge_extras', id: 'a/b', path: 'lot-slash' },
      { code: 'invalid_bridge_extras', id: 'Plot-1', path: 'lot-upper' },
    ]);
  });

  it('refuses a generated id longer than the grammar allows, with the node path', async () => {
    const root = new Group();
    root.add(node('L'.repeat(140), { bridge: {} }));
    const m = await load(root);
    expect(m.scene().entities).toEqual([]);
    expect(m.scene().registrationIssues).toEqual([
      { code: 'invalid_bridge_extras', path: 'l'.repeat(140) },
    ]);
  });

  it('throws at the hook call on an assetId outside the grammar', async () => {
    await expect(load(town(), { assetId: 'Town:1' })).rejects.toThrow(/assetId/);
  });
});

describe('useGltfEntities: labels and actions', () => {
  it('strips control characters from a label and caps it at 200 characters', async () => {
    const root = new Group();
    root.add(
      node('Lot A', { bridge: { id: 'lot-a', label: 'Lot\u0000 A\u001b[31m\u0007\u009b' } }),
      node('Lot B', { bridge: { id: 'lot-b', label: 'x'.repeat(500) } })
    );
    const m = await load(root);
    const label = (id: string) => m.scene().entities.find((e) => e.id === id)?.label;
    expect(label('lot-a')).toBe('Lot A[31m');
    expect(label('lot-b')).toBe('x'.repeat(200));
  });

  it('attaches read actions to every auto entity', async () => {
    const seen: string[] = [];
    const m = await load(town(), {
      assetId: 'town',
      actions: (n) => [
        {
          id: 'inspect',
          effect: 'read',
          handler: () => {
            seen.push(n.id);
            return n.id;
          },
        },
      ],
    });
    const row = m.registry.getElement('scene:city:plot-1');
    expect(row).toBeDefined();
    const answer = await m.registry
      .getElement('scene:city:plot-1')
      ?.customActions?.inspect?.handler();
    expect([answer, seen]).toEqual(['plot-1', ['plot-1']]);
  });

  it('throws on a non-read action', async () => {
    const write: SceneEntityAction = { id: 'demolish', effect: 'write', handler: () => null };
    await expect(load(town(), { assetId: 'town', actions: [write] })).rejects.toThrow(
      /only 'read' actions/
    );
    await expect(load(town(), { assetId: 'town', actions: () => [write] })).rejects.toThrow(
      /only 'read' actions/
    );
  });
});

describe('useGltfEntities: lifecycle and rows', () => {
  it('unregisters every auto entity on unmount, and clears its issues', async () => {
    const root = town();
    root.add(node('Dup', { bridge: { id: 'plot-1' } }));
    const m = await load(root, { assetId: 'town' }, <Box id="declared-box" />);
    expect(m.scene().registrationIssues.length).toBe(1);
    await m.renderer.update(
      <>
        <Cam position={[0, 0, 8]} />
        <SceneBridge id="city" registry={m.registry}>
          <Box id="declared-box" />
        </SceneBridge>
      </>
    );
    expect(ids(m.scene())).toEqual(['declared-box']);
    expect(m.scene().registrationIssues).toEqual([]);
    expect(
      m.registry
        .getAllElements()
        .map((e) => e.id)
        .filter((id) => id.startsWith('scene:city:'))
    ).toEqual(['scene:city:declared-box']);
  });

  it("reads registration 'auto' on hook rows and 'declared' on useSceneEntity rows", async () => {
    const m = await load(town(), { assetId: 'town' }, <Box id="declared-box" />);
    const reg = Object.fromEntries(m.scene().entities.map((e) => [e.id, e.registration]));
    expect(reg).toEqual({
      'plot-1': 'auto',
      'plot-2': 'auto',
      'town.plots.corner-shop': 'auto',
      'declared-box': 'declared',
    });
  });
});
