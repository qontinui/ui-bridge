/**
 * Small scene parts for the bespoke (non-fixture) test scenes.
 */
import { useLayoutEffect, type ReactNode } from 'react';
import { useThree } from '@react-three/fiber';
import type { Group, Mesh, PerspectiveCamera } from 'three';
import { useSceneEntity } from '../react/useSceneEntity';
import { useSceneRuntime } from '../react/SceneBridge';
import type { SceneRuntime } from '../registry/scene-runtime';
import type { SceneEntityAction, SceneEntityState } from '../types';

/** Points the default perspective camera. */
export function Cam({
  position,
  target = [0, 0, 0],
  fov = 90,
  near = 0.1,
  far = 100,
}: {
  position: [number, number, number];
  target?: [number, number, number];
  fov?: number;
  near?: number;
  far?: number;
}) {
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  useLayoutEffect(() => {
    if ((camera as { isPerspectiveCamera?: boolean }).isPerspectiveCamera) camera.fov = fov;
    camera.near = near;
    camera.far = far;
    camera.position.set(...position);
    camera.lookAt(...target);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }, [camera, position, target, fov, near, far]);
  return null;
}

/** A registered box entity. */
export function Box({
  id,
  position = [0, 0, 0],
  size = [2, 2, 2],
  rotation = [0, 0, 0],
  visible = true,
  actions,
  state,
  gpuDriven,
}: {
  id: string;
  position?: [number, number, number];
  size?: [number, number, number];
  rotation?: [number, number, number];
  visible?: boolean;
  actions?: SceneEntityAction[];
  state?: SceneEntityState;
  /** The entity's `gpuDriven` declaration. */
  gpuDriven?: boolean;
}) {
  const ref = useSceneEntity<Mesh>({
    id,
    kind: 'box',
    label: `Box ${id}`,
    actions,
    state,
    gpuDriven,
  });
  return (
    <mesh ref={ref} position={position} rotation={rotation} visible={visible}>
      <boxGeometry args={size} />
      <meshBasicMaterial />
    </mesh>
  );
}

/** A registered group entity whose only surface is a child mesh. */
export function GroupEntity({
  id,
  position = [0, 0, 0],
  children,
  gpuDriven,
}: {
  id: string;
  position?: [number, number, number];
  children?: ReactNode;
  /** The group's `gpuDriven` declaration. */
  gpuDriven?: boolean;
}) {
  const ref = useSceneEntity<Group>({ id, kind: 'group', label: `Group ${id}`, gpuDriven });
  return (
    <group ref={ref} position={position}>
      {children}
    </group>
  );
}

/**
 * A 2 x 2 x 2 box (at the origin by default), registered the way an app
 * registers one, with its `gpuDriven` declaration (default: declared).
 */
export function ShaderBox({
  id = 'shader-moved',
  gpuDriven = true,
  visible = true,
  position = [0, 0, 0],
}: {
  id?: string;
  gpuDriven?: boolean;
  visible?: boolean;
  position?: [number, number, number];
}) {
  const ref = useSceneEntity<Mesh>({ id, kind: 'box', label: 'Shader-moved box', gpuDriven });
  return (
    <mesh ref={ref} visible={visible} position={position}>
      <boxGeometry args={[2, 2, 2]} />
      <meshBasicMaterial />
    </mesh>
  );
}

/**
 * Entity `bars`: two thin parallel bars along the (1, 1) diagonal, 0.57 units
 * either side of it. The bounding box is centred between them, so in the
 * bespoke rig no grid point lies on a bar and only triangle centroids meet it.
 */
export function DiagonalBars() {
  const ref = useSceneEntity<Group>({ id: 'bars', kind: 'bars', label: 'Bars' });
  return (
    <group ref={ref}>
      <mesh position={[-0.4, 0.4, 0]} rotation={[0, 0, Math.PI / 4]}>
        <boxGeometry args={[3, 0.03, 0.03]} />
        <meshBasicMaterial />
      </mesh>
      <mesh position={[0.4, -0.4, 0]} rotation={[0, 0, Math.PI / 4]}>
        <boxGeometry args={[3, 0.03, 0.03]} />
        <meshBasicMaterial />
      </mesh>
    </group>
  );
}

/**
 * Entity `away`: a plane turned away from the camera. Front-side culling means
 * no ray meets it, through the grid or through its centroids.
 */
export function AwayPlane() {
  const ref = useSceneEntity<Mesh>({ id: 'away', kind: 'plane', label: 'Away' });
  return (
    <mesh ref={ref} rotation={[0, Math.PI, 0]}>
      <planeGeometry args={[2, 2]} />
      <meshBasicMaterial />
    </mesh>
  );
}

/** An unregistered panel (a flat box) that may block entities. */
export function Panel({
  name,
  position,
  size,
}: {
  name: string;
  position: [number, number, number];
  size: [number, number, number];
}) {
  return (
    <mesh name={name} position={position}>
      <boxGeometry args={size} />
      <meshBasicMaterial />
    </mesh>
  );
}

/** Hands the nearest scene runtime to the test. */
export function CaptureRuntime({ into }: { into: { current: SceneRuntime | null } }) {
  const runtime = useSceneRuntime();
  useLayoutEffect(() => {
    into.current = runtime;
  }, [into, runtime]);
  return null;
}

/** Hands the canvas element to the test. */
export function CaptureCanvas({ into }: { into: { current: HTMLElement | null } }) {
  const canvas = useThree((s) => s.gl.domElement);
  useLayoutEffect(() => {
    into.current = canvas;
  }, [into, canvas]);
  return null;
}
