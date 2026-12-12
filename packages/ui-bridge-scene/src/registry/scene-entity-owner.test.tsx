/**
 * `useSceneEntity` removes and updates only the registration it made (plan
 * 2026-12-11-ui-bridge-scene-use-scene-entity-cleanup-removes-by-registration-not-by-object):
 * when another registration takes its id on the same object, the hook's stop
 * leaves that registration's row, and its state changes do not reach it.
 */
import { Component, useLayoutEffect, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, type Object3D } from 'three';
import { UIBridgeRegistry } from '@qontinui/ui-bridge';
import { mount, type Mounted } from '../test-support/mount';
import { Cam, CaptureRuntime } from '../test-support/scene-parts';
import { SceneBridge } from '../react/SceneBridge';
import { useSceneEntity } from '../react/useSceneEntity';
import { useGltfEntities } from '../loaders/gltf-entities';
import type { SceneRuntime } from './scene-runtime';
import type { SceneEntityState } from '../types';

let mounted: Mounted[] = [];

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

afterEach(async () => {
  for (const m of mounted) await m.renderer.unmount();
  mounted = [];
});

/** Entity `x` labelled `label`, whose hook ref holds `object` while it is mounted. */
function EntityOn({
  object,
  label,
  state,
}: {
  object: Mesh;
  label: string;
  state?: SceneEntityState;
}) {
  const ref = useSceneEntity<Mesh>({ id: 'x', kind: 'box', label, state });
  useLayoutEffect(() => {
    ref.current = object;
    return () => {
      ref.current = null;
    };
  }, [ref, object]);
  return null;
}

/** Walks `root` with `useGltfEntities`, and renders it. */
function Asset({ root }: { root: Object3D }) {
  useGltfEntities(root, { assetId: 'town' });
  return <primitive object={root} />;
}

interface World {
  first: boolean;
  firstState?: SceneEntityState;
  second: boolean;
  secondState?: SceneEntityState;
  asset: boolean;
}

/** Scene `city`: object `O` in a glTF-shaped root, and the entities this step renders on it. */
function sceneOf(
  registry: UIBridgeRegistry,
  runtime: { current: SceneRuntime | null },
  o: Mesh,
  root: Group,
  w: World
) {
  return (
    <>
      <Cam position={[0, 0, 6]} />
      <SceneBridge id="city" registry={registry}>
        <CaptureRuntime into={runtime} />
        {w.asset ? <Asset root={root} /> : <primitive object={root} />}
        {w.first && <EntityOn object={o} label="First x" state={w.firstState} />}
        {w.second && <EntityOn object={o} label="Second x" state={w.secondState} />}
      </SceneBridge>
    </>
  );
}

/** Object `O`, a glTF node whose `extras.bridge` declares entity `x`, under its root. */
function objectAndRoot(): { o: Mesh; root: Group } {
  const root = new Group();
  root.name = 'Scene';
  const o = new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial());
  o.name = 'Node_x';
  o.userData = { name: 'Node x', bridge: { id: 'x', kind: 'box', label: 'Walked x' } };
  root.add(o);
  return { o, root };
}

async function setup(initial: World) {
  const runtime: { current: SceneRuntime | null } = { current: null };
  const { o, root } = objectAndRoot();
  const m = await mount((registry) => sceneOf(registry, runtime, o, root, initial));
  mounted.push(m);
  const update = (w: World) => m.renderer.update(sceneOf(m.registry, runtime, o, root, w));
  const rt = () => runtime.current as SceneRuntime;
  const read = () => {
    const info = rt().entityInfo('x');
    return {
      label: m.registry.getElement('scene:city:x')?.label ?? null,
      object: info ? info.object === o : null,
      registration: info?.registration ?? null,
    };
  };
  return { m, o, update, rt, read };
}

