/**
 * UI Bridge Native Provider
 *
 * React context provider for UI Bridge Native functionality.
 */

import React, {
  createContext,
  useContext,
  useMemo,
  useEffect,
  useCallback,
  useRef,
  useState,
} from 'react';
import { Dimensions, PixelRatio } from 'react-native';
import type {
  NativeUIBridgeFeatures,
  NativeUIBridgeConfig,
  RegisteredNativeElement,
  RegisteredNativeComponent,
  NativeBridgeSnapshot,
  BridgeEventType,
  BridgeEventListener,
} from '../core/types';
import { NativeUIBridgeRegistry, setGlobalRegistry, resetGlobalRegistry } from '../core/registry';
import { createNativeActionExecutor } from '../control/action-executor';
import type { NativeActionExecutor } from '../control/types';
import {
  createNativeServer,
  type HTTPRequest,
  type NativeUIBridgeServer,
  type ServerAdapter,
  type WebSocketServerAdapter,
} from '../server/http-server';
import {
  PairingError,
  PAIRING_STORE_IDENTITY,
  UNCONFIGURED_PAIRING_STATE,
  type ArmedPairingCode,
  type PairingState,
  type PairingStore,
} from '../server/pairing';
import type { RouteProvider, KeepAwakeProvider } from '../server/types';
import { WebSocketEventBridge } from '../server/ws-event-bridge';
import { DeviceAnnouncer, type ZeroconfConstructor } from '../transport/DeviceAnnouncer';
import { CloudRelayClient, type CloudRelayConfig } from '../transport/CloudRelayClient';
import { ModalDetector } from '../modal/modal-detector';
import { ToastCapture } from '../toast/toast-capture';
import { UndoTracker } from '../undo/undo-tracker';

/**
 * UI Bridge Native context value
 */
export interface UIBridgeNativeContextValue {
  /** Feature flags */
  features: NativeUIBridgeFeatures;
  /** Configuration */
  config: NativeUIBridgeConfig;
  /** Element registry */
  registry: NativeUIBridgeRegistry;
  /** Action executor */
  executor: NativeActionExecutor;
  /** Modal stack tracker (declarative pushModal/dismissModal) */
  modalDetector: ModalDetector;
  /** Toast/snackbar tracker (declarative recordToast/dismissToast) */
  toastCapture: ToastCapture;
  /** Undo/redo action-correlation tracker */
  undoTracker: UndoTracker;
  /** Get all registered elements */
  getElements: () => RegisteredNativeElement[];
  /** Get all registered components */
  getComponents: () => RegisteredNativeComponent[];
  /** Create a snapshot */
  createSnapshot: () => NativeBridgeSnapshot;
  /** Subscribe to events */
  on: <T = unknown>(type: BridgeEventType, listener: BridgeEventListener<T>) => () => void;
  /** Unsubscribe from events */
  off: <T = unknown>(type: BridgeEventType, listener: BridgeEventListener<T>) => void;
  /** Whether the provider is initialized */
  initialized: boolean;
  /** Server running status */
  serverRunning: boolean;
  /** Start the HTTP server */
  startServer: () => Promise<void>;
  /** Stop the HTTP server */
  stopServer: () => void;
  /** Get the current navigation route (if a RouteProvider is configured) */
  getCurrentRoute: () => string | null;
  /** Arm a 6-digit LAN pairing code to show the user. Rejects with a `PairingError`. */
  armPairingCode: () => Promise<ArmedPairingCode>;
  /** Cancel a live pairing code. */
  disarmPairingCode: () => void;
  /** What Settings shows, including the peer that consumed the last code. */
  getPairingState: () => PairingState;
  /** Replace the pairing token, killing every signature made with it. Rejects with a `PairingError`. */
  revokePairing: () => Promise<void>;
}

/**
 * UI Bridge Native context
 */
const UIBridgeNativeContext = createContext<UIBridgeNativeContextValue | null>(null);

