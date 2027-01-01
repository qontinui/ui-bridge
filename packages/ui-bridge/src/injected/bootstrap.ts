/**
 * Injected runtime bootstrap — the entry point built to a single IIFE
 * (`dist/injected/bundle.global.js`) that a driver injects via
 * `BrowserContext.addInitScript` before the target page's first paint.
 *
 * It composes ONLY existing engines (plan §3.2):
 *   1. `new UIBridgeRegistry()` (standalone, React-free) installed as the
 *      global registry so the relay dispatcher reads from it. It carries an
 *      `ElementEventLog` at the `info` level, so `getElementHistory` answers
 *      the element's actions in exec mode: every `executeElementAction`
 *      (batch steps included) emits `action:started` and `action:completed` /
 *      `action:failed` on this registry (`../core/element-action-events.ts`).
 *      Registration events are `debug` and are not kept.
 *   2. `observeAndSeed` — populate + keep it live from the bare DOM via the
 *      `dom-fallback` substrate (no app cooperation).
 *   3. `window.__uiBridgeInjected.execute = (a, p) => executeCommand(a, p, bridge)`
 *      — the same dispatcher embedded apps use.
 *   4. A `BrowserEventCapture` in the realm's `browserCapture` slot when no
 *      provider put one there, so console reads observe from injection onward,
 *      carrying the error snapshot and session state the error reads answer from.
 *      And, unless `metrics: false`, a `MetricsCollector` on the runtime's own
 *      registry for the action history and metrics reads. The relay's network
 *      tracker starts at injection too, so an idle wait knows the requests the
 *      page sent before the first command.
 *   5. (Relay variant) `startRelayClient(...)` when the driver injected a
 *      `window.__uiBridgeInjectedConfig.uiBridgeBase`.
 *
 * On a page with its own `UIBridgeProvider`, the provider replaces 1's global
 * registry with its own, empty at first, and every command then reads that one.
 * `settled` and `elementCount` follow: they describe the registry commands read.
 *
 * `dispose()` undoes 1, 2, 4 and 5 (each only while it is still this
 * runtime's), so a runtime can be removed from a page it should not stay on.
 *
 * Init-scripts run at document_start — before `<body>` exists — so seeding is
 * deferred to DOM-ready. `execute` is wired immediately; `ready` flips true
 * once the registry is populated; `settled` flips true once the DOM goes quiet
 * after content appears (the signal a driver should gate its first snapshot on,
 * since on a client-rendered SPA the registry is empty at `ready`).
 */

import {
  UIBridgeRegistry,
  observeGlobalRegistry,
  resetGlobalRegistryIfOwnedBy,
  setGlobalRegistry,
} from '../core/registry';
import { ElementEventLog } from '../debug/element-event-log';
import { enableDevControls } from '../core/dev-controls';
import { executeCommand, startRelayNetworkTracking } from '../react/commandHandlers';
import { BrowserEventCapture } from '../debug/browser-capture';
import { publishInjectedCapture, retireInjectedCapture } from '../debug/injected-capture';
import { attachErrorSnapshots, errorStateOf } from '../debug/error-state';
import { MetricsCollector } from '../debug/metrics';
import { recentActionsOf } from '../debug/metrics-source';
import { startRelayClient, type RelayClientHandle } from '../relay/relay-client';
import { isRelayOwnTraffic, registerRelayTrafficBase } from '../relay/relay-traffic';
import { observeAndSeed, type SeedObserver } from './seed-registry';
import { createSettleTracker } from './settle';
import { bridgeAccessOver } from './bridge-access';
import type { InjectedRuntimeApi } from './types';

declare const __SDK_VERSION__: string;

/**
 * The SDK's own console diagnostics: the relay client's `[UIBridge] …` errors
 * and the registry / change-tracker / executor `[ui-bridge] …` warnings. Not
 * the page's, so the injected capture does not record them. Case-sensitive.
 */
