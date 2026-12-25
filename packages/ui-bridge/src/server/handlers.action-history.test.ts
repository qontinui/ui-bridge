/**
 * `createHandlers` serves the metrics collector it is given, and refuses the
 * action history where nothing records one: an empty list would say that no
 * action ran.
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it } from 'vitest';
import { getGlobalRegistry, UIBridgeRegistry, setGlobalRegistry } from '../core/registry';
import { createActionExecutor } from '../control/action-executor';
import { createMetricsCollector } from '../debug/metrics';
import { executeCommand, type BridgeAccess } from '../react/commandHandlers';
import { createHandlers } from './handlers';
import { fakeRegistryLike } from './__fixtures__/registry-like';
import { makeActionExecutorLike } from './__fixtures__/server-handlers';

const quiet = { networkMonitoring: false, idleDetection: false } as const;
const refusal = { success: false, code: 'UB-OBS-PRODUCER-NOT-RUN' };

describe('the action history of createHandlers', () => {
  it('is refused with neither a collector nor a registry history', async () => {
    const handlers = createHandlers(fakeRegistryLike(), makeActionExecutorLike(), quiet);
    expect(await handlers.getActionHistory()).toMatchObject(refusal);
    expect(await handlers.getMetrics()).toMatchObject({ success: true });
  });

  it('holds the actions a given collector recorded', async () => {
    setGlobalRegistry(new UIBridgeRegistry());
    const registry = getGlobalRegistry();
    const button = document.body.appendChild(document.createElement('button'));
    registry.registerElement('save', button, { type: 'button' });
    const metrics = createMetricsCollector();
    registry.on('action:completed', (event) => metrics.recordEvent(event));
    const handlers = createHandlers(registry, createActionExecutor(registry), {
      ...quiet,
      metrics,
    });

    expect(await handlers.getActionHistory()).toMatchObject({ success: true, data: [] });
    await handlers.executeElementAction('save', { action: 'click' });
    await handlers.executeElementAction('save', { action: 'focus' });
    expect((await handlers.getActionHistory({ limit: 1 })).data).toMatchObject([
      { target: 'save', action: 'focus' },
    ]);
    expect(await handlers.getMetrics()).toMatchObject({ data: { totalActions: 2 } });
    button.remove();
  });
});

describe("the page's getActionHistory command", () => {
  it('is refused without a collector, and empty with an idle one', async () => {
    const page: BridgeAccess = {
      elements: [],
      getElement: () => undefined,
      components: [],
      workflows: [],
    };
    const without: BridgeAccess[] = [page, { ...page, getActionHistory: () => undefined }];
    for (const bridge of without) {
      expect(await executeCommand('getActionHistory', {}, bridge)).toMatchObject({
        success: false,
        failureDetails: { errorCode: 'METRICS_UNAVAILABLE' },
      });
    }
    const idle: BridgeAccess = { ...page, getActionHistory: () => [] };
    expect(await executeCommand('getActionHistory', {}, idle)).toEqual([]);
  });
});