/**
 * Stable defaults for the two optional object props.
 *
 * Written as `features = {}` these were fresh literals on every render, so
 * `Object.is` failed for both entries of the `contextValue` `useMemo` deps below
 * and the context value was NEW on every provider render. `useUIElement`'s
 * auto-register effect has deps `[autoRegister, bridge, id]` where `bridge` IS
 * that context value, and its cleanup runs a real `registry.unregisterElement`
 * followed by a full `registerElement` — not an in-place mutate. So a host that
 * re-renders its provider (any `useState` in the root layout) churned the entire
 * element registry every time. `useUIComponent` (deps `[autoRegister, bridge]`)
 * had the identical exposure.
 *
 * The two sibling providers in this repo — `packages/ui-bridge/src/react/
 * UIBridgeProvider.tsx` and `packages/ui-bridge/src/native/react/
 * UIBridgeNativeProvider.tsx` — already carry exactly this idiom. Plain
 * literals, not `Object.freeze`d, to match them verbatim.
 */
const EMPTY_FEATURES: NativeUIBridgeFeatures = {};
const EMPTY_CONFIG: NativeUIBridgeConfig = {};

/**
 * Hold an options object's identity steady for as long as its VALUE is
 * unchanged.
 *
 * Stable defaults alone only fix the host that OMITS the prop. This component's
 * own usage example passes inline literals —
 * `features={{ server: __DEV__, debug: __DEV__ }} config={{ serverPort: 8087 }}`
 * — which are freshly allocated on every render of the host's layout, so
 * `Object.is` fails and the context value churns exactly as before. That is the
 * documented pattern, so it is the one that has to work.
 *
 * Keyed on a JSON signature rather than an enumerated field list: both
 * `NativeUIBridgeFeatures` and `NativeUIBridgeConfig` are small, plain,
 * JSON-serialisable bags (booleans, a number, strings, and one nested `appInfo`
 * of strings — no functions, no cycles), and a field list would silently stop
 * covering a field the day one is added, with nothing to catch it. Cost is one
 * `JSON.stringify` of a handful of scalars per render.
 *
 * Two honest limits: a host that reorders its object's keys between renders
 * produces a different signature, and a host that MUTATES the object in place
 * without changing the reference will now be noticed rather than ignored. Both
 * degrade to the previous behaviour (a new context value), never to a stale one.
 */
function useValueStable<T>(value: T): T {
  const signature = JSON.stringify(value);
  // Keyed on the VALUE signature on purpose: `value`'s identity is precisely
  // what this hook exists to discard, so listing it as a dep would defeat it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => value, [signature]);
}

/**
 * UI Bridge Native provider props
 */
export interface UIBridgeNativeProviderProps {
  /** Child components */
  children: React.ReactNode;
  /** Feature flags */
  features?: NativeUIBridgeFeatures;
  /** Configuration */
  config?: NativeUIBridgeConfig;
  /** Event handler */
  onEvent?: BridgeEventListener;
  /**
   * A ServerAdapter instance for the HTTP server.
   * The app is responsible for creating this using its preferred native TCP/HTTP library.
   * @see ServerAdapter interface in server/http-server.ts
   */
  serverAdapter?: ServerAdapter;
  /**
   * Navigation provider for programmatic route navigation via UI Bridge.
   * Pass Expo Router's push/back functions to enable `control/page/navigate`.
   */
  navigationProvider?: { navigate: (url: string) => void; back?: () => void };
  /**
   * Screenshot provider for native screen capture via UI Bridge.
   * Pass a function that captures the current screen as base64 PNG.
   */
  screenshotProvider?: {
    capture: () => Promise<{ base64: string; width: number; height: number }>;
  };
  /**
   * Keep-awake provider for native screen-wake control via UI Bridge.
   * Pass expo-keep-awake's activateKeepAwakeAsync/deactivateKeepAwake (wrapped
   * to the request/release shape) so an external runner never loses the device
   * to a screen lock. The SDK never imports expo-keep-awake directly.
   */
  keepAwakeProvider?: KeepAwakeProvider;
  /**
   * Route provider for exposing the current navigation route in snapshots.
   * Wire this to Expo Router's `usePathname()` / `useSegments()` via a module-level ref.
   */
  routeProvider?: RouteProvider;
  /**
   * Configuration for the cloud relay tunnel (enables remote device verification
   * when USB/LAN are not available).  Omit `uiBridgeServer` — the provider wires
   * that automatically after the server starts.
   */
  cloudRelayConfig?: Omit<CloudRelayConfig, 'uiBridgeServer'>;
  /**
   * Enable mDNS advertisement so that runners on the same LAN can discover this
   * device automatically. Advertises `_uibridge._tcp` only when `zeroconf` is
   * also passed; without it the announcer logs that advertisement was skipped.
   */
  enableMdnsAnnounce?: boolean;
  /**
   * The `Zeroconf` constructor from `react-native-zeroconf`
   * (`import Zeroconf from 'react-native-zeroconf'` → `zeroconf={Zeroconf}`),
   * forwarded to `DeviceAnnouncer.startMdnsAdvertise`. The SDK never
   * `require()`s that package itself — Metro raises an uncatchable module-load
   * error when it is absent — so the host app, which knows it is installed,
   * hands the constructor in. Omitted, mDNS advertisement is skipped.
   *
   * Must be a STABLE reference — the module-level import, never an inline
   * wrapper — because it is a dependency of the transport effect: a new
   * identity per render tears down and re-publishes the advertisement (and the
   * cloud relay) on every render.
   */
  zeroconf?: ZeroconfConstructor;
  /**
   * Stable device identifier used for mDNS TXT records, cloud relay registration
   * and device pairing.  Typically sourced from expo-device or a UUID stored in
   * AsyncStorage.
   */
  deviceId?: string;
  /**
   * Where the pairing token lives. Without one, every caller off this device
   * gets `401 PAIRING_UNCONFIGURED`, while a cable or a local emulator keeps
   * working. An inline object is fine: changing its identity does not restart
   * the server, and only going from absent to present (or back) does.
   */
  pairingStore?: PairingStore;
  /**
   * Admit HTTP callers off this device with no signature. For samples and fixtures
   * on a trusted network: anything that can reach the port can drive the app, but
   * a web page cannot, and a WebSocket upgrade stays loopback-only regardless.
   */
  allowUnauthenticatedNetwork?: boolean;
}

