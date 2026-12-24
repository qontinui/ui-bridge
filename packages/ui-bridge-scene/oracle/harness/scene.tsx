/**
 * A case as a React Three Fiber world, mounted through the bridge's public API.
 * The oracle's own mount: nothing here comes from `src/test-support/` or
 * `src/fixtures/` (D8).
 */
import { useLayoutEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { useThree } from '@react-three/fiber';
import { BufferAttribute, BufferGeometry, DoubleSide } from 'three';
import type { Camera, Mesh, OrthographicCamera, PerspectiveCamera } from 'three';
import type { UIBridgeRegistry } from '@qontinui/ui-bridge';
import { SceneBridge, useSceneEntity } from '../../src/index';
import type { SceneEntityAction } from '../../src/index';
import type { CameraSpec, CanvasSpec, EntitySpec, OracleCase, Surface, Vec3 } from '../case/schema';

export interface EntityLive {
  enabled?: boolean;
  values?: Record<string, string | number | boolean | null>;
  position: Vec3;
}

/** The app's own state, which declared actions change. */
export class AppStore {
  private readonly listeners = new Set<() => void>();
  private state = new Map<string, EntityLive>();
  /** Handler invocations since the last `resetCalls`. */
  calls = 0;

  constructor(entities: EntitySpec[]) {
    for (const e of entities) {
      this.state.set(e.id, {
        enabled: e.state?.enabled,
        values: e.state?.values,
        position: e.transform.position,
      });
    }
  }

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  get(id: string): EntityLive {
    return this.state.get(id)!;
  }

  set(id: string, next: EntityLive): void {
    this.state.set(id, next);
    for (const l of this.listeners) l();
  }
}

const radians = (r: Vec3): Vec3 => [
  (r[0] * Math.PI) / 180,
  (r[1] * Math.PI) / 180,
  (r[2] * Math.PI) / 180,
];

function SurfaceGeometry({ geometry }: { geometry: Surface['geometry'] }) {
  const mesh = useMemo(() => {
    if (geometry.type !== 'mesh') return null;
    const g = new BufferGeometry();
    g.setAttribute(
      'position',
      new BufferAttribute(new Float32Array(geometry.vertices.flat()), 3)
    );
    g.setIndex(geometry.indices.flat());
    return g;
  }, [geometry]);
  if (geometry.type === 'box') return <boxGeometry args={geometry.size} />;
  if (geometry.type === 'plane') return <planeGeometry args={geometry.size} />;
  return <primitive object={mesh!} attach="geometry" />;
}

function SurfaceMaterial({ surface }: { surface: Surface }) {
  return (
    <meshBasicMaterial
      color={surface.color}
      side={DoubleSide}
      transparent={surface.opacity !== undefined && surface.opacity < 1}
      opacity={surface.opacity ?? 1}
    />
  );
}

const userData = (s: { occludes?: false }) => (s.occludes === false ? { occludes: false } : {});

function Entity({ spec, store }: { spec: EntitySpec; store: AppStore }) {
  const live = useSyncExternalStore(store.subscribe, () => store.get(spec.id));
  const actions: SceneEntityAction[] = (spec.actions ?? []).map((a) => ({
    id: a.id,
    effect: a.effect,
    paramSchema: { type: 'object', additionalProperties: true },
    handler: () => {
      store.calls++;
      const now = store.get(spec.id);
      const rule = a.rule;
      if (rule.type === 'setValue') {
        store.set(spec.id, { ...now, values: { ...now.values, [rule.key]: rule.value } });
      } else if (rule.type === 'setEnabled') {
        store.set(spec.id, { ...now, enabled: rule.value });
      } else if (rule.type === 'move') {
        store.set(spec.id, {
          ...now,
          position: [
            now.position[0] + rule.by[0],
            now.position[1] + rule.by[1],
            now.position[2] + rule.by[2],
          ],
        });
      }
      return { done: a.id };
    },
  }));
  const state =
    live.enabled === undefined && live.values === undefined
      ? undefined
      : { enabled: live.enabled, values: live.values };
  const ref = useSceneEntity<Mesh>({
    id: spec.id,
    kind: spec.kind,
    label: spec.label,
    gpuDriven: spec.gpuDriven,
    state,
    actions: actions.length ? actions : undefined,
  });
  return (
    <mesh
      ref={ref}
      position={live.position}
      rotation={radians(spec.transform.rotation)}
      scale={spec.transform.scale}
      visible={spec.visible !== false}
      userData={userData(spec)}
    >
      <SurfaceGeometry geometry={spec.geometry} />
      <SurfaceMaterial surface={spec} />
    </mesh>
  );
}

function nodes(c: OracleCase, store: AppStore, parent: string | undefined): ReactNode[] {
  return [
    ...c.groups
      .filter((g) => g.parent === parent)
      .map((g) => (
        <group
          key={`g:${g.id}`}
          position={g.transform.position}
          rotation={radians(g.transform.rotation)}
          scale={g.transform.scale}
          visible={g.visible !== false}
          userData={userData(g)}
        >
          {nodes(c, store, g.id)}
        </group>
      )),
    ...c.entities
      .filter((e) => e.parent === parent)
      .map((e) => <Entity key={`e:${e.id}`} spec={e} store={store} />),
    ...c.scenery
      .filter((s) => s.parent === parent)
      .map((s) => (
        <mesh
          key={`s:${s.name}`}
          name={s.name}
          position={s.transform.position}
          rotation={radians(s.transform.rotation)}
          scale={s.transform.scale}
          visible={s.visible !== false}
          userData={userData(s)}
        >
          <SurfaceGeometry geometry={s.geometry} />
          <SurfaceMaterial surface={s} />
        </mesh>
      )),
  ];
}

/** Sets the camera once from the case; the bridge owns it afterwards. */
function WorldCamera({ spec, canvas }: { spec: CameraSpec; canvas: CanvasSpec }) {
  const camera = useThree((s) => s.camera);
  useLayoutEffect(() => {
    const cam = camera as Camera & { manual?: boolean };
    cam.manual = true;
    if (spec.type === 'perspective') {
      const p = cam as PerspectiveCamera;
      p.fov = spec.fov;
      p.aspect = canvas.width / canvas.height;
    } else {
      const o = cam as OrthographicCamera;
      const halfW = (spec.halfHeight * canvas.width) / canvas.height;
      o.left = -halfW;
      o.right = halfW;
      o.top = spec.halfHeight;
      o.bottom = -spec.halfHeight;
      o.zoom = 1;
    }
    const lens = cam as PerspectiveCamera;
    lens.near = spec.near;
    lens.far = spec.far;
    cam.position.set(...spec.position);
    cam.lookAt(...spec.target);
    lens.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }, [camera, spec, canvas]);
  return null;
}

export function World({
  c,
  registry,
  store,
}: {
  c: OracleCase;
  registry: UIBridgeRegistry;
  store: AppStore;
}) {
  return (
    <>
      <WorldCamera spec={c.camera} canvas={c.canvas} />
      <SceneBridge id={c.sceneId} registry={registry}>
        {nodes(c, store, undefined)}
      </SceneBridge>
    </>
  );
}
