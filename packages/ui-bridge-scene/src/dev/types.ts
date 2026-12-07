import type { SceneWorldClock } from '../types';

/**
 * A world clock the time control can drive: the read side `<SceneBridge>`
 * reports, plus the four controls the time actions call.
 *
 * Each control may return a promise, so a clock hosted elsewhere (a worker
 * kernel behind a main-thread proxy) can answer when it has acted; a
 * synchronous clock still conforms. The time actions await every call. The
 * read side stays synchronous: a proxy serves its last acknowledged tick.
 */
export interface SceneTimeClock extends SceneWorldClock {
  /** Stop the clock's own progression. */
  freeze(): void | Promise<void>;
  /** Restart the clock's own progression. */
  resume(): void | Promise<void>;
  /**
   * Advance the world by exactly one tick: once it has answered, `tick()`
   * must read one more than before, or `time.step` is refused
   * `world_tick_mismatch`.
   */
  step(): void | Promise<void>;
  /** Set the world to tick `t`. */
  setTime(t: number): void | Promise<void>;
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