describe('useSceneEntity removes and updates only its own registration', () => {
  it('leaves the entity a second hook registered on its object after the id was removed directly, when the first unmounts', async () => {
    const s = await setup({ first: true, second: false, asset: false });
    expect(s.read()).toEqual({ label: 'First x', object: true, registration: 'declared' });
    // Other code removes the first hook's entity directly.
    s.rt().unregisterEntity('x');
    // A second hook registers the id on the same object.
    await s.update({ first: true, second: true, asset: false });
    expect(s.read()).toEqual({ label: 'Second x', object: true, registration: 'declared' });
    // The first hook's stop runs.
    await s.update({ first: false, second: true, asset: false });
    expect(s.read()).toEqual({ label: 'Second x', object: true, registration: 'declared' });
    expect(s.m.scene().entities.map((e) => e.id)).toEqual(['x']);
  });

  it('leaves the entity a glTF walk registered on its object after the id was removed directly, when the hook unmounts', async () => {
    const s = await setup({ first: true, second: false, asset: false });
    expect(s.read()).toEqual({ label: 'First x', object: true, registration: 'declared' });
    s.rt().unregisterEntity('x');
    // A glTF walk takes the freed id on node O.
    await s.update({ first: true, second: false, asset: true });
    expect(s.read()).toEqual({ label: 'Walked x', object: true, registration: 'auto' });
    await s.update({ first: false, second: false, asset: true });
    expect(s.read()).toEqual({ label: 'Walked x', object: true, registration: 'auto' });
    expect(s.m.scene().entities.map((e) => e.id)).toEqual(['x']);
  });

  it('writes no state onto the entity a second hook registered on its object when the first changes its own', async () => {
    const entry = (m: Mounted) => m.scene().entities.find((e) => e.id === 'x')?.state;
    const enabled = (m: Mounted) =>
      m.registry.getElement('scene:city:x')?.getState().enabled ?? null;
    const world = (firstState: SceneEntityState): World => ({
      first: true,
      firstState,
      second: true,
      secondState: { values: { owner: 'second' } },
      asset: false,
    });
    const s = await setup({
      first: true,
      firstState: { values: { owner: 'first' } },
      second: false,
      asset: false,
    });
    s.rt().unregisterEntity('x');
    await s.update(world({ values: { owner: 'first' } }));
    expect([entry(s.m), enabled(s.m)]).toEqual([
      { enabled: true, values: { owner: 'second' } },
      true,
    ]);
    // The first hook, still mounted, changes its own state.
    await s.update(world({ enabled: false, values: { owner: 'first, changed' } }));
    expect([entry(s.m), enabled(s.m)]).toEqual([
      { enabled: true, values: { owner: 'second' } },
      true,
    ]);
    expect(s.read()).toEqual({ label: 'Second x', object: true, registration: 'declared' });
  });

  it('writes no state onto the entity a glTF walk registered on its object when the hook changes its own', async () => {
    const read = (m: Mounted) => [
      m.scene().entities.find((e) => e.id === 'x')?.state,
      m.registry.getElement('scene:city:x')?.getState().enabled ?? null,
    ];
    const world = (firstState: SceneEntityState): World => ({
      first: true,
      firstState,
      second: false,
      asset: true,
    });
    const s = await setup({
      first: true,
      firstState: { values: { owner: 'first' } },
      second: false,
      asset: false,
    });
    s.rt().unregisterEntity('x');
    await s.update(world({ values: { owner: 'first' } }));
    expect(s.read()).toEqual({ label: 'Walked x', object: true, registration: 'auto' });
    const walked = read(s.m);
    expect(walked[1]).toBe(true);
    // The hook, still mounted, changes its own state.
    await s.update(world({ enabled: false, values: { owner: 'first, changed' } }));
    expect(read(s.m)).toEqual(walked);
    expect(s.read()).toEqual({ label: 'Walked x', object: true, registration: 'auto' });
  });

  it('leaves the entity a second hook registered on its object while the first was mounted, when the first unmounts', async () => {
    const s = await setup({ first: true, second: false, asset: false });
    // A second hook registers the id on the same object, replacing the first's.
    await s.update({ first: true, second: true, asset: false });
    expect(s.read()).toEqual({ label: 'Second x', object: true, registration: 'declared' });
    await s.update({ first: false, second: true, asset: false });
    expect(s.read()).toEqual({ label: 'Second x', object: true, registration: 'declared' });
    expect(s.m.scene().entities.map((e) => e.id)).toEqual(['x']);
  });
  it('removes the entity its registration stored before that registration threw, when the hook stops', async () => {
    // A core onEvent hook is not isolated, so its throw escapes registerEntity
    // after the runtime has stored the record.
    let armed = false;
    const registry = new UIBridgeRegistry({
      onEvent: (event) => {
        if (!armed || event.type !== 'element:registered') return;
        throw new Error('onEvent boom');
      },
    } as ConstructorParameters<typeof UIBridgeRegistry>[0]);
    const runtime: { current: SceneRuntime | null } = { current: null };
    const a = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    const b = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    const caught: unknown[] = [];
    const tree = (reg: UIBridgeRegistry, object: Mesh) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="city" registry={reg}>
          <CaptureRuntime into={runtime} />
          <primitive object={a} />
          <primitive object={b} />
          <Boundary onError={(e) => caught.push(e)}>
            <EntityOn object={object} label="Thrown x" />
          </Boundary>
        </SceneBridge>
      </>
    );
    const m = await mount((reg) => tree(reg, a), { registry });
    mounted.push(m);
    const rt = () => runtime.current as SceneRuntime;
    expect(rt().entityInfo('x')?.object).toBe(a);
    armed = true;
    try {
      // The ref moves to b; its registration stores b's record, then throws,
      // and the boundary unmounts the hook.
      await m.renderer.update(tree(m.registry, b));
    } finally {
      armed = false;
    }
    expect(caught.map((e) => (e as Error).message)).toContain('onEvent boom');
    expect(rt().entityInfo('x')).toBeNull();
    expect(m.registry.getElement('scene:city:x')).toBeUndefined();
  });
});
