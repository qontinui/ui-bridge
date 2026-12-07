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
}: {
  id: string;
  position?: [number, number, number];
  size?: [number, number, number];
  rotation?: [number, number, number];
  visible?: boolean;
  actions?: SceneEntityAction[];
  state?: SceneEntityState;
}) {
  const ref = useSceneEntity<Mesh>({ id, kind: 'box', label: `Box ${id}`, actions, state });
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
}: {
  id: string;
  position?: [number, number, number];
  children?: ReactNode;
}) {
  const ref = useSceneEntity<Group>({ id, kind: 'group', label: `Group ${id}` });
  return (
    <group ref={ref} position={position}>
      {children}
    </group>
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
