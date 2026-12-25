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
 *   test can leave the page as it found it. It asks the clock first: a resume
 *   the clock rejects leaves the scene frozen, and a retry asks again.
 *
 * Each awaits the clock, whose controls may return a promise (a clock hosted
 * in a worker). One time action runs at a time: a second, while one is
 * pending on the same clock, is refused `time_control_busy`. After each awaited `step()` the
 * clock's tick must read exactly one more than before, or the step is
 * refused `world_tick_mismatch` with the expected and actual tick and the
 * frames already run. An action whose scene detaches while the clock is
 * answering stops there, refused `time_control_detached`.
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

/**
 * A clock call no caller waits on (a resume on detach, or the roll-back of a
 * failed freeze): its failure, thrown or rejected, has no one to report to,
 * and is dropped rather than left to escape an unmount or go unhandled.
 */
function unanswered(call: () => void | Promise<void>): void {
  try {
    const answer = call();
    if (answer) answer.catch(() => undefined);
  } catch {
    // Dropped: see above.
  }
}

/**
 * The time action in flight on each clock, held per CLOCK rather than per
 * scene: a remount or a re-enable while an action is pending gets a fresh set
 * of actions over the same clock, and must still be refused.
 */
const inFlight = new WeakMap<SceneTimeClock, { actionId: string; startedAt: number }>();

