/**
 * UIBridgeProvider internal initialization helpers.
 *
 * Extracted from UIBridgeProvider so the component itself stays focused on
 * React plumbing (context, effects, memoization). Nothing here depends on
 * React hooks — pure setup routines that the provider calls on first render.
 */

import { enableDevControls } from '../core/dev-controls';
import { isRecording, noteUnavailable } from '../core/instrument-unavailable';
import type { UIBridgeFeatures, UIBridgeConfig, BridgeEventListener } from '../core/types';
import { UIBridgeRegistry, setGlobalRegistry } from '../core/registry';
import { UIBridgeWSClient, createWSClient } from '../core/websocket-client';
import { getGlobalSpecStore } from '../specs/store';
import { createRenderLogManager, RenderLogManager } from '../render-log/snapshot';
import { createMetricsCollector, MetricsCollector } from '../debug/metrics';
import { ElementEventLog } from '../debug/element-event-log';
import { BrowserEventCapture } from '../debug/browser-capture';
import { hasInjectedCapture, retireInjectedCapture } from '../debug/injected-capture';
import { attachErrorSnapshots, type AttachErrorSnapshotsOptions } from '../debug/error-state';
import { recentActionsOf } from '../debug/metrics-source';
import type { BrowserCaptureConfig } from '../debug/browser-capture-types';
import { NavigationTracker } from '../navigation';
import type { NavigationEventData } from '../navigation';
import { ShortcutTracker } from '../shortcuts';
import { ModalDetector } from '../modal';
import { ToastCapture } from '../toast';
import type { ToastEventData } from '../toast';
import { RelationshipTracker } from '../relationships';
import { DragDropDetector } from '../drag-drop';
import { UndoTracker } from '../undo';
import { ChangeObserver } from '../core/change-observer';

/**
 * SDK version string, injected at build time by tsup's `define` and at
 * test time by vitest's `define` (both source from `package.json`'s
 * `version` field). Surfaced on `window.__UI_BRIDGE__.version` so
 * external automation agents can fingerprint which SDK build a runner
 * is consuming without parsing the runner's bundle.
 */
declare const __SDK_VERSION__: string;

/**
 * Bundle of every singleton the provider lazily constructs. Each field is
 * populated once in initializeUIBridge and read by the component through
 * useMemo/useRef afterwards.
 */
export interface UIBridgeInternals {
  registry: UIBridgeRegistry;
  renderLog: RenderLogManager | null;
  metrics: MetricsCollector | null;
  /** `null` when it could not install: the page then has no instrument. */
  browserCapture: BrowserEventCapture | null;
  navigationTracker: NavigationTracker;
  shortcutTracker: ShortcutTracker;
  modalDetector: ModalDetector;
  toastCapture: ToastCapture;
  relationshipTracker: RelationshipTracker;
  dragDropDetector: DragDropDetector;
  undoTracker: UndoTracker;
  changeObserver: ChangeObserver;
  elementEventLog: ElementEventLog | null;
  wsClient: UIBridgeWSClient | null;
  /** Whether what watches the page runs: see {@link stopTrackers}. */
  trackersRunning: boolean;
}

export interface InitializeUIBridgeArgs {
  config: UIBridgeConfig;
  features: UIBridgeFeatures;
  onEvent?: BridgeEventListener;
  browserCaptureConfig?: BrowserCaptureConfig;
}

/**
 * Install the provider's browser capture, or answer `null` where it cannot be
 * installed: a page whose `window.fetch` cannot be replaced, for one. This runs
 * in the provider's first render, so a throw would take the host app down. As in
 * the injected runtime (`injected/bootstrap.ts`), the page then has no
 * instrument and a read of it answers UNKNOWN. The capture has undone what it had
 * patched by then.
 *
 * An injected runtime that reached the page first installed its own capture. It
 * is retired BEFORE this one installs, so one capture wraps the page, but only
 * after a trial has shown that this one can install: otherwise the page would
 * lose the capture it had and get none.
 */
function installBrowserCapture(
  config: BrowserCaptureConfig | undefined,
  errorReads: AttachErrorSnapshotsOptions
): BrowserEventCapture | null {
  try {
    let carriedSnapshots;
    if (hasInjectedCapture()) {
      const trial = new BrowserEventCapture(config);
      trial.install();
      trial.uninstall();
      carriedSnapshots = retireInjectedCapture();
    }
    const capture = new BrowserEventCapture(config);
    // Attached before it installs, so a snapshot is taken of what installing finds.
    attachErrorSnapshots(capture, { ...errorReads, carriedSnapshots });
    capture.install();
    return capture;
  } catch (error) {
    noteUnavailable(
      'the provider could not install its browser capture, so it records no browser events:',
      error
    );
    return null;
  }
}

/**
 * Install the trackers that feed the registry's event bus. The navigation
 * tracker goes last, because it throws on a page that has locked `history`.
 */
