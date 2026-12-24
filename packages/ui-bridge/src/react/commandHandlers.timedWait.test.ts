/**
 * The relay's `aiExecute` runs a timed wait by waiting. It used to search for
 * an element called "20 ms", on the `withDiff` path too.
 */

import { describe, expect, it } from 'vitest';
import { executeCommand, type BridgeAccess } from './commandHandlers';

const emptyBridge: BridgeAccess = {
  elements: [],
  components: [],
  workflows: [],
  getElement: () => undefined,
};

const run = (payload: Record<string, unknown>) =>
  executeCommand('aiExecute', payload, emptyBridge) as Promise<Record<string, unknown>>;

describe('relay aiExecute — a timed wait', () => {
  it.each([false, true])(
    'succeeds without any element to search for (withDiff: %s)',
    async (withDiff) => {
      const result = await run({ instruction: 'wait 20 ms', withDiff });

      expect(result).toMatchObject({ success: true });
      expect(result.durationMs).toBeGreaterThanOrEqual(10);
    }
  );

  it('is refused when it outlasts the action timeout', async () => {
    const result = await run({ instruction: 'wait 2 seconds', timeout: 100 });

    expect(result).toMatchObject({ success: false, errorCode: 'UB-VALIDATION-ERROR' });
  });
});
