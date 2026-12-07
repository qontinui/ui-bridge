/**
 * The scene's idle signal (plan `2026-12-06-game-bridge-followups-scene-adapter`
 * D9): what makes `waitAfter` and `GET /control/idle-status` wait for a scene.
 *
 * The signal `scene:<sceneId>` is busy while any of three things holds:
 * - a frame a bridge action asked for has not rendered yet (marked only while
 *   the loop renders by itself; see `SceneRuntime.markPendingFrame`);
 * - the entity set changed within the last quiet window (wall time, so a
 *   registration change settles on a frozen scene too);
 * - the app holds `useSceneBusy(true, reason)`.
 *
 * The bridge only observes: it patches no loader and no loading manager. The
 * app reports its own loading through `useSceneBusy`.
 *
 * It is registered on the registry (`registerIdleSignal`), so every idle
 * detector over that registry follows it through its own view. The runtime
 * owns its life: it is created at mount and disposed at unmount.
 */
import type {
  IdleSignal,
  SignalStatus,
  SignalTransitionCallback,
  SignalWaitOptions,
  UIBridgeRegistry,
} from '@qontinui/ui-bridge';

/**
 * The signal's weight. At 0.8 a busy scene is critical: the composite reads
 * not idle whatever its score. At 0.7, a busy scene beside the default
 * signals would leave the composite idle (2.9 / 3.6 = 0.81 >= 0.7).
 */
export const SCENE_IDLE_WEIGHT = 0.8;

/** How long the entity set must stay unchanged before it reads settled, in ms. */
export const SCENE_QUIET_MS = 100;

/**
 * How often an unrendered pending frame checks whether the page is hidden,
 * in ms. While the page is visible the mark holds until the frame renders,
 * however slow that frame is (D9: busy until the frame after the action has
 * rendered). A hidden page is the exception: browsers commonly throttle or
 * pause `requestAnimationFrame` in a background tab, so the frame may never
 * come, and this critical signal would hold every composite wait to its
 * timeout. A mark still unrendered at a check while
 * `document.visibilityState === 'hidden'` expires, and the status says so
 * (`pendingFrameExpired`), so an expiry is never read as a rendered frame.
 */
export const SCENE_FRAME_CEILING_MS = 1000;

/** True when the page is known to be hidden; false when visible or unknown (no document). */
function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/** The scene signal's status, as `GET /control/idle-status/scene:<sceneId>` serves it. */
export interface SceneIdleStatus extends SignalStatus {
  /** A frame a bridge action asked for has not rendered yet. */
  pendingFrame: boolean;
  /**
   * The last frame a bridge action asked for had not rendered while the page
   * was hidden (a background tab's loop may not tick), so its mark expired
   * unrendered. Cleared by the next frame or the next mark.
   */
  pendingFrameExpired: boolean;
  /** The entity set has not changed within the quiet window. */
  entitySetSettled: boolean;
  /** Each `useSceneBusy(true, reason)` the app holds now. */
  holders: Array<{ reason: string }>;
}

export class SceneIdleSignal implements IdleSignal<SceneIdleStatus> {
  readonly name: string;
  readonly weight = SCENE_IDLE_WEIGHT;
  private pendingFrame = false;
  private pendingFrameExpired = false;
  private frameTimer: ReturnType<typeof setTimeout> | null = null;
  private entitySetChangedAt: number | null = null;
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<SignalTransitionCallback<SceneIdleStatus>>();
  private lastIdle = true;
  private disposed = false;

  constructor(
    sceneId: string,
    /** The reasons the app holds the scene busy, read live. */
    private readonly holds: () => readonly string[],
    /**
     * Whether the loop still renders by itself, read live. A pending frame
     * whose loop the app stopped (R3F `frameloop: 'never'`) is dropped at the
     * next check: no frame will come to clear it.
     */
    private readonly loopRuns: () => boolean = () => true,
    private readonly quietMs: number = SCENE_QUIET_MS,
    private readonly frameCeilingMs: number = SCENE_FRAME_CEILING_MS
  ) {
    this.name = `scene:${sceneId}`;
    this.lastIdle = this.isIdle();
  }

  // ---------------------------------------------------------------- inputs

  /** A bridge action asked for a frame that has not rendered yet. */
  markPendingFrame(): void {
    if (this.disposed) return;
    this.pendingFrame = true;
    this.pendingFrameExpired = false;
    this.scheduleFrameCheck();
    this.changed();
  }

  /**
   * Check the pending frame every ceiling: it is dropped once the loop no
   * longer renders by itself, and expires only while the page is hidden.
   */
  private scheduleFrameCheck(): void {
    if (this.frameTimer) clearTimeout(this.frameTimer);
    this.frameTimer = setTimeout(() => {
      this.frameTimer = null;
      if (!this.pendingFrame || this.disposed) return;
      if (!this.loopRuns()) {
        this.dropPendingFrame();
        return;
      }
      if (!pageHidden()) {
        this.scheduleFrameCheck();
        return;
      }
      this.pendingFrame = false;
      this.pendingFrameExpired = true;
      this.changed();
    }, this.frameCeilingMs);
  }

