/**
 * The page's action history and metrics commands, with a metrics collector and
 * without one — plan
 * 2026-12-25-ui-bridge-action-history-and-metrics-refuse-without-a-collector,
 * Phase 1.
 *
 * With the `debug` feature off, `getActionHistory` used to answer `[]` and
 * `getMetrics` a bare `{ timestamp }`. Each now answers `METRICS_UNAVAILABLE`.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { executeCommand, __resetRelayForTest, type BridgeAccess } from './commandHandlers';
import { bridgeAccessOver } from '../injected/bridge-access';
import { UIBridgeRegistry } from '../core/registry';
import { setBridgeGlobal } from '../core/__fixtures__/bridge-global';
import { MetricsCollector } from '../debug/metrics';

const NO_COLLECTOR = 'METRICS_UNAVAILABLE: No metrics collector is running in this page, so ';

const bridgeWithout: BridgeAccess = {
  elements: [],
  getElement: () => undefined,
  components: [],
  workflows: [],
};

/** A page whose collector recorded one click on each of `targets`. */
function bridgeWith(...targets: string[]): BridgeAccess {
  const metrics = new MetricsCollector();
  targets.forEach((target, i) =>
    metrics.recordElementAction(target, 'click', {
      success: true,
      durationMs: 5,
      timestamp: 100 + i,
    })
  );
  return {
    ...bridgeWithout,
    getActionHistory: () => metrics.getHistory(),
    getMetrics: () => metrics.getMetrics(),
  };
}

const targets = (answer: unknown) => (answer as Array<{ target: string }>).map((e) => e.target);

beforeEach(() => setBridgeGlobal({}));
afterEach(() => {
  setBridgeGlobal(undefined);
  __resetRelayForTest();
});

describe('no metrics collector in the page', () => {
  const ARMS = [
    ['getActionHistory', 'its action history is UNKNOWN (not none)'],
    ['getMetrics', 'its interaction metrics are UNKNOWN (not zero)'],
  ] as const;

  /** What the hook's bridge does with the `debug` feature off. */
  const debugOff: BridgeAccess = {
    ...bridgeWithout,
    getActionHistory: () => undefined,
    getMetrics: () => undefined,
  };

  describe.each([
    ['a bridge without the methods', () => bridgeWithout],
    ['a bridge whose methods answer undefined', () => debugOff],
    ['the injected bridge', () => bridgeAccessOver(new UIBridgeRegistry())],
  ] as const)('%s', (_name, bridge) => {
    it.each(ARMS)('%s refuses', async (action, consequence) => {
      const message = NO_COLLECTOR + consequence;
      expect(await executeCommand(action, {}, bridge())).toMatchObject({
        success: false,
        error: message,
        failureDetails: { errorCode: 'METRICS_UNAVAILABLE', message },
      });
    });
  });
});

describe('a metrics collector in the page', () => {
  it('that recorded nothing answers an empty history and zero totals', async () => {
    expect(await executeCommand('getActionHistory', {}, bridgeWith())).toEqual([]);
    expect(await executeCommand('getMetrics', {}, bridgeWith())).toMatchObject({ totalActions: 0 });
  });

  it('answers what it recorded', async () => {
    const bridge = bridgeWith('a', 'b', 'c');
    expect(targets(await executeCommand('getActionHistory', {}, bridge))).toEqual(['a', 'b', 'c']);
    expect(await executeCommand('getMetrics', {}, bridge)).toMatchObject({ totalActions: 3 });
  });

  it('answers the newest entries under `limit`', async () => {
    const answer = await executeCommand(
      'getActionHistory',
      { limit: 2 },
      bridgeWith('a', 'b', 'c')
    );
    expect(targets(answer)).toEqual(['b', 'c']);
  });
});