/**
 * UI Bridge Native Provider
 *
 * Provides UI Bridge Native context to child components.
 *
 * @example
 * ```tsx
 * // app/_layout.tsx
 * import { UIBridgeNativeProvider } from '@qontinui/ui-bridge-native';
 *
 * export default function RootLayout() {
 *   return (
 *     <UIBridgeNativeProvider
 *       features={{ server: __DEV__, debug: __DEV__ }}
 *       config={{ serverPort: 8087 }}
 *     >
 *       <Stack>{children}</Stack>
 *     </UIBridgeNativeProvider>
 *   );
 * }
 * ```
 */
/**
 * The device window size in logical dp — the single definition, shared by every
 * consumer that needs it.
 *
 * Read through `react-native` HERE rather than inside the core registry or the
 * server: the require/import pattern there crashed the host RN app in
 * 0.6.3/0.6.4 (Metro/Hermes raised `unknownModuleError` past every try/catch).
 * This file already has a live react-native import, so it is the safe
 * injection point. See feedback_metro_require_gotcha for the full incident.
 *
 * Injected as a FUNCTION, not a value, so a rotation or split-screen resize is
 * picked up on the next read with nothing to keep in sync. Its three sinks —
 * `getPageHealth`, the design handlers, and the registry's visibility clipping
 * — must not each carry their own copy of this fact and drift apart.
 */
function readWindowViewport(): { width: number; height: number } {
  const win = Dimensions.get('window');
  return { width: win.width, height: win.height };
}

/**
 * One store object for the provider's whole life, whatever identity the host's
 * prop has on a given render. The prop is a dependency of `startServer`, so a
 * host writing `pairingStore={{ ... }}` would otherwise restart the server, and
 * lose its sockets and any armed code, on every render. `useValueStable` cannot
 * do this: a store is functions, which JSON drops. Calls go to the latest prop.
 */
function useStablePairingStore(store: PairingStore | undefined): PairingStore | undefined {
  const latestRef = useRef(store);
  useEffect(() => {
    latestRef.current = store;
  });
  const hasStore = store !== undefined;
  return useMemo(() => {
    if (!hasStore) return undefined;
    const current = (): PairingStore => {
      if (!latestRef.current) throw new Error('pairingStore was removed');
      return latestRef.current;
    };
    return {
      get: () => current().get(),
      set: (token) => current().set(token),
      clear: () => current().clear(),
      randomBytes: (n) => current().randomBytes(n),
      // A failed revoke is remembered against the app's store too, so a remount,
      // which builds a new wrapper, keeps refusing the old token.
      [PAIRING_STORE_IDENTITY]: () => latestRef.current,
    };
  }, [hasStore]);
}

