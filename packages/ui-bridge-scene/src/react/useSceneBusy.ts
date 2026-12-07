/**
 * `useSceneBusy`: hold the nearest scene busy while the app loads or tweens.
 *
 * While `active` is true, the scene's idle signal `scene:<sceneId>` reads busy
 * and lists `reason` among its holders, so `waitAfter` and
 * `GET /control/idle-status` wait for it. The bridge never watches three's
 * loaders itself; the app reports its own loading, for example from drei's
 * `useProgress().active`. Outside a `<SceneBridge>` it does nothing.
 */
import { useLayoutEffect } from 'react';
import { useSceneRuntime } from './SceneBridge';

export function useSceneBusy(active: boolean, reason: string): void {
  const runtime = useSceneRuntime();
  useLayoutEffect(() => {
    if (!active || !runtime) return;
    return runtime.holdBusy(reason);
  }, [runtime, active, reason]);
}
