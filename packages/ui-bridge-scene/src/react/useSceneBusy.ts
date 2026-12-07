/**
 * `useSceneBusy`: hold the nearest scene busy while the app loads or tweens.
 *
 * While `active` is true, the scene's idle signal `scene:<sceneId>` reads busy
 * and lists `reason` among its holders, so `waitAfter` and
 * `GET /control/idle-status` wait for it. The bridge never watches three's
 * loaders itself; the app reports its own loading, for example from drei's
 * `useProgress().active`. Outside a `<SceneBridge>` it does nothing.
 */
import { useLayoutEffect, useRef } from 'react';
import type { SceneRuntime } from '../registry/scene-runtime';
import { useSceneRuntime } from './SceneBridge';

interface Held {
  runtime: SceneRuntime;
  reason: string;
  release: () => void;
}

export function useSceneBusy(active: boolean, reason: string): void {
  const runtime = useSceneRuntime();
  const heldRef = useRef<Held | null>(null);

  useLayoutEffect(() => {
    if (!active || !runtime) {
      heldRef.current?.release();
      heldRef.current = null;
      return;
    }
    const prev = heldRef.current;
    if (prev && prev.runtime === runtime && prev.reason === reason) return;
    // The new hold is taken before the old one goes, so a changed reason
    // never lets the scene read idle in between.
    heldRef.current = { runtime, reason, release: runtime.holdBusy(reason) };
    prev?.release();
  }, [runtime, active, reason]);

  useLayoutEffect(
    () => () => {
      heldRef.current?.release();
      heldRef.current = null;
    },
    []
  );
}