function installTrackers({
  registry,
  navigationTracker,
  shortcutTracker,
  toastCapture,
}: Pick<
  UIBridgeInternals,
  'registry' | 'navigationTracker' | 'shortcutTracker' | 'toastCapture'
>): void {
  shortcutTracker.install();

  toastCapture.install((data: ToastEventData) => {
    registry.dispatchEvent(data.action === 'appeared' ? 'toast:appeared' : 'toast:dismissed', data);
  });

  navigationTracker.install((data: NavigationEventData) => {
    registry.dispatchEvent('navigation:change', data);
    if (
      typeof window !== 'undefined' &&
      data.from?.pathname !== data.to?.pathname &&
      data.trigger !== 'initial'
    ) {
      try {
        window.dispatchEvent(
          new CustomEvent('ui-bridge-route-change', {
            detail: {
              from: data.from?.pathname,
              to: data.to?.pathname,
              trigger: data.trigger,
            },
          })
        );
      } catch {
        void 0;
      }
    }
  });
}

/**
 * Build and wire every tracker the provider owns. Mirrors the original
 * one-shot initialization block in UIBridgeProvider so the refactor is a
 * pure move, not a behavior change.
 */
export function initializeUIBridge({
  config,
  features,
  onEvent,
  browserCaptureConfig,
}: InitializeUIBridgeArgs): UIBridgeInternals {
  const elementEventLog = config.elementLog?.enabled
    ? new ElementEventLog(config.elementLog)
    : null;

  const registry = new UIBridgeRegistry({
    verbose: config.verbose,
    onEvent,
    elementEventLog: elementEventLog ?? undefined,
  });
  setGlobalRegistry(registry);

  const renderLog = features.renderLog
    ? createRenderLogManager({
        maxEntries: config.maxLogEntries,
        captureChanges: config.captureChanges,
      })
    : null;

  const metrics = features.debug ? createMetricsCollector() : null;

  // Dev controls are an explicit app opt-in (see core/dev-controls.ts); the
  // provider never turns them off once something in the realm turned them on.
  if (features.devControls === true) enableDevControls('provider-feature');

  // Always-on capture — lightweight and needed for action responses.
  const browserCapture = installBrowserCapture(browserCaptureConfig, {
    getRegistry: () => registry,
    getRecentActions: () => recentActionsOf(metrics?.getHistory()),
  });

  const navigationTracker = new NavigationTracker();
  const shortcutTracker = new ShortcutTracker();
  const toastCapture = new ToastCapture();
  installTrackers({ registry, navigationTracker, shortcutTracker, toastCapture });

  // Modal detector is stateless — no install step.
  const modalDetector = new ModalDetector();

  const relationshipTracker = new RelationshipTracker();
  const dragDropDetector = new DragDropDetector();
  const undoTracker = new UndoTracker();
  const changeObserver = new ChangeObserver({ bufferCapacity: 5000, batchIntervalMs: 16 });

  let wsClient: UIBridgeWSClient | null = null;
  if (config.websocket) {
    const wsPort = config.websocketPort || config.serverPort || 9876;
    // Reuse the same persisted tab id the SSE relay path uses (sessionStorage
    // `__uiBridge_tabId`) so the WS transport resumes its server-side identity
    // across reconnects instead of churning ids.
    let persistedTabId: string | undefined;
    try {
      persistedTabId =
        (typeof sessionStorage !== 'undefined'
          ? sessionStorage.getItem('__uiBridge_tabId')
          : null) ?? undefined;
    } catch {
      /* SSR / privacy mode — fall back to a server-generated id */
    }
    wsClient = createWSClient({
      url: `ws://localhost:${wsPort}`,
      tabId: persistedTabId,
      autoReconnect: true,
      reconnectDelay: 1000,
      maxReconnectAttempts: 10,
      pingInterval: 30000,
    });
  }

  // Wire the seven canonical trackers into the registry so any caller of
  // `createSnapshot{,Async}` gets enriched output without manual glue —
  // including non-React consumers (HTTP control endpoints, the WS server,
  // window.__UI_BRIDGE__ tooling) that never see this provider directly.
  registry.setEnrichers({
    navigationTracker,
    modalDetector,
    toastCapture,
    relationshipTracker,
    dragDropDetector,
    undoTracker,
    shortcutTracker,
  });

  return {
    registry,
    renderLog,
    metrics,
    browserCapture,
    navigationTracker,
    shortcutTracker,
    modalDetector,
    toastCapture,
    relationshipTracker,
    dragDropDetector,
    undoTracker,
    changeObserver,
    elementEventLog,
    wsClient,
    trackersRunning: true,
  };
}

/**
 * Stop what watches the page, which gets its own `fetch`, `console` and `history`
 * back. What was recorded can still be read.
 */
export function stopTrackers(internals: UIBridgeInternals): void {
  internals.trackersRunning = false;
  internals.renderLog?.stop();
  internals.navigationTracker.uninstall();
  internals.toastCapture.uninstall();
  internals.shortcutTracker.uninstall();
  internals.browserCapture?.setOnEvent(null);
  internals.browserCapture?.uninstall();
}

