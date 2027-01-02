/**
 * Composite Idle Detector
 *
 * Aggregates multiple IdleSignal detectors into a unified idle status.
 * Individual signals remain first-class — they can be accessed, queried,
 * and waited on independently through getSignal().
 */

import { isHiddenVisibility } from '../core/element-state';
import type {
  IdleSignal,
  SignalStatus,
  CompositeIdleStatus,
  CompositeWaitOptions,
  CompositeSignalEntry,
  SelectiveWaitOptions,
  WaitTarget,
  CompositeIdleConfig,
  IdleSignalSource,
  SignalTransitionCallback,
  SignalWaitOptions,
  DetectedLoadingIndicator,
  LoadingIndicatorSignalStatus,
  NetworkSignalStatus,
} from './types';
import { NetworkIdleDetector, describePendingRequest } from './network-idle';
import { DOMSettlingDetector } from './dom-settling';
import { LoadingIndicatorDetector, describeIndicator } from './loading-indicators';
import { FormMutationDetector } from './form-mutation';

/** The signal whose `aria-busy` entries are the page's own statement that it is busy. */
const LOADING_SIGNAL = 'loading-indicators';
/** How old the indicator scan may be when a stated busy decides. */
const INDICATOR_SCAN_MAX_AGE_MS = 100;
/** How many requests or busy elements a timeout text names. */
const MAX_NAMED_REASONS = 10;

/** The elements the page itself marks busy (`aria-busy="true"`, rendered). */
function statedBusy(status: SignalStatus): DetectedLoadingIndicator[] {
  const { indicators } = status as Partial<LoadingIndicatorSignalStatus>;
  return Array.isArray(indicators) ? indicators.filter((i) => i.type === 'aria-busy') : [];
}

/** What a busy signal waits for, in words; `null` where its name says it all. */
function busyReason(name: string, status: SignalStatus): string | null {
  const { pendingRequests } = status as Partial<NetworkSignalStatus>;
  const reasons = Array.isArray(pendingRequests)
    ? pendingRequests.map(describePendingRequest)
    : statedBusy(status).map(describeIndicator);
  if (reasons.length === 0) return null;
  const more = reasons.length - MAX_NAMED_REASONS;
  const named = reasons.slice(0, MAX_NAMED_REASONS).join(', ');
  return `${name}: ${named}${more > 0 ? ` and ${more} more` : ''}`;
}

/** ` Waiting for: …` for a timeout text, or nothing. */
function busyReasons(busy: ReadonlyArray<readonly [string, SignalStatus]>): string {
  const reasons = busy.map(([name, status]) => busyReason(name, status)).filter(Boolean);
  return reasons.length > 0 ? ` Waiting for: ${reasons.join('; ')}.` : '';
}

export type CompositeTransitionCallback = (status: CompositeIdleStatus) => void;

/**
 * One detector's view of a signal registered on a registry. A detector owns
 * the signals it holds (`removeSignal` and `destroy` destroy them), but a
 * registered signal is the registrant's and may be shared by several
 * detectors. So each detector holds this view instead: installing it does
 * nothing, and destroying it drops only the transition listeners subscribed
 * through it, leaving the signal and every other detector's view untouched.
 */
class RegisteredSignalView implements IdleSignal {
  readonly name: string;
  private readonly unsubscribes = new Set<() => void>();

  constructor(private readonly signal: IdleSignal) {
    this.name = signal.name;
  }

  get weight(): number {
    return this.signal.weight;
  }

  isIdle(): boolean {
    return this.signal.isIdle();
  }

  getStatus(): SignalStatus {
    return this.signal.getStatus();
  }

  waitForIdle(options?: SignalWaitOptions): Promise<SignalStatus> {
    return this.signal.waitForIdle(options);
  }

  onTransition(callback: SignalTransitionCallback): () => void {
    const off = this.signal.onTransition(callback);
    const unsubscribe = () => {
      if (!this.unsubscribes.delete(unsubscribe)) return;
      off();
    };
    this.unsubscribes.add(unsubscribe);
    return unsubscribe;
  }

  install(): void {
    // The registrant installed the signal; a view installs nothing.
  }

  destroy(): void {
    for (const unsubscribe of [...this.unsubscribes]) unsubscribe();
  }
}

