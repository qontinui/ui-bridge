/**
 * `waitAfterAction` classifies how a wait ended without throwing, even on a
 * detector that has no `isDestroyed`: a duck-typed stand-in, or a
 * `CompositeIdleDetector` from another installed copy of this package. The
 * action has already succeeded by the time the wait is classified, so a
 * missing method must not turn that success into a failure.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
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

/**
 * A stand-in whose waits reject after `failAfterMs` of `performance.now()`
 * time, read off a clock this test drives, so the measured wait length is
 * exact rather than whatever the host's timers deliver.
 */
function detectorFailingAt(failAfterMs: number, isDestroyed?: () => boolean): WaitAfterDetector {
  const fail = async (): Promise<never> => {
    clock += failAfterMs;
    throw new Error('ended');
  };
  return {
    waitForIdle: fail,
    waitFor: fail,
    waitForSignal: fail,
    ...(isDestroyed === undefined ? {} : { isDestroyed }),
  };
}

let clock = 1000;

describe('waitAfterAction classifies a failed wait against its timeout', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function driveClock(): void {
    clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
  }

  it('a wait that fails half a millisecond before its timeout answers timed_out (the clock slack)', async () => {
    driveClock();
    const result = await waitAfterAction(detectorFailingAt(199.5), 'scene:city', 200, 0);

    expect(result.idleWaitMs).toBe(199.5);
    expect(result.outcome).toBe('timed_out');
  });

  it('a wait that fails a millisecond and a half before its timeout answers target_gone (the slack is no wider than 1 ms)', async () => {
    driveClock();
    const result = await waitAfterAction(detectorFailingAt(198.5), 'scene:city', 200, 0);

    expect(result.idleWaitMs).toBe(198.5);
    expect(result.outcome).toBe('target_gone');
  });

  it('a wait that fails clearly before its timeout answers target_gone', async () => {
    driveClock();
    const result = await waitAfterAction(detectorFailingAt(150), 'scene:city', 200, 0);

    expect(result.idleWaitMs).toBe(150);
    expect(result.outcome).toBe('target_gone');
  });

  it('a wait whose detector reports isDestroyed answers detector_disposed', async () => {
    driveClock();
    let destroyed = false;
    const detector = detectorFailingAt(10, () => destroyed);
    const original = detector.waitForSignal;
    // Destroyed mid-wait: the flag flips before the wait rejects.
    detector.waitForSignal = async (...args) => {
      destroyed = true;
      return original(...args);
    };

    const result = await waitAfterAction(detector, 'scene:city', 200, 0);

    expect(result.outcome).toBe('detector_disposed');
  });

  it('a wait that resolved answers settled even when its detector is destroyed before it is classified', async () => {
    let destroyed = false;
    const detector: WaitAfterDetector = {
      ...detectorWithoutIsDestroyed(true),
      isDestroyed: () => destroyed,
    };
    const original = detector.waitForSignal;
    detector.waitForSignal = async (...args) => {
      const state = await original(...args);
      destroyed = true;
      return state;
    };

    const result = await waitAfterAction(detector, 'scene:city', 200, 0);

    expect(result.outcome).toBe('settled');
  });
});
