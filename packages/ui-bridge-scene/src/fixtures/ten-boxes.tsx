/**
 * The ten-boxes fixture (test-only, not exported).
 *
 * Ten unit boxes, `plot-0` to `plot-9`, stand in a row on the ground plane at
 * x = 0, 2, … 18. One tall, thin box, `occluder-wall`, stands between the
 * pose-A camera and `plot-7`. A scripted world clock counts ticks, and the sun
 * position is a literal function of the tick.
 *
 * Two camera poses, each a literal with literal expected lists:
 * - Pose A: `plot-0` to `plot-6` visible, `plot-7` fully behind the wall,
 *   `plot-8` and `plot-9` outside the frustum. All three states in one frame.
 * - Pose B: `plot-7` visible.
 */
import { useLayoutEffect, type ReactNode } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { Mesh } from 'three';
import type { UIBridgeRegistry } from '@qontinui/ui-bridge';
import { SceneBridge } from '../react/SceneBridge';
import { useSceneEntity } from '../react/useSceneEntity';
import type { SceneEntityAction } from '../types';
import type { SceneTimeClock } from '../dev/types';

/** The test renderer's canvas, in CSS pixels. */
export const CANVAS = { width: 1280, height: 800 } as const;

export interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}

export const POSE_A = {
  position: [6, 3, 12],
  target: [6, 0.5, 0],
  fov: 45,
  expected: {
    visible: [
      'occluder-wall',
      'plot-0',
      'plot-1',
      'plot-2',
      'plot-3',
      'plot-4',
      'plot-5',
      'plot-6',
    ],
    occluded: ['plot-7'],
    offscreen: ['plot-8', 'plot-9'],
  },
} as const satisfies CameraPose & { expected: Record<string, readonly string[]> };

export const POSE_B = {
  position: [14, 3, 8],
  target: [14, 0.5, 0],
  fov: 50,
  expected: {
    visible: ['occluder-wall', 'plot-4', 'plot-5', 'plot-6', 'plot-7', 'plot-8', 'plot-9'],
    occluded: [],
    offscreen: ['plot-0', 'plot-1', 'plot-2', 'plot-3'],
  },
} as const satisfies CameraPose & { expected: Record<string, readonly string[]> };

/** A scripted world clock: a tick counter that advances once per frame unless frozen. */
export interface FixtureClock extends SceneTimeClock {
  /** Called once per R3F frame. */
  onFrame(): void;
}

/** The sun position at tick `t`: a literal function of the tick. */
export function sunAt(t: number): [number, number, number] {
  return [t, 50, -t];
}

export function createFixtureClock(start = 0): FixtureClock {
  let ticks = start;
  let frozen = false;
  return {
    tick: () => ticks,
    sunPosition: () => sunAt(ticks),
    onFrame: () => {
      if (!frozen) ticks++;
    },
    freeze: () => {
      frozen = true;
    },
    resume: () => {
      frozen = false;
    },
    step: () => {
      ticks++;
    },
    setTime: (t) => {
      ticks = t;
    },
  };
}

/** Points the default camera at a pose when mounted. */
export function Pose({ pose }: { pose: CameraPose }) {
  const camera = useThree((s) => s.camera) as import('three').PerspectiveCamera;
  useLayoutEffect(() => {
    camera.fov = pose.fov;
    camera.near = 0.1;
    camera.far = 100;
    camera.position.set(...pose.position);
    camera.lookAt(...pose.target);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }, [camera, pose]);
  return null;
}

export function Plot({ index, actions }: { index: number; actions?: SceneEntityAction[] }) {
  const ref = useSceneEntity<Mesh>({
    id: `plot-${index}`,
    kind: 'plot',
    label: `Plot ${index}`,
    actions,
  });
  return (
    <mesh ref={ref} position={[index * 2, 0.5, 0]} name={`plot-mesh-${index}`}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial />
    </mesh>
  );
}

export function Wall() {
  const ref = useSceneEntity<Mesh>({ id: 'occluder-wall', kind: 'wall', label: 'Occluder wall' });
  return (
    <mesh ref={ref} position={[12.1, 1.5, 3]}>
      <boxGeometry args={[1.6, 3, 0.2]} />
      <meshBasicMaterial />
    </mesh>
  );
}

export function Ground() {
  return (
    <mesh name="ground" position={[9, -0.01, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <planeGeometry args={[60, 60]} />
      <meshBasicMaterial />
    </mesh>
  );
}

/** Advances the fixture clock once per frame. */
export function ClockDriver({ clock }: { clock: FixtureClock }) {
  useFrame(() => clock.onFrame());
  return null;
}

export interface TenBoxesProps {
  sceneId?: string;
  registry: UIBridgeRegistry;
  pose?: CameraPose;
  clock?: FixtureClock;
  plotActions?: SceneEntityAction[];
  /** How many plots to mount (10 by default); fewer unmounts the last ones. */
  plots?: number;
  children?: ReactNode;
}

/** The whole fixture under one `<SceneBridge>`. */
export function TenBoxes({
  sceneId = 'city',
  registry,
  pose = POSE_A,
  clock,
  plotActions,
  plots = 10,
  children,
}: TenBoxesProps) {
  return (
    <>
      <Pose pose={pose} />
      {clock ? <ClockDriver clock={clock} /> : null}
      <SceneBridge id={sceneId} registry={registry} world={clock}>
        <Ground />
        <Wall />
        {Array.from({ length: plots }, (_, i) => (
          <Plot key={i} index={i} actions={plotActions} />
        ))}
        {children}
      </SceneBridge>
    </>
  );
}