export class CompositeIdleDetector {
  private signals = new Map<string, IdleSignal>();
  private listeners: CompositeTransitionCallback[] = [];
  private lastIdle: boolean | null = null;
  private minIdleScore: number;
  /** Detachments from the registries `attachRegistrySignals` attached to. */
  private registryDetachments = new Set<() => void>();
  /** Set first thing in {@link destroy}; see {@link isDestroyed}. */
  private destroyed = false;
  /**
   * One rejector per pending wait (`waitForIdle`, `waitFor`, `waitForSignal`).
   * {@link destroy} calls each, so a wait ends inside the teardown rather
   * than at a later poll; a wait removes its own entry when it settles.
   */
  private pendingWaitRejectors = new Set<(error: Error) => void>();

  constructor(config?: { minIdleScore?: number }) {
    this.minIdleScore = config?.minIdleScore ?? 0.7;
  }

  /**
   * Create a composite detector with default signals from config.
   */
  static create(config: CompositeIdleConfig = {}): CompositeIdleDetector {
    const detector = new CompositeIdleDetector({ minIdleScore: config.minIdleScore });

    let network: NetworkIdleDetector | undefined;
    if (config.network?.enabled !== false) {
      network = new NetworkIdleDetector({
        weight: config.network?.weight ?? 0.9,
        debounceMs: config.network?.debounceMs,
        ignorePatterns: config.network?.ignorePatterns,
        trackXHR: config.network?.trackXHR,
        tracker: config.network?.tracker,
      });
      detector.addSignal(network);
    }

    if (config.dom?.enabled !== false) {
      const dom = new DOMSettlingDetector({
        weight: config.dom?.weight ?? 0.8,
        settleMs: config.dom?.settleMs,
        root: config.dom?.root,
      });
      detector.addSignal(dom);
      // A body that arrives while the page's text grows is an answer being
      // written; one that arrives in silence is given up sooner.
      if (network) {
        const answering = network;
        dom.onTextChange = () => answering.progressed();
        answering.watchProgress();
      }
    }

    if (config.loadingIndicators?.enabled !== false) {
      detector.addSignal(
        new LoadingIndicatorDetector({
          weight: config.loadingIndicators?.weight ?? 0.7,
          additionalSelectors: config.loadingIndicators?.additionalSelectors,
          checkAnimations: config.loadingIndicators?.checkAnimations,
          checkCursor: config.loadingIndicators?.checkCursor,
        })
      );
    }

    if (config.formMutation?.enabled !== false) {
      detector.addSignal(
        new FormMutationDetector({
          weight: config.formMutation?.weight ?? 0.5,
          settleMs: config.formMutation?.settleMs,
        })
      );
    }

    return detector;
  }

  /**
   * Add a signal to the composite. Installs it and subscribes to transitions.
   */
  addSignal(signal: IdleSignal): void {
    this.signals.set(signal.name, signal);
    signal.install();
    signal.onTransition(() => this.evaluate());
  }

  /**
   * Follow `registry`'s registered idle signals (`registerIdleSignal`): each
   * one registered now or later is added to this detector as a per-detector
   * view, and removed when its registration goes. Returns the detachment,
   * which removes every view it added; `destroy` detaches as well.
   *
   * A registered signal whose name this detector already holds otherwise
   * (say, a built-in `network`) is not added: the detector's own wins, and
   * the registered one stays out for this attachment even if the detector's
   * own is removed later.
   */
  attachRegistrySignals(registry: IdleSignalSource): () => void {
    const views = new Map<IdleSignal, RegisteredSignalView>();
    const add = (signal: IdleSignal) => {
      if (views.has(signal) || this.signals.has(signal.name)) return;
      const view = new RegisteredSignalView(signal);
      views.set(signal, view);
      this.addSignal(view);
      this.evaluate();
    };
    const remove = (signal: IdleSignal) => {
      const view = views.get(signal);
      if (!view) return;
      views.delete(signal);
      // removeSignal destroys the view; a view whose slot a direct addSignal
      // took over is destroyed here, so its subscription does not outlive it.
      if (this.signals.get(view.name) === view) this.removeSignal(view.name);
      else view.destroy();
      this.evaluate();
    };
    const unsubscribe = registry.onIdleSignalsChanged((event) => {
      if (event.type === 'registered') add(event.signal);
      else remove(event.signal);
    });
    for (const signal of registry.getIdleSignals()) add(signal);
    const detach = () => {
      if (!this.registryDetachments.delete(detach)) return;
      unsubscribe();
      for (const signal of [...views.keys()]) remove(signal);
    };
    this.registryDetachments.add(detach);
    return detach;
  }

