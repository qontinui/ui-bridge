/**
 * An in-process `controlBatch` componentAction step runs the whole-request
 * `executeComponentAction` handler, never `invokeComponentAction`.
 *
 * The step's body was already read by the route's own reader
 * (`componentActionInvocation`), so its request already carries `action`;
 * `invokeComponentAction` would read it a second time and merge `action` into
 * `params`. Nothing else pins which of the two the batch handler calls.
 *
 * Plan: 2026-12-08-ui-bridge-componentaction-batch-pins-and-docs (Phase 1, item 4).
 */

import { describe, expect, it, vi } from 'vitest';
import { createHandlers, type ActionExecutorLike } from './handlers';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeControlSnapshot } from '../control/__fixtures__/control-snapshot';
import { componentActionInvocation } from './component-action-invocation';

describe('in-process controlBatch componentAction step', () => {
  it('runs executeComponentAction(componentId, request) and never invokeComponentAction', async () => {
    const executorSeen: Array<{ id: string; request: unknown }> = [];
    const executor: ActionExecutorLike = {
      executeAction: async () => ({ success: true }),
      executeComponentAction: async (id: string, request: unknown) => {
        executorSeen.push({ id, request });
        return { success: true };
      },
    };
    const registry = fakeRegistryLike({
      createSnapshot: () => makeControlSnapshot({ timestamp: 1 }),
    });
    const handlers = createHandlers(registry, executor);

    const body = { params: { n: 3 }, requestId: 'r-1', timeoutMs: 500 };
    const executeSpy = vi.spyOn(handlers, 'executeComponentAction');
    const invokeSpy = vi.spyOn(handlers, 'invokeComponentAction');

    const result = await handlers.controlBatch!({
      actions: [
        { type: 'componentAction', componentId: 'scene:city', actionId: 'time.step', ...body },
      ],
    });

    expect(result.success).toBe(true);
    const expected = componentActionInvocation('time.step', body).request;
    expect(executeSpy).toHaveBeenCalledTimes(1);
    // The third argument is the batch's step context, which carries its wait deadline.
    expect(executeSpy).toHaveBeenCalledWith('scene:city', expected, expect.any(Object));
    expect(invokeSpy).not.toHaveBeenCalled();
    // The executor got the request once-read: `action` is the action, not a param.
    expect(executorSeen).toEqual([{ id: 'scene:city', request: expected }]);
  });
});
