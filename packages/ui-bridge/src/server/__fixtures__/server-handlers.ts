/**
 * Test-only typed `UIBridgeServerHandlers` (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2 and Phase 2).
 *
 * A transport test (Next.js, Express, the standalone server, the WebSocket
 * adapter) stubs the one or two handlers its route reaches. It used to build
 * `{ find } as unknown as UIBridgeServerHandlers`, which hides every member
 * the adapter might call and the stub's own signature. Here the base is the
 * real thing — `createHandlers` over an empty registry and an executor that
 * runs nothing, with network monitoring and idle detection off — and the
 * test's stubs go on top, each checked against the member it replaces.
 *
 * Even with network monitoring off, `createHandlers` installs a standalone
 * `NetworkChainTracker`, which patches `window.fetch` and the
 * `XMLHttpRequest` prototype, and the handlers have no destroy hook to undo
 * it. A transport test makes real HTTP calls through the global `fetch`, so
 * the builder restores every global the tracker replaced: the test's traffic
 * never runs through ui-bridge's interceptor, and repeated builds do not stack
 * wrappers.
 */

import { createHandlers, type ActionExecutorLike } from '../handlers';
import type { UIBridgeServerHandlers } from '../types';
import { fakeRegistryLike } from './registry-like';

/** An executor that runs no action: every call answers a failure naming that. */
const inertExecutor: ActionExecutorLike = {
  executeAction: async () => ({ success: false, error: 'no executor in this test' }),
  executeComponentAction: async () => ({ success: false, error: 'no executor in this test' }),
};

/**
 * A complete `ActionExecutorLike`: the inert executor above with `overrides`
 * on top, so a test that stubs only `executeAction` still hands
 * `createHandlers` every required member, each checked against its signature.
 */
export function makeActionExecutorLike(
  overrides: Partial<ActionExecutorLike> = {}
): ActionExecutorLike {
  return { ...inertExecutor, ...overrides };
}

/** Real handlers over nothing, with `overrides` on top. */
export function makeServerHandlers(
  overrides: Partial<UIBridgeServerHandlers> = {}
): UIBridgeServerHandlers {
  const restore = snapshotNetworkGlobals();
  try {
    const base = createHandlers(fakeRegistryLike(), inertExecutor, {
      networkMonitoring: false,
      idleDetection: false,
    });
    return { ...base, ...overrides };
  } finally {
    restore();
  }
}

/** Records the globals a standalone `NetworkChainTracker` patches; the result puts them back. */
function snapshotNetworkGlobals(): () => void {
  const page = typeof window === 'undefined' ? undefined : window;
  const fetchBefore = page?.fetch;
  const xhr = typeof XMLHttpRequest === 'undefined' ? undefined : XMLHttpRequest.prototype;
  const xhrMembers = xhr
    ? { open: xhr.open, send: xhr.send, setRequestHeader: xhr.setRequestHeader }
    : undefined;
  return () => {
    if (page && fetchBefore && page.fetch !== fetchBefore) page.fetch = fetchBefore;
    if (xhr && xhrMembers) Object.assign(xhr, xhrMembers);
  };
}
