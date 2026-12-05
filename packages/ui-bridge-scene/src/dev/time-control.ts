/**
 * The scene time control: four actions on the scene component that alter the
 * page under test, so each declares `effect: 'write'` (the dev-controls
 * class, core `dev-controls.ts`).
 *
 * - `time.freeze` sets R3F's frameloop to `never` and freezes the clock.
 * - `time.step({ n })` advances the clock and R3F's `advance()` by exactly
 *   `n` frames; refused unless frozen (`time_not_frozen`).
 * - `time.setWorldTime({ t })` sets the clock and renders one frame.
 * - `time.resume` restores the frameloop the scene had before the freeze, so a
 *   test can leave the page as it found it.
 *
 * Reached only from `enableSceneTimeControl`'s development branch, so a
 * production bundle drops this module and every action id in it.
 */
import { devControlsEnabled } from '@qontinui/ui-bridge';
import { SceneActionRefusal, finiteParam } from '../registry/refusal';
import { registerSceneExtension, type SceneComponentAction } from '../registry/runtimes';
import type { Frameloop, SceneRuntime } from '../registry/scene-runtime';
import { timeControlUnavailable } from './refusal';
import type { SceneTimeClock, SceneTimeControl } from './types';

/** The most frames one `time.step` runs. */
export const MAX_STEP_FRAMES = 100_000;

function timeActions(
  runtime: SceneRuntime,
  clock: SceneTimeClock
): {
  actions: SceneComponentAction[];
  detach: () => void;
} {
  let resumeTo: Frameloop | null = null;
  const state = () => ({
    frozen: runtime.frozen,
    frame: runtime.frame,
    worldTick: clock.tick(),
    sunPosition: clock.sunPosition(),
  });
  const resume = () => {
    if (!runtime.frozen) return;
    runtime.loop.setFrameloop(resumeTo ?? 'always');
    clock.resume();
    runtime.frozen = false;
    resumeTo = null;
  };
  const actions: SceneComponentAction[] = [
    {
      id: 'time.freeze',
      label: 'Freeze time',
      description: 'Stop the render loop and the world clock. Idempotent.',
      effect: 'write',
      paramSchema: { type: 'object', additionalProperties: false },
      handler: () => {
        if (!runtime.frozen) {
          resumeTo = runtime.loop.frameloop();
          runtime.loop.setFrameloop('never');
          clock.freeze();
          runtime.frozen = true;
        }
        return state();
      },
    },
    {
      id: 'time.step',
      label: 'Step frames',
      description: 'While frozen, advance the world clock and the render loop by exactly n frames.',
      effect: 'write',
      paramSchema: {
        type: 'object',
        properties: { n: { type: 'integer', minimum: 1, maximum: MAX_STEP_FRAMES } },
        required: ['n'],
      },
      handler: (params) => {
        const n = finiteParam(params, 'n');
        if (!Number.isInteger(n) || n < 1 || n > MAX_STEP_FRAMES) {
          throw new SceneActionRefusal(
            'invalid_params',
            `"n" must be an integer from 1 to ${MAX_STEP_FRAMES}`,
            { param: 'n' }
          );
        }
        if (!runtime.frozen) {
          throw new SceneActionRefusal('time_not_frozen', 'freeze the scene before stepping it');
        }
        runtime.runFrames(n, () => clock.step());
        return state();
      },
    },
    {
      id: 'time.setWorldTime',
      label: 'Set world time',
      description: 'Set the world clock to tick t and render one frame.',
      effect: 'write',
      paramSchema: { type: 'object', properties: { t: { type: 'number' } }, required: ['t'] },
      handler: (params) => {
        const t = finiteParam(params, 't');
        clock.setTime(t);
        runtime.runFrames(1, () => undefined);
        return state();
      },
    },
    {
      id: 'time.resume',
      label: 'Resume time',
      description: 'Restore the render loop and the world clock the freeze stopped. Idempotent.',
      effect: 'write',
      paramSchema: { type: 'object', additionalProperties: false },
      handler: () => {
        resume();
        return state();
      },
    },
  ];
  return { actions, detach: resume };
}

/** Attach the time control to every scene `sceneId`, mounted now or later. */
export function attachTimeControl(sceneId: string, clock: SceneTimeClock): SceneTimeControl {
  if (!devControlsEnabled()) return timeControlUnavailable('dev_controls_disabled');
  const dispose = registerSceneExtension<SceneRuntime>(sceneId, 'time', (runtime) =>
    timeActions(runtime, clock)
  );
  return { enabled: true, sceneId, dispose };
}
