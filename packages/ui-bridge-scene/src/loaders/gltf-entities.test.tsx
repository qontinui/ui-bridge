/**
 * `useGltfEntities` (plan 2026-12-06-game-bridge-followups-scene-adapter,
 * Phase 6): glTF nodes carrying `extras.bridge` become auto entities with
 * stable ids, and nothing else registers.
 *
 * Most cases run on a hand-built `Object3D` tree shaped like GLTFLoader
 * output (original names in `userData.name`, extras merged into `userData`);
 * one parses a real inline glTF with an embedded buffer through GLTFLoader.
 */
import { Component, useLayoutEffect, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UIBridgeRegistry } from '@qontinui/ui-bridge';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, type Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { SceneBridge, useSceneRuntime } from '../react/SceneBridge';
import { mount, type Mounted } from '../test-support/mount';
import { Box, Cam, CaptureRuntime } from '../test-support/scene-parts';
import type { SemanticContribution, SemanticSnapshot } from '@qontinui/ui-bridge';
import { sceneContribution } from '../registry/scene-digest';
import type { SceneRuntime } from '../registry/scene-runtime';
import type { SceneEntityAction, SceneEntry } from '../types';
import {
  registerGltfEntities,
  unregisterGltfEntities,
  useGltfEntities,
  type GltfEntitiesOptions,
  type GltfEntitiesResult,
} from './gltf-entities';

/** A parameterless action still declares its (empty) params (Phase 3). */
const NO_PARAMS = { type: 'object', properties: {}, additionalProperties: false };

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

/** Registers `object` as a declared entity, as `useSceneEntity` does for its ref. */
function Declare({ id, object }: { id: string; object: Object3D }) {
  const runtime = useSceneRuntime();
  useLayoutEffect(() => {
    if (!runtime) return;
    runtime.registerEntity({ id, kind: 'declared', label: `Declared ${id}`, object });
    return () => runtime.unregisterEntity(id);
  }, [runtime, id, object]);
  return null;
}