  /** A frame rendered: any frame an action asked for has now been drawn. */
  frameRendered(): void {
    this.pendingFrameExpired = false;
    if (!this.pendingFrame) return;
    this.pendingFrame = false;
    if (this.frameTimer) clearTimeout(this.frameTimer);
    this.frameTimer = null;
    this.changed();
  }

  /**
   * The loop stopped (a freeze, or the app set `frameloop: 'never'`): a frame
   * asked for and not yet rendered never will be, so the mark is dropped. An
   * earlier expiry's record is kept: no frame has rendered since.
   */
  dropPendingFrame(): void {
    if (this.frameTimer) clearTimeout(this.frameTimer);
    this.frameTimer = null;
    if (!this.pendingFrame) return;
    this.pendingFrame = false;
    this.changed();
  }

  /** The entity set changed: (re)start the quiet window. */
  entitySetChanged(): void {
    if (this.disposed) return;
    this.entitySetChangedAt = Date.now();
    this.scheduleSettle(this.quietMs);
    this.changed();
  }

  /** The app's busy holds changed. */
  holdsChanged(): void {
    this.changed();
  }

  // ---------------------------------------------------------------- reads

  isIdle(): boolean {
    return !this.pendingFrame && this.entitySetSettled() && this.holds().length === 0;
  }

  getStatus(): SceneIdleStatus {
    return {
      idle: this.isIdle(),
      timestamp: Date.now(),
      pendingFrame: this.pendingFrame,
      pendingFrameExpired: this.pendingFrameExpired,
      entitySetSettled: this.entitySetSettled(),
      holders: this.holds().map((reason) => ({ reason })),
    };
  }

  waitForIdle(options?: SignalWaitOptions): Promise<SceneIdleStatus> {
    const timeout = options?.timeout ?? 30000;
    const minStable = options?.minStableMs ?? 0;
    return new Promise<SceneIdleStatus>((resolve, reject) => {
      const startTime = Date.now();
      let stableSince: number | null = null;
      const check = () => {
        // The scene unmounted: no frame will clear its marks, so a wait that
        // began before then ends now instead of polling to its timeout.
        if (this.disposed) {
          return reject(new Error(`${this.name} was disposed (its scene unmounted)`));
        }
        const status = this.getStatus();
        if (status.idle) {
          stableSince ??= Date.now();
          if (Date.now() - stableSince >= minStable) return resolve(status);
        } else {
          stableSince = null;
        }
        if (Date.now() - startTime > timeout) {
          return reject(
            new Error(
              `${this.name} idle timeout after ${timeout}ms: ` +
                `pendingFrame=${status.pendingFrame}, entitySetSettled=${status.entitySetSettled}, ` +
                `holders=${status.holders.map((h) => h.reason).join(', ') || 'none'}`
            )
          );
        }
        setTimeout(check, 50);
      };
      check();
    });
  }

  onTransition(callback: SignalTransitionCallback<SceneIdleStatus>): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  install(): void {
    // Nothing to install: the runtime feeds the inputs above.
  }

  destroy(): void {
    this.disposed = true;
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    if (this.frameTimer) clearTimeout(this.frameTimer);
    this.frameTimer = null;
    this.listeners.clear();
  }

  // ---------------------------------------------------------------- internals

  private entitySetSettled(): boolean {
    return this.entitySetChangedAt === null || Date.now() - this.entitySetChangedAt >= this.quietMs;
  }

  private scheduleSettle(ms: number): void {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => {
      this.quietTimer = null;
      // A timer may fire a millisecond early by the wall clock: wait out the rest.
      if (!this.entitySetSettled() && this.entitySetChangedAt !== null) {
        this.scheduleSettle(Math.max(1, this.entitySetChangedAt + this.quietMs - Date.now()));
        return;
      }
      this.changed();
    }, ms);
  }

  private changed(): void {
    if (this.disposed) return;
    const idle = this.isIdle();
    if (idle === this.lastIdle) return;
    this.lastIdle = idle;
    const status = this.getStatus();
    for (const listener of [...this.listeners]) {
      try {
        listener(idle, status);
      } catch {
        // A listener's error must not break the signal.
      }
    }
  }
}

/** The scene's signal, registered on its registry, and how to take it down. */
export interface SceneIdleAttachment {
  signal: SceneIdleSignal;
  /** Unregister the signal from the registry and dispose of it. Idempotent. */
  dispose(): void;
}

/** What `attachSceneIdle` reads off the runtime. */
export interface SceneIdleHost {
  readonly sceneId: string;
  /** The reasons the app holds the scene busy now. */
  busyReasons(): readonly string[];
  /** Whether the loop renders by itself now (R3F's `frameloop` is not `never`). */
  loopRuns(): boolean;
}

/**
 * Create the scene's idle signal and register it on `registry`, so every idle
 * detector over that registry follows it.
 */
export function attachSceneIdle(
  runtime: SceneIdleHost,
  registry: UIBridgeRegistry
): SceneIdleAttachment {
  const signal = new SceneIdleSignal(
    runtime.sceneId,
    () => runtime.busyReasons(),
    () => runtime.loopRuns()
  );
  const unregister = registry.registerIdleSignal(signal);
  let disposed = false;
  return {
    signal,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unregister();
      signal.destroy();
    },
  };
}
