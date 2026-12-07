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
 *
 * Every surface has its own unlit colour (`COLORS`, in `poses.ts`), so hiding
 * any one of them changes the pixels of its region in a real renderer: the
 * readback's drawn truth compares an entity's region with and without it.
 */
import { useLayoutEffect, type ReactNode } from 'react';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import type { Mesh } from 'three';
import type { UIBridgeRegistry } from '@qontinui/ui-bridge';
import { SceneBridge } from '../react/SceneBridge';
import { useSceneEntity } from '../react/useSceneEntity';
import type { SceneEntityAction } from '../types';
import type { SceneTimeClock } from '../dev/types';
import { COLORS, POSE_A, type CameraPose } from './poses';

// The literals live in `poses.ts`, which imports nothing, so a test outside
// the page reads the very lists this fixture mounts against.
export { CANVAS, COLORS, POSE_A, POSE_B, WALL_OVER_PLOT_5_CENTRE, type CameraPose } from './poses';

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

export interface AsyncFixtureClockOptions {
  /** How long each control takes to answer, in ms (a timer, as a worker reply). */
  delayMs?: number;
  /** Ticks one `step()` advances: 1 keeps the contract, 0 is a clock that drops a step. */
  ticksPerStep?: number;
}

export interface AsyncFixtureClock extends FixtureClock {
  /** Each control called, in order, as it was called (before it answered). */
  readonly calls: string[];
}

/**
 * The fixture clock as a worker-hosted kernel would serve it: each control
 * answers with a promise that resolves after a timer, and its effect lands
 * when it resolves, not when it is called. The read side stays synchronous.
 */
export function createAsyncFixtureClock(
  start = 0,
  { delayMs = 5, ticksPerStep = 1 }: AsyncFixtureClockOptions = {}
): AsyncFixtureClock {
  const inner = createFixtureClock(start);
  const calls: string[] = [];
  const later = (name: string, effect: () => void): Promise<void> => {
    calls.push(name);
    return new Promise((done) =>
      setTimeout(() => {
        effect();
        done();
      }, delayMs)
    );
  };
  return {
    calls,
    tick: inner.tick,
    sunPosition: inner.sunPosition,
    onFrame: inner.onFrame,
    freeze: () => later('freeze', () => void inner.freeze()),
    resume: () => later('resume', () => void inner.resume()),
    step: () =>
      later('step', () => {
        for (let i = 0; i < ticksPerStep; i++) void inner.step();
      }),
    setTime: (t) => later('setTime', () => void inner.setTime(t)),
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

/**
 * One R3F pointer event a fixture mesh received: the handler's name
 * (`onClick`, `onPointerOver`, …), the object it fired on (`plot-3`,
 * `occluder-wall`, `ground`) and the world point R3F's raycast hit.
 */
export interface FixtureEvent {
  type: string;
  object: string;
  point: [number, number, number];
}

/** Receives every {@link FixtureEvent}; the fixture's meshes carry handlers only when one is passed. */
export type FixtureEventRecorder = (event: FixtureEvent) => void;

/** The R3F handlers the recorder listens through: none at all without a recorder. */
const RECORDED_HANDLERS = [
  'onClick',
  'onDoubleClick',
  'onContextMenu',
  'onPointerDown',
  'onPointerUp',
  'onPointerOver',
  'onPointerMove',
] as const;

function recorderHandlers(
  object: string,
  record: FixtureEventRecorder | undefined
): Partial<Record<(typeof RECORDED_HANDLERS)[number], (e: ThreeEvent<MouseEvent>) => void>> {
  if (!record) return {};
  return Object.fromEntries(
    RECORDED_HANDLERS.map((type) => [
      type,
      (e: ThreeEvent<MouseEvent>) =>
        record({ type, object, point: [e.point.x, e.point.y, e.point.z] }),
    ])
  );
}

/** Where the wall stands by default: between the pose-A camera and `plot-7`. */
export const WALL_POSITION: [number, number, number] = [12.1, 1.5, 3];

export function Plot({
  index,
  actions,
  onEvent,
}: {
  index: number;
  actions?: SceneEntityAction[];
  onEvent?: FixtureEventRecorder;
}) {
  const ref = useSceneEntity<Mesh>({
    id: `plot-${index}`,
    kind: 'plot',
    label: `Plot ${index}`,
    actions,
  });
  return (
    <mesh
      ref={ref}
      position={[index * 2, 0.5, 0]}
      name={`plot-mesh-${index}`}
      {...recorderHandlers(`plot-${index}`, onEvent)}
    >
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial color={COLORS.plots[index % COLORS.plots.length]} />
    </mesh>
  );
}

export function Wall({
  position = WALL_POSITION,
  onEvent,
}: {
  position?: [number, number, number];
  onEvent?: FixtureEventRecorder;
}) {
  const ref = useSceneEntity<Mesh>({ id: 'occluder-wall', kind: 'wall', label: 'Occluder wall' });
  return (
    <mesh ref={ref} position={position} {...recorderHandlers('occluder-wall', onEvent)}>
      <boxGeometry args={[1.6, 3, 0.2]} />
      <meshBasicMaterial color={COLORS.wall} />
    </mesh>
  );
}

export function Ground({ onEvent }: { onEvent?: FixtureEventRecorder }) {
  return (
    <mesh
      name="ground"
      position={[9, -0.01, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      {...recorderHandlers('ground', onEvent)}
    >
      <planeGeometry args={[60, 60]} />
      <meshBasicMaterial color={COLORS.ground} />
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
  /** Records the R3F pointer events of every plot, the wall and the ground; without it they carry no handlers. */
  onPointerEvent?: FixtureEventRecorder;
  /** Where the wall stands ({@link WALL_POSITION} by default). */
  wallPosition?: [number, number, number];
  /** The scene's host element (`SceneBridge` `host`); the canvas when unset. */
  host?: HTMLElement;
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
  onPointerEvent,
  wallPosition,
  host,
  children,
}: TenBoxesProps) {
  return (
    <>
      <Pose pose={pose} />
      {clock ? <ClockDriver clock={clock} /> : null}
      <SceneBridge id={sceneId} registry={registry} world={clock} host={host}>
        <Ground onEvent={onPointerEvent} />
        <Wall position={wallPosition} onEvent={onPointerEvent} />
        {Array.from({ length: plots }, (_, i) => (
          <Plot key={i} index={i} actions={plotActions} onEvent={onPointerEvent} />
        ))}
        {children}
      </SceneBridge>
    </>
  );
}
