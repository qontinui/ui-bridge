/**
 * Test-only typed `UIBridgeContextValue` builder (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2 and Phase 3).
 *
 * Hook tests that mock `useUIBridgeOptional` used to hand it
 * `{ registry } as unknown as UIBridgeContextValue`, a double cast per site
 * that hid every member the hook might read. This builder returns the full
 * declared type built from the real, uninstalled pieces — a real registry,
 * executor, workflow engine and trackers (constructing a tracker installs no
 * listener; the provider's `install()` calls are what touch the page) — with
 * `overrides` on top, fully typed. A test that wants a spy on one tracker
 * passes the real tracker and `vi.spyOn`s the method it asserts on.
 *
 * `makeUIBridgeInternals` is the same for the provider's `UIBridgeInternals`
 * (what `exposeProviderOnWindow` publishes), with nothing installed.
 */

import { UIBridgeRegistry } from '../../core/registry';
import { createActionExecutor } from '../../control/action-executor';
import { createWorkflowEngine } from '../../control/workflow-engine';
import { NavigationTracker } from '../../navigation';
import { ShortcutTracker } from '../../shortcuts';
import { ModalDetector } from '../../modal';
import { ToastCapture } from '../../toast';
import { RelationshipTracker } from '../../relationships';
import { DragDropDetector } from '../../drag-drop';
import { UndoTracker } from '../../undo';
import { BrowserEventCapture } from '../../debug/browser-capture';
import { ChangeObserver } from '../../core/change-observer';
import type { UIBridgeContextValue } from '../UIBridgeProvider';
import type { UIBridgeInternals } from '../UIBridgeProviderInit';

/**
 * A complete `UIBridgeContextValue` over `overrides.registry` (a fresh
 * `UIBridgeRegistry` when absent), with `overrides` replacing any member.
 */
export function makeUIBridgeContextValue(
  overrides: Partial<UIBridgeContextValue> = {}
): UIBridgeContextValue {
  const registry = overrides.registry ?? new UIBridgeRegistry();
  const executor = overrides.executor ?? createActionExecutor(registry);
  return {
    features: {},
    config: {},
    registry,
    executor,
    workflowEngine: createWorkflowEngine(registry, executor),
    wsConnectionState: 'disconnected',
    getElements: () => registry.getAllElements(),
    getComponents: () => registry.getAllComponents(),
    createSnapshot: (options) => registry.createSnapshot(options),
    createSnapshotAsync: (batchSize, options) => registry.createSnapshotAsync(batchSize, options),
    on: (type, listener) => registry.on(type, listener),
    off: (type, listener) => registry.off(type, listener),
    navigationTracker: new NavigationTracker(),
    shortcutTracker: new ShortcutTracker(),
    modalDetector: new ModalDetector(),
    toastCapture: new ToastCapture(),
    relationshipTracker: new RelationshipTracker(),
    dragDropDetector: new DragDropDetector(),
    undoTracker: new UndoTracker(),
    initialized: true,
    wsConnect: async () => {},
    wsDisconnect: () => {},
    wsSubscribe: async () => [],
    onWsEvent: () => () => {},
    ...overrides,
  };
}

/**
 * A complete `UIBridgeInternals` of real, uninstalled pieces (no capture is
 * installed, no observer started), with `overrides` replacing any member.
 */
export function makeUIBridgeInternals(
  overrides: Partial<UIBridgeInternals> = {}
): UIBridgeInternals {
  return {
    registry: new UIBridgeRegistry(),
    renderLog: null,
    metrics: null,
    browserCapture: new BrowserEventCapture(),
    navigationTracker: new NavigationTracker(),
    shortcutTracker: new ShortcutTracker(),
    modalDetector: new ModalDetector(),
    toastCapture: new ToastCapture(),
    relationshipTracker: new RelationshipTracker(),
    dragDropDetector: new DragDropDetector(),
    undoTracker: new UndoTracker(),
    changeObserver: new ChangeObserver(),
    elementEventLog: null,
    wsClient: null,
    trackersRunning: false,
    ...overrides,
  };
}