  /**
   * Remove a signal by name. Destroys it.
   */
  removeSignal(name: string): boolean {
    const signal = this.signals.get(name);
    if (!signal) return false;
    signal.destroy();
    this.signals.delete(name);
    return true;
  }

  /**
   * Get an individual signal by name for direct access.
   */
  getSignal<T extends IdleSignal = IdleSignal>(name: string): T | undefined {
    return this.signals.get(name) as T | undefined;
  }

  /**
   * List all registered signal names.
   */
  getSignalNames(): string[] {
    return Array.from(this.signals.keys());
  }

  /**
   * Whether the composite considers the app idle.
   */
  isIdle(): boolean {
    return this.getStatus().idle;
  }

  /**
   * Get full composite status including per-signal breakdown.
   *
   * A visible `aria-busy="true"` (or one on an element still empty) is the page
   * saying that it is not ready, so it alone makes the page not idle, whatever
   * the score. The other loading indicators are guesses from names and styles,
   * and only lower the score. Excluding `loading-indicators` turns both off.
   */
  getStatus(exclude?: string[]): CompositeIdleStatus {
    const signalEntries: Record<string, CompositeSignalEntry> = {};
    const excludeSet = new Set(exclude ?? []);

    const loading = excludeSet.has(LOADING_SIGNAL) ? undefined : this.signals.get(LOADING_SIGNAL);
    if (loading instanceof LoadingIndicatorDetector) loading.refresh(INDICATOR_SCAN_MAX_AGE_MS);

    let totalWeight = 0;
    let idleWeight = 0;
    let allCriticalIdle = true;

    for (const [name, signal] of this.signals) {
      if (excludeSet.has(name)) continue;

      const idle = signal.isIdle();
      const status = signal.getStatus();

      signalEntries[name] = {
        name,
        idle,
        weight: signal.weight,
        status,
      };

      totalWeight += signal.weight;
      if (idle) idleWeight += signal.weight;

      // Critical = weight >= 0.8
      if (signal.weight >= 0.8 && !idle) {
        allCriticalIdle = false;
      }
    }

    const idleScore = totalWeight > 0 ? idleWeight / totalWeight : 1;
    const loadingStatus = signalEntries[LOADING_SIGNAL]?.status;
    const saysBusy = loadingStatus !== undefined && statedBusy(loadingStatus).length > 0;

    return {
      idle: allCriticalIdle && !saysBusy && idleScore >= this.minIdleScore,
      idleScore,
      signals: signalEntries,
      timestamp: Date.now(),
    };
  }

  /**
   * Get the status of a single signal by name.
   */
  getSignalStatus(name: string): SignalStatus | undefined {
    return this.signals.get(name)?.getStatus();
  }