/** Catches a child's throw, so the scene around it stays mounted. */
class Boundary extends Component<
  { children: ReactNode; onError: (error: unknown) => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

let lastResult: GltfEntitiesResult | null = null;

function Asset({ root, options }: { root: Object3D; options: GltfEntitiesOptions }) {
  lastResult = useGltfEntities(root, options);
  return <primitive object={root} />;
}

interface CityProps {
  registry: UIBridgeRegistry;
  root: Object3D | null;
  options?: GltfEntitiesOptions;
  extra?: ReactNode;
  extraFirst?: ReactNode;
  host?: HTMLElement;
}

/** The test scene. Rendering it again with new props keeps every child mounted. */
function City({
  registry,
  root,
  options = { assetId: 'town' },
  extra = null,
  extraFirst = null,
  host,
}: CityProps) {
  return (
    <>
      <Cam position={[0, 0, 8]} />
      <SceneBridge id="city" registry={registry} host={host}>
        {extraFirst}
        {root ? <Asset root={root} options={options} /> : null}
        {extra}
      </SceneBridge>
    </>
  );
}

async function load(
  root: Object3D,
  options: GltfEntitiesOptions = { assetId: 'town' },
  extra: ReactNode = null,
  extraFirst: ReactNode = null,
  more: { registry?: UIBridgeRegistry; host?: HTMLElement } = {}
): Promise<Mounted> {
  const m = await mount(
    (registry) => (
      <City
        registry={registry}
        root={root}
        options={options}
        extra={extra}
        extraFirst={extraFirst}
        host={more.host}
      />
    ),
    more.registry ? { registry: more.registry } : {}
  );
  mounted.push(m);
  return m;
}

function sceneRows(registry: UIBridgeRegistry): string[] {
  return registry
    .getAllElements()
    .map((e) => e.id)
    .filter((id) => id.startsWith('scene:city:'))
    .sort();
}

function ids(entry: SceneEntry): string[] {
  return entry.entities.map((e) => e.id).sort();
}

/** Scene `city`'s contribution, as `GET /ai/snapshot` serves it. */
async function aiContribution(m: Mounted): Promise<SemanticContribution> {
  const response = (await m.handlers.getSemanticSnapshot()) as { data?: SemanticSnapshot };
  const c = response.data?.contributions?.['scene:city'];
  if (!c) throw new Error('no contribution "scene:city"');
  return c;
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

  it('builds no id from a three.js uuid, id or child index: reordered children keep their ids', async () => {
    const first = await load(town());
    const firstIds = ids(first.scene());
    await first.renderer.unmount();
    mounted = [];
    // The same asset with its children reversed, behind an extra unmarked node.
    const root = town();
    for (const parent of [root, ...root.children]) parent.children.reverse();
    root.children[0].children.unshift(node('Lamp'));
    const uuids: string[] = [];
    root.traverse((o) => uuids.push(o.uuid));
    const second = await load(root);
    expect(ids(second.scene())).toEqual(firstIds);
    for (const id of firstIds) for (const u of uuids) expect(id.includes(u)).toBe(false);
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

  it("names a duplicate_entity_id refusal by its code in the scene's AI contribution, and moves its digest", async () => {
    const root = town();
    root.add(node('Plot 1 copy', { bridge: { id: 'plot-1', kind: 'plot', label: 'Impostor' } }));
    const m = await load(root);
    const c = await aiContribution(m);
    expect(c.facts).toMatchObject({ registrationIssues: 1, 'issue:duplicate_entity_id': 1 });
    expect(c.summary).toContain('; 1 registration issue (duplicate_entity_id 1); ');
    // The summary and the facts name the issue by its code alone: neither the
    // refused id nor the path, though this host serves both.
    expect(JSON.stringify([c.summary, c.facts])).not.toContain('plot-1');
    // The same entry without its issues is the control.
    const entry = m.scene();
    expect(sceneContribution(entry).digest).not.toBe(
      sceneContribution({ ...entry, registrationIssues: [] }).digest
    );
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

describe('useGltfEntities: a registration that takes a walked id', () => {
  const plot1Taken = { code: 'duplicate_entity_id', id: 'plot-1', path: 'plots.plot-1' };
  const plot2Taken = { code: 'duplicate_entity_id', id: 'plot-2', path: 'plots.plot-2' };

  it('reports a declared entity after the asset in the same commit as a duplicate, and drops its id', async () => {
    const m = await load(town(), { assetId: 'town' }, <Box id="plot-2" />);
    expect(lastResult).toEqual({
      entityIds: ['plot-1', 'town.plots.corner-shop'],
      issues: [plot2Taken],
    });
    expect(m.scene().registrationIssues).toEqual([plot2Taken]);
    const plot2 = m.scene().entities.find((e) => e.id === 'plot-2');
    expect([plot2?.registration, plot2?.label]).toEqual(['declared', 'Box plot-2']);
  });

  it('reports a declared entity mounted in a later commit as a duplicate', async () => {
    const root = town();
    const m = await load(root);
    expect(lastResult?.entityIds).toContain('plot-2');
    await m.renderer.update(<City registry={m.registry} root={root} extra={<Box id="plot-2" />} />);
    expect(lastResult).toEqual({
      entityIds: ['plot-1', 'town.plots.corner-shop'],
      issues: [plot2Taken],
    });
    expect(m.scene().registrationIssues).toEqual([plot2Taken]);
    expect(m.scene().entities.find((e) => e.id === 'plot-2')?.registration).toBe('declared');
  });

  it('keeps the duplicate after the declared entity unmounts, until the next walk', async () => {
    const root = town();
    const m = await load(root, { assetId: 'town' }, <Box id="plot-2" />);
    // The declared entity leaves: the id is gone, and the issue stays with the walk.
    await m.renderer.update(<City registry={m.registry} root={root} />);
    expect(ids(m.scene())).toEqual(['plot-1', 'town.plots.corner-shop']);
    expect(lastResult).toEqual({
      entityIds: ['plot-1', 'town.plots.corner-shop'],
      issues: [plot2Taken],
    });
    expect(m.scene().registrationIssues).toEqual([plot2Taken]);
    // The next walk (a new root) finds the id free again.
    await m.renderer.update(<City registry={m.registry} root={town()} />);
    expect(lastResult).toEqual({
      entityIds: ['plot-1', 'plot-2', 'town.plots.corner-shop'],
      issues: [],
    });
    expect(m.scene().registrationIssues).toEqual([]);
  });

  it("does not publish an id taken while the hook's cleanup removes the walk's entities", async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const capture = <CaptureRuntime into={runtime} />;
    const m = await load(town(), { assetId: 'town' }, null, capture);
    const r = runtime.current as SceneRuntime;
    // The cleanup removes plot-1 first. A listener of that removal takes plot-2,
    // which the cleanup has not reached, and reads the issues while it runs.
    let during: unknown = 'not read';
    const stop = m.registry.on<{ id: string }>('element:unregistered', (event) => {
      if (event.data.id !== 'scene:city:plot-1' || during !== 'not read') return;
      const holder = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
      r.registerEntity({ id: 'plot-2', kind: 'k', label: 'Holder', object: holder });
      during = m.scene().registrationIssues;
    });
    await m.renderer.update(<City registry={m.registry} root={null} extraFirst={capture} />);
    stop();
    expect(during).toEqual([]);
    expect(m.scene().registrationIssues).toEqual([]);
    expect(sceneRows(m.registry)).toEqual(['scene:city:plot-2']);
  });

  it('reports a walked node declared under its own id after the walk as a duplicate too', async () => {
    const root = town();
    const plot1 = root.children[0].children[0];
    const m = await load(root, { assetId: 'town' }, <Declare id="plot-1" object={plot1} />);
    expect(lastResult).toEqual({
      entityIds: ['plot-2', 'town.plots.corner-shop'],
      issues: [plot1Taken],
    });
    expect(m.scene().registrationIssues).toEqual([plot1Taken]);
    expect(m.scene().entities.find((e) => e.id === 'plot-1')?.registration).toBe('declared');
  });

  it('reports two ids taken after one walk, each once, in the order they were taken', async () => {
    // Taken in the reverse of walk order, so take order and walk order differ.
    const taking = (
      <>
        <Box id="plot-2" />
        <Box id="plot-1" />
      </>
    );
    const m = await load(town(), { assetId: 'town' }, taking);
    expect(lastResult).toEqual({
      entityIds: ['town.plots.corner-shop'],
      issues: [plot2Taken, plot1Taken],
    });
    expect(m.scene().registrationIssues).toEqual([plot2Taken, plot1Taken]);
  });

  it('appends the duplicate after the walk issues, the cap included, where a declaration before the walk is refused in walk order', async () => {
    const asset = () => {
      const root = town();
      root.add(node('Plot 1 copy', { bridge: { id: 'plot-1' } }));
      return root;
    };
    const copyTaken = { code: 'duplicate_entity_id', id: 'plot-1', path: 'plot-1-copy' };
    const capped = { code: 'entity_cap_exceeded', count: 1 };
    const after = await load(asset(), { assetId: 'town', cap: 2 }, <Box id="plot-2" />);
    expect(lastResult).toEqual({ entityIds: ['plot-1'], issues: [copyTaken, capped, plot2Taken] });
    expect(after.scene().registrationIssues).toEqual([copyTaken, capped, plot2Taken]);
    // Declared before the walk, the id is refused in walk order and frees its cap slot.
    const before = await load(asset(), { assetId: 'town', cap: 2 }, null, <Box id="plot-2" />);
    expect(lastResult).toEqual({
      entityIds: ['plot-1', 'town.plots.corner-shop'],
      issues: [plot2Taken, copyTaken],
    });
    expect(before.scene().registrationIssues).toEqual([plot2Taken, copyTaken]);
  });

  it('reports an id a synchronous registry listener takes while the walk is still registering, as one taken after the walk', async () => {
    const registry = new UIBridgeRegistry();
    const runtime: { current: SceneRuntime | null } = { current: null };
    let took = false;
    // Core emits `element:registered` inside each registration: once the walk
    // has registered plot-2, this listener takes plot-1, which it registered first.
    registry.on<{ id: string }>('element:registered', (event) => {
      if (took || event.data.id !== 'scene:city:plot-2' || !runtime.current) return;
      took = true;
      const mirror = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
      runtime.current.registerEntity({ id: 'plot-1', kind: 'k', label: 'Mirror', object: mirror });
    });
    const capture = <CaptureRuntime into={runtime} />;
    const m = await load(town(), { assetId: 'town' }, null, capture, { registry });
    expect(took).toBe(true);
    expect(lastResult).toEqual({
      entityIds: ['plot-2', 'town.plots.corner-shop'],
      issues: [plot1Taken],
    });
    expect(m.scene().registrationIssues).toEqual([plot1Taken]);
    const plot1 = m.scene().entities.find((e) => e.id === 'plot-1');
    expect([plot1?.registration, plot1?.label]).toEqual(['declared', 'Mirror']);
  });

  it('reports an id a synchronous registry listener takes inside the registration of it by the walk, and leaves it out of the walk', async () => {
    const registry = new UIBridgeRegistry();
    const runtime: { current: SceneRuntime | null } = { current: null };
    let took = false;
    // Core emits `element:registered` for plot-1's row inside the walk's own
    // registration of plot-1, and this listener takes plot-1 there.
    registry.on<{ id: string }>('element:registered', (event) => {
      if (took || event.data.id !== 'scene:city:plot-1' || !runtime.current) return;
      took = true;
      const mirror = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
      runtime.current.registerEntity({ id: 'plot-1', kind: 'k', label: 'Mirror', object: mirror });
    });
    const capture = <CaptureRuntime into={runtime} />;
    const m = await load(town(), { assetId: 'town' }, null, capture, { registry });
    expect(took).toBe(true);
    expect(lastResult).toEqual({
      entityIds: ['plot-2', 'town.plots.corner-shop'],
      issues: [plot1Taken],
    });
    expect(m.scene().registrationIssues).toEqual([plot1Taken]);
    const plot1 = m.scene().entities.find((e) => e.id === 'plot-1');
    expect([plot1?.registration, plot1?.label]).toEqual(['declared', 'Mirror']);
  });

  it("reports an id taken inside the walk's own registration of it after the walk's cap issue", async () => {
    const registry = new UIBridgeRegistry();
    const runtime: { current: SceneRuntime | null } = { current: null };
    let took = false;
    registry.on<{ id: string }>('element:registered', (event) => {
      if (took || event.data.id !== 'scene:city:plot-1' || !runtime.current) return;
      took = true;
      const mirror = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
      runtime.current.registerEntity({ id: 'plot-1', kind: 'k', label: 'Mirror', object: mirror });
    });
    const capture = <CaptureRuntime into={runtime} />;
    const m = await load(town(), { assetId: 'town', cap: 2 }, null, capture, { registry });
    expect(took).toBe(true);
    const capped = { code: 'entity_cap_exceeded', count: 1 };
    expect(lastResult).toEqual({ entityIds: ['plot-2'], issues: [capped, plot1Taken] });
    expect(m.scene().registrationIssues).toEqual([capped, plot1Taken]);
  });

  it('refuses a walked id a synchronous registry listener takes before the walk registers it, and keeps the holder', async () => {
    const registry = new UIBridgeRegistry();
    const runtime: { current: SceneRuntime | null } = { current: null };
    let took = false;
    // Once the walk has registered plot-1, this listener takes plot-2, which
    // the walk has planned and not yet registered.
    registry.on<{ id: string }>('element:registered', (event) => {
      if (took || event.data.id !== 'scene:city:plot-1' || !runtime.current) return;
      took = true;
      const holder = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
      runtime.current.registerEntity({ id: 'plot-2', kind: 'k', label: 'Holder', object: holder });
    });
    const capture = <CaptureRuntime into={runtime} />;
    const m = await load(town(), { assetId: 'town' }, null, capture, { registry });
    expect(took).toBe(true);
    expect(lastResult).toEqual({
      entityIds: ['plot-1', 'town.plots.corner-shop'],
      issues: [plot2Taken],
    });
    expect(m.scene().registrationIssues).toEqual([plot2Taken]);
    const plot2 = m.scene().entities.find((e) => e.id === 'plot-2');
    expect([plot2?.registration, plot2?.label]).toEqual(['declared', 'Holder']);
  });

  it("leaves an id taken from a walk to a later walk that registers it on the same node, at the first walk's cleanup", async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await mount((registry) => (
      <City registry={registry} root={null} extraFirst={<CaptureRuntime into={runtime} />} />
    ));
    mounted.push(m);
    const r = runtime.current as SceneRuntime;
    const root = town();
    const plot1 = root.children[0].children[0];
    const first = registerGltfEntities(r, root, { assetId: 'town' });
    // A declared entity takes plot-1 from the first walk, then leaves.
    const declared = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    r.registerEntity({ id: 'plot-1', kind: 'k', label: 'Declared', object: declared });
    expect(first.objects.has('plot-1')).toBe(false);
    r.unregisterEntity('plot-1', declared);
    // A walk under another assetId registers plot-1, an authored id, on the same node.
    const second = registerGltfEntities(r, root, { assetId: 'village' });
    expect(second.entityIds).toContain('plot-1');
    unregisterGltfEntities(r, first);
    const held = r.entityInfo('plot-1');
    expect([held?.object === plot1, held?.registration]).toEqual([true, 'auto']);
  });

  it('stops an element:registered listener that registers the id again on every registration of its row, after 16 holders in all', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />);
    const r = runtime.current as SceneRuntime;
    const mesh = () => new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let holders = 0;
    const stop = m.registry.on<{ id: string }>('element:registered', (event) => {
      if (event.data.id !== 'scene:city:x' || holders > 100) return;
      r.registerEntity({ id: 'x', kind: 'k', label: `L${holders++}`, object: mesh() });
    });
    const logged: string[] = [];
    try {
      expect(() =>
        r.registerEntity({ id: 'x', kind: 'k', label: 'First', object: mesh() })
      ).not.toThrow();
    } finally {
      stop();
      logged.push(...errors.mock.calls.map((call) => call.map(String).join(' ')));
      errors.mockRestore();
    }
    // First, then 16 the listener registered, each replacing the one before;
    // the 17th is refused inside core's isolated listener, which logs it.
    expect(holders).toBe(17);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/was registered again each time it was replaced/);
    expect(m.registry.getElement('scene:city:x')?.label).toBe('L15');
  });

  it('keeps a count per id when onDisplaced callbacks register a different id, and stops both', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />);
    const r = runtime.current as SceneRuntime;
    const mesh = () => new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A replaced x registers y, and a replaced y registers x.
    let calls = 0;
    const put = (id: string, n: number): void => {
      calls += 1;
      if (calls > 1000) throw new Error('runaway');
      const other = id === 'x' ? 'y' : 'x';
      r.registerEntity({
        id,
        kind: 'k',
        label: `${id}${n}`,
        object: mesh(),
        onDisplaced: () => put(other, n + 1),
      });
    };
    const logged: unknown[][] = [];
    try {
      put('x', 0);
      put('y', 0);
      put('x', 0);
    } finally {
      logged.push(...errors.mock.calls);
      errors.mockRestore();
    }
    // The third call replaces x, and the chain alternates y, x, y, ... with
    // each id's count shared down the nest: 16 replacements of each id, the
    // 33rd replacement refused inside a callback and logged once. Three calls
    // of put, plus 32 from callbacks.
    expect([calls, logged.length]).toEqual([35, 1]);
    expect(r.entityInfo('x')).not.toBeNull();
    expect(r.entityInfo('y')).not.toBeNull();
  });

  it("takes back the walk's entities when one of its registrations throws, and rethrows", async () => {
    // A core onEvent hook is not isolated, so its throw escapes the walk.
    let armed = false;
    const walked: string[] = [];
    const registry = new UIBridgeRegistry({
      onEvent: (event) => {
        if (!armed || event.type !== 'element:registered') return;
        walked.push(String((event.data as { id: string }).id));
        if (walked.length === 2) throw new Error('onEvent boom');
      },
    } as ConstructorParameters<typeof UIBridgeRegistry>[0]);
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await mount(
      (reg) => <City registry={reg} root={null} extraFirst={<CaptureRuntime into={runtime} />} />,
      { registry }
    );
    mounted.push(m);
    const r = runtime.current as SceneRuntime;
    armed = true;
    try {
      expect(() => registerGltfEntities(r, town(), { assetId: 'town' })).toThrow('onEvent boom');
    } finally {
      armed = false;
    }
    // Two rows were registered, the second by the registration that threw.
    expect(walked).toEqual(['scene:city:plot-1', 'scene:city:plot-2']);
    expect([r.entityInfo('plot-1'), r.entityInfo('plot-2')]).toEqual([null, null]);
    expect(m.registry.getElement('scene:city:plot-1')).toBeUndefined();
    expect(m.registry.getComponent('scene:city')?.elementIds ?? []).not.toContain(
      'scene:city:plot-1'
    );
  });

  it("rethrows the walk's error when taking back its entities throws too, and logs each such throw", async () => {
    let armed = false;
    let registered = 0;
    const registry = new UIBridgeRegistry({
      onEvent: (event) => {
        if (!armed) return;
        if (event.type === 'element:unregistered') throw new Error('unregister boom');
        if (event.type === 'element:registered' && ++registered === 2)
          throw new Error('register boom');
      },
    } as ConstructorParameters<typeof UIBridgeRegistry>[0]);
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await mount(
      (reg) => <City registry={reg} root={null} extraFirst={<CaptureRuntime into={runtime} />} />,
      { registry }
    );
    mounted.push(m);
    const r = runtime.current as SceneRuntime;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logged: string[] = [];
    armed = true;
    try {
      expect(() => registerGltfEntities(r, town(), { assetId: 'town' })).toThrow('register boom');
    } finally {
      armed = false;
      logged.push(...errors.mock.calls.map((call) => call.map(String).join(' ')));
      errors.mockRestore();
    }
    // Both entities were taken back, each removal throwing after its record went.
    expect([r.entityInfo('plot-1'), r.entityInfo('plot-2')]).toEqual([null, null]);
    expect(logged).toHaveLength(2);
    expect(logged[0]).toMatch(
      /Error removing entity "plot-1" after a failed walk:.*unregister boom/
    );
    expect(logged[1]).toMatch(
      /Error removing entity "plot-2" after a failed walk:.*unregister boom/
    );
  });

  it('leaves an entity other code registered under a walked id while the walk ran, when the walk throws', async () => {
    let armed = false;
    const runtime: { current: SceneRuntime | null } = { current: null };
    const declared = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    const registry = new UIBridgeRegistry({
      onEvent: (event) => {
        if (!armed || event.type !== 'element:registered') return;
        if ((event.data as { id: string }).id !== 'scene:city:plot-2') return;
        armed = false;
        // Other code frees plot-1 and registers its own entity there, then
        // the walk's registration of plot-2 throws.
        const r = runtime.current as SceneRuntime;
        r.unregisterEntity('plot-1');
        r.registerEntity({ id: 'plot-1', kind: 'k', label: 'Declared', object: declared });
        throw new Error('register boom');
      },
    } as ConstructorParameters<typeof UIBridgeRegistry>[0]);
    const m = await mount(
      (reg) => <City registry={reg} root={null} extraFirst={<CaptureRuntime into={runtime} />} />,
      { registry }
    );
    mounted.push(m);
    const r = runtime.current as SceneRuntime;
    armed = true;
    expect(() => registerGltfEntities(r, town(), { assetId: 'town' })).toThrow('register boom');
    const held = r.entityInfo('plot-1');
    expect([held?.object === declared, held?.registration]).toEqual([true, 'declared']);
    expect(r.entityInfo('plot-2')).toBeNull();
  });

  it('removes every other entity of a walk when one removal throws, and rethrows the first error', async () => {
    let armed = false;
    const registry = new UIBridgeRegistry({
      onEvent: (event) => {
        if (!armed || event.type !== 'element:unregistered') return;
        if ((event.data as { id: string }).id === 'scene:city:plot-1')
          throw new Error('unregister boom');
      },
    } as ConstructorParameters<typeof UIBridgeRegistry>[0]);
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await mount(
      (reg) => <City registry={reg} root={null} extraFirst={<CaptureRuntime into={runtime} />} />,
      { registry }
    );
    mounted.push(m);
    const r = runtime.current as SceneRuntime;
    const walk = registerGltfEntities(r, town(), { assetId: 'town' });
    expect(walk.entityIds.length).toBeGreaterThan(1);
    armed = true;
    try {
      expect(() => unregisterGltfEntities(r, walk)).toThrow('unregister boom');
    } finally {
      armed = false;
    }
    expect(walk.entityIds.filter((id) => r.entityInfo(id) !== null)).toEqual([]);
  });

  it("clears the walk's issues when its cleanup throws on a re-walk", async () => {
    let armed = false;
    const registry = new UIBridgeRegistry({
      onEvent: (event) => {
        if (armed && event.type === 'element:unregistered') throw new Error('unregister boom');
      },
    } as ConstructorParameters<typeof UIBridgeRegistry>[0]);
    const first = town();
    first.add(node('Dup', { bridge: { id: 'plot-1' } }));
    const m = await load(first, { assetId: 'town' }, null, null, { registry });
    expect(m.scene().registrationIssues.length).toBe(1);
    const second = new Group();
    second.add(node('Lot A', { bridge: {} }));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    armed = true;
    try {
      await m.renderer.update(<City registry={m.registry} root={second} />).catch(() => {});
    } finally {
      armed = false;
      errors.mockRestore();
    }
    expect(m.scene().registrationIssues).toEqual([]);
  });

  it("reports an id a registration takes even when that registration throws after removing the walk's entity", async () => {
    // A core onEvent hook is not isolated, so its throw escapes registerElement.
    let armed = false;
    const registry = new UIBridgeRegistry({
      onEvent: (event) => {
        if (armed && event.type === 'element:registered') throw new Error('onEvent boom');
      },
    } as ConstructorParameters<typeof UIBridgeRegistry>[0]);
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />, {
      registry,
    });
    const r = runtime.current as SceneRuntime;
    const object = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    armed = true;
    try {
      expect(() => r.registerEntity({ id: 'plot-1', kind: 'k', label: 'Taker', object })).toThrow(
        'onEvent boom'
      );
    } finally {
      armed = false;
    }
    expect(r.entityInfo('plot-1')?.registration).toBe('declared');
    expect(m.scene().registrationIssues).toEqual([plot1Taken]);
    // The taker's row is in, and the scene component lists it.
    expect(m.registry.getComponent('scene:city')?.elementIds).toContain('scene:city:plot-1');
  });

  it("reports an id a registration takes even when removing the walk's entity throws", async () => {
    let armed = false;
    const registry = new UIBridgeRegistry({
      onEvent: (event) => {
        if (armed && event.type === 'element:unregistered') throw new Error('onEvent boom');
      },
    } as ConstructorParameters<typeof UIBridgeRegistry>[0]);
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />, {
      registry,
    });
    const r = runtime.current as SceneRuntime;
    const object = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    armed = true;
    try {
      expect(() => r.registerEntity({ id: 'plot-1', kind: 'k', label: 'Taker', object })).toThrow(
        'onEvent boom'
      );
    } finally {
      armed = false;
    }
    // The walk's entity was out of the runtime before its row's removal threw.
    expect(r.entityInfo('plot-1')).toBeNull();
    expect(m.scene().registrationIssues).toEqual([plot1Taken]);
    // Its row is out, and the scene component no longer lists it.
    expect(m.registry.getElement('scene:city:plot-1')).toBeUndefined();
    expect(m.registry.getComponent('scene:city')?.elementIds).not.toContain('scene:city:plot-1');
  });

  it('calls the onDisplaced of a registration another one replaces, once that one and its row are registered, and never on unregister', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />);
    const r = runtime.current as SceneRuntime;
    // What the callback reads: who holds the id, the label of the id's row,
    // and whether the scene component lists that row.
    const heard: unknown[][] = [];
    const onDisplaced = (id: string) => {
      const row = `scene:city:${id}`;
      heard.push([
        id,
        r.entityInfo(id)?.registration,
        m.registry.getElement(row)?.label,
        m.registry.getComponent('scene:city')?.elementIds?.includes(row),
      ]);
    };
    const object = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    r.registerEntity({ id: 'x', kind: 'k', label: 'X', object, onDisplaced });
    r.unregisterEntity('x');
    expect(heard).toEqual([]);
    r.registerEntity({ id: 'x', kind: 'k', label: 'X', object, registration: 'auto', onDisplaced });
    r.registerEntity({ id: 'x', kind: 'k', label: 'X2', object });
    expect(heard).toEqual([['x', 'declared', 'X2', true]]);
    // Only the replaced registration's own callback runs: X2 has none.
    r.registerEntity({ id: 'x', kind: 'k', label: 'X3', object });
    r.unregisterEntity('x');
    expect(heard).toEqual([['x', 'declared', 'X2', true]]);
  });

  it('leaves no row for an id the onDisplaced of the replaced registration unregisters', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />);
    const r = runtime.current as SceneRuntime;
    const object = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    const onDisplaced = (id: string) => r.unregisterEntity(id);
    r.registerEntity({ id: 'x', kind: 'k', label: 'X', object, onDisplaced });
    r.registerEntity({ id: 'x', kind: 'k', label: 'X2', object });
    expect(r.hasEntity('x')).toBe(false);
    expect(m.registry.getElement('scene:city:x')).toBeUndefined();
    expect(sceneRows(m.registry)).toEqual([
      'scene:city:plot-1',
      'scene:city:plot-2',
      'scene:city:town.plots.corner-shop',
    ]);
  });

  it('logs what an onDisplaced throws, and keeps the replacement registered without throwing from registerEntity', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />);
    const r = runtime.current as SceneRuntime;
    const object = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    const boom = new Error('boom');
    const onDisplaced = () => {
      throw boom;
    };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      r.registerEntity({ id: 'x', kind: 'k', label: 'X', object, onDisplaced });
      expect(() => r.registerEntity({ id: 'x', kind: 'k', label: 'X2', object })).not.toThrow();
      expect(logged.mock.calls).toEqual([
        [expect.stringMatching(/entity "x" in scene "city"/), boom],
      ]);
    } finally {
      logged.mockRestore();
    }
    expect(r.entityInfo('x')?.registration).toBe('declared');
    expect(m.registry.getElement('scene:city:x')?.label).toBe('X2');
  });

  it("replaces a holder a listener registers under the id while the replaced entity is removed, and calls each holder's onDisplaced in turn", async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />);
    const r = runtime.current as SceneRuntime;
    const mesh = () => new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    // Each callback records its holder's name, the id, and the label of the id's row then.
    const heard: unknown[][] = [];
    const heardBy = (name: string) => (id: string) => {
      heard.push([name, id, m.registry.getElement(`scene:city:${id}`)?.label]);
    };
    r.registerEntity({
      id: 'x',
      kind: 'k',
      label: 'First',
      object: mesh(),
      onDisplaced: heardBy('First'),
    });
    // Core emits `element:unregistered` inside the removal of First's row, and
    // this listener registers the id again there, once.
    const relisted = mesh();
    let relists = 0;
    const stop = m.registry.on<{ id: string }>('element:unregistered', (event) => {
      if (relists > 0 || event.data.id !== 'scene:city:x') return;
      relists += 1;
      r.registerEntity({
        id: 'x',
        kind: 'k',
        label: 'Relisted',
        object: relisted,
        onDisplaced: heardBy('Relisted'),
      });
    });
    const replacing = mesh();
    r.registerEntity({ id: 'x', kind: 'k', label: 'Replacing', object: replacing });
    stop();
    expect(relists).toBe(1);
    expect(heard).toEqual([
      ['First', 'x', 'Replacing'],
      ['Relisted', 'x', 'Replacing'],
    ]);
    expect(r.entityInfo('x')?.object).toBe(replacing);
    expect(m.registry.getElement('scene:city:x')?.label).toBe('Replacing');
  });

  it("calls each holder's onDisplaced when an earlier one throws, and logs the throw once", async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />);
    const r = runtime.current as SceneRuntime;
    const mesh = () => new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    const boom = new Error('boom');
    const heard: string[] = [];
    r.registerEntity({
      id: 'x',
      kind: 'k',
      label: 'First',
      object: mesh(),
      onDisplaced: () => {
        heard.push('First');
        throw boom;
      },
    });
    // A listener registers the id again inside the removal of First's row, once.
    let relists = 0;
    const stop = m.registry.on<{ id: string }>('element:unregistered', (event) => {
      if (relists > 0 || event.data.id !== 'scene:city:x') return;
      relists += 1;
      r.registerEntity({
        id: 'x',
        kind: 'k',
        label: 'Relisted',
        object: mesh(),
        onDisplaced: () => heard.push('Relisted'),
      });
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      r.registerEntity({ id: 'x', kind: 'k', label: 'Replacing', object: mesh() });
      expect(heard).toEqual(['First', 'Relisted']);
      expect(logged.mock.calls).toEqual([
        [expect.stringMatching(/entity "x" in scene "city"/), boom],
      ]);
    } finally {
      logged.mockRestore();
      stop();
    }
    expect(relists).toBe(1);
    expect(m.registry.getElement('scene:city:x')?.label).toBe('Replacing');
  });

  it('throws once each holder it removed has heard, when a listener registers the id again on every removal', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />);
    const r = runtime.current as SceneRuntime;
    const mesh = () => new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    let heard = 0;
    // Each holder is numbered, so the assertion below names the last one.
    let holders = 0;
    const keep = () => {
      r.registerEntity({
        id: 'x',
        kind: 'k',
        label: `Kept ${holders++}`,
        object: mesh(),
        onDisplaced: () => {
          heard += 1;
        },
      });
    };
    keep();
    // Registers the id again each time its row is removed. The cap keeps a
    // runtime that never stops replacing from hanging the test.
    let kept = 0;
    const stop = m.registry.on<{ id: string }>('element:unregistered', (event) => {
      if (kept === 100 || event.data.id !== 'scene:city:x') return;
      kept += 1;
      keep();
    });
    try {
      expect(() => r.registerEntity({ id: 'x', kind: 'k', label: 'New', object: mesh() })).toThrow(
        /Entity "x" in scene "city" was registered again/
      );
    } finally {
      stop();
    }
    expect([kept, heard]).toEqual([16, 16]);
    expect(m.registry.getElement('scene:city:x')?.label).toBe('Kept 16');
    // The count ends with the call: a later call replaces the id again.
    r.registerEntity({ id: 'x', kind: 'k', label: 'After', object: mesh() });
    expect([heard, m.registry.getElement('scene:city:x')?.label]).toEqual([17, 'After']);
  });

  it('stops onDisplaced callbacks that each register their id again, logging the throw, and leaves the id with the holder registered last', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />);
    const r = runtime.current as SceneRuntime;
    const mesh = () => new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Two holders, each of which registers itself again when it is replaced.
    let registered = 0;
    const reclaim = (label: string): void => {
      registered += 1;
      r.registerEntity({
        id: 'x',
        kind: 'k',
        label,
        object: mesh(),
        onDisplaced: () => reclaim(label),
      });
    };
    try {
      reclaim('A');
      expect(() => reclaim('B')).not.toThrow();
      const logged = errors.mock.calls.map((call) => String(call[1]));
      expect(logged).toEqual([
        expect.stringMatching(
          /Entity "x" in scene "city" was registered again each time it was replaced/
        ),
      ]);
    } finally {
      errors.mockRestore();
    }
    // A, B, then 16 nested reclaims, the last of which throws before it registers.
    expect(registered).toBe(18);
    expect(r.entityInfo('x')).not.toBeNull();
    // Holders alternate A, B, A, ...: the 17th, registered last, is an A.
    expect(r.registry.getElement('scene:city:x')?.label).toBe('A');
  });

  it('stops after 16 holders in all when a listener and every holder both register the id again, and leaves it with the holder registered last', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await load(town(), { assetId: 'town' }, null, <CaptureRuntime into={runtime} />);
    const r = runtime.current as SceneRuntime;
    const mesh = () => new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Every holder registers the id again when it is replaced, and so does a
    // listener of every removal: two bounds kept apart would multiply.
    let calls = 0;
    let holders = 0;
    const keep = (): void => {
      calls += 1;
      if (calls > 1000) throw new Error('runaway');
      r.registerEntity({
        id: 'x',
        kind: 'k',
        label: `Kept ${holders++}`,
        object: mesh(),
        onDisplaced: keep,
      });
    };
    const stop = m.registry.on<{ id: string }>('element:unregistered', (event) => {
      if (event.data.id === 'scene:city:x') keep();
    });
    const logged: string[] = [];
    try {
      keep();
      expect(() => r.registerEntity({ id: 'x', kind: 'k', label: 'New', object: mesh() })).toThrow(
        /Entity "x" in scene "city" was registered again/
      );
    } finally {
      stop();
      logged.push(...errors.mock.calls.map((call) => String(call[1])));
      errors.mockRestore();
    }
    // The first holder, 16 the listener registered, and 16 reclaims, each
    // refused inside its callback and logged.
    expect(calls).toBe(33);
    expect(logged).toHaveLength(16);
    expect(
      logged.every((line) => /was registered again each time it was replaced/.test(line))
    ).toBe(true);
    expect(m.registry.getElement('scene:city:x')?.label).toBe('Kept 16');
  });
});

