/**
 * Test-only typed `UIBridgeServerHandlers` (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2 and Phase 2).
 *
 * A transport test (Next.js, Express, the standalone server, the WebSocket
 * adapter) stubs the one or two handlers its route reaches. It used to build
 * `{ find } as unknown as UIBridgeServerHandlers`, which hides every member
 * the adapter might call and the stub's own signature. Here the base is the
 * real thing — `createHandlers` over an empty registry and an executor that
 * runs nothing, with the browser monitors off — and the test's stubs go on
 * top, each checked against the member it replaces.
 */

import { createHandlers, type ActionExecutorLike } from '../handlers';
import type { UIBridgeServerHandlers } from '../types';
import { fakeRegistryLike } from './registry-like';

/** An executor that runs no action: every call answers a failure naming that. */
const inertExecutor: ActionExecutorLike = {
  executeAction: async () => ({ success: false, error: 'no executor in this test' }),
  executeComponentAction: async () => ({ success: false, error: 'no executor in this test' }),
};

/** Real handlers over nothing, with `overrides` on top. */
export function makeServerHandlers(
  overrides: Partial<UIBridgeServerHandlers> = {}
): UIBridgeServerHandlers {
  const base = createHandlers(fakeRegistryLike(), inertExecutor, {
    networkMonitoring: false,
    idleDetection: false,
  });
  return { ...base, ...overrides };
}
