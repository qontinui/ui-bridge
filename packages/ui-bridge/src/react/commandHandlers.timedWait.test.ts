/**
 * The relay's `aiExecute` runs a timed wait by waiting. It used to search for
 * an element called "20 ms", on the `withDiff` path too.
 */

import { describe, expect, it, vi } from 'vitest';
import { ChangeTracker } from '../ai/change-tracker';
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

  it.each([false, true])('is refused past the caller timeout (withDiff: %s)', async (withDiff) => {
    const result = await run({ instruction: 'wait 2 seconds', timeout: 100, withDiff });

    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).toContain('longer than the 100ms action timeout');
  });

  it.each([15000, 'abc'])('is not allowed past the default by a timeout of %j', async (timeout) => {
    const result = await run({ instruction: 'wait 12 seconds', timeout });

    expect(result).toMatchObject({ success: false, errorCode: 'UB-VALIDATION-ERROR' });
  });
});

describe('relay aiExecute — the fields every answer carries', () => {
  // The Python client's NLActionResponse requires them, on success and failure.
  it.each([
    ['wait 20 ms', 'page'],
    ['wait 12 seconds', 'not-found'],
    ['click the Missing button', 'not-found'],
    ['', 'not-found'],
  ])('%j names %s', async (instruction, id) => {
    const result = await run({ instruction });

    expect(result).toMatchObject({
      confidence: expect.any(Number),
      elementUsed: { id },
      elementState: { visible: id === 'page' },
    });
  });
});

describe('relay aiExecute — the settle around a withDiff timed wait', () => {
  it.each([
    [{ instruction: 'wait 4 seconds' }, 2500],
    [{ instruction: 'wait 20 ms' }, 5000],
    [{ instruction: 'wait 4 seconds', settleTimeout: 4000 }, 4000],
    [{ instruction: 'click Publish' }, undefined],
  ])('%j settles for %s ms', async (payload, settleTimeout) => {
    const spy = vi
      .spyOn(ChangeTracker.prototype, 'executeWithDiff')
      .mockRejectedValue(new Error('stop here'));

    await run({ ...payload, withDiff: true }).catch(() => undefined);

    expect(spy.mock.calls[0]?.[0].settleTimeout).toBe(settleTimeout);
    spy.mockRestore();
  });
});