const SDK_DIAGNOSTIC_PREFIXES = ['[UIBridge]', '[ui-bridge]'] as const;

function isSdkDiagnostic(args: unknown[]): boolean {
  const first = args[0];
  return typeof first === 'string' && SDK_DIAGNOSTIC_PREFIXES.some((p) => first.startsWith(p));
}

(function bootstrapInjectedRuntime() {
  // Idempotent: a re-injection (e.g. SPA soft-nav re-running init scripts)
  // must not clobber a live runtime or double-register the global registry.
  if (typeof window === 'undefined') return;
  if (window.__uiBridgeInjected) return;

  // The injected runtime only ever runs in a browser a DRIVER launched
  // (inject-cli, the headless/headed transports): no app ships it and no page
  // owner serves it. So the page-altering dev controls (the media override,
  // text visibility) are on here — this is the path a design loop drives them through.
  enableDevControls('injected-runtime');

  // A driver-launched runtime exists to be inspected: keep the per-element
  // event log at the `info` level — the element actions the dispatcher emits
  // (`action:started` / `action:completed` / `action:failed`) — so
  // `getElementHistory` answers what was done to an element.
  const registry = new UIBridgeRegistry({
    elementEventLog: new ElementEventLog({ defaultLogLevel: 'info' }),
  });
  // Install as the global so `executeCommand` (which reads
  // `getGlobalRegistry()` for elements/components/workflows) sees our
  // DOM-seeded elements.
  setGlobalRegistry(registry);

  const cfg = window.__uiBridgeInjectedConfig;

  // Action history and metrics, on unless the driver turned them off
  // (`InjectedRuntimeConfig.metrics`), fed from this runtime's own registry.
  const metrics = cfg?.metrics === false ? undefined : new MetricsCollector();
  const unsubscribeMetrics = metrics
    ? (['action:completed', 'action:failed'] as const).map((type) =>
        registry.on(type, (event) => metrics.recordEvent(event))
      )
    : [];
  const bridge = bridgeAccessOver(registry, metrics);

  // The React provider installs a BrowserEventCapture and publishes it as
  // `window.__UI_BRIDGE__.browserCapture`; a page without the provider had no
  // console instrument, so `getConsoleErrors` had nothing to read. Install the
  // same capture class (the provider's default config, plus the SDK-traffic
  // filters below) only into an EMPTY slot — a provider's capture is never replaced. Installed now, at
  // document_start, rather than at DOM-ready, so it observes from injection
  // onward (and before the relay client starts).
  const realm = ((window as unknown as Record<string, unknown>).__UI_BRIDGE__ ??= {}) as Record<
    string,
    unknown
  >;
  // The requests the page sends from here on, for the idle waits. Under the
  // capture, so retiring that one does not disturb this. It never throws: on a
  // page whose requests cannot be watched there is nothing to start.
  if (typeof cfg?.uiBridgeBase === 'string') registerRelayTrafficBase(cfg.uiBridgeBase);
  const stopNetworkTracking = startRelayNetworkTracking();

  // The capture this runtime installed, for `dispose` to retire.
  let ownCapture: BrowserEventCapture | null = null;
  if (!realm.browserCapture) {
    // The SDK's own traffic is not the page's: the relay client's result POSTs
    // and heartbeats go to `uiBridgeBase` (often `127.0.0.1:9876`, which the
    // capture's default ignore list does not name), so a refused heartbeat
    // must not read as a page network error; and its diagnostics are
    // `[UIBridge]`- / `[ui-bridge]`-prefixed console calls. The base was
    // registered above (the relay client registers it again, idempotently) so
    // the exact endpoint predicate holds from the capture's first request.
    const capture = new BrowserEventCapture({
      networkOptions: { ignore: isRelayOwnTraffic }, // on top of the default patterns
      consoleIgnore: isSdkDiagnostic,
    });
    // A capture that fails to install (it rolls back its own patches) must not
    // stop the runtime reaching ready: the page then simply has no instrument,
    // and console reads answer UNKNOWN as on a page with nothing installed.
    const detach = attachErrorSnapshots(capture, {
      getRegistry: () => registry,
      getRecentActions: () => recentActionsOf(bridge.getActionHistory()),
    });
    let installed = false;
    try {
      capture.install();
      installed = true;
    } catch {
      /* no instrument on this page */
      detach();
    }
    if (installed) {
      ownCapture = capture;
      realm.browserCapture = capture;
      // A provider that mounts later retires this capture before installing its
      // own (`retireInjectedCapture`), so the page is never wrapped twice.
      publishInjectedCapture(capture);
      // Backward-compat alias, as the provider publishes it.
      realm.consoleCapture ??= capture;
    }
  }

  const settle = createSettleTracker({
    quietMs: typeof cfg?.settleQuietMs === 'number' ? cfg.settleQuietMs : 500,
    timeoutMs: typeof cfg?.settleTimeoutMs === 'number' ? cfg.settleTimeoutMs : 10_000,
  });

  // Optional expected-selector gate: when set, a seed pass only counts as
  // "satisfied" (arming the quiet countdown) once an element matching the
  // selector exists in the DOM. This stops settle from firing early on unrelated
  // chrome that paints before a lazily-mounted target control (e.g. a login
  // widget). A malformed selector is treated as "no gate" rather than throwing.
  const expectSelector =
    typeof cfg?.expectSelector === 'string' && cfg.expectSelector.length > 0
      ? cfg.expectSelector
      : null;
  const expectMatches = (): boolean => {
    if (!expectSelector) return true; // no gate → "content present" governs via count
    try {
      return document.querySelector(expectSelector) !== null;
    } catch {
      return true; // invalid selector: don't wedge the runtime, fall back to count
    }
  };

  const expectPageRegistry = cfg?.expectPageRegistry === true;

  let disposed = false;
  let started = false;

  // The page's own registry, once it has replaced this runtime's as the global
  // one. Commands read the global registry, so settling is judged on it.
  let pageRegistry: UIBridgeRegistry | null = null;
  let unfollowPage: (() => void) | null = null;
  const noteRegistry = (): void => {
    // Before `start()` nothing is timed; its first seed pass reports.
    if (!started) return;
    const elements = (pageRegistry ?? registry).getAllElements();
    // Content rows do not count, as in `observeAndSeed`'s `onSeed`.
    const elementCount = elements.filter((e) => e.category !== 'content').length;
    const met = expectSelector ? expectMatches() : elementCount > 0;
    // A selector is matched against the DOM, so it cannot speak for a page
    // registry that holds nothing yet.
    const populated = pageRegistry ? elements.length > 0 : !expectPageRegistry;
    settle.noteSeed(elementCount, met && populated);
  };
  // A mount registers its elements one event each: count them once.
  let noteQueued = false;
  const queueNote = (): void => {
    if (noteQueued) return;
    noteQueued = true;
    queueMicrotask(() => {
      noteQueued = false;
      if (!disposed) noteRegistry();
    });
  };
  const stopObservingGlobal = observeGlobalRegistry((next) => {
    // A cleared slot holds no registry to follow; whatever fills it is.
    if (!next) return;
    unfollowPage?.();
    unfollowPage = null;
    pageRegistry = next === registry ? null : next;
    settle.restart();
    if (pageRegistry) {
      const unsubscribe = [
        pageRegistry.on('element:registered', queueNote),
        pageRegistry.on('element:unregistered', queueNote),
      ];
      unfollowPage = () => unsubscribe.forEach((stop) => stop());
    }
    noteRegistry();
  });

  let disconnectObserver: SeedObserver | null = null;
  let relay: RelayClientHandle | undefined;

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (typeof document !== 'undefined') document.removeEventListener('DOMContentLoaded', start);
    disconnectObserver?.();
    disconnectObserver = null;
    settle.dispose();
    stopObservingGlobal();
    unfollowPage?.();
    unfollowPage = null;
    unsubscribeMetrics.forEach((unsubscribe) => unsubscribe());
    relay?.stop();
    relay = undefined;
    if (ownCapture) {
      const capture = ownCapture;
      ownCapture = null;
      errorStateOf(capture)?.detach();
      if (realm.injectedBrowserCapture === capture) {
        // Uninstalls it and clears every slot (the `consoleCapture` alias
        // included) that still names it.
        retireInjectedCapture();
      } else {
        // A provider already retired it (uninstall is idempotent); only slots
        // that still name it are cleared, never a provider's.
        try {
          capture.uninstall();
        } catch {
          // A failed uninstall must not stop the rest of the teardown.
        }
        if (realm.browserCapture === capture) delete realm.browserCapture;
        if (realm.consoleCapture === capture) delete realm.consoleCapture;
      }
    }
    stopNetworkTracking(); // after the capture on top of it
    resetGlobalRegistryIfOwnedBy(registry);
    if (window.__uiBridgeInjected === api) delete window.__uiBridgeInjected;
  };

  const api: InjectedRuntimeApi = {
    ready: false,
    get settled() {
      return settle.settled;
    },
    get settledByTimeout() {
      return settle.settledByTimeout;
    },
    get expectSatisfied() {
      return settle.expectSatisfied;
    },
    expectSelector,
    get elementCount() {
      return settle.elementCount;
    },
    get registrySource() {
      return pageRegistry ? 'page' : 'injected';
    },
    version: typeof __SDK_VERSION__ === 'string' ? __SDK_VERSION__ : 'unknown',
    whenSettled: async (timeoutMs?: number) => {
      // An already settled state is a snapshot of now, so its source is too: a
      // swap in this same task must not relabel it.
      const settledSource = settle.settled ? api.registrySource : undefined;
      const state = await settle.whenSettled(timeoutMs);
      return { ...state, registrySource: settledSource ?? api.registrySource };
    },
    execute: async (action: string, payload?: unknown) => {
      // A driver that waited for an element and then lists the page must see
      // it, not the registry as it was before the re-seed's debounce ran out.
      if (action === 'find' || action === 'discover') disconnectObserver?.flushPending();
      // `payload` is optional on this API, and the dispatcher reads its fields.
      return executeCommand(action, (payload ?? {}) as Record<string, unknown>, bridge);
    },
    dispose,
  };
  window.__uiBridgeInjected = api;

  function start(): void {
    // Begin the settle hard-timeout cap as soon as observation starts.
    settle.start();
    started = true;
    // Populate + keep the registry live from the bare DOM. Each seed pass is
    // page activity, so it feeds the settle tracker, which flips `settled` once
    // the gated DOM quiets after content appears (or the cap elapses). When
    // an expected-selector gate is set, a pass is only "satisfied" once that
    // selector matches — so settle waits for the TARGET control, not just any
    // content. The count reported is the one of the registry commands read.
    disconnectObserver = observeAndSeed(registry, document.body, { onSeed: noteRegistry });
    api.ready = true;

    // Variant B — register as a relay tab when a base was injected.
    if (cfg?.uiBridgeBase) {
      relay = startRelayClient({
        basePath: cfg.uiBridgeBase,
        // Resolved at call time, not captured now: whatever wraps `api.execute`
        // after the import (the test fixture's case fence) is the one a relayed
        // command goes through.
        execute: (action, payload) => api.execute(action, payload),
        tabId: cfg.tabId,
        tabKey: cfg.tabKey,
        authHeader: () => cfg.authToken ?? null,
        registrationMetadata: () => cfg.registrationMetadata ?? null,
        appType: 'injected',
        capabilities: ['control', 'discovery'],
        appId: cfg.appId,
        appName: cfg.appName,
        version: api.version,
      });
    }
  }

  if (document.body) {
    start();
  } else if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  }
})();