/**
 * Start again what {@link stopTrackers} stopped, and make it the page's again.
 * What the page has locked in the meantime is reported and stays stopped.
 *
 * The render log runs while its feature is on (`logRenders`), which can change
 * while the provider is mounted.
 */
export function startTrackers(internals: UIBridgeInternals, logRenders: boolean): void {
  if (!internals.trackersRunning) {
    internals.trackersRunning = true;
    try {
      internals.browserCapture?.install();
    } catch (error) {
      noteUnavailable('the provider could not start its browser capture again:', error);
    }
    try {
      installTrackers(internals);
    } catch (error) {
      noteUnavailable('the provider could not start all its trackers again:', error);
    }
    exposeProviderOnWindow(internals);
  }
  try {
    if (logRenders) internals.renderLog?.start();
    else internals.renderLog?.stop();
  } catch (error) {
    noteUnavailable('the provider could not start its render log:', error);
  }
}

/**
 * Publish the initialized trackers on `window.__UI_BRIDGE__` so the Chrome
 * extension, diagnostics endpoint, and external tooling can reach them
 * without importing React state.
 */
export function exposeProviderOnWindow(internals: UIBridgeInternals): void {
  if (typeof window === 'undefined') return;

  const w = window as unknown as Record<string, unknown>;
  const root = (w.__UI_BRIDGE__ ??= {}) as Record<string, unknown>;

  // Publish the SDK build version so external agents (e.g. headless
  // automation drivers, the Chrome extension, manual-testing scripts)
  // can tell which SDK build a runner is actually consuming. This lets
  // a test that depends on a 0.3.X feature distinguish "runner is on an
  // older SDK" from "feature is missing". Sourced from package.json at
  // build time via tsup's `define`. See the `__SDK_VERSION__` decl.
  root.version = __SDK_VERSION__;

  root.specs = { getGlobalSpecStore };
  // Expose the provider's registry alongside the other trackers so diagnostic
  // tooling can compare the React-context registry against the module-level
  // singleton without having to thread context through. Used by
  // search-engine's `UI_BRIDGE_DEBUG_FIND` path to fingerprint instance
  // identity (see `__UI_BRIDGE_LAST_FIND_DIAGNOSTIC__.registryTags`).
  root.registry = internals.registry;
  // A provider whose capture does not record leaves the page the one it has: the
  // injected runtime's, or another provider's.
  if (isRecording(internals.browserCapture)) {
    root.browserCapture = internals.browserCapture;
    // Backward-compat alias (same instance supports getSince / getRecent).
    root.consoleCapture = internals.browserCapture;
  }
  root.navigationTracker = internals.navigationTracker;
  root.shortcutTracker = internals.shortcutTracker;
  root.modalDetector = internals.modalDetector;
  root.toastCapture = internals.toastCapture;
  root.relationshipTracker = internals.relationshipTracker;
  root.dragDropDetector = internals.dragDropDetector;
  root.undoTracker = internals.undoTracker;

  // Phase 6 of the UI Bridge Vision Pipeline plan: expose a
  // `mutationOccurred()` signal callers can fire when rendered pixels
  // change via a path the runner can't observe (route changes,
  // app-driven re-renders, animation settle). The runner-side endpoint
  // bumps the vision-cache mutation counter so subsequent
  // `/ui-bridge/vision/capture` calls see fresh pixels.
  // Fire-and-forget — failures are swallowed by the underlying client.
  root.mutationOccurred = async (baseUrl?: string) => {
    const { mutationOccurred } = await import('../vision/mutation');
    return mutationOccurred(baseUrl !== undefined ? { baseUrl } : {});
  };

  publishProviders(internals);
}

/** What {@link exposeProviderOnWindow} publishes to, once a provider has. */
function publishedRoot(): Record<string, unknown> | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as Record<string, unknown>;
  return w.__UI_BRIDGE__ as Record<string, unknown> | undefined;
}

/** Publish the diagnostics provider list: what this provider has mounted. */
export function publishProviders(internals: UIBridgeInternals): void {
  const root = publishedRoot();
  if (!root) return;

  const providers: string[] = ['UIBridgeProvider'];
  if (isRecording(root.browserCapture as BrowserEventCapture | undefined)) {
    providers.push('BrowserCapture');
  }
  if (internals.navigationTracker) providers.push('NavigationTracker');
  if (internals.shortcutTracker) providers.push('ShortcutTracker');
  if (internals.modalDetector) providers.push('ModalDetector');
  if (internals.toastCapture) providers.push('ToastCapture');
  if (internals.relationshipTracker) providers.push('RelationshipTracker');
  if (internals.dragDropDetector) providers.push('DragDropDetector');
  if (internals.undoTracker) providers.push('UndoTracker');
  root.providers = providers;
}

/** Clear the diagnostics provider list on unmount. */
export function clearProvidersOnWindow(): void {
  const root = publishedRoot();
  if (root) root.providers = [];
}
