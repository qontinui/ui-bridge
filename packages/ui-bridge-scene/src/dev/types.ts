import type { SceneWorldClock } from '../types';

/**
 * A world clock the time control can drive: the read side `<SceneBridge>`
 * reports, plus the four controls the time actions call.
 */
export interface SceneTimeClock extends SceneWorldClock {
  /** Stop the clock's own progression. */
  freeze(): void;
  /** Restart the clock's own progression. */
  resume(): void;
  /** Advance the world by exactly one tick. */
  step(): void;
  /** Set the world to tick `t`. */
  setTime(t: number): void;
}

/** What `enableSceneTimeControl` answers. */
export type SceneTimeControl =
  | {
      enabled: true;
      sceneId: string;
      /** Remove the time actions (resuming the scene first if it is frozen). */
      dispose(): void;
    }
  | {
      enabled: false;
      code: 'capability_unavailable_in_build';
      reason: 'dev_controls_disabled' | 'production_build';
      error: string;
    };