export function UIBridgeNativeProvider({
  children,
  features: featuresProp = EMPTY_FEATURES,
  config: configProp = EMPTY_CONFIG,
  onEvent,
  serverAdapter,
  navigationProvider,
  screenshotProvider,
  keepAwakeProvider,
  routeProvider,
  cloudRelayConfig,
  enableMdnsAnnounce,
  zeroconf,
  deviceId,
  pairingStore: pairingStoreProp,
  allowUnauthenticatedNetwork,
}: UIBridgeNativeProviderProps) {
  // Identity held steady by VALUE — see `useValueStable`. Everything below,
  // including the `contextValue` memo, reads these rather than the raw props.
  const features = useValueStable(featuresProp);
  const config = useValueStable(configProp);
  const pairingStore = useStablePairingStore(pairingStoreProp);

  const registryRef = useRef<NativeUIBridgeRegistry | null>(null);
  const executorRef = useRef<NativeActionExecutor | null>(null);
  const modalDetectorRef = useRef<ModalDetector | null>(null);
  const toastCaptureRef = useRef<ToastCapture | null>(null);
  const undoTrackerRef = useRef<UndoTracker | null>(null);
  const [serverRunning, setServerRunning] = useState(false);

  // Initialize on first render
  if (!registryRef.current) {
    registryRef.current = new NativeUIBridgeRegistry({
      verbose: config.verbose,
      onEvent,
    });
    // Inject the device pixel ratio so `createSnapshot` can project each
    // element's `state.layout` (logical dp) into a physical-pixel `bbox` the
    // runner's vision pipeline accepts. Done here (a React file that already
    // imports react-native) rather than inside the core registry, which must
    // stay free of react-native imports — see the `projectBbox` doc comment.
    registryRef.current.setPixelRatio(PixelRatio.get());
    // Inject the window bounds so reported `visibility` is clipped against the
    // viewport instead of meaning "mounted and measured somewhere". Same
    // injection rationale as `setPixelRatio` above — the core registry must
    // stay free of react-native imports. A PROVIDER rather than a value so a
    // rotation or a split-screen resize is picked up on the next read.
    registryRef.current.setViewportProvider(readWindowViewport);
    setGlobalRegistry(registryRef.current);
  }

  const registry = registryRef.current;

  // Create executor (memoized)
  if (!executorRef.current) {
    executorRef.current = createNativeActionExecutor(registry);
  }

  const executor = executorRef.current;

  // Trackers — lazy-init the same way as registry/executor so each provider
  // lifecycle has exactly one stable instance.
  if (!modalDetectorRef.current) modalDetectorRef.current = new ModalDetector();
  if (!toastCaptureRef.current) toastCaptureRef.current = new ToastCapture();
  if (!undoTrackerRef.current) undoTrackerRef.current = new UndoTracker();

  const modalDetector = modalDetectorRef.current;
  const toastCapture = toastCaptureRef.current;
  const undoTracker = undoTrackerRef.current;

  // Server instance (persisted across renders)
  const serverRef = useRef<NativeUIBridgeServer | null>(null);
  const eventBridgeRef = useRef<WebSocketEventBridge | null>(null);

  // Cloud / mDNS transport references
  const announcerRef = useRef<DeviceAnnouncer | null>(null);
  const cloudRelayRef = useRef<CloudRelayClient | null>(null);

  // The device id usually loads after the server starts. Read through a ref, so
  // that arriving does not restart the server, and forwarded by the effect below.
  const deviceIdRef = useRef(deviceId);
  useEffect(() => {
    deviceIdRef.current = deviceId;
    serverRef.current?.setDeviceId(deviceId);
  }, [deviceId]);

  // Server management — uses injected serverAdapter if provided
  const startServer = useCallback(async () => {
    if (!features.server) return;

    if (!serverAdapter) {
      console.warn(
        `[ui-bridge-native] HTTP server not available: no serverAdapter prop provided. ` +
          `Pass a serverAdapter to UIBridgeNativeProvider to enable the HTTP server.`
      );
      return;
    }

    const server = createNativeServer(registry, executor, {
      serverPort: config.serverPort || 8087,
      cors: true,
      appInfo: config.appInfo,
      testHooks: features.testHooks === true,
      // Dedicated console/network-capture flag; the server defaults it to
      // the `testHooks` value when undefined, so passing it through verbatim
      // keeps existing consumers unchanged.
      observability: features.observability,
      // Injected device-viewport getter for POST /control/page-health and the
      // design handlers. Same source as the registry's clipping bounds — see
      // `readWindowViewport`.
      viewportProvider: readWindowViewport,
      pairingStore,
      allowUnauthenticatedNetwork,
      deviceId: deviceIdRef.current,
    });

    server.setAdapter(serverAdapter);

    // Wire navigation provider if supplied
    if (navigationProvider) {
      server.setNavigationProvider(navigationProvider);
    }

    // Wire screenshot provider if supplied
    if (screenshotProvider) {
      server.setScreenshotProvider(screenshotProvider);
    }

    // Wire keep-awake provider if supplied
    if (keepAwakeProvider) {
      server.setKeepAwakeProvider(keepAwakeProvider);
    }

    // Wire route provider if supplied (must be set AFTER navigationProvider
    // since both may override getSnapshot / pageNavigate handlers)
    if (routeProvider) {
      server.setRouteProvider(routeProvider);
    }

    // Wire up WebSocket event bridge if adapter supports it
    const wsAdapter = serverAdapter as WebSocketServerAdapter;
    if (typeof wsAdapter.broadcast === 'function') {
      const eventBridge = new WebSocketEventBridge(registry);
      server.setEventBridge(eventBridge);

      wsAdapter.onWebSocketConnect = (connId: string) => {
        // Create a lightweight connection proxy for the event bridge
        // The actual WebSocketConnection lives in the adapter
        eventBridge.addConnection({
          id: connId,
          subscriptions: new Set(),
          alive: true,
          isOpen: true,
          send: (msg: string) => wsAdapter.sendToConnection?.(connId, msg),
          sendEvent: (event: { event: string }) => {
            if (!eventBridge.isSubscribed(connId, event.event)) return;
            wsAdapter.sendToConnection?.(connId, JSON.stringify(event));
          },
          ping: () => {
            /* adapter handles heartbeat */
          },
          close: () => {
            /* adapter handles close */
          },
          destroy: () => {
            /* adapter handles destroy */
          },
        } as any); // eslint-disable-line @typescript-eslint/no-explicit-any
      };

      wsAdapter.onWebSocketDisconnect = (connId: string) => {
        // Abort any pending waiters (waitForElement / waitForCondition)
        // for this connection BEFORE removing it — stops leaked timers
        // and registry listeners.
        server.abortWaitersForConnection(connId);
        eventBridge.removeConnection(connId);
      };

      wsAdapter.onWebSocketUpgrade = (req: HTTPRequest) => server.handleWebSocketUpgrade(req);

      wsAdapter.onWebSocketMessage = async (connId: string, message: string) => {
        return server.handleNetworkWebSocketMessage(connId, message);
      };

      eventBridge.start();
      eventBridgeRef.current = eventBridge;
    }

    try {
      await server.start();
      serverRef.current = server;
      // The id may have loaded during the await, when there was no ref to forward to.
      server.setDeviceId(deviceIdRef.current);
      setServerRunning(true);
    } catch (err) {
      console.warn('[ui-bridge-native] Failed to start HTTP server:', err);
    }
  }, [
    features.server,
    features.testHooks,
    features.observability,
    config.serverPort,
    config.appInfo,
    registry,
    executor,
    serverAdapter,
    navigationProvider,
    screenshotProvider,
    keepAwakeProvider,
    routeProvider,
    pairingStore,
    allowUnauthenticatedNetwork,
  ]);

  const stopServer = useCallback(() => {
    if (eventBridgeRef.current) {
      eventBridgeRef.current.stop();
      eventBridgeRef.current = null;
    }
    if (serverRef.current) {
      serverRef.current.stop().catch(() => {});
      serverRef.current = null;
    }
    setServerRunning(false);
  }, []);

  // Auto-start server if enabled
  useEffect(() => {
    if (features.server) {
      startServer();
      return () => stopServer();
    }
  }, [features.server, startServer, stopServer]);

  // Start mDNS announcement and cloud relay.
  //
  // The cloud relay path does NOT require the HTTP server to be running —
  // it calls `server.handleRequest()` directly, bypassing HTTP. This matters
  // for preview/production builds where `features.server` is typically
  // false (no native TCP server adapter available). We still need a
  // NativeUIBridgeServer instance to handle tunneled requests, so we create
  // a bare instance here if startServer() didn't already make one.
  //
  // mDNS also doesn't need the HTTP server — it just advertises on the
  // network so remote devices can discover this phone's address.
  useEffect(() => {
    // Everything here is best-effort — any exception must not crash the app.
    try {
      const needsBareServer = !serverRef.current && !!cloudRelayConfig;
      if (needsBareServer) {
        try {
          // Create a server instance for handleRequest() use only; no adapter,
          // no HTTP listener. This is safe without features.server.
          const bareServer = createNativeServer(registry, executor, {
            serverPort: config.serverPort || 8087,
            cors: true,
            appInfo: config.appInfo,
            testHooks: features.testHooks === true,
            observability: features.observability,
            viewportProvider: readWindowViewport,
          });
          if (navigationProvider) bareServer.setNavigationProvider(navigationProvider);
          if (screenshotProvider) bareServer.setScreenshotProvider(screenshotProvider);
          if (keepAwakeProvider) bareServer.setKeepAwakeProvider(keepAwakeProvider);
          if (routeProvider) bareServer.setRouteProvider(routeProvider);
          serverRef.current = bareServer;
        } catch (err) {
          console.warn('[ui-bridge-native] Failed to create bare server:', err);
        }
      }

      // mDNS advertisement
      if (enableMdnsAnnounce && deviceId) {
        try {
          const announcer = new DeviceAnnouncer({
            deviceId,
            appId: config.appInfo?.appId ?? 'unknown',
            port: config.serverPort ?? 8087,
            cloudRelayUrl: cloudRelayConfig?.relayUrl,
            cloudToken: cloudRelayConfig?.authToken,
          });
          announcerRef.current = announcer;
          void announcer.startMdnsAdvertise(zeroconf).catch((err) => {
            console.warn('[ui-bridge-native] mDNS advertise failed:', err);
          });
        } catch (err) {
          console.warn('[ui-bridge-native] Failed to start DeviceAnnouncer:', err);
        }
      }

      // Cloud relay tunnel (works without HTTP server)
      if (cloudRelayConfig && serverRef.current) {
        try {
          const relayClient = new CloudRelayClient({
            ...cloudRelayConfig,
            uiBridgeServer: serverRef.current,
          });
          cloudRelayRef.current = relayClient;
          relayClient.start();
        } catch (err) {
          console.warn('[ui-bridge-native] Failed to start CloudRelayClient:', err);
        }
      }
    } catch (err) {
      console.warn('[ui-bridge-native] Transport effect failed:', err);
    }

    return () => {
      try {
        if (announcerRef.current) {
          void announcerRef.current.stop().catch(() => {});
          announcerRef.current = null;
        }
        if (cloudRelayRef.current) {
          cloudRelayRef.current.stop();
          cloudRelayRef.current = null;
        }
      } catch {
        // cleanup must never throw
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    serverRunning,
    cloudRelayConfig?.relayUrl,
    cloudRelayConfig?.authToken,
    enableMdnsAnnounce,
    zeroconf,
    deviceId,
  ]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopServer();
      resetGlobalRegistry();
    };
  }, [stopServer]);

  // Context methods
  const getElements = useCallback(() => registry.getAllElements(), [registry]);

  const getComponents = useCallback(() => registry.getAllComponents(), [registry]);

  const createSnapshot = useCallback(() => registry.createSnapshot(), [registry]);

  const getCurrentRoute = useCallback(() => {
    return routeProvider?.getCurrentRoute() ?? null;
  }, [routeProvider]);

  const armPairingCode = useCallback(async () => {
    if (!serverRef.current) {
      throw new PairingError('PAIRING_UNCONFIGURED', 'The UI Bridge server is not running.');
    }
    return serverRef.current.armPairingCode();
  }, []);

  const disarmPairingCode = useCallback(() => {
    serverRef.current?.disarmPairingCode();
  }, []);

  const getPairingState = useCallback(
    () => serverRef.current?.getPairingState() ?? UNCONFIGURED_PAIRING_STATE,
    []
  );

  const revokePairing = useCallback(async () => {
    if (!serverRef.current) {
      throw new PairingError('PAIRING_UNCONFIGURED', 'The UI Bridge server is not running.');
    }
    await serverRef.current.revokePairing();
  }, []);

  // Mark the previous route's elements offscreen when the active route changes.
  // Without this, React Navigation's persistent-mount behavior leaves stale
  // layouts in the registry for tabs the user has left. Elements on the new
  // route re-fire `onLayout` and repopulate their layout.
  useEffect(() => {
    if (!routeProvider) return;

    let lastRoute: string | null = routeProvider.getCurrentRoute();

    return routeProvider.subscribe((current: string | null) => {
      if (current !== lastRoute && lastRoute != null) {
        registry.markRouteOffscreen(lastRoute);
      }
      lastRoute = current;
    });
  }, [routeProvider, registry]);

  // Wire trackers into the registry's snapshot enricher slots. Trackers are
  // stable refs, so this effect runs exactly once per provider lifecycle.
  useEffect(() => {
    registry.setEnrichers({ modalDetector, toastCapture, undoTracker });
  }, [registry, modalDetector, toastCapture, undoTracker]);

  // Mirror successful bridge actions into UndoTracker's rolling history so
  // snapshots can surface action-correlation undo context without each
  // action site needing to call recordAction manually.
  useEffect(() => {
    const unsubscribe = executor.onActionExecuted((event) => {
      if (!event.success) return;
      undoTracker.recordAction({
        id: event.requestId ?? `action-${event.timestamp}`,
        type: event.action,
        targetId: event.elementId,
        timestamp: event.timestamp,
        reversible: true,
      });
    });
    return unsubscribe;
  }, [executor, undoTracker]);

  const on = useCallback(
    <T = unknown,>(type: BridgeEventType, listener: BridgeEventListener<T>) =>
      registry.on(type, listener),
    [registry]
  );

  const off = useCallback(
    <T = unknown,>(type: BridgeEventType, listener: BridgeEventListener<T>) =>
      registry.off(type, listener),
    [registry]
  );

  const contextValue = useMemo<UIBridgeNativeContextValue>(
    () => ({
      features,
      config,
      registry,
      executor,
      modalDetector,
      toastCapture,
      undoTracker,
      getElements,
      getComponents,
      createSnapshot,
      on,
      off,
      initialized: true,
      serverRunning,
      startServer,
      stopServer,
      getCurrentRoute,
      armPairingCode,
      disarmPairingCode,
      getPairingState,
      revokePairing,
    }),
    [
      features,
      config,
      registry,
      executor,
      modalDetector,
      toastCapture,
      undoTracker,
      getElements,
      getComponents,
      createSnapshot,
      on,
      off,
      serverRunning,
      startServer,
      stopServer,
      getCurrentRoute,
      armPairingCode,
      disarmPairingCode,
      getPairingState,
      revokePairing,
    ]
  );

  return (
    <UIBridgeNativeContext.Provider value={contextValue}>{children}</UIBridgeNativeContext.Provider>
  );
}

/**
 * useUIBridgeNative hook
 *
 * Access the UI Bridge Native context. Throws if used outside provider.
 */
export function useUIBridgeNative(): UIBridgeNativeContextValue {
  const context = useContext(UIBridgeNativeContext);
  if (!context) {
    throw new Error('useUIBridgeNative must be used within a UIBridgeNativeProvider');
  }
  return context;
}

/**
 * useUIBridgeNativeOptional hook
 *
 * Access the UI Bridge Native context, returning null if outside provider.
 */
export function useUIBridgeNativeOptional(): UIBridgeNativeContextValue | null {
  return useContext(UIBridgeNativeContext);
}

/**
 * useUIBridgeNativeRequired hook
 *
 * Alias for useUIBridgeNative (throws if outside provider).
 */
export const useUIBridgeNativeRequired = useUIBridgeNative;