  /**
   * Wait for the composite to become idle.
   */
  async waitForIdle(options?: CompositeWaitOptions): Promise<CompositeIdleStatus> {
    const timeout = options?.timeout ?? 30000;
    const minStable = options?.minStableMs ?? 500;
    const exclude = options?.exclude;

    return new Promise<CompositeIdleStatus>((outerResolve, outerReject) => {
      const startTime = Date.now();
      let stableSince: number | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const { resolve, reject } = this.registerPendingWait(outerResolve, outerReject, () =>
        clearTimeout(timer)
      );

      const check = () => {
        timer = undefined;
        // A destroyed detector has no signals, and an empty set scores idle:
        // without this a torn-down wait would read as settled. `destroy()`
        // rejects a wait pending when it runs; this covers one begun after.
        if (this.destroyed) return reject(destroyedWaitError());
        const status = this.getStatus(exclude);

        if (status.idle) {
          if (!stableSince) stableSince = Date.now();
          if (Date.now() - stableSince >= minStable) {
            return resolve(status);
          }
        } else {
          stableSince = null;
        }

        if (Date.now() - startTime > timeout) {
          // Include which signals are still busy in the error
          const busy = Object.values(status.signals).filter((s) => !s.idle);
          const busySignals = busy.map((s) => s.name);
          return reject(
            new Error(
              `Idle timeout after ${timeout}ms. ` +
                `Busy signals: ${busySignals.join(', ') || 'none'}. ` +
                `Score: ${status.idleScore.toFixed(2)}.` +
                busyReasons(busy.map((s) => [s.name, s.status] as const))
            )
          );
        }

        timer = setTimeout(guardedCheck, 50);
      };

      // A throwing check (a signal's getStatus, an invalid indicator selector)
      // ends the wait through the settle-once reject, so its rejector is
      // removed and its timer cleared, on the first tick and on any later one.
      function guardedCheck(): void {
        try {
          check();
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }

      guardedCheck();
    });
  }

  /**
   * Wait for a specific subset of signals to become idle.
   * Targets can be signal names or { indicator: '.selector' } for specific loading indicators.
   */
  async waitFor(
    targets: WaitTarget[],
    options?: SelectiveWaitOptions
  ): Promise<Record<string, SignalStatus>> {
    const timeout = options?.timeout ?? 30000;
    const minStable = options?.minStableMs ?? 0;

    return new Promise<Record<string, SignalStatus>>((outerResolve, outerReject) => {
      const startTime = Date.now();
      let stableSince: number | null = null;
      let firstCheck = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const { resolve, reject } = this.registerPendingWait(outerResolve, outerReject, () =>
        clearTimeout(timer)
      );

      const check = () => {
        timer = undefined;
        // As in `waitForIdle`: a destroyed detector's missing names would be
        // skipped, and the wait would read as settled.
        if (this.destroyed) return reject(destroyedWaitError());
        let allIdle = true;
        const results: Record<string, SignalStatus> = {};

        for (const target of targets) {
          if (typeof target === 'string') {
            // Signal name
            const signal = this.signals.get(target);
            if (signal) {
              const status = signal.getStatus();
              results[target] = status;
              if (!status.idle) allIdle = false;
            } else if (firstCheck && !options?.dropUnregistered) {
              // A name unknown from the start would read as idle. One
              // unregistered while the wait runs is no longer counted.
              return reject(this.unknownSignalError(target));
            }
          } else {
            // Specific loading indicator selector
            const el = document.querySelector(target.indicator);
            const present = el !== null && this.isElementVisible(el as HTMLElement);
            const key = `indicator:${target.indicator}`;
            results[key] = { idle: !present, timestamp: Date.now() };
            if (present) allIdle = false;
          }
        }

        firstCheck = false;

        if (allIdle) {
          if (!stableSince) stableSince = Date.now();
          if (Date.now() - stableSince >= minStable) {
            return resolve(results);
          }
        } else {
          stableSince = null;
        }

        if (Date.now() - startTime > timeout) {
          const busy = Object.entries(results).filter(([, s]) => !s.idle);
          return reject(
            new Error(
              `Selective wait timeout after ${timeout}ms. ` +
                `Still busy: ${busy.map(([k]) => k).join(', ')}.${busyReasons(busy)}`
            )
          );
        }

        timer = setTimeout(guardedCheck, 50);
      };

      // A throwing check (a signal's getStatus, an invalid indicator selector)
      // ends the wait through the settle-once reject, so its rejector is
      // removed and its timer cleared, on the first tick and on any later one.
      function guardedCheck(): void {
        try {
          check();
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }

      guardedCheck();
    });
  }

  private unknownSignalError(name: string): Error {
    return new Error(`Signal not found: ${name}. Available: ${this.getSignalNames().join(', ')}`);
  }

  /**
   * Wait for a single signal by name.
   */
  async waitForSignal(
    name: string,
    options?: { timeout?: number; minStableMs?: number }
  ): Promise<SignalStatus> {
    if (this.destroyed) throw destroyedWaitError();
    const signal = this.signals.get(name);
    if (!signal) throw this.unknownSignalError(name);
    return this.untilDestroyed(signal.waitForIdle(options));
  }

  /**
   * Whether {@link destroy} has been called. A wait pending on this detector
   * (`waitForIdle`, `waitFor`, `waitForSignal`) is rejected by `destroy()`
   * itself, after this already reads true, so a caller can tell a wait ended
   * by the teardown from one that settled or timed out.
   */
  isDestroyed(): boolean {
    return this.destroyed;
  }

  /**
   * Subscribe to composite idle/busy transitions.
   */
  onTransition(callback: CompositeTransitionCallback): () => void {
    this.listeners.push(callback);
    return () => {
      const idx = this.listeners.indexOf(callback);
      if (idx >= 0) this.listeners.splice(idx, 1);
    };
  }

  /**
   * Install all signals. Called automatically by addSignal, but can be
   * called explicitly if signals were added without install.
   */
  installAll(): void {
    for (const signal of this.signals.values()) {
      signal.install();
    }
  }

  /**
   * Clean up all signals.
   */
  destroy(): void {
    // Marked first, so a wait polling during the teardown below already sees it,
    // and a wait rejected below reads `isDestroyed()` true.
    this.destroyed = true;
    // Every wait still pending ends here, not at a later poll. Each rejector
    // clears its wait's own timer, so no timer of the detector's own outlives
    // it. A `waitForSignal`'s inner wait runs on the signal, which may keep
    // its own timer until that wait's own timeout. A wait that already
    // settled removed its entry, so it stays settled.
    const rejectors = [...this.pendingWaitRejectors];
    this.pendingWaitRejectors.clear();
    for (const rejectPending of rejectors) rejectPending(destroyedWaitError());
    // Listeners first: the detachments below re-evaluate, and a detector
    // being destroyed announces no transition.
    this.listeners = [];
    for (const detach of [...this.registryDetachments]) detach();
    for (const signal of this.signals.values()) {
      signal.destroy();
    }
    this.signals.clear();
    this.listeners = [];
    this.lastIdle = null;
  }

  // ==========================================================================
  // Private
  // ==========================================================================

  /**
   * Settle-once `resolve` / `reject` for a wait, with a rejector registered
   * for {@link destroy} that runs `cleanup` and rejects. Settling either way
   * removes the rejector and runs `cleanup`, so a settled wait leaves no entry.
   */
  private registerPendingWait<T>(
    resolve: (value: T) => void,
    reject: (error: Error) => void,
    cleanup: () => void
  ): { resolve: (value: T) => void; reject: (error: Error) => void } {
    let done = false;
    const finish = (): boolean => {
      if (done) return false;
      done = true;
      this.pendingWaitRejectors.delete(rejectPending);
      cleanup();
      return true;
    };
    const rejectPending = (error: Error) => {
      if (finish()) reject(error);
    };
    this.pendingWaitRejectors.add(rejectPending);
    return {
      resolve: (value) => {
        if (finish()) resolve(value);
      },
      reject: rejectPending,
    };
  }

  /**
   * `wait`, or a rejection by {@link destroy} if it runs first. A single-signal
   * wait runs on the signal itself, which does not know the detector it was
   * reached through was destroyed, so `destroy()` ends it as it runs. This
   * holds no timer of its own; the signal's inner wait is not aborted, and any
   * timer it keeps (a polling signal's) ends with that wait's own timeout.
   */
  private untilDestroyed<T>(wait: Promise<T>): Promise<T> {
    return new Promise<T>((outerResolve, outerReject) => {
      const { resolve, reject } = this.registerPendingWait(outerResolve, outerReject, () => {});
      wait.then(resolve, (err: unknown) =>
        reject(err instanceof Error ? err : new Error(String(err)))
      );
    });
  }

  private evaluate(): void {
    const status = this.getStatus();
    if (this.lastIdle !== status.idle) {
      this.lastIdle = status.idle;
      for (const listener of this.listeners) {
        try {
          listener(status);
        } catch {
          // Don't let listener errors break the detector
        }
      }
    }
  }

  private isElementVisible(el: HTMLElement): boolean {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && !isHiddenVisibility(style.visibility);
  }
}

/** The rejection of a wait whose detector was destroyed while it ran. */
function destroyedWaitError(): Error {
  return new Error('The idle detector was destroyed while the wait ran.');
}