describe('useGltfEntities: labels and actions', () => {
  it('strips control and format characters from a label and caps it at 200 characters', async () => {
    const root = new Group();
    root.add(
      node('Lot A', {
        bridge: { id: 'lot-a', label: 'Lot\u0000 A\u001b[31m\u0007\u009b\u202e\u200b\u2066' },
      }),
      node('Lot B', { bridge: { id: 'lot-b', label: 'x'.repeat(500) } }),
      node('Lot C', { bridge: { id: 'lot-c', label: 'Family \u{1F469}\u200d\u{1F467}' } })
    );
    const m = await load(root);
    const label = (id: string) => m.scene().entities.find((e) => e.id === id)?.label;
    expect(label('lot-a')).toBe('Lot A[31m');
    expect(label('lot-b')).toBe('x'.repeat(200));
    // ZWJ is kept: emoji sequences and scripts need it.
    expect(label('lot-c')).toBe('Family \u{1F469}\u200d\u{1F467}');
  });

  it('attaches read actions to every auto entity', async () => {
    const seen: string[] = [];
    const m = await load(town(), {
      assetId: 'town',
      actions: (n) => [
        {
          id: 'inspect',
          effect: 'read',
          paramSchema: NO_PARAMS,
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
    // The attached action's declared schema reaches the auto entity's row.
    expect(row?.customActions?.inspect?.paramSchema).toEqual(NO_PARAMS);
  });

  it('throws on a non-read action', async () => {
    const write: SceneEntityAction = {
      id: 'demolish',
      effect: 'write',
      paramSchema: NO_PARAMS,
      handler: () => null,
    };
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

  it('registers nothing when an actions function throws partway through the walk', async () => {
    // An error boundary inside the bridge keeps the scene mounted, so any
    // entity registered before the throw would stay.
    const write: SceneEntityAction = {
      id: 'demolish',
      effect: 'write',
      paramSchema: NO_PARAMS,
      handler: () => null,
    };
    const read: SceneEntityAction = {
      id: 'inspect',
      effect: 'read',
      paramSchema: NO_PARAMS,
      handler: () => null,
    };
    const caught: unknown[] = [];
    const m = await mount((registry) => (
      <>
        <Cam position={[0, 0, 8]} />
        <SceneBridge id="city" registry={registry}>
          <Box id="declared-box" />
          <Boundary onError={(e) => caught.push(e)}>
            <Asset
              root={town()}
              options={{
                assetId: 'town',
                actions: (n) => (n.id === 'plot-2' ? [write] : [read]),
              }}
            />
          </Boundary>
        </SceneBridge>
      </>
    ));
    mounted.push(m);
    expect(String(caught[0])).toMatch(/only 'read' actions/);
    expect(sceneRows(m.registry)).toEqual(['scene:city:declared-box']);
  });

  it('unregisters a node moved out of the root after the walk', async () => {
    const root = town();
    const m = await load(root);
    const plots = root.children[0];
    const plot1 = plots.children[0];
    plots.remove(plot1);
    await m.renderer.update(<City registry={m.registry} root={null} />);
    expect(sceneRows(m.registry)).toEqual([]);
  });

  it('leaves a declared entity on a node inside the asset, under the same id, when the hook unmounts', async () => {
    const root = town();
    const m = await load(root);
    const plot1 = root.children[0].children[0];
    // A declared registration of the same node under the same id replaces the auto row.
    expect(m.scene().entities.find((e) => e.id === 'plot-1')?.registration).toBe('auto');
    await m.renderer.update(
      <City registry={m.registry} root={root} extra={<Declare id="plot-1" object={plot1} />} />
    );
    expect(m.scene().entities.find((e) => e.id === 'plot-1')?.registration).toBe('declared');
    await m.renderer.update(
      <City registry={m.registry} root={null} extra={<Declare id="plot-1" object={plot1} />} />
    );
    expect(sceneRows(m.registry)).toEqual(['scene:city:plot-1']);
  });

  it("leaves a declared entity on a walked node, under the same id, when the hook unmounts after other code unregistered the walk's entity", async () => {
    const root = town();
    const runtime: { current: SceneRuntime | null } = { current: null };
    const capture = <CaptureRuntime into={runtime} />;
    const m = await load(root, { assetId: 'town' }, null, capture);
    const plot1 = root.children[0].children[0];
    // Other code removes the walk's plot-1, which tells the walk nothing; then the app declares it.
    (runtime.current as SceneRuntime).unregisterEntity('plot-1');
    await m.renderer.update(
      <City
        registry={m.registry}
        root={root}
        extraFirst={capture}
        extra={<Declare id="plot-1" object={plot1} />}
      />
    );
    expect(m.scene().entities.find((e) => e.id === 'plot-1')?.registration).toBe('declared');
    await m.renderer.update(
      <City
        registry={m.registry}
        root={null}
        extraFirst={capture}
        extra={<Declare id="plot-1" object={plot1} />}
      />
    );
    expect(sceneRows(m.registry)).toEqual(['scene:city:plot-1']);
    expect(m.scene().entities.find((e) => e.id === 'plot-1')?.registration).toBe('declared');
  });

  it("leaves an id other code unregistered from a walk to a later walk that registers it on the same node, at the first walk's cleanup", async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await mount((registry) => (
      <City registry={registry} root={null} extraFirst={<CaptureRuntime into={runtime} />} />
    ));
    mounted.push(m);
    const r = runtime.current as SceneRuntime;
    const root = town();
    const plot1 = root.children[0].children[0];
    const first = registerGltfEntities(r, root, { assetId: 'town' });
    // Other code removes the first walk's plot-1, which tells the walk nothing.
    r.unregisterEntity('plot-1');
    expect(first.objects.get('plot-1')).toBe(plot1);
    // A walk under another assetId registers plot-1, an authored id, on the same node.
    const second = registerGltfEntities(r, root, { assetId: 'village' });
    expect(second.entityIds).toContain('plot-1');
    unregisterGltfEntities(r, first);
    const held = r.entityInfo('plot-1');
    expect([held?.object === plot1, held?.registration]).toEqual([true, 'auto']);
    expect(sceneRows(m.registry)).toContain('scene:city:plot-1');
  });

  it("leaves a declared entity built from entityInfo's answer about a walked id, at the walk's cleanup", async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await mount((registry) => (
      <City registry={registry} root={null} extraFirst={<CaptureRuntime into={runtime} />} />
    ));
    mounted.push(m);
    const r = runtime.current as SceneRuntime;
    const root = town();
    const plot1 = root.children[0].children[0];
    const walk = registerGltfEntities(r, root, { assetId: 'town' });
    // App code reads the walk's plot-1, removes it, and declares it again from what it read.
    const info = r.entityInfo('plot-1');
    if (!info) throw new Error('the walk did not register plot-1');
    r.unregisterEntity('plot-1');
    r.registerEntity({
      ...info,
      registration: 'declared',
      id: 'plot-1',
      kind: 'app',
      label: 'App plot',
    });
    unregisterGltfEntities(r, walk);
    const held = r.entityInfo('plot-1');
    expect([held?.object === plot1, held?.registration]).toEqual([true, 'declared']);
    expect(sceneRows(m.registry)).toEqual(['scene:city:plot-1']);
  });

  it('answers entityHeldBy false for an id no entity has, and for an entity with no owner, whatever owner it is asked about', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const m = await mount((registry) => (
      <City registry={registry} root={null} extraFirst={<CaptureRuntime into={runtime} />} />
    ));
    mounted.push(m);
    const r = runtime.current as SceneRuntime;
    const owner = {};
    const mesh = () => new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    r.registerEntity({ id: 'owned', kind: 'k', label: 'Owned', object: mesh(), owner });
    r.registerEntity({ id: 'unowned', kind: 'k', label: 'Unowned', object: mesh() });
    // A function is an object too, so it can own an entity.
    const fnOwner = () => {};
    r.registerEntity({ id: 'fn-owned', kind: 'k', label: 'Fn', object: mesh(), owner: fnOwner });
    // A JavaScript caller can register a null or primitive owner, which holds
    // nothing.
    const looseRegistration = {
      id: 'null-owned',
      kind: 'k',
      label: 'Null',
      object: mesh(),
      owner: null,
    };
    r.registerEntity(looseRegistration as unknown as Parameters<SceneRuntime['registerEntity']>[0]);
    const primitive = { id: 'text-owned', kind: 'k', label: 'Text', object: mesh(), owner: 'a' };
    r.registerEntity(primitive as unknown as Parameters<SceneRuntime['registerEntity']>[0]);
    // A JavaScript caller can leave the owner out, or pass null or a primitive.
    // Method parameters are compared bivariantly, so this view of the runtime
    // type-checks the calls without a cast.
    const loose: { entityHeldBy(id: string, owner?: object | null | string): boolean } = r;
    expect([
      loose.entityHeldBy('owned', owner),
      loose.entityHeldBy('owned', {}),
      loose.entityHeldBy('owned'),
      loose.entityHeldBy('unowned'),
      loose.entityHeldBy('absent'),
      loose.entityHeldBy('null-owned', null),
      loose.entityHeldBy('text-owned', 'a'),
      loose.entityHeldBy('fn-owned', fnOwner),
      loose.entityHeldBy('fn-owned', () => {}),
    ]).toEqual([true, false, false, false, false, false, false, true, false]);
  });

  it('raises shared_object for each node two entities share, a walked node declared under another id included, and picks the last registered holder left', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const root = town();
    const [plot1, plot2, tree] = root.children[0].children;
    // `mine` declares a walked node under its own id, so it shares the node
    // with `plot-1`; `d` and `c` share the tree, and `b` and `a` share the
    // other plot with `plot-2`, registered in that order.
    const declared = (withA: boolean) => (
      <>
        <Declare id="mine" object={plot1} />
        <Declare id="d" object={tree} />
        <Declare id="b" object={plot2} />
        <Declare id="c" object={tree} />
        {withA ? <Declare id="a" object={plot2} /> : null}
      </>
    );
    const capture = <CaptureRuntime into={runtime} />;
    const m = await load(root, { assetId: 'town' }, declared(true), capture);
    const read = () => [
      m.scene().registrationIssues,
      [plot1, plot2, tree].map((o) => runtime.current?.entityOf(o)),
    ];
    const steps: Record<string, unknown> = { declared: read() };
    // Without `a`, the plot's holders are `plot-2` and then `b`.
    await m.renderer.update(
      <City registry={m.registry} root={root} extra={declared(false)} extraFirst={capture} />
    );
    steps.withoutA = read();
    await m.renderer.update(<City registry={m.registry} root={root} extraFirst={capture} />);
    steps.walkedOnly = read();
    expect(steps).toEqual({
      declared: [
        [
          { code: 'shared_object', ids: ['a', 'b', 'plot-2'] },
          { code: 'shared_object', ids: ['c', 'd'] },
          { code: 'shared_object', ids: ['mine', 'plot-1'] },
        ],
        ['mine', 'a', 'c'],
      ],
      withoutA: [
        [
          { code: 'shared_object', ids: ['b', 'plot-2'] },
          { code: 'shared_object', ids: ['c', 'd'] },
          { code: 'shared_object', ids: ['mine', 'plot-1'] },
        ],
        ['mine', 'b', 'c'],
      ],
      walkedOnly: [[], ['plot-1', 'plot-2', null]],
    });
  });

  it('re-walks on a new root or a new assetId, dropping the old walk and its issues', async () => {
    const first = town();
    first.add(node('Dup', { bridge: { id: 'plot-1' } }));
    const m = await load(first);
    expect(m.scene().registrationIssues.length).toBe(1);

    const second = new Group();
    second.add(node('Lot A', { bridge: {} }));
    await m.renderer.update(<City registry={m.registry} root={second} />);
    expect(ids(m.scene())).toEqual(['town.lot-a']);
    expect(m.scene().registrationIssues).toEqual([]);

    await m.renderer.update(
      <City registry={m.registry} root={second} options={{ assetId: 'village' }} />
    );
    expect(ids(m.scene())).toEqual(['village.lot-a']);
    expect(lastResult?.entityIds).toEqual(['village.lot-a']);
  });

  it('serves only code and count of each refusal inside a data-bridge-redact host, and the ids of a shared_object issue', async () => {
    const host = document.createElement('div');
    host.setAttribute('data-bridge-redact', 'true');
    const root = town();
    root.add(node('Secret Vault', { bridge: { id: 'Bad:Id' } }));
    for (let i = 0; i < 3; i++) root.add(node(`Lot ${i}`, { bridge: {} }));
    const tree = root.children[0].children[2];
    const shared = (
      <>
        <Declare id="a" object={tree} />
        <Declare id="b" object={tree} />
      </>
    );
    const m = await load(root, { assetId: 'town', cap: 4 }, shared, null, { host });
    // Entity ids, which every row serves inside the boundary too.
    expect(m.scene().entities.map((e) => e.id)).toContain('a');
    expect(m.scene().registrationIssues).toEqual([
      { code: 'invalid_bridge_extras' },
      { code: 'entity_cap_exceeded', count: 2 },
      { code: 'shared_object', ids: ['a', 'b'] },
    ]);
    expect(lastResult?.issues[0]).toEqual({
      code: 'invalid_bridge_extras',
      id: 'Bad:Id',
      path: 'secret-vault',
    });
  });

  it("counts a redacting host's issues in the scene's AI contribution, which names no refused id or path and hashes none", async () => {
    // The fixture of the test above, its invalid node named `name` with id `id`.
    const walk = (name: string, id: string, redact = true) => {
      const host = document.createElement('div');
      if (redact) host.setAttribute('data-bridge-redact', 'true');
      const root = town();
      root.add(node(name, { bridge: { id } }));
      for (let i = 0; i < 3; i++) root.add(node(`Lot ${i}`, { bridge: {} }));
      const tree = root.children[0].children[2];
      const shared = (
        <>
          <Declare id="a" object={tree} />
          <Declare id="b" object={tree} />
        </>
      );
      return load(root, { assetId: 'town', cap: 4 }, shared, null, { host });
    };
    const first = await walk('Secret Vault', 'Bad:Id');
    const refused = lastResult?.issues[0];
    const c = await aiContribution(first);
    expect(c.facts).toMatchObject({
      registrationIssues: 3,
      'issue:invalid_bridge_extras': 1,
      'issue:entity_cap_exceeded': 1,
      'issue:shared_object': 1,
    });
    expect(c.summary).toContain(
      '; 3 registration issues (entity_cap_exceeded 1, invalid_bridge_extras 1, shared_object 1); '
    );
    const text = JSON.stringify([c.summary, c.facts]);
    expect(text).not.toContain('Bad:Id');
    expect(text).not.toContain('secret-vault');

    // A second walk whose invalid node differs in name and id, and so in the
    // refusal's `path` and `id`, gives the same digest.
    await first.renderer.unmount();
    mounted = [];
    const second = await walk('Hidden Vault', 'Other:Id');
    expect([refused, lastResult?.issues[0]]).toEqual([
      { code: 'invalid_bridge_extras', id: 'Bad:Id', path: 'secret-vault' },
      { code: 'invalid_bridge_extras', id: 'Other:Id', path: 'hidden-vault' },
    ]);
    expect((await aiContribution(second)).digest).toBe(c.digest);

    // The control: a host that does not redact serves the refusal's `id` and
    // `path`, which the digest hashes, so the same two walks give two digests.
    await second.renderer.unmount();
    mounted = [];
    const open = (await aiContribution(await walk('Secret Vault', 'Bad:Id', false))).digest;
    await mounted[0].renderer.unmount();
    mounted = [];
    expect((await aiContribution(await walk('Hidden Vault', 'Other:Id', false))).digest).not.toBe(
      open
    );
  });

  it('names a refused node that blocks an entity [REDACTED] inside a redacting host, so its name reaches no row and no digest', async () => {
    // `plot-1` (at x -2) behind a node refused for its invalid id, so the node
    // belongs to no entity: big enough, and near enough the camera, to cover it.
    const walk = (name: string, redact: boolean) => {
      const host = document.createElement('div');
      if (redact) host.setAttribute('data-bridge-redact', 'true');
      const root = town();
      const vault = node(name, { bridge: { id: 'Bad:Id' } });
      vault.position.set(-2, 0, 4);
      vault.scale.set(3, 3, 1);
      root.add(vault);
      return load(root, { assetId: 'town' }, null, null, { host });
    };
    const read = async (m: Mounted) => {
      const row = m.scene().entities.find((e) => e.id === 'plot-1');
      const state = (await m.handlers.getElementState('scene:city:plot-1')) as unknown as {
        data: { occludedBy?: string };
      };
      return { row: [row?.visibility, row?.occludedBy], element: state.data.occludedBy };
    };
    const drop = async (m: Mounted) => {
      await m.renderer.unmount();
      mounted = [];
    };

    const secret = await walk('Secret Vault', true);
    expect(await read(secret)).toEqual({
      row: ['occluded', '[REDACTED]'],
      element: '[REDACTED]',
    });
    const c = await aiContribution(secret);
    expect(JSON.stringify([secret.scene(), c.summary, c.facts])).not.toMatch(/secret/i);
    await drop(secret);
    // Renaming the hidden node moves nothing: not the summary, the facts or the digest.
    const hidden = await walk('Hidden Vault', true);
    const h = await aiContribution(hidden);
    expect([h.summary, h.facts, h.digest]).toEqual([c.summary, c.facts, c.digest]);
    await drop(hidden);

    // The control, which fails if `nameOf` redacts outside a boundary: a host
    // that does not redact names the node in both rows. (The rename also moves
    // that host's digest, but the refusal's `path` alone would move it, so the
    // row assertions are what guard `occludedBy` here.)
    const open = await walk('Secret Vault', false);
    expect(await read(open)).toEqual({
      row: ['occluded', 'Secret_Vault'],
      element: 'Secret_Vault',
    });
    const openDigest = (await aiContribution(open)).digest;
    await drop(open);
    expect((await aiContribution(await walk('Hidden Vault', false))).digest).not.toBe(openDigest);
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
