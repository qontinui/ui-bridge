/**
 * Test-only typed `UIBridgeServerHandlers` for this package.
 *
 * `standalone.robustness.test.ts` and `express.body-limit.test.ts` are kept
 * byte-identical with `@qontinui/ui-bridge`'s `src/server` copies
 * (`shared-copies.parity.test.ts`), and those copies build their handlers with
 * `makeServerHandlers` from `./__fixtures__/server-handlers` instead of an
 * `as unknown as UIBridgeServerHandlers` cast (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`). This is that builder
 * for this package: the real `createHandlers` over a registry that holds
 * nothing and an executor that runs nothing, with the test's stubs on top,
 * each checked against the member it replaces.
 *
 * Unlike the engine package's `createHandlers`, this one installs no network
 * tracker, so there are no globals to restore.
 *
 * Excluded from the declaration build (`tsconfig.build.json`): it ships
 * nowhere.
 */

import { createHandlers, type ActionExecutorLike, type RegistryLike } from '../handlers';
import type { UIBridgeServerHandlers } from '../types';

/** A registry that holds nothing: no elements, no components, an empty snapshot. */
const emptyRegistry: RegistryLike = {
  getAllElements: () => [],
  getElement: () => undefined,
  getAllComponents: () => [],
  getComponent: () => undefined,
  getComponentState: () => null,
  createSnapshot: () => ({
    timestamp: 0,
    elements: [],
    components: [],
    workflows: [],
    activeRuns: [],
  }),
};

/** An executor that runs no action: every call answers a failure naming that. */
const inertExecutor: ActionExecutorLike = {
  executeAction: async () => ({ success: false, error: 'no executor in this test' }),
  executeComponentAction: async () => ({ success: false, error: 'no executor in this test' }),
};

/** Real handlers over nothing, with `overrides` on top. */
export function makeServerHandlers(
  overrides: Partial<UIBridgeServerHandlers> = {}
): UIBridgeServerHandlers {
  return { ...createHandlers(emptyRegistry, inertExecutor), ...overrides };
}
