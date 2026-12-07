/**
 * The idle-signal contract, in a leaf module.
 *
 * It imports nothing, so a module that only needs the contract (the registry,
 * which the native build type-checks) does not pull `../network/tracker` and
 * the DOM-only code behind it into that program. `./types` re-exports all of it.
 */

// ============================================================================
// Signal Interface
// ============================================================================

/**
 * Base interface for all idle signals.
 *
 * Each signal is independently usable — it can be queried, waited on,
 * and subscribed to without going through the composite detector.
 */
export interface IdleSignal<TStatus extends SignalStatus = SignalStatus> {
  /** Unique signal name, used as API path segment and event prefix */
  readonly name: string;

  /** Whether this signal currently considers the app idle */
  isIdle(): boolean;

  /** Signal-specific detailed status */
  getStatus(): TStatus;

  /** Wait for this specific signal to become idle */
  waitForIdle(options?: SignalWaitOptions): Promise<TStatus>;

  /** Subscribe to idle/busy transitions on this signal */
  onTransition(callback: SignalTransitionCallback<TStatus>): () => void;

  /** Weight when used in composite (0-1). Higher = more important. */
  readonly weight: number;

  /** Install interceptors/observers. Called once during setup. */
  install(): void;

  /** Clean up interceptors/observers. */
  destroy(): void;
}

/** A registration change on a registry's idle signals (`UIBridgeRegistry.registerIdleSignal`). */
export interface IdleSignalRegistryEvent {
  type: 'registered' | 'unregistered';
  signal: IdleSignal;
}

export type IdleSignalRegistryListener = (event: IdleSignalRegistryEvent) => void;

/**
 * What `CompositeIdleDetector.attachRegistrySignals` reads: the registered
 * signals now, and their registrations from here on. `UIBridgeRegistry`
 * implements it.
 */
export interface IdleSignalSource {
  getIdleSignals(): readonly IdleSignal[];
  onIdleSignalsChanged(listener: IdleSignalRegistryListener): () => void;
}

export type SignalTransitionCallback<TStatus extends SignalStatus = SignalStatus> = (
  idle: boolean,
  status: TStatus
) => void;

export interface SignalWaitOptions {
  /** Maximum time to wait in ms (default: 30000) */
  timeout?: number;
  /** Minimum time the signal must remain idle before resolving (default: 0) */
  minStableMs?: number;
}

/** Base status that all signals include */
export interface SignalStatus {
  idle: boolean;
  timestamp: number;
}
