/**
 * `<SceneBridge>`: put a React Three Fiber scene on the UI Bridge.
 *
 * Mount it inside R3F's `<Canvas>`. Every `useSceneEntity` below it becomes a
 * geometry-backed element row; the scene gets the component `scene:<id>`
 * (`pick`, `camera.set`, `readback`) and an entry in the snapshot's `scenes`
 * key.
 */
import { createContext, use, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { getGlobalRegistry, useUIBridgeOptional, type UIBridgeRegistry } from '@qontinui/ui-bridge';
import { SceneRuntime, type Frameloop } from '../registry/scene-runtime';
import type { SceneWorldClock } from '../types';

/** The runtime of the nearest `<SceneBridge>`, for `useSceneEntity`. */
export const SceneRuntimeContext = createContext<SceneRuntime | null>(null);

export interface SceneBridgeProps {
  /** The scene id, unique per registry. Entities become `scene:<id>:<entityId>`. */
  id: string;
  /**
   * The registry to register on. Defaults to the registry of the app's
   * `UIBridgeProvider` (R3F 9's `<Canvas>` bridges React context), else core's
   * global registry.
   */
  registry?: UIBridgeRegistry;
  /** The element entity rows are registered against. Defaults to the canvas (`gl.domElement`). */
  host?: HTMLElement;
  /** The app's world clock, read for provenance. */
  world?: SceneWorldClock;
  children?: ReactNode;
}

export function SceneBridge({ id, registry, host, world, children }: SceneBridgeProps) {
  const provider = useUIBridgeOptional();
  const get = useThree((s) => s.get);
  const domElement = useThree((s) => s.gl.domElement);
  const resolvedRegistry = registry ?? provider?.registry ?? getGlobalRegistry();
  const resolvedHost = host ?? domElement;

  // The world clock is read through a box so a new `world` object reaches the
  // runtime without remounting the scene.
  const [worldBox] = useState<{ current: SceneWorldClock | undefined }>(() => ({
    current: world,
  }));
  worldBox.current = world;

  // Construction is pure; joining the registry happens in the effect below.
  const runtime = useMemo(
    () =>
      new SceneRuntime({
        sceneId: id,
        registry: resolvedRegistry,
        host: resolvedHost,
        world: () => worldBox.current,
        view: () => {
          const s = get();
          return {
            scene: s.scene,
            camera: s.camera,
            size: { width: s.size.width, height: s.size.height },
            dpr: s.viewport.dpr,
            gl: s.gl,
            controls: s.controls,
            canvas: s.gl.domElement,
          };
        },
        loop: {
          frameloop: () => get().frameloop as Frameloop,
          // R3F's setFrameloop zeroes the loop clock; keep its elapsed time, so
          // a freeze holds the scene time a `useFrame` reads and a step or a
          // resume carries on from it rather than from zero.
          setFrameloop: (f) => {
            const { clock, setFrameloop } = get();
            const elapsed = clock.elapsedTime;
            setFrameloop(f);
            clock.elapsedTime = elapsed;
          },
          advance: (timestamp) => get().advance(timestamp, true),
          elapsed: () => get().clock.elapsedTime,
          invalidate: () => get().invalidate(),
        },
      }),
    [id, resolvedRegistry, resolvedHost, get, worldBox]
  );

  useLayoutEffect(() => {
    runtime.mount();
    return () => runtime.unmount();
  }, [runtime]);

  useFrame(() => {
    runtime.onFrame();
  });

  return <SceneRuntimeContext value={runtime}>{children}</SceneRuntimeContext>;
}

/** The runtime of the nearest `<SceneBridge>`, or `null` outside one. */
export function useSceneRuntime(): SceneRuntime | null {
  return use(SceneRuntimeContext);
}
