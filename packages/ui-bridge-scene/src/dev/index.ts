/**
 * `@qontinui/ui-bridge-scene/dev` — the dev-only scene time control.
 *
 * Three gates keep it out of production (plan D4):
 *   1. it lives only in this entry, never re-exported from the main entry;
 *   2. its body is guarded by `process.env.NODE_ENV !== 'production'`, which a
 *      consumer's bundler replaces at build time, and the package is
 *      `"sideEffects": false`, so a production bundle drops the body and every
 *      action id in it;
 *   3. at run time it registers nothing unless the realm has opted into core's
 *      dev controls (`devControlsEnabled()`), and answers
 *      `capability_unavailable_in_build` instead.
 */
import { timeControlUnavailable } from './refusal';
import { attachTimeControl } from './time-control';
import type { SceneTimeClock, SceneTimeControl } from './types';

export type { SceneTimeClock, SceneTimeControl } from './types';

/**
 * Register `time.freeze`, `time.step`, `time.setWorldTime` and `time.resume`
 * on the component of every scene `sceneId` (mounted now or later), driving
 * `clock`. Each action declares `effect: 'write'`.
 */
export function enableSceneTimeControl(sceneId: string, clock: SceneTimeClock): SceneTimeControl {
  if (process.env.NODE_ENV !== 'production') {
    return attachTimeControl(sceneId, clock);
  }
  return timeControlUnavailable('production_build');
}
