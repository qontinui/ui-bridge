/**
 * `waitAfterAction` classifies how a wait ended without throwing, even on a
 * detector that has no `isDestroyed`: a duck-typed stand-in, or a
 * `CompositeIdleDetector` from another installed copy of this package. The
 * action has already succeeded by the time the wait is classified, so a
 * missing method must not turn that success into a failure.
 */

import { describe, expect, it } from 'vitest';
import type { CompositeIdleStatus } from '../idle/types';
import { waitAfterAction, type WaitAfterDetector, type WaitAfterTarget } from './wait-after';

/** The state a stand-in's wait resolves with: idle, no signals. */
const IDLE_STATE: CompositeIdleStatus = {
  idle: true,
  idleScore: 1,
  signals: {},
  timestamp: 0,
};

/**
 * A duck-typed detector with the three waits and no `isDestroyed`. `settles`
 * decides whether its waits resolve; one that does not rejects once its
 * timeout has passed, as a real detector's wait does.
 */
function detectorWithoutIsDestroyed(settles: boolean): WaitAfterDetector {
  const runOut = async (timeout: number | undefined): Promise<never> => {
    await new Promise((resolve) => setTimeout(resolve, timeout ?? 0));
    throw new Error('still busy');
  };
  return {
    waitForIdle: async (options) => (settles ? IDLE_STATE : runOut(options?.timeout)),
    waitFor: async (_targets, options) => (settles ? {} : runOut(options?.timeout)),
    waitForSignal: async (_name, options) =>
      settles ? { idle: true, timestamp: 0 } : runOut(options?.timeout),
  };
}

describe('waitAfterAction on a detector without isDestroyed', () => {
  const targets: Array<[string, WaitAfterTarget]> = [
    ['idle', 'idle'],
    ['a signal', 'scene:city'],
    ['an array', ['scene:city']],
  ];
  it.each(targets)('a %s wait that settles answers settled', async (_label, target) => {
    const result = await waitAfterAction(detectorWithoutIsDestroyed(true), target, 1000, 0);

    expect(result.outcome).toBe('settled');
    expect(result.idleWaitMs).toBeGreaterThanOrEqual(0);
  });

  it('a wait that runs its timeout out answers timed_out', async () => {
    const result = await waitAfterAction(detectorWithoutIsDestroyed(false), 'idle', 20, 0);

    expect(result.outcome).toBe('timed_out');
    expect(result.idleWaitMs).toBeGreaterThanOrEqual(19);
  });

  it('a wait that fails at once under a 0 ms timeout answers timed_out, not target_gone', async () => {
    const result = await waitAfterAction(detectorWithoutIsDestroyed(false), 'idle', 0, 0);

    expect(result.outcome).toBe('timed_out');
  });
});
