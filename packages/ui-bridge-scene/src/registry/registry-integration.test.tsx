/**
 * Registry integration (32): entity rows, the scene component and the `scenes`
 * snapshot key, in the core registry and through the in-process handlers.
 */
import {
  Activity,
  StrictMode,
  Suspense,
  act,
  startTransition,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three';
import type { UIBridgeRegistry } from '@qontinui/ui-bridge';
import { POSE_A, TenBoxes } from '../fixtures/ten-boxes';
import { mount, type Mounted } from '../test-support/mount';
import { Box, Cam, CaptureCanvas, CaptureRuntime } from '../test-support/scene-parts';
import { SceneBridge } from '../react/SceneBridge';
import { useSceneEntity } from '../react/useSceneEntity';
import type { SceneRuntime } from './scene-runtime';
import type { SceneEntityState, SceneEntry } from '../types';

const NO_PARAMS = { type: 'object', properties: {}, additionalProperties: false };

let mounted: Mounted[] = [];

afterEach(async () => {
  for (const m of mounted) await m.renderer.unmount();
  mounted = [];
});

async function city(options: Parameters<typeof mount>[1] = {}, plots = 10) {
  const m = await mount(
    (registry) => <TenBoxes registry={registry} pose={POSE_A} plots={plots} />,
    options
  );
  mounted.push(m);
  return m;
}

function row(m: Mounted, id: string): Record<string, unknown> {
  const snapshot = m.registry.createSnapshot() as unknown as {
    elements: Array<Record<string, unknown>>;
  };
  const found = snapshot.elements.find((e) => e.id === id);
  if (!found) throw new Error(`no row ${id}`);
  return found;
}

/** Receives the ref `useSceneEntity` returned. */
type RefBox = { current: RefObject<Mesh | null> | null };
/** Receives a child's own `generation` setter. */
type SwapBox = { current: ((generation: number) => void) | null };

/** Where a 2-unit box at the origin projects, from `Cam` at z 6 on the fixture canvas. */
const AT_ORIGIN = { x: 560, y: 320, width: 160, height: 160 };

/** Scene `city` holding `entity`, with its runtime handed to `runtime`. */
function sceneOf(
  registry: UIBridgeRegistry,
  runtime: { current: SceneRuntime | null },
  entity: ReactNode
) {
  return (
    <>
      <Cam position={[0, 0, 6]} />
      <SceneBridge id="city" registry={registry}>
        <CaptureRuntime into={runtime} />
        {entity}
      </SceneBridge>
    </>
  );
}

/** Entity `x` as its element row and its scenes entry read it. */
function entityX(m: Mounted) {
  const state = m.registry.getElement('scene:city:x')?.getState();
  const rect = state?.rect;
  return {
    visible: state?.visible,
    rect: rect && { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    projectedBounds: m.scene().entities.find((e) => e.id === 'x')?.projectedBounds,
  };
}

/** The mesh under the hook ref that `into` holds. */
function liveMesh(into: RefBox): Mesh {
  const mesh = into.current?.current;
  if (!mesh) throw new Error('no mesh under the ref');
  return mesh;
}

/**
 * Entity `x`, whose mesh React replaces under the same hook when `generation`
 * changes; `into` receives the hook's ref.
 */
function SwappedBox({
  generation,
  state,
  into,
}: {
  generation: number;
  state?: SceneEntityState;
  into: RefBox;
}) {
  const ref = useSceneEntity<Mesh>({ id: 'x', kind: 'box', label: 'Box x', state });
  useLayoutEffect(() => {
    into.current = ref;
  }, [into, ref]);
  return (
    <mesh key={generation} ref={ref}>
      <boxGeometry args={[2, 2, 2]} />
      <meshBasicMaterial />
    </mesh>
  );
}

/**
 * Rendered after entity `x`, so its layout effect runs in each commit after
 * the entity's subtree has attached its mesh: records, per commit, the id the
 * mesh under the hook ref `into` holds is registered as.
 */
function RegisteredInCommit({
  runtime,
  into,
  seen,
}: {
  runtime: { current: SceneRuntime | null };
  into: RefBox;
  seen: Array<string | null>;
}) {
  useLayoutEffect(() => {
    const mesh = into.current?.current;
    seen.push(mesh ? (runtime.current?.entityOf(mesh) ?? null) : null);
  });
  return null;
}

/** Entity `x`, whose mesh is rendered only while `show` holds. */
function ToggledBox({ show, into }: { show: boolean; into: RefBox }) {
  const ref = useSceneEntity<Mesh>({ id: 'x', kind: 'box', label: 'Box x' });
  useLayoutEffect(() => {
    into.current = ref;
  }, [into, ref]);
  return show ? (
    <mesh ref={ref}>
      <boxGeometry args={[2, 2, 2]} />
      <meshBasicMaterial />
    </mesh>
  ) : null;
}

/** Renders a mesh under the ref it is passed, and a new one when its own `generation` changes. */
function SwappingChild({ ref, swap }: { ref: RefObject<Mesh | null>; swap: SwapBox }) {
  const [generation, setGeneration] = useState(0);
  useLayoutEffect(() => {
    swap.current = setGeneration;
  }, [swap]);
  return (
    <mesh key={generation} ref={ref}>
      <boxGeometry args={[2, 2, 2]} />
      <meshBasicMaterial />
    </mesh>
  );
}

/** Entity `x`, which passes its ref to a child that swaps the mesh under it. */
function ChildSwappedBox({
  state,
  into,
  swap,
}: {
  state?: SceneEntityState;
  into: RefBox;
  swap: SwapBox;
}) {
  const ref = useSceneEntity<Mesh>({ id: 'x', kind: 'box', label: 'Box x', state });
  useLayoutEffect(() => {
    into.current = ref;
  }, [into, ref]);
  return <SwappingChild ref={ref} swap={swap} />;
}

/** Receives a state setter. */
type SetStateBox = { current: ((state: SceneEntityState) => void) | null };

/** A promise that never settles: a render that throws it stays suspended. */
const NEVER = new Promise<void>(() => {});

/** Suspends while `on` holds. */
function SuspendWhile({ on }: { on: boolean }) {
  if (on) throw NEVER;
  return null;
}

/**
 * Holds entity `x`'s state, from `{ enabled: true, values: { v: 1 } }`, and
 * hands its setter to `set`; the entity passes its ref to a child that swaps
 * the mesh under it. A render of a state whose `v` is 2 suspends.
 */
function SuspendingStateBox({
  set,
  into,
  swap,
}: {
  set: SetStateBox;
  into: RefBox;
  swap: SwapBox;
}) {
  const [state, setState] = useState<SceneEntityState>({ enabled: true, values: { v: 1 } });
  useLayoutEffect(() => {
    set.current = setState;
  }, [set]);
  return (
    <Suspense fallback={null}>
      <ChildSwappedBox state={state} into={into} swap={swap} />
      <SuspendWhile on={state.values?.v === 2} />
    </Suspense>
  );
}

/** Receives a version setter. */
type SetVersionBox = { current: ((version: number) => void) | null };

/** Entity `x`, whose action `which` records, in `calls`, the version it was rendered with. */
function VersionedActionBox({ version, calls }: { version: number; calls: number[] }) {
  const ref = useSceneEntity<Mesh>({
    id: 'x',
    kind: 'box',
    label: 'Box x',
    actions: [
      {
        id: 'which',
        effect: 'read',
        paramSchema: NO_PARAMS,
        handler: () => {
          calls.push(version);
          return version;
        },
      },
    ],
  });
  return (
    <mesh ref={ref}>
      <boxGeometry args={[2, 2, 2]} />
      <meshBasicMaterial />
    </mesh>
  );
}

/**
 * Holds entity `x`'s version, from 1, and hands its setter to `set`. A render
 * of version 2 suspends.
 */
function SuspendingActionBox({ set, calls }: { set: SetVersionBox; calls: number[] }) {
  const [version, setVersion] = useState(1);
  useLayoutEffect(() => {
    set.current = setVersion;
  }, [set]);
  return (
    <Suspense fallback={null}>
      <VersionedActionBox version={version} calls={calls} />
      <SuspendWhile on={version === 2} />
    </Suspense>
  );
}

/**
 * Entity `x`, whose ref is merged with the component's own through an inline
 * callback: on each commit of the component React detaches the old callback
 * with `null` and attaches the new one with the same mesh. `into` receives the
 * component's ref, and `tick` re-renders it.
 */
function MergedRefBox({ tick, into }: { tick: number; into: RefBox }) {
  const ref = useSceneEntity<Mesh>({ id: 'x', kind: 'box', label: 'Box x' });
  const ownRef = useRef<Mesh | null>(null);
  useLayoutEffect(() => {
    into.current = ownRef;
  }, [into]);
  return (
    <mesh
      ref={(mesh: Mesh | null) => {
        ref.current = mesh;
        ownRef.current = mesh;
      }}
      userData={{ tick }}
    >
      <boxGeometry args={[2, 2, 2]} />
      <meshBasicMaterial />
    </mesh>
  );
}

/** Entity `x` on a `<primitive>`, which R3F rebuilds under the ref when `object` changes. */
function RebuiltBox({ meshes, generation }: { meshes: Mesh[]; generation: number }) {
  const ref = useSceneEntity<Mesh>({ id: 'x', kind: 'box', label: 'Box x' });
  return <primitive ref={ref} object={meshes[generation]} />;
}

/** Receives a component's commit count. */
type CommitCount = { count: number };

/**
 * Entity `x` on a `<primitive>` given a new mesh on every render, as an inline
 * `object={new Mesh(…)}` is; `commits` counts the component's commits.
 */
function FreshPrimitiveBox({ into, commits }: { into: RefBox; commits: CommitCount }) {
  const ref = useSceneEntity<Mesh>({ id: 'x', kind: 'box', label: 'Box x' });
  useLayoutEffect(() => {
    into.current = ref;
  }, [into, ref]);
  useLayoutEffect(() => {
    commits.count += 1;
  });
  return (
    <primitive ref={ref} object={new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial())} />
  );
}

/** Entity `x` on a mesh whose `args` hold a new geometry on every render. */
function FreshArgsBox({ into, material }: { into: RefBox; material: MeshBasicMaterial }) {
  const ref = useSceneEntity<Mesh>({ id: 'x', kind: 'box', label: 'Box x' });
  useLayoutEffect(() => {
    into.current = ref;
  }, [into, ref]);
  return <mesh ref={ref} args={[new BoxGeometry(2, 2, 2), material]} />;
}

/** Entity `x` labelled `label`, on `mesh` as a `<primitive>` rendered only while `show` holds. */
function ToggledPrimitive({ show, mesh, label }: { show: boolean; mesh: Mesh; label: string }) {
  const ref = useSceneEntity<Mesh>({ id: 'x', kind: 'box', label });
  return show ? <primitive ref={ref} object={mesh} /> : null;
}

/** Receives the hook refs `DoorOrWall` holds. */
type DoorWallRefs = {
  current: { door: RefObject<Mesh | null>; wall: RefObject<Mesh | null> } | null;
};

/**
 * Entities `door` and `wall`, each on its own `<primitive>`, which a
 * conditional renders in one slot: `door`'s while `open` holds, `wall`'s
 * otherwise. With `keyed`, each element's `key` is its entity's id, so React
 * mounts a new element at each swap; without it, both are one element of one
 * type, which React keeps, and which R3F rebuilds with the other object.
 */
function DoorOrWall({
  open,
  keyed,
  door,
  wall,
  into,
}: {
  open: boolean;
  keyed: boolean;
  door: Mesh;
  wall: Mesh;
  into: DoorWallRefs;
}) {
  const doorRef = useSceneEntity<Mesh>({ id: 'door', kind: 'box', label: 'Door' });
  const wallRef = useSceneEntity<Mesh>({ id: 'wall', kind: 'box', label: 'Wall' });
  useLayoutEffect(() => {
    into.current = { door: doorRef, wall: wallRef };
  }, [into, doorRef, wallRef]);
  return open ? (
    <primitive key={keyed ? 'door' : undefined} ref={doorRef} object={door} />
  ) : (
    <primitive key={keyed ? 'wall' : undefined} ref={wallRef} object={wall} />
  );
}

/**
 * Entities `a` and `b` on one mesh: an inline callback ref assigns it to `a`'s
 * ref, and to `b`'s while `both` holds. `into` receives `a`'s ref.
 */
function TwoOnOneMesh({ both, into }: { both: boolean; into: RefBox }) {
  const a = useSceneEntity<Mesh>({ id: 'a', kind: 'box', label: 'Box a' });
  const b = useSceneEntity<Mesh>({ id: 'b', kind: 'box', label: 'Box b' });
  useLayoutEffect(() => {
    into.current = a;
  }, [into, a]);
  return (
    <mesh
      ref={(mesh: Mesh | null) => {
        a.current = mesh;
        if (both) b.current = mesh;
      }}
    >
      <boxGeometry args={[2, 2, 2]} />
      <meshBasicMaterial />
    </mesh>
  );
}

describe('registry integration', () => {
  it("gives each entity row the entity's projectedBounds as its bbox, not the canvas rect", async () => {
    const m = await city();
    const bounds = m.scene().entities.find((e) => e.id === 'plot-3')?.projectedBounds;
    expect(bounds).toEqual({ x: 598.61, y: 354.83, width: 82.78, height: 93.29 });
    expect(row(m, 'scene:city:plot-3').bbox).toEqual({
      x: 598.61,
      y: 354.83,
      width: 82.78,
      height: 93.29,
    });
  });

  it('advertises the six pointer verbs, and no other DOM verb, on entity rows, and carries their declared custom effects', async () => {
    const m = await city({});
    await m.renderer.update(
      <TenBoxes
        registry={m.registry}
        pose={POSE_A}
        plotActions={[
          {
            id: 'inspect',
            label: 'Inspect',
            effect: 'read',
            paramSchema: NO_PARAMS,
            handler: () => 'ok',
          },
        ]}
      />
    );
    const r = row(m, 'scene:city:plot-2');
    expect([r.actions, r.customActions, r.tagName]).toEqual([
      ['click', 'doubleClick', 'rightClick', 'middleClick', 'hover', 'hoverClick'],
      [{ id: 'inspect', label: 'Inspect', effect: 'read', paramSchema: NO_PARAMS }],
      'geometry',
    ]);
  });

  it('removes both the row and the scene entry on unmount', async () => {
    const m = await city();
    await m.renderer.update(<TenBoxes registry={m.registry} pose={POSE_A} plots={9} />);
    expect(m.registry.getElement('scene:city:plot-9')).toBe(undefined);
    expect(
      m
        .scene()
        .entities.map((e) => e.id)
        .includes('plot-9')
    ).toBe(false);
    await m.renderer.unmount();
    mounted = [];
    const ids = m.registry
      .getAllElements()
      .filter((el) => el.id.startsWith('scene:city:'))
      .map((el) => el.id);
    expect([ids, (m.registry.createSnapshot() as unknown as { scenes?: unknown }).scenes]).toEqual([
      [],
      undefined,
    ]);
  });

  it('leaves the row of another registration that took an entity’s element id when the entity unmounts', async () => {
    const m = await city();
    // Another registration takes plot-9's element id, with a reader of its own.
    const taken = m.registry.registerElement(
      'scene:city:plot-9',
      document.createElement('canvas'),
      {
        geometry: () => ({ rect: null, visible: false, inViewport: false }),
      }
    );
    await m.renderer.update(<TenBoxes registry={m.registry} pose={POSE_A} plots={9} />);
    expect(m.registry.getElement('scene:city:plot-9')).toBe(taken);
  });

  it('writes no state onto the row of another registration that took an entity’s element id', async () => {
    const world = (registry: UIBridgeRegistry, state: SceneEntityState) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="city" registry={registry}>
          <Box id="x" state={state} />
        </SceneBridge>
      </>
    );
    const m = await mount((registry) => world(registry, { values: { v: 1 } }));
    mounted.push(m);
    // Another registration takes the entity's element id, with a reader of its own.
    const taken = m.registry.registerElement('scene:city:x', document.createElement('canvas'), {
      geometry: () => ({ rect: null, visible: false, inViewport: false }),
    });
    // The entity, which still holds its entity id, changes its state.
    await m.renderer.update(world(m.registry, { enabled: false, values: { v: 2 } }));
    expect(m.registry.getElement('scene:city:x')).toBe(taken);
    const state = taken.getState();
    expect([state.enabled, state.disabled]).toEqual([true, false]);
    expect(m.scene().entities.find((e) => e.id === 'x')?.state).toEqual({
      enabled: false,
      values: { v: 2 },
    });
  });

  it('writes no state onto the row of another registration that took an entity’s element id on the scene’s own canvas', async () => {
    const world = (registry: UIBridgeRegistry, state: SceneEntityState) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="city" registry={registry}>
          <Box id="x" state={state} />
        </SceneBridge>
      </>
    );
    const m = await mount((registry) => world(registry, { values: { v: 1 } }));
    mounted.push(m);
    // Another registration takes the entity's element id on the element of the
    // entity's own row, the scene's canvas, with a reader of its own.
    const host = m.registry.getElement('scene:city:x')?.element;
    expect(host).toBeInstanceOf(HTMLCanvasElement);
    const taken = m.registry.registerElement('scene:city:x', host as HTMLCanvasElement, {
      geometry: () => ({ rect: null, visible: false, inViewport: false }),
    });
    // The entity, which still holds its entity id, changes its state.
    await m.renderer.update(world(m.registry, { enabled: false, values: { v: 2 } }));
    expect(m.registry.getElement('scene:city:x')).toBe(taken);
    const state = taken.getState();
    expect([state.enabled, state.disabled]).toEqual([true, false]);
    expect(m.scene().entities.find((e) => e.id === 'x')?.state).toEqual({
      enabled: false,
      values: { v: 2 },
    });
  });

  it('keeps the row and scene entry of an entity that re-registered an id when the entity it replaced unmounts', async () => {
    const world = (registry: UIBridgeRegistry, first: boolean, second: boolean) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="city" registry={registry}>
          {first && <Box id="x" position={[-1, 0, 0]} />}
          {second && <Box id="x" position={[1, 0, 0]} />}
        </SceneBridge>
      </>
    );
    const m = await mount((registry) => world(registry, true, false));
    mounted.push(m);
    // A second entity registers the id the first, still mounted, holds.
    await m.renderer.update(world(m.registry, true, true));
    const second = m.registry.getElement('scene:city:x');
    expect(second).toBeDefined();
    await m.renderer.update(world(m.registry, false, true));
    expect(m.registry.getElement('scene:city:x')).toBe(second);
    expect(m.scene().entities.map((e) => e.id)).toEqual(['x']);
  });

  it('leaves the state of an entity that re-registered an id when the entity it replaced changes its own', async () => {
    const world = (registry: UIBridgeRegistry, first: SceneEntityState) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="city" registry={registry}>
          <Box id="x" position={[-1, 0, 0]} state={first} />
          <Box id="x" position={[1, 0, 0]} state={{ values: { owner: 'second' } }} />
        </SceneBridge>
      </>
    );
    const entry = (m: Mounted) => m.scene().entities.find((e) => e.id === 'x')?.state;
    const enabled = (m: Mounted) => (row(m, 'scene:city:x').state as { enabled?: boolean }).enabled;
    // The second registers the id after the first, which stays mounted.
    const m = await mount((registry) => world(registry, { values: { owner: 'first' } }));
    mounted.push(m);
    expect(entry(m)).toEqual({ enabled: true, values: { owner: 'second' } });
    // The first changes its own state.
    await m.renderer.update(
      world(m.registry, { enabled: false, values: { owner: 'first, changed' } })
    );
    expect(entry(m)).toEqual({ enabled: true, values: { owner: 'second' } });
    expect(enabled(m)).toBe(true);
  });

  it('carries the state an entity last committed to the mesh a key change registers, and changes it on that mesh’s row', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    const world = (registry: UIBridgeRegistry, generation: number, state: SceneEntityState) =>
      sceneOf(registry, runtime, <SwappedBox generation={generation} state={state} into={into} />);
    const entry = (m: Mounted) => m.scene().entities.find((e) => e.id === 'x')?.state;
    const enabled = (m: Mounted) => (row(m, 'scene:city:x').state as { enabled?: boolean }).enabled;
    const m = await mount((registry) => world(registry, 0, { enabled: true, values: { v: 1 } }));
    mounted.push(m);
    // A committed state change reaches the row through the state effect; the
    // registration effect does not run again, so its closure keeps the mount
    // state.
    await m.renderer.update(world(m.registry, 0, { enabled: false, values: { v: 2 } }));
    expect([entry(m), enabled(m)]).toEqual([{ enabled: false, values: { v: 2 } }, false]);
    // A keyed swap puts a new mesh under the hook's ref, and the id registers
    // again, to that mesh, with the state last committed: no state change runs
    // the state effect, so the registration itself carries the state.
    await m.renderer.update(world(m.registry, 1, { enabled: false, values: { v: 2 } }));
    expect(runtime.current?.entityOf(liveMesh(into))).toBe('x');
    expect([entry(m), enabled(m)]).toEqual([{ enabled: false, values: { v: 2 } }, false]);
    await m.renderer.update(world(m.registry, 1, { enabled: true, values: { v: 3 } }));
    expect([entry(m), enabled(m)]).toEqual([{ enabled: true, values: { v: 3 } }, true]);
  });

  it('registers the mesh a key change puts under an entity’s ref, and no longer the one it replaced', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    const world = (registry: UIBridgeRegistry, generation: number) =>
      sceneOf(registry, runtime, <SwappedBox generation={generation} into={into} />);
    const m = await mount((registry) => world(registry, 0));
    mounted.push(m);
    const meshes = [liveMesh(into)];
    // Twice: the second swap replaces the mesh the first one registered.
    for (const generation of [1, 2]) {
      await m.renderer.update(world(m.registry, generation));
      meshes.push(liveMesh(into));
      expect(entityX(m)).toEqual({ visible: true, rect: AT_ORIGIN, projectedBounds: AT_ORIGIN });
      expect([
        runtime.current?.entityOf(meshes[generation]),
        runtime.current?.entityOf(meshes[generation - 1]),
      ]).toEqual(['x', null]);
    }
    expect(new Set(meshes).size).toBe(3);
  });

  it('registers the mesh a key change puts under an entity’s ref in the commit that attaches it', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    const seen: Array<string | null> = [];
    const world = (registry: UIBridgeRegistry, generation: number) =>
      sceneOf(
        registry,
        runtime,
        <>
          <SwappedBox generation={generation} into={into} />
          <RegisteredInCommit runtime={runtime} into={into} seen={seen} />
        </>
      );
    const m = await mount((registry) => world(registry, 0));
    mounted.push(m);
    seen.length = 0;
    await m.renderer.update(world(m.registry, 1));
    // One commit, and in it the id already holds the mesh it attached.
    expect(seen).toEqual(['x']);
  });

  it('removes an entity’s row and scene entry when its mesh detaches, and registers the mesh that attaches next', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    const world = (registry: UIBridgeRegistry, show: boolean) =>
      sceneOf(registry, runtime, <ToggledBox show={show} into={into} />);
    const m = await mount((registry) => world(registry, true));
    mounted.push(m);
    const first = liveMesh(into);
    expect(runtime.current?.entityOf(first)).toBe('x');
    await m.renderer.update(world(m.registry, false));
    expect([
      m.registry.getElement('scene:city:x'),
      m.scene().entities.map((e) => e.id),
      into.current?.current,
    ]).toEqual([undefined, [], null]);
    await m.renderer.update(world(m.registry, true));
    const second = liveMesh(into);
    expect(entityX(m)).toEqual({ visible: true, rect: AT_ORIGIN, projectedBounds: AT_ORIGIN });
    expect([runtime.current?.entityOf(second), runtime.current?.entityOf(first)]).toEqual([
      'x',
      null,
    ]);
  });

  it('registers its mesh again when it attaches after a detach, taking back the id another entity took meanwhile', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const [first, rival] = [0, 1].map(
      () => new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial())
    );
    const world = (registry: UIBridgeRegistry, show: boolean, rivalled: boolean) =>
      sceneOf(
        registry,
        runtime,
        <>
          <ToggledPrimitive show={show} mesh={first} label="First x" />
          {rivalled && <ToggledPrimitive show mesh={rival} label="Rival x" />}
        </>
      );
    const m = await mount((registry) => world(registry, true, false));
    mounted.push(m);
    const read = () => [
      row(m, 'scene:city:x').label,
      [first, rival].map((mesh) => runtime.current?.entityOf(mesh) ?? null),
    ];
    const steps: Record<string, unknown> = { mounted: read() };
    // The rival takes the id; the first entity's mesh then detaches, which
    // leaves the rival's row, and attaches again, which registers it again.
    await m.renderer.update(world(m.registry, true, true));
    steps.rivalled = read();
    await m.renderer.update(world(m.registry, false, true));
    steps.detached = read();
    await m.renderer.update(world(m.registry, true, true));
    steps.attachedAgain = read();
    expect(steps).toEqual({
      mounted: ['First x', ['x', null]],
      rivalled: ['Rival x', [null, 'x']],
      detached: ['Rival x', [null, 'x']],
      attachedAgain: ['First x', ['x', null]],
    });
  });

  it('registers the mesh a child swaps under the ref the entity passed it', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    const swap: SwapBox = { current: null };
    const m = await mount((registry) =>
      sceneOf(registry, runtime, <ChildSwappedBox into={into} swap={swap} />)
    );
    mounted.push(m);
    const first = liveMesh(into);
    // The child's own state changes; the entity's props and state do not.
    await act(async () => swap.current?.(1));
    const second = liveMesh(into);
    expect(entityX(m)).toEqual({ visible: true, rect: AT_ORIGIN, projectedBounds: AT_ORIGIN });
    expect([runtime.current?.entityOf(second), runtime.current?.entityOf(first)]).toEqual([
      'x',
      null,
    ]);
  });

  it('moves an entity’s row and scene entry with its swapped-in mesh, moved through its ref', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    const world = (registry: UIBridgeRegistry, generation: number) =>
      sceneOf(registry, runtime, <SwappedBox generation={generation} into={into} />);
    const m = await mount((registry) => world(registry, 0));
    mounted.push(m);
    await m.renderer.update(world(m.registry, 1));
    expect(entityX(m)).toEqual({ visible: true, rect: AT_ORIGIN, projectedBounds: AT_ORIGIN });
    // As a `useFrame` callback animates it: through the hook's `ref.current`.
    const ref = into.current as RefObject<Mesh | null>;
    ref.current!.position.x += 1;
    await m.renderer.advanceFrames(1, 1 / 60);
    const moved = { x: 640, y: 320, width: 160, height: 160 };
    expect(entityX(m)).toEqual({ visible: true, rect: moved, projectedBounds: moved });
  });

  it('registers the live mesh under StrictMode, after mount and after a key change', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    // `mount()` has no StrictMode option: the tree it renders carries it.
    // React's dev double-invoke reaches a newly placed subtree only when its
    // top fiber is a StrictMode or sits under a mounted one. On `mount()`'s
    // first render that top fiber is R3F's own root provider, so the scene goes
    // into a StrictMode mounted one commit earlier.
    const world = (registry: UIBridgeRegistry, generation?: number) => (
      <StrictMode>
        {generation !== undefined &&
          sceneOf(registry, runtime, <SwappedBox generation={generation} into={into} />)}
      </StrictMode>
    );
    const m = await mount((registry) => world(registry));
    mounted.push(m);
    await m.renderer.update(world(m.registry, 0));
    expect(entityX(m)).toEqual({ visible: true, rect: AT_ORIGIN, projectedBounds: AT_ORIGIN });
    expect(runtime.current?.entityOf(liveMesh(into))).toBe('x');
    await m.renderer.update(world(m.registry, 1));
    expect(entityX(m)).toEqual({ visible: true, rect: AT_ORIGIN, projectedBounds: AT_ORIGIN });
    expect(runtime.current?.entityOf(liveMesh(into))).toBe('x');
  });

  it('registers the object R3F rebuilds a primitive with when its object changes', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const meshes = [0, 1].map(() => new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial()));
    const world = (registry: UIBridgeRegistry, generation: number) =>
      sceneOf(registry, runtime, <RebuiltBox meshes={meshes} generation={generation} />);
    const m = await mount((registry) => world(registry, 0));
    mounted.push(m);
    await m.renderer.update(world(m.registry, 1));
    expect(entityX(m)).toEqual({ visible: true, rect: AT_ORIGIN, projectedBounds: AT_ORIGIN });
    expect([runtime.current?.entityOf(meshes[1]), runtime.current?.entityOf(meshes[0])]).toEqual([
      'x',
      null,
    ]);
  });

  it('moves each entity’s row with its own mesh when a conditional swaps keyed primitives in one slot', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: DoorWallRefs = { current: null };
    const [door, wall] = [0, 1].map(
      () => new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial())
    );
    const world = (registry: UIBridgeRegistry, open: boolean) =>
      sceneOf(
        registry,
        runtime,
        <DoorOrWall open={open} keyed door={door} wall={wall} into={into} />
      );
    const m = await mount((registry) => world(registry, true));
    mounted.push(m);
    const read = () => [
      ['door', 'wall'].map((id) => m.registry.getElement(`scene:city:${id}`)?.getState().visible),
      [door, wall].map((mesh) => runtime.current?.entityOf(mesh) ?? null),
      m.scene().registrationIssues,
    ];
    const steps: Record<string, unknown> = { open: read() };
    await m.renderer.update(world(m.registry, false));
    steps.closed = read();
    await m.renderer.update(world(m.registry, true));
    steps.reopened = read();
    expect(steps).toEqual({
      open: [[true, undefined], ['door', null], []],
      closed: [[undefined, true], [null, 'wall'], []],
      reopened: [[true, undefined], ['door', null], []],
    });
  });

  it('leaves both entities on the object R3F rebuilds an unkeyed element with when the element takes the other entity’s ref', async () => {
    // R3F 9's `setFiberRef` assigns the object it rebuilds an element with to
    // the ref on the element's fiber and to the ref on its alternate, which
    // still holds the ref the element had before. So both refs hold the new
    // object, and both entities register it, which the scene reports as a
    // `shared_object` issue: the README's keying note. If this fails because
    // R3F no longer assigns the old ref, drop that note.
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: DoorWallRefs = { current: null };
    const [door, wall] = [0, 1].map(
      () => new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial())
    );
    const world = (registry: UIBridgeRegistry, open: boolean) =>
      sceneOf(
        registry,
        runtime,
        <DoorOrWall open={open} keyed={false} door={door} wall={wall} into={into} />
      );
    const m = await mount((registry) => world(registry, true));
    mounted.push(m);
    const name = (mesh: Mesh | null | undefined) =>
      mesh === door ? 'door' : mesh === wall ? 'wall' : (mesh ?? null);
    const read = () => [
      [into.current?.door.current, into.current?.wall.current].map(name),
      ['door', 'wall'].filter((id) => m.registry.getElement(`scene:city:${id}`) !== undefined),
      m.scene().registrationIssues,
    ];
    const steps: Record<string, unknown> = { open: read() };
    await m.renderer.update(world(m.registry, false));
    steps.closed = read();
    expect(steps).toEqual({
      open: [['door', null], ['door'], []],
      closed: [
        ['wall', 'wall'],
        ['door', 'wall'],
        [{ code: 'shared_object', ids: ['door', 'wall'] }],
      ],
    });
  });

  it('reports a mesh two entities hold as shared_object, and picks the one left holding it once the other lets go', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    const world = (registry: UIBridgeRegistry, both: boolean) =>
      sceneOf(registry, runtime, <TwoOnOneMesh both={both} into={into} />);
    const m = await mount((registry) => world(registry, true));
    mounted.push(m);
    const read = () => [
      ['a', 'b'].filter((id) => m.registry.getElement(`scene:city:${id}`) !== undefined),
      m.scene().registrationIssues,
      runtime.current?.entityOf(liveMesh(into)),
    ];
    const steps: Record<string, unknown> = { both: read() };
    // `b` registered last, so a pick answers `b`; when `b` lets go, `a`, which
    // still holds the mesh, answers it.
    await m.renderer.update(world(m.registry, false));
    steps.aAlone = read();
    expect(steps).toEqual({
      both: [['a', 'b'], [{ code: 'shared_object', ids: ['a', 'b'] }], 'b'],
      aAlone: [['a'], [], 'a'],
    });
  });

  it('follows a primitive given a new object on every render, rendering nothing itself', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    const commits: CommitCount = { count: 0 };
    const world = (registry: UIBridgeRegistry) =>
      sceneOf(registry, runtime, <FreshPrimitiveBox into={into} commits={commits} />);
    // Each render makes a new mesh, and R3F rebuilds the primitive with it and
    // assigns it to the ref: a hook that rendered on that assignment would
    // render, rebuild and assign again until React gave up, here at mount.
    const m = await mount((registry) => world(registry));
    mounted.push(m);
    const first = liveMesh(into);
    expect(runtime.current?.entityOf(first)).toBe('x');
    const before = commits.count;
    await m.renderer.update(world(m.registry));
    const second = liveMesh(into);
    expect([second === first, commits.count - before]).toEqual([false, 1]);
    expect(entityX(m)).toEqual({ visible: true, rect: AT_ORIGIN, projectedBounds: AT_ORIGIN });
    expect([runtime.current?.entityOf(second), runtime.current?.entityOf(first)]).toEqual([
      'x',
      null,
    ]);
  });

  it('follows a mesh whose args hold a new geometry on every render', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    const material = new MeshBasicMaterial();
    const world = (registry: UIBridgeRegistry) =>
      sceneOf(registry, runtime, <FreshArgsBox into={into} material={material} />);
    // A new geometry in `args` makes R3F construct a new mesh on every render.
    const m = await mount((registry) => world(registry));
    mounted.push(m);
    const first = liveMesh(into);
    expect(runtime.current?.entityOf(first)).toBe('x');
    await m.renderer.update(world(m.registry));
    const second = liveMesh(into);
    expect(second).not.toBe(first);
    expect(entityX(m)).toEqual({ visible: true, rect: AT_ORIGIN, projectedBounds: AT_ORIGIN });
    expect([runtime.current?.entityOf(second), runtime.current?.entityOf(first)]).toEqual([
      'x',
      null,
    ]);
  });

  it('registers nothing again when a ref merged through an inline callback re-attaches its mesh on each commit', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    const world = (registry: UIBridgeRegistry, tick: number) =>
      sceneOf(registry, runtime, <MergedRefBox tick={tick} into={into} />);
    const m = await mount((registry) => world(registry, 0));
    mounted.push(m);
    const mesh = liveMesh(into);
    expect(runtime.current?.entityOf(mesh)).toBe('x');
    const scene = runtime.current as SceneRuntime;
    const registered = vi.spyOn(scene, 'registerEntity');
    const unregistered = vi.spyOn(scene, 'unregisterEntity');
    // Each update commits the owner, and React hands the old callback `null`
    // and the new one the same mesh: a pair that changes no object.
    for (const tick of [1, 2, 3]) await m.renderer.update(world(m.registry, tick));
    expect([registered.mock.calls.length, unregistered.mock.calls.length]).toEqual([0, 0]);
    expect([liveMesh(into), runtime.current?.entityOf(mesh)]).toEqual([mesh, 'x']);
    expect(entityX(m)).toEqual({ visible: true, rect: AT_ORIGIN, projectedBounds: AT_ORIGIN });
  });

  it('registers the mesh a child swaps in with the state its entity committed, not a suspended render’s', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const into: RefBox = { current: null };
    const swap: SwapBox = { current: null };
    const set: SetStateBox = { current: null };
    const m = await mount((registry) =>
      sceneOf(registry, runtime, <SuspendingStateBox set={set} into={into} swap={swap} />)
    );
    mounted.push(m);
    const first = liveMesh(into);
    // A transition to a state whose render suspends: the entity renders that
    // state, React keeps the committed tree, and the render never commits.
    await act(async () => {
      startTransition(() => set.current?.({ enabled: false, values: { v: 2 } }));
    });
    // The child swaps the mesh under the ref, in a commit the entity does not
    // render in.
    await act(async () => swap.current?.(1));
    const second = liveMesh(into);
    expect([runtime.current?.entityOf(second), runtime.current?.entityOf(first)]).toEqual([
      'x',
      null,
    ]);
    expect([
      m.scene().entities.find((e) => e.id === 'x')?.state,
      (row(m, 'scene:city:x').state as { enabled?: boolean }).enabled,
    ]).toEqual([{ enabled: true, values: { v: 1 } }, true]);
  });

  it('runs the handler its entity last committed, not a suspended render’s, and registers nothing for a new handler', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const set: SetVersionBox = { current: null };
    const calls: number[] = [];
    const m = await mount((registry) =>
      sceneOf(registry, runtime, <SuspendingActionBox set={set} calls={calls} />)
    );
    mounted.push(m);
    const registered = vi.spyOn(runtime.current as SceneRuntime, 'registerEntity');
    const which = async () =>
      (
        (await m.handlers.executeElementAction('scene:city:x', {
          action: 'which',
          params: {},
        })) as { success: boolean }
      ).success;
    // A transition to version 2, whose render suspends: the entity renders
    // version 2's handler, and that render never commits.
    await act(async () => {
      startTransition(() => set.current?.(2));
    });
    expect([await which(), calls]).toEqual([true, [1]]);
    // Version 3 commits: its handler is the one an action runs, and a new
    // handler alone registers nothing.
    await act(async () => set.current?.(3));
    expect([await which(), calls, registered.mock.calls.length]).toEqual([true, [1, 3], 0]);
  });

  it('registers nothing while an Activity hides an entity whose object R3F rebuilds, and registers that object when it is shown', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const meshes = [0, 1].map(() => new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial()));
    const world = (registry: UIBridgeRegistry, generation: number, hidden: boolean) =>
      sceneOf(
        registry,
        runtime,
        <Activity mode={hidden ? 'hidden' : 'visible'}>
          <RebuiltBox meshes={meshes} generation={generation} />
        </Activity>
      );
    const m = await mount((registry) => world(registry, 0, false));
    mounted.push(m);
    const read = () => [
      m.registry.getElement('scene:city:x') !== undefined,
      meshes.map((mesh) => runtime.current?.entityOf(mesh)),
    ];
    const steps: Record<string, unknown> = { mounted: read() };
    // Hiding runs the registration effect's stop, which unregisters the mesh
    // and stops following the ref, so R3F's rebuild while the entity is hidden
    // registers nothing; showing it follows the ref again.
    await m.renderer.update(world(m.registry, 0, true));
    steps.hidden = read();
    await m.renderer.update(world(m.registry, 1, true));
    steps.rebuiltWhileHidden = read();
    await m.renderer.update(world(m.registry, 1, false));
    steps.shown = read();
    expect(steps).toEqual({
      mounted: [true, ['x', null]],
      hidden: [false, [null, null]],
      rebuiltWhileHidden: [false, [null, null]],
      shown: [true, [null, 'x']],
    });
  });

  it('registers nothing while a Suspense fallback hides an entity, and registers the object R3F rebuilds it with when it is shown', async () => {
    const runtime: { current: SceneRuntime | null } = { current: null };
    const meshes = [0, 1].map(() => new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial()));
    // Rendered outside a transition, so a render that suspends shows the
    // fallback and hides the entity's component.
    const world = (registry: UIBridgeRegistry, generation: number, suspended: boolean) =>
      sceneOf(
        registry,
        runtime,
        <Suspense fallback={null}>
          <RebuiltBox meshes={meshes} generation={generation} />
          <SuspendWhile on={suspended} />
        </Suspense>
      );
    const m = await mount((registry) => world(registry, 0, false));
    mounted.push(m);
    const read = () => [
      m.registry.getElement('scene:city:x') !== undefined,
      meshes.map((mesh) => runtime.current?.entityOf(mesh)),
      // Which mesh R3F has in the scene.
      meshes.map((mesh) => mesh.parent !== null),
    ];
    const steps: Record<string, unknown> = { mounted: read() };
    // Hiding runs the registration effect's stop. A boundary commits nothing
    // under its fallback, so the new object reaches R3F only when the
    // content is shown, where it is registered: unlike a hidden Activity's
    // (the test above), the rebuild does not happen while hidden.
    await m.renderer.update(world(m.registry, 0, true));
    steps.hidden = read();
    await m.renderer.update(world(m.registry, 1, true));
    steps.newObjectWhileHidden = read();
    await m.renderer.update(world(m.registry, 1, false));
    steps.shown = read();
    expect(steps).toEqual({
      mounted: [true, ['x', null], [true, false]],
      hidden: [false, [null, null], [true, false]],
      newObjectWhileHidden: [false, [null, null], [true, false]],
      shown: [true, [null, 'x'], [false, true]],
    });
  });

  it("keeps the second scene's entry when the first of two scenes on one registry unmounts", async () => {
    const first = await mount((registry) => <TenBoxes sceneId="a" registry={registry} />);
    const second = await mount((registry) => <TenBoxes sceneId="b" registry={registry} />, {
      registry: first.registry,
    });
    mounted.push(second);
    const ids = () =>
      ((first.registry.createSnapshot() as unknown as { scenes?: SceneEntry[] }).scenes ?? []).map(
        (s) => s.sceneId
      );
    expect(ids()).toEqual(['a', 'b']);
    await first.renderer.unmount();
    expect(ids()).toEqual(['b']);
  });

  it("returns the canvas's own row from findByDOMElement(canvas)", async () => {
    const canvas: { current: HTMLElement | null } = { current: null };
    const m = await mount((registry) => (
      <>
        <CaptureCanvas into={canvas} />
        <TenBoxes registry={registry} pose={POSE_A} />
      </>
    ));
    mounted.push(m);
    if (!canvas.current) throw new Error('canvas not captured');
    m.registry.registerElement('world-canvas', canvas.current, { label: 'World canvas' });
    expect(m.registry.findByDOMElement(canvas.current)?.id).toBe('world-canvas');
  });

  it('scrubs the scenes entry label and kind by the host verdict, as the element row is', async () => {
    const host = document.createElement('div');
    host.setAttribute('data-bridge-redact', 'true');
    const m = await mount((registry) => (
      <>
        <Cam position={[0, 0, 6]} />
        <SceneBridge id="vault" registry={registry} host={host}>
          <Box id="secret" />
        </SceneBridge>
      </>
    ));
    mounted.push(m);
    const e = m.scene('vault').entities[0];
    expect([e.id, e.kind, e.label]).toEqual(['secret', '[REDACTED]', '[REDACTED]']);
    expect(row(m, 'scene:vault:secret').label).toBe('[REDACTED]');
  });

  it("declares every scene component action's effect read", async () => {
    const m = await city();
    const actions = m.registry.getComponent('scene:city')?.actions.map((a) => [a.id, a.effect]);
    expect(actions).toEqual([
      ['pick', 'read'],
      ['camera.set', 'read'],
      ['readback', 'read'],
      ['expect', 'read'],
      ['camera.frame', 'read'],
      ['pointerTarget', 'read'],
    ]);
  });

  it('serves scenes in GET /control/snapshot through createHandlers', async () => {
    const m = await city();
    const response = (await m.handlers.getControlSnapshot({ skipSettle: true })) as unknown as {
      success: boolean;
      data: { scenes: SceneEntry[] };
    };
    expect([
      response.success,
      response.data.scenes.map((s) => s.sceneId),
      response.data.scenes[0].entities.length,
    ]).toEqual([true, ['city'], 11]);
  });
});
