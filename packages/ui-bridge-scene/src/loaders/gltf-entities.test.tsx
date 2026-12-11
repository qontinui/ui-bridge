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
import { afterEach, describe, expect, it } from 'vitest';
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
