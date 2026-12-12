/**
 * Test-only typed `ActionExecutorLike` doubles for this package (plan
 * `2026-12-07-ui-bridge-test-escape-census-to-zero`, D2).
 *
 * Excluded from the declaration build (`tsconfig.build.json`): it ships
 * nowhere.
 */

import type { ActionExecutorLike } from '../handlers';

/**
 * An executor whose every action succeeds with `{ success: true }`, with
 * `overrides` on top, each checked against the member it replaces.
 */
export function makeActionExecutorLike(
  overrides: Partial<ActionExecutorLike> = {}
): ActionExecutorLike {
  return {
    executeAction: async () => ({ success: true }),
    executeComponentAction: async () => ({ success: true }),
    ...overrides,
  };
}

/**
 * An executor that hands each component-action call to `record` as
 * `{ id, ...request }` — the WHOLE request the handler forwarded — and answers
 * success.
 */
export function recordingExecutor(
  record: (call: Record<string, unknown>) => void
): ActionExecutorLike {
  return makeActionExecutorLike({
    executeComponentAction: async (id, request) => {
      record({ id, ...request });
      return { success: true, result: 'ok', durationMs: 0, timestamp: 0 };
    },
  });
}