function timeActions(
  runtime: SceneRuntime,
  clock: SceneTimeClock
): {
  actions: SceneComponentAction[];
  detach: () => void;
} {
  let resumeTo: Frameloop | null = null;
  /** Set once the extension detaches (the scene unmounted or the control was disposed). */
  let detached = false;
  /** True while `time.resume` awaits the clock's resume: a detach then asks it no second time. */
  let resuming = false;
  const state = () => ({
    frozen: runtime.frozen,
    frame: runtime.frame,
    worldTick: clock.tick(),
    sunPosition: clock.sunPosition(),
  });
  /**
   * Run `body` as the one time action in flight on this clock, or refuse
   * `time_control_busy`, naming the pending action and when it started (a
   * caller tells a slow action from a stuck one; disposing the control ends
   * a pending step at the clock's next answer; a clock that never answers
   * keeps the guard, so a dead worker is replaced with a new clock).
   */
  const exclusive = async <T>(actionId: string, body: () => Promise<T>): Promise<T> => {
    const busy = inFlight.get(clock);
    if (busy) {
      throw new SceneActionRefusal(
        'time_control_busy',
        `${busy.actionId} is still running; send one time action at a time`,
        { pending: busy.actionId, startedAt: busy.startedAt }
      );
    }
    const mine = { actionId, startedAt: Date.now() };
    inFlight.set(clock, mine);
    try {
      return await body();
    } finally {
      if (inFlight.get(clock) === mine) inFlight.delete(clock);
    }
  };
  /** Refuse when the extension detached while the clock answered: no frame of this action may run. */
  const ensureAttached = (actionId: string, framesRun?: number) => {
    if (detached) {
      throw new SceneActionRefusal(
        'time_control_detached',
        `the time control was detached while ${actionId} was running`,
        framesRun === undefined ? {} : { framesRun }
      );
    }
  };
  /** Give the loop back the frameloop it had before the freeze, and read unfrozen. */
  const restoreLoop = (): void => {
    runtime.loop.setFrameloop(resumeTo ?? 'always');
    runtime.frozen = false;
    resumeTo = null;
    // The world moves again: the idle signal waits for the first frame.
    runtime.markPendingFrame();
  };
  /**
   * Restore the loop at once, then ask the clock to resume; answers the
   * clock's own resume, which may be pending. For the paths nothing waits on
   * (a detach, the roll-back of a failed freeze).
   */
  const unfreeze = (): void | Promise<void> => {
    if (!runtime.frozen) return;
    restoreLoop();
    // A resume already pending is the clock's answer to this one too.
    if (resuming) return;
    return clock.resume();
  };
  const actions: SceneComponentAction[] = [
    {
      id: 'time.freeze',
      label: 'Freeze time',
      description: 'Stop the render loop and the world clock. Idempotent.',
      effect: 'write',
      paramSchema: { type: 'object', additionalProperties: false },
      handler: () =>
        exclusive('time.freeze', async () => {
          if (!runtime.frozen) {
            resumeTo = runtime.loop.frameloop();
            runtime.loop.setFrameloop('never');
            runtime.frozen = true;
            // A frame asked for before the freeze will not render now.
            runtime.dropPendingFrame();
            try {
              await clock.freeze();
            } catch (error) {
              // The clock did not freeze: give the loop back, so the scene is
              // not left half frozen. The freeze's own error is the answer,
              // whatever the roll-back's resume does.
              unanswered(unfreeze);
              throw error;
            }
            // A detach while the clock froze has already resumed the scene.
            ensureAttached('time.freeze');
          }
          return state();
        }),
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
      handler: (params) =>
        exclusive('time.step', async () => {
          const n = finiteParam(params, 'n'); // MUTATION-SITE: oracle-step-count
          if (!Number.isInteger(n) || n < 1 || n > MAX_STEP_FRAMES) {
            throw new SceneActionRefusal(
              'invalid_params',
              `"n" must be an integer from 1 to ${MAX_STEP_FRAMES}`,
              { param: 'n' }
            );
          }
          if (!runtime.frozen) {
            throw new SceneActionRefusal('time_not_frozen', 'freeze the scene before stepping it'); // MUTATION-SITE: oracle-step-unfrozen
          }
          let framesRun = 0;
          await runtime.runFrames(n, async () => {
            const before = clock.tick();
            await clock.step();
            // Checked before the tick: a detach resumes the clock, whose own
            // ticks would otherwise read as a broken step.
            ensureAttached('time.step', framesRun);
            const after = clock.tick();
            if (after !== before + 1) {
              throw new SceneActionRefusal(
                'world_tick_mismatch',
                `the world clock read tick ${after} after a step from ${before}; a step is exactly one tick`,
                { expectedTick: before + 1, actualTick: after, framesRun }
              );
            }
            framesRun++;
          });
          return state();
        }),
    },
    {
      id: 'time.setWorldTime',
      label: 'Set world time',
      description: 'Set the world clock to tick t and render one frame.',
      effect: 'write',
      paramSchema: { type: 'object', properties: { t: { type: 'number' } }, required: ['t'] },
      handler: (params) =>
        exclusive('time.setWorldTime', async () => {
          const t = finiteParam(params, 't');
          await clock.setTime(t); // MUTATION-SITE: oracle-set-world-time
          ensureAttached('time.setWorldTime');
          // Awaited: the answer comes after the frame has rendered.
          await runtime.runFrames(1, () => undefined);
          return state();
        }),
    },
    {
      id: 'time.resume',
      label: 'Resume time',
      description: 'Restore the render loop and the world clock the freeze stopped. Idempotent.',
      effect: 'write',
      paramSchema: { type: 'object', additionalProperties: false },
      handler: () =>
        exclusive('time.resume', async () => {
          if (runtime.frozen) {
            // The clock answers first: until it has resumed, the scene stays
            // frozen and says so, and a resume it refuses leaves it frozen,
            // so a retry asks the clock again.
            resuming = true;
            try {
              await clock.resume();
            } catch (error) {
              // A detach skipped its own ask on this one: ask again for it.
              if (detached) unanswered(() => clock.resume());
              throw error;
            } finally {
              resuming = false;
            }
            // A detach while the clock answered has already given the loop
            // back, and the scene may since be another control's to hold.
            ensureAttached('time.resume');
            if (runtime.frozen) restoreLoop();
          }
          return state();
        }),
    },
  ];
  // Nothing waits on a detach to answer it: the loop is restored at once.
  const detach = () => {
    detached = true;
    unanswered(unfreeze);
  };
  return { actions, detach };
}

/** Attach the time control to every scene `sceneId`, mounted now or later. */
export function attachTimeControl(sceneId: string, clock: SceneTimeClock): SceneTimeControl {
  if (!devControlsEnabled()) return timeControlUnavailable('dev_controls_disabled');
  const dispose = registerSceneExtension<SceneRuntime>(sceneId, 'time', (runtime) =>
    timeActions(runtime, clock)
  );
  return { enabled: true, sceneId, dispose };
}
